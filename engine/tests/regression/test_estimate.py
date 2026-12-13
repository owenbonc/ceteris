import json

import numpy as np
import pytest
import wooldridge
from reference import EXAMPLE_76, SE_TYPES, close, example76, native, printed, term
from scipy import stats

from ceteris_engine import EngineError
from ceteris_engine.regression.estimate import estimate

# Equation (7.11) as printed: coefficient and classical SE. n = 526, R-squared .461.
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


def test_cluster_robust_ses_match_native_statsmodels():
    panel = wooldridge.data("wagepan")
    regressors = ["educ", "exper", "expersq", "union", "married", "black", "hisp"]
    model = {"outcome": "lwage", "regressors": regressors, "se": "cluster", "clusterBy": "nr"}
    result = estimate(panel, model, focus="union", small_sample=False)
    reference = native(panel, "lwage", regressors, "cluster", groups=panel["nr"].to_numpy())
    assert result["clusterBy"] == "nr"
    for name, coef in coefs(result).items():
        close(coef["se"], reference.bse[term(name)])
        close(coef["t"], reference.tvalues[term(name)])
        close(coef["p"], reference.pvalues[term(name)])
        close(coef["ci"], reference.conf_int().loc[term(name)].tolist())
    close(result["f"]["stat"], reference.fvalue)
    close(result["f"]["p"], reference.f_pvalue)


def test_under_250_rows_every_number_carries_the_hc3_column_and_the_mde_follows_it():
    gpa = wooldridge.data("gpa1")
    regressors = ["hsGPA", "ACT", "skipped", "PC"]
    result = estimate(gpa, {"outcome": "colGPA", "regressors": regressors, "se": "HC1"}, focus="PC", small_sample=False)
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


def test_a_small_sample_estimand_keeps_the_hc3_column_on_a_large_model(wage):
    result = estimate(wage, spec("HC1"), focus="marrfem", small_sample=True)
    hc3 = native(wage, "lwage", EXAMPLE_76, "HC3")
    close(coefs(result)["marrfem"]["hc3"]["se"], hc3.bse["marrfem"])
    close(result["mde"], 2.8 * hc3.bse["marrfem"])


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
    assert "The intercept, marrmale, marrfem, singfem and singmale are perfectly collinear" in raised.value.message


def test_a_variable_with_no_variation_left_is_collinear_with_the_intercept(wage):
    men = wage[wage.female == 0]
    with pytest.raises(EngineError) as raised:
        estimate(men, spec("HC1", ["educ", "female"]), focus="educ", small_sample=False)
    assert raised.value.fields["terms"] == ["const", "female"]


def test_hc3_refuses_a_row_that_fits_itself_exactly_while_hc1_estimates_it(wage):
    frame = wage.assign(only=0.0)
    frame.loc[5, "only"] = 1.0
    model = spec("HC1", ["educ", "only"])
    assert estimate(frame, model, focus="educ", small_sample=False)["n"] == 526
    with pytest.raises(EngineError, match="HC2 and HC3 standard errors are undefined") as raised:
        estimate(frame, model, focus="educ", small_sample=True)
    assert raised.value.kind == "bad-request"


def test_a_focus_outside_the_model_is_refused(wage):
    with pytest.raises(EngineError) as raised:
        estimate(wage, spec(), focus="female", small_sample=False)
    assert raised.value.kind == "bad-request"
