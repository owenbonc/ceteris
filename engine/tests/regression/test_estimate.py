import json

import numpy as np
import pandas as pd
import pytest
from reference import (
    EXAMPLE_76,
    FEMALE_MARRIED,
    MODEL_714,
    PANEL,
    SE_TYPES,
    close,
    example76,
    native,
    printed,
    term,
    workers,
)
from scipy import stats

from ceteris_engine import EngineError
from ceteris_engine.regression import estimate as engine
from ceteris_engine.regression.reading import built_by_name
from ceteris_engine.terms import build_terms

LOG = {"kind": "log", "params": {}}


def log_of(name: str) -> dict:
    return LOG | {"inputs": [name]}


def estimate(frame, model, *, recipes=(), columns=None, **flags) -> dict:
    """The engine's estimate, with no recipes unless a case names them: every variable then reads in levels."""
    return engine.estimate(frame, model, built=built_by_name(list(recipes), columns or {}), **flags)


def detects(result: dict, se: float, unit: str, at: dict[str, float] | None = None) -> None:
    """The result's minimum detectable effect is made from se, which it carries, and the two t quantiles at the result's
    degrees of freedom, in unit, to a relative 1e-8, held at the means at if given."""
    mde, points = result["mde"], (stats.t.ppf(0.975, result["df"]) + stats.t.ppf(0.8, result["df"])) * se
    assert (mde["unit"], sorted(mde.get("at", {}))) == (unit, sorted(at or {}))
    close(mde["value"], {"percent": 100 * np.expm1(points), "perPercent": points / 100}.get(unit, points))
    close(mde["se"], se)
    for name, mean in (at or {}).items():
        close(mde["at"][name], mean)


def combined_se(results, weights: dict[str, float]) -> float:
    """Native statsmodels' SE of a weighted sum of coefficients, by t_test under results' own covariance."""
    row = [weights.get(name, 0.0) for name in results.model.exog_names]
    return float(np.squeeze(results.t_test(np.array([row])).sd))


# Wooldridge 6e, (7.11) as reprinted in (8.6), whose exper SE .0055 his errata corrects to .0052.
BOOK_76 = {
    "const": (".321", ".100"),
    "marrmale": (".213", ".055"),
    "marrfem": ("-.198", ".058"),
    "singfem": ("-.110", ".056"),
    "educ": (".0789", ".0067"),
    "exper": (".0268", ".0052"),
    "expersq": ("-.00054", ".00011"),
    "tenure": (".0291", ".0068"),
    "tenursq": ("-.00053", ".00023"),
}


@pytest.fixture
def wage(wage1):
    return example76(wage1)


def spec(se: str = "HC1", regressors: list[str] = EXAMPLE_76, **extra) -> dict:
    return {"outcome": "lwage", "regressors": regressors, "estimator": {"kind": "ols"}, "se": se, **extra}


def coefs(result: dict) -> dict:
    return {coef["term"]: coef for coef in result["coefs"]}


def test_example_76_matches_the_books_coefficients_and_classical_ses(wage):
    result = estimate(wage, spec("classical"), focus="marrfem", small_sample=False)
    assert (result["estimator"], result["n"]) == ("ols", 526)
    printed(result["r2"], ".461")
    for name, (coefficient, se) in BOOK_76.items():
        printed(coefs(result)[name]["estimate"], coefficient)
        printed(coefs(result)[name]["se"], se)


@pytest.mark.parametrize("se", SE_TYPES)
def test_every_number_matches_native_statsmodels_under_each_se_type(wage, se):
    result = estimate(wage, spec(se), focus="marrfem", small_sample=False)
    reference = native(wage, "lwage", EXAMPLE_76, se)
    classical = native(wage, "lwage", EXAMPLE_76, "classical")
    assert (result["n"], result["df"], result["seType"]) == (526, 517, se)
    assert [coef["term"] for coef in result["coefs"]] == ["const", *EXAMPLE_76]
    for name, coef in coefs(result).items():
        close(coef["estimate"], reference.params[term(name)])
        close(coef["se"], reference.bse[term(name)])
        close(coef["t"], reference.tvalues[term(name)])
        close(coef["p"], reference.pvalues[term(name)])
        close(coef["ci"], reference.conf_int().loc[term(name)].tolist())
        close(coef["classicalSe"], classical.bse[term(name)])
        assert "hc3" not in coef
    close(result["r2"], reference.rsquared)
    close(result["adjR2"], reference.rsquared_adj)
    close(result["f"]["stat"], reference.fvalue)
    close(result["f"]["p"], reference.f_pvalue)
    close(result["f"]["classical"]["statistic"], classical.fvalue)
    close(result["f"]["classical"]["p"], classical.f_pvalue)
    assert result["f"]["df"] == [reference.df_model, reference.df_resid]
    assert result["f"]["robust"] is (se != "classical")
    assert "hc3" not in result["f"]
    detects(result, reference.bse["marrfem"], "level")
    json.dumps(result, allow_nan=False)


def test_the_robust_f_matches_its_formula_worked_by_hand(wage):
    result = estimate(wage, spec("HC1"), focus="marrfem", small_sample=False)
    x = np.column_stack([np.ones(len(wage)), wage[EXAMPLE_76].to_numpy(float)])
    y = wage["lwage"].to_numpy()
    n, k = x.shape
    bread = np.linalg.inv(x.T @ x)
    b = bread @ x.T @ y
    u = y - x @ b
    cov = bread @ (x.T * u**2) @ x @ bread * n / (n - k)
    f = b[1:] @ np.linalg.solve(cov[1:, 1:], b[1:]) / (k - 1)
    close(result["f"]["stat"], f)
    close(result["f"]["p"], stats.f.sf(f, k - 1, n - k))


def test_cluster_robust_ses_match_native_statsmodels(wooldridge_data):
    panel = wooldridge_data("wagepan")
    regressors = ["educ", "exper", "expersq", "union", "married", "black", "hisp"]
    model = {
        "outcome": "lwage",
        "regressors": regressors,
        "estimator": {"kind": "ols"},
        "se": "cluster",
        "clusterBy": "nr",
    }
    result = estimate(panel, model, focus="union", small_sample=False)
    reference = native(panel, "lwage", regressors, "cluster", groups=panel["nr"].to_numpy())
    classical = native(panel, "lwage", regressors, "classical")
    assert (result["clusterBy"], result["df"]) == ("nr", 544)
    assert (result["f"]["df"], result["f"]["classical"]["df"]) == ([7, 544], [7, classical.df_resid])
    for name, coef in coefs(result).items():
        close(coef["classicalSe"], classical.bse[term(name)])
        close(coef["se"], reference.bse[term(name)])
        close(coef["t"], reference.tvalues[term(name)])
        close(coef["p"], reference.pvalues[term(name)])
        close(coef["ci"], reference.conf_int().loc[term(name)].tolist())
    close(result["f"]["stat"], reference.fvalue)
    close(result["f"]["p"], reference.f_pvalue)
    # The overall F's second degree of freedom is the clusters less one (rule 10).
    assert result["f"]["df"] == [len(regressors), panel["nr"].nunique() - 1]


def test_in_a_small_sample_estimand_every_number_carries_the_hc3_column_and_the_mde_follows_it(wooldridge_data):
    gpa = wooldridge_data("gpa1")
    regressors = ["hsGPA", "ACT", "skipped", "PC"]
    result = estimate(
        gpa,
        {"outcome": "colGPA", "regressors": regressors, "estimator": {"kind": "ols"}, "se": "HC1"},
        focus="PC",
        small_sample=True,
    )
    hc3 = native(gpa, "colGPA", regressors, "HC3")
    assert result["n"] == 141
    for name, coef in coefs(result).items():
        close(coef["hc3"]["se"], hc3.bse[term(name)])
        close(coef["hc3"]["t"], hc3.tvalues[term(name)])
        close(coef["hc3"]["p"], hc3.pvalues[term(name)])
        close(coef["hc3"]["ci"], hc3.conf_int().loc[term(name)].tolist())
    close(result["f"]["hc3"]["statistic"], hc3.fvalue)
    close(result["f"]["hc3"]["p"], hc3.f_pvalue)
    detects(result, hc3.bse["PC"], "level")


def test_a_model_under_250_rows_in_an_estimand_that_isnt_small_sample_reads_under_its_own_se(wooldridge_data):
    # A robustness row under 250 rows never switches the rule on (5.8), so it reads like the main row (rule 10).
    gpa = wooldridge_data("gpa1")
    regressors = ["ACT", "skipped", "PC"]
    result = estimate(
        gpa,
        {"outcome": "colGPA", "regressors": regressors, "estimator": {"kind": "ols"}, "se": "classical"},
        focus="PC",
        small_sample=False,
    )
    classical = native(gpa, "colGPA", regressors, "classical")
    assert result["n"] == 141
    assert "hc3" not in result["f"]
    for name, coef in coefs(result).items():
        assert "hc3" not in coef
        rejects = bool(classical.pvalues[term(name)] < 0.05)
        assert coef["conclusion"] == {"significant": rejects, "borderline": False}
        assert coef["ownSignificant"] == rejects
    detects(result, classical.bse["PC"], "level")


def test_a_small_sample_estimand_keeps_the_hc3_column_on_a_large_model(wage):
    result = estimate(wage, spec("HC1"), focus="marrfem", small_sample=True)
    hc3 = native(wage, "lwage", EXAMPLE_76, "HC3")
    close(coefs(result)["marrfem"]["hc3"]["se"], hc3.bse["marrfem"])
    detects(result, hc3.bse["marrfem"], "level")


def test_a_clustered_model_in_a_small_sample_estimand_has_no_hc3_column_and_its_mde_follows_the_cluster_se(
    wooldridge_data,
):
    panel = workers(wooldridge_data)
    model = {"outcome": "lwage", "regressors": PANEL, "estimator": {"kind": "ols"}, "se": "cluster", "clusterBy": "nr"}
    result = estimate(panel, model, focus="educ", small_sample=True)
    reference = native(panel, "lwage", PANEL, "cluster", groups=panel["nr"].to_numpy())
    assert (result["n"], result["df"]) == (240, 29)
    for name, coef in coefs(result).items():
        assert "hc3" not in coef
        close(coef["se"], reference.bse[term(name)])
        close(coef["p"], reference.pvalues[term(name)])
    assert "hc3" not in result["f"]
    close(result["f"]["stat"], reference.fvalue)
    detects(result, reference.bse["educ"], "level")


def test_an_unclustered_model_in_the_same_small_sample_estimand_keeps_the_hc3_column_and_its_mde(wooldridge_data):
    panel = workers(wooldridge_data)
    result = estimate(
        panel,
        {"outcome": "lwage", "regressors": PANEL, "estimator": {"kind": "ols"}, "se": "HC1"},
        focus="educ",
        small_sample=True,
    )
    hc3 = native(panel, "lwage", PANEL, "HC3")
    for name, coef in coefs(result).items():
        close(coef["hc3"]["se"], hc3.bse[term(name)])
        close(coef["hc3"]["p"], hc3.pvalues[term(name)])
    close(result["f"]["hc3"]["statistic"], hc3.fvalue)
    detects(result, hc3.bse["educ"], "level")


def test_each_coefficient_carries_its_conclusion_from_its_own_p_in_a_large_estimand(wage):
    result = estimate(wage, spec("HC1"), focus="marrfem", small_sample=False)
    reference = native(wage, "lwage", EXAMPLE_76, "HC1")
    for name, coef in coefs(result).items():
        rejects = bool(reference.pvalues[term(name)] < 0.05)
        assert coef["conclusion"] == {"significant": rejects, "borderline": False}
        assert coef["ownSignificant"] == rejects


def test_in_a_small_sample_estimand_each_conclusion_follows_hc3_and_is_borderline_where_ses_disagree(wooldridge_data):
    gpa = wooldridge_data("gpa1")
    regressors = ["ACT", "skipped", "PC"]
    result = estimate(
        gpa,
        {"outcome": "colGPA", "regressors": regressors, "estimator": {"kind": "ols"}, "se": "classical"},
        focus="PC",
        small_sample=True,
    )
    classical, hc3 = (native(gpa, "colGPA", regressors, se) for se in ("classical", "HC3"))
    # PC: p .046 under classical SEs and .059 under HC3, so it is borderline and not significant.
    assert coefs(result)["PC"]["conclusion"] == {"significant": False, "borderline": True}
    assert coefs(result)["PC"]["ownSignificant"] is True
    for name, coef in coefs(result).items():
        significant = bool(hc3.pvalues[term(name)] < 0.05)
        borderline = bool(classical.pvalues[term(name)] < 0.05) != significant
        assert coef["conclusion"] == {"significant": significant, "borderline": borderline}
        assert coef["ownSignificant"] == bool(classical.pvalues[term(name)] < 0.05)


def test_in_a_small_sample_estimand_each_se_type_also_carries_the_verdict_of_its_own_p(wooldridge_data):
    """roe on CEO salaries (209 rows): p .078 under classical SEs, .004 under HC1 and HC3, so a robustness row under
    classical SEs fails by its own p while the conclusion, HC3's, is the same for every type (5.8)."""
    ceos = wooldridge_data("ceosal1")
    found = {}
    for se in ("classical", "HC0", "HC1", "HC2", "HC3"):
        model = {"outcome": "salary", "regressors": ["sales", "roe"], "se": se}
        roe = coefs(estimate(ceos, model, focus="roe", small_sample=True))["roe"]
        close(roe["p"], native(ceos, "salary", ["sales", "roe"], se).pvalues[term("roe")])
        assert roe["conclusion"]["significant"] is True
        found[se] = roe["ownSignificant"]
    assert found == {"classical": False, "HC0": True, "HC1": True, "HC2": True, "HC3": True}


def test_a_coefficient_carries_its_own_ps_verdict_exactly_when_its_own_column_is_given():
    """y is 0 for everyone in the base region and the south, so the south has a classical SE and no robust one; the
    east differs from the base under both."""
    rows = np.arange(200)
    frame = pd.DataFrame({name: (rows % 4 == i).astype(float) for i, name in ((1, "south"), (2, "east"), (3, "west"))})
    frame["y"] = ((rows % 4 > 1) & (rows % 3 == 0)).astype(float)
    model = {"outcome": "y", "regressors": ["south", "east", "west"]}
    classical = coefs(estimate(frame, model | {"se": "classical"}, focus="east", small_sample=True))
    south, east = classical["south"], classical["east"]
    assert south["p"] > 0.05 and south["ownSignificant"] is False
    assert south["hc3"].keys() == {"unavailable"} and "conclusion" not in south
    assert east["p"] < 0.05 and east["ownSignificant"] is True and "conclusion" in east
    robust = coefs(estimate(frame, model | {"se": "HC1"}, focus="east", small_sample=True))["south"]
    assert "unavailable" in robust and not robust.keys() & {"p", "ownSignificant", "conclusion"}


def test_a_clustered_conclusion_follows_its_cluster_p_even_in_a_small_sample_estimand(wooldridge_data):
    panel = workers(wooldridge_data)
    model = {"outcome": "lwage", "regressors": PANEL, "estimator": {"kind": "ols"}, "se": "cluster", "clusterBy": "nr"}
    result = estimate(panel, model, focus="educ", small_sample=True)
    reference = native(panel, "lwage", PANEL, "cluster", groups=panel["nr"].to_numpy())
    # educ: HC3 would reject (p .009), the cluster-robust SE doesn't (p .183).
    assert coefs(result)["educ"]["conclusion"] == {"significant": False, "borderline": False}
    assert coefs(result)["educ"]["ownSignificant"] is False
    for name, coef in coefs(result).items():
        rejects = bool(reference.pvalues[term(name)] < 0.05)
        assert coef["conclusion"] == {"significant": rejects, "borderline": False}
        assert coef["ownSignificant"] == rejects


def test_rows_missing_a_variable_are_counted_and_left_out_and_excluded_rows_are_not_counted(wage):
    frame = wage.copy()
    frame.loc[[0, 1, 2], "educ"] = np.nan
    frame.loc[[2, 3], "tenure"] = np.nan
    result = estimate(frame, spec("HC1", excludeRows=[10, 11, 2]), focus="marrfem", small_sample=False)
    assert result["rowsLost"] == dict.fromkeys(["lwage", *EXAMPLE_76], 0) | {"educ": 2, "tenure": 1}
    assert result["n"] == 526 - 6
    reference = native(frame.drop(index=[0, 1, 2, 3, 10, 11]), "lwage", EXAMPLE_76, "HC1")
    close(coefs(result)["educ"]["se"], reference.bse["educ"])


@pytest.mark.parametrize("rows", [3, 4])
def test_a_model_with_no_more_rows_than_coefficients_is_refused_with_both_counts(wage, rows):
    model = spec("HC1", ["educ", "exper", "tenure"])
    with pytest.raises(EngineError) as raised:
        estimate(wage.head(rows), model, focus="educ", small_sample=True)
    assert raised.value.kind == "bad-request"
    assert f"has 4 coefficients but only {rows} complete rows" in raised.value.message
    assert estimate(wage.head(12), model, focus="educ", small_sample=True)["df"] == 8


def test_perfect_collinearity_stops_estimation_and_names_the_collinear_terms(wage):
    frame = wage.assign(singmale=(1 - wage.female) * (1 - wage.married))
    with pytest.raises(EngineError) as raised:
        estimate(frame, spec("HC1", [*EXAMPLE_76, "singmale"]), focus="marrfem", small_sample=False)
    assert raised.value.kind == "collinear"
    assert raised.value.fields["terms"] == ["const", "marrmale", "marrfem", "singfem", "singmale"]
    assert raised.value.message == (
        "Perfectly collinear: the intercept, marrmale, marrfem, singfem and singmale. One is an exact combination of "
        "the others, so their separate effects can't be estimated (MLR.3). Leave one of them out."
    )


def test_independent_collinear_sets_are_named_as_written_each_with_its_own_fix(wage):
    frame = wage.assign(singmale=(1 - wage.female) * (1 - wage.married), Educ12=wage.educ * 12)
    with pytest.raises(EngineError) as raised:
        estimate(frame, spec("HC1", [*EXAMPLE_76, "singmale", "Educ12"]), focus="marrfem", small_sample=False)
    assert raised.value.fields["terms"] == ["const", "marrmale", "marrfem", "singfem", "singmale", "educ", "Educ12"]
    message = raised.value.message
    assert "Perfectly collinear: the intercept, marrmale, marrfem, singfem and singmale. One is" in message
    assert "Perfectly collinear: educ and Educ12. One is" in message
    assert message.count("Leave one of them out.") == 2


def test_a_variable_with_no_variation_left_is_collinear_with_the_intercept(wage):
    men = wage[wage.female == 0]
    with pytest.raises(EngineError) as raised:
        estimate(men, spec("HC1", ["educ", "female"]), focus="educ", small_sample=False)
    assert raised.value.fields["terms"] == ["const", "female"]


@pytest.mark.parametrize("se", SE_TYPES)
@pytest.mark.parametrize("small_sample", [False, True])
def test_a_term_one_row_alone_identifies_is_refused_naming_the_term_and_the_row(wage, se, small_sample):
    frame = wage.assign(only=0.0)
    frame.loc[5, "only"] = 1.0
    with pytest.raises(EngineError) as raised:
        estimate(frame, spec(se, ["educ", "only"]), focus="educ", small_sample=small_sample)
    assert raised.value.kind == "bad-request"
    assert raised.value.message.startswith(
        "The model fits row 6 exactly (leverage 1): only can't be estimated from the other rows"
    )
    assert "Combine the category with another, leave the term out, or filter the row out." in raised.value.message


def test_rows_that_alone_identify_terms_are_named_by_the_numbers_the_app_gives_them(wage):
    frame = wage.assign(first=0.0, last=1.0)
    frame.loc[5, "first"] = 1.0
    frame.loc[9, "last"] = 0.0
    with pytest.raises(EngineError) as raised:
        estimate(frame.drop(index=[0, 1]), spec("HC1", ["educ", "first", "last"]), focus="educ", small_sample=False)
    assert raised.value.message.startswith(
        "The model fits rows 6 and 10 exactly (leverage 1): first and last can't be estimated from the other rows"
    )


def test_cluster_robust_ses_with_no_more_clusters_than_slopes_are_refused_with_both_counts(wage):
    model = spec("cluster", clusterBy="female")
    with pytest.raises(EngineError) as raised:
        estimate(wage, model, focus="marrfem", small_sample=False)
    assert raised.value.kind == "bad-request"
    assert raised.value.message.startswith(
        "Cluster-robust SEs need more clusters than slopes: female has 2 here and the model has 8."
    )


def test_cluster_robust_ses_with_as_many_clusters_as_slopes_are_refused(wage):
    frame = wage.assign(eighth=np.arange(len(wage)) % 8)
    assert refusal(frame, spec("cluster", clusterBy="eighth"), "marrfem") == (
        "Cluster-robust SEs need more clusters than slopes: eighth has 8 here and the model has 8. Cluster by a column "
        "with more groups or pick another SE type."
    )


@pytest.mark.parametrize("restated", ["lwage", "lwage100"])
def test_a_regressor_that_restates_the_outcome_is_refused(wage, restated):
    frame = wage.assign(lwage100=wage.lwage * 100)
    with pytest.raises(EngineError, match="The regressors fit lwage exactly") as raised:
        estimate(frame, spec("HC1", ["educ", restated]), focus="educ", small_sample=False)
    assert raised.value.kind == "bad-request"


def refusal(frame: pd.DataFrame, model: dict, focus: str) -> str | None:
    try:
        estimate(frame, model, focus=focus, small_sample=False)
    except EngineError as error:
        return error.message
    return None


def test_an_outcome_restated_in_single_precision_is_refused_and_one_nearly_explained_is_estimated(wage):
    """A Stata float keeps about 7 digits, so the restated outcome leaves about 1e-13 of the variation unexplained."""
    dollars = wage.wage + 50
    restated = wage.assign(cents=(dollars * 100).astype("float32"), dollars=dollars.astype("float32"))
    model = {"outcome": "dollars", "regressors": ["cents", "educ"], "se": "HC1"}
    with pytest.raises(EngineError, match="The regressors fit dollars exactly"):
        estimate(restated, model, focus="educ", small_sample=False)
    noise = np.random.default_rng(1).normal(size=len(wage))
    near = wage.assign(near=wage.wage + 5e-6 * noise)
    nearly = model | {"outcome": "near", "regressors": ["wage"]}
    assert refusal(near, nearly, "wage") is None
    result = estimate(near, nearly, focus="wage", small_sample=False)
    assert 1e-12 < 1 - result["r2"] < 1e-10
    # What wage leaves unexplained is the noise.
    reference = native(wage.assign(noise=5e-6 * noise), "noise", ["wage"], "HC1")
    assert coefs(result)["wage"]["se"] == pytest.approx(reference.bse["wage"], rel=1e-6)


def test_an_outcome_explained_but_for_under_1e_12_of_its_variation_is_refused(wage):
    near = wage.assign(near=wage.wage + 2e-6 * np.random.default_rng(1).normal(size=len(wage)))
    fitted = native(near, "near", ["wage"], "HC1")
    assert 1e-13 < fitted.ssr / fitted.centered_tss < 1e-12
    model = {"outcome": "near", "regressors": ["wage"], "se": "HC1"}
    assert str(refusal(near, model, "wage")).startswith("The regressors fit near exactly")


def test_a_row_of_leverage_just_under_1_leaves_its_slope_estimated():
    rng = np.random.default_rng(1)
    frame = pd.DataFrame({"x": np.append(3e3, rng.normal(size=39)), "y": rng.normal(size=40)})
    model = {"outcome": "y", "regressors": ["x"], "se": "HC3"}
    fitted = native(frame, "y", ["x"], "HC3")
    assert 1e-6 < 1 - fitted.get_influence().hat_matrix_diag.max() < 1e-5
    assert refusal(frame, model, "x") is None
    result = coefs(estimate(frame, model, focus="x", small_sample=False))["x"]
    assert [result["estimate"], result["se"]] == pytest.approx([fitted.params["x"], fitted.bse["x"]], rel=1e-6)


def test_a_constant_outcome_is_refused(wage):
    model = {"outcome": "one", "regressors": ["educ"], "estimator": {"kind": "ols"}, "se": "HC1"}
    with pytest.raises(EngineError, match="The outcome, one, takes one value in every row the model uses") as raised:
        estimate(wage.assign(one=1.0), model, focus="educ", small_sample=False)
    assert raised.value.kind == "bad-request"


def test_a_focus_outside_the_model_is_refused(wage):
    with pytest.raises(EngineError) as raised:
        estimate(wage, spec(), focus="female", small_sample=False)
    assert raised.value.kind == "bad-request"


# The minimum detectable effect in the units of the result's own reading (5.5, criterion 24).


def test_binary_names_the_regressors_whose_values_in_the_sample_are_exactly_0_and_1(wage1):
    # sex is coded 1 and 2: typed binary or not, it has a "one more", so it isn't named.
    frame = wage1.assign(sex=wage1.female + 1, woman=wage1.female.where(wage1.index % 7 != 0))
    result = estimate(frame, spec("HC1", ["female", "educ", "married"]), focus="female", small_sample=False)
    assert result["binary"] == ["female", "married"]
    result = estimate(frame, spec("HC1", ["sex", "educ"]), focus="sex", small_sample=False)
    assert result["binary"] == []
    # A 0/1 column with missing values is 0/1 over the rows the model uses.
    result = estimate(frame, spec("HC1", ["woman", "educ"]), focus="woman", small_sample=False)
    assert result["binary"] == ["woman"]


def test_a_product_of_two_0_1_variables_built_as_an_interaction_is_named_0_1_too(wage1):
    frame, _ = build_terms(wage1, [FEMALE_MARRIED])
    model = spec("HC1", ["female_married", "female", "married", "educ"])
    result = estimate(frame, model, recipes=[FEMALE_MARRIED], focus="female_married", small_sample=False)
    assert result["binary"] == ["female_married", "female", "married"]


def test_a_product_of_two_0_1_variables_of_interest_is_the_extra_gap_in_the_outcomes_own_units(wage1):
    """Wooldridge (7.14) prints -.301 on female·married: log points, since two percentage gaps differ by no one
    percentage, so the detectable effect is in them too."""
    frame, _ = build_terms(wage1, [FEMALE_MARRIED])
    of_interest = {"focus": "female_married", "small_sample": False}
    logged = {"recipes": [FEMALE_MARRIED], "columns": {"lwage": log_of("wage")}}
    result = estimate(frame, spec("HC1", MODEL_714), **of_interest, **logged)
    printed(coefs(result)["female_married"]["estimate"], "-.301")
    assert result.get("gap") == {"term": "female_married", "of": "married", "at": "female"}
    detects(result, native(frame, "lwage", MODEL_714, "HC1").bse["female_married"], "level")
    # A loaded column with the same recipe reads the same.
    loaded = {"lwage": log_of("wage"), "female_married": {k: FEMALE_MARRIED[k] for k in ("kind", "inputs", "params")}}
    same = estimate(frame, spec("HC1", MODEL_714), **of_interest, columns=loaded)
    assert (same["gap"], same["mde"]) == (result["gap"], result["mde"])


def test_a_product_is_an_extra_gap_only_of_two_0_1_variables_both_in_the_model(wage1):
    product = FEMALE_MARRIED | {"name": "female_educ", "inputs": ["female", "educ"]}
    frame, _ = build_terms(wage1, [FEMALE_MARRIED, product])
    known = {"recipes": [FEMALE_MARRIED, product], "columns": {"lwage": log_of("wage")}, "small_sample": False}
    # Without married, the coefficient compares married women with every man and single women alike: two groups.
    alone = estimate(frame, spec("HC1", ["female_married", "female", "educ"]), focus="female_married", **known)
    by_educ = estimate(frame, spec("HC1", ["female_educ", "female", "educ"]), focus="female_educ", **known)
    other = estimate(frame, spec("HC1", MODEL_714), focus="educ", **known)
    for result in (alone, by_educ, other):
        assert "gap" not in result and result["mde"]["unit"] == "percent"


def test_a_column_of_only_zeros_never_reads_as_0_and_1_because_it_never_estimates(wage1):
    with pytest.raises(EngineError) as raised:
        estimate(wage1.assign(none=0.0), spec("HC1", ["none", "educ"]), focus="none", small_sample=False)
    assert raised.value.kind == "collinear"


def test_with_a_logged_outcome_the_mde_reads_as_a_percentage_of_it(wage1):
    regressors = ["educ", "exper", "tenure"]
    result = estimate(
        wage1, spec("HC1", regressors), focus="educ", small_sample=False, columns={"lwage": log_of("wage")}
    )
    reference = native(wage1, "lwage", regressors, "HC1")
    detects(result, reference.bse["educ"], "percent")


def test_a_dummy_of_interest_with_a_logged_outcome_reads_as_a_percentage(wage1):
    regressors = ["female", "educ", "exper"]
    result = estimate(
        wage1, spec("HC1", regressors), focus="female", small_sample=False, columns={"lwage": log_of("wage")}
    )
    reference = native(wage1, "lwage", regressors, "HC1")
    detects(result, reference.bse["female"], "percent")


def test_with_both_logged_the_mde_is_an_elasticity_and_with_only_x_logged_a_change_per_percent(wooldridge_data):
    ceo = wooldridge_data("ceosal1")
    logs = {"lsalary": log_of("salary"), "lsales": log_of("sales")}
    both = estimate(
        ceo,
        {"outcome": "lsalary", "regressors": ["lsales", "roe"], "estimator": {"kind": "ols"}, "se": "HC1"},
        focus="lsales",
        small_sample=False,
        columns=logs,
    )
    detects(both, native(ceo, "lsalary", ["lsales", "roe"], "HC1").bse["lsales"], "elasticity")
    level = estimate(
        ceo,
        {"outcome": "salary", "regressors": ["lsales", "roe"], "estimator": {"kind": "ols"}, "se": "HC1"},
        focus="lsales",
        small_sample=False,
        columns=logs,
    )
    detects(level, native(ceo, "salary", ["lsales", "roe"], "HC1").bse["lsales"], "perPercent")


def test_a_log_built_in_model_reads_like_a_loaded_one(wooldridge_data):
    ceo = wooldridge_data("ceosal1").assign(logsales=lambda d: np.log(d.sales))
    built = [{"id": "r1", "name": "logsales", "kind": "log", "inputs": ["sales"], "params": {"dropNonPositive": False}}]
    result = estimate(
        ceo,
        {"outcome": "lsalary", "regressors": ["logsales"], "estimator": {"kind": "ols"}, "se": "HC1"},
        focus="logsales",
        small_sample=False,
        recipes=built,
        columns={"lsalary": log_of("salary")},
    )
    detects(result, native(ceo, "lsalary", ["logsales"], "HC1").bse["logsales"], "elasticity")


def test_with_a_square_of_x_the_mde_is_of_the_marginal_effect_at_the_mean_of_x(wage1):
    regressors = ["educ", "exper", "expersq", "tenure"]
    columns = {"lwage": log_of("wage"), "expersq": {"kind": "power", "inputs": ["exper"], "params": {"power": 2}}}
    result = estimate(wage1, spec("HC1", regressors), focus="exper", small_sample=False, columns=columns)
    reference = native(wage1, "lwage", regressors, "HC1")
    mean = wage1["exper"].mean()
    se = combined_se(reference, {"exper": 1, "expersq": 2 * mean})
    detects(result, se, "percent", {"exper": mean})


def test_with_a_cube_too_the_marginal_effect_takes_both_powers(wage1):
    frame = wage1.assign(expercu=wage1.exper**3)
    built = [
        {"id": "r1", "name": "expercu", "kind": "power", "inputs": ["exper"], "params": {"power": 3}},
    ]
    columns = {"expersq": {"kind": "power", "inputs": ["exper"], "params": {"power": 2}}}
    regressors = ["educ", "exper", "expersq", "expercu"]
    result = estimate(
        frame,
        {"outcome": "wage", "regressors": regressors, "estimator": {"kind": "ols"}, "se": "HC1"},
        focus="exper",
        small_sample=False,
        recipes=built,
        columns=columns,
    )
    mean = frame["exper"].mean()
    se = combined_se(
        native(frame, "wage", regressors, "HC1"), {"exper": 1, "expersq": 2 * mean, "expercu": 3 * mean**2}
    )
    detects(result, se, "level", {"exper": mean})


def test_with_an_interaction_the_mde_is_at_the_mean_of_the_other_variable_over_the_estimation_sample(wage1):
    # Rows missing the outcome leave the sample, so the mean is over the rows the model uses, not the whole frame.
    frame = wage1.assign(educfem=wage1.educ * wage1.female)
    frame.loc[:9, "lwage"] = np.nan
    built = [{"id": "r1", "name": "educfem", "kind": "interaction", "inputs": ["educ", "female"], "params": {}}]
    regressors = ["educ", "female", "educfem", "exper"]
    result = estimate(
        frame,
        spec("HC1", regressors),
        focus="educ",
        small_sample=False,
        recipes=built,
        columns={"lwage": log_of("wage")},
    )
    rows = frame.dropna(subset=["lwage"])
    mean = rows["female"].mean()
    se = combined_se(native(rows, "lwage", regressors, "HC1"), {"educ": 1, "educfem": mean})
    detects(result, se, "percent", {"female": mean})
    assert mean != frame["female"].mean()


def test_in_a_small_sample_estimand_the_marginal_effects_mde_follows_hc3(wooldridge_data):
    gpa = wooldridge_data("gpa1").assign(ACTsq=lambda d: d.ACT**2)
    built = [{"id": "r1", "name": "ACTsq", "kind": "power", "inputs": ["ACT"], "params": {"power": 2}}]
    regressors = ["hsGPA", "ACT", "ACTsq", "skipped"]
    result = estimate(
        gpa,
        {"outcome": "colGPA", "regressors": regressors, "estimator": {"kind": "ols"}, "se": "HC1"},
        focus="ACT",
        small_sample=True,
        recipes=built,
    )
    mean = gpa["ACT"].mean()
    hc3 = combined_se(native(gpa, "colGPA", regressors, "HC3"), {"ACT": 1, "ACTsq": 2 * mean})
    hc1 = combined_se(native(gpa, "colGPA", regressors, "HC1"), {"ACT": 1, "ACTsq": 2 * mean})
    detects(result, hc3, "level", {"ACT": mean})
    assert abs(hc3 - hc1) > 1e-4 * hc1


def test_a_clustered_models_marginal_effect_mde_follows_the_cluster_se_in_a_small_sample_estimand(wooldridge_data):
    panel = workers(wooldridge_data)
    columns = {"lwage": log_of("wage"), "expersq": {"kind": "power", "inputs": ["exper"], "params": {"power": 2}}}
    regressors = ["educ", "exper", "expersq", "union", "married"]
    model = {
        "outcome": "lwage",
        "regressors": regressors,
        "estimator": {"kind": "ols"},
        "se": "cluster",
        "clusterBy": "nr",
    }
    result = estimate(panel, model, focus="exper", small_sample=True, columns=columns)
    reference = native(panel, "lwage", regressors, "cluster", groups=panel["nr"].to_numpy())
    mean = panel["exper"].mean()
    detects(
        result,
        combined_se(reference, {"exper": 1, "expersq": 2 * mean}),
        "percent",
        {"exper": mean},
    )


@pytest.mark.parametrize("shift", [-50.0, 50.0])
def test_the_mde_reads_no_estimate(wage1, shift):
    # y + c·x moves x's estimate by c and leaves the residuals, so every SE stays and the mde can't change (rule 5).
    columns = {"expersq": {"kind": "power", "inputs": ["exper"], "params": {"power": 2}}}
    model = {"outcome": "wage", "regressors": ["educ", "exper", "expersq"], "estimator": {"kind": "ols"}, "se": "HC1"}
    before = estimate(wage1, model, focus="exper", small_sample=False, columns=columns)
    after = estimate(
        wage1.assign(wage=wage1.wage + shift * wage1.exper), model, focus="exper", small_sample=False, columns=columns
    )
    moved = [next(c["estimate"] for c in result["coefs"] if c["term"] == "exper") for result in (before, after)]
    assert moved[1] - moved[0] == pytest.approx(shift)
    mde = before["mde"]
    assert after["mde"] == mde | {key: pytest.approx(mde[key], rel=1e-12) for key in ("value", "se")}


def test_with_a_square_and_an_interaction_the_effect_is_at_both_means_and_names_each(wage1):
    frame = wage1.assign(educfem=wage1.educ * wage1.female, educsq=wage1.educ**2)
    built = [
        {"id": "r1", "name": "educfem", "kind": "interaction", "inputs": ["educ", "female"], "params": {}},
        {"id": "r2", "name": "educsq", "kind": "power", "inputs": ["educ"], "params": {"power": 2}},
    ]
    regressors = ["educ", "female", "educfem", "educsq"]
    result = estimate(
        frame,
        {"outcome": "wage", "regressors": regressors, "estimator": {"kind": "ols"}, "se": "HC1"},
        focus="educ",
        small_sample=False,
        recipes=built,
    )
    weights = {"educ": 1, "educfem": frame["female"].mean(), "educsq": 2 * frame["educ"].mean()}
    detects(
        result,
        combined_se(native(frame, "wage", regressors, "HC1"), weights),
        "level",
        {"educ": frame["educ"].mean(), "female": frame["female"].mean()},
    )


def test_an_interaction_with_a_term_built_from_x_enters_the_marginal_effect(wage1):
    # sqfem is educsq times female, so the derivative in educ holds 2·educ·female times its coefficient.
    frame = wage1.assign(educsq=wage1.educ**2, sqfem=wage1.educ**2 * wage1.female)
    built = [
        {"id": "r1", "name": "educsq", "kind": "power", "inputs": ["educ"], "params": {"power": 2}},
        {"id": "r2", "name": "sqfem", "kind": "interaction", "inputs": ["educsq", "female"], "params": {}},
    ]
    regressors = ["educ", "educsq", "female", "sqfem"]
    model = {"outcome": "wage", "regressors": regressors, "estimator": {"kind": "ols"}, "se": "HC1"}
    result = estimate(frame, model, focus="educ", small_sample=False, recipes=built)
    educ, female = frame["educ"].mean(), frame["female"].mean()
    weights = {"educ": 1, "educsq": 2 * educ, "sqfem": 2 * educ * female}
    detects(
        result,
        combined_se(native(frame, "wage", regressors, "HC1"), weights),
        "level",
        {"educ": educ, "female": female},
    )


def test_a_rescale_inside_an_interaction_carries_its_factor(wage1):
    frame = wage1.assign(educ10=wage1.educ * 10, e10fem=wage1.educ * 10 * wage1.female)
    built = [
        {"id": "r1", "name": "educ10", "kind": "rescale", "inputs": ["educ"], "params": {"factor": 10}},
        {"id": "r2", "name": "e10fem", "kind": "interaction", "inputs": ["educ10", "female"], "params": {}},
    ]
    regressors = ["educ", "female", "e10fem"]
    model = {"outcome": "wage", "regressors": regressors, "estimator": {"kind": "ols"}, "se": "HC1"}
    result = estimate(frame, model, focus="educ", small_sample=False, recipes=built)
    mean = frame["female"].mean()
    se = combined_se(native(frame, "wage", regressors, "HC1"), {"educ": 1, "e10fem": 10 * mean})
    detects(result, se, "level", {"female": mean})


def test_a_recipe_built_from_itself_is_refused(wage1):
    frame = wage1.assign(educfem=wage1.educ * wage1.female)
    columns = {"educfem": {"kind": "interaction", "inputs": ["educfem", "educ"], "params": {}}}
    model = {"outcome": "wage", "regressors": ["educ", "educfem"], "estimator": {"kind": "ols"}, "se": "HC1"}
    with pytest.raises(EngineError, match="built from educfem itself") as raised:
        estimate(frame, model, focus="educ", small_sample=False, columns=columns)
    assert raised.value.kind == "bad-request"


def small_scale(rows: int = 400) -> pd.DataFrame:
    """A logged outcome on a variable of interest in [1e-6, 5e-6]: its SE is so large that the percentage
    100(e^{m SE} - 1) is beyond what a float holds."""
    rng = np.random.default_rng(7)
    return pd.DataFrame(
        {"rate": rng.uniform(1e-6, 5e-6, rows), "z": rng.normal(size=rows), "lwage": rng.normal(size=rows)}
    )


def test_a_detectable_percentage_too_large_for_a_number_reads_in_log_points_of_the_outcome():
    frame = small_scale()
    model = {"outcome": "lwage", "regressors": ["rate", "z"], "estimator": {"kind": "ols"}, "se": "HC1"}
    result = estimate(frame, model, focus="rate", small_sample=False, columns={"lwage": log_of("wage")})
    reference = native(frame, "lwage", ["rate", "z"], "HC1")
    assert 2.8 * reference.bse["rate"] > np.log(np.finfo(float).max)
    detects(result, reference.bse["rate"], "level")
    # Told apart from an outcome in levels, whose unit is the same.
    assert result["mde"].get("percentTooLarge") is True
    assert "percentTooLarge" not in estimate(frame, model, focus="rate", small_sample=False)["mde"]
    assert "percentTooLarge" not in estimate(frame, model, focus="z", small_sample=False)["mde"]
    json.dumps(result, allow_nan=False)


def test_a_row_far_out_on_a_regressor_that_alone_fixes_its_slope_is_refused_naming_the_term_and_the_row():
    rng = np.random.default_rng(3)
    frame = pd.DataFrame({"income": rng.normal(60, 15, 40), "y": rng.normal(size=40)})
    frame.loc[7, "income"] = 9_999_999
    with pytest.raises(Exception) as raised:
        estimate(
            frame,
            {"outcome": "y", "regressors": ["income"], "estimator": {"kind": "ols"}, "se": "HC1"},
            focus="income",
            small_sample=False,
        )
    assert isinstance(raised.value, EngineError) and raised.value.kind == "bad-request", raised.value
    assert raised.value.message.startswith(
        "The model fits row 8 exactly (leverage 1): income can't be estimated from the other rows"
    )


@pytest.mark.parametrize("cell", [np.inf, -np.inf])
@pytest.mark.parametrize(
    ("rows", "named", "those"), [([3, 8], "rows 4 and 9", "those rows"), ([3], "row 4", "that row")]
)
def test_an_infinite_value_in_a_model_variable_is_refused_naming_the_column_and_its_rows(
    wage1, cell, rows, named, those
):
    frame = wage1.astype({"exper": float})
    frame.loc[rows, "exper"] = cell
    # Any exception, so a LinAlgError from the fit fails the assertion below rather than the test's run.
    with pytest.raises(Exception) as raised:
        estimate(frame, spec("HC1", ["educ", "exper"]), focus="educ", small_sample=False)
    assert isinstance(raised.value, EngineError) and raised.value.kind == "bad-request", raised.value
    assert raised.value.message.startswith(
        f"exper is infinite in {named}, which no estimator can use. Filter {those} out in Clean, or"
    )


def grouped(outcome: str) -> tuple[pd.DataFrame, list[str]]:
    """75 people in each of four regions beside the base one, and an outcome that never varies in two of them: a 0/1
    union with no member there, or a pay that is one figure in each."""
    rng = np.random.default_rng(3)
    region = np.repeat(np.arange(5), 75)
    frame = pd.DataFrame({name: (region == i) * 1.0 for i, name in enumerate(["", "south", "east", "west", "north"])})
    varies = {"union": (rng.random(375) < 0.4) * 1.0, "pay": rng.normal(20, 4, 375)}[outcome]
    fixed = {"union": (0, 0), "pay": (15.1, 18.3)}[outcome]
    frame["y"] = np.select([region == 1, region == 2], fixed, varies)
    return frame, ["south", "east", "west", "north"]


NO_VARIATION = "the outcome or some regressors don't vary enough to test all the slopes together"


@pytest.mark.parametrize("outcome", ["union", "pay"])
@pytest.mark.parametrize("se", ["HC0", "HC1", "HC2", "HC3"])
def test_an_overall_f_the_outcome_cant_give_is_left_out_and_the_model_still_estimates(outcome, se):
    frame, regions = grouped(outcome)
    model = {"outcome": "y", "regressors": regions, "se": se}
    result = estimate(frame, model, focus="west", small_sample=False)
    assert result["f"].keys() == {"kind", "unavailable"}
    assert result["f"]["kind"] == "too-little-variation"
    assert result["f"]["unavailable"].startswith(f"There is no overall F under {se} SEs: {NO_VARIATION}")
    reference = native(frame, "y", regions, se)
    for name, coef in coefs(result).items():
        close([coef["estimate"], coef["se"]], [reference.params[term(name)], reference.bse[term(name)]])
    close(result["r2"], reference.rsquared)
    json.dumps(result, allow_nan=False)


@pytest.mark.parametrize("outcome", ["union", "pay"])
def test_a_small_classical_model_keeps_its_f_when_only_its_hc3_columns_cant_be_given(outcome):
    frame, regions = grouped(outcome)
    small = frame[frame.index % 75 < 40]
    model = {"outcome": "y", "regressors": regions, "se": "classical"}
    f = estimate(small, model, focus="west", small_sample=True)["f"]
    reference = native(small, "y", regions, "classical")
    close([f["stat"], f["p"], f["classical"]["statistic"]], [reference.fvalue, reference.f_pvalue, reference.fvalue])
    assert f["hc3"].keys() == {"kind", "unavailable"} and f["hc3"]["kind"] == "too-little-variation"
    assert f["hc3"]["unavailable"].startswith(f"There is no overall F under HC3 SEs: {NO_VARIATION}")
    # Under HC1 the model's own F fails too, which says why once.
    assert estimate(small, model | {"se": "HC1"}, focus="west", small_sample=True)["f"].keys() == {
        "kind",
        "unavailable",
    }


def test_an_overall_f_the_clusters_cant_give_is_left_out_and_the_model_still_estimates(wooldridge_data):
    """Three dummies that are 1 for the same two workers have two workers' scores between them."""
    panel = wooldridge_data("wagepan")
    two = panel.nr.isin(panel.nr.unique()[:2])
    events = {f"two{year}": (two & (panel.year == year)).astype(int) for year in (1985, 1986, 1987)}
    model = spec("cluster", [*events], clusterBy="nr")
    result = estimate(panel.assign(**events), model, focus="two1985", small_sample=False)
    assert result["f"] == {
        "kind": "too-few-clusters",
        "unavailable": "There is no overall F under clustered SEs: some regressors vary in too few of the clusters for "
        "all the slopes to be tested together, as when a dummy is 1 for one cluster only, several are 1 for the "
        "same few, or there are hardly more clusters than terms and one is a single row.",
    }
    reference = native(panel.assign(**events), "lwage", [*events], "cluster", groups=panel.nr.to_numpy())
    for name, coef in coefs(result).items():
        close([coef["estimate"], coef["se"]], [reference.params[term(name)], reference.bse[term(name)]])


@pytest.mark.parametrize("ratio", [1, 1e6, 1e7, 1e8])
@pytest.mark.parametrize("spread", [0, 2], ids=["the base group", "a dummy's group"])
@pytest.mark.parametrize("se", ["HC1", "HC3"])
def test_the_f_is_exact_when_one_groups_outcome_varies_far_more_than_anothers(se, spread, ratio):
    """With a dummy per group the Wald F has a closed form: the group means about their precision-weighted mean."""
    rng = np.random.default_rng(4)
    group = np.repeat(np.arange(4), 75)
    frame = pd.DataFrame({f"g{i}": (group == i) * 1.0 for i in (1, 2, 3)})
    frame["y"] = 0.5 * group + rng.normal(size=300) * np.where(group == spread, ratio, 1)
    model = {"outcome": "y", "regressors": ["g1", "g2", "g3"], "se": se}
    result = estimate(frame, model, focus="g1", small_sample=False)
    means = frame.y.groupby(group).mean()
    correction = 300 / 296 if se == "HC1" else (75 / 74) ** 2
    precision = 1 / (frame.y.groupby(group).var(ddof=0) / 75 * correction)
    f = (precision * (means - (precision * means).sum() / precision.sum()) ** 2).sum() / 3
    assert "stat" in result["f"], result["f"]
    # The means themselves are known to about the ratio times a double's precision.
    assert result["f"]["stat"] == pytest.approx(f, rel=1e-6)
    assert result["f"]["p"] == pytest.approx(stats.f.sf(f, 3, 296), rel=1e-6)
