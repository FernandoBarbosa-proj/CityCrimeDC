"""Build the data files for the CityCrimeDC site from the DC crime feed."""
from __future__ import annotations

import json
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import h3

HERE = Path(__file__).resolve().parent
FEED = "https://datagate.dc.gov/search/open/crimes?daterange=1-1-2022,{end}&details=true&format=csv"
DC_TIME = ZoneInfo("America/New_York")
EPOCH = date(2022, 1, 1)
RES = 9
TIME_FORMAT = "%m/%d/%Y, %I:%M:%S %p"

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
