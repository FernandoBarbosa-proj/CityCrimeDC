# CityCrimeDC dashboard: design

Date: 2026-12-08
Status: approved in conversation, awaiting written review

## Purpose

A public web page that helps people deciding where to live in Washington, DC
see where crime happens. It replaces a Power BI report that plotted one dot per
incident, which was too granular to read. The new page aggregates incidents
into a shaded hexagon map and lets visitors filter by crime type, time of day
and period.

Success means: a visitor can open the page, see at a glance which parts of the
city have more violent crime, type an address they are considering, and
understand how that spot compares with the rest of the city, by day and by
night. The data refreshes daily with no manual work.

## Data source

- Feed: `https://datagate.dc.gov/search/open/crimes?daterange=1-1-2022,<yesterday>&details=true&format=csv`
  where `<yesterday>` is the day before the run, in DC local time, formatted
  `M-D-YYYY`. The current day is excluded because its records may not be
  fully published yet.
- Measured on 2026-12-08: 135,573 rows, 45 MB, about two minutes to download,
  no rows without coordinates.
- Columns used: `LATITUDE`, `LONGITUDE`, `OFFENSE`, `offensegroup`,
  `START_DATE`, `REPORT_DAT`, `NEIGHBORHOOD_CLUSTER`.
- Date format in the feed: `12/2/2026, 5:41:35 PM` (local DC time).
- `OFFENSE` has nine values. Violent: homicide, sex abuse, assault w/dangerous
  weapon, robbery. Property: burglary, theft/other, theft f/auto, motor vehicle
  theft, arson. The pipeline holds this as a fixed table, which matches the
  feed's `offensegroup` column.

### The SHIFT column is not used

`SHIFT` matches the hour of `REPORT_DAT` in 99.8% of rows and the hour of
`START_DATE` in only 60%. It records when police took the report, not when the
crime happened. The dashboard derives time of day from `START_DATE` instead.

## Definitions

- **Occurrence time:** `START_DATE`; if empty, `REPORT_DAT`.
- **Time bands** (from the occurrence hour, local time), four of six hours
  each so that their counts are directly comparable:
  - Morning (code 0): 06:00–11:59
  - Afternoon (code 1): 12:00–17:59
  - Evening (code 2): 18:00–23:59
  - Late night (code 3): 00:00–05:59
- **Incident date:** the calendar date of the occurrence time. Incidents that
  occurred before 2022-01-01 are dropped, because the feed only includes those
  reported from 2022 onward and coverage of earlier dates is partial.
- **Hexagon grid:** H3 resolution 9 (cells about 350 m across, 0.105 km²).
  The grid universe is every resolution-9 cell that overlaps the District
  boundary, 1,858 cells. (Using only cells whose centre is inside the boundary
  would drop about 1% of incidents along the city's edge.)
- **Own count:** incidents in a cell that match the current filters.
- **Area count:** own count plus the own counts of the cell's six neighbours
  ("within about 500 m").
- **Weighted score:** own count × 1.0 + sum of neighbour own counts × 0.5.
  The neighbour weight is a single named constant so it can be tuned.
- **Percentile:** the share of grid cells whose weighted score is lower than
  the selected cell's, under the current filters.

## Architecture

Two independent parts joined by three data files (`meta.json`, `hexes.json`,
`incidents.json`).

```
DC feed ──> pipeline (Python, GitHub Actions, daily) ──> incidents.json, hexes.json, meta.json
                                                               │
                                       site (static HTML/JS on GitHub Pages) loads them once,
                                       filters and counts in the browser
```

- Repository: `FernandoBarbosa-proj/CityCrimeDC`, made public.
- Hosting: GitHub Pages, deployed by the workflow as a Pages artifact.
- The generated data files are never committed. The workflow builds them and
  publishes them together with the contents of `site/`.

### Repository layout

```
pipeline/
  build_data.py        download, validate, transform, write output files
  dc_boundary.geojson  District boundary (static, from DC Open Data)
  clusters.csv         neighbourhood cluster number -> name (46 rows, static)
  requirements.txt     h3 (pinned) and tzdata (time zones on Windows)
  requirements-dev.txt pytest
  tests/
    test_build_data.py builds its own small sample rows
site/
  index.html
  style.css
  js/
    dates.js           day-number and month helpers (pure functions)
    aggregate.js       filtering, counts, weighted score, percentile, colour classes (pure functions)
    state.js           default state and URL encoding (pure functions)
    dom.js             small element builder
    data.js            load and decode the data files
    map.js             MapLibre map, hexagon layer, hover, click
    panel.js           side panel and bar charts
    filters.js         filter bar
    search.js          address search
    main.js            wiring
  vendor/              MapLibre GL JS 5.24.1, JS and CSS
  tests/               dates, aggregate and state tests, run with Node's built-in test runner
.github/workflows/
  update.yml           daily build and deploy
docs/superpowers/specs/  this document
```

## Pipeline

`pipeline/build_data.py`, run as `python pipeline/build_data.py --out site/data`.

1. **Download** the feed from 2022-01-01 to yesterday (DC local time). Up to three attempts with a
   pause between them. `--input <file>` skips the download and reads a local
   CSV, for tests and offline work.
2. **Validate.** Stop with a non-zero exit code if any required column is
   missing, if fewer than 125,000 rows are returned, or if the newest
   `REPORT_DAT` is more than 7 days old. Also stop if more than 1% of rows
   cannot be read (unknown offense, unparseable time or coordinates).
3. **Transform** each row: occurrence time, time band, incident date, offense
   code, H3 cell. Rows whose cell is outside the grid universe or whose
   occurrence date is before 2022-01-01 or after the download's end date are
   dropped and counted.
4. **Write** three files:
   - `hexes.json`: for each cell in the universe, its boundary vertices,
     centre, the indices of its neighbours within the universe, and a
     neighbourhood name. The name is the most common `NEIGHBORHOOD_CLUSTER`
     among all incidents ever recorded in the cell, translated through
     `clusters.csv`. Cells with no incidents take the most common name
     among their named neighbours, spreading outwards ring by ring until
     every reachable cell has a name.
   - `incidents.json`: four parallel arrays, sorted by date: `hex` (index into
     `hexes.json`), `offense` (0–8), `band` (0–3), `day` (days since
     2022-01-01). Expected size about 2 MB before compression.
   - `meta.json`: build time, newest incident date, row counts (downloaded,
     kept, dropped by reason), offense labels and groups, band labels.

Duplicate `CCN` values (38 in the current feed) are kept: they are distinct
offenses recorded under one case number.

## Site

One page, no build step, no framework. JavaScript as native ES modules.

### Map

- MapLibre GL JS with the OpenFreeMap "positron" style (muted grey, no API key
  or account). Initial view fits the District.
- Hexagons are one GeoJSON layer built from `hexes.json`, semi-transparent so
  street and place names remain readable.
- **Colour:** a single-hue blue sequential ramp, five classes, by weighted score.
  Cells with a weighted score of zero are not drawn.
- **Class breaks:** quantiles (20/40/60/80th percentiles) of the non-zero
  weighted scores, computed with all four time bands included regardless of
  the time-of-day filter. Turning a band off therefore makes the map lighter
  against the same breaks, which keeps day and night directly comparable.
  Breaks are recomputed only when the crime-type or period filter changes.
  Each break has a floor equal to its position: the k-th break (k = 1 to 4)
  is never below k. With a sparse selection, such as homicide or arson alone,
  most non-zero scores are 0.5 or 1 and the raw quantiles collapse onto them,
  so a single incident nearby would otherwise put a hexagon in a dark class.
  With the floors, a score of 1 or less is always the lightest class, and the
  darkest class needs a score above 4. Busier selections, whose quantiles are
  already above the floors, are unaffected.
- **Legend:** five swatches labelled from "lower" to "higher", with no numbers.
- **Hover:** tooltip with neighbourhood name, own count and area count.
- **Click:** selects the cell, outlines it, and switches the side panel to
  that location.

### Filters

A bar above the map.

- **Crime type:** buttons Violent (default), Property, All; beneath them nine
  checkboxes for individual offenses. The buttons set the checkboxes.
- **Time of day:** four toggles, Morning, Afternoon, Evening, Late night,
  labelled with their hours, all on by default. At least one stays on.
  Above them, quick buttons All day, Day (6 a.m.–6 p.m., Morning and
  Afternoon) and Night (6 p.m.–6 a.m., Evening and Late night) set the four
  toggles, the way Violent, Property and All set the offense checkboxes.
- **Period:** presets 12 months, 24 months (default), Since 2022; plus a
  two-handle slider by month for a custom range. Presets end at the newest
  incident date in `meta.json`.

### Side panel

Citywide by default; location view after a click or an address search.

- **Headline:** number of incidents matching the filters.
- **By offense:** horizontal bars, one per offense type included in the filter.
- **By time of day:** four bars. This chart ignores the time-of-day filter so
  the comparison is always visible.
- **Trend:** bars per calendar year since 2022. It ignores the period filter.
  The current year is drawn differently and labelled "so far".
- **Location view only:** neighbourhood name, own count, area count, the line
  "higher than N% of DC locations", and a close button returning to citywide.
  The three charts use the area count's incidents (the cell and its six
  neighbours) so they have enough data to be meaningful.

Charts are plain HTML elements sized with CSS. They display only; they are not
clickable filters.

### Address search

- A text box; search runs on submit, not while typing.
- Geocoder: the public Nominatim service, restricted to the District's
  bounding box, with the required attribution in the footer.
- The result is mapped to the nearest cell centre. If the nearest centre is
  more than 300 m away, the page says the address is outside DC. Otherwise the
  map moves there and the cell is selected.
- All geocoding sits in `search.js`, so the provider can be swapped.

### URL state

Crime-type selection, time bands, period and selected cell are written to the
URL hash and restored on load, so a view can be shared.

### Footer and notes

- "Data through <newest incident date>", source link to DC Open Data.
- Note: the map shows where reported crime occurs, not risk per resident;
  areas with many visitors appear darker.
- Note: time of day is when the crime began; for thefts discovered later it is
  the victim's estimate.
- Map and geocoder attributions.

### Layout

Desktop: filter bar on top, map on the left, panel on the right. Below 800 px
wide, the panel moves beneath the map and the filter bar wraps.

## Daily update workflow

`.github/workflows/update.yml`

- Triggers: daily at 09:30 UTC (early morning in DC), manual
  `workflow_dispatch`, and pushes to `main`.
- Steps: check out, set up Python, install pinned requirements, run the
  pipeline tests, run `build_data.py`, run the JavaScript tests, upload
  `site/` as a Pages artifact, deploy.
- If any step fails, nothing is deployed and the site keeps the previous
  day's data. GitHub notifies the repository owner by email.
- GitHub pauses scheduled workflows after 60 days without repository
  activity. The workflow includes a keep-alive step that prevents this.

## Error handling in the browser

- If a data file fails to load, the page shows a plain message in place of the
  map and panel.
- If the basemap fails to load, the hexagons still draw on a blank background.
- If the geocoder fails or finds nothing, a message appears under the search
  box and the current view is unchanged.

## Testing

- **Pipeline (pytest):** there is no fixture file. The tests build rows in
  code (`make_row()` in `test_build_data.py`, a valid row that each test
  modifies) and, where a file is needed, write a small CSV to a temporary
  directory; `conftest.py` only puts `pipeline/` on the import path. Downloads
  are tested with a stubbed `urlopen` and a stubbed `sleep`, so no test uses
  the network. They check time-band derivation from `START_DATE`, the
  `REPORT_DAT` fallback, dropping of pre-2022, out-of-boundary and future
  rows, offense coding, naming of quiet cells, output file shapes, and that
  the run fails on a missing column, too few rows, too many unreadable or
  dropped rows, a shrinking feed, an incomplete download and inconsistent
  output files.
- **Counting logic (Node test runner):** on a small hand-built grid, check
  filtering by offense, band and period; own and area counts; the weighted
  score; the percentile; quantile class breaks; and that breaks do not change
  when only the time-of-day filter changes.
- **Page:** manual check in a browser at desktop and phone widths before each
  release: default view, each filter, click, address search, shared URL.

## Out of scope for the first version

- Weapon filter (gun, knife).
- Hour-by-hour or day-of-week charts.
- Clicking chart bars to filter.
- Per-resident crime rates.
- Statistical hot-spot testing (Getis-Ord).
- A custom domain.

## As built

Recorded after the first version was finished, where the build differs from
or adds to the design above.

- **Start-up order.** The page creates the legend, footer, filter bar and
  address search before the map, so the map container already has its final
  size when MapLibre measures it. The side panel and URL hash are produced as
  soon as the data has loaded; the map is shaded when it is ready.
- **Basemap.** The style is fetched in parallel with the data, with an 8 s
  timeout. The map waits for the style (`style.load`), not for the tiles. If
  the style cannot be fetched, or MapLibre rejects it, the map falls back to a
  blank background and the page says "Street map unavailable. Showing crime
  data only."
- **Address search** gives up after 10 s.
- **Pipeline completeness checks.** Besides the checks in "Validate", the
  pipeline refuses to publish when:
  - the download is shorter than its `Content-Length` header, or the
    connection breaks mid-body (both retried like other download failures);
  - the feed has more than 2% fewer rows than the published run (the workflow
    passes the live `meta.json` with `--previous`; a first run has none);
  - more than 1% of rows fall outside the grid or after the end date (rows
    before 2022 are expected and not counted);
  - the written files, read back, disagree with each other (array lengths,
    `rows.kept`, index ranges, the number of time bands, `last_day`, unnamed
    cells, epoch).
