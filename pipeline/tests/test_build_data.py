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
