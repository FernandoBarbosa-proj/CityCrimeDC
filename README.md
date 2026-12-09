# CityCrimeDC

A public map of reported crime in Washington, DC, for people deciding where to
live. Live at https://fernandobarbosa-proj.github.io/CityCrimeDC/

The map shades hexagons about 350 m across by how much crime happened in and
around them. Visitors can filter by crime type, time of day and period, click
a hexagon for detail, and search for an address, with suggestions drawn from
the block addresses in the crime data.

## How it works

- `pipeline/build_data.py` downloads the DC Metropolitan Police crime feed from
  2022 to yesterday and writes four JSON files.
- `site/` is a static page that loads those files and does all filtering in the
  browser.
- `.github/workflows/update.yml` runs the pipeline every day and publishes the
  site to GitHub Pages. If a run fails, the site keeps the previous day's data.
- One-time setup: in the repository, Settings → Pages → Source: "GitHub
  Actions".

Design notes are in `docs/`.

## If the daily update fails

The site keeps the previous data. Open the Actions tab, read the failed step,
and re-run the workflow; the feed sometimes times out. The pipeline refuses to
publish if the download is incomplete, if the feed shrinks by more than 2%, or
if too many rows are unusable.

If the feed has legitimately shrunk by more than 2% (for example, the city removed
records), re-running will not help: open Actions → Update data and deploy → Run workflow
and tick "Publish even if the feed has shrunk".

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
  column, which records when the police report was taken. It is split into
  four six-hour bands: Morning, Afternoon, Evening and Late night.
- The map shows where reported crime occurs, not the risk per resident.

Data: DC Open Data, Metropolitan Police Department. Basemap: OpenFreeMap and
OpenStreetMap contributors.
