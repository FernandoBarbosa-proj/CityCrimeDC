"""Build the data files for the CityCrimeDC site from the DC crime feed."""
from __future__ import annotations

import argparse
import csv
import http.client
import json
import re
import shutil
import sys
import tempfile
import time
import urllib.request
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import h3

HERE = Path(__file__).resolve().parent
FEED = "https://datagate.dc.gov/search/open/crimes?daterange=1-1-2022,{end}&details=true&format=csv"
DC_TIME = ZoneInfo("America/New_York")
EPOCH = date(2022, 1, 1)
RES = 9
TIME_FORMAT = "%m/%d/%Y, %I:%M:%S %p"
MIN_ROWS = 125_000
MAX_STALE_DAYS = 7
MAX_BAD_SHARE = 0.01
MAX_DROPPED_SHARE = 0.01
MAX_SHRINK = 0.02
# Block addresses for the search box. A range that touches more hundred-blocks
# than this is a data error and cannot place a house number; a full feed with
# fewer blocks than MIN_BLOCKS has probably lost or renamed its BLOCK column.
MAX_BLOCK_HUNDREDS = 3
MIN_BLOCKS = 5_000
BLOCK_RANGE = re.compile(r"^(\d+)\s*-\s*(\d+)\s*block of\s+(.+)$")
BLOCK_SINGLE = re.compile(r"^(\d+)\s+block of\s+(.+)$")
REQUIRED_COLUMNS = (
    "LATITUDE",
    "LONGITUDE",
    "OFFENSE",
    "offensegroup",
    "START_DATE",
    "REPORT_DAT",
    "NEIGHBORHOOD_CLUSTER",
)

OFFENSES = (
    ("homicide", "violent"),
    ("sex abuse", "violent"),
    ("assault w/dangerous weapon", "violent"),
    ("robbery", "violent"),
    ("burglary", "property"),
    ("theft/other", "property"),
    ("theft f/auto", "property"),
    ("motor vehicle theft", "property"),
    ("arson", "property"),
)
# Four equal six-hour bands, so that their counts can be compared directly.
BANDS = (
    ("Morning", "6 a.m.–noon"),
    ("Afternoon", "noon–6 p.m."),
    ("Evening", "6 p.m.–midnight"),
    ("Late night", "midnight–6 a.m."),
)
OFFENSE_CODE = {name: code for code, (name, _group) in enumerate(OFFENSES)}


class FeedError(Exception):
    """The feed could not be downloaded or failed a sanity check."""


def yesterday_dc(now: datetime | None = None) -> date:
    now = now or datetime.now(DC_TIME)
    return now.astimezone(DC_TIME).date() - timedelta(days=1)


def feed_url(end: date) -> str:
    return FEED.format(end=f"{end.month}-{end.day}-{end.year}")


def parse_time(text: str) -> datetime:
    return datetime.strptime(text.strip(), TIME_FORMAT)


def band_for_hour(hour: int) -> int:
    """0 Morning 06-11, 1 Afternoon 12-17, 2 Evening 18-23, 3 Late night 00-05."""
    return (hour - 6) % 24 // 6


def load_grid(boundary_path) -> list[str]:
    """Every resolution-9 cell that overlaps the District, sorted by id."""
    geo = json.loads(Path(boundary_path).read_text(encoding="utf-8"))
    cells: set[str] = set()
    for feature in geo["features"]:
        shape = h3.geo_to_h3shape(feature["geometry"])
        cells.update(h3.polygon_to_cells_experimental(shape, RES, contain="overlap"))
    return sorted(cells)


def transform(rows, cell_index, end):
    counts: Counter = Counter()
    votes: dict[int, Counter] = defaultdict(Counter)
    records = []
    for row in rows:
        counts["downloaded"] += 1
        try:
            code = OFFENSE_CODE[row["OFFENSE"].strip().lower()]
            when = parse_time(row["START_DATE"] or row["REPORT_DAT"])
            cell = h3.latlng_to_cell(float(row["LATITUDE"]), float(row["LONGITUDE"]), RES)
        except (KeyError, ValueError, TypeError, AttributeError):  # None fields from a cut-off row
            counts["dropped_bad_row"] += 1
            continue
        index = cell_index.get(cell)
        if index is None:
            counts["dropped_outside"] += 1
            continue
        cluster = (row.get("NEIGHBORHOOD_CLUSTER") or "").strip().lower()
        if cluster:
            votes[index][cluster] += 1
        day = (when.date() - EPOCH).days
        if day < 0:
            counts["dropped_before_2022"] += 1
            continue
        if when.date() > end:
            counts["dropped_future"] += 1
            continue
        records.append((day, index, code, band_for_hour(when.hour)))
    records.sort()
    counts["kept"] = len(records)
    incidents = {
        "hex": [r[1] for r in records],
        "offense": [r[2] for r in records],
        "band": [r[3] for r in records],
        "day": [r[0] for r in records],
    }
    return incidents, dict(counts), dict(votes)


def parse_block(text):
    """Read the feed's BLOCK text.

    Returns ("range", low, high, street) for "1400 - 1499 block of p street nw",
    ("corner", street, street) with the streets in alphabetical order for
    "14th street nw and u street nw", or None for anything else (bridges,
    underpasses, circles, and ranges too wide to mean one block).
    """
    text = " ".join((text or "").lower().split())
    match = BLOCK_RANGE.match(text)
    if match:
        low, high = int(match[1]), int(match[2])
        if low <= high and high // 100 - low // 100 < MAX_BLOCK_HUNDREDS:
            return ("range", low, high, match[3])
        return None
    match = BLOCK_SINGLE.match(text)
    if match:
        return ("range", int(match[1]), int(match[1]) + 99, match[2])
    parts = [part.strip() for part in text.split(" and ")]
    if len(parts) == 2 and all(parts) and parts[0] != parts[1]:
        return ("corner", *sorted(parts))
    return None


def _commonest(counter):
    """The key with the most votes; the lower key on a tie."""
    return min(counter.items(), key=lambda item: (-item[1], item[0]))[0]


def build_blocks(rows, cell_index):
    """Index of the block addresses in the feed, for address suggestions.

    The feed's ranges are irregular and overlap ("1343 - 1422", "1401 - 1498"),
    so they are folded into standard hundred-blocks ("1300–1399", "1400–1499").
    Each block points at the hexagon most of its incidents fall in. A range
    that lies inside one hundred-block says more about where that block is than
    one that straddles two, so straddling ranges decide only where nothing
    better exists. Streets are stored once and referred to by position.
    """
    inside: dict[tuple, Counter] = defaultdict(Counter)
    straddling: dict[tuple, Counter] = defaultdict(Counter)
    corners: dict[tuple, Counter] = defaultdict(Counter)
    for row in rows:
        block = parse_block(row.get("BLOCK"))
        if block is None:
            continue
        try:
            cell = h3.latlng_to_cell(float(row["LATITUDE"]), float(row["LONGITUDE"]), RES)
        except (KeyError, ValueError, TypeError):
            continue
        index = cell_index.get(cell)
        if index is None:
            continue
        if block[0] == "corner":
            corners[block[1:]][index] += 1
            continue
        _kind, low, high, street = block
        hundreds = range(low // 100, high // 100 + 1)
        votes = inside if len(hundreds) == 1 else straddling
        for hundred in hundreds:
            votes[(street, hundred)][index] += 1
    blocks = {key: _commonest(inside.get(key) or straddling[key]) for key in {*inside, *straddling}}
    names = sorted({street for street, _hundred in blocks} | {street for pair in corners for street in pair})
    position = {name: i for i, name in enumerate(names)}
    return {
        "streets": names,
        # The first block of a street starts at number 1, not 0.
        "ranges": sorted(
            [position[street], max(1, hundred * 100), hundred * 100 + 99, best]
            for (street, hundred), best in blocks.items()
        ),
        "corners": sorted([position[a], position[b], _commonest(counter)] for (a, b), counter in corners.items()),
    }


def read_rows(path):
    with open(path, newline="", encoding="utf-8-sig") as handle:
        reader = csv.DictReader(handle)
        rows = list(reader)
        return list(reader.fieldnames or []), rows


def _report_dates(rows):
    for row in rows:
        try:
            yield parse_time(row["REPORT_DAT"]).date()
        except (KeyError, ValueError, TypeError, AttributeError):
            continue


def validate(fieldnames, rows, end, min_rows=MIN_ROWS):
    missing = [name for name in REQUIRED_COLUMNS if name not in fieldnames]
    if missing:
        raise FeedError(f"feed is missing columns: {', '.join(missing)}")
    if len(rows) < min_rows:
        raise FeedError(f"feed has {len(rows)} rows, expected at least {min_rows}")
    newest = max(_report_dates(rows), default=None)
    if newest is None or (end - newest).days > MAX_STALE_DAYS:
        raise FeedError(f"newest report is {newest}, more than {MAX_STALE_DAYS} days before {end}")


def check_previous(path, downloaded):
    """Refuse a feed that has shrunk since the published run.

    The query always starts on 1 January 2022, so the row count should only grow.
    A missing, empty or unreadable file means there is no previous run.
    """
    try:
        previous = json.loads(Path(path).read_text(encoding="utf-8"))["rows"]["downloaded"]
    except (OSError, ValueError, KeyError, TypeError):
        previous = None
    if not isinstance(previous, int) or isinstance(previous, bool):
        print(f"::warning::no previous run found at {path}; skipping the row-count comparison")
        return
    if downloaded < (1 - MAX_SHRINK) * previous:
        raise FeedError(f"feed has {downloaded} rows, down from {previous} in the previous run")


def check_dropped(counts):
    dropped = counts.get("dropped_outside", 0) + counts.get("dropped_future", 0)
    downloaded = counts.get("downloaded", 0)
    if dropped > MAX_DROPPED_SHARE * downloaded:
        raise FeedError(f"{dropped} of {downloaded} rows fell outside the District or after the end date")


def load_cluster_names(path):
    with open(path, newline="", encoding="utf-8") as handle:
        return {row["cluster"].strip().lower(): row["name"].strip() for row in csv.DictReader(handle)}


def fill_missing_names(cells):
    """Give unnamed cells the most common name among their named neighbours.

    Repeats outwards, one ring per round, until nothing changes. Each round
    reads only the names known at the start of that round, so the result does
    not depend on cell order. Ties go to the alphabetically first name. Cells
    with no named cell reachable through neighbours keep None.
    """
    while True:
        updates = {}
        for i, cell in enumerate(cells):
            if cell["name"]:
                continue
            tally = Counter(cells[j]["name"] for j in cell["n"] if cells[j]["name"])
            if tally:
                updates[i] = min(tally, key=lambda name: (-tally[name], name))
        if not updates:
            return cells
        for i, name in updates.items():
            cells[i]["name"] = name


def build_hexes(cells, votes, names):
    index = {cell: i for i, cell in enumerate(cells)}
    out = []
    for i, cell in enumerate(cells):
        lat, lng = h3.cell_to_latlng(cell)
        boundary = [[round(b_lng, 6), round(b_lat, 6)] for b_lat, b_lng in h3.cell_to_boundary(cell)]
        neighbours = sorted(index[n] for n in h3.grid_disk(cell, 1) if n != cell and n in index)
        top = votes[i].most_common(1) if i in votes else []
        out.append({
            "id": cell,
            "c": [round(lat, 6), round(lng, 6)],
            "b": boundary,
            "n": neighbours,
            "name": names.get(top[0][0]) if top else None,
        })
    return {"res": RES, "cells": fill_missing_names(out)}


def build_meta(incidents, counts, built):
    last_day = max(incidents["day"], default=0)
    return {
        "built": built.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "epoch": EPOCH.isoformat(),
        "last_day": last_day,
        "last_date": (EPOCH + timedelta(days=last_day)).isoformat(),
        "rows": counts,
        "offenses": [{"label": label, "group": group} for label, group in OFFENSES],
        "bands": [{"label": label, "hours": hours} for label, hours in BANDS],
    }


def download(url, dest, attempts=3, pause=30):
    for attempt in range(1, attempts + 1):
        try:
            request = urllib.request.Request(url, headers={"User-Agent": "CityCrimeDC-pipeline"})
            with urllib.request.urlopen(request, timeout=600) as response, open(dest, "wb") as out:
                shutil.copyfileobj(response, out)
                # Bytes the server declared but did not send: None without a
                # Content-Length (chunked), 0 after a complete body.
                leftover = getattr(response, "length", None)
            if leftover:
                raise OSError(f"incomplete download: {leftover} bytes missing")
            return
        # URLError and HTTPError are OSError subclasses; IncompleteRead is an HTTPException.
        except (OSError, http.client.HTTPException) as exc:
            if attempt == attempts:
                raise FeedError(f"download failed after {attempts} attempts: {exc}") from exc
            time.sleep(pause)


def _write_json(path, payload):
    Path(path).write_text(json.dumps(payload, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")


def verify_output(out_dir):
    """Re-read the written files and refuse to publish them if they disagree."""
    out = Path(out_dir)
    try:
        meta = json.loads((out / "meta.json").read_text(encoding="utf-8"))
        cells = json.loads((out / "hexes.json").read_text(encoding="utf-8"))["cells"]
        incidents = json.loads((out / "incidents.json").read_text(encoding="utf-8"))
        columns = {key: incidents[key] for key in ("hex", "offense", "band", "day")}
        lengths = {key: len(values) for key, values in columns.items()}
        problems = []
        if len(set(lengths.values())) != 1:
            problems.append(f"incident arrays differ in length: {lengths}")
        elif lengths["day"] != meta["rows"]["kept"]:
            problems.append(f"{lengths['day']} incidents but meta says {meta['rows']['kept']} were kept")
        if len(meta["bands"]) != len(BANDS):
            problems.append(f"meta lists {len(meta['bands'])} bands, expected {len(BANDS)}")
        limits = {"hex": len(cells), "offense": len(meta["offenses"]), "band": len(meta["bands"])}
        for key, limit in limits.items():
            if any(not 0 <= value < limit for value in columns[key]):
                problems.append(f"{key} codes outside 0..{limit - 1}")
        if max(columns["day"], default=0) != meta["last_day"]:
            problems.append(f"largest day is {max(columns['day'], default=0)}, meta says {meta['last_day']}")
        unnamed = sum(1 for cell in cells if not cell["name"])
        if unnamed:
            problems.append(f"{unnamed} cells have no name")
        if meta["epoch"] != "2022-01-01":
            problems.append(f"epoch is {meta['epoch']}")
        blocks = json.loads((out / "blocks.json").read_text(encoding="utf-8"))
        streets = blocks["streets"]
        if not all(isinstance(name, str) and name for name in streets):
            problems.append("block index has a street without a name")
        bad_ranges = sum(
            1 for s, low, high, h in blocks["ranges"]
            if not (0 <= s < len(streets) and 0 <= low <= high and 0 <= h < len(cells))
        )
        bad_corners = sum(
            1 for a, b, h in blocks["corners"]
            if not (0 <= a < len(streets) and 0 <= b < len(streets) and 0 <= h < len(cells))
        )
        if bad_ranges or bad_corners:
            problems.append(f"block index has {bad_ranges} bad ranges and {bad_corners} bad corners")
    except (OSError, ValueError, KeyError, TypeError) as exc:
        raise FeedError(f"output files could not be checked: {exc!r}") from exc
    if problems:
        raise FeedError("output files failed the final check: " + "; ".join(problems))


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", required=True, help="directory for the generated JSON files")
    parser.add_argument("--input", help="read this CSV instead of downloading the feed")
    parser.add_argument("--end", help="last day to include, YYYY-MM-DD (default: yesterday in DC)")
    parser.add_argument("--min-rows", type=int, default=MIN_ROWS)
    parser.add_argument("--previous", help="meta.json of the published run; refuse a feed that has shrunk")
    args = parser.parse_args(argv)
    end = date.fromisoformat(args.end) if args.end else yesterday_dc()

    try:
        with tempfile.TemporaryDirectory() as scratch:
            if args.input:
                source = Path(args.input)
            else:
                source = Path(scratch) / "feed.csv"
                print(f"downloading feed through {end} ...")
                download(feed_url(end), source)
            fieldnames, rows = read_rows(source)
        validate(fieldnames, rows, end, args.min_rows)
        if args.previous:
            check_previous(args.previous, len(rows))
        cells = load_grid(HERE / "dc_boundary.geojson")
        cell_index = {cell: i for i, cell in enumerate(cells)}
        incidents, counts, votes = transform(rows, cell_index, end)
        bad = counts.get("dropped_bad_row", 0)
        if bad > MAX_BAD_SHARE * len(rows):
            raise FeedError(f"{bad} of {len(rows)} rows could not be read")
        check_dropped(counts)
    except FeedError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    _write_json(out / "hexes.json", build_hexes(cells, votes, load_cluster_names(HERE / "clusters.csv")))
    _write_json(out / "incidents.json", incidents)
    blocks = build_blocks(rows, cell_index)
    if len(rows) >= MIN_ROWS and len(blocks["ranges"]) < MIN_BLOCKS:
        # The map does not depend on this file, so publish, but say so loudly.
        print(f"::warning::only {len(blocks['ranges'])} block addresses found; address suggestions will be thin")
    _write_json(out / "blocks.json", blocks)
    _write_json(out / "meta.json", build_meta(incidents, counts, datetime.now(timezone.utc)))
    try:
        verify_output(out)
    except FeedError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1
    print(f"wrote {counts['kept']} incidents through {end} to {out} ({counts})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
