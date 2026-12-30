"""A standard error the data can't give (section 8): exactly zero, so a computed one is rounding. test_fit.py judges the
rule against exact arithmetic; these are the models users meet it in, and every answer built from such an SE."""

import json
import re

import numpy as np
import pandas as pd
import pytest
from conftest import COMMAS

from ceteris_engine import protocol

SAMPLES = 150
REGIONS = ["d1", "d2", "d3"]


def never_in_two_groups(rng: np.random.Generator) -> pd.DataFrame:
    """200 people in four groups: a 0/1 outcome that is 0 for everyone in the base group and in d1's."""
    group = np.repeat(np.arange(4), 50)
    frame = pd.DataFrame({name: (group == i) * 1 for i, name in enumerate(REGIONS, 1)})
    return frame.assign(y=((group > 1) & (rng.random(200) < 0.4)) * 1)


def units(rng: np.random.Generator, outcome: str) -> pd.DataFrame:
    """40 units of 5 rows in four groups, and an outcome that never changes in the base group, or is also the same 0 for
    everyone in d1's."""
    unit = np.repeat(np.arange(40), 5)
    group = unit % 4
    frame = pd.DataFrame({name: (group == i) * 1 for i, name in enumerate(REGIONS, 1)})
    y = {
        "one figure in the base group": np.where(group == 0, 3.0, rng.normal(size=40)[unit] + rng.normal(size=200)),
        "0 in two groups": ((group > 1) & (rng.random(200) < 0.4)) * 1,
    }[outcome]
    return frame.assign(unit=unit, y=y)


def ask(kind: str, frame: pd.DataFrame, se: str, *, regressors=REGIONS, small_sample=False, **payload) -> dict:
    """The answer to a request on frame, sent as the worker sends it, on the model of y on regressors."""

    def send(type_: str, body: dict, data: bytes | None = None) -> dict:
        return json.loads(protocol.respond(json.dumps({"id": "r", "type": type_, "payload": body}), data))

    file = frame.to_csv(index=False).encode()
    dataset = send("loadDataset", {"name": "groups.csv", "format": "csv"}, file)["result"]["hash"]
    built = send("applyPipeline", {"dataset": dataset, "firstRow": 2, "csv": COMMAS, "clean": [], "terms": []})[
        "result"
    ]
    key = {"dataset": dataset, "pipeline": built["pipelineHash"], "recipes": built["recipeHash"]}
    spec = {"outcome": "y", "regressors": regressors, "estimator": {"kind": "ols"}, "se": se} | (
        {"clusterBy": "unit"} if se == "cluster" else {}
    )
    return send(kind, {"key": key, "spec": spec, "smallSample": small_sample, "recipes": {}, **payload})


def estimated(frame: pd.DataFrame, se: str, **options) -> dict[str, dict]:
    answer = ask("estimate", frame, se, focus="d1", recipes={}, **options)
    assert answer["ok"], answer["error"]
    return {coef["term"]: coef for coef in answer["result"]["coefs"]}


@pytest.mark.parametrize("se", ["HC0", "HC1", "HC2", "HC3"])
def test_a_coefficient_whose_robust_se_is_zero_is_never_a_result(se):
    """d1's coefficient is 0 and its robust SE is 0, so a t made of the two is rounding over rounding."""
    rng = np.random.default_rng(1)
    for _ in range(SAMPLES):
        frame = never_in_two_groups(rng)
        coefs = estimated(frame, se)
        for term in ("const", "d1"):
            assert coefs[term].keys() == {"term", "estimate", "unavailable", "classicalSe"}, coefs[term]
            assert str(coefs[term]["estimate"]) == "0.0" and coefs[term]["classicalSe"] > 0.01
        for term in ("d2", "d3"):
            assert coefs[term]["t"] > 1 and "conclusion" in coefs[term]
        test = {"kind": "linear", "combination": [{"term": "d1", "weight": 1}], "value": 0}
        assert ask("runTest", frame, se, test=test).get("error", {}).get("kind") == "no-test"


@pytest.mark.parametrize(
    ("outcome", "without"), [("one figure in the base group", {"const"}), ("0 in two groups", {"const", "d1"})]
)
def test_a_group_whose_outcome_never_changes_never_gets_a_clustered_model_refused(outcome, without):
    rng = np.random.default_rng(2)
    for _ in range(SAMPLES):
        coefs = estimated(units(rng, outcome), "cluster")
        assert {term for term, coef in coefs.items() if "unavailable" in coef} == without
        assert all(("conclusion" in coef) == (term not in without) for term, coef in coefs.items())


def robust(se: str) -> str:
    """Why there is no se. Only HC2 and HC3 divide by what a row's leverage leaves of 1."""
    lone = " or one row alone decides the estimate" if se in ("HC2", "HC3") else ""
    return (
        f"There is no {se} SE, because the outcome doesn't vary in the rows that decide the estimate, or varies so "
        "much less there than in other rows that rounding hides it, as when a 0/1 outcome is the same for everyone in "
        "the base group and in the group a dummy marks, or a few rows hold a typo many orders of magnitude out, or "
        f"because a term is almost an exact combination of others{lone}."
    )


CLUSTERED = (
    "There is no clustered SE, because the outcome doesn't vary between the clusters that decide the estimate, or "
    "varies so much less between them than between others that rounding hides it, as when it never changes in the base "
    "group, which decides the intercept, or a few rows hold a typo many orders of "
    "magnitude out, or because a term is almost an exact combination of others."
)
CLASSICAL = "There is no classical SE, because a term is almost an exact combination of others."


@pytest.mark.parametrize("se", ["HC0", "HC1", "HC2", "HC3"])
def test_the_reason_a_robust_se_is_missing_names_the_se_and_its_causes(se):
    coefs = estimated(never_in_two_groups(np.random.default_rng(3)), se, small_sample=True)
    assert coefs["d1"]["unavailable"] == robust(se)
    assert coefs["d1"]["hc3"] == {"unavailable": robust("HC3")}
    assert coefs["d2"]["hc3"].keys() == {"se", "t", "p", "ci"}


def test_an_se_that_a_typo_in_another_group_hides_is_left_out_for_a_reason_true_of_it():
    """Three groups of 200 whose outcome varies by a few units, but for five rows of the third that hold 1e11: the
    exact HC1 SEs of the base group's mean and of d1 are about .3, and rounding leaves nothing of them."""
    group = np.repeat(np.arange(3), 200)
    y = np.random.default_rng(0).integers(-7, 8, 600) * 1.0
    y[400:405] = 1e11
    frame = pd.DataFrame({"d1": (group == 1) * 1, "d2": (group == 2) * 1, "y": y})
    coefs = estimated(frame, "HC1", regressors=["d1", "d2"])
    assert coefs["d1"]["unavailable"] == robust("HC1") and coefs["d2"]["se"] > 0
    assert "or varies so much less there than in other rows that rounding hides it" in robust("HC1")
    assert "or a few rows hold a typo many orders of magnitude out" in robust("HC1")


def test_an_hc3_se_lost_to_one_row_far_out_on_the_only_regressor_says_that_a_row_can_decide_the_estimate():
    """40 rows in pairs about a line and one so far out on it that its leverage is 1 - 1.2e-8."""
    rng = np.random.default_rng(3)
    x, errors = rng.normal(size=20).repeat(2), rng.normal(size=20).repeat(2) * np.tile([1, -1], 20)
    x, errors = np.append(x, 7.1e4), np.append(errors, 1)
    coef = estimated(pd.DataFrame({"d1": x, "y": 30 * x + errors}), "HC1", regressors=["d1"], small_sample=True)["d1"]
    assert coef["se"] > 0 and coef["hc3"] == {"unavailable": robust("HC3")}


def test_a_model_with_a_dummy_for_each_cluster_has_no_clustered_ses_and_says_why():
    """Each cluster's residuals sum to zero, so every clustered SE is zero though the outcome varies in each: each
    dummy's rests on its own cluster and the base one's."""
    unit = np.repeat(np.arange(8), 6)
    names = [f"d{i}" for i in range(1, 8)]
    frame = pd.DataFrame({name: (unit == i) * 1 for i, name in enumerate(names, 1)})
    frame = frame.assign(unit=unit, y=np.random.default_rng(4).normal(size=48))
    coefs = estimated(frame, "cluster", regressors=names)
    alone = "There is no clustered SE, because the rows of one cluster alone identify this estimate, as when a dummy "
    alone += "is 1 for one cluster only. The SE would leave out that cluster's own error and be far too small."
    assert {coef.get("unavailable") for coef in coefs.values()} == {alone}


@pytest.mark.parametrize(("se", "why"), [("classical", CLASSICAL), ("HC1", robust("HC1"))])
def test_a_term_almost_a_copy_of_another_leaves_out_even_the_classical_se(se, why):
    rng = np.random.default_rng(1)
    d1 = rng.normal(size=60)
    frame = pd.DataFrame({"d1": d1, "d2": d1 + 1e-12 * rng.normal(size=60), "y": d1 + rng.normal(size=60)})
    coefs = estimated(frame, se, regressors=["d1", "d2"])
    assert (coefs["d1"]["unavailable"], coefs["d1"]["classicalSe"]) == (why, {"unavailable": CLASSICAL})


def near_copies(rows: int, gap: float, apart: np.ndarray, spread: np.ndarray) -> pd.DataFrame:
    """d2 is d1 but for gap times apart, and the errors' SD in each row is spread."""
    rng = np.random.default_rng(1)
    d1, by = rng.normal(size=rows), rng.normal(size=rows) * apart
    return pd.DataFrame({"d1": d1, "d2": d1 + gap * by, "y": d1 + rng.normal(size=rows) * spread})


def test_a_coefficient_with_no_se_of_its_own_keeps_hc3s_and_draws_no_conclusion():
    """Two near copies apart in two rows above all, where the errors are largest: HC3 alone scales their residuals back
    up."""
    far = np.arange(40) < 2
    frame = near_copies(40, 1.25e-9, np.where(far, 6, 1), np.where(far, 5, 1))
    for coef in list(estimated(frame, "HC1", regressors=["d1", "d2"], small_sample=True).values())[1:]:
        assert coef.keys() == {"term", "estimate", "unavailable", "classicalSe", "hc3"}, coef
        assert coef["unavailable"] == robust("HC1") and coef["hc3"].keys() == {"se", "t", "p", "ci"}


def test_a_t_test_without_the_classical_se_beside_it_is_refused_though_its_own_and_hc3s_can_be_given():
    """Two near copies apart in the rows where the outcome varies most, so only the robust SEs see how much."""
    spread = np.where(np.arange(200) % 10 == 0, 10, 0.1)
    frame, both = near_copies(200, 4e-10, spread, spread), {"regressors": ["d1", "d2"], "small_sample": True}
    coef = estimated(frame, "HC1", **both)["d2"]
    assert coef["se"] > 0 and coef["hc3"]["se"] > 0 and coef["classicalSe"] == {"unavailable": CLASSICAL}
    test = {"kind": "linear", "combination": [{"term": "d2", "weight": 1}], "value": 0}
    assert ask("runTest", frame, "HC1", **both, test=test)["error"] == {"kind": "no-test", "message": CLASSICAL}


def test_a_classical_model_whose_hc3_column_is_missing_keeps_its_own_and_draws_no_conclusion():
    frame = never_in_two_groups(np.random.default_rng(3))
    coefs = estimated(frame, "classical", small_sample=True)
    assert coefs["d1"].keys() == {"term", "estimate", "se", "t", "p", "ci", "ownSignificant", "classicalSe", "hc3"}
    assert coefs["d1"]["se"] == coefs["d1"]["classicalSe"] > 0.01
    assert "conclusion" in coefs["d2"]


@pytest.mark.parametrize(("se", "small_sample"), [("HC1", False), ("HC1", True), ("classical", True)])
def test_a_t_test_is_refused_when_any_se_it_shows_cant_be_given(se, small_sample):
    frame = never_in_two_groups(np.random.default_rng(3))
    d1, d2 = {"term": "d1", "weight": 1}, {"term": "d2", "weight": 1}
    for value in (0, 1):
        test = {"kind": "linear", "combination": [d1], "value": value, "direction": "+"}
        error = ask("runTest", frame, se, small_sample=small_sample, test=test)["error"]
        assert error == {"kind": "no-test", "message": robust("HC3" if se == "classical" else se)}
    test = {"kind": "linear", "combination": [d1, d2], "value": 0}
    assert ask("runTest", frame, se, small_sample=small_sample, test=test)["result"]["statistic"] > 1


def test_a_t_test_of_two_groups_with_the_same_fixed_outcome_is_refused_like_the_joint_test_of_it():
    """75 people in three groups, a 0/1 outcome that is 1 for everyone in the base group and in d1's."""
    rng = np.random.default_rng(7)
    group = np.repeat(np.arange(3), 25)
    for _ in range(SAMPLES):
        frame = pd.DataFrame({"d1": (group == 1) * 1, "d2": (group == 2) * 1})
        frame["y"] = ((group < 2) | (rng.random(75) < 0.4)) * 1
        linear = {"kind": "linear", "combination": [{"term": "d1", "weight": 1}], "value": 0}
        for test in (linear, {"kind": "joint", "terms": ["d1"]}):
            answer = ask("runTest", frame, "HC1", regressors=["d1", "d2"], test=test)
            assert not answer["ok"] and answer["error"]["kind"] == "no-test", answer


@pytest.mark.parametrize(
    ("se", "small_sample", "why"), [("HC1", False, "HC1"), ("HC1", True, "HC3"), ("classical", True, "HC3")]
)
def test_the_minimum_detectable_effect_is_left_out_with_the_se_it_is_made_from(se, small_sample, why):
    frame = never_in_two_groups(np.random.default_rng(3))
    options = {"small_sample": small_sample, "recipes": {}}
    assert ask("estimate", frame, se, focus="d1", **options)["result"]["mde"] == {"unavailable": robust(why)}
    assert ask("estimate", frame, se, focus="d2", **options)["result"]["mde"]["value"] > 0
    # The SE is the focus's own, so a classical model outside a small-sample estimand still has one.
    assert ask("estimate", frame, "classical", focus="d1", recipes={})["result"]["mde"]["value"] > 0


LOG = {"y": {"kind": "log", "inputs": ["wage"], "params": {}}}


def cells(values: dict[tuple, float | None], names: list[str]) -> pd.DataFrame:
    """30 rows with each tuple's values of names: y is its one figure, or varies where that is None."""
    rng = np.random.default_rng(5)
    parts = [
        pd.DataFrame(dict(zip(names, key, strict=True)), index=range(30)).assign(
            y=rng.normal(1, 0.5, 30) if figure is None else figure
        )
        for key, figure in values.items()
    ]
    return pd.concat(parts, ignore_index=True)


def helped(frame: pd.DataFrame, regressors: list[str], request: dict, recipes: dict) -> dict:
    answer = ask("helper", frame, "HC1", regressors=regressors, small_sample=True, helper=request, recipes=recipes)
    assert answer["ok"], answer["error"]
    return answer["result"]


def only(estimate: float) -> dict:
    """A reading that keeps its estimate alone."""
    why = {"unavailable": robust("HC1"), "hc3": {"unavailable": robust("HC3")}}
    return {"estimate": pytest.approx(estimate, rel=1e-9)} | why


def test_a_log_reading_and_its_exact_percentage_keep_their_estimates_without_an_se():
    frame = cells({(0, 0): 0.7, (1, 0): 1.2, (0, 1): None}, ["d1", "d2"])
    result = helped(frame, ["d1", "d2"], {"kind": "logs", "term": "d1"}, LOG)
    assert (result["effect"], result["exact"]) == (only(50), only(100 * np.expm1(0.5)))


def test_an_exact_percentage_whose_hc3_interval_alone_is_too_large_for_a_number_is_left_out():
    """One row far out on the regressor and off the others' line, so that HC3's SE is many times HC1's: e^709 is about
    the largest a number holds."""
    rng = np.random.default_rng(1)
    x, errors = np.append(rng.normal(size=39), 30), np.append(rng.normal(size=39), 900)
    frame = pd.DataFrame({"d1": x, "y": 650 * x + errors})
    alone = helped(frame, ["d1"], {"kind": "logs", "term": "d1"}, LOG)
    assert alone["effect"]["ci"][1] < 100 * 700 < 100 * 710 < alone["effect"]["hc3"]["ci"][1]
    assert alone["percentTooLarge"] is True and "exact" not in alone


def test_an_extra_gap_keeps_its_estimate_without_an_se():
    """The four groups' figures decide the gap, and only a fifth group's outcome varies."""
    figures = {(0, 0, 0, 0): 1.0, (1, 0, 0, 0): 1.5, (0, 1, 0, 0): 2.0, (1, 1, 1, 0): 2.2, (0, 0, 0, 1): None}
    names = ["female", "married", "both", "other"]
    recipes = {"both": {"kind": "interaction", "inputs": ["female", "married"], "params": {}}}
    result = helped(cells(figures, names), names, {"kind": "gap", "term": "both"}, recipes)
    assert result["effect"] == only(-0.3)


def test_a_quadratics_marginal_effect_and_turning_point_keep_their_estimates_without_an_se():
    """The parabola through 1, 3 and 4 at x = 0, 1 and 2 is 1 + 2.5 x - 0.5 x^2."""
    figures = {(0, 0, 0): 1.0, (1, 1, 0): 3.0, (2, 4, 0): 4.0, (0, 0, 1): None}
    names = ["x", "xsq", "other"]
    result = helped(cells(figures, names), names, {"kind": "quadratic", "term": "x", "square": "xsq", "at": 1}, {})
    assert (result["marginal"], result["turningPoint"]) == (only(1.5), only(2.5))


def test_an_interactions_effect_is_left_without_an_se_only_at_the_value_whose_groups_never_vary():
    figures = {(0, 0, 0): 1.0, (1, 0, 0): 1.5, (0, 1, 0): None, (1, 1, 1): None}
    names = ["female", "married", "both"]
    request = {"kind": "interaction", "term": "female", "by": "married", "interaction": "both", "at": [0, 1]}
    never, varies = helped(cells(figures, names), names, request, LOG)["effects"]
    assert never == only(0.5) | {"at": 0, "exact": only(100 * np.expm1(0.5))}
    for reading, column in ((varies, {"se", "t", "p", "ci"}), (varies["exact"], {"se", "ci"})):
        assert reading["se"] > 0 and reading["hc3"].keys() == column
    assert "conclusion" in varies


def balanced(values: dict[tuple, float], names: list[str]) -> pd.DataFrame:
    """20 rows with each tuple's values of names, whose y lies as far above its figure as below."""
    errors = np.random.default_rng(8).integers(1, 8, 10).repeat(2) * np.tile([0.25, -0.25], 10)
    parts = [pd.DataFrame(dict(zip(names, key, strict=True)), index=range(20)) for key in values]
    y = np.concatenate([figure + errors for figure in values.values()])
    return pd.concat(parts, ignore_index=True).assign(y=y)


@pytest.mark.parametrize("se", ["classical", "HC1", "HC3"])
def test_two_groups_with_the_same_mean_differ_by_zero_with_a_t_of_zero_and_a_p_of_one(se):
    frame = balanced({(0, 0): 2.0, (1, 0): 2.0, (0, 1): 3.0}, ["d1", "d2"])
    coef = estimated(frame, se, regressors=["d1", "d2"], small_sample=True)["d1"]
    for column in (coef, coef["hc3"]):
        assert (column["t"], column["p"]) == (0, 1) and column["se"] > 0.1
        assert column["ci"][0] == -column["ci"][1] < 0
    assert coef["estimate"] == 0
    assert (coef["conclusion"], coef["ownSignificant"]) == ({"significant": False, "borderline": False}, False)
    test = {"kind": "linear", "combination": [{"term": "d1", "weight": -1}], "value": 0, "direction": "+"}
    result = ask("runTest", frame, se, regressors=["d1", "d2"], test=test)["result"]
    assert (result["statistic"], result["p"], result["oneSidedP"]) == (0, 1, 0.5)
    assert not re.search(r"-0\.0[],}]", json.dumps([coef, result]))


def test_a_percentage_change_built_from_a_zero_is_zero_with_an_se():
    frame = balanced({(0, 0): 2.0, (1, 0): 2.0, (0, 1): 3.0}, ["d1", "d2"])
    result = helped(frame, ["d1", "d2"], {"kind": "logs", "term": "d1"}, LOG)
    for reading in (result["effect"], result["exact"]):
        assert str(reading["estimate"]) == "0.0" and reading["se"] > 0 and reading["ci"][0] < 0 < reading["ci"][1]


@pytest.mark.parametrize("bend", [1.0, -1.0])
def test_a_parabola_about_zero_turns_at_zero_and_never_at_minus_zero(bend):
    frame = balanced({(-1, 1): 2 + bend, (0, 0): 2.0, (1, 1): 2 + bend}, ["x", "xsq"])
    result = helped(frame, ["x", "xsq"], {"kind": "quadratic", "term": "x", "square": "xsq", "at": 0}, {})
    assert (str(result["turningPoint"]["estimate"]), str(result["marginal"]["estimate"])) == ("0.0", "0.0")
    assert result["turningPoint"]["se"] > 0


@pytest.mark.filterwarnings("ignore::RuntimeWarning")
@pytest.mark.filterwarnings("ignore::RuntimeWarning")
def test_a_slope_no_double_holds_is_refused_naming_its_term_and_rescaling_it_helps():
    rng = np.random.default_rng(6)
    x = rng.normal(size=60)
    y = x + rng.normal(size=60)
    options = {"regressors": ["x"], "focus": "x", "recipes": {}}
    for up in (160, -160):
        frame = pd.DataFrame({"x": x * 10.0**-up, "y": y * 10.0**up})
        refused = ask("estimate", frame, "HC1", **options)["error"]
        said = "holds a number too large, too close to zero or undefined to state for x. Rescale"
        assert refused["kind"] == "bad-request" and said in refused["message"]
        assert ask("estimate", frame.assign(x=x), "HC1", **options)["ok"]
