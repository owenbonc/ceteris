import json

import numpy as np
import pytest
from reference import EXAMPLE_76, PANEL, SE_TYPES, close, example76, native, printed, term, workers
from scipy import stats

from ceteris_engine import EngineError
from ceteris_engine.regression.estimate import estimate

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
    return {"outcome": "lwage", "regressors": regressors, "se": se, **extra}


def coefs(result: dict) -> dict:
    return {coef["term"]: coef for coef in result["coefs"]}


def test_example_76_matches_the_books_coefficients_and_classical_ses(wage):
    result = estimate(wage, spec("classical"), focus="marrfem", small_sample=False)
    assert result["n"] == 526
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
    close(result["mde"], 2.8 * reference.bse["marrfem"])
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
    model = {"outcome": "lwage", "regressors": regressors, "se": "cluster", "clusterBy": "nr"}
    result = estimate(panel, model, focus="union", small_sample=False)
    reference = native(panel, "lwage", regressors, "cluster", groups=panel["nr"].to_numpy())
    classical = native(panel, "lwage", regressors, "classical")
    assert (result["clusterBy"], result["df"]) == ("nr", 544)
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
    result = estimate(gpa, {"outcome": "colGPA", "regressors": regressors, "se": "HC1"}, focus="PC", small_sample=True)
    hc3 = native(gpa, "colGPA", regressors, "HC3")
    assert result["n"] == 141
    for name, coef in coefs(result).items():
        close(coef["hc3"]["se"], hc3.bse[term(name)])
        close(coef["hc3"]["t"], hc3.tvalues[term(name)])
        close(coef["hc3"]["p"], hc3.pvalues[term(name)])
        close(coef["hc3"]["ci"], hc3.conf_int().loc[term(name)].tolist())
    close(result["f"]["hc3"]["statistic"], hc3.fvalue)
    close(result["f"]["hc3"]["p"], hc3.f_pvalue)
    close(result["mde"], 2.8 * hc3.bse["PC"])


def test_a_model_under_250_rows_in_an_estimand_that_isnt_small_sample_reads_under_its_own_se(wooldridge_data):
    # A robustness row under 250 rows never switches the rule on (5.8), so it reads like the main row (rule 10).
    gpa = wooldridge_data("gpa1")
    regressors = ["ACT", "skipped", "PC"]
    result = estimate(
        gpa, {"outcome": "colGPA", "regressors": regressors, "se": "classical"}, focus="PC", small_sample=False
    )
    classical = native(gpa, "colGPA", regressors, "classical")
    assert result["n"] == 141
    assert "hc3" not in result["f"]
    for name, coef in coefs(result).items():
        assert "hc3" not in coef
        assert coef["conclusion"] == {"significant": bool(classical.pvalues[term(name)] < 0.05), "borderline": False}
    close(result["mde"], 2.8 * classical.bse["PC"])


def test_a_small_sample_estimand_keeps_the_hc3_column_on_a_large_model(wage):
    result = estimate(wage, spec("HC1"), focus="marrfem", small_sample=True)
    hc3 = native(wage, "lwage", EXAMPLE_76, "HC3")
    close(coefs(result)["marrfem"]["hc3"]["se"], hc3.bse["marrfem"])
    close(result["mde"], 2.8 * hc3.bse["marrfem"])


def test_a_clustered_model_in_a_small_sample_estimand_has_no_hc3_column_and_its_mde_follows_the_cluster_se(
    wooldridge_data,
):
    panel = workers(wooldridge_data)
    model = {"outcome": "lwage", "regressors": PANEL, "se": "cluster", "clusterBy": "nr"}
    result = estimate(panel, model, focus="educ", small_sample=True)
    reference = native(panel, "lwage", PANEL, "cluster", groups=panel["nr"].to_numpy())
    assert (result["n"], result["df"]) == (240, 29)
    for name, coef in coefs(result).items():
        assert "hc3" not in coef
        close(coef["se"], reference.bse[term(name)])
        close(coef["p"], reference.pvalues[term(name)])
    assert "hc3" not in result["f"]
    close(result["f"]["stat"], reference.fvalue)
    close(result["mde"], 2.8 * reference.bse["educ"])


def test_an_unclustered_model_in_the_same_small_sample_estimand_keeps_the_hc3_column_and_its_mde(wooldridge_data):
    panel = workers(wooldridge_data)
    result = estimate(panel, {"outcome": "lwage", "regressors": PANEL, "se": "HC1"}, focus="educ", small_sample=True)
    hc3 = native(panel, "lwage", PANEL, "HC3")
    for name, coef in coefs(result).items():
        close(coef["hc3"]["se"], hc3.bse[term(name)])
        close(coef["hc3"]["p"], hc3.pvalues[term(name)])
    close(result["f"]["hc3"]["statistic"], hc3.fvalue)
    close(result["mde"], 2.8 * hc3.bse["educ"])


def test_each_coefficient_carries_its_conclusion_from_its_own_p_in_a_large_estimand(wage):
    result = estimate(wage, spec("HC1"), focus="marrfem", small_sample=False)
    reference = native(wage, "lwage", EXAMPLE_76, "HC1")
    for name, coef in coefs(result).items():
        assert coef["conclusion"] == {"significant": bool(reference.pvalues[term(name)] < 0.05), "borderline": False}


def test_in_a_small_sample_estimand_each_conclusion_follows_hc3_and_is_borderline_where_ses_disagree(wooldridge_data):
    gpa = wooldridge_data("gpa1")
    regressors = ["ACT", "skipped", "PC"]
    result = estimate(
        gpa, {"outcome": "colGPA", "regressors": regressors, "se": "classical"}, focus="PC", small_sample=True
    )
    classical, hc3 = (native(gpa, "colGPA", regressors, se) for se in ("classical", "HC3"))
    # PC: p .046 under classical SEs and .059 under HC3, so it is borderline and not significant.
    assert coefs(result)["PC"]["conclusion"] == {"significant": False, "borderline": True}
    for name, coef in coefs(result).items():
        significant = bool(hc3.pvalues[term(name)] < 0.05)
        borderline = bool(classical.pvalues[term(name)] < 0.05) != significant
        assert coef["conclusion"] == {"significant": significant, "borderline": borderline}


def test_a_clustered_conclusion_follows_its_cluster_p_even_in_a_small_sample_estimand(wooldridge_data):
    panel = workers(wooldridge_data)
    model = {"outcome": "lwage", "regressors": PANEL, "se": "cluster", "clusterBy": "nr"}
    result = estimate(panel, model, focus="educ", small_sample=True)
    reference = native(panel, "lwage", PANEL, "cluster", groups=panel["nr"].to_numpy())
    # educ: HC3 would reject (p .009), the cluster-robust SE doesn't (p .183).
    assert coefs(result)["educ"]["conclusion"] == {"significant": False, "borderline": False}
    for name, coef in coefs(result).items():
        assert coef["conclusion"] == {"significant": bool(reference.pvalues[term(name)] < 0.05), "borderline": False}


def test_rows_missing_a_variable_are_counted_and_left_out_and_excluded_rows_are_not_counted(wage):
    frame = wage.copy()
    frame.loc[[0, 1, 2], "educ"] = np.nan
    frame.loc[[2, 3], "tenure"] = np.nan
    result = estimate(frame, spec("HC1", excludeRows=[10, 11, 2]), focus="marrfem", small_sample=False)
    assert result["rowsLost"] == dict.fromkeys(["lwage", *EXAMPLE_76], 0) | {"educ": 2, "tenure": 1}
    assert result["n"] == 526 - 6
    reference = native(frame.drop(index=[0, 1, 2, 3, 10, 11]), "lwage", EXAMPLE_76, "HC1")
    close(coefs(result)["educ"]["se"], reference.bse["educ"])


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
        "The model fits row 5 exactly (leverage 1): only can't be estimated from the other rows"
    )
    assert "Combine the category with another, leave the term out, or filter the row out." in raised.value.message


def test_rows_that_alone_identify_terms_are_named_by_their_positions_in_the_original_file(wage):
    frame = wage.assign(first=0.0, last=1.0)
    frame.loc[5, "first"] = 1.0
    frame.loc[9, "last"] = 0.0
    with pytest.raises(EngineError) as raised:
        estimate(frame.drop(index=[0, 1]), spec("HC1", ["educ", "first", "last"]), focus="educ", small_sample=False)
    assert raised.value.message.startswith(
        "The model fits rows 5 and 9 exactly (leverage 1): first and last can't be estimated from the other rows"
    )


def test_cluster_robust_ses_with_no_more_clusters_than_slopes_are_refused_with_both_counts(wage):
    model = spec("cluster", clusterBy="female")
    with pytest.raises(EngineError) as raised:
        estimate(wage, model, focus="marrfem", small_sample=False)
    assert raised.value.kind == "bad-request"
    assert raised.value.message.startswith(
        "Cluster-robust SEs need more clusters than slopes: female has 2 here and the model has 8."
    )


@pytest.mark.parametrize("restated", ["lwage", "lwage100"])
def test_a_regressor_that_restates_the_outcome_is_refused(wage, restated):
    frame = wage.assign(lwage100=wage.lwage * 100)
    with pytest.raises(EngineError, match="The regressors fit lwage exactly") as raised:
        estimate(frame, spec("HC1", ["educ", restated]), focus="educ", small_sample=False)
    assert raised.value.kind == "bad-request"


def test_a_constant_outcome_is_refused(wage):
    model = {"outcome": "one", "regressors": ["educ"], "se": "HC1"}
    with pytest.raises(EngineError, match="The outcome, one, takes one value in every row the model uses") as raised:
        estimate(wage.assign(one=1.0), model, focus="educ", small_sample=False)
    assert raised.value.kind == "bad-request"


def test_a_focus_outside_the_model_is_refused(wage):
    with pytest.raises(EngineError) as raised:
        estimate(wage, spec(), focus="female", small_sample=False)
    assert raised.value.kind == "bad-request"
