import json

import numpy as np
import pandas as pd
import pytest
from conftest import COMMAS
from reference import EXAMPLE_76, FEMALE_MARRIED, MODEL_714, PANEL, PLAIN, close, example76, native, printed, workers
from scipy import stats

from ceteris_engine import EngineError, protocol
from ceteris_engine.regression.estimate import estimate
from ceteris_engine.regression.refine import helper, nested_test, restriction_test
from ceteris_engine.terms import build_terms


@pytest.fixture
def wage(wage1):
    return example76(wage1)


def spec(se: str = "HC1", regressors: list[str] = EXAMPLE_76, outcome: str = "lwage") -> dict:
    return {"outcome": outcome, "regressors": regressors, "estimator": {"kind": "ols"}, "se": se}


def combination(*parts: tuple[str, float]) -> list[dict]:
    return [{"term": term, "weight": weight} for term, weight in parts]


@pytest.mark.parametrize("se", ["classical", "HC1"])
def test_a_joint_test_is_a_wald_f_under_the_models_se_type_with_the_classical_f_beside_it(wage, se):
    test = {"kind": "joint", "terms": ["tenure", "tenursq"]}
    result = restriction_test(wage, spec(se), test, small_sample=False, **PLAIN)
    model = native(wage, "lwage", EXAMPLE_76, se).f_test("tenure = 0, tenursq = 0")
    classical = native(wage, "lwage", EXAMPLE_76, "classical").f_test("tenure = 0, tenursq = 0")
    assert (result["test"], result["terms"], result["hypothesis"]) == (
        "joint",
        ["tenure", "tenursq"],
        "tenure = 0, tenursq = 0",
    )
    assert result["df"] == [2, 517]
    close(result["statistic"], float(np.squeeze(model.fvalue)))
    close(result["p"], float(model.pvalue))
    close(result["classical"]["statistic"], float(np.squeeze(classical.fvalue)))
    close(result["classical"]["p"], float(classical.pvalue))
    assert result["reading"] == "tenure and tenursq matter together at the 5 percent level."
    assert result["conclusion"] == {"significant": bool(model.pvalue < 0.05), "borderline": False}
    assert "hc3" not in result
    json.dumps(result, allow_nan=False)


def test_a_joint_test_can_hold_the_intercept_to_a_value(wage):
    restrictions = [
        {"combination": combination(("const", 1)), "value": 0.5},
        {"combination": combination(("const", 1), ("educ", 12)), "value": 1.2},
    ]
    result = restriction_test(
        wage, spec(), {"kind": "restrictions", "restrictions": restrictions}, small_sample=False, **PLAIN
    )
    reference = native(wage, "lwage", EXAMPLE_76, "HC1").f_test("Intercept = 0.5, Intercept + 12 * educ = 1.2")
    close([result["statistic"], result["p"]], [float(np.squeeze(reference.fvalue)), float(reference.pvalue)])


def pay(unit: float) -> pd.DataFrame:
    """500 people in 50 firms, their salary, in thousands times unit, about 60 thousand."""
    rng = np.random.default_rng(1)
    thousands = rng.normal(60, 15, 500)
    frame = pd.DataFrame({"firm": np.repeat(np.arange(50), 10), "manager": rng.integers(0, 2, 500)})
    score = 0.01 * thousands + rng.normal(size=500)
    return frame.assign(score=score, salary=unit * thousands, salarysq=(unit * thousands) ** 2)


@pytest.mark.parametrize("unit", [1e-6, 1, 1e3, 1e5], ids=["billions", "thousands", "dollars", "cents"])
@pytest.mark.parametrize("se", ["classical", "HC1", "HC3", "cluster"])
def test_the_units_a_regressor_is_measured_in_never_change_a_joint_f(se, unit):
    regressors = ["salary", "salarysq", "manager"]
    model = spec(se, regressors, "score") | ({"clusterBy": "firm"} if se == "cluster" else {})
    result = estimate(pay(unit), model, focus="manager", small_sample=False, recipes=[], columns={})["f"]
    test = {"kind": "joint", "terms": ["salarysq", "manager"]}
    joint = restriction_test(pay(unit), model, test, small_sample=False, **PLAIN)
    # At this scale statsmodels inverts the coefficients' covariance without loss.
    reference = native(pay(1), "score", regressors, se, groups=pay(1).firm.to_numpy())
    overall, expected = (
        reference.f_test(", ".join(f"{term} = 0" for term in terms)) for terms in (regressors, test["terms"])
    )
    close([result["stat"], result["p"]], [float(np.squeeze(overall.fvalue)), float(overall.pvalue)])
    close([joint["statistic"], joint["p"]], [float(np.squeeze(expected.fvalue)), float(expected.pvalue)])


@pytest.mark.parametrize("se", ["classical", "HC1", "HC3", "cluster"])
def test_a_joint_f_of_the_year_and_its_square_is_the_one_of_the_centred_year(wooldridge_data, se):
    """The two span the same columns, but the raw year's are nearly collinear."""
    panel = wooldridge_data("wagepan").assign(yearsq=lambda w: w.year**2)
    middle = panel.assign(year=panel.year - 1983.5, yearsq=(panel.year - 1983.5) ** 2)
    model = spec(se, ["year", "yearsq"]) | ({"clusterBy": "nr"} if se == "cluster" else {})
    test = {"kind": "joint", "terms": ["year", "yearsq"]}
    result = restriction_test(panel, model, test, small_sample=False, **PLAIN)
    reference = native(middle, "lwage", test["terms"], se, groups=panel.nr.to_numpy()).f_test("year = 0, yearsq = 0")
    assert result["statistic"] == pytest.approx(float(np.squeeze(reference.fvalue)), rel=1e-6)


def test_a_joint_f_the_clusters_cannot_give_is_refused_rather_than_shortened(wooldridge_data):
    """Three dummies that are 1 for the same two workers have two workers' scores between them."""
    panel = wooldridge_data("wagepan")
    two = panel.nr.isin(panel.nr.unique()[:2])
    events = {f"two{year}": (two & (panel.year == year)).astype(int) for year in (1985, 1986, 1987)}
    model = spec("cluster", ["union", *events]) | {"clusterBy": "nr"}
    test = {"kind": "joint", "terms": list(events)}
    with pytest.raises(EngineError, match="These terms vary in too few of the clusters for clustered SEs"):
        restriction_test(panel.assign(**events), model, test, small_sample=False, **PLAIN)


@pytest.mark.parametrize(("se", "small_sample"), [("HC1", False), ("classical", True)])
def test_a_joint_f_the_outcome_cannot_give_is_refused_by_its_cause(se, small_sample):
    rng = np.random.default_rng(3)
    region = np.repeat(np.arange(4), 50)
    frame = pd.DataFrame({f"r{i}": (region == i) * 1.0 for i in (1, 2, 3)})
    frame["union"] = np.where(region < 2, rng.random(200) < 0.4, 0) * 1.0
    test = {"kind": "joint", "terms": ["r1", "r2", "r3"]}
    with pytest.raises(EngineError, match=r"These terms or the outcome vary too little for HC[13] SEs") as raised:
        restriction_test(frame, spec(se, test["terms"], "union"), test, small_sample=small_sample, **PLAIN)
    assert raised.value.kind == "no-test"
    # No SE type beside HC3's column can help a classical model here, so the reason suggests none.
    assert "pick another" not in raised.value.message
    two = {"kind": "joint", "terms": ["r1", "r2"]}
    assert (
        restriction_test(frame, spec(se, test["terms"], "union"), two, small_sample=small_sample, **PLAIN)["statistic"]
        > 0
    )


def test_a_joint_test_of_one_term_reads_in_the_singular_and_a_pass_recalls_confounders(wage):
    one = restriction_test(wage, spec(), {"kind": "joint", "terms": ["marrmale"]}, small_sample=False, **PLAIN)
    assert one["reading"] == "marrmale matters at the 5 percent level."
    # singfem's HC1 p value is .054.
    other = restriction_test(wage, spec(), {"kind": "joint", "terms": ["singfem"]}, small_sample=False, **PLAIN)
    assert other["reading"] == (
        "No evidence at the 5 percent level that singfem matters. For a causal question, a confounder belongs in the "
        "model whatever its significance."
    )


def singfem_is(value: float) -> dict:
    return {"kind": "linear", "combination": combination(("singfem", 1)), "value": value}


def twice_singfem_is(value: float) -> dict:
    return {"kind": "restrictions", "restrictions": [{"combination": combination(("singfem", 2)), "value": 2 * value}]}


@pytest.mark.parametrize("test", [singfem_is, twice_singfem_is])
def test_every_pass_on_terms_being_zero_recalls_confounders_and_no_other_pass_does(wage, test):
    zero, moved = (restriction_test(wage, spec(), test(value), small_sample=False, **PLAIN) for value in (0, -0.01))
    assert zero["p"] >= 0.05 and moved["p"] >= 0.05
    assert zero["reading"].endswith(
        " For a causal question, a confounder belongs in the model whatever its significance."
    )
    assert "confounder" not in moved["reading"]


@pytest.mark.parametrize("direction", ["+", "-"])
def test_two_coefficients_equal_is_a_t_test_on_their_difference_with_the_one_sided_p_in_the_expected_direction(
    wage, direction
):
    test = {"kind": "linear", "combination": combination(("marrfem", 1), ("singfem", -1)), "value": 0}
    result = restriction_test(wage, spec(), test | {"direction": direction}, small_sample=False, **PLAIN)
    model = native(wage, "lwage", EXAMPLE_76, "HC1").t_test("marrfem - singfem = 0")
    classical = native(wage, "lwage", EXAMPLE_76, "classical").t_test("marrfem - singfem = 0")
    t = float(np.squeeze(model.tvalue))
    assert (result["hypothesis"], result["terms"], result["df"]) == (
        "marrfem - singfem = 0",
        ["marrfem", "singfem"],
        [517],
    )
    close(result["statistic"], t)
    close(result["p"], float(model.pvalue))
    close(result["oneSidedP"], stats.t.sf(t, 517) if direction == "+" else stats.t.cdf(t, 517))
    close(result["classical"]["statistic"], float(np.squeeze(classical.tvalue)))
    close(result["classical"]["p"], float(classical.pvalue))


def test_a_coefficient_against_a_value_is_a_t_test_and_reads_its_hypothesis(wage):
    test = {"kind": "linear", "combination": combination(("educ", 1)), "value": 0.08}
    result = restriction_test(wage, spec(), test, small_sample=False, **PLAIN)
    model = native(wage, "lwage", EXAMPLE_76, "HC1").t_test("educ = 0.08")
    close(result["statistic"], float(np.squeeze(model.tvalue)))
    close(result["p"], float(model.pvalue))
    assert "oneSidedP" not in result
    assert result["conclusion"] == {"significant": bool(model.pvalue < 0.05), "borderline": False}
    assert result["reading"] == "No evidence at the 5 percent level against educ = 0.08."


def test_several_restrictions_together_are_one_wald_f(wage):
    restrictions = [
        {"combination": combination(("educ", 1)), "value": 0.08},
        {"combination": combination(("exper", 1), ("tenure", -1)), "value": 0},
        {"combination": combination(("marrmale", 2), ("marrfem", 1)), "value": 0.25},
    ]
    result = restriction_test(
        wage, spec(), {"kind": "restrictions", "restrictions": restrictions}, small_sample=False, **PLAIN
    )
    hypothesis = "educ = 0.08, exper - tenure = 0, 2 * marrmale + marrfem = 0.25"
    model = native(wage, "lwage", EXAMPLE_76, "HC1").f_test(hypothesis)
    classical = native(wage, "lwage", EXAMPLE_76, "classical").f_test(hypothesis)
    assert result["hypothesis"] == "educ = 0.08, exper - tenure = 0, 2 marrmale + marrfem = 0.25"
    assert result["df"] == [3, 517]
    close(result["statistic"], float(np.squeeze(model.fvalue)))
    close(result["p"], float(model.pvalue))
    close(result["classical"]["statistic"], float(np.squeeze(classical.fvalue)))
    close(result["classical"]["p"], float(classical.pvalue))
    assert "hc3" not in result


def test_under_cluster_ses_tests_use_the_number_of_clusters_less_one(wooldridge_data):
    panel = wooldridge_data("wagepan")
    regressors = ["educ", "exper", "expersq", "union", "married"]
    model = {
        "outcome": "lwage",
        "regressors": regressors,
        "estimator": {"kind": "ols"},
        "se": "cluster",
        "clusterBy": "nr",
    }
    fit = native(panel, "lwage", regressors, "cluster", groups=panel["nr"].to_numpy())
    joint = restriction_test(
        panel, model, {"kind": "joint", "terms": ["union", "married"]}, small_sample=False, **PLAIN
    )
    linear = {"kind": "linear", "combination": combination(("union", 1)), "value": 0, "direction": "+"}
    one = restriction_test(panel, model, linear, small_sample=False, **PLAIN)
    reference = fit.f_test("union = 0, married = 0")
    # The classical F and t keep rows less coefficients: 545 men over 8 years, and 6 coefficients.
    assert (joint["df"], joint["classical"]["df"]) == ([2, 544], [2, 4354])
    assert (one["df"], one["classical"]["df"]) == ([544], [4354])
    close(joint["statistic"], float(np.squeeze(reference.fvalue)))
    close(joint["p"], float(reference.pvalue))
    close(one["statistic"], fit.tvalues["union"])
    close(one["oneSidedP"], stats.t.sf(fit.tvalues["union"], 544))


def test_a_small_sample_test_carries_hc3_and_follows_it(wooldridge_data):
    gpa = wooldridge_data("gpa1")
    regressors = ["hsGPA", "ACT", "skipped", "PC"]
    model = spec("HC1", regressors, "colGPA")
    result = restriction_test(gpa, model, {"kind": "joint", "terms": ["ACT", "PC"]}, small_sample=True, **PLAIN)
    hc3 = native(gpa, "colGPA", regressors, "HC3").f_test("ACT = 0, PC = 0")
    close(result["hc3"]["statistic"], float(np.squeeze(hc3.fvalue)))
    close(result["hc3"]["p"], float(hc3.pvalue))


@pytest.mark.parametrize("direction", ["+", "-"])
def test_a_small_sample_linear_test_carries_hc3_with_its_own_one_sided_p(wage, direction):
    test = {"kind": "linear", "combination": combination(("marrfem", 1), ("singfem", -1)), "value": 0}
    result = restriction_test(wage, spec(), test | {"direction": direction}, small_sample=True, **PLAIN)
    hc3 = native(wage, "lwage", EXAMPLE_76, "HC3").t_test("marrfem - singfem = 0")
    t = float(np.squeeze(hc3.tvalue))
    close(result["hc3"]["statistic"], t)
    close(result["hc3"]["p"], float(hc3.pvalue))
    close(result["hc3"]["oneSidedP"], stats.t.sf(t, 517) if direction == "+" else stats.t.cdf(t, 517))
    assert "oneSidedP" not in result["classical"]
    json.dumps(result, allow_nan=False)


def test_small_sample_restrictions_carry_hc3(wage):
    restrictions = [
        {"combination": combination(("educ", 1)), "value": 0.08},
        {"combination": combination(("exper", 1), ("tenure", -1)), "value": 0},
    ]
    result = restriction_test(
        wage, spec(), {"kind": "restrictions", "restrictions": restrictions}, small_sample=True, **PLAIN
    )
    hc3 = native(wage, "lwage", EXAMPLE_76, "HC3").f_test("educ = 0.08, exper - tenure = 0")
    close(result["hc3"]["statistic"], float(np.squeeze(hc3.fvalue)))
    close(result["hc3"]["p"], float(hc3.pvalue))


def test_when_hc1_and_hc3_disagree_at_5_percent_the_reading_is_borderline_and_follows_hc3(wooldridge_data):
    gpa = wooldridge_data("gpa1")
    regressors = ["hsGPA", "ACT", "skipped", "PC"]
    hc1, hc3 = (native(gpa, "colGPA", regressors, se) for se in ("HC1", "HC3"))
    assert hc1.bse["PC"] < hc3.bse["PC"]
    # A value whose t statistic clears the 5 percent critical value under HC1 but not under HC3.
    value = hc1.params["PC"] - stats.t.ppf(0.975, 136) * (hc1.bse["PC"] + hc3.bse["PC"]) / 2
    test = {"kind": "linear", "combination": combination(("PC", 1)), "value": value}
    result = restriction_test(gpa, spec("HC1", regressors, "colGPA"), test, small_sample=True, **PLAIN)
    assert result["p"] < 0.05 <= result["hc3"]["p"]
    assert result["conclusion"] == {"significant": False, "borderline": True}
    assert result["reading"].startswith("No evidence at the 5 percent level against PC = ")
    assert "Borderline: HC1 and HC3 disagree at the 5 percent level" in result["reading"]


CLUSTERED = {"outcome": "lwage", "regressors": PANEL, "estimator": {"kind": "ols"}, "se": "cluster", "clusterBy": "nr"}
CONFOUNDER = " For a causal question, a confounder belongs in the model whatever its significance."


def test_in_a_small_sample_estimand_a_clustered_t_test_follows_its_cluster_p_with_no_hc3_column(wooldridge_data):
    panel = workers(wooldridge_data)
    test = {"kind": "linear", "combination": combination(("educ", 1)), "value": 0, "direction": "+"}
    result = restriction_test(panel, CLUSTERED, test, small_sample=True, **PLAIN)
    fit = native(panel, "lwage", PANEL, "cluster", groups=panel["nr"].to_numpy())
    assert result["df"] == [29]
    close(result["statistic"], fit.tvalues["educ"])
    close(result["p"], fit.pvalues["educ"])
    close(result["oneSidedP"], stats.t.sf(fit.tvalues["educ"], 29))
    assert "hc3" not in result
    assert result["reading"] == "No evidence at the 5 percent level against educ = 0." + CONFOUNDER


def test_in_the_same_small_sample_estimand_an_unclustered_t_test_carries_hc3_and_follows_it(wooldridge_data):
    panel = workers(wooldridge_data)
    test = {"kind": "linear", "combination": combination(("educ", 1)), "value": 0}
    result = restriction_test(panel, spec("HC1", PANEL), test, small_sample=True, **PLAIN)
    hc3 = native(panel, "lwage", PANEL, "HC3")
    close(result["hc3"]["statistic"], hc3.tvalues["educ"])
    close(result["hc3"]["p"], hc3.pvalues["educ"])
    assert result["reading"] == "The data reject educ = 0 at the 5 percent level."


def test_in_a_small_sample_estimand_a_clustered_joint_test_follows_its_cluster_p_with_no_hc3_column(wooldridge_data):
    panel = workers(wooldridge_data)
    result = restriction_test(
        panel, CLUSTERED, {"kind": "joint", "terms": ["educ", "union"]}, small_sample=True, **PLAIN
    )
    reference, hc3 = (
        native(panel, "lwage", PANEL, se, groups=panel["nr"].to_numpy()).f_test("educ = 0, union = 0")
        for se in ("cluster", "HC3")
    )
    assert hc3.pvalue < 0.05 <= reference.pvalue
    assert result["df"] == [2, 29]
    close(result["statistic"], float(np.squeeze(reference.fvalue)))
    close(result["p"], float(reference.pvalue))
    assert "hc3" not in result
    assert result["reading"] == "No evidence at the 5 percent level that educ and union matter together." + CONFOUNDER


def test_a_test_on_a_term_outside_the_model_or_with_repeated_restrictions_is_refused(wage):
    with pytest.raises(EngineError, match="no term called female"):
        restriction_test(wage, spec(), {"kind": "joint", "terms": ["educ", "female"]}, small_sample=False, **PLAIN)
    twice = [{"combination": combination(("educ", 1)), "value": 0}] * 2
    with pytest.raises(EngineError, match="can't be tested together"):
        restriction_test(wage, spec(), {"kind": "restrictions", "restrictions": twice}, small_sample=False, **PLAIN)


def together(frame: pd.DataFrame, *restrictions: tuple[list[tuple[str, float]], float]) -> float | str:
    """The F of these restrictions on y's model of a and b, or why there is none."""
    test = [{"combination": combination(*parts), "value": value} for parts, value in restrictions]
    model = {"outcome": "y", "regressors": ["a", "b"], "se": "HC1"}
    try:
        answer = restriction_test(
            frame, model, {"kind": "restrictions", "restrictions": test}, small_sample=False, **PLAIN
        )
    except EngineError as refused:
        return f"{refused.kind}: {refused.message}"
    except Exception as error:
        return f"an internal error: {error!r}"
    return answer["statistic"]


def apart(times: float) -> pd.DataFrame:
    """b varies this many times more than a, so its coefficient is that much smaller."""
    a, b, errors = np.random.default_rng(1).normal(size=(3, 80))
    return pd.DataFrame({"a": a, "b": times * b, "y": 0.2 * a + 0.3 * b + errors})


def test_a_weight_in_a_small_regressors_units_sets_two_restrictions_apart():
    """1e17 times b's coefficient beside a's own is a combination a user means; so is a's beside 1e-17 of itself."""
    far = apart(1e17)
    both = together(far, ([("a", 1)], 0), ([("b", 1)], 0))
    for other in (([("a", 1), ("b", 1e17)], 0), ([("a", 1e17), ("b", 1)], 0), ([("b", 1e-17)], 0)):
        assert together(far, ([("a", 1)], 0), other) == pytest.approx(both, rel=1e-8)


def test_restrictions_are_compared_as_the_decimals_they_are_typed_as():
    """In doubles seven times 2.3 and 2.7 miss 16.1 and 18.9, by next to nothing beside most coefficients, but where b
    varies 1e10 times more than a that moves the F by 50 parts in a million, and by more the more it varies."""
    typed, meant = (([("a", 2.3)], 2.7), ([("a", 16.1), ("b", 1)], 18.9)), (([("a", 2.3)], 2.7), ([("b", 1)], 0))
    for times in (1, 1e9, 1e10, 1e17):
        assert together(apart(times), *typed) == pytest.approx(together(apart(times), *meant), rel=1e-8)
    for value in (18.9, 5):
        found = str(together(apart(1), ([("a", 2.3), ("b", 2.7)], 0), ([("a", 16.1), ("b", 18.9)], value)))
        assert found.startswith("bad-request: ") and "one repeats or contradicts another" in found
    assert "or its weights cancel" in str(together(apart(1), ([("a", 0.1), ("a", 0.2), ("a", -0.3)], 0)))


def test_a_difference_in_the_last_digit_a_double_is_sure_of_sets_two_restrictions_apart():
    """The 15th, which is what b's coefficient is then tested against."""
    one, value = ([("a", 1)], 1), 1e-14
    found, zero = (together(apart(1e17), one, other) for other in (([("a", 1), ("b", 1)], 1 + value), ([("b", 1)], 0)))
    assert found == pytest.approx(together(apart(1e17), one, ([("b", 1)], value)), rel=1e-8)
    assert found > 10 * zero


@pytest.mark.parametrize("other", [0.370370367037037034, 2.0**-1030, 5e-324])
def test_a_number_a_double_may_not_hold_as_typed_is_refused_where_that_can_matter(other):
    """Three times 0.123456789012345678 is the first as typed, but not once each is the double nearest to it. The second
    and third are among the numbers so small that a double holds few of their digits."""
    long, pair = 0.123456789012345678, ([("b", 1)], 0)
    for rows in [
        (([("a", long), ("b", 1)], 0), ([("a", other), ("b", 3)], 0)),
        (([("a", 1)], long), ([("a", 3), ("b", 1)], other)),
        (([("a", long), ("a", other)], 0), pair),
        (([("a", 1)], 0.1234567890123456), ([("a", 1), ("b", 1)], 0)),
    ]:
        found = str(together(apart(1), *rows))
        assert found.startswith("bad-request: ") and "can't be sure of its last digits" in found
    # Alone, a long number's last digits move the F by no more than themselves.
    assert together(apart(1), ([("a", long)], 0), pair) == pytest.approx(together(apart(1), ([("a", 1)], 0), pair))
    alone = str(together(apart(1), ([("a", 2.0**-1030)], 0)))
    assert alone.startswith("bad-request: ") and "too close to zero" in alone


def test_a_weight_of_any_size_a_double_holds_has_its_f_and_a_value_past_them_all_an_undefined_one():
    one = together(apart(1), ([("a", 1)], 0))
    for weight in (1e-300, 1e308):
        assert together(apart(1), ([("a", weight)], 0)) == pytest.approx(one, rel=1e-8)
    assert together(apart(1), ([("a", 1e308), ("a", 1e308)], 0)) == pytest.approx(one, rel=1e-8)
    with np.errstate(all="ignore"):
        assert together(apart(1), ([("a", 1e-200)], 1e200)) == np.inf


def test_the_smallest_number_a_double_holds_in_full_is_tested_and_the_next_one_below_is_refused():
    least = np.finfo(float).tiny
    one = together(apart(1), ([("a", 1)], 0))
    assert together(apart(1), ([("a", least)], 0)) == pytest.approx(one, rel=1e-8)
    assert "too close to zero" in str(together(apart(1), ([("a", np.nextafter(least, 0))], 0)))


def test_restrictions_count_up_to_the_largest_double_and_are_undefined_once_solved_too_far_apart_for_one():
    """b's coefficient is near 1e250, so that its F against the largest double is one a double holds."""
    largest, frame = np.finfo(float).max, apart(1e-150).assign(y=lambda f: 1e100 * f.y)
    found, a_twentieth = (together(frame, ([("b", 1)], value)) for value in (largest, largest / 20))
    assert found == pytest.approx(400 * a_twentieth, rel=1e-8)
    with np.errstate(all="ignore"):
        assert together(frame, ([("b", np.nextafter(1, 0))], largest)) == pytest.approx(found, rel=1e-8)
        # Solved for a, the first says a coefficient of 1 is 1e-900.
        crossed = ([("a", 1), ("b", 1e300)], 0), ([("a", 1e300), ("b", 1)], 1e-300)
        assert str(together(frame, *crossed)) == "nan"


SMALLER = [term for term in EXAMPLE_76 if term not in ("tenure", "tenursq")]


@pytest.mark.parametrize("se", ["classical", "HC1"])
def test_a_nested_comparison_tests_the_added_terms_on_the_bigger_runs_sample(wage, se):
    result = nested_test(wage, spec(se), wage, spec("HC1", SMALLER), against="run-1", small_sample=False, **PLAIN)
    model = native(wage, "lwage", EXAMPLE_76, se).f_test("tenure = 0, tenursq = 0")
    big, small = native(wage, "lwage", EXAMPLE_76, "classical"), native(wage, "lwage", SMALLER, "classical")
    by_hand = ((small.ssr - big.ssr) / 2) / (big.ssr / big.df_resid)
    assert (result["test"], result["against"], result["terms"]) == ("nested", "run-1", ["tenure", "tenursq"])
    close(result["statistic"], float(np.squeeze(model.fvalue)))
    close(result["p"], float(model.pvalue))
    close(result["classical"]["statistic"], by_hand)
    close(result["classical"]["p"], stats.f.sf(by_hand, 2, big.df_resid))
    assert result["conclusion"] == {"significant": bool(model.pvalue < 0.05), "borderline": False}
    assert "rows" not in result["reading"]


def test_a_nested_comparison_says_when_the_smaller_run_used_more_rows(wage):
    bigger = wage.copy()
    bigger.loc[:9, "tenure"] = np.nan
    result = nested_test(
        bigger, spec("classical"), wage, spec("HC1", SMALLER), against="run-1", small_sample=False, **PLAIN
    )
    used = bigger.dropna(subset=["tenure"])
    big, small = native(used, "lwage", EXAMPLE_76, "classical"), native(used, "lwage", SMALLER, "classical")
    close(result["statistic"], ((small.ssr - big.ssr) / 2) / (big.ssr / big.df_resid))
    assert "The smaller run used 526 rows and this one 516" in result["reading"]


def test_a_small_sample_nested_comparison_carries_hc3(wage):
    result = nested_test(wage, spec(), wage, spec("HC1", SMALLER), against="run-1", small_sample=True, **PLAIN)
    hc3 = native(wage, "lwage", EXAMPLE_76, "HC3").f_test("tenure = 0, tenursq = 0")
    close(result["hc3"]["statistic"], float(np.squeeze(hc3.fvalue)))
    close(result["hc3"]["p"], float(hc3.pvalue))


def test_a_nested_comparison_asked_on_the_smaller_run_says_to_ask_it_on_the_bigger_one(wage):
    with pytest.raises(EngineError) as raised:
        nested_test(wage, spec("HC1", SMALLER), wage, spec(), against="r", small_sample=False, **PLAIN)
    assert raised.value.message == (
        "The other run has every term this run has, plus tenure and tenursq, so it is the bigger run: ask for the "
        "test on it."
    )


def test_runs_that_dont_nest_are_refused_with_the_reason(wage):
    with pytest.raises(EngineError, match="different outcomes"):
        nested_test(wage, spec(), wage, spec(outcome="wage"), against="r", small_sample=False, **PLAIN)
    with pytest.raises(EngineError, match="lacks female, which the other run has, and has marrmale, marrfem"):
        nested_test(wage, spec(), wage, spec(regressors=["educ", "female"]), against="r", small_sample=False, **PLAIN)
    with pytest.raises(EngineError, match="same terms"):
        nested_test(wage, spec(), wage, spec(), against="r", small_sample=False, **PLAIN)
    rescaled = wage.assign(educ=wage.educ * 12)
    with pytest.raises(EngineError, match="educ has different values in the two runs"):
        nested_test(wage, spec(), rescaled, spec(regressors=SMALLER), against="r", small_sample=False, **PLAIN)


LOG = {"kind": "log", "params": {"dropNonPositive": False}}


def built(**logs: str) -> list[dict]:
    return [LOG | {"id": f"r-{name}", "name": name, "inputs": [of]} for name, of in logs.items()]


def loaded(**logs: str) -> dict[str, dict]:
    return {name: {"kind": "log", "inputs": [of], "params": {}} for name, of in logs.items()}


WAGE_LOGS = pytest.mark.parametrize(
    "logs",
    [{"recipes": built(lwage="wage"), "columns": {}}, {"recipes": [], "columns": loaded(lwage="wage")}],
    ids=["recipe", "column"],
)
CEO_LOGS = pytest.mark.parametrize(
    "logs",
    [
        {"recipes": built(lsalary="salary", lsales="sales"), "columns": {}},
        {"recipes": [], "columns": loaded(lsalary="salary", lsales="sales")},
        {"recipes": built(lsales="sales"), "columns": loaded(lsalary="salary")},
    ],
    ids=["recipes", "columns", "both"],
)


@WAGE_LOGS
def test_a_log_level_term_reads_100b_beside_the_exact_percentage_change(wage, logs):
    result = helper(wage, spec(), {"kind": "logs", "term": "educ"}, **logs, small_sample=False)
    fit = native(wage, "lwage", EXAMPLE_76, "HC1")
    b, se, ci = fit.params["educ"], fit.bse["educ"], fit.conf_int().loc["educ"].to_numpy()
    assert result["form"] == "log-level"
    close(result["effect"]["estimate"], 100 * b)
    close(result["effect"]["se"], 100 * se)
    close(result["effect"]["ci"], (100 * ci).tolist())
    close(result["exact"]["estimate"], 100 * (np.exp(b) - 1))
    close(result["exact"]["se"], 100 * np.exp(b) * se)
    close(result["exact"]["ci"], (100 * (np.exp(ci) - 1)).tolist())


@CEO_LOGS
def test_a_small_sample_log_level_reading_carries_hc3_for_both_percentages(wooldridge_data, logs):
    ceo = wooldridge_data("ceosal1")
    model = spec("HC1", ["roe", "lsales"], "lsalary")
    result = helper(ceo, model, {"kind": "logs", "term": "roe"}, **logs, small_sample=True)
    hc3 = native(ceo, "lsalary", ["roe", "lsales"], "HC3")
    b, se, ci = hc3.params["roe"], hc3.bse["roe"], hc3.conf_int().loc["roe"].to_numpy()
    assert (len(ceo), result["form"]) == (209, "log-level")
    close(result["effect"]["hc3"]["se"], 100 * se)
    close(result["effect"]["hc3"]["ci"], (100 * ci).tolist())
    close(result["exact"]["hc3"]["se"], 100 * np.exp(b) * se)
    close(result["exact"]["hc3"]["ci"], (100 * np.expm1(ci)).tolist())


@CEO_LOGS
def test_log_log_reads_an_elasticity_and_level_log_reads_b_over_100(wooldridge_data, logs):
    ceo = wooldridge_data("ceosal1")
    elasticity = helper(
        ceo, spec("HC1", ["lsales"], "lsalary"), {"kind": "logs", "term": "lsales"}, **logs, small_sample=False
    )
    assert elasticity["form"] == "log-log"
    printed(elasticity["effect"]["estimate"], ".257")
    assert "exact" not in elasticity
    level = helper(
        ceo, spec("HC1", ["lsales"], "salary"), {"kind": "logs", "term": "lsales"}, **logs, small_sample=False
    )
    fit = native(ceo, "salary", ["lsales"], "HC1")
    assert level["form"] == "level-log"
    close(level["effect"]["estimate"], fit.params["lsales"] / 100)
    close(level["effect"]["se"], fit.bse["lsales"] / 100)


MARITAL = {
    "id": "r-marital",
    "name": "marital",
    "kind": "dummies",
    "inputs": ["female", "married"],
    "params": {
        "dummies": [
            {"id": "d-mm", "name": "marrmale", "values": [0, 1]},
            {"id": "d-mf", "name": "marrfem", "values": [1, 1]},
            {"id": "d-sf", "name": "singfem", "values": [1, 0]},
        ],
        "base": [0, 0],
    },
}


def test_example_76_reads_the_lwage_column_as_the_log_of_wage_with_no_log_built(wage):
    def ask(type_: str, payload: dict) -> dict:
        response = json.loads(protocol.respond(json.dumps({"id": "r", "type": type_, "payload": payload})))
        assert response["ok"], response
        return response["result"]

    meta = ask("loadSample", {"name": "wage1"})["meta"]
    logs = {column["name"]: column["recipe"] for column in meta["columns"] if column["kind"] == "log"}
    assert logs == loaded(lwage="wage")
    built = ask(
        "applyPipeline", {"dataset": meta["hash"], "firstRow": 2, "csv": COMMAS, "clean": [], "terms": [MARITAL]}
    )
    key = {"dataset": meta["hash"], "pipeline": built["pipelineHash"], "recipes": built["recipeHash"]}
    fit = native(wage, "lwage", EXAMPLE_76, "HC1")
    for term in ["educ", "marrmale", "marrfem", "singfem"]:
        request = {"kind": "logs", "term": term}
        result = ask("helper", {"key": key, "spec": spec(), "smallSample": False, "helper": request, "recipes": logs})
        b, se, ci = fit.params[term], fit.bse[term], fit.conf_int().loc[term].to_numpy()
        assert result["form"] == "log-level"
        close(result["effect"]["estimate"], 100 * b)
        close(result["effect"]["se"], 100 * se)
        close(result["exact"]["estimate"], 100 * np.expm1(b))
        delta_method_se = 100 * np.exp(b) * se
        close(result["exact"]["se"], delta_method_se)
        close(result["exact"]["ci"], (100 * np.expm1(ci)).tolist())


def test_a_term_with_no_log_has_no_log_reading(wage):
    with pytest.raises(EngineError, match="Neither educ nor the outcome is a log"):
        helper(wage, spec(), {"kind": "logs", "term": "educ"}, recipes=[], columns={}, small_sample=False)


def test_the_quadratic_gives_the_marginal_effect_turning_point_and_share_past_it(wage1):
    model = spec("HC1", ["exper", "expersq"], "wage")
    result = helper(
        wage1,
        model,
        {"kind": "quadratic", "term": "exper", "square": "expersq"},
        recipes=[],
        columns={},
        small_sample=False,
    )
    fit = native(wage1, "wage", ["exper", "expersq"], "HC1")
    mean = float(wage1.exper.mean())
    marginal = fit.t_test(f"exper + {2 * mean!r} * expersq = 0")
    # Wooldridge (6.12): wage = 3.73 + .298 exper - .0061 exper^2; about 28 percent of the sample is past the turn.
    printed(fit.params["exper"], ".298")
    printed(fit.params["expersq"], "-.0061")
    printed(result["sharePast"], ".28")
    close(result["at"], mean)
    close(result["marginal"]["estimate"], float(np.squeeze(marginal.effect)))
    close(result["marginal"]["se"], float(np.squeeze(marginal.sd)))
    close(result["marginal"]["ci"], np.squeeze(marginal.conf_int()).tolist())
    # The turning point's delta-method SE, by hand from the HC1 sandwich.
    x = np.column_stack([np.ones(len(wage1)), wage1.exper, wage1.expersq])
    n, k = x.shape
    bread = np.linalg.inv(x.T @ x)
    b = bread @ x.T @ wage1.wage.to_numpy()
    u = wage1.wage.to_numpy() - x @ b
    cov = bread @ (x.T * u**2) @ x @ bread * n / (n - k)
    gradient = np.array([0, -1 / (2 * b[2]), b[1] / (2 * b[2] ** 2)])
    point, se = -b[1] / (2 * b[2]), np.sqrt(gradient @ cov @ gradient)
    close(result["turningPoint"]["estimate"], point)
    close(result["turningPoint"]["se"], se)
    close(
        result["turningPoint"]["ci"], [point - stats.t.ppf(0.975, n - k) * se, point + stats.t.ppf(0.975, n - k) * se]
    )
    close(result["sharePast"], float((wage1.exper > point).mean()))


def test_a_loaded_square_reads_by_its_recipe_exactly_as_the_square_built_in_model(wage1):
    def ask(type_: str, payload: dict) -> dict:
        response = json.loads(protocol.respond(json.dumps({"id": "r", "type": type_, "payload": payload})))
        assert response["ok"], response
        return response["result"]

    meta = ask("loadSample", {"name": "wage1"})["meta"]
    loaded = {c["name"]: c["recipe"] for c in meta["columns"] if "recipe" in c}
    assert loaded["expersq"] == {"kind": "power", "inputs": ["exper"], "params": {"power": 2}}
    square = {"id": "sq", "name": "exper_sq", "kind": "power", "inputs": ["exper"], "params": {"power": 2}}

    def reading(terms: list[dict], name: str) -> dict:
        built = ask(
            "applyPipeline", {"dataset": meta["hash"], "firstRow": 2, "csv": COMMAS, "clean": [], "terms": terms}
        )
        key = {"dataset": meta["hash"], "pipeline": built["pipelineHash"], "recipes": built["recipeHash"]}
        model = spec("HC1", ["exper", name], "wage")
        request = {"kind": "quadratic", "term": "exper", "square": name}
        return ask("helper", {"key": key, "spec": model, "smallSample": False, "helper": request, "recipes": loaded})

    by_load, by_model = reading([], "expersq"), reading([square], "exper_sq")
    fit = native(wage1, "wage", ["exper", "expersq"], "HC1")
    b1, b2 = fit.params["exper"], fit.params["expersq"]
    gradient = np.array([-1 / (2 * b2), b1 / (2 * b2**2)])
    delta_se = np.sqrt(
        gradient @ fit.cov_params().loc[["exper", "expersq"], ["exper", "expersq"]].to_numpy() @ gradient
    )
    for result in (by_load, by_model):
        close(result["turningPoint"]["estimate"], -b1 / (2 * b2))
        close(result["turningPoint"]["se"], delta_se)
    for part in ("marginal", "turningPoint"):
        close(by_load[part]["estimate"], by_model[part]["estimate"])
        close(by_load[part]["se"], by_model[part]["se"])
        close(by_load[part]["ci"], by_model[part]["ci"])


def test_a_loaded_column_named_a_square_or_product_reads_by_its_recipe_within_the_files_rounding(wage1):
    rounded = wage1.assign(exper=wage1.exper + 0.004, educexper=(wage1.educ * wage1.exper).round(-1))
    rounded = rounded.assign(expersq=(rounded.exper**2).round(-1))
    columns = {
        "expersq": {"kind": "power", "inputs": ["exper"], "params": {"power": 2}},
        "educexper": {"kind": "interaction", "inputs": ["educ", "exper"], "params": {}},
    }
    quadratic = {"kind": "quadratic", "term": "exper", "square": "expersq"}
    interaction = {"kind": "interaction", "term": "educ", "by": "exper", "interaction": "educexper"}
    for request, built in ((quadratic, "expersq"), (interaction, "educexper")):
        model = spec("HC1", ["educ", "exper", built], "wage")
        helper(rounded, model, request, recipes=[], columns=columns, small_sample=False)
        with pytest.raises(EngineError, match="isn't"):
            helper(rounded, model, request, recipes=[], columns={}, small_sample=False)


def test_the_quadratic_reads_at_a_chosen_value_and_carries_hc3_in_a_small_sample(wage1):
    request = {"kind": "quadratic", "term": "exper", "square": "expersq", "at": 10}
    result = helper(
        wage1, spec("HC1", ["exper", "expersq"], "wage"), request, recipes=[], columns={}, small_sample=True
    )
    hc3 = native(wage1, "wage", ["exper", "expersq"], "HC3")
    marginal = hc3.t_test("exper + 20 * expersq = 0")
    assert result["at"] == 10
    close(result["marginal"]["hc3"]["se"], float(np.squeeze(marginal.sd)))
    close(result["marginal"]["hc3"]["ci"], np.squeeze(marginal.conf_int()).tolist())
    b1, b2 = hc3.params["exper"], hc3.params["expersq"]
    gradient = np.array([-1 / (2 * b2), b1 / (2 * b2**2)])
    se = np.sqrt(gradient @ hc3.cov_params().loc[["exper", "expersq"], ["exper", "expersq"]] @ gradient)
    half = stats.t.ppf(0.975, hc3.df_resid) * se
    close(result["turningPoint"]["hc3"]["se"], se)
    close(result["turningPoint"]["hc3"]["ci"], [-b1 / (2 * b2) - half, -b1 / (2 * b2) + half])


@pytest.mark.parametrize("small_sample", [False, True])
def test_a_square_with_a_coefficient_of_zero_has_no_turning_point_says_why_and_keeps_the_marginal_effect(small_sample):
    for a in range(-6, 7):
        for b in range(-6, 7):
            # y averages a at x = -1, 0 at 0 and -a at 1, so its line has slope -a and no bend.
            frame = pd.DataFrame({"x": [-1.0, 1, -1, 1, 0, 0], "y": [a + 1.0, 1 - a, a - 1, -a - 1, b, -b]})
            frame["xsq"] = frame.x**2
            request = {"kind": "quadratic", "term": "x", "square": "xsq", "at": 0.5}
            model = spec(regressors=["x", "xsq"], outcome="y")
            result = helper(frame, model, request, recipes=[], columns={}, small_sample=small_sample)
            marginal = result.pop("marginal")
            assert result == {
                "kind": "quadratic",
                "form": "level",
                "at": 0.5,
                "turningPoint": {
                    "unavailable": "There is no turning point, because the coefficient on xsq is 0: the effect of x is "
                    "the same at every value of x."
                },
            }
            combined = native(frame, "y", ["x", "xsq"], "HC1").t_test("x + xsq = 0")
            assert marginal["estimate"] == pytest.approx(-a, abs=1e-12)
            assert marginal["se"] == pytest.approx(float(np.squeeze(combined.sd)), rel=1e-9)
            assert ("hc3" in marginal) == small_sample


def test_a_reading_that_would_leave_a_term_of_its_variable_out_is_refused_naming_it(wage1):
    """x's effect at the means turns on every term built from it, so one term's part of it can have the wrong sign."""
    x, z, w, error = np.random.default_rng(7).normal([[2], [5], [6], [0]], 1, (4, 500))
    y = x + z * x - 1.4 * w * x + error
    frame = pd.DataFrame({"x": x, "z": z, "w": w, "xz": x * z, "xw": x * w, "xsq": x**2, "xcu": x**3, "ly": y})
    frame["cx"] = 0.01 * x

    def recipe(name: str, kind: str, inputs: list[str], **params: float) -> dict:
        return {"id": name, "name": name, "kind": kind, "inputs": inputs, "params": params}

    recipes = [recipe("xz", "interaction", ["x", "z"]), recipe("xw", "interaction", ["x", "w"])]
    recipes += [recipe("xsq", "power", ["x"], power=2), recipe("xcu", "power", ["x"], power=3)]
    recipes += [recipe("cx", "rescale", ["x"], factor=0.01), recipe("ly", "log", ["y"])]
    product = {"kind": "interaction", "term": "x", "by": "z", "interaction": "xz"}
    square = {"kind": "quadratic", "term": "x", "square": "xsq"}

    def asked(regressors: list[str], request: dict) -> str | None:
        known = {"recipes": recipes, "columns": {}, "small_sample": False}
        try:
            helper(frame, spec("HC1", regressors, "ly"), request, **known)
        except EngineError as refused:
            assert refused.kind == "bad-request"
            return refused.message
        return None

    fit = native(frame, "ly", ["x", "z", "w", "xz", "xw"], "HC1").params
    assert fit["x"] + fit["xz"] * z.mean() > 1 and fit["x"] + fit["xz"] * z.mean() + fit["xw"] * w.mean() < -1
    whole = "so this reading would leave part of the effect of"
    for regressors, request, left_out in (
        (["x", "z", "w", "xz", "xw"], product, "xw, built from x, " + whole + " x out."),
        (["x", "z", "xz", "xsq"], square, "xz, built from x, " + whole + " x out."),
        (["x", "xsq", "xcu"], square, "xcu, built from x, " + whole + " x out."),
        (["x", "z", "xz", "xsq", "xcu"], product, "xsq and xcu, built from x, " + whole + " x out."),
        (["x", "xcu"], {"kind": "logs", "term": "x"}, "xcu, built from x, " + whole + " x out."),
        (["cx", "xsq"], {"kind": "logs", "term": "cx"}, "xsq, built from cx, " + whole + " cx out."),
    ):
        assert asked(regressors, request) == "The model also has " + left_out, regressors
    assert asked(["x", "z", "xz"], product) is None and asked(["x", "xsq"], square) is None
    assert asked(["x", "z", "w"], {"kind": "logs", "term": "x"}) is None
    assert asked(["x", "z", "xz", "xw", "w"], {"kind": "logs", "term": "xz"}) is None
    assert asked(["xsq", "z", "xz"], {"kind": "logs", "term": "xsq"}) is None  # x*z isn't built from x squared


def test_a_square_that_isnt_the_terms_square_is_refused(wage1):
    request = {"kind": "quadratic", "term": "exper", "square": "tenursq"}
    with pytest.raises(EngineError, match="tenursq isn't the square of exper"):
        helper(wage1, spec("HC1", ["exper", "tenursq"], "wage"), request, recipes=[], columns={}, small_sample=False)


def test_an_interaction_gives_the_effect_at_each_chosen_value(wage1):
    frame = wage1.assign(femeduc=wage1.female * wage1.educ)
    regressors = ["female", "educ", "femeduc", "exper", "expersq", "tenure", "tenursq"]
    request = {"kind": "interaction", "term": "educ", "by": "female", "interaction": "femeduc", "at": [0, 1]}
    result = helper(frame, spec("HC1", regressors), request, recipes=[], columns={}, small_sample=False)
    fit = native(frame, "lwage", regressors, "HC1")
    for effect, hypothesis in zip(result["effects"], ["educ = 0", "educ + femeduc = 0"], strict=True):
        test = fit.t_test(hypothesis)
        close(effect["estimate"], float(np.squeeze(test.effect)))
        close(effect["se"], float(np.squeeze(test.sd)))
        close(effect["ci"], np.squeeze(test.conf_int()).tolist())
    assert [effect["at"] for effect in result["effects"]] == [0, 1]
    bad = request | {"interaction": "exper"}
    with pytest.raises(EngineError, match="exper isn't educ times female"):
        helper(frame, spec("HC1", regressors), bad, recipes=[], columns={}, small_sample=False)


def test_an_interaction_reads_at_the_sample_mean_by_default_and_carries_hc3_in_a_small_sample(wage1):
    frame = wage1.assign(femeduc=wage1.female * wage1.educ)
    regressors = ["female", "educ", "femeduc", "exper", "expersq", "tenure", "tenursq"]
    request = {"kind": "interaction", "term": "educ", "by": "female", "interaction": "femeduc"}
    result = helper(frame, spec("HC1", regressors), request, recipes=[], columns={}, small_sample=True)
    mean = float(frame.female.mean())
    fit, hc3 = (native(frame, "lwage", regressors, se) for se in ("HC1", "HC3"))
    [effect] = result["effects"]
    close(effect["at"], mean)
    close(effect["estimate"], float(np.squeeze(fit.t_test(f"educ + {mean!r} * femeduc = 0").effect)))
    at_mean = hc3.t_test(f"educ + {mean!r} * femeduc = 0")
    close(effect["hc3"]["se"], float(np.squeeze(at_mean.sd)))
    close(effect["hc3"]["ci"], np.squeeze(at_mean.conf_int()).tolist())


def test_in_a_small_sample_estimand_a_clustered_helper_follows_its_cluster_se_with_no_hc3_column(wooldridge_data):
    panel = workers(wooldridge_data)
    regressors = ["educ", "exper", "expersq", "union", "married"]
    model = {
        "outcome": "lwage",
        "regressors": regressors,
        "estimator": {"kind": "ols"},
        "se": "cluster",
        "clusterBy": "nr",
    }
    request = {"kind": "quadratic", "term": "exper", "square": "expersq"}
    result = helper(panel, model, request, recipes=[], columns={}, small_sample=True)
    fit = native(panel, "lwage", regressors, "cluster", groups=panel["nr"].to_numpy())
    marginal = fit.t_test(f"exper + {2 * float(panel.exper.mean())!r} * expersq = 0")
    close(result["marginal"]["estimate"], float(np.squeeze(marginal.effect)))
    close(result["marginal"]["se"], float(np.squeeze(marginal.sd)))
    close(result["marginal"]["ci"], np.squeeze(marginal.conf_int()).tolist())
    b1, b2 = fit.params["exper"], fit.params["expersq"]
    gradient = np.array([-1 / (2 * b2), b1 / (2 * b2**2)])
    se = np.sqrt(gradient @ fit.cov_params().loc[["exper", "expersq"], ["exper", "expersq"]] @ gradient)
    half = stats.t.ppf(0.975, 29) * se
    close(result["turningPoint"]["se"], se)
    close(result["turningPoint"]["ci"], [-b1 / (2 * b2) - half, -b1 / (2 * b2) + half])
    assert "hc3" not in result["marginal"] and "hc3" not in result["turningPoint"]


def exact_of(test) -> tuple[float, float, list[float]]:
    """100(e^c - 1) of a native t_test's combination c: SE by the delta method, CI the transformed ends of c's."""
    c, sd, ci = float(np.squeeze(test.effect)), float(np.squeeze(test.sd)), np.squeeze(test.conf_int())
    return 100 * np.expm1(c), 100 * np.exp(c) * sd, (100 * np.expm1(ci)).tolist()


def assert_exact(reading: dict, test) -> None:
    estimate, se, ci = exact_of(test)
    close(reading["estimate"], estimate)
    close(reading["se"], se)
    close(reading["ci"], ci)


FEMEDUC = {"id": "r-fe", "name": "femeduc", "kind": "interaction", "inputs": ["female", "educ"], "params": {}}
EDUCSQ = {"id": "r-sq", "name": "educsq", "kind": "power", "inputs": ["educ"], "params": {"power": 2}}


@WAGE_LOGS
def test_with_a_logged_outcome_each_interaction_effect_carries_its_exact_percentage_change(wage1, logs):
    frame = wage1.assign(femeduc=wage1.female * wage1.educ)
    regressors = ["educ", "female", "femeduc", "exper", "tenure"]
    request = {"kind": "interaction", "term": "educ", "by": "female", "interaction": "femeduc", "at": [0, 1]}
    recipes = [*logs["recipes"], FEMEDUC]
    result = helper(
        frame, spec("HC1", regressors), request, recipes=recipes, columns=logs["columns"], small_sample=True
    )
    fit, hc3 = (native(frame, "lwage", regressors, se) for se in ("HC1", "HC3"))
    assert result["form"] == "log-level"
    for effect, hypothesis in zip(result["effects"], ["educ = 0", "educ + femeduc = 0"], strict=True):
        close(effect["estimate"], float(np.squeeze(fit.t_test(hypothesis).effect)))
        assert_exact(effect["exact"], fit.t_test(hypothesis))
        _, se, ci = exact_of(hc3.t_test(hypothesis))
        close(effect["exact"]["hc3"]["se"], se)
        close(effect["exact"]["hc3"]["ci"], ci)


@WAGE_LOGS
def test_with_a_logged_outcome_the_quadratic_marginal_effect_carries_its_exact_percentage_change(wage1, logs):
    frame = wage1.assign(educsq=wage1.educ**2)
    regressors = ["educ", "educsq", "exper", "tenure"]
    request = {"kind": "quadratic", "term": "educ", "square": "educsq"}
    recipes = [*logs["recipes"], EDUCSQ]
    result = helper(
        frame, spec("HC1", regressors), request, recipes=recipes, columns=logs["columns"], small_sample=False
    )
    fit = native(frame, "lwage", regressors, "HC1")
    mean = float(frame.educ.mean())
    marginal = fit.t_test(f"educ + {2 * mean!r} * educsq = 0")
    assert result["form"] == "log-level"
    close(result["marginal"]["estimate"], float(np.squeeze(marginal.effect)))
    assert_exact(result["marginal"]["exact"], marginal)
    assert "hc3" not in result["marginal"]["exact"]


def assert_scaled(reading: dict, test, hc3_test) -> None:
    close(reading["estimate"], float(np.squeeze(test.effect)))
    close(reading["se"], float(np.squeeze(test.sd)))
    close(reading["ci"], np.squeeze(test.conf_int()).tolist())
    close(reading["hc3"]["se"], float(np.squeeze(hc3_test.sd)))
    close(reading["hc3"]["ci"], np.squeeze(hc3_test.conf_int()).tolist())
    assert "exact" not in reading


LSALESSQ = {"id": "r-ss", "name": "lsalessq", "kind": "power", "inputs": ["lsales"], "params": {"power": 2}}
LSALES_ROE = {"id": "r-sr", "name": "lsales_roe", "kind": "interaction", "inputs": ["lsales", "roe"], "params": {}}


@pytest.mark.parametrize("at", [None, 0.0, 1.0])
def test_level_log_reads_a_squares_combination_per_1_percent_of_x(wooldridge_data, at):
    ceo = wooldridge_data("ceosal1").assign(lsalessq=lambda d: d.lsales**2)
    regressors = ["lsales", "lsalessq", "roe"]
    request = {"kind": "quadratic", "term": "lsales", "square": "lsalessq", **({} if at is None else {"at": at})}
    result = helper(
        ceo,
        spec("HC1", regressors, "salary"),
        request,
        recipes=[LSALESSQ],
        columns=loaded(lsales="sales"),
        small_sample=True,
    )
    value = float(ceo.lsales.mean()) if at is None else at
    hypothesis = f"0.01 * lsales + {0.02 * value!r} * lsalessq = 0"
    fit, hc3 = (native(ceo, "salary", regressors, se) for se in ("HC1", "HC3"))
    assert (result["form"], result["at"]) == ("level-log", value)
    assert_scaled(result["marginal"], fit.t_test(hypothesis), hc3.t_test(hypothesis))


def test_level_log_reads_an_interactions_combination_per_1_percent_of_x(wooldridge_data):
    ceo = wooldridge_data("ceosal1").assign(lsales_roe=lambda d: d.lsales * d.roe)
    regressors = ["lsales", "roe", "lsales_roe"]
    mean = float(ceo.roe.mean())
    request = {"kind": "interaction", "term": "lsales", "by": "roe", "interaction": "lsales_roe", "at": [mean, 0, 1]}
    result = helper(
        ceo,
        spec("HC1", regressors, "salary"),
        request,
        recipes=[LSALES_ROE],
        columns=loaded(lsales="sales"),
        small_sample=True,
    )
    fit, hc3 = (native(ceo, "salary", regressors, se) for se in ("HC1", "HC3"))
    assert result["form"] == "level-log"
    for effect, value in zip(result["effects"], [mean, 0, 1], strict=True):
        hypothesis = f"0.01 * lsales + {0.01 * value!r} * lsales_roe = 0"
        assert_scaled(effect, fit.t_test(hypothesis), hc3.t_test(hypothesis))


def test_a_square_or_an_interaction_reads_in_levels_or_as_an_elasticity_with_no_exact_percentage(
    wooldridge_data, wage1
):
    frame = wage1.assign(femeduc=wage1.female * wage1.educ, educsq=wage1.educ**2)
    request = {"kind": "interaction", "term": "educ", "by": "female", "interaction": "femeduc"}
    level = helper(
        frame,
        spec("HC1", ["educ", "female", "femeduc"], "wage"),
        request,
        recipes=[FEMEDUC],
        columns={},
        small_sample=False,
    )
    assert level["form"] == "level"
    assert "exact" not in level["effects"][0]
    square = {"kind": "quadratic", "term": "educ", "square": "educsq"}
    level = helper(
        frame, spec("HC1", ["educ", "educsq"], "wage"), square, recipes=[EDUCSQ], columns={}, small_sample=False
    )
    assert (level["form"], "exact" in level["marginal"]) == ("level", False)
    ceo = wooldridge_data("ceosal1").assign(lsales_roe=lambda d: d.lsales * d.roe)
    product = {"id": "r-sr", "name": "lsales_roe", "kind": "interaction", "inputs": ["lsales", "roe"], "params": {}}
    model = spec("HC1", ["lsales", "roe", "lsales_roe"], "lsalary")
    request = {"kind": "interaction", "term": "lsales", "by": "roe", "interaction": "lsales_roe"}
    columns = loaded(lsalary="salary", lsales="sales")
    elasticity = helper(ceo, model, request, recipes=[product], columns=columns, small_sample=False)
    assert elasticity["form"] == "log-log"
    assert "exact" not in elasticity["effects"][0]
    at = float(ceo.roe.mean())
    close(
        elasticity["effects"][0]["estimate"],
        float(
            np.squeeze(
                native(ceo, "lsalary", model["regressors"], "HC1").t_test(f"lsales + {at!r} * lsales_roe = 0").effect
            )
        ),
    )


def test_an_exact_percentage_too_large_for_a_number_is_left_out_beside_its_log_point_reading():
    """rate in [1e-6, 5e-6] under a logged outcome: e^b and its CI's ends are beyond what a float holds."""
    rng = np.random.default_rng(7)
    frame = pd.DataFrame(
        {"rate": rng.uniform(1e-6, 5e-6, 400), "z": rng.normal(size=400), "lwage": rng.normal(size=400)}
    )
    frame["rate_z"] = frame.rate * frame.z
    logs = {"recipes": [], "columns": {"lwage": {"kind": "log", "inputs": ["wage"], "params": {}}}}
    model = spec("HC1", ["rate", "z", "rate_z"])
    fit = native(frame, "lwage", ["rate", "z", "rate_z"], "HC1")
    assert np.abs(fit.conf_int().loc["rate"]).max() > np.log(np.finfo(float).max)
    result = helper(frame, model, {"kind": "logs", "term": "rate"}, **logs, small_sample=False)
    assert "exact" not in result and result.get("percentTooLarge") is True
    close(result["effect"]["estimate"], 100 * fit.params["rate"])
    assert "percentTooLarge" not in helper(frame, model, {"kind": "logs", "term": "z"}, **logs, small_sample=False)
    request = {"kind": "interaction", "term": "rate", "by": "z", "interaction": "rate_z", "at": [0.0]}
    [effect] = helper(frame, model, request, **logs, small_sample=False)["effects"]
    assert "exact" not in effect and effect.get("percentTooLarge") is True
    close(effect["estimate"], fit.params["rate"])


@pytest.mark.parametrize("small_sample", [False, True])
def test_the_extra_gap_is_the_products_coefficient_in_the_outcomes_own_units(wage1, small_sample):
    """Wooldridge (7.14): -.301 log points on female·married, never a percentage."""
    frame, _ = build_terms(wage1, [FEMALE_MARRIED])
    known = {"recipes": [FEMALE_MARRIED], "columns": loaded(lwage="wage"), "small_sample": small_sample}
    result = helper(frame, spec("HC1", MODEL_714), {"kind": "gap", "term": "female_married"}, **known)
    fit = native(frame, "lwage", MODEL_714, "HC1")
    assert (result["kind"], result["of"], result["at"]) == ("gap", "married", "female")
    printed(result["effect"]["estimate"], "-.301")
    close(result["effect"]["se"], fit.bse["female_married"])
    close(result["effect"]["ci"], fit.conf_int().loc["female_married"].tolist())
    assert ("hc3" in result["effect"]) == small_sample
    with pytest.raises(EngineError, match="educ isn't the product of two 0/1 variables in the model"):
        helper(frame, spec("HC1", MODEL_714), {"kind": "gap", "term": "educ"}, **known)


def test_an_extra_gap_read_at_a_third_variable_has_no_percentage_either(wage1):
    crossed = FEMALE_MARRIED | {"id": "r-fme", "name": "fm_educ", "inputs": ["female_married", "educ"]}
    frame, _ = build_terms(wage1, [FEMALE_MARRIED, crossed])
    known = {"recipes": [FEMALE_MARRIED, crossed], "columns": loaded(lwage="wage"), "small_sample": False}
    request = {"kind": "interaction", "term": "female_married", "by": "educ", "interaction": "fm_educ"}
    [effect] = helper(frame, spec("HC1", [*MODEL_714, "fm_educ"]), request, **known)["effects"]
    assert not {"exact", "percentTooLarge"} & set(effect)


SAME = "The gap between married = 1 and married = 0 is the same at female = 1 as at female = 0"


def test_an_extra_gaps_null_is_written_as_the_gap_being_the_same_or_differing_by_the_value(wage1):
    """The product's coefficient alone: a combination of it with others, or a weight on it, stays an equation, and so
    does the coefficient without one of its two variables, which compares two groups like any dummy's."""
    frame, _ = build_terms(wage1, [FEMALE_MARRIED])

    def tested(test: dict, regressors: list[str] = MODEL_714) -> tuple[str, str]:
        model = spec(regressors=regressors)
        result = restriction_test(frame, model, test, small_sample=False, recipes=[FEMALE_MARRIED], columns={})
        return result["hypothesis"], result["reading"]

    def linear(*parts: tuple[str, float], value: float = 0) -> dict:
        return {"kind": "linear", "combination": combination(*parts), "value": value}

    own, said = ("female_married", 1), SAME[0].lower() + SAME[1:]
    assert tested(linear(own)) == (SAME, f"The data reject, at the 5 percent level, that {said}.")
    by = "The gap between married = 1 and married = 0 differs by exactly {} lwage between female = 1 and female = 0"
    assert tested(linear(own, value=-0.3)) == (
        by.format("-0.3"),
        f"No evidence at the 5 percent level against the null that t{by.format('-0.3')[1:]}.",
    )
    assert tested(linear(own, value=0.12345678))[0] == by.format("0.12345678")
    assert tested(linear(("female_married", 2)))[0] == "2 female_married = 0"
    assert tested(linear(("female_married", -1)))[0] == "-female_married = 0"
    assert tested(linear(own, ("female", 1)))[0] == "female_married + female = 0"
    assert tested({"kind": "joint", "terms": ["educ", "female_married"]})[0] == f"educ = 0, {said}"
    restrictions = [
        {"combination": combination(own), "value": 0},
        {"combination": combination(("educ", 1)), "value": 1},
    ]
    assert tested({"kind": "restrictions", "restrictions": restrictions})[0] == f"{SAME}, educ = 1"
    alone = tested(linear(own), ["female_married", "female", "educ"])
    no_evidence = "No evidence at the 5 percent level against female_married = 0."
    assert alone == ("female_married = 0", no_evidence + CONFOUNDER)


def test_a_nested_tests_null_words_an_extra_gap_too(wage1):
    frame, _ = build_terms(wage1, [FEMALE_MARRIED])
    smaller = spec(regressors=MODEL_714[1:])
    known = {"against": "A", "small_sample": False, "recipes": [FEMALE_MARRIED], "columns": {}}
    assert nested_test(frame, spec(regressors=MODEL_714), frame, smaller, **known)["hypothesis"] == SAME
