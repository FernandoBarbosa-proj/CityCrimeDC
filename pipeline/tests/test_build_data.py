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
