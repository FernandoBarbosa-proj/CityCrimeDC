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

Two independent parts joined by four data files (`meta.json`, `hexes.json`,
`incidents.json`, `blocks.json`).

```
DC feed ──> pipeline (Python, GitHub Actions, daily) ──> incidents.json, hexes.json, meta.json, blocks.json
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
    filters.js         filter box, quick time-of-day buttons and the one-line filter summary
    search.js          address search box: suggestions list and the lookup on Go
    suggest.js         matching of typed text against the block addresses (no DOM, no network)
    timeout.js         fetch timeout helper
    offenses.js        plain descriptions of the nine offense types
    main.js            wiring
  vendor/              MapLibre GL JS 5.24.1, JS and CSS
  tests/               dates, aggregate, state and filters tests, run with Node's built-in test runner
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
4. **Write** four files:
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
   - `blocks.json`: the block addresses in the feed's `BLOCK` column, for
     address suggestions: `streets` (lower-case names, each stored once),
     `ranges` (`[street, low, high, hex]`) and `corners`
     (`[street, street, hex]`). The feed's ranges are irregular and overlap
     ("1343 - 1422", "1401 - 1498"), so they are folded into standard
     hundred-blocks. Each block points at the hexagon most of its incidents
     fall in; a range inside one hundred-block outranks one that straddles
     two. Ranges touching more than three hundred-blocks, bridges,
     underpasses and other free text are left out. About 240 KB (70 KB
     compressed), 9,100 blocks and 1,850 corners. The map does not depend on
     this file: a feed with too few blocks raises a warning, not a failure.

Duplicate `CCN` values (38 in the current feed) are kept: they are distinct
offenses recorded under one case number.

## Site

One page, no build step, no framework. JavaScript as native ES modules.

### Map

- MapLibre GL JS with the OpenFreeMap "positron" style (muted grey, no API key
  or account). Initial view fits the District.
- Hexagons are one GeoJSON layer built from `hexes.json`, semi-transparent so
  street and place names remain readable.
- **Colour:** a single-hue purple sequential ramp (chosen over blue, which blended with the rivers on the basemap and read as too calm), by weighted score.
  There are six classes. The lowest class and cells with a score of zero are
  not drawn, so five shades appear on the map. Leaving the lowest class
  unshaded keeps the quiet parts of the city clean and gives the remaining
  shades more contrast. Fill opacity is 0.9 at city zoom, falling to 0.6 at
  street zoom so that streets stay visible. Unshaded hexagons still respond
  to hover and click. Those in the lowest class, which have some crime, get a
  thin, faint gray outline, so that visitors can see the grid continues and can be
  clicked where crime is low; hexagons with a score of zero get nothing.
- **Class breaks:** the 35th, 60th, 80th, 93rd and 98th percentiles of the
  non-zero weighted scores, so the six classes hold about 35, 25, 20, 13, 5
  and 2 percent of the scored locations. The steps narrow towards the top so
  that the dark shades stay rare and the worst locations stand out. (The
  first release used five equal classes; the darkest then covered a fifth of
  the city, a range of more than four to one in score, and hotspots could not
  be told apart.) Breaks are computed with all four time bands included regardless of
  the time-of-day filter. Turning a band off therefore makes the map lighter
  against the same breaks, which keeps day and night directly comparable.
  Breaks are recomputed only when the crime-type or period filter changes.
  Two rules cover sparse selections, such as homicide or arson alone, where
  most non-zero scores are 0.5 or 1 and the raw percentiles collapse onto them:
  - Breaks 2 to 5 are never below 1, 2, 3 and 4, so a single incident nearby
    cannot put a hexagon in a dark class; the darkest needs a score above 4.
  - The first break, below which a hexagon is unshaded, hides a whole
    incident (a score of 1 or more) only when it exceeds 1. Otherwise it is
    0.5: only hexagons whose sole incident was in a neighbour are unshaded,
    and every hexagon with an incident of its own is drawn.
  Busier selections, whose percentiles are already above these values, are
  unaffected.
- **Legend:** An outlined swatch and five filled swatches, labelled from "Lower"
  to "Higher", with no numbers, and beneath them one caption: "Compares DC
  locations for the current filters; nearby incidents count at half weight.
  Outline only: few incidents. Darkest: at most the top 2%."
- **Hover:** tooltip with neighbourhood name, own count and area count.
- **Click:** selects the cell, outlines it, and switches the side panel to
  that location.

### Filters

A box above the map (a `<details>` element). Wider than 800 px it is always
open and its summary row is hidden. At 800 px or less it starts closed and
shows one summary line, such as "Filters: Violent · All day · 24 months", which
the visitor taps to open it.

The groups come in the order crime type, period, time of day. At 1650 px or
wider all three share one row, and the offense checkboxes sit on two lines,
violent above property. On narrower screens the groups wrap.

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
  The current year is drawn differently and labelled "so far". Its heading is
  "By year since 2022 (all years)".
- **Location view only:** neighbourhood name, own count, area count, the line
  "higher than N% of DC locations", and a close button returning to citywide.
  When more than half of all cells score zero under the current filters, this
  line instead reads "Too few incidents match these filters to rank locations."
  The three charts use the area count's incidents (the cell and its six
  neighbours) so they have enough data to be meaningful.

Charts are plain HTML elements sized with CSS. They display only; they are not
clickable filters.

### Address search

- A text box with two ways to find a place.
- **Suggestions while typing** come from `blocks.json`, fetched the first time
  the box is used and matched in the browser, so nothing typed leaves the
  page. A house number and a street ("1420 p st") suggest the block that
  contains the number; a street name suggests streets, and a single matching
  street lists its blocks and corners; two streets joined by "and" or "&"
  suggest their corner. Common abbreviations (st, ave, rd, mlk) are
  understood, and a word typed in full is preferred to a longer word that
  starts with it. Choosing a block selects its hexagon at once. Arrow keys,
  Enter and Escape work as in any suggestions list. Only blocks with a
  reported crime since 2022 exist in the file, so some addresses get no
  suggestion.
- **Go** (or Enter with no suggestion highlighted) sends the text to the
  geocoder, once per search: the public Nominatim service, restricted to the
  District's bounding box, with the required attribution in the footer. Its
  usage policy forbids search-as-you-type, which is why suggestions do not
  use it. If the block file cannot be loaded, the box still works this way.
- The result is mapped to the nearest cell centre. If the nearest centre is
  more than 300 m away, the page says the address is outside DC. Otherwise the
  map moves there and the cell is selected.
- All geocoding sits in `search.js`, so the provider can be swapped; the
  matching rules sit in `suggest.js` and are unit-tested.

### URL state

Crime-type selection, time bands, period and selected cell are written to the
URL hash and restored on load, so a view can be shared. Bands are written as
their indices, `b=0123` by default; a hash naming a band or offense that does
not exist falls back to the default view. A shared link pasted into an open tab
reloads the page.

### Footer and notes

One line always visible: "Data through <newest incident date>", the source link
to DC Open Data / MPD, and the Nominatim/OpenStreetMap attribution. Below it, a
collapsed "About this data" section with the notes: the map shows where
reported crime occurs, not risk per resident; time of day is when the crime
began (the victim's estimate for thefts discovered later); only incidents
inside DC are counted, so edge locations look quieter; only nine serious
offense types are included; where address suggestions come from and what is
sent to third parties (a search submitted with Go to Nominatim, map tiles from
OpenFreeMap); reported times are often rounded, with surpluses at midnight and
noon.

Beside it, a second collapsed section, "About types of registered crimes",
with one plain sentence for each of the nine offense types, in the order of
the filters. The sentences are in `offenses.js`, keyed by the label the data
uses, and summarize the Metropolitan Police Department's definitions of the
DC Code index offenses (MPD Annual Report 2018, page 17); a closing line
names that source and says the categories are DC's own, not the FBI's.
Opening one section closes the other. The author credit sits at the right end
of the footer.

### Layout

Desktop: the filter box (always open) on top, map on the left, panel on the
right; on a short window the page scrolls rather than squeezing the map below
420 px. At 800 px or less the filter box starts closed as a one-line summary,
the legend moves to the top right of the map, and the panel moves beneath the
map.

## Daily update workflow

`.github/workflows/update.yml`

- Triggers: daily at 09:30 UTC (early morning in DC), manual
  `workflow_dispatch`, and pushes to `main`.
- Steps: check out, set up Python, install pinned requirements, run the
  pipeline tests, set up Node, run the JavaScript tests, configure Pages, fetch
  the published `meta.json`, run `build_data.py --previous` on it, remove
  `site/tests`, upload `site/` as a Pages artifact, deploy, and finally
  re-enable the schedule (a step that always runs and can never fail the job).
  A manual run can be told to accept a feed that has shrunk by more than 2%.
- If a test, the build or its checks fail, nothing is deployed and the site
  keeps the previous data. GitHub notifies the repository owner by email.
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
  score; the percentile; the uneven class breaks; and that breaks do not change
  when only the time-of-day filter changes; the class-break floors; when a
  location can be ranked; hash decoding, including invalid band indices; and
  the filter summary line and the All day / Day / Night pressed state.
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

- **Start-up order.** The page creates the legend, footer, filter box and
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
