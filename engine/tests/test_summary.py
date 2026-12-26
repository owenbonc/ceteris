import json

import numpy as np
import pandas as pd
import pytest
import wooldridge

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


def test_a_mean_whose_sum_passes_a_doubles_range_is_given():
    frame = pd.DataFrame({"x": np.ldexp([1.0, 1.25, 1.5, 1.75], 1023)})
    column = summary.summarize(frame, [{"name": "x", "kind": "numeric"}], [], [])["columns"][0]
    assert column["mean"] == np.ldexp(1.375, 1023)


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
    held = ask("applyPipeline", {"dataset": dataset, "firstRow": 2, "clean": [], "terms": []})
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
