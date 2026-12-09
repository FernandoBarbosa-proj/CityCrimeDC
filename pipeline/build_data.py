"""Build the data files for the CityCrimeDC site from the DC crime feed."""
from __future__ import annotations

import argparse
import csv
import json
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
MIN_ROWS = 100_000
MAX_STALE_DAYS = 7
MAX_BAD_SHARE = 0.01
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
BANDS = (
    ("Day", "6 a.m.–6 p.m."),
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
    if hour < 6:
        return 2
    if hour < 18:
        return 0
    return 1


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
        except (KeyError, ValueError):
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


def read_rows(path):
    with open(path, newline="", encoding="utf-8-sig") as handle:
        reader = csv.DictReader(handle)
        rows = list(reader)
        return list(reader.fieldnames or []), rows


def _report_dates(rows):
    for row in rows:
        try:
            yield parse_time(row["REPORT_DAT"]).date()
        except ValueError:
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
            return
        except OSError as exc:  # URLError and HTTPError are OSError subclasses
            if attempt == attempts:
                raise FeedError(f"download failed after {attempts} attempts: {exc}") from exc
            time.sleep(pause)


def _write_json(path, payload):
    Path(path).write_text(json.dumps(payload, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", required=True, help="directory for the generated JSON files")
    parser.add_argument("--input", help="read this CSV instead of downloading the feed")
    parser.add_argument("--end", help="last day to include, YYYY-MM-DD (default: yesterday in DC)")
    parser.add_argument("--min-rows", type=int, default=MIN_ROWS)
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
        cells = load_grid(HERE / "dc_boundary.geojson")
        incidents, counts, votes = transform(rows, {cell: i for i, cell in enumerate(cells)}, end)
        bad = counts.get("dropped_bad_row", 0)
        if bad > MAX_BAD_SHARE * len(rows):
            raise FeedError(f"{bad} of {len(rows)} rows could not be read")
    except FeedError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    _write_json(out / "hexes.json", build_hexes(cells, votes, load_cluster_names(HERE / "clusters.csv")))
    _write_json(out / "incidents.json", incidents)
    _write_json(out / "meta.json", build_meta(incidents, counts, datetime.now(timezone.utc)))
    print(f"wrote {counts['kept']} incidents through {end} to {out} ({counts})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
