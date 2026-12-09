# CityCrimeDC Dashboard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a public, daily-updated web map of crime in Washington, DC, shaded by hexagon, with filters for crime type, time of day and period, an area detail panel and an address search.

**Architecture:** A Python script downloads the DC crime feed, assigns each incident to an H3 hexagon and writes three compact JSON files. A static page (plain HTML, CSS and ES-module JavaScript, MapLibre for the map) loads those files once and does all filtering and counting in the browser. A GitHub Actions workflow runs the script daily and deploys the page to GitHub Pages.

**Tech Stack:** Python 3.13, h3 4.5.1, pytest 9.2.0; JavaScript ES modules with no build step, MapLibre GL JS 5.24.1 (vendored), Node's built-in test runner; GitHub Actions and GitHub Pages.

**Spec:** `docs/superpowers/specs/2026-12-08-citycrimedc-dashboard-design.md`

## Global Constraints

- Feed URL: `https://datagate.dc.gov/search/open/crimes?daterange=1-1-2022,<yesterday>&details=true&format=csv`, `<yesterday>` = the day before the run in DC local time, formatted `M-D-YYYY`. The feed returns HTTP 500 for a one-day range; never request one.
- Feed time format: `12/2/2026, 5:41:35 PM`, local DC time, parsed as naive datetimes.
- The feed's `SHIFT` column is never used. Time of day comes from `START_DATE`, falling back to `REPORT_DAT`.
- Time bands by occurrence hour: 0 = Day 06:00–17:59, 1 = Evening 18:00–23:59, 2 = Late night 00:00–05:59.
- Day numbers count from 2022-01-01 (day 0). Incidents before that date are dropped.
- Offense codes, in this fixed order: 0 homicide, 1 sex abuse, 2 assault w/dangerous weapon, 3 robbery (violent); 4 burglary, 5 theft/other, 6 theft f/auto, 7 motor vehicle theft, 8 arson (property).
- Grid: H3 resolution 9, every cell that overlaps the District boundary (1,858 cells with the current boundary file).
- Weighted score = own count × 1.0 + sum of neighbour own counts × 0.5. The 0.5 is the constant `NEIGHBOR_WEIGHT`.
- Defaults: violent offenses, all three bands, last 24 months.
- Generated data (`site/data/`) is never committed.
- No JavaScript framework, bundler or chart library. Third-party browser code is limited to the vendored MapLibre files.
- All page text that comes from data is inserted with `textContent`, never `innerHTML`.
- Commands below assume Git Bash on Windows with the repo root as the working directory. The virtual environment's Python is `.venv/Scripts/python` (on Linux or macOS: `.venv/bin/python`).

## File Structure

```
.gitignore
package.json                 marks .js files as ES modules for Node; test script
README.md
pipeline/
  build_data.py              download, validate, transform, write output files
  dc_boundary.geojson        District boundary (static)
  clusters.csv               neighbourhood cluster -> names (static, 46 rows)
  requirements.txt
  requirements-dev.txt
  tests/
    conftest.py
    test_build_data.py
site/
  index.html
  style.css
  js/
    dates.js                 day-number and month helpers (pure)
    aggregate.js             filtering, counts, scores, classes, summaries (pure)
    state.js                 default state and URL encoding (pure)
    dom.js                   tiny element builder and number formatter
    data.js                  load and decode the three data files
    map.js                   MapLibre map, hexagon layers, hover, click, legend
    filters.js               filter bar
    panel.js                 side panel and bar charts
    search.js                address search
    main.js                  wiring
  vendor/
    maplibre-gl.js
    maplibre-gl.css
  tests/
    dates.test.js
    aggregate.test.js
    state.test.js
.github/workflows/update.yml
```

Data files written by the pipeline into `site/data/`:

- `hexes.json`: `{"res": 9, "cells": [{"id": "<h3 id>", "c": [lat, lng], "b": [[lng, lat], ...6], "n": [neighbour indices], "name": "<names>" | null}, ...]}`
- `incidents.json`: `{"hex": [...], "offense": [...], "band": [...], "day": [...]}`, four equal-length arrays sorted by day.
- `meta.json`: `{"built": "<ISO UTC>", "epoch": "2022-01-01", "last_day": <int>, "last_date": "YYYY-MM-DD", "rows": {...counts}, "offenses": [{"label", "group"} ×9], "bands": [{"label", "hours"} ×3]}`

---

### Task 1: Pipeline core — grid, time bands, transform

**Files:**
- Create: `.gitignore`, `package.json`, `pipeline/requirements.txt`, `pipeline/requirements-dev.txt`
- Create: `pipeline/dc_boundary.geojson`, `pipeline/clusters.csv` (downloaded)
- Create: `pipeline/build_data.py`
- Test: `pipeline/tests/conftest.py`, `pipeline/tests/test_build_data.py`

**Interfaces:**
- Produces (in `pipeline/build_data.py`):
  - constants `EPOCH: date`, `RES = 9`, `OFFENSES: tuple[tuple[str, str], ...]`, `BANDS: tuple[tuple[str, str], ...]`
  - `class FeedError(Exception)`
  - `yesterday_dc(now: datetime | None = None) -> date`
  - `feed_url(end: date) -> str`
  - `parse_time(text: str) -> datetime`
  - `band_for_hour(hour: int) -> int`
  - `load_grid(boundary_path) -> list[str]` (sorted H3 cell ids)
  - `transform(rows: list[dict], cell_index: dict[str, int], end: date) -> tuple[dict, dict, dict]` returning `(incidents, counts, votes)`; `incidents` has keys `hex`, `offense`, `band`, `day`; `counts` has `downloaded`, `kept` and any of `dropped_bad_row`, `dropped_outside`, `dropped_before_2022`, `dropped_future`; `votes` maps cell index → `Counter` of lower-cased cluster labels.

- [ ] **Step 1: Scaffold the repository**

Create `.gitignore`:

```
.venv/
__pycache__/
.pytest_cache/
site/data/
node_modules/
```

Create `package.json`:

```json
{
  "name": "citycrimedc",
  "private": true,
  "type": "module",
  "scripts": {
    "test": "node --test \"site/tests/*.test.js\""
  }
}
```

Create `pipeline/requirements.txt`:

```
h3==4.5.1
tzdata>=2025.2
```

Create `pipeline/requirements-dev.txt`:

```
pytest==9.2.0
```

Then:

```bash
python -m venv .venv
.venv/Scripts/python -m pip install -q -r pipeline/requirements.txt -r pipeline/requirements-dev.txt
```

Expected: no errors. (`tzdata` is needed because Windows has no system time-zone database.)

- [ ] **Step 2: Download the two static reference files**

```bash
curl -sS -o pipeline/dc_boundary.geojson "https://maps2.dcgis.dc.gov/dcgis/rest/services/DCGIS_DATA/Administrative_Other_Boundaries_WebMercator/MapServer/10/query?where=1%3D1&outFields=*&outSR=4326&f=geojson"

curl -sS "https://maps2.dcgis.dc.gov/dcgis/rest/services/DCGIS_DATA/Administrative_Other_Boundaries_WebMercator/MapServer/17/query?where=1%3D1&outFields=*&returnGeometry=false&f=json" | .venv/Scripts/python -c "
import csv, json, sys
rows = sorted((f['attributes']['NAME'].strip().lower(), f['attributes']['NBH_NAMES'].strip()) for f in json.load(sys.stdin)['features'])
w = csv.writer(open('pipeline/clusters.csv', 'w', newline='', encoding='utf-8'))
w.writerow(['cluster', 'name'])
w.writerows(rows)
"
wc -c pipeline/dc_boundary.geojson; wc -l pipeline/clusters.csv; head -3 pipeline/clusters.csv
```

Expected: the boundary file is about 490 KB and starts with `{"type":"FeatureCollection"`; `clusters.csv` has 47 lines, the first being `cluster,name` and the next like `cluster 1,"Kalorama Heights, Adams Morgan, Lanier Heights"`.

- [ ] **Step 3: Write the failing tests**

Create `pipeline/tests/conftest.py`:

```python
import sys
from pathlib import Path

PIPELINE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PIPELINE))
```

Create `pipeline/tests/test_build_data.py`:

```python
from datetime import date, datetime, timezone
from pathlib import Path

import h3
import pytest

import build_data as bd

PIPELINE = Path(__file__).resolve().parents[1]
END = date(2026, 12, 7)
WHITE_HOUSE = ("38.8977", "-77.0365")
ARLINGTON = ("38.8816", "-77.0910")


def make_row(**over):
    row = {
        "LATITUDE": WHITE_HOUSE[0],
        "LONGITUDE": WHITE_HOUSE[1],
        "OFFENSE": "robbery",
        "offensegroup": "violent",
        "START_DATE": "12/5/2026, 11:30:00 PM",
        "REPORT_DAT": "12/6/2026, 9:00:00 AM",
        "NEIGHBORHOOD_CLUSTER": "cluster 8",
        "SHIFT": "day",
    }
    row.update(over)
    return row


@pytest.fixture(scope="session")
def cells():
    return bd.load_grid(PIPELINE / "dc_boundary.geojson")


@pytest.fixture(scope="session")
def cell_index(cells):
    return {cell: i for i, cell in enumerate(cells)}


def test_band_for_hour():
    assert [bd.band_for_hour(h) for h in (0, 5, 6, 17, 18, 23)] == [2, 2, 0, 0, 1, 1]


def test_parse_time():
    assert bd.parse_time("12/2/2026, 5:41:35 PM") == datetime(2026, 12, 2, 17, 41, 35)


def test_feed_url_uses_month_day_year_without_padding():
    url = bd.feed_url(date(2026, 12, 8))
    assert url.endswith("daterange=1-1-2022,12-8-2026&details=true&format=csv")


def test_yesterday_dc_uses_dc_local_time():
    # 03:00 UTC on 9 Dec is 22:00 on 8 Dec in DC, so yesterday is 7 Dec.
    now = datetime(2026, 12, 9, 3, 0, tzinfo=timezone.utc)
    assert bd.yesterday_dc(now) == date(2026, 12, 7)


def test_grid_covers_the_district(cells):
    assert 1800 < len(cells) < 1900
    assert cells == sorted(cells)
    assert h3.latlng_to_cell(38.8977, -77.0365, 9) in cells
    assert h3.latlng_to_cell(38.8816, -77.0910, 9) not in cells


def test_transform_uses_occurrence_time_not_shift(cell_index):
    incidents, counts, _ = bd.transform([make_row()], cell_index, END)
    assert incidents["band"] == [1]          # 11:30 PM is Evening, although SHIFT says day
    assert incidents["day"] == [1799]        # 2026-12-05
    assert incidents["offense"] == [3]       # robbery
    assert incidents["hex"] == [cell_index[h3.latlng_to_cell(38.8977, -77.0365, 9)]]
    assert counts == {"downloaded": 1, "kept": 1}


def test_transform_falls_back_to_report_time(cell_index):
    incidents, _, _ = bd.transform([make_row(START_DATE="")], cell_index, END)
    assert incidents["band"] == [0]          # 9:00 AM report time is Day
    assert incidents["day"] == [1800]        # 2026-12-06


def test_transform_drops_and_counts(cell_index):
    rows = [
        make_row(),
        make_row(START_DATE="12/31/2021, 11:00:00 PM"),
        make_row(LATITUDE=ARLINGTON[0], LONGITUDE=ARLINGTON[1]),
        make_row(START_DATE="12/9/2026, 1:00:00 AM"),
        make_row(OFFENSE="jaywalking"),
        make_row(LATITUDE="abc"),
        make_row(START_DATE="not a date"),
    ]
    incidents, counts, _ = bd.transform(rows, cell_index, END)
    assert len(incidents["day"]) == 1
    assert counts == {
        "downloaded": 7,
        "kept": 1,
        "dropped_before_2022": 1,
        "dropped_outside": 1,
        "dropped_future": 1,
        "dropped_bad_row": 3,
    }


def test_transform_sorts_by_day_and_keeps_arrays_aligned(cell_index):
    rows = [
        make_row(START_DATE="12/5/2026, 2:00:00 AM", OFFENSE="homicide"),
        make_row(START_DATE="1/1/2022, 12:00:00 PM", OFFENSE="arson"),
    ]
    incidents, _, _ = bd.transform(rows, cell_index, END)
    assert incidents["day"] == [0, 1799]
    assert incidents["offense"] == [8, 0]
    assert incidents["band"] == [0, 2]


def test_transform_collects_cluster_votes(cell_index):
    rows = [make_row(), make_row(), make_row(NEIGHBORHOOD_CLUSTER="Cluster 6"), make_row(NEIGHBORHOOD_CLUSTER="")]
    _, _, votes = bd.transform(rows, cell_index, END)
    index = cell_index[h3.latlng_to_cell(38.8977, -77.0365, 9)]
    assert votes[index].most_common() == [("cluster 8", 2), ("cluster 6", 1)]
```

- [ ] **Step 4: Run the tests to verify they fail**

Run: `.venv/Scripts/python -m pytest pipeline/tests -q`
Expected: collection error, `ModuleNotFoundError: No module named 'build_data'`.

- [ ] **Step 5: Write the implementation**

Create `pipeline/build_data.py`:

```python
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
```

Note: `h3`'s coordinate errors subclass `ValueError`, so the `except` clause covers them.

- [ ] **Step 6: Run the tests to verify they pass**

Run: `.venv/Scripts/python -m pytest pipeline/tests -q`
Expected: `10 passed`.

- [ ] **Step 7: Commit**

```bash
git add .gitignore package.json pipeline
git commit -m "Add pipeline core: hexagon grid, time bands and row transform"
```

---

### Task 2: Pipeline output — validation, hexagon file, download, command line

**Files:**
- Modify: `pipeline/build_data.py` (append)
- Test: `pipeline/tests/test_build_data.py` (append)

**Interfaces:**
- Consumes: everything Task 1 produces.
- Produces (in `pipeline/build_data.py`):
  - constants `MIN_ROWS = 100_000`, `MAX_STALE_DAYS = 7`, `MAX_BAD_SHARE = 0.01`, `REQUIRED_COLUMNS`
  - `read_rows(path) -> tuple[list[str], list[dict]]`
  - `validate(fieldnames, rows, end: date, min_rows: int = MIN_ROWS) -> None` (raises `FeedError`)
  - `load_cluster_names(path) -> dict[str, str]`
  - `build_hexes(cells: list[str], votes: dict, names: dict[str, str]) -> dict`
  - `build_meta(incidents: dict, counts: dict, built: datetime) -> dict`
  - `download(url: str, dest, attempts: int = 3, pause: float = 30) -> None`
  - `main(argv: list[str] | None = None) -> int`; CLI `python pipeline/build_data.py --out DIR [--input CSV] [--end YYYY-MM-DD] [--min-rows N]`
- Produces the files `hexes.json`, `incidents.json`, `meta.json` in the `--out` directory, in the shapes given under File Structure.

- [ ] **Step 1: Write the failing tests**

Append to `pipeline/tests/test_build_data.py`:

```python
import csv
import json
from collections import Counter


def write_csv(path, rows):
    with open(path, "w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(rows[0].keys()))
        writer.writeheader()
        writer.writerows(rows)


def test_validate_accepts_a_good_feed():
    rows = [make_row()]
    bd.validate(list(rows[0].keys()), rows, END, min_rows=1)


def test_validate_rejects_missing_column():
    rows = [make_row()]
    fields = [name for name in rows[0] if name != "LATITUDE"]
    with pytest.raises(bd.FeedError, match="LATITUDE"):
        bd.validate(fields, rows, END, min_rows=1)


def test_validate_rejects_too_few_rows():
    rows = [make_row()]
    with pytest.raises(bd.FeedError, match="rows"):
        bd.validate(list(rows[0].keys()), rows, END, min_rows=2)


def test_validate_rejects_stale_feed():
    rows = [make_row(REPORT_DAT="11/1/2026, 9:00:00 AM")]
    with pytest.raises(bd.FeedError, match="newest report"):
        bd.validate(list(rows[0].keys()), rows, END, min_rows=1)


def test_load_cluster_names():
    names = bd.load_cluster_names(PIPELINE / "clusters.csv")
    assert len(names) == 46
    assert "cluster 8" in names


def test_build_hexes(cells, cell_index):
    index = cell_index[h3.latlng_to_cell(38.8977, -77.0365, 9)]
    votes = {index: Counter({"cluster 8": 2, "cluster 6": 1})}
    hexes = bd.build_hexes(cells, votes, {"cluster 8": "Downtown, Chinatown"})
    assert hexes["res"] == 9
    assert len(hexes["cells"]) == len(cells)
    cell = hexes["cells"][index]
    assert cell["id"] == cells[index]
    assert cell["name"] == "Downtown, Chinatown"
    assert len(cell["b"]) == 6
    assert -77.2 < cell["b"][0][0] < -76.8 and 38.7 < cell["b"][0][1] < 39.1   # [lng, lat]
    assert 38.7 < cell["c"][0] < 39.1 and -77.2 < cell["c"][1] < -76.8         # [lat, lng]
    assert len(cell["n"]) == 6
    for other in cell["n"]:
        assert index in hexes["cells"][other]["n"]                              # symmetric
    unnamed = next(c for i, c in enumerate(hexes["cells"]) if i != index)
    assert unnamed["name"] is None


def test_main_writes_the_three_files(tmp_path):
    source = tmp_path / "feed.csv"
    write_csv(source, [
        make_row(),
        make_row(START_DATE="6/1/2024, 7:00:00 AM", OFFENSE="burglary"),
        make_row(LATITUDE=ARLINGTON[0], LONGITUDE=ARLINGTON[1]),
    ])
    out = tmp_path / "data"
    code = bd.main(["--input", str(source), "--out", str(out), "--end", "2026-12-07", "--min-rows", "1"])
    assert code == 0
    incidents = json.loads((out / "incidents.json").read_text(encoding="utf-8"))
    hexes = json.loads((out / "hexes.json").read_text(encoding="utf-8"))
    meta = json.loads((out / "meta.json").read_text(encoding="utf-8"))
    assert incidents["day"] == [882, 1799]
    assert incidents["offense"] == [4, 3]
    assert {len(v) for v in incidents.values()} == {2}
    assert all(0 <= h < len(hexes["cells"]) for h in incidents["hex"])
    assert meta["epoch"] == "2022-01-01"
    assert meta["last_day"] == 1799
    assert meta["last_date"] == "2026-12-05"
    assert meta["rows"] == {"downloaded": 3, "kept": 2, "dropped_outside": 1}
    assert [o["label"] for o in meta["offenses"]][:4] == ["homicide", "sex abuse", "assault w/dangerous weapon", "robbery"]
    assert [o["group"] for o in meta["offenses"]] == ["violent"] * 4 + ["property"] * 5
    assert [b["label"] for b in meta["bands"]] == ["Day", "Evening", "Late night"]
    assert sorted(p.name for p in out.iterdir()) == ["hexes.json", "incidents.json", "meta.json"]


def test_main_fails_cleanly_on_a_bad_feed(tmp_path, capsys):
    source = tmp_path / "feed.csv"
    row = make_row()
    del row["LATITUDE"]
    write_csv(source, [row])
    out = tmp_path / "data"
    code = bd.main(["--input", str(source), "--out", str(out), "--end", "2026-12-07", "--min-rows", "1"])
    assert code == 1
    assert "LATITUDE" in capsys.readouterr().err
    assert not (out / "incidents.json").exists()


def test_main_fails_when_too_many_rows_are_unreadable(tmp_path):
    source = tmp_path / "feed.csv"
    write_csv(source, [make_row(), make_row(OFFENSE="jaywalking")])
    code = bd.main(["--input", str(source), "--out", str(tmp_path / "data"), "--end", "2026-12-07", "--min-rows", "1"])
    assert code == 1
```

(2024-06-01 is day 882: 730 days to 2024-01-01, plus 152 days to 1 June in a leap year.)

- [ ] **Step 2: Run the tests to verify they fail**

Run: `.venv/Scripts/python -m pytest pipeline/tests -q`
Expected: 9 failures with `AttributeError: module 'build_data' has no attribute ...`; the 10 tests from Task 1 still pass.

- [ ] **Step 3: Write the implementation**

In `pipeline/build_data.py`, replace the import block at the top with:

```python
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
```

Add these constants below `TIME_FORMAT`:

```python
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
```

Append to the end of the file:

```python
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
    return {"res": RES, "cells": out}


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
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `.venv/Scripts/python -m pytest pipeline/tests -q`
Expected: `19 passed`.

- [ ] **Step 5: Run the pipeline against the live feed**

Run: `.venv/Scripts/python pipeline/build_data.py --out site/data && ls -la site/data`
Expected (takes about two minutes): a line starting `wrote 13…` with roughly 134,000 incidents kept and `dropped_outside` near zero; `hexes.json` about 400 KB, `incidents.json` about 2 MB, `meta.json` under 2 KB. If `dropped_outside` is above 500, stop and investigate the boundary file.

Run: `git status --short`
Expected: `site/data` does not appear (it is ignored).

- [ ] **Step 6: Commit**

```bash
git add pipeline
git commit -m "Add pipeline validation, output files, download and command line"
```

---

### Task 3: Date helpers and counting logic (JavaScript, pure)

**Files:**
- Create: `site/js/dates.js`, `site/js/aggregate.js`
- Test: `site/tests/dates.test.js`, `site/tests/aggregate.test.js`

**Interfaces:**
- Consumes: the data shapes under File Structure. In the browser `inc` is `{hex, offense, band, day}` of typed arrays and `hexes` is the `cells` array from `hexes.json`.
- A **filter** `f` is any object with `offenses: boolean[9]`, `bands: boolean[3]`, `dayFrom: number`, `dayTo: number` (inclusive).
- Produces (`site/js/dates.js`):
  - `dayToDate(day) -> Date` (UTC), `utcToDay(year, monthIndex, dayOfMonth) -> number`
  - `yearStarts(lastDay) -> [{year, startDay}]` from 2022 to the year of `lastDay`
  - `presetRange(lastDay, months | null) -> {dayFrom, dayTo}`
  - `monthIndexOfDay(day) -> number` (0 = Jan 2022), `monthStartDay(mi)`, `monthEndDay(mi)`
  - `formatDay(day) -> "Dec 7, 2026"`, `formatMonth(mi) -> "Dec 2026"`
- Produces (`site/js/aggregate.js`):
  - `NEIGHBOR_WEIGHT = 0.5`
  - `ownCounts(inc, nHex, f, {allBands = false} = {}) -> Int32Array`
  - `areaCounts(own, hexes) -> Int32Array`
  - `weightedScores(own, hexes, w = NEIGHBOR_WEIGHT) -> Float64Array`
  - `classBreaks(scores) -> number[4]`, `classOf(score, breaks) -> 0..5`
  - `percentileOf(scores, i) -> integer 0..100`
  - `summarize(inc, f, cells: Set<number> | null, starts) -> {total, byOffense: number[], byBand: number[3], byYear: [{year, count}]}`
  - `nearestHex(hexes, lat, lng) -> {index, meters}`

- [ ] **Step 1: Write the failing tests**

Create `site/tests/dates.test.js`:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  dayToDate, utcToDay, yearStarts, presetRange,
  monthIndexOfDay, monthStartDay, monthEndDay, formatDay, formatMonth,
} from '../js/dates.js';

const LAST = 1801; // 2026-12-07

test('day numbers count from 2022-01-01', () => {
  assert.equal(utcToDay(2022, 0, 1), 0);
  assert.equal(utcToDay(2026, 11, 7), LAST);
  assert.equal(dayToDate(LAST).toISOString().slice(0, 10), '2026-12-07');
});

test('yearStarts lists each year through the last day', () => {
  assert.deepEqual(yearStarts(LAST), [
    { year: 2022, startDay: 0 },
    { year: 2023, startDay: 365 },
    { year: 2024, startDay: 730 },
    { year: 2025, startDay: 1096 },
    { year: 2026, startDay: 1461 },
  ]);
});

test('presetRange covers whole months back from the last day', () => {
  assert.deepEqual(presetRange(LAST, 24), { dayFrom: 1072, dayTo: LAST }); // from 2024-12-08
  assert.deepEqual(presetRange(LAST, 12), { dayFrom: 1437, dayTo: LAST }); // from 2025-12-08
  assert.deepEqual(presetRange(LAST, null), { dayFrom: 0, dayTo: LAST });
  assert.deepEqual(presetRange(100, 24), { dayFrom: 0, dayTo: 100 });      // never before day 0
});

test('month helpers', () => {
  assert.equal(monthIndexOfDay(0), 0);
  assert.equal(monthIndexOfDay(LAST), 59);
  assert.equal(monthStartDay(59), 1795);
  assert.equal(monthEndDay(59), 1825);
  assert.equal(monthEndDay(1), 58); // 28 Feb 2022
});

test('formatting', () => {
  assert.equal(formatDay(LAST), 'Dec 7, 2026');
  assert.equal(formatMonth(59), 'Dec 2026');
});
```

Create `site/tests/aggregate.test.js`:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  NEIGHBOR_WEIGHT, ownCounts, areaCounts, weightedScores,
  classBreaks, classOf, percentileOf, summarize, nearestHex,
} from '../js/aggregate.js';

// Three hexagons in a row: 0 - 1 - 2.
const hexes = [
  { n: [1], c: [38.90, -77.03] },
  { n: [0, 2], c: [38.91, -77.03] },
  { n: [1], c: [38.92, -77.03] },
];
const inc = {
  hex:     [0, 0, 1, 2, 2, 2],
  offense: [3, 5, 3, 3, 0, 3],
  band:    [0, 0, 1, 2, 2, 0],
  day:     [10, 10, 400, 800, 800, 900],
};
const violent = [true, true, true, true, false, false, false, false, false];
const all = { offenses: violent, bands: [true, true, true], dayFrom: 0, dayTo: 1000 };
const starts = [{ year: 2022, startDay: 0 }, { year: 2023, startDay: 365 }, { year: 2024, startDay: 730 }];

test('ownCounts applies offense, band and period filters', () => {
  assert.deepEqual([...ownCounts(inc, 3, all)], [1, 1, 3]);
  assert.deepEqual([...ownCounts(inc, 3, { ...all, bands: [true, false, false] })], [1, 0, 1]);
  assert.deepEqual([...ownCounts(inc, 3, { ...all, dayTo: 500 })], [1, 1, 0]);
  assert.deepEqual([...ownCounts(inc, 3, { ...all, dayFrom: 10, dayTo: 10 })], [1, 0, 0]);
});

test('ownCounts can ignore the band filter', () => {
  const f = { ...all, bands: [true, false, false] };
  assert.deepEqual([...ownCounts(inc, 3, f, { allBands: true })], [1, 1, 3]);
});

test('areaCounts adds the neighbours', () => {
  assert.deepEqual([...areaCounts(Int32Array.from([1, 1, 3]), hexes)], [2, 5, 4]);
});

test('weightedScores gives neighbours half weight', () => {
  assert.equal(NEIGHBOR_WEIGHT, 0.5);
  assert.deepEqual([...weightedScores(Int32Array.from([1, 1, 3]), hexes)], [1.5, 3, 3.5]);
  assert.deepEqual([...weightedScores(Int32Array.from([1, 1, 3]), hexes, 1)], [2, 5, 4]);
});

test('classBreaks are quintiles of the non-zero scores', () => {
  assert.deepEqual(classBreaks([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 0]), [2, 4, 6, 8]);
  assert.deepEqual(classBreaks([0, 0]), [Infinity, Infinity, Infinity, Infinity]);
});

test('classOf maps a score to 0 (none) or 1 to 5', () => {
  const breaks = [2, 4, 6, 8];
  assert.deepEqual([0, 1, 2, 3, 4, 5, 8, 9, 10].map(s => classOf(s, breaks)), [0, 1, 1, 2, 2, 3, 4, 5, 5]);
  // Heavy ties at the bottom stay in the lightest class.
  assert.equal(classOf(0.5, [0.5, 0.5, 0.5, 1]), 1);
  assert.equal(classOf(1.5, [0.5, 0.5, 0.5, 1]), 5);
});

test('breaks from all bands do not move when a band is turned off', () => {
  const night = { ...all, bands: [false, false, true] };
  const breaksAll = classBreaks(weightedScores(ownCounts(inc, 3, all), hexes));
  const breaksNight = classBreaks(weightedScores(ownCounts(inc, 3, night, { allBands: true }), hexes));
  assert.deepEqual(breaksNight, breaksAll);
});

test('percentileOf is the share of cells with a lower score', () => {
  const scores = [1.5, 3, 3.5];
  assert.deepEqual([0, 1, 2].map(i => percentileOf(scores, i)), [0, 33, 66]);
});

test('summarize citywide', () => {
  const s = summarize(inc, all, null, starts);
  assert.equal(s.total, 5);
  assert.deepEqual(s.byOffense, [1, 0, 0, 4, 0, 0, 0, 0, 0]);
  assert.deepEqual(s.byBand, [2, 1, 2]);
  assert.deepEqual(s.byYear, [{ year: 2022, count: 1 }, { year: 2023, count: 1 }, { year: 2024, count: 3 }]);
});

test('summarize: band chart ignores the band filter, year chart ignores the period', () => {
  const f = { ...all, bands: [true, false, false], dayTo: 500 };
  const s = summarize(inc, f, null, starts);
  assert.equal(s.total, 1);
  assert.deepEqual(s.byBand, [1, 1, 0]);
  assert.deepEqual(s.byYear.map(y => y.count), [1, 0, 1]);
});

test('summarize can be limited to a set of cells', () => {
  assert.equal(summarize(inc, all, new Set([2]), starts).total, 3);
  assert.equal(summarize(inc, all, new Set([0, 1]), starts).total, 2);
});

test('nearestHex finds the closest centre and its distance in metres', () => {
  const near = nearestHex(hexes, 38.9001, -77.03);
  assert.equal(near.index, 0);
  assert.ok(near.meters > 5 && near.meters < 20);
  assert.ok(nearestHex(hexes, 39.5, -77.03).meters > 300);
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `node --test "site/tests/*.test.js"`
Expected: both files fail with `ERR_MODULE_NOT_FOUND` for `dates.js` and `aggregate.js`.

- [ ] **Step 3: Write `site/js/dates.js`**

```js
// Day numbers count from 2022-01-01 (day 0). All arithmetic is in UTC so that
// daylight-saving changes cannot shift a date.
const EPOCH_MS = Date.UTC(2022, 0, 1);
const DAY_MS = 86400000;

export function dayToDate(day) {
  return new Date(EPOCH_MS + day * DAY_MS);
}

export function utcToDay(year, monthIndex, dayOfMonth) {
  return Math.round((Date.UTC(year, monthIndex, dayOfMonth) - EPOCH_MS) / DAY_MS);
}

export function yearStarts(lastDay) {
  const out = [];
  const lastYear = dayToDate(lastDay).getUTCFullYear();
  for (let year = 2022; year <= lastYear; year++) out.push({ year, startDay: utcToDay(year, 0, 1) });
  return out;
}

// months === null means "everything since 2022".
export function presetRange(lastDay, months) {
  if (months === null) return { dayFrom: 0, dayTo: lastDay };
  const d = dayToDate(lastDay);
  const from = utcToDay(d.getUTCFullYear(), d.getUTCMonth() - months, d.getUTCDate() + 1);
  return { dayFrom: Math.max(0, from), dayTo: lastDay };
}

export function monthIndexOfDay(day) {
  const d = dayToDate(day);
  return (d.getUTCFullYear() - 2022) * 12 + d.getUTCMonth();
}

export function monthStartDay(monthIndex) {
  return utcToDay(2022, monthIndex, 1);
}

export function monthEndDay(monthIndex) {
  return utcToDay(2022, monthIndex + 1, 0);
}

export function formatDay(day) {
  return dayToDate(day).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
}

export function formatMonth(monthIndex) {
  return new Date(Date.UTC(2022, monthIndex, 1)).toLocaleDateString('en-US', { year: 'numeric', month: 'short', timeZone: 'UTC' });
}
```

- [ ] **Step 4: Write `site/js/aggregate.js`**

```js
// Pure counting logic. No DOM, no network: everything here is unit-tested.
export const NEIGHBOR_WEIGHT = 0.5;

export function ownCounts(inc, nHex, f, { allBands = false } = {}) {
  const out = new Int32Array(nHex);
  for (let i = 0; i < inc.hex.length; i++) {
    if (!f.offenses[inc.offense[i]]) continue;
    if (!allBands && !f.bands[inc.band[i]]) continue;
    if (inc.day[i] < f.dayFrom || inc.day[i] > f.dayTo) continue;
    out[inc.hex[i]]++;
  }
  return out;
}

export function areaCounts(own, hexes) {
  const out = new Int32Array(own.length);
  for (let i = 0; i < own.length; i++) {
    let sum = own[i];
    for (const j of hexes[i].n) sum += own[j];
    out[i] = sum;
  }
  return out;
}

export function weightedScores(own, hexes, w = NEIGHBOR_WEIGHT) {
  const out = new Float64Array(own.length);
  for (let i = 0; i < own.length; i++) {
    let around = 0;
    for (const j of hexes[i].n) around += own[j];
    out[i] = own[i] + w * around;
  }
  return out;
}

// Four upper bounds that split the non-zero scores into five groups of
// roughly equal size. A score belongs to class 1 + (number of breaks below it).
export function classBreaks(scores) {
  const v = Array.from(scores).filter(s => s > 0).sort((a, b) => a - b);
  if (v.length === 0) return [Infinity, Infinity, Infinity, Infinity];
  return [1, 2, 3, 4].map(k => v[Math.max(0, Math.ceil((v.length * k) / 5) - 1)]);
}

export function classOf(score, breaks) {
  if (score <= 0) return 0;
  let cls = 1;
  for (const b of breaks) if (score > b) cls++;
  return cls;
}

export function percentileOf(scores, i) {
  let lower = 0;
  for (let k = 0; k < scores.length; k++) if (scores[k] < scores[i]) lower++;
  return Math.floor((lower / scores.length) * 100);
}

// cells: null for the whole city, or a Set of hexagon indices.
// byBand ignores the band filter; byYear ignores the period filter.
export function summarize(inc, f, cells, starts) {
  const byOffense = new Array(f.offenses.length).fill(0);
  const byBand = new Array(f.bands.length).fill(0);
  const byYear = starts.map(s => ({ year: s.year, count: 0 }));
  let total = 0;
  for (let i = 0; i < inc.hex.length; i++) {
    if (cells && !cells.has(inc.hex[i])) continue;
    if (!f.offenses[inc.offense[i]]) continue;
    const inBand = f.bands[inc.band[i]];
    const inPeriod = inc.day[i] >= f.dayFrom && inc.day[i] <= f.dayTo;
    if (inPeriod) byBand[inc.band[i]]++;
    if (inBand) {
      let y = starts.length - 1;
      while (y > 0 && inc.day[i] < starts[y].startDay) y--;
      byYear[y].count++;
    }
    if (inBand && inPeriod) {
      total++;
      byOffense[inc.offense[i]]++;
    }
  }
  return { total, byOffense, byBand, byYear };
}

export function nearestHex(hexes, lat, lng) {
  const RAD = Math.PI / 180;
  const EARTH = 6371000;
  const cos = Math.cos(lat * RAD);
  let index = -1;
  let best = Infinity;
  for (let i = 0; i < hexes.length; i++) {
    const dy = (hexes[i].c[0] - lat) * RAD * EARTH;
    const dx = (hexes[i].c[1] - lng) * RAD * EARTH * cos;
    const d = dx * dx + dy * dy;
    if (d < best) { best = d; index = i; }
  }
  return { index, meters: Math.sqrt(best) };
}
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `node --test "site/tests/*.test.js"`
Expected: `# pass 17`, `# fail 0`.

- [ ] **Step 6: Commit**

```bash
git add site/js/dates.js site/js/aggregate.js site/tests
git commit -m "Add date helpers and counting logic with tests"
```

---

### Task 4: Page state and shareable URLs (JavaScript, pure)

**Files:**
- Create: `site/js/state.js`
- Test: `site/tests/state.test.js`

**Interfaces:**
- Consumes: `presetRange` from `site/js/dates.js`; `meta` (`last_day`, `offenses`, `bands`) and `hexes` (each with `id`).
- Produces (`site/js/state.js`):
  - `PRESETS = { '12': 12, '24': 24, all: null }`
  - **state** object: `{ offenses: boolean[9], bands: boolean[3], preset: '12' | '24' | 'all' | 'custom', dayFrom, dayTo, selected: number | null }`. A state is also a valid filter for `aggregate.js`.
  - `defaultState(meta) -> state`
  - `encodeState(state, hexes) -> string` such as `o=0123&b=012&p=24&h=892aa845a1bffff`
  - `decodeState(hash, meta, hexes) -> state` (invalid parts fall back to the default)

- [ ] **Step 1: Write the failing tests**

Create `site/tests/state.test.js`:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { PRESETS, defaultState, encodeState, decodeState } from '../js/state.js';

const meta = {
  last_day: 1801,
  offenses: [
    ...Array.from({ length: 4 }, () => ({ group: 'violent' })),
    ...Array.from({ length: 5 }, () => ({ group: 'property' })),
  ],
  bands: [{}, {}, {}],
};
const hexes = [{ id: 'aaa' }, { id: 'bbb' }, { id: 'ccc' }];
const VIOLENT = [true, true, true, true, false, false, false, false, false];

test('default state is violent crime, all bands, last 24 months', () => {
  assert.deepEqual(defaultState(meta), {
    offenses: VIOLENT, bands: [true, true, true], preset: '24', dayFrom: 1072, dayTo: 1801, selected: null,
  });
  assert.deepEqual(Object.keys(PRESETS), ['12', '24', 'all']);
});

test('encodeState writes a compact string', () => {
  assert.equal(encodeState(defaultState(meta), hexes), 'o=0123&b=012&p=24');
  const s = { ...defaultState(meta), preset: 'custom', dayFrom: 100, dayTo: 200, selected: 1 };
  assert.equal(encodeState(s, hexes), 'o=0123&b=012&p=c100-200&h=bbb');
});

test('decodeState round-trips', () => {
  const s = {
    offenses: [false, false, false, true, true, false, false, false, false],
    bands: [false, true, true], preset: 'custom', dayFrom: 365, dayTo: 729, selected: 2,
  };
  assert.deepEqual(decodeState('#' + encodeState(s, hexes), meta, hexes), s);
  const all = { ...defaultState(meta), preset: 'all', dayFrom: 0, dayTo: 1801 };
  assert.deepEqual(decodeState(encodeState(all, hexes), meta, hexes), all);
});

test('decodeState falls back to defaults for anything invalid', () => {
  const d = defaultState(meta);
  assert.deepEqual(decodeState('', meta, hexes), d);
  assert.deepEqual(decodeState('#o=xyz&b=9&p=toString&h=nope', meta, hexes), d);
  assert.deepEqual(decodeState('#p=c500-100', meta, hexes), d);   // from after to
  assert.deepEqual(decodeState('#p=c0-99999', meta, hexes), d);   // beyond the data
  assert.deepEqual(decodeState('#b=', meta, hexes), d);           // no band at all
});

test('decodeState accepts an empty offense list', () => {
  assert.deepEqual(decodeState('#o=', meta, hexes).offenses, new Array(9).fill(false));
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test "site/tests/state.test.js"`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `state.js`.

- [ ] **Step 3: Write `site/js/state.js`**

```js
import { presetRange } from './dates.js';

export const PRESETS = { '12': 12, '24': 24, all: null };

export function defaultState(meta) {
  return {
    offenses: meta.offenses.map(o => o.group === 'violent'),
    bands: meta.bands.map(() => true),
    preset: '24',
    ...presetRange(meta.last_day, 24),
    selected: null,
  };
}

const indices = flags => flags.map((on, i) => (on ? i : '')).join('');

function flagsFrom(text, length) {
  const out = new Array(length).fill(false);
  for (const ch of text) out[Number(ch)] = true;
  return out;
}

export function encodeState(state, hexes) {
  const period = state.preset === 'custom' ? `c${state.dayFrom}-${state.dayTo}` : state.preset;
  const parts = [`o=${indices(state.offenses)}`, `b=${indices(state.bands)}`, `p=${period}`];
  if (state.selected !== null) parts.push(`h=${hexes[state.selected].id}`);
  return parts.join('&');
}

export function decodeState(hash, meta, hexes) {
  const state = defaultState(meta);
  const q = new URLSearchParams(hash.replace(/^#/, ''));

  const o = q.get('o');
  if (o !== null && new RegExp(`^[0-${meta.offenses.length - 1}]*$`).test(o)) {
    state.offenses = flagsFrom(o, meta.offenses.length);
  }
  const b = q.get('b');
  if (b !== null && new RegExp(`^[0-${meta.bands.length - 1}]+$`).test(b)) {
    state.bands = flagsFrom(b, meta.bands.length);
  }
  const p = q.get('p');
  if (p !== null && Object.hasOwn(PRESETS, p)) {
    state.preset = p;
    Object.assign(state, presetRange(meta.last_day, PRESETS[p]));
  } else if (p !== null) {
    const m = /^c(\d+)-(\d+)$/.exec(p);
    if (m && Number(m[1]) <= Number(m[2]) && Number(m[2]) <= meta.last_day) {
      state.preset = 'custom';
      state.dayFrom = Number(m[1]);
      state.dayTo = Number(m[2]);
    }
  }
  const h = q.get('h');
  if (h !== null) {
    const index = hexes.findIndex(x => x.id === h);
    if (index >= 0) state.selected = index;
  }
  return state;
}
```

- [ ] **Step 4: Run all JavaScript tests to verify they pass**

Run: `node --test "site/tests/*.test.js"`
Expected: `# pass 22`, `# fail 0`.

- [ ] **Step 5: Commit**

```bash
git add site/js/state.js site/tests/state.test.js
git commit -m "Add page state with shareable URL encoding"
```

---

### Task 5: The page and the shaded map

**Files:**
- Create: `site/vendor/maplibre-gl.js`, `site/vendor/maplibre-gl.css` (downloaded)
- Create: `site/index.html`, `site/style.css`
- Create: `site/js/dom.js`, `site/js/data.js`, `site/js/map.js`, `site/js/main.js`

**Interfaces:**
- Consumes: `ownCounts`, `areaCounts`, `weightedScores`, `classBreaks`, `classOf` from `aggregate.js`; `formatDay` from `dates.js`; `decodeState`, `encodeState` from `state.js`; the files in `site/data/` from Task 2.
- Produces:
  - `site/js/dom.js`: `el(tag, props = {}, children = []) -> HTMLElement` (props: `class`, `text`, `on<event>` handlers, anything else set as an attribute; `false`/`null` attributes are skipped); `fmt(n) -> string` with thousands separators.
  - `site/js/data.js`: `loadData(base = 'data/') -> Promise<{meta, hexes, inc}>` with `inc` as typed arrays.
  - `site/js/map.js`: `RAMP: string[5]`; `renderLegend(el)`; `createMap(container, hexes, {onSelect(i), describe(i) -> Node}) -> Promise<{setClasses(classes), setSelected(i | null), focus(i)}>`.
  - `site/js/main.js`: `start()`, with an inner `render()` that later tasks extend.
  - Page element ids used by later tasks: `filters`, `panel`, `search`, `search-input`, `search-msg`, `map`, `legend`, `footer`, `fatal`.

- [ ] **Step 1: Vendor MapLibre 5.24.1 and verify the files**

```bash
mkdir -p site/vendor
curl -sSL -o site/vendor/maplibre-gl.js  https://unpkg.com/maplibre-gl@5.24.1/dist/maplibre-gl.js
curl -sSL -o site/vendor/maplibre-gl.css https://unpkg.com/maplibre-gl@5.24.1/dist/maplibre-gl.css
sha256sum site/vendor/maplibre-gl.js site/vendor/maplibre-gl.css
```

Expected:

```
a9c9e2aa36d4d5b63b131f27c1272f1a28883eeecc0eddd1e0dbfae4033bc7c9 *site/vendor/maplibre-gl.js
ab1e70d59ec40465bae7e7030da2f3ccf28133fd502e62bd598eefbadfd7a732 *site/vendor/maplibre-gl.css
```

If either hash differs, stop: the download is not the expected release.

- [ ] **Step 2: Write `site/index.html`**

```html
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Crime in Washington, DC: where incidents happen</title>
  <link rel="stylesheet" href="vendor/maplibre-gl.css">
  <link rel="stylesheet" href="style.css">
</head>
<body>
  <header class="top">
    <h1>Crime in Washington, DC</h1>
    <form id="search" class="search" role="search">
      <label for="search-input" class="visually-hidden">Find a DC address</label>
      <input id="search-input" type="search" placeholder="Find a DC address" autocomplete="off">
      <button type="submit">Go</button>
      <p id="search-msg" class="search-msg" role="status"></p>
    </form>
  </header>
  <section id="filters" class="filters" aria-label="Filters"></section>
  <main class="layout">
    <div class="map-wrap">
      <div id="map"></div>
      <div id="legend" class="legend"></div>
    </div>
    <aside id="panel" class="panel" aria-live="polite"></aside>
  </main>
  <div id="fatal" class="fatal" hidden></div>
  <footer id="footer" class="footer"></footer>
  <script src="vendor/maplibre-gl.js"></script>
  <script type="module" src="js/main.js"></script>
</body>
</html>
```

- [ ] **Step 3: Write `site/style.css`**

This is the complete stylesheet, including the rules for the filter bar, side panel and search that later tasks fill in.

```css
:root {
  --surface: #ffffff;
  --page: #f6f6f4;
  --text: #191919;
  --text-2: #666666;
  --line: #dedede;
  --accent: #257de0;
  --accent-soft: #9dc8f7;
}

* { box-sizing: border-box; }
[hidden] { display: none !important; }
html, body { height: 100%; margin: 0; }
body {
  display: flex;
  flex-direction: column;
  font: 15px/1.4 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  color: var(--text);
  background: var(--page);
}
button, input { font: inherit; }
button { cursor: pointer; }
.visually-hidden {
  position: absolute; width: 1px; height: 1px; overflow: hidden;
  clip: rect(0 0 0 0); white-space: nowrap;
}

/* Header and search */
.top {
  display: flex; flex-wrap: wrap; align-items: center; gap: 8px 24px;
  padding: 10px 16px; background: var(--surface); border-bottom: 1px solid var(--line);
}
.top h1 { margin: 0; font-size: 18px; }
.search { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-left: auto; }
.search input {
  width: 16rem; max-width: 60vw; padding: 6px 8px;
  border: 1px solid var(--line); border-radius: 6px;
}
.search button, .chip, .close {
  padding: 5px 10px; border: 1px solid var(--line); border-radius: 6px;
  background: var(--surface); color: var(--text);
}
.search-msg { flex-basis: 100%; margin: 0; font-size: 13px; color: var(--text-2); }
.search-msg:empty { display: none; }

/* Filter bar */
.filters {
  display: flex; flex-wrap: wrap; gap: 10px 28px;
  padding: 10px 16px; background: var(--surface); border-bottom: 1px solid var(--line);
}
.filter-group { display: flex; flex-direction: column; gap: 6px; }
.filter-group h2 {
  margin: 0; font-size: 12px; font-weight: 600; letter-spacing: .04em;
  text-transform: uppercase; color: var(--text-2);
}
.row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; }
.chip[aria-pressed="true"] { background: var(--text); border-color: var(--text); color: #ffffff; }
.chip small { font-weight: 400; opacity: .8; }
.check { display: inline-flex; align-items: center; gap: 4px; font-size: 13px; }
.range-label { font-size: 13px; color: var(--text-2); }
.filters input[type="range"] { width: 8rem; }

/* Map and panel */
.layout { flex: 1; min-height: 0; display: grid; grid-template-columns: 1fr 360px; }
.map-wrap { position: relative; min-height: 420px; }
#map { position: absolute; inset: 0; }
.legend {
  position: absolute; left: 10px; bottom: 28px;
  display: flex; align-items: center; gap: 6px;
  padding: 6px 8px; font-size: 12px;
  background: rgba(255, 255, 255, .92); border: 1px solid var(--line); border-radius: 6px;
}
.legend .swatches { display: flex; }
.legend .swatch { width: 22px; height: 12px; }
.tip { font-size: 13px; }

.panel { overflow: auto; padding: 14px 16px; background: var(--surface); border-left: 1px solid var(--line); }
.panel-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
.panel h2 { margin: 0; font-size: 17px; }
.panel h3 { margin: 18px 0 6px; font-size: 13px; font-weight: 600; color: var(--text-2); }
.headline { margin: 6px 0 0; }
.headline strong { font-size: 22px; }
.compare { margin: 4px 0 0; color: var(--text-2); }

/* Bar charts: one hue, thin bars, value at the tip */
.bars { display: grid; gap: 5px; }
.bar-row { display: grid; grid-template-columns: 9.5rem 1fr; align-items: center; gap: 8px; font-size: 13px; }
.bar-row.muted { opacity: .45; }
.bar-track { display: flex; align-items: center; gap: 6px; }
.bar-fill { flex: none; height: 14px; min-width: 1px; background: var(--accent); border-radius: 0 4px 4px 0; }
.bar-fill.partial { background: var(--accent-soft); }
.bar-value { font-variant-numeric: tabular-nums; }

.footer {
  padding: 8px 16px; font-size: 12px; color: var(--text-2);
  background: var(--surface); border-top: 1px solid var(--line);
}
.footer p { margin: 2px 0; }
.footer a { color: inherit; }
.fatal {
  margin: 40px auto; max-width: 30rem; padding: 16px;
  background: var(--surface); border: 1px solid var(--line); border-radius: 8px;
}

@media (max-width: 800px) {
  html, body { height: auto; }
  .layout { display: block; }
  .map-wrap { height: 60vh; }
  .panel { border-left: 0; border-top: 1px solid var(--line); }
  .search { margin-left: 0; }
}
```

- [ ] **Step 4: Write `site/js/dom.js`**

```js
// el('button', { class: 'chip', text: 'All', onclick: fn }, [child, ...])
export function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (value !== false && value != null) node.setAttribute(key, value === true ? '' : value);
  }
  for (const child of [].concat(children)) if (child) node.append(child);
  return node;
}

export function fmt(n) {
  return n.toLocaleString('en-US');
}
```

- [ ] **Step 5: Write `site/js/data.js`**

```js
async function getJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response.json();
}

export async function loadData(base = 'data/') {
  const [meta, hexFile, raw] = await Promise.all([
    getJson(base + 'meta.json'),
    getJson(base + 'hexes.json'),
    getJson(base + 'incidents.json'),
  ]);
  const inc = {
    hex: Int16Array.from(raw.hex),
    offense: Uint8Array.from(raw.offense),
    band: Uint8Array.from(raw.band),
    day: Uint16Array.from(raw.day),
  };
  return { meta, hexes: hexFile.cells, inc };
}
```

- [ ] **Step 6: Write `site/js/map.js`**

```js
import { el } from './dom.js';

// `maplibregl` is a global from vendor/maplibre-gl.js.
const STYLE_URL = 'https://tiles.openfreemap.org/styles/positron';
const BLANK_STYLE = {
  version: 8,
  sources: {},
  layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#f2f2f0' } }],
};
const DC_BOUNDS = [[-77.12, 38.79], [-76.91, 39.0]];

// One hue, light to dark: classes 1 to 5.
export const RAMP = ['#cce3fd', '#84b9f3', '#338ced', '#1b64be', '#0e3d7e'];

export function renderLegend(root) {
  root.replaceChildren(
    el('span', { text: 'Lower' }),
    el('span', { class: 'swatches' }, RAMP.map(color => el('span', { class: 'swatch', style: `background:${color}` }))),
    el('span', { text: 'Higher' }),
  );
}

// If the basemap cannot be fetched, the hexagons still draw on a plain background.
async function resolveStyle() {
  try {
    const response = await fetch(STYLE_URL);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } catch (err) {
    console.warn('basemap unavailable, using a blank background', err);
    return BLANK_STYLE;
  }
}

export async function createMap(container, hexes, { onSelect, describe }) {
  const map = new maplibregl.Map({
    container,
    style: await resolveStyle(),
    bounds: DC_BOUNDS,
    fitBoundsOptions: { padding: 20 },
  });
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-left');
  await new Promise(resolve => map.once('load', resolve));

  // Feature ids are index + 1, so that no feature has the id 0.
  map.addSource('hexes', {
    type: 'geojson',
    data: {
      type: 'FeatureCollection',
      features: hexes.map((hex, i) => ({
        type: 'Feature',
        id: i + 1,
        properties: {},
        geometry: { type: 'Polygon', coordinates: [[...hex.b, hex.b[0]]] },
      })),
    },
  });
  const cls = ['coalesce', ['feature-state', 'cls'], 0];
  const firstLabel = map.getStyle().layers.find(layer => layer.type === 'symbol')?.id;
  map.addLayer({
    id: 'hex-fill',
    type: 'fill',
    source: 'hexes',
    paint: {
      'fill-color': ['match', cls, 1, RAMP[0], 2, RAMP[1], 3, RAMP[2], 4, RAMP[3], 5, RAMP[4], 'rgba(0,0,0,0)'],
      'fill-opacity': 0.7,
    },
  }, firstLabel);
  map.addLayer({
    id: 'hex-selected',
    type: 'line',
    source: 'hexes',
    paint: {
      'line-color': '#191919',
      'line-width': ['case', ['boolean', ['feature-state', 'sel'], false], 3, 0],
    },
  }, firstLabel);

  const popup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 8 });
  map.on('mousemove', 'hex-fill', event => {
    map.getCanvas().style.cursor = 'pointer';
    popup.setLngLat(event.lngLat).setDOMContent(describe(event.features[0].id - 1)).addTo(map);
  });
  map.on('mouseleave', 'hex-fill', () => {
    map.getCanvas().style.cursor = '';
    popup.remove();
  });
  map.on('click', 'hex-fill', event => onSelect(event.features[0].id - 1));

  let selected = null;
  return {
    setClasses(classes) {
      for (let i = 0; i < classes.length; i++) {
        map.setFeatureState({ source: 'hexes', id: i + 1 }, { cls: classes[i] });
      }
    },
    setSelected(i) {
      if (selected !== null) map.setFeatureState({ source: 'hexes', id: selected + 1 }, { sel: false });
      selected = i;
      if (i !== null) map.setFeatureState({ source: 'hexes', id: i + 1 }, { sel: true });
    },
    focus(i) {
      map.flyTo({ center: [hexes[i].c[1], hexes[i].c[0]], zoom: Math.max(map.getZoom(), 14) });
    },
  };
}
```

- [ ] **Step 7: Write `site/js/main.js`**

```js
import { loadData } from './data.js';
import { ownCounts, areaCounts, weightedScores, classBreaks, classOf } from './aggregate.js';
import { formatDay } from './dates.js';
import { decodeState, encodeState } from './state.js';
import { createMap, renderLegend } from './map.js';
import { el, fmt } from './dom.js';

function fatal(message) {
  const box = document.getElementById('fatal');
  box.textContent = message;
  box.hidden = false;
  document.querySelector('.layout').hidden = true;
  document.getElementById('filters').hidden = true;
}

function renderFooter(root, meta) {
  const link = (text, href) => el('a', { href, target: '_blank', rel: 'noopener', text });
  root.replaceChildren(
    el('p', {}, [
      `Data through ${formatDay(meta.last_day)}. Source: `,
      link('DC Open Data, Metropolitan Police Department', 'https://opendata.dc.gov/'),
      '. Address search by ',
      link('OpenStreetMap Nominatim', 'https://nominatim.openstreetmap.org/'),
      ', © OpenStreetMap contributors.',
    ]),
    el('p', { text: 'The map shows where reported crime occurs, not the risk per resident: areas with many visitors appear darker.' }),
    el('p', { text: 'Time of day is when the crime began. For thefts discovered later it is the victim’s estimate.' }),
  );
}

async function start() {
  let data;
  try {
    data = await loadData();
  } catch (err) {
    console.error(err);
    fatal('The crime data could not be loaded. Please try again later.');
    return;
  }
  const { meta, hexes, inc } = data;
  const state = decodeState(location.hash, meta, hexes);
  let own = new Int32Array(hexes.length);
  let area = own;

  const describe = i => el('div', { class: 'tip' }, [
    el('strong', { text: hexes[i].name || 'Washington, DC' }),
    el('div', { text: `${fmt(own[i])} here · ${fmt(area[i])} within about 500 m` }),
  ]);
  const select = i => {
    state.selected = i;
    render();
  };

  const map = await createMap('map', hexes, { onSelect: select, describe });
  renderLegend(document.getElementById('legend'));
  renderFooter(document.getElementById('footer'), meta);

  function render() {
    own = ownCounts(inc, hexes.length, state);
    area = areaCounts(own, hexes);
    const scores = weightedScores(own, hexes);
    const breaks = classBreaks(weightedScores(ownCounts(inc, hexes.length, state, { allBands: true }), hexes));
    map.setClasses(Uint8Array.from(scores, score => classOf(score, breaks)));
    map.setSelected(state.selected);
    history.replaceState(null, '', '#' + encodeState(state, hexes));
  }

  render();
  if (state.selected !== null) map.focus(state.selected);
}

start();
```

- [ ] **Step 8: Check the page in a browser**

Run: `.venv/Scripts/python -m http.server 8000 --directory site` (leave it running) and open `http://localhost:8000`.

Verify each of these:

1. The map shows DC on a grey basemap with blue hexagons; darker areas are visible and street names remain readable on top of the hexagons.
2. The legend at the bottom left reads "Lower", five swatches light to dark, "Higher".
3. Hovering a hexagon shows a neighbourhood name and a line like `4 here · 17 within about 500 m`.
4. Clicking a hexagon outlines it in black and the address bar gains `&h=<id>`. Reloading keeps the outline and zooms to it.
5. The footer shows `Data through <date>` and the two notes.
6. The browser console has no errors.
7. Stop the server, rename `site/data/meta.json` to `meta.json.off`, restart, reload: the page shows "The crime data could not be loaded. Please try again later." and no map. Rename the file back.

The lightest class must be distinguishable from an unshaded area. If it is not, raise `'fill-opacity'` in `map.js` from `0.7` to `0.8` and check again.

- [ ] **Step 9: Run all tests and commit**

Run: `node --test "site/tests/*.test.js"`
Expected: `# pass 22`, `# fail 0`.

```bash
git add site
git commit -m "Add the page shell and the shaded hexagon map"
```

---

### Task 6: Filter bar

**Files:**
- Create: `site/js/filters.js`
- Modify: `site/js/main.js`

**Interfaces:**
- Consumes: `el` from `dom.js`; `presetRange`, `monthIndexOfDay`, `monthStartDay`, `monthEndDay`, `formatMonth` from `dates.js`; `PRESETS` from `state.js`; the state object; `render()` in `main.js`.
- Produces: `createFilters(root, meta, state, onChange)` in `site/js/filters.js`. It builds the controls inside `root`, mutates `state` in place when the visitor changes something, and then calls `onChange()`.

- [ ] **Step 1: Write `site/js/filters.js`**

```js
import { el } from './dom.js';
import { presetRange, monthIndexOfDay, monthStartDay, monthEndDay, formatMonth } from './dates.js';
import { PRESETS } from './state.js';

const GROUPS = [
  ['Violent', group => group === 'violent'],
  ['Property', group => group === 'property'],
  ['All', () => true],
];
const PRESET_LABELS = [['12', '12 months'], ['24', '24 months'], ['all', 'Since 2022']];

export function createFilters(root, meta, state, onChange) {
  const lastMonth = monthIndexOfDay(meta.last_day);

  const groupButtons = GROUPS.map(([label, test]) => {
    const wanted = meta.offenses.map(o => test(o.group));
    const button = el('button', {
      type: 'button', class: 'chip', text: label,
      onclick: () => { state.offenses = [...wanted]; changed(); },
    });
    return { button, wanted };
  });

  const offenseBoxes = meta.offenses.map((offense, i) => {
    const box = el('input', { type: 'checkbox', onchange: () => { state.offenses[i] = box.checked; changed(); } });
    return { box, label: el('label', { class: 'check' }, [box, el('span', { text: offense.label })]) };
  });

  const bandButtons = meta.bands.map((band, i) => el('button', {
    type: 'button', class: 'chip',
    onclick: () => {
      const next = [...state.bands];
      next[i] = !next[i];
      if (!next.some(Boolean)) return; // keep at least one band on
      state.bands = next;
      changed();
    },
  }, [band.label, ' ', el('small', { text: band.hours })]));

  const presetButtons = PRESET_LABELS.map(([key, label]) => ({
    key,
    button: el('button', {
      type: 'button', class: 'chip', text: label,
      onclick: () => {
        state.preset = key;
        Object.assign(state, presetRange(meta.last_day, PRESETS[key]));
        changed();
      },
    }),
  }));

  const slider = (name, moved) => el('input', {
    type: 'range', min: 0, max: lastMonth, step: 1, 'aria-label': name, oninput: moved,
  });
  const from = slider('From month', () => customRange('from'));
  const to = slider('To month', () => customRange('to'));
  const rangeLabel = el('span', { class: 'range-label' });

  function customRange(moved) {
    let a = Number(from.value);
    let b = Number(to.value);
    if (a > b) { if (moved === 'from') b = a; else a = b; }
    state.preset = 'custom';
    state.dayFrom = monthStartDay(a);
    state.dayTo = Math.min(monthEndDay(b), meta.last_day);
    changed();
  }

  function sync() {
    for (const { button, wanted } of groupButtons) {
      button.setAttribute('aria-pressed', String(wanted.every((on, i) => on === state.offenses[i])));
    }
    offenseBoxes.forEach(({ box }, i) => { box.checked = state.offenses[i]; });
    bandButtons.forEach((button, i) => button.setAttribute('aria-pressed', String(state.bands[i])));
    for (const { key, button } of presetButtons) {
      button.setAttribute('aria-pressed', String(state.preset === key));
    }
    const a = monthIndexOfDay(state.dayFrom);
    const b = monthIndexOfDay(state.dayTo);
    from.value = a;
    to.value = b;
    rangeLabel.textContent = `${formatMonth(a)} – ${formatMonth(b)}`;
  }

  function changed() {
    sync();
    onChange();
  }

  const group = (title, rows) => el('div', { class: 'filter-group' }, [el('h2', { text: title }), ...rows]);
  root.replaceChildren(
    group('Crime type', [
      el('div', { class: 'row' }, groupButtons.map(g => g.button)),
      el('div', { class: 'row' }, offenseBoxes.map(o => o.label)),
    ]),
    group('Time of day', [el('div', { class: 'row' }, bandButtons)]),
    group('Period', [
      el('div', { class: 'row' }, presetButtons.map(p => p.button)),
      el('div', { class: 'row' }, [from, to, rangeLabel]),
    ]),
  );
  sync();
}
```

- [ ] **Step 2: Wire the filter bar into `site/js/main.js`**

Add this import after the `createMap` import line:

```js
import { createFilters } from './filters.js';
```

In `start()`, replace these two lines:

```js
  render();
  if (state.selected !== null) map.focus(state.selected);
```

with:

```js
  createFilters(document.getElementById('filters'), meta, state, render);
  render();
  if (state.selected !== null) map.focus(state.selected);
```

- [ ] **Step 3: Check the page in a browser**

Serve the site as in Task 5 Step 8 and verify:

1. The bar shows three groups. "Violent", all three time-of-day chips and "24 months" are highlighted; the four violent checkboxes are ticked; the range label reads from the month 24 months back to the newest month.
2. Clicking "Property" ticks the five property boxes, unticks the violent ones, repaints the map and changes the address bar to `o=45678`.
3. Unticking one checkbox leaves none of the three group chips highlighted.
4. Turning "Day" off makes the map lighter overall, not differently distributed. Turning off all but one band works; clicking the last active band does nothing.
5. "Since 2022" fills in more hexagons. Dragging the "From month" slider past the "To month" slider drags the other along; the preset chips lose their highlight and the address bar shows `p=c<from>-<to>`.
6. Copy the address, open it in a new tab: the same filters are restored.
7. The browser console has no errors.

- [ ] **Step 4: Commit**

```bash
git add site/js/filters.js site/js/main.js
git commit -m "Add the filter bar"
```

---

### Task 7: Side panel

**Files:**
- Create: `site/js/panel.js`
- Modify: `site/js/main.js`

**Interfaces:**
- Consumes: `el`, `fmt` from `dom.js`; `summarize`, `percentileOf` from `aggregate.js`; `yearStarts` from `dates.js`.
- Produces: `renderPanel(root, { meta, state, summary, location, onClose })` in `site/js/panel.js`. `summary` is the return value of `summarize`. `location` is `null` for the citywide view or `{ name: string | null, own: number, area: number, percentile: number }`. `onClose()` is called when the visitor returns to the citywide view.

- [ ] **Step 1: Write `site/js/panel.js`**

```js
import { el, fmt } from './dom.js';

// rows: [{ label, value, muted?, partial? }]
function bars(rows) {
  const max = Math.max(1, ...rows.map(row => row.value));
  return el('div', { class: 'bars' }, rows.map(row => el('div', {
    class: 'bar-row' + (row.muted ? ' muted' : ''),
    title: `${row.label}: ${fmt(row.value)}`,
  }, [
    el('span', { class: 'bar-label', text: row.label }),
    el('span', { class: 'bar-track' }, [
      el('span', {
        class: 'bar-fill' + (row.partial ? ' partial' : ''),
        style: `width: calc((100% - 3.5rem) * ${row.value / max})`,
      }),
      el('span', { class: 'bar-value', text: fmt(row.value) }),
    ]),
  ])));
}

export function renderPanel(root, { meta, state, summary, location, onClose }) {
  const head = location
    ? [
        el('div', { class: 'panel-head' }, [
          el('h2', { text: location.name || 'Selected location' }),
          el('button', { type: 'button', class: 'close', text: 'Citywide', onclick: onClose }),
        ]),
        el('p', { class: 'headline' }, [
          el('strong', { text: fmt(location.own) }), ' in this hexagon · ',
          el('strong', { text: fmt(location.area) }), ' within about 500 m',
        ]),
        el('p', { class: 'compare', text: `Higher than ${location.percentile}% of DC locations` }),
      ]
    : [
        el('h2', { text: 'Citywide' }),
        el('p', { class: 'headline' }, [el('strong', { text: fmt(summary.total) }), ' incidents match the filters']),
      ];

  const offenseRows = meta.offenses
    .map((offense, i) => ({ label: offense.label, value: summary.byOffense[i], on: state.offenses[i] }))
    .filter(row => row.on);
  const bandRows = meta.bands.map((band, i) => ({
    label: `${band.label} (${band.hours})`, value: summary.byBand[i], muted: !state.bands[i],
  }));
  const last = summary.byYear.length - 1;
  const yearRows = summary.byYear.map((entry, i) => ({
    label: i === last ? `${entry.year} so far` : String(entry.year), value: entry.count, partial: i === last,
  }));
  const scope = location ? ' (within about 500 m)' : '';

  root.replaceChildren(
    ...head,
    el('h3', { text: 'By offense' + scope }),
    offenseRows.length ? bars(offenseRows) : el('p', { text: 'No crime type is selected.' }),
    el('h3', { text: 'By time of day' + scope }),
    bars(bandRows),
    el('h3', { text: 'By year since 2022' + scope }),
    bars(yearRows),
  );
}
```

- [ ] **Step 2: Wire the panel into `site/js/main.js`**

Replace the `aggregate.js` and `dates.js` import lines with:

```js
import { ownCounts, areaCounts, weightedScores, classBreaks, classOf, percentileOf, summarize } from './aggregate.js';
import { formatDay, yearStarts } from './dates.js';
```

Add this import after the `createFilters` import line:

```js
import { renderPanel } from './panel.js';
```

In `start()`, replace:

```js
  let own = new Int32Array(hexes.length);
  let area = own;
```

with:

```js
  const starts = yearStarts(meta.last_day);
  const panel = document.getElementById('panel');
  let own = new Int32Array(hexes.length);
  let area = own;
```

In `render()`, replace:

```js
    map.setSelected(state.selected);
    history.replaceState(null, '', '#' + encodeState(state, hexes));
```

with:

```js
    map.setSelected(state.selected);
    const i = state.selected;
    const cells = i === null ? null : new Set([i, ...hexes[i].n]);
    renderPanel(panel, {
      meta,
      state,
      summary: summarize(inc, state, cells, starts),
      location: i === null ? null : {
        name: hexes[i].name, own: own[i], area: area[i], percentile: percentileOf(scores, i),
      },
      onClose: () => select(null),
    });
    history.replaceState(null, '', '#' + encodeState(state, hexes));
```

- [ ] **Step 3: Check the page in a browser**

Serve the site as in Task 5 Step 8 and verify:

1. With nothing selected the panel is titled "Citywide" with a count near 5,300 for the default filters, four offense bars (only the violent types), three time-of-day bars labelled with hours, and one bar per year from 2022 with the last labelled "so far" in a lighter blue.
2. Each bar has its number at the tip, and no bar pushes its number outside the panel.
3. Turning "Day" off greys the Day bar but keeps its number; the offense and year bars shrink.
4. Changing the period changes the headline and offense bars but not the year bars.
5. Clicking a hexagon switches the title to the neighbourhood name, shows "N in this hexagon · M within about 500 m" matching the hover tooltip for that hexagon, and a "Higher than N% of DC locations" line. The chart headings gain "(within about 500 m)".
6. Clicking "Citywide" returns to the citywide view, removes the outline and removes `h=` from the address bar.
7. At a window width below 800 px the panel sits under the map.
8. The browser console has no errors.

- [ ] **Step 4: Commit**

```bash
git add site/js/panel.js site/js/main.js
git commit -m "Add the side panel with citywide and location views"
```

---

### Task 8: Address search

**Files:**
- Create: `site/js/search.js`
- Modify: `site/js/main.js`

**Interfaces:**
- Consumes: `nearestHex` from `aggregate.js`; the page elements `search`, `search-input`, `search-msg`; `select(i)` and `map.focus(i)` in `main.js`.
- Produces (`site/js/search.js`):
  - `geocode(query) -> Promise<{lat, lng} | null>` using the public Nominatim service, limited to the District's bounding box.
  - `createSearch(form, input, message, { hexes, onFound(i) })`.
  - `MAX_DISTANCE_M = 300`.

- [ ] **Step 1: Write `site/js/search.js`**

```js
import { nearestHex } from './aggregate.js';

const ENDPOINT = 'https://nominatim.openstreetmap.org/search';
const DC_VIEWBOX = '-77.12,39.0,-76.91,38.79'; // left, top, right, bottom
export const MAX_DISTANCE_M = 300;

export async function geocode(query) {
  const params = new URLSearchParams({
    q: `${query}, Washington, DC`,
    format: 'jsonv2',
    limit: '1',
    countrycodes: 'us',
    viewbox: DC_VIEWBOX,
    bounded: '1',
  });
  const response = await fetch(`${ENDPOINT}?${params}`, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const hits = await response.json();
  if (!hits.length) return null;
  return { lat: Number(hits[0].lat), lng: Number(hits[0].lon) };
}

// Runs only when the form is submitted, never while typing.
export function createSearch(form, input, message, { hexes, onFound }) {
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const query = input.value.trim();
    if (!query) return;
    message.textContent = 'Searching…';
    try {
      const hit = await geocode(query);
      if (!hit) {
        message.textContent = 'No DC address found for that search.';
        return;
      }
      const near = nearestHex(hexes, hit.lat, hit.lng);
      if (near.meters > MAX_DISTANCE_M) {
        message.textContent = 'That address is outside DC.';
        return;
      }
      message.textContent = '';
      onFound(near.index);
    } catch (err) {
      console.error(err);
      message.textContent = 'Address search is unavailable right now.';
    }
  });
}
```

- [ ] **Step 2: Wire the search into `site/js/main.js`**

Add this import after the `renderPanel` import line:

```js
import { createSearch } from './search.js';
```

In `start()`, replace:

```js
  createFilters(document.getElementById('filters'), meta, state, render);
```

with:

```js
  createFilters(document.getElementById('filters'), meta, state, render);
  createSearch(
    document.getElementById('search'),
    document.getElementById('search-input'),
    document.getElementById('search-msg'),
    { hexes, onFound: i => { select(i); map.focus(i); } },
  );
```

After this step the whole of `site/js/main.js` reads:

```js
import { loadData } from './data.js';
import { ownCounts, areaCounts, weightedScores, classBreaks, classOf, percentileOf, summarize } from './aggregate.js';
import { formatDay, yearStarts } from './dates.js';
import { decodeState, encodeState } from './state.js';
import { createMap, renderLegend } from './map.js';
import { createFilters } from './filters.js';
import { renderPanel } from './panel.js';
import { createSearch } from './search.js';
import { el, fmt } from './dom.js';

function fatal(message) {
  const box = document.getElementById('fatal');
  box.textContent = message;
  box.hidden = false;
  document.querySelector('.layout').hidden = true;
  document.getElementById('filters').hidden = true;
}

function renderFooter(root, meta) {
  const link = (text, href) => el('a', { href, target: '_blank', rel: 'noopener', text });
  root.replaceChildren(
    el('p', {}, [
      `Data through ${formatDay(meta.last_day)}. Source: `,
      link('DC Open Data, Metropolitan Police Department', 'https://opendata.dc.gov/'),
      '. Address search by ',
      link('OpenStreetMap Nominatim', 'https://nominatim.openstreetmap.org/'),
      ', © OpenStreetMap contributors.',
    ]),
    el('p', { text: 'The map shows where reported crime occurs, not the risk per resident: areas with many visitors appear darker.' }),
    el('p', { text: 'Time of day is when the crime began. For thefts discovered later it is the victim’s estimate.' }),
  );
}

async function start() {
  let data;
  try {
    data = await loadData();
  } catch (err) {
    console.error(err);
    fatal('The crime data could not be loaded. Please try again later.');
    return;
  }
  const { meta, hexes, inc } = data;
  const state = decodeState(location.hash, meta, hexes);
  const starts = yearStarts(meta.last_day);
  const panel = document.getElementById('panel');
  let own = new Int32Array(hexes.length);
  let area = own;

  const describe = i => el('div', { class: 'tip' }, [
    el('strong', { text: hexes[i].name || 'Washington, DC' }),
    el('div', { text: `${fmt(own[i])} here · ${fmt(area[i])} within about 500 m` }),
  ]);
  const select = i => {
    state.selected = i;
    render();
  };

  const map = await createMap('map', hexes, { onSelect: select, describe });
  renderLegend(document.getElementById('legend'));
  renderFooter(document.getElementById('footer'), meta);

  function render() {
    own = ownCounts(inc, hexes.length, state);
    area = areaCounts(own, hexes);
    const scores = weightedScores(own, hexes);
    const breaks = classBreaks(weightedScores(ownCounts(inc, hexes.length, state, { allBands: true }), hexes));
    map.setClasses(Uint8Array.from(scores, score => classOf(score, breaks)));
    map.setSelected(state.selected);
    const i = state.selected;
    const cells = i === null ? null : new Set([i, ...hexes[i].n]);
    renderPanel(panel, {
      meta,
      state,
      summary: summarize(inc, state, cells, starts),
      location: i === null ? null : {
        name: hexes[i].name, own: own[i], area: area[i], percentile: percentileOf(scores, i),
      },
      onClose: () => select(null),
    });
    history.replaceState(null, '', '#' + encodeState(state, hexes));
  }

  createFilters(document.getElementById('filters'), meta, state, render);
  createSearch(
    document.getElementById('search'),
    document.getElementById('search-input'),
    document.getElementById('search-msg'),
    { hexes, onFound: i => { select(i); map.focus(i); } },
  );
  render();
  if (state.selected !== null) map.focus(state.selected);
}

start();
```

- [ ] **Step 3: Check the page in a browser**

Serve the site as in Task 5 Step 8 and verify:

1. Searching `1600 Pennsylvania Avenue NW` moves the map to the White House area, outlines a hexagon and switches the panel to that location.
2. Searching `Wilson Blvd, Arlington, VA` shows "That address is outside DC." or "No DC address found for that search." and leaves the map as it was.
3. Searching `zzzzqqqq` shows "No DC address found for that search."
4. Typing without pressing Enter sends no request (check the Network tab).
5. With the network set to offline in the developer tools, a search shows "Address search is unavailable right now."
6. The browser console has no errors other than the deliberate offline one.

- [ ] **Step 4: Run all tests and commit**

Run: `node --test "site/tests/*.test.js" && .venv/Scripts/python -m pytest pipeline/tests -q`
Expected: `# pass 22`, `# fail 0`, then `19 passed`.

```bash
git add site/js/search.js site/js/main.js
git commit -m "Add address search"
```

---

### Task 9: Daily workflow, README and publication

**Files:**
- Create: `.github/workflows/update.yml`, `README.md`

**Interfaces:**
- Consumes: `python pipeline/build_data.py --out site/data` (Task 2), the two test commands, and the `site/` directory.
- Produces: the live site at `https://fernandobarbosa-proj.github.io/CityCrimeDC/`, rebuilt daily.

This task changes things outside the repository folder: it makes the GitHub repository public, pushes the code, and turns on GitHub Pages. The repository owner approved a public repository with GitHub Pages. Confirm with the owner immediately before Step 3, because making a repository public cannot be quietly undone once others have seen it.

- [ ] **Step 1: Write `.github/workflows/update.yml`**

```yaml
name: Update data and deploy

on:
  schedule:
    - cron: "30 9 * * *"   # 09:30 UTC, early morning in DC
  workflow_dispatch:
  push:
    branches: [main]

permissions:
  contents: read
  pages: write
  id-token: write
  actions: write

concurrency:
  group: pages
  cancel-in-progress: false

jobs:
  build-and-deploy:
    runs-on: ubuntu-latest
    environment:
      name: github-pages
      url: ${{ steps.deploy.outputs.page_url }}
    steps:
      - uses: actions/checkout@v7

      - uses: actions/setup-python@v7
        with:
          python-version: "3.13"
          cache: pip
          cache-dependency-path: pipeline/requirements*.txt

      - name: Install pipeline dependencies
        run: pip install -r pipeline/requirements.txt -r pipeline/requirements-dev.txt

      - name: Test the pipeline
        run: python -m pytest pipeline/tests -q

      - uses: actions/setup-node@v7
        with:
          node-version: 24

      - name: Test the counting logic
        run: node --test "site/tests/*.test.js"

      - name: Build the data files
        run: python pipeline/build_data.py --out site/data

      - uses: actions/configure-pages@v6

      - uses: actions/upload-pages-artifact@v5
        with:
          path: site

      - id: deploy
        uses: actions/deploy-pages@v5

      # GitHub pauses scheduled workflows after 60 days without repository
      # activity. Re-enabling the workflow on every run resets that clock.
      - name: Keep the schedule enabled
        env:
          GH_TOKEN: ${{ github.token }}
        run: gh api -X PUT "repos/${{ github.repository }}/actions/workflows/update.yml/enable"
```

- [ ] **Step 2: Write `README.md`**

````markdown
# CityCrimeDC

A public map of reported crime in Washington, DC, for people deciding where to
live. Live at https://fernandobarbosa-proj.github.io/CityCrimeDC/

The map shades hexagons about 350 m across by how much crime happened in and
around them. Visitors can filter by crime type, time of day and period, click
a hexagon for detail, and search for an address.

## How it works

- `pipeline/build_data.py` downloads the DC Metropolitan Police crime feed from
  2022 to yesterday and writes three JSON files.
- `site/` is a static page that loads those files and does all filtering in the
  browser.
- `.github/workflows/update.yml` runs the pipeline every day and publishes the
  site to GitHub Pages. If a run fails, the site keeps the previous day's data.

Design notes are in `docs/superpowers/specs/`.

## Run it locally

```bash
python -m venv .venv
.venv/Scripts/python -m pip install -r pipeline/requirements.txt -r pipeline/requirements-dev.txt
.venv/Scripts/python pipeline/build_data.py --out site/data
.venv/Scripts/python -m http.server 8000 --directory site
```

Then open http://localhost:8000. On Linux or macOS use `.venv/bin/python`.

## Tests

```bash
.venv/Scripts/python -m pytest pipeline/tests -q
node --test "site/tests/*.test.js"
```

## Data notes

- Time of day comes from when each crime began, not from the feed's `SHIFT`
  column, which records when the police report was taken.
- The map shows where reported crime occurs, not the risk per resident.

Data: DC Open Data, Metropolitan Police Department. Basemap: OpenFreeMap and
OpenStreetMap contributors.
````

Commit:

```bash
git add .github README.md
git commit -m "Add the daily update workflow and README"
```

- [ ] **Step 3: Make the repository public (owner confirmation required)**

Ask the owner to confirm, then in a browser signed in as the owner open `https://github.com/FernandoBarbosa-proj/CityCrimeDC/settings`, scroll to "Danger Zone", choose "Change visibility" → "Change to public" and complete GitHub's confirmation prompts.

Verify: `curl -s -o /dev/null -w "%{http_code}\n" https://github.com/FernandoBarbosa-proj/CityCrimeDC`
Expected: `200`.

- [ ] **Step 4: Turn on GitHub Pages with GitHub Actions as the source**

In the same browser open `https://github.com/FernandoBarbosa-proj/CityCrimeDC/settings/pages` and under "Build and deployment" set "Source" to "GitHub Actions".

- [ ] **Step 5: Push**

```bash
git remote add origin https://github.com/FernandoBarbosa-proj/CityCrimeDC.git
git push -u origin main
```

Expected: the push succeeds. Git may open a browser window asking the owner to sign in to GitHub the first time; the owner completes that.

- [ ] **Step 6: Verify the first workflow run**

Open `https://github.com/FernandoBarbosa-proj/CityCrimeDC/actions`. The push starts "Update data and deploy". Wait for it to finish (about four minutes).

Expected: every step is green, including "Keep the schedule enabled". If "Build the data files" fails with a download error, re-run the workflow once; the feed occasionally times out.

- [ ] **Step 7: Verify the live site**

Open `https://fernandobarbosa-proj.github.io/CityCrimeDC/` and repeat the browser checks from Task 5 Step 8 (items 1 to 6), Task 6 Step 3 (items 1, 2, 6), Task 7 Step 3 (items 1, 5, 6) and Task 8 Step 3 (item 1). Also open the page at a phone-sized width and confirm the panel sits under the map.

Then open the Actions page, choose "Update data and deploy" → "Run workflow" to confirm a manual run works, and confirm the footer date is yesterday's date or within a few days of it.
