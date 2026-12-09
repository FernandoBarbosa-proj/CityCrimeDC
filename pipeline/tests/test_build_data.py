import csv
import http.client
import io
import json
from collections import Counter
from datetime import date, datetime, timezone
from pathlib import Path

import h3
import pytest

import build_data as bd

PIPELINE = Path(__file__).resolve().parents[1]
END = date(2026, 12, 7)
WHITE_HOUSE = ("38.8977", "-77.0365")
ARLINGTON = ("38.8816", "-77.0910")
CAPITOL = ("38.8899", "-77.0091")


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
    hours = (0, 5, 6, 11, 12, 17, 18, 23)
    assert [bd.band_for_hour(h) for h in hours] == [3, 3, 0, 0, 1, 1, 2, 2]


def test_bands_are_four_equal_six_hour_blocks():
    assert [label for label, _hours in bd.BANDS] == ["Morning", "Afternoon", "Evening", "Late night"]
    assert [sum(1 for h in range(24) if bd.band_for_hour(h) == b) for b in range(4)] == [6, 6, 6, 6]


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
    assert incidents["band"] == [2]          # 11:30 PM is Evening, although SHIFT says day
    assert incidents["day"] == [1799]        # 2026-12-05
    assert incidents["offense"] == [3]       # robbery
    assert incidents["hex"] == [cell_index[h3.latlng_to_cell(38.8977, -77.0365, 9)]]
    assert counts == {"downloaded": 1, "kept": 1}


def test_transform_falls_back_to_report_time(cell_index):
    incidents, _, _ = bd.transform([make_row(START_DATE="")], cell_index, END)
    assert incidents["band"] == [0]          # 9:00 AM report time is Morning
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
    assert incidents["band"] == [1, 3]       # noon is Afternoon, 2 AM is Late night


def test_transform_collects_cluster_votes(cell_index):
    rows = [make_row(), make_row(), make_row(NEIGHBORHOOD_CLUSTER="Cluster 6"), make_row(NEIGHBORHOOD_CLUSTER="")]
    _, _, votes = bd.transform(rows, cell_index, END)
    index = cell_index[h3.latlng_to_cell(38.8977, -77.0365, 9)]
    assert votes[index].most_common() == [("cluster 8", 2), ("cluster 6", 1)]


def test_transform_keeps_the_end_day_and_drops_the_day_after(cell_index):
    rows = [
        make_row(START_DATE="12/7/2026, 11:59:59 PM"),
        make_row(START_DATE="12/8/2026, 12:00:00 AM"),
    ]
    incidents, counts, _ = bd.transform(rows, cell_index, END)
    assert incidents["day"] == [(END - bd.EPOCH).days]
    assert counts == {"downloaded": 2, "kept": 1, "dropped_future": 1}


def test_a_row_with_missing_trailing_fields_counts_as_bad(tmp_path, cell_index):
    source = tmp_path / "feed.csv"
    write_csv(source, [make_row()])
    with open(source, "a", encoding="utf-8") as handle:
        handle.write(f"{WHITE_HOUSE[0]},{WHITE_HOUSE[1]},robbery")      # a download cut off mid-row
    _, rows = bd.read_rows(source)
    assert rows[-1]["START_DATE"] is None and rows[-1]["REPORT_DAT"] is None
    assert list(bd._report_dates(rows)) == [date(2026, 12, 6)]
    _, counts, _ = bd.transform(rows, cell_index, END)
    assert counts == {"downloaded": 2, "kept": 1, "dropped_bad_row": 1}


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


def _chain(names):
    """Cells in a line, each neighbouring the previous and the next."""
    last = len(names) - 1
    return [
        {"n": [j for j in (i - 1, i + 1) if 0 <= j <= last], "name": name}
        for i, name in enumerate(names)
    ]


def test_fill_missing_names_takes_majority_of_named_neighbours():
    cells = [
        {"n": [1, 2, 3], "name": None},
        {"n": [0], "name": "A"},
        {"n": [0], "name": "B"},
        {"n": [0], "name": "B"},
    ]
    result = bd.fill_missing_names(cells)
    assert result is cells
    assert [c["name"] for c in cells] == ["B", "A", "B", "B"]


def test_fill_missing_names_breaks_ties_alphabetically():
    cells = [
        {"n": [1, 2], "name": None},
        {"n": [0], "name": "B"},
        {"n": [0], "name": "A"},
    ]
    bd.fill_missing_names(cells)
    assert cells[0]["name"] == "A"


def test_fill_missing_names_spreads_ring_by_ring():
    cells = _chain(["A", None, None, None])
    bd.fill_missing_names(cells)
    assert [c["name"] for c in cells] == ["A", "A", "A", "A"]


def test_fill_missing_names_is_order_independent():
    cells = _chain(["A", None, None, None, "B"])
    bd.fill_missing_names(cells)
    assert [c["name"] for c in cells] == ["A", "A", "A", "B", "B"]
    # Same chain with the list reversed: original cell k sits at index 4 - k.
    reversed_cells = _chain(["B", None, None, None, "A"])
    bd.fill_missing_names(reversed_cells)
    assert [reversed_cells[4 - k]["name"] for k in range(5)] == [c["name"] for c in cells]


def test_fill_missing_names_leaves_unreachable_cells_unnamed():
    cells = [
        {"n": [], "name": None},
        {"n": [2], "name": None},
        {"n": [1], "name": None},
        {"n": [], "name": "A"},
    ]
    bd.fill_missing_names(cells)
    assert [c["name"] for c in cells] == [None, None, None, "A"]


def test_fill_missing_names_treats_empty_string_as_missing():
    cells = [{"n": [1], "name": ""}, {"n": [0], "name": "A"}]
    bd.fill_missing_names(cells)
    assert cells[0]["name"] == "A"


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
    # quiet neighbours (no votes of their own) are named after the voted cell
    assert any(hexes["cells"][other]["name"] == "Downtown, Chinatown" for other in cell["n"])


def test_parse_block_reads_ranges_and_corners():
    assert bd.parse_block("1400 - 1499 BLOCK OF 10TH STREET NW") == ("range", 1400, 1499, "10th street nw")
    assert bd.parse_block("5246  - 5499 block of colorado avenue nw") == ("range", 5246, 5499, "colorado avenue nw")
    assert bd.parse_block("300 - 326block of k street se") == ("range", 300, 326, "k street se")
    # A block given by its first number alone covers that hundred.
    assert bd.parse_block("2400 block of market street ne") == ("range", 2400, 2499, "market street ne")
    # The two streets of a corner come back in alphabetical order.
    assert bd.parse_block("euclid street nw and 14th street nw") == ("corner", "14th street nw", "euclid street nw")
    assert bd.parse_block("14th street nw and euclid street nw") == ("corner", "14th street nw", "euclid street nw")


@pytest.mark.parametrize("text", [
    "", None, "interstate 295", "logan circle",
    "connecticut avenue nw under q street nw",
    "4280 - 45099 block of douglas street ne",     # far too wide to place a house number
    "100 - 499 block of bates road ne",            # four hundred-blocks: still too wide
    "1499 - 1400 block of p street nw",            # reversed
    "p street nw and p street nw",
    "a street nw and b street nw and c street nw",
])
def test_parse_block_rejects_what_it_cannot_place(text):
    assert bd.parse_block(text) is None


def test_build_blocks_indexes_streets_and_takes_the_commonest_hexagon(cell_index):
    white_house = cell_index[h3.latlng_to_cell(float(WHITE_HOUSE[0]), float(WHITE_HOUSE[1]), bd.RES)]
    rows = [
        make_row(BLOCK="1600 - 1699 block of pennsylvania avenue nw"),
        make_row(BLOCK="1600 - 1699 BLOCK OF PENNSYLVANIA AVENUE NW"),
        make_row(BLOCK="1600 - 1699 block of pennsylvania avenue nw", LATITUDE=CAPITOL[0], LONGITUDE=CAPITOL[1]),
        make_row(BLOCK="1700 - 1799 block of pennsylvania avenue nw"),
        make_row(BLOCK="17th street nw and e street nw"),
        make_row(BLOCK="logan circle"),
        make_row(BLOCK="100 - 199 block of n street nw", LATITUDE=ARLINGTON[0], LONGITUDE=ARLINGTON[1]),
        make_row(BLOCK="1 - 99 block of nowhere street nw", LATITUDE="not a number"),
        make_row(),                                 # no BLOCK column at all
    ]
    assert bd.build_blocks(rows, cell_index) == {
        "streets": ["17th street nw", "e street nw", "pennsylvania avenue nw"],
        "ranges": [[2, 1600, 1699, white_house], [2, 1700, 1799, white_house]],
        "corners": [[0, 1, white_house]],
    }


def test_build_blocks_folds_irregular_ranges_into_hundred_blocks(cell_index):
    here = cell_index[h3.latlng_to_cell(float(WHITE_HOUSE[0]), float(WHITE_HOUSE[1]), bd.RES)]
    there = cell_index[h3.latlng_to_cell(float(CAPITOL[0]), float(CAPITOL[1]), bd.RES)]
    far = dict(LATITUDE=CAPITOL[0], LONGITUDE=CAPITOL[1])
    rows = [
        # Three incidents on a range that straddles the 1300 and 1400 blocks ...
        *[make_row(BLOCK="1343 - 1422 block of wisconsin avenue nw", **far) for _ in range(3)],
        # ... do not outvote one on a range that lies inside the 1400 block.
        make_row(BLOCK="1401 - 1498 block of wisconsin avenue nw"),
        make_row(BLOCK="1 - 49 block of wisconsin avenue nw"),
    ]
    assert bd.build_blocks(rows, cell_index)["ranges"] == [
        [0, 1, 99, here],
        [0, 1300, 1399, there],
        [0, 1400, 1499, here],
    ]


def test_build_blocks_breaks_a_tie_by_the_lower_hexagon_index(cell_index):
    here = cell_index[h3.latlng_to_cell(float(WHITE_HOUSE[0]), float(WHITE_HOUSE[1]), bd.RES)]
    there = cell_index[h3.latlng_to_cell(float(CAPITOL[0]), float(CAPITOL[1]), bd.RES)]
    rows = [
        make_row(BLOCK="1 - 99 block of k street nw"),
        make_row(BLOCK="1 - 99 block of k street nw", LATITUDE=CAPITOL[0], LONGITUDE=CAPITOL[1]),
    ]
    assert bd.build_blocks(rows, cell_index)["ranges"] == [[0, 1, 99, min(here, there)]]
    assert bd.build_blocks(rows[::-1], cell_index)["ranges"] == [[0, 1, 99, min(here, there)]]


def test_main_writes_the_block_index(tmp_path):
    source = tmp_path / "feed.csv"
    write_csv(source, [make_row(BLOCK="1600 - 1699 block of pennsylvania avenue nw") for _ in range(3)])
    out = tmp_path / "data"
    assert bd.main(["--input", str(source), "--out", str(out), "--end", "2026-12-07", "--min-rows", "1"]) == 0
    blocks = json.loads((out / "blocks.json").read_text(encoding="utf-8"))
    hexes = json.loads((out / "hexes.json").read_text(encoding="utf-8"))
    assert blocks["streets"] == ["pennsylvania avenue nw"]
    assert [r[:3] for r in blocks["ranges"]] == [[0, 1600, 1699]]
    assert 0 <= blocks["ranges"][0][3] < len(hexes["cells"])
    assert blocks["corners"] == []


def test_main_writes_an_empty_block_index_for_a_feed_without_the_column(tmp_path):
    out = write_good_output(tmp_path)
    assert json.loads((out / "blocks.json").read_text(encoding="utf-8")) == {"streets": [], "ranges": [], "corners": []}


def test_main_writes_the_four_files(tmp_path):
    source = tmp_path / "feed.csv"
    # 100 usable rows and one outside the District: 1 of 101 is just under the 1% limit.
    write_csv(source, [
        *[make_row() for _ in range(99)],
        make_row(START_DATE="6/1/2024, 7:00:00 AM", OFFENSE="burglary"),
        make_row(LATITUDE=ARLINGTON[0], LONGITUDE=ARLINGTON[1]),
    ])
    out = tmp_path / "data"
    code = bd.main(["--input", str(source), "--out", str(out), "--end", "2026-12-07", "--min-rows", "1"])
    assert code == 0
    incidents = json.loads((out / "incidents.json").read_text(encoding="utf-8"))
    hexes = json.loads((out / "hexes.json").read_text(encoding="utf-8"))
    meta = json.loads((out / "meta.json").read_text(encoding="utf-8"))
    assert incidents["day"] == [882] + [1799] * 99
    assert incidents["offense"] == [4] + [3] * 99
    assert {len(v) for v in incidents.values()} == {100}
    assert all(0 <= h < len(hexes["cells"]) for h in incidents["hex"])
    assert meta["epoch"] == "2022-01-01"
    assert meta["last_day"] == 1799
    assert meta["last_date"] == "2026-12-05"
    assert meta["rows"] == {"downloaded": 101, "kept": 100, "dropped_outside": 1}
    assert [o["label"] for o in meta["offenses"]][:4] == ["homicide", "sex abuse", "assault w/dangerous weapon", "robbery"]
    assert [o["group"] for o in meta["offenses"]] == ["violent"] * 4 + ["property"] * 5
    assert [b["label"] for b in meta["bands"]] == ["Morning", "Afternoon", "Evening", "Late night"]
    assert [b["hours"] for b in meta["bands"]] == ["6 a.m.–noon", "noon–6 p.m.", "6 p.m.–midnight", "midnight–6 a.m."]
    assert sorted(p.name for p in out.iterdir()) == ["blocks.json", "hexes.json", "incidents.json", "meta.json"]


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


def test_main_fails_when_too_many_rows_are_unreadable(tmp_path, capsys):
    source = tmp_path / "feed.csv"
    write_csv(source, [make_row(), make_row(OFFENSE="jaywalking")])
    out = tmp_path / "data"
    code = bd.main(["--input", str(source), "--out", str(out), "--end", "2026-12-07", "--min-rows", "1"])
    assert code == 1
    assert "1 of 2 rows could not be read" in capsys.readouterr().err
    assert not out.exists()


def test_main_fails_when_too_many_rows_are_dropped(tmp_path, capsys):
    source = tmp_path / "feed.csv"
    write_csv(source, [make_row() for _ in range(98)] + [make_row(LATITUDE="0", LONGITUDE="0")] * 2)
    out = tmp_path / "data"
    code = bd.main(["--input", str(source), "--out", str(out), "--end", "2026-12-07", "--min-rows", "1"])
    assert code == 1
    assert "2 of 100 rows" in capsys.readouterr().err
    assert not out.exists()


def test_main_fails_when_too_many_rows_are_dated_after_the_end(tmp_path, capsys):
    source = tmp_path / "feed.csv"
    write_csv(source, [make_row() for _ in range(98)] + [make_row(START_DATE="12/8/2026, 1:00:00 AM")] * 2)
    out = tmp_path / "data"
    code = bd.main(["--input", str(source), "--out", str(out), "--end", "2026-12-07", "--min-rows", "1"])
    assert code == 1
    assert "2 of 100 rows" in capsys.readouterr().err
    assert not out.exists()


def test_rows_before_2022_do_not_count_as_dropped(tmp_path):
    source = tmp_path / "feed.csv"
    write_csv(source, [make_row() for _ in range(90)] + [make_row(START_DATE="12/31/2021, 11:00:00 PM")] * 10)
    code = bd.main(["--input", str(source), "--out", str(tmp_path / "data"), "--end", "2026-12-07", "--min-rows", "1"])
    assert code == 0


def run_main_with_previous(tmp_path, rows, previous_text):
    source = tmp_path / "feed.csv"
    write_csv(source, [make_row() for _ in range(rows)])
    previous = tmp_path / "prev-meta.json"
    if previous_text is not None:
        previous.write_text(previous_text, encoding="utf-8")
    out = tmp_path / "data"
    code = bd.main([
        "--input", str(source), "--out", str(out), "--end", "2026-12-07",
        "--min-rows", "1", "--previous", str(previous),
    ])
    return code, out


def test_main_fails_when_the_feed_shrinks_by_5_percent(tmp_path, capsys):
    code, out = run_main_with_previous(tmp_path, 95, json.dumps({"rows": {"downloaded": 100}}))
    assert code == 1
    err = capsys.readouterr().err
    assert "95" in err and "100" in err
    assert not out.exists()


def test_main_accepts_a_feed_that_shrinks_by_1_percent(tmp_path):
    code, _ = run_main_with_previous(tmp_path, 99, json.dumps({"rows": {"downloaded": 100}}))
    assert code == 0


def test_main_runs_without_a_previous_file(tmp_path, capsys):
    code, _ = run_main_with_previous(tmp_path, 10, None)
    assert code == 0
    assert "::warning::no previous run" in capsys.readouterr().out


@pytest.mark.parametrize("text", ["", "not json", "{\"rows\": {\"downloaded\": \"many\"}}", "[]"])
def test_main_ignores_an_unreadable_previous_file(tmp_path, capsys, text):
    code, _ = run_main_with_previous(tmp_path, 10, text)
    assert code == 0
    assert "::warning::no previous run" in capsys.readouterr().out


def test_verify_output_accepts_what_main_writes(tmp_path):
    source = tmp_path / "feed.csv"
    write_csv(source, [make_row(), make_row(START_DATE="6/1/2024, 7:00:00 AM", OFFENSE="burglary")])
    out = tmp_path / "data"
    assert bd.main(["--input", str(source), "--out", str(out), "--end", "2026-12-07", "--min-rows", "1"]) == 0
    bd.verify_output(out)


def test_verify_output_rejects_misaligned_arrays(tmp_path):
    source = tmp_path / "feed.csv"
    write_csv(source, [make_row(), make_row(START_DATE="6/1/2024, 7:00:00 AM", OFFENSE="burglary")])
    out = tmp_path / "data"
    assert bd.main(["--input", str(source), "--out", str(out), "--end", "2026-12-07", "--min-rows", "1"]) == 0
    incidents = json.loads((out / "incidents.json").read_text(encoding="utf-8"))
    incidents["band"].pop()
    (out / "incidents.json").write_text(json.dumps(incidents), encoding="utf-8")
    with pytest.raises(bd.FeedError, match="length"):
        bd.verify_output(out)


def test_verify_output_rejects_a_band_table_of_the_wrong_size(tmp_path):
    source = tmp_path / "feed.csv"
    write_csv(source, [make_row()])
    out = tmp_path / "data"
    assert bd.main(["--input", str(source), "--out", str(out), "--end", "2026-12-07", "--min-rows", "1"]) == 0
    meta = json.loads((out / "meta.json").read_text(encoding="utf-8"))
    meta["bands"].append({"label": "Extra", "hours": "?"})
    (out / "meta.json").write_text(json.dumps(meta), encoding="utf-8")
    with pytest.raises(bd.FeedError, match="bands"):
        bd.verify_output(out)


def write_good_output(tmp_path):
    source = tmp_path / "feed.csv"
    write_csv(source, [make_row(), make_row(START_DATE="6/1/2024, 7:00:00 AM", OFFENSE="burglary")])
    out = tmp_path / "data"
    assert bd.main(["--input", str(source), "--out", str(out), "--end", "2026-12-07", "--min-rows", "1"]) == 0
    return out


def corrupt(out, name, change):
    path = out / name
    payload = json.loads(path.read_text(encoding="utf-8"))
    change(payload)
    path.write_text(json.dumps(payload), encoding="utf-8")


def test_verify_output_rejects_an_out_of_range_offense_code(tmp_path):
    out = write_good_output(tmp_path)
    corrupt(out, "incidents.json", lambda incidents: incidents["offense"].__setitem__(0, len(bd.OFFENSES)))
    with pytest.raises(bd.FeedError, match="offense codes outside"):
        bd.verify_output(out)


def test_verify_output_rejects_a_kept_count_mismatch(tmp_path):
    out = write_good_output(tmp_path)
    corrupt(out, "meta.json", lambda meta: meta["rows"].__setitem__("kept", 3))
    with pytest.raises(bd.FeedError, match="meta says 3 were kept"):
        bd.verify_output(out)


def test_verify_output_rejects_an_unnamed_cell(tmp_path):
    out = write_good_output(tmp_path)
    corrupt(out, "hexes.json", lambda hexes: hexes["cells"][0].__setitem__("name", None))
    with pytest.raises(bd.FeedError, match="1 cells have no name"):
        bd.verify_output(out)


def test_verify_output_rejects_a_wrong_last_day(tmp_path):
    out = write_good_output(tmp_path)
    corrupt(out, "meta.json", lambda meta: meta.__setitem__("last_day", 1798))
    with pytest.raises(bd.FeedError, match="meta says 1798"):
        bd.verify_output(out)


def write_output_with_blocks(tmp_path):
    source = tmp_path / "feed.csv"
    write_csv(source, [
        make_row(BLOCK="1600 - 1699 block of pennsylvania avenue nw"),
        make_row(BLOCK="17th street nw and e street nw"),
    ])
    out = tmp_path / "data"
    assert bd.main(["--input", str(source), "--out", str(out), "--end", "2026-12-07", "--min-rows", "1"]) == 0
    return out


@pytest.mark.parametrize("change", [
    lambda b: b["ranges"][0].__setitem__(0, 99),          # street that does not exist
    lambda b: b["ranges"][0].__setitem__(3, 10 ** 6),     # hexagon that does not exist
    lambda b: b["ranges"][0].__setitem__(1, 5000),        # range that runs backwards
    lambda b: b["corners"][0].__setitem__(1, -1),
    lambda b: b["corners"][0].__setitem__(2, 10 ** 6),
    lambda b: b["streets"].__setitem__(0, 7),
    lambda b: b.pop("corners"),
])
def test_verify_output_rejects_a_broken_block_index(tmp_path, change):
    out = write_output_with_blocks(tmp_path)
    bd.verify_output(out)
    corrupt(out, "blocks.json", change)
    with pytest.raises(bd.FeedError):
        bd.verify_output(out)


def test_verify_output_rejects_a_wrong_epoch(tmp_path):
    out = write_good_output(tmp_path)
    corrupt(out, "meta.json", lambda meta: meta.__setitem__("epoch", "2021-01-01"))
    with pytest.raises(bd.FeedError, match="epoch is 2021-01-01"):
        bd.verify_output(out)


def test_main_exits_non_zero_when_the_final_check_fails(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(bd, "load_cluster_names", lambda path: {})     # every cell left unnamed
    source = tmp_path / "feed.csv"
    write_csv(source, [make_row()])
    code = bd.main(["--input", str(source), "--out", str(tmp_path / "data"), "--end", "2026-12-07", "--min-rows", "1"])
    assert code == 1
    assert "failed the final check" in capsys.readouterr().err


class FakeResponse(io.BytesIO):
    """Stands in for the object urlopen returns.

    Like http.client.HTTPResponse, `length` is the number of declared bytes not yet
    read: None when the server sent no Content-Length, 0 after a complete body.
    """

    def __init__(self, body, length=None, fail=None):
        super().__init__(body)
        self.length = length
        self.fail = fail

    def read(self, *args):
        if self.fail:
            raise self.fail
        data = super().read(*args)
        if self.length is not None:
            self.length -= len(data)
        return data


@pytest.fixture
def fake_network(monkeypatch):
    """Serve queued responses to urlopen and record sleeps instead of sleeping."""
    queue, sleeps = [], []
    monkeypatch.setattr(bd.urllib.request, "urlopen", lambda request, timeout: queue.pop(0))
    monkeypatch.setattr(bd.time, "sleep", sleeps.append)
    return queue, sleeps


def test_download_retries_a_short_body_then_fails(tmp_path, fake_network):
    queue, sleeps = fake_network
    queue.extend(FakeResponse(b"abc", length=10) for _ in range(3))
    with pytest.raises(bd.FeedError, match="incomplete download"):
        bd.download("https://example.invalid/feed.csv", tmp_path / "feed.csv")
    assert queue == [] and len(sleeps) == 2


def test_main_exits_non_zero_when_every_download_is_short(tmp_path, fake_network, capsys):
    queue, _ = fake_network
    queue.extend(FakeResponse(b"abc", length=10) for _ in range(3))
    out = tmp_path / "data"
    assert bd.main(["--out", str(out), "--end", "2026-12-07"]) == 1
    assert "incomplete download" in capsys.readouterr().err
    assert not out.exists()


def test_download_retries_a_short_body_and_keeps_the_complete_one(tmp_path, fake_network):
    queue, sleeps = fake_network
    queue.extend([FakeResponse(b"abc", length=10), FakeResponse(b"0123456789", length=10)])
    dest = tmp_path / "feed.csv"
    bd.download("https://example.invalid/feed.csv", dest)
    assert dest.read_bytes() == b"0123456789"
    assert len(sleeps) == 1


def test_download_accepts_a_body_without_content_length(tmp_path, fake_network):
    queue, sleeps = fake_network
    queue.append(FakeResponse(b"0123456789"))
    dest = tmp_path / "feed.csv"
    bd.download("https://example.invalid/feed.csv", dest)
    assert dest.read_bytes() == b"0123456789"
    assert sleeps == []


def test_download_retries_an_incomplete_read(tmp_path, fake_network):
    queue, sleeps = fake_network
    queue.extend([
        FakeResponse(b"", fail=http.client.IncompleteRead(b"012")),
        FakeResponse(b"0123456789", length=10),
    ])
    dest = tmp_path / "feed.csv"
    bd.download("https://example.invalid/feed.csv", dest)
    assert dest.read_bytes() == b"0123456789"
    assert len(sleeps) == 1
