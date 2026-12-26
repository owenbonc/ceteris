"""What a dataset's panel is (P2.2): the suggestion, the declared panel's shape, the rows that repeat a unit and period,
the columns that never change within a unit, and period dummies."""

from time import perf_counter

import numpy as np
import pandas as pd
import pytest

from ceteris_engine import EngineError, io, panel_data
from ceteris_engine.contracts import Table
from ceteris_engine.terms import build_terms

PANEL = {"unit": "firm", "time": "year"}


def firms(rows: list[tuple]) -> pd.DataFrame:
    return pd.DataFrame(rows, columns=["firm", "year"])


def suggested(frame: pd.DataFrame):
    return panel_data.suggest_panel(Table(frame, {}, {"firstRow": 2}))


@pytest.mark.parametrize(("sample", "unit"), [("wagepan", "nr"), ("crime4", "county")])
def test_the_panel_samples_are_suggested_as_panels(sample, unit):
    assert panel_data.suggest_panel(io.read_sample(sample)[1]) == {"unit": unit, "time": "year"}


@pytest.mark.parametrize("sample", ["wage1", "wage2", "gpa1", "hprice1", "ceosal1", "401ksubs"])
def test_no_cross_section_sample_is_suggested_as_a_panel(sample):
    assert panel_data.suggest_panel(io.read_sample(sample)[1]) is None


GRID = [(firm, year) for firm in ("a", "b", "c", "d") for year in (2001, 2002, 2003)]


@pytest.mark.parametrize(
    "times",
    [[2001, 2002, 2003], ["2001-01-01", "2002-01-01", "2003-01-01"], pd.date_range("2001", periods=3, freq="YS")],
    ids=["whole numbers", "dates as text", "dates"],
)
def test_text_units_over_whole_numbers_or_dates_are_a_panel_whichever_column_comes_first(times):
    frame = firms(GRID).assign(year=list(times) * 4)
    assert suggested(frame) == PANEL
    assert suggested(frame[["year", "firm"]]) == PANEL


@pytest.mark.parametrize("years", [list(range(1960, 2020)), list(pd.date_range("1960", periods=60, freq="YS"))])
def test_a_category_is_the_unit_however_few_values_it_has(years):
    """5 countries over 60 years."""
    rows = [(country, year) for country in ("Chile", "France", "Ghana", "Japan", "Peru") for year in years]
    frame = pd.DataFrame(rows, columns=["country", "year"])
    assert suggested(frame) == suggested(frame[["year", "country"]]) == {"unit": "country", "time": "year"}


def test_an_id_is_the_unit_beside_dates_and_the_one_of_two_whole_numbers_with_more_values_is():
    dates = list(pd.date_range("2001", periods=6, freq="YS"))
    frame = pd.DataFrame([(i, d) for i in (1, 2, 3) for d in dates], columns=["year", "firm"])
    assert suggested(frame) == {"unit": "year", "time": "firm"}
    frame = pd.DataFrame([(y, i) for i in range(1, 6) for y in (2001, 2002, 2003)], columns=["year", "firm"])
    assert suggested(frame) == PANEL


def test_an_unbalanced_panel_is_suggested():
    assert suggested(firms(GRID[1:])) == PANEL


@pytest.mark.parametrize(
    ("frame", "why"),
    [
        (firms([*GRID, GRID[0]]), "a unit and period repeat"),
        (firms(GRID).assign(year=[*range(1, 12), 1]), "most periods hold one row"),
        (firms([*GRID[:-1], ("d", 2004)]), "one period holds one row"),
        (firms([(f"firm {i}", 2001 + i % 2) for i in range(12)]), "no unit has a second row"),
        (firms(GRID).assign(year=["x", "y", "z"] * 4), "neither column is a time"),
        (firms(GRID).assign(year=[1.5, 2.5, 3.5] * 4), "the time isn't whole"),
        (firms(GRID).assign(firm=[None, *"aabbbcccddd"]), "a row has no unit"),
        (firms([(f"{a}-01-01", f"{b}-06-30") for a in (2001, 2002) for b in (2003, 2004)]), "neither column is a unit"),
    ],
)
def test_no_other_pair_is_suggested(frame, why):
    assert suggested(frame) is None, why


def test_the_first_pair_in_column_order_is_suggested():
    frame = firms(GRID).assign(wave=[1, 2, 3] * 4, plant=[firm.upper() for firm, _ in GRID])
    assert suggested(frame[["plant", "wave", "firm", "year"]]) == {"unit": "plant", "time": "wave"}


def test_a_wide_file_is_searched_in_bounded_time():
    """100,000 rows by 50 whole-number columns no pair of which identifies the rows, many of which nearly do."""
    rng = np.random.default_rng(3)
    frame = pd.DataFrame({f"c{i}": rng.integers(0, 40 + 800 * i, 100_000) for i in range(50)})
    started = perf_counter()
    assert suggested(frame) is None
    assert perf_counter() - started < 6


def test_a_balanced_panels_shape():
    assert panel_data.panel_shape(firms(GRID), PANEL) == {
        "units": 4,
        "rowsPerUnit": [3, 3.0, 3],
        "noUnit": {"count": 0, "rows": []},
        "periods": {
            "count": 3,
            "balanced": True,
            "repeats": {"count": 0, "rows": []},
            "noTime": {"count": 0, "rows": []},
        },
    }


def test_an_unbalanced_panels_shape_counts_repeats_and_rows_without_a_unit_or_time():
    frame = firms([("a", 1), ("a", 1), ("a", 2), ("b", 1), ("b", None), (None, 1), (None, 1), ("b", None)])
    frame.index += 10
    assert panel_data.panel_shape(frame, PANEL) == {
        "units": 2,
        "rowsPerUnit": [3, 3.0, 3],
        "noUnit": {"count": 2, "rows": [15, 16]},
        "periods": {
            "count": 2,
            "balanced": False,
            "repeats": {"count": 2, "rows": [10, 11]},
            "noTime": {"count": 2, "rows": [14, 17]},
        },
    }


def test_a_date_written_two_ways_is_one_period():
    """The pandas text of midnight, beside the date alone."""
    times = ["2020-01-31", "2020-02-29", "2020-01-31 00:00:00"]
    frame = firms([(firm, time) for firm in ("a", "b") for time in times]).drop(index=5)
    shape = panel_data.panel_shape(frame, PANEL)["periods"]
    assert (shape["count"], shape["balanced"], shape["repeats"]) == (2, True, {"count": 2, "rows": [0, 2]})
    assert panel_data.repeated_rows(frame, [], PANEL) == {"count": 2, "rows": [0, 2], "handled": False}
    kept = block("filter", column="year", op="!=", value="2020-01-31")
    assert panel_data.repeated_rows(frame, [kept], PANEL)["handled"]
    # So the pair doesn't tell every row apart, and does once no firm has the date twice.
    assert suggested(pd.concat([frame, frame.assign(firm=frame.firm + "2")])) is None
    assert (
        suggested(firms([(firm, time) for firm, time in zip("aabb", [*times[:2], *times[1:]], strict=True)])) == PANEL
    )


def test_a_date_written_two_ways_is_one_unit():
    """Cohorts known by the day they started, each written with midnight in its second year."""
    days = ["2020-01-31", "2020-02-29", "2020-03-31"]
    frame = firms([(day + " 00:00" * (year == 2), year) for day in days for year in (1, 2)]).assign(size=[1, 1] * 3)
    shape = panel_data.panel_shape(frame, PANEL)
    assert (shape["units"], shape["rowsPerUnit"], shape["periods"]["balanced"]) == (3, [2, 2, 2], True)
    assert panel_data.constant_within(frame.assign(size=[1, 2, 1, 1, 1, 1]), ["size"], "firm") == {"size": False}
    # Nor does a date change that its rows write two ways.
    assert panel_data.constant_within(frame.assign(born=frame.firm, unit=[1, 1, 2, 2, 3, 3]), ["born"], "unit") == {
        "born": True
    }
    frame["year"] = 1
    assert panel_data.panel_shape(frame, PANEL)["periods"]["repeats"]["count"] == 6
    assert panel_data.repeated_rows(frame, [], PANEL) == {"count": 6, "rows": list(range(6)), "handled": False}
    # Text that isn't all dates is compared as it is.
    assert panel_data.panel_shape(frame.replace({"firm": {days[0]: "north"}}), PANEL)["units"] == 6


def test_a_panel_without_a_time_column_or_a_unit_has_a_shape_too():
    assert panel_data.panel_shape(firms(GRID), PANEL | {"time": None})["periods"] is None
    empty = panel_data.panel_shape(firms([(None, 1), (None, 2)]), PANEL)
    assert (empty["units"], empty["rowsPerUnit"], empty["periods"]["balanced"]) == (0, [0, 0, 0], False)


def test_a_shape_lists_the_first_hundred_rows_and_refuses_a_column_the_data_lacks():
    shape = panel_data.panel_shape(firms([("a", 1)] * 150), PANEL)
    assert shape["periods"]["repeats"] == {"count": 150, "rows": list(range(100))}
    with pytest.raises(EngineError, match="no column called firm"):
        panel_data.panel_shape(pd.DataFrame({"year": [1]}), PANEL)


@pytest.mark.parametrize("times", [[1.5, 2, 3], ["x", "y", "z"], [1, 2, np.inf]])
def test_a_time_column_of_anything_but_whole_numbers_or_dates_is_refused(times):
    with pytest.raises(EngineError, match="year can't be the time column") as raised:
        panel_data.panel_shape(firms(GRID).assign(year=times * 4), PANEL)
    assert (raised.value.kind, raised.value.fields) == ("not-a-time", {"column": "year"})


@pytest.mark.parametrize("times", [[1.0, 2.0, None], ["2001-01-01", None, "2002-01-01"], [0, 1, 0]])
def test_a_time_column_may_miss_values(times):
    shape = panel_data.panel_shape(firms(GRID).assign(year=times * 4), PANEL)
    assert shape["periods"]["count"] == 2


def block(kind: str, **params) -> dict:
    return {"id": kind, "enabled": True, "kind": kind, "params": params}


def test_repeated_rows_are_found_as_loaded_and_handled_once_the_pipeline_leaves_none():
    frame = firms([("a", 1), ("a", 1), ("a", 2), ("b", 1), (None, 1), (None, 1)]).assign(wave=[1, 2, 1, 1, 1, 1])
    found = {"count": 2, "rows": [0, 1]}
    rename = block("rename", **{"from": "firm", "to": "company"})
    keep = block("filter", column="wave", op="==", value=1)
    for blocks, handled in [
        ([], False),
        ([rename], False),
        ([rename, keep], True),
        ([keep | {"enabled": False}], False),
    ]:
        assert panel_data.repeated_rows(frame, blocks, PANEL) == found | {"handled": handled}
    assert panel_data.repeated_rows(frame.iloc[2:], [], PANEL) == {"count": 0, "rows": [], "handled": False}


def test_whether_each_column_never_changes_within_a_unit():
    frame = firms([("a", 1), ("a", 2), ("b", 1), ("b", 2), (None, 3), (None, 4)]).assign(
        region=["n", "n", "s", None, "x", "y"], size=[5, 5, 7, 7.5, 1, 2]
    )
    expected = {"firm": True, "year": False, "region": True, "size": False}
    assert panel_data.constant_within(frame, list(expected), "firm") == expected


def test_period_dummies_are_a_dummies_recipe_on_a_whole_number_time_column():
    _, table = io.read_sample("wagepan")
    years = range(1981, 1988)
    recipe = {
        "id": "periods",
        "name": "year",
        "kind": "dummies",
        "inputs": ["year"],
        "params": {
            "dummies": [{"id": str(year), "name": f"year_{year}", "values": [year]} for year in years],
            "base": [1980],
        },
    }
    built, _ = build_terms(table.frame, [recipe])
    for year in years:
        assert built[f"year_{year}"].tolist() == table.frame[f"d{year - 1900}"].tolist()
