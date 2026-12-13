import json

import numpy as np
import pandas as pd
import pytest
import statsmodels.formula.api as smf
import wooldridge
from reference import EXAMPLE_76, close, example76, native, printed
from scipy import stats
from statsmodels.graphics.gofplots import ProbPlot
from statsmodels.stats.diagnostic import het_breuschpagan, linear_reset
from statsmodels.stats.outliers_influence import variance_inflation_factor
from statsmodels.stats.stattools import jarque_bera

from ceteris_engine.regression.diagnose import diagnose, diagnostic_test

HPRICE = ["lotsize", "sqrft", "bdrms"]


@pytest.fixture
def wage(wage1):
    return example76(wage1)


def spec(se: str = "HC1", **extra) -> dict:
    return {"outcome": "lwage", "regressors": EXAMPLE_76, "se": se, **extra}


@pytest.mark.parametrize("se", ["classical", "HC1"])
def test_reset_matches_native_statsmodels_under_the_models_se_type_with_the_classical_f_beside_it(wage, se):
    result = diagnostic_test(wage, spec(se), "reset")
    classical = native(wage, "lwage", EXAMPLE_76, "classical")
    model = linear_reset(
        classical, power=3, test_type="fitted", use_f=True, cov_type="nonrobust" if se == "classical" else se
    )
    plain = linear_reset(classical, power=3, test_type="fitted", use_f=True)
    assert result["test"] == "reset"
    assert result["df"] == [2, 515]
    close(result["statistic"], float(np.squeeze(model.fvalue)))
    close(result["p"], float(model.pvalue))
    close(result["classical"]["statistic"], float(np.squeeze(plain.fvalue)))
    close(result["classical"]["p"], float(plain.pvalue))


def test_reset_under_cluster_ses_is_the_cluster_robust_f_on_the_powers_of_the_fitted_values():
    panel = wooldridge.data("wagepan")
    regressors = ["educ", "exper", "union"]
    model = {"outcome": "lwage", "regressors": regressors, "se": "cluster", "clusterBy": "nr"}
    result = diagnostic_test(panel, model, "reset")
    augmented = panel.assign(yhat=native(panel, "lwage", regressors, "classical").fittedvalues)
    fit = native(
        augmented, "lwage", [*regressors, "I(yhat**2)", "I(yhat**3)"], "cluster", groups=panel["nr"].to_numpy()
    )
    reference = fit.f_test("I(yhat ** 2) = 0, I(yhat ** 3) = 0")
    assert result["df"] == [2, 544]
    close(result["statistic"], float(np.squeeze(reference.fvalue)))
    close(result["p"], float(reference.pvalue))


def test_breusch_pagan_matches_native_statsmodels_and_wooldridge_example_84():
    house = wooldridge.data("hprice1")
    result = diagnostic_test(house, {"outcome": "price", "regressors": HPRICE, "se": "HC1"}, "breuschPagan")
    fit = native(house, "price", HPRICE, "classical")
    lm, p, _, _ = het_breuschpagan(fit.resid, fit.model.exog)
    close(result["statistic"], lm)
    close(result["p"], p)
    assert result["df"] == [3]
    printed(result["statistic"], "14.09")
    printed(result["p"], ".0028")


def test_whites_special_form_matches_its_auxiliary_regression_and_wooldridge_example_85():
    house = wooldridge.data("hprice1")
    logs = ["llotsize", "lsqrft", "bdrms"]
    result = diagnostic_test(house, {"outcome": "lprice", "regressors": logs, "se": "HC1"}, "white")
    fit = native(house, "lprice", logs, "classical")
    auxiliary = smf.ols("u2 ~ yhat + I(yhat**2)", pd.DataFrame({"u2": fit.resid**2, "yhat": fit.fittedvalues})).fit()
    lm = len(house) * auxiliary.rsquared
    close(result["statistic"], lm)
    close(result["p"], stats.chi2.sf(lm, 2))
    assert result["df"] == [2]
    printed(result["statistic"], "3.45")
    printed(result["p"], ".178")


def test_jarque_bera_matches_native_statsmodels(wage):
    result = diagnostic_test(wage, spec(), "jarqueBera")
    statistic, p, _, _ = jarque_bera(native(wage, "lwage", EXAMPLE_76, "classical").resid)
    close(result["statistic"], statistic)
    close(result["p"], p)
    assert result["df"] == [2]


def test_a_heteroskedasticity_rejection_reads_handled_only_when_the_model_uses_robust_ses():
    house = wooldridge.data("hprice1")
    robust = diagnostic_test(house, {"outcome": "price", "regressors": HPRICE, "se": "HC1"}, "breuschPagan")
    classical = diagnostic_test(house, {"outcome": "price", "regressors": HPRICE, "se": "classical"}, "breuschPagan")
    assert robust["reading"].startswith("Breusch-Pagan rejects at the 5 percent level")
    assert "Handled by robust SEs" in robust["reading"]
    assert "Handled" not in classical["reading"]
    assert "classical SEs assume a constant variance" in classical["reading"]
    assert (robust["statistic"], robust["p"]) == (classical["statistic"], classical["p"])


def test_a_pass_reads_no_evidence_never_confirmed_and_a_small_sample_pass_means_little():
    rng = np.random.default_rng(7)
    x = rng.normal(size=60)
    frame = pd.DataFrame({"y": 1 + 2 * x + rng.normal(size=60), "x": x})
    result = diagnostic_test(frame, {"outcome": "y", "regressors": ["x"], "se": "HC1"}, "breuschPagan")
    assert result["p"] >= 0.05
    assert "no evidence" in result["reading"]
    assert "a pass means little" in result["reading"]
    assert "confirm" not in result["reading"]


def test_a_rejection_in_a_huge_sample_warns_that_the_departure_may_be_too_small_to_matter():
    rng = np.random.default_rng(7)
    x = rng.normal(size=20_000)
    frame = pd.DataFrame({"y": 1 + x + rng.normal(size=20_000) * np.exp(0.05 * x), "x": x})
    result = diagnostic_test(frame, {"outcome": "y", "regressors": ["x"], "se": "HC1"}, "breuschPagan")
    assert result["p"] < 0.05
    assert "With 20,000 rows, tests reject departures too small to matter" in result["reading"]


def test_jarque_bera_says_inference_relies_on_asymptotics_with_robust_ses(wage):
    assert "relies on asymptotics, not normality" in diagnostic_test(wage, spec("HC1"), "jarqueBera")["reading"]


def test_diagnose_gives_check_the_plots_and_vifs_of_native_statsmodels(wage):
    frame = wage.copy()
    frame.loc[3, "educ"] = np.nan
    result = diagnose(frame, spec(excludeRows=[7]))
    used = frame.drop(index=[3, 7])
    fit = native(used, "lwage", EXAMPLE_76, "classical")
    influence = fit.get_influence()
    qq = ProbPlot(influence.resid_studentized_internal)
    assert result["rows"] == used.index.tolist()
    close(result["fitted"], fit.fittedvalues.tolist())
    close(result["residuals"], fit.resid.tolist())
    close(result["leverage"], influence.hat_matrix_diag.tolist())
    close(result["cooks"], influence.cooks_distance[0].tolist())
    close(result["qq"]["theoretical"], qq.theoretical_quantiles.tolist())
    close(result["qq"]["sample"], qq.sample_quantiles.tolist())
    exog = fit.model.exog
    assert [vif["term"] for vif in result["vif"]] == EXAMPLE_76
    close(
        [vif["value"] for vif in result["vif"]], [variance_inflation_factor(exog, i) for i in range(1, exog.shape[1])]
    )
    json.dumps(result, allow_nan=False)


def test_a_row_that_fits_itself_exactly_has_no_cooks_distance_or_qq_point(wage):
    frame = wage.assign(only=0.0)
    frame.loc[5, "only"] = 1.0
    result = diagnose(frame, {"outcome": "lwage", "regressors": ["educ", "only"], "se": "HC1"})
    assert result["cooks"][5] is None
    assert sum(cook is None for cook in result["cooks"]) == 1
    assert len(result["qq"]["sample"]) == 525
    json.dumps(result, allow_nan=False)
