import json
from fractions import Fraction
from math import sqrt

import numpy as np
import pandas as pd
import pytest
import wooldridge
from conftest import COMMAS

from ceteris_engine import EngineError, protocol, summary, terms


@pytest.fixture
def wage2() -> pd.DataFrame:
    return wooldridge.data("wage2")


def test_numeric_statistics_match_pandas_and_ignore_missing_values(wage2):
    result = summary.summarize(wage2, [{"name": "feduc", "kind": "numeric"}], [], [])["columns"][0]
    described = wage2["feduc"].describe()
    assert (result["count"], result["missing"]) == (described["count"], 194)
    expected = [described[s] for s in ("mean", "std", "min", "25%", "50%", "75%", "max")]
    stats = [result[s] for s in ("mean", "sd", "min", "q1", "median", "q3", "max")]
    assert stats == pytest.approx(expected, rel=1e-12)
    # Sturges' rule: log2(741) + 1 rounds up to 11 bars, from the minimum to the maximum.
    histogram = result["histogram"]
    assert (len(histogram["counts"]), sum(histogram["counts"])) == (11, 741)
    assert (histogram["edges"][0], histogram["edges"][-1]) == (described["min"], described["max"])
    native, _ = np.histogram(wage2["feduc"].dropna(), bins="sturges")
    assert histogram["shares"] == pytest.approx(native / wage2["feduc"].notna().sum(), rel=1e-12)


@pytest.mark.parametrize("power", [-990, -530, 520, 990])
def test_an_sd_and_a_correlation_are_the_same_in_any_units_beside_missing_values(wage2, power):
    """A power of two changes no digit of a double, and the squares of these leave its range."""
    frame = wage2[["feduc", "wage"]]
    moved = frame.assign(feduc=np.ldexp(frame["feduc"] / 32, power))
    kept, found = (summary.summarize(f, [{"name": "feduc", "kind": "numeric"}], list(f), []) for f in (frame, moved))
    assert found["correlations"] == kept["correlations"]
    assert found["columns"][0]["sd"] == np.ldexp(kept["columns"][0]["sd"] / 32, power)


@pytest.mark.parametrize("size", [1e158, 1e161, -1.797e308])
def test_a_number_far_out_never_reaches_a_correlation_whose_rows_leave_it_out(size):
    a, b, c = np.random.default_rng(1).normal(size=(3, 50))
    frame = pd.DataFrame({"a": a, "b": a + b, "c": c})
    frame.loc[7, ["a", "b"]] = [size, np.nan]
    matrix = summary.summarize(frame, [], list(frame), [])["correlations"]["matrix"]
    kept = frame.drop(index=7).corr().to_numpy()
    assert (matrix[0][1], matrix[1][0], matrix[1][2]) == pytest.approx((kept[0, 1], kept[0, 1], frame.b.corr(frame.c)))
    assert matrix[0][0] == pytest.approx(1)


@pytest.mark.parametrize("unit", [1e-155, 1e-161, 1e-200, 1e155, 1e200])
def test_a_correlation_is_that_of_the_rows_a_pair_shares_however_far_they_lie_from_the_rest(unit):
    x, error = np.random.default_rng(1).normal(size=(2, 30))
    frame = pd.DataFrame({"x": [1, *x * unit], "y": [np.nan, *x + error]})
    matrix = summary.summarize(frame, [], ["x", "y"], [])["correlations"]["matrix"]
    assert matrix[0][1] == matrix[1][0] == pytest.approx(np.corrcoef(x, x + error)[0, 1], rel=1e-12)


def _exact_correlation(x: np.ndarray, y: np.ndarray) -> float:
    """In exact fractions of the numbers the doubles hold, rounded once at the end."""
    xs, ys = ([Fraction(float(v)) for v in column] for column in (x, y))
    mx, my = sum(xs) / len(xs), sum(ys) / len(ys)
    sxy = sum((a - mx) * (b - my) for a, b in zip(xs, ys, strict=True))
    squared = sxy**2 / (sum((a - mx) ** 2 for a in xs) * sum((b - my) ** 2 for b in ys))
    return sqrt(squared) * (1 if sxy > 0 else -1)


def _correlation(x, y) -> float:
    return summary.summarize(pd.DataFrame({"x": x, "y": y}), [], ["x", "y"], [])["correlations"]["matrix"][0][1]


@pytest.mark.parametrize("missing", [False, True])
def test_a_correlation_that_is_exactly_zero_is_given_as_zero(missing):
    """A balanced panel's unit and year, whose means round, and decimals that no double holds exactly."""
    unit, year = np.repeat(np.arange(1.0, 42) * 311, 7), np.tile(np.arange(1976.0, 1983), 41)
    assert _exact_correlation(unit, year) == 0
    step, wave = np.tile([0.1, 0.2, 0.3, 0.2], 70), np.tile([1.1, -2.2, 1.1, 3.3], 70)
    assert 0 < abs(_exact_correlation(step, wave)) < 1e-15
    for x, y in ((unit, year), (year, unit), (step, wave)):
        if missing:
            x, y = np.append(x, np.nan), np.append(y, 1e6)
        assert _correlation(x, y) == 0


@pytest.mark.parametrize("level", [0, 1976])
def test_a_small_correlation_the_data_hold_is_given_as_exact_arithmetic_has_it(level):
    x = np.tile([1.0, 2, 3, 4], 250) + level
    y = np.tile([1.0, -1, -1, 1], 250)
    y[3] += 1e-7
    exact = _exact_correlation(x, y)
    assert 0 < exact < 1e-8
    assert _correlation(x, y) == pytest.approx(exact, rel=1e-4)


def test_the_cut_for_rounding_stays_under_a_hundred_thousandth_of_one_over_root_n():
    """At a level of 1e9 rounding could make 1e-6 or so, and only what is under 1e-5 / sqrt(100) is given as 0."""
    x = np.tile([1.0, 2, 3, 4], 25) + 1e9
    for nudge, cut in ((1e-4, False), (1e-5, True)):
        y = np.tile([1.0, -1, -1, 1], 25)
        y[3] += nudge
        exact = _exact_correlation(x, y)
        assert (exact < 1e-6) == cut
        assert _correlation(x, y) == (0 if cut else pytest.approx(exact, rel=1e-4))


def test_two_columns_missing_in_different_rows_are_correlated_over_the_rows_with_both():
    x, y = np.random.default_rng(5).normal(size=(2, 50))
    x[3], y[[7, 8]] = np.nan, np.nan
    assert _correlation(x, y) == pytest.approx(pd.Series(x).corr(pd.Series(y)), rel=1e-12)


def test_columns_far_from_zero_that_barely_vary_keep_their_correlation():
    assert _correlation([1e17, 1e17 + 16, 1e17 + 32], [1, 2, 3]) == pytest.approx(1)
    assert _correlation([1e17, 1e17 + 16, 1e17 + 32], [1, 2, 1]) == pytest.approx(0, abs=1e-15)


def test_a_correlation_never_passes_one_and_a_column_that_never_varies_has_none():
    x = np.random.default_rng(3).normal(size=(200, 9))
    frame = pd.DataFrame(np.hstack([x, -3 * x, np.full((200, 1), 0.1)]), columns=[f"c{i}" for i in range(19)])
    matrix = summary.summarize(frame, [], list(frame), [])["correlations"]["matrix"]
    assert max(abs(r) for row in matrix[:-1] for r in row[:-1]) == 1
    assert matrix[-1] == [None] * 19


def test_a_mean_whose_sum_passes_a_doubles_range_is_given():
    frame = pd.DataFrame({"x": np.ldexp([1.0, 1.25, 1.5, 1.75], 1023)})
    column = summary.summarize(frame, [{"name": "x", "kind": "numeric"}], [], [])["columns"][0]
    assert column["mean"] == np.ldexp(1.375, 1023)


@pytest.mark.parametrize(
    ("values", "whole"),
    [([1976, np.nan, 1983], True), ([-0.0, 1e300], True), ([1976, 1983.5], False), ([1.0, np.inf], False)],
)
def test_a_column_says_whether_its_values_are_all_whole_numbers(values, whole):
    frame = pd.DataFrame({"x": values})
    assert summary.summarize(frame, [{"name": "x", "kind": "numeric"}], [], [])["columns"][0]["whole"] is whole


def test_a_log_column_gets_the_statistics_and_histogram_of_a_numeric_one(wage2):
    as_log, as_numeric = (
        summary.summarize(wage2, [{"name": "lwage", "kind": kind}], [], []) for kind in ("log", "numeric")
    )
    assert as_log == as_numeric
    assert as_log["columns"][0]["kind"] == "numeric"


def test_a_binary_column_gets_its_share_and_two_bars(wage1):
    result = summary.summarize(wage1, [{"name": "female", "kind": "binary"}], [], [])["columns"][0]
    assert result["mean"] == pytest.approx(wage1["female"].mean())
    assert result["histogram"] == {"edges": [0, 0.5, 1], "counts": [274, 252], "shares": [274 / 526, 252 / 526]}


def test_a_categorical_column_gets_a_frequency_table_and_other_kinds_their_counts():
    frame = pd.DataFrame({"region": ["north", "south", "north", None], "note": ["a", "b", None, None]})
    columns = summary.summarize(
        frame, [{"name": "region", "kind": "categorical"}, {"name": "note", "kind": "text"}], [], []
    )["columns"]
    assert columns == [
        {
            "kind": "categorical",
            "name": "region",
            "count": 3,
            "missing": 1,
            "frequencies": [
                {"value": value, "count": int(n), "share": share}
                for (value, n), share in zip(
                    frame["region"].value_counts().items(), frame["region"].value_counts(normalize=True), strict=True
                )
            ],
        },
        {"kind": "other", "name": "note", "count": 2, "missing": 2},
    ]


def test_correlations_are_pairwise_and_scatter_points_drop_missing_rows(wage1):
    frame = wage1[["lwage", "educ", "exper"]].copy()
    frame.loc[:9, "educ"] = np.nan
    result = summary.summarize(frame, [], ["lwage", "educ", "exper"], [("educ", "lwage")])
    assert result["correlations"]["columns"] == ["lwage", "educ", "exper"]
    assert np.array(result["correlations"]["matrix"]) == pytest.approx(frame.corr().to_numpy(), rel=1e-12)
    known = frame.dropna(subset=["educ"])
    assert result["scatter"] == [
        {"x": "educ", "y": "lwage", "xs": known["educ"].tolist(), "ys": known["lwage"].tolist()}
    ]


def test_a_statistic_that_doesnt_exist_is_null_and_the_result_is_valid_json():
    frame = pd.DataFrame({"x": [5.0, np.nan], "y": [1.0, 1.0]})
    result = summary.summarize(frame, [{"name": "x", "kind": "numeric"}], ["x", "y"], [])
    assert result["columns"][0]["sd"] is None
    assert result["correlations"]["matrix"][1][1] is None
    json.dumps(result, allow_nan=False)


@pytest.mark.parametrize(
    "request_",
    [
        {"columns": [{"name": "name", "kind": "numeric"}], "correlate": [], "scatter": []},
        {"columns": [], "correlate": ["name"], "scatter": []},
        {"columns": [], "correlate": [], "scatter": [("wage", "salary")]},
    ],
)
def test_a_summary_of_text_as_numbers_or_of_a_missing_column_is_refused(request_):
    with pytest.raises(EngineError) as raised:
        summary.summarize(pd.DataFrame({"wage": [3.1], "name": ["a"]}), **request_)
    assert raised.value.kind == "bad-request"


def test_summarize_answers_through_the_protocol_on_a_sample():
    def ask(type_: str, payload: dict) -> dict:
        return json.loads(protocol.respond(json.dumps({"id": "r", "type": type_, "payload": payload})))["result"]

    dataset = ask("loadSample", {"name": "gpa1"})["meta"]["hash"]
    held = ask("applyPipeline", {"dataset": dataset, "firstRow": 2, "csv": COMMAS, "clean": [], "terms": []})
    key = {"dataset": dataset, "pipeline": held["pipelineHash"], "recipes": held["recipeHash"]}
    result = ask(
        "summarize",
        {
            "key": key,
            "columns": [{"name": "colGPA", "kind": "numeric"}],
            "correlate": [],
            "scatter": [["hsGPA", "colGPA"]],
        },
    )
    assert result["columns"][0]["count"] == 141
    assert len(result["scatter"][0]["xs"]) == 141


@pytest.mark.parametrize("values", [[10**17, 10**17 + 16, 10**17 + 32], [1e308, -1e308, 0.0]])
def test_values_too_close_or_too_far_apart_for_bars_share_one(values):
    frame = pd.DataFrame({"x": values, "y": [1, 2, 3]})
    x, y = summary.summarize(frame, [{"name": n, "kind": "numeric"} for n in "xy"], [], [])["columns"]
    assert x["histogram"] == {"edges": [float(min(values)), float(max(values))], "counts": [3], "shares": [1.0]}
    assert y["mean"] == 2


def test_a_date_written_two_ways_is_one_category_written_as_it_most_often_is():
    dates = ["2020-02-29 00:00", "2020-01-31", "2020-01-31 00:00", "2020-02-29 00:00", "2020-02-29", None]
    frame = pd.DataFrame({"date": dates, "code": ["2020", "2020-01", "a", "a", "a", None]})
    ref = [{"name": name, "kind": "categorical"} for name in frame]
    date, code = summary.summarize(frame, ref, [], [])["columns"]
    assert [(f["value"], f["count"], f["share"]) for f in date["frequencies"]] == [
        ("2020-02-29 00:00", 3, 0.6),
        ("2020-01-31", 2, 0.4),
    ]
    # Dates among other words stay as written.
    assert [f["value"] for f in code["frequencies"]] == ["a", "2020", "2020-01"]
    stored = pd.DataFrame({"date": pd.to_datetime(["2020-01-31", "2020-02-29", "2020-02-29"])})
    (date,) = summary.summarize(stored, ref[:1], [], [])["columns"]
    assert [(f["value"], f["count"]) for f in date["frequencies"]] == [("2020-02-29", 2), ("2020-01-31", 1)]


def test_now_and_today_are_words_and_no_dates():
    """pandas reads them as the moment it is asked, so the same column would never hold the same dates twice."""
    ended = pd.DataFrame({"ended": ["2019-01-01", "now", "now", "today", "2019-01-01 00:00"]})
    (column,) = summary.summarize(ended, [{"name": "ended", "kind": "categorical"}], [], [])["columns"]
    assert {f["value"]: f["count"] for f in column["frequencies"]} == {
        "now": 2,
        "today": 1,
        "2019-01-01": 1,
        "2019-01-01 00:00": 1,
    }
    dummies = {"dummies": [{"id": "n", "name": "still", "values": ["now"]}], "base": ["2019-01-01"]}
    recipe = {"id": "d", "name": "ended", "kind": "dummies", "inputs": ["ended"], "params": dummies}
    assert terms.build_terms(ended, [recipe])[0]["still"].tolist() == [0, 1, 1, 0, 0]
