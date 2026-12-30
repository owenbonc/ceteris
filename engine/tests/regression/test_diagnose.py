import json

import numpy as np
import pandas as pd
import pytest
import statsmodels.formula.api as smf
from reference import EXAMPLE_76, SE_TYPES, close, example76, native, printed, workers
from scipy import stats
from statsmodels.graphics.gofplots import ProbPlot
from statsmodels.stats.diagnostic import het_breuschpagan, linear_reset
from statsmodels.stats.outliers_influence import variance_inflation_factor
from statsmodels.stats.stattools import jarque_bera

from ceteris_engine import EngineError
from ceteris_engine.regression import added_terms
from ceteris_engine.regression.added_terms import white_regressors, with_powers
from ceteris_engine.regression.diagnose import diagnose, diagnostic_test
from ceteris_engine.regression.least_squares import LEFT, ols

HPRICE = ["lotsize", "sqrft", "bdrms"]


@pytest.fixture
def wage(wage1):
    return example76(wage1)


def spec(se: str = "HC1", **extra) -> dict:
    return {"outcome": "lwage", "regressors": EXAMPLE_76, "estimator": {"kind": "ols"}, "se": se, **extra}


@pytest.mark.parametrize("se", SE_TYPES)
def test_reset_matches_native_statsmodels_under_the_models_se_type_with_the_classical_f_beside_it(wage, se):
    result = diagnostic_test(wage, spec(se), "reset", small_sample=False)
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
    assert result["classical"]["df"] == [2, 515]
    assert "hc3" not in result
    assert result["conclusion"] == {"significant": bool(model.pvalue < 0.05), "borderline": False}


def test_a_small_sample_reset_carries_hc3_and_its_reading_follows_it(wooldridge_data):
    gpa = wooldridge_data("gpa1")
    result = diagnostic_test(
        gpa,
        {"outcome": "colGPA", "regressors": ["ACT", "alcohol"], "estimator": {"kind": "ols"}, "se": "HC1"},
        "reset",
        small_sample=True,
    )
    yhat = native(gpa, "colGPA", ["ACT", "alcohol"], "classical").fittedvalues
    # Fitted values this alike make raw powers nearly collinear, which linear_reset can't resolve to 1e-8.
    augmented = gpa.assign(z=(yhat - yhat.mean()) / yhat.std())
    fit = native(augmented, "colGPA", ["ACT", "alcohol", "I(z**2)", "I(z**3)"], "HC3")
    hc3 = fit.f_test("I(z ** 2) = 0, I(z ** 3) = 0")
    close(result["hc3"]["statistic"], float(np.squeeze(hc3.fvalue)))
    close(result["hc3"]["p"], float(hc3.pvalue))
    assert result["p"] < 0.05 <= result["hc3"]["p"]
    assert result["conclusion"] == {"significant": False, "borderline": True}
    assert result["reading"].startswith("RESET doesn't reject at the 5 percent level")
    assert "Borderline: HC1 and HC3 disagree at the 5 percent level" in result["reading"]


def test_a_small_sample_flag_gives_reset_its_hc3_column_on_a_large_model(wage):
    result = diagnostic_test(wage, spec(), "reset", small_sample=True)
    hc3 = linear_reset(
        native(wage, "lwage", EXAMPLE_76, "classical"), power=3, test_type="fitted", use_f=True, cov_type="HC3"
    )
    close(result["hc3"]["statistic"], float(np.squeeze(hc3.fvalue)))


@pytest.mark.parametrize("scale", [1e-9, 1e-6, 1e6])
@pytest.mark.parametrize("se", ["classical", "HC1"])
def test_reset_never_moves_with_a_regressors_units(wage, se, scale):
    raw, rescaled = (
        diagnostic_test(frame, spec(se), "reset", small_sample=True)
        for frame in (wage, wage.assign(educ=wage.educ * scale))
    )
    for one, other in ((raw, rescaled), (raw["hc3"], rescaled["hc3"]), (raw["classical"], rescaled["classical"])):
        close([other["statistic"], other["p"]], [one["statistic"], one["p"]])


def test_reset_under_cluster_ses_is_the_cluster_robust_f_on_the_powers_of_the_fitted_values(wooldridge_data):
    panel = wooldridge_data("wagepan")
    regressors = ["educ", "exper", "union"]
    model = {
        "outcome": "lwage",
        "regressors": regressors,
        "estimator": {"kind": "ols"},
        "se": "cluster",
        "clusterBy": "nr",
    }
    result = diagnostic_test(panel, model, "reset", small_sample=False)
    augmented = panel.assign(yhat=native(panel, "lwage", regressors, "classical").fittedvalues)
    fit = native(
        augmented, "lwage", [*regressors, "I(yhat**2)", "I(yhat**3)"], "cluster", groups=panel["nr"].to_numpy()
    )
    reference = fit.f_test("I(yhat ** 2) = 0, I(yhat ** 3) = 0")
    # 545 men over 8 years, less 4 coefficients and the 2 powers, for the classical F.
    assert (result["df"], result["classical"]["df"]) == ([2, 544], [2, 4354])
    close(result["statistic"], float(np.squeeze(reference.fvalue)))
    close(result["p"], float(reference.pvalue))


def test_a_reset_two_clusters_cannot_give_is_refused(wage):
    model = {"outcome": "lwage", "regressors": ["educ"], "estimator": {"kind": "ols"}, "se": "cluster"}
    with pytest.raises(EngineError, match="only with more than 2 clusters, and the model has 2") as raised:
        diagnostic_test(wage, model | {"clusterBy": "female"}, "reset", small_sample=False)
    assert raised.value.kind == "no-test"


def test_a_reset_whose_powers_vary_in_two_of_four_clusters_is_refused():
    rng = np.random.default_rng(1)
    firm = np.arange(200) % 4
    x = np.where(firm < 2, rng.normal(size=200), 0)
    frame = pd.DataFrame({"y": x + rng.normal(size=200), "x": x, "c": firm == 2, "d": firm == 3, "firm": firm})
    model = {"outcome": "y", "regressors": ["x", "c", "d"], "se": "cluster", "clusterBy": "firm"}
    with pytest.raises(EngineError, match="The square and cube of the fitted values vary in too few") as raised:
        diagnostic_test(frame.astype(float), model, "reset", small_sample=False)
    assert raised.value.kind == "no-test"


def test_in_a_small_sample_estimand_a_clustered_reset_follows_its_cluster_f_with_no_hc3_column(wooldridge_data):
    panel = workers(wooldridge_data)
    regressors = ["educ", "exper", "union"]
    model = {
        "outcome": "lwage",
        "regressors": regressors,
        "estimator": {"kind": "ols"},
        "se": "cluster",
        "clusterBy": "nr",
    }
    result = diagnostic_test(panel, model, "reset", small_sample=True)
    yhat = native(panel, "lwage", regressors, "classical").fittedvalues
    augmented = panel.assign(z=(yhat - yhat.mean()) / yhat.std())
    reference, hc3 = (
        native(augmented, "lwage", [*regressors, "I(z**2)", "I(z**3)"], se, groups=panel["nr"].to_numpy()).f_test(
            "I(z ** 2) = 0, I(z ** 3) = 0"
        )
        for se in ("cluster", "HC3")
    )
    assert reference.pvalue < 0.05 <= hc3.pvalue
    assert result["df"] == [2, 29]
    close(result["statistic"], float(np.squeeze(reference.fvalue)))
    close(result["p"], float(reference.pvalue))
    assert "hc3" not in result
    assert result["reading"].startswith("RESET rejects at the 5 percent level")
    assert "HC3" not in result["reading"]


def region_dummies(rows: int = 200, seed: int = 0) -> pd.DataFrame:
    """Three of a four-level category's dummies, a regressor that varies, and an outcome that depends on both."""
    rng = np.random.default_rng(seed)
    region = np.arange(rows) % 4
    frame = pd.DataFrame({f"d{i}": (region == i) * 1.0 for i in (1, 2, 3)} | {"x": rng.normal(size=rows)})
    return frame.assign(y=0.5 * region + frame.x + rng.normal(size=rows), firm=np.arange(rows) // 5)


ADDS = "RESET adds the square and cube of the fitted values to the model and tests the two together. Here "
NEITHER = (
    f"{ADDS}neither adds anything new, as when the fitted values take too few different values because the model has "
    "only one category's dummies. That isn't a fault in the model."
)


def refusal(frame: pd.DataFrame, regressors: list[str], se: str = "HC1", *, small_sample: bool = False) -> str:
    """The reason RESET gives in place of its F."""
    model = {"outcome": "y", "regressors": regressors, "se": se} | ({"clusterBy": "firm"} if se == "cluster" else {})
    with pytest.raises(EngineError) as raised:
        diagnostic_test(frame, model, "reset", small_sample=small_sample)
    assert raised.value.kind == "no-test"
    return raised.value.message


@pytest.mark.parametrize("se", [*SE_TYPES, "cluster"])
@pytest.mark.parametrize("small_sample", [False, True])
def test_reset_of_one_categorys_dummies_says_its_powers_add_nothing(wage1, se, small_sample):
    """The fitted values take one value a group, so their square and cube are sums of the dummies."""
    assert refusal(region_dummies(), ["d1", "d2", "d3"], se, small_sample=small_sample) == NEITHER
    women = wage1.assign(y=wage1.wage, firm=np.arange(len(wage1)) // 4)
    assert refusal(women, ["female"], se, small_sample=small_sample) == NEITHER


def test_reset_of_a_model_whose_fitted_values_are_all_the_same_says_its_powers_add_nothing():
    frame = pd.DataFrame({"x": np.tile([0.0, 0.0, 1.0, 1.0], 20), "y": np.tile([0.1, 0.7, 0.1, 0.7], 20)})
    assert refusal(frame, ["x"]) == NEITHER


def test_powers_the_rows_leave_no_room_for_are_never_judged_again_with_the_fits_rounding_taken_out(monkeypatch):
    """A raw year and its square over three years take three rows, as many as the model has columns. Taking the
    rounding out costs seconds on a million rows and can't change what the rows say."""
    rng, judged = np.random.default_rng(1), []
    year = np.arange(90) % 3 + 2010.0
    frame = pd.DataFrame({"year": year, "year2": year**2, "y": year + rng.normal(size=90)})
    clear_powers = added_terms.clear_powers
    monkeypatch.setattr(added_terms, "clear_powers", lambda *given: judged.append(given) or clear_powers(*given))
    assert refusal(frame, ["year", "year2"]) == NEITHER
    assert len(judged) == 1 and judged[0][0].drift > LEFT * np.finfo(float).eps


def test_reset_is_refused_when_only_one_of_its_powers_adds_anything():
    """x takes three values, so a square of the fitted values fits any curve through them and a cube adds nothing."""
    rng = np.random.default_rng(1)
    x = np.arange(90) % 3.0
    frame = pd.DataFrame({"x": x, "y": x**2 + rng.normal(size=90)})
    assert refusal(frame, ["x"]) == (
        f"{ADDS}only one of them adds anything new, as when the fitted values take too few different values for both "
        "because the only regressor takes three. That isn't a fault in the model."
    )


@pytest.mark.parametrize("se", SE_TYPES)
def test_reset_answers_a_categorys_dummies_beside_a_regressor_that_varies(se):
    frame = region_dummies()
    regressors = ["d1", "d2", "d3", "x"]
    result = diagnostic_test(frame, {"outcome": "y", "regressors": regressors, "se": se}, "reset", small_sample=True)
    yhat = native(frame, "y", regressors, "classical").fittedvalues
    augmented = frame.assign(z=(yhat - yhat.mean()) / yhat.std())
    for found, type_ in ((result, se), (result["classical"], "classical"), (result["hc3"], "HC3")):
        fit = native(augmented, "y", [*regressors, "I(z**2)", "I(z**3)"], type_)
        reference = fit.f_test("I(z ** 2) = 0, I(z ** 3) = 0")
        close([found["statistic"], found["p"]], [float(np.squeeze(reference.fvalue)), float(reference.pvalue)])


@pytest.mark.parametrize("se", ["classical", "HC1", "HC3"])
def test_a_reset_whose_powers_one_row_decides_names_the_hc3_ses_it_lacks(se):
    """Row 0 is so far out that the powers of its fitted value fit it exactly: HC3 has no residual there to scale up."""
    rng = np.random.default_rng(2)
    frame = pd.DataFrame({"x": np.append(300, rng.normal(size=79))})
    frame["y"] = frame.x + rng.normal(size=80)
    assert refusal(frame, ["x"], se, small_sample=True) == (
        "With the square and cube of the fitted values in the model, too little variation is left for HC3 SEs to test "
        "the two, as when one row alone decides a term, the model then fits the outcome exactly, or the two are "
        "almost an exact combination of the regressors."
    )
    if se != "HC3":
        model = {"outcome": "y", "regressors": ["x"], "se": se}
        assert np.isfinite(diagnostic_test(frame, model, "reset", small_sample=False)["statistic"])


def test_a_reset_whose_powers_fit_the_outcome_exactly_is_refused():
    x = np.arange(60) / 7
    message = refusal(pd.DataFrame({"x": x, "y": x**2}), ["x"])
    assert "the model then fits the outcome exactly" in message


@pytest.mark.parametrize("rows", [4, 5])
def test_reset_without_rows_for_its_two_terms_is_refused_with_both_counts(rows):
    rng = np.random.default_rng(3)
    frame = pd.DataFrame(rng.normal(size=(rows, 3)), columns=["y", "a", "b"])
    assert refusal(frame, ["a", "b"], "classical") == (
        f"RESET adds two terms to the model, so it needs more than 5 rows, and the model has {rows}."
    )


@pytest.mark.parametrize(
    ("kind", "ending"),
    [
        ("breuschPagan", "Handled by robust SEs, which this model uses."),
        (
            "jarqueBera",
            "With clustered SEs and 22 clusters, inference rests on large-sample results, not on normality.",
        ),
    ],
)
def test_in_a_small_sample_estimand_clustered_readings_speak_of_the_cluster_ses_the_model_uses(
    wooldridge_data, kind, ending
):
    house = wooldridge_data("hprice1")
    blocks = house.assign(block=np.arange(len(house)) // 4)
    model = {
        "outcome": "price",
        "regressors": HPRICE,
        "estimator": {"kind": "ols"},
        "se": "cluster",
        "clusterBy": "block",
    }
    result = diagnostic_test(blocks, model, kind, small_sample=True)
    assert result["p"] < 0.05
    assert result["reading"].endswith(ending)


def test_breusch_pagan_matches_native_statsmodels_and_wooldridge_example_84(wooldridge_data):
    house = wooldridge_data("hprice1")
    result = diagnostic_test(
        house,
        {"outcome": "price", "regressors": HPRICE, "estimator": {"kind": "ols"}, "se": "HC1"},
        "breuschPagan",
        small_sample=False,
    )
    fit = native(house, "price", HPRICE, "classical")
    lm, p, _, _ = het_breuschpagan(fit.resid, fit.model.exog)
    close(result["statistic"], lm)
    close(result["p"], p)
    assert result["df"] == [3]
    assert result["conclusion"] == {"significant": True, "borderline": False}
    printed(result["statistic"], "14.09")
    printed(result["p"], ".0028")


def test_whites_special_form_matches_its_auxiliary_regression_and_wooldridge_example_85(wooldridge_data):
    house = wooldridge_data("hprice1")
    logs = ["llotsize", "lsqrft", "bdrms"]
    result = diagnostic_test(
        house,
        {"outcome": "lprice", "regressors": logs, "estimator": {"kind": "ols"}, "se": "HC1"},
        "white",
        small_sample=False,
    )
    fit = native(house, "lprice", logs, "classical")
    auxiliary = smf.ols("u2 ~ yhat + I(yhat**2)", pd.DataFrame({"u2": fit.resid**2, "yhat": fit.fittedvalues})).fit()
    lm = len(house) * auxiliary.rsquared
    close(result["statistic"], lm)
    close(result["p"], stats.chi2.sf(lm, 2))
    assert result["df"] == [2]
    assert result["conclusion"] == {"significant": False, "borderline": False}
    printed(result["statistic"], "3.45")
    printed(result["p"], ".178")


def test_white_on_one_dummy_is_breusch_pagan_with_one_degree_of_freedom(wage1):
    """The fitted values take two values, so their square adds nothing to them."""
    model = {"outcome": "wage", "regressors": ["female"], "se": "HC1"}
    white, pagan = (diagnostic_test(wage1, model, kind, small_sample=False) for kind in ("white", "breuschPagan"))
    assert white["df"] == pagan["df"] == [1]
    close([white["statistic"], white["p"]], [pagan["statistic"], pagan["p"]])
    fit = native(wage1, "wage", ["female"], "classical")
    lm, p, _, _ = het_breuschpagan(fit.resid, fit.model.exog)
    close([white["statistic"], white["p"]], [lm, p])


def test_white_on_three_fitted_values_keeps_two_degrees_of_freedom():
    frame = region_dummies()
    frame = frame[frame.d3 == 0]
    model = {"outcome": "y", "regressors": ["d1", "d2"], "se": "HC1"}
    result = diagnostic_test(frame, model, "white", small_sample=False)
    # Three groups' fitted values and their square span what the groups' dummies do.
    pagan = diagnostic_test(frame, model, "breuschPagan", small_sample=False)
    assert result["df"] == [2]
    close([result["statistic"], result["p"]], [pagan["statistic"], pagan["p"]])


def test_white_is_left_out_as_unsure_when_the_fitted_values_are_all_the_same_but_for_a_doubles_last_digit():
    """0.1 and 0.7 have the mean of 0.2 and 0.6 in decimals and not as doubles, and the fit can't tell which it sees."""
    frame = pd.DataFrame({"x": np.tile([0.0, 0.0, 1.0, 1.0], 20), "y": np.tile([0.1, 0.7, 0.2, 0.6], 20)})
    with pytest.raises(EngineError) as raised:
        diagnostic_test(frame, {"outcome": "y", "regressors": ["x"], "se": "HC1"}, "white", small_sample=False)
    assert raised.value.kind == "no-test"
    assert "rounding leaves it unsure how much the fitted values vary, if at all" in raised.value.message


def test_fitted_values_that_never_vary_even_by_rounding_leave_white_and_reset_unsure():
    x = np.column_stack([np.ones(40), np.arange(40.0)])
    y = np.tile([0.1, 0.7], 20)
    fit = ols(y, x, "classical", None)._replace(effects=np.zeros(2))
    assert ["unsure" in (why or "") for why in (white_regressors(fit, y)[1], with_powers(fit, y)[1])] == [True, True]


def test_breusch_pagan_finds_nothing_in_squared_residuals_that_never_vary():
    """Every residual is 0.3 or -0.3, so what varies in their squares is rounding."""
    frame = pd.DataFrame({"x": np.repeat(np.arange(40.0), 2), "y": np.tile([0.1, 0.7], 40)})
    result = diagnostic_test(
        frame, {"outcome": "y", "regressors": ["x"], "se": "HC1"}, "breuschPagan", small_sample=False
    )
    assert (result["statistic"], result["p"]) == (0, 1)


def test_jarque_bera_matches_native_statsmodels(wage):
    result = diagnostic_test(wage, spec(), "jarqueBera", small_sample=False)
    statistic, p, _, _ = jarque_bera(native(wage, "lwage", EXAMPLE_76, "classical").resid)
    close(result["statistic"], statistic)
    close(result["p"], p)
    assert result["df"] == [2]
    assert result["conclusion"] == {"significant": bool(p < 0.05), "borderline": False}


@pytest.mark.parametrize("kind", ["breuschPagan", "white"])
def test_a_heteroskedasticity_rejection_reads_handled_only_when_the_conclusion_rests_on_robust_ses(wage1, kind):
    model = {"outcome": "wage", "regressors": ["educ", "exper", "tenure"], "estimator": {"kind": "ols"}}
    robust = diagnostic_test(wage1, model | {"se": "HC1"}, kind, small_sample=False)
    classical = diagnostic_test(wage1, model | {"se": "classical"}, kind, small_sample=False)
    small = diagnostic_test(wage1, model | {"se": "classical"}, kind, small_sample=True)
    assert robust["reading"].startswith(f"{'Breusch-Pagan' if kind == 'breuschPagan' else "White's test"} rejects")
    assert robust["reading"].endswith("Handled by robust SEs, which this model uses.")
    assert classical["reading"].endswith("This model's classical SEs assume a constant variance.")
    assert small["reading"].endswith(
        "Handled by robust SEs: the conclusion follows HC3, since the estimand has a model under 250 observations."
    )
    assert (
        (robust["statistic"], robust["p"])
        == (classical["statistic"], classical["p"])
        == (small["statistic"], small["p"])
    )


def test_a_pass_reads_no_evidence_never_confirmed_and_a_small_sample_pass_means_little():
    rng = np.random.default_rng(7)
    x = rng.normal(size=60)
    frame = pd.DataFrame({"y": 1 + 2 * x + rng.normal(size=60), "x": x})
    result = diagnostic_test(
        frame,
        {"outcome": "y", "regressors": ["x"], "estimator": {"kind": "ols"}, "se": "HC1"},
        "breuschPagan",
        small_sample=False,
    )
    assert result["p"] >= 0.05
    assert "no evidence" in result["reading"]
    assert "a pass means little" in result["reading"]
    assert "confirm" not in result["reading"]


def test_a_rejection_in_a_huge_sample_warns_that_the_departure_may_be_too_small_to_matter():
    rng = np.random.default_rng(7)
    x = rng.normal(size=20_000)
    frame = pd.DataFrame({"y": 1 + x + rng.normal(size=20_000) * np.exp(0.05 * x), "x": x})
    result = diagnostic_test(
        frame,
        {"outcome": "y", "regressors": ["x"], "estimator": {"kind": "ols"}, "se": "HC1"},
        "breuschPagan",
        small_sample=False,
    )
    assert result["p"] < 0.05
    assert "With 20,000 rows, tests reject departures too small to matter" in result["reading"]


def test_jarque_bera_says_inference_rests_on_large_sample_results_with_robust_ses_or_a_large_sample(wage):
    robust = diagnostic_test(wage, spec("HC1"), "jarqueBera", small_sample=False)["reading"]
    large = diagnostic_test(wage, spec("classical"), "jarqueBera", small_sample=False)["reading"]
    assert robust.endswith("With robust SEs and 526 rows, inference rests on large-sample results, not on normality.")
    assert large.endswith("With 526 rows, inference rests on large-sample results, not on normality.")


def test_jarque_bera_says_the_tests_rest_on_normality_with_classical_ses_alone_under_250_rows(wage):
    def reading(rows: int, se: str) -> str:
        return diagnostic_test(wage[:rows], spec(se), "jarqueBera", small_sample=False)["reading"]

    large = "inference rests on large-sample results, not on normality."
    assert reading(249, "classical").endswith("With classical SEs and 249 rows, the t and F tests rest on normality.")
    assert reading(250, "classical").endswith(f"With 250 rows, {large}")
    assert reading(249, "HC1").endswith(f"With robust SEs and 249 rows, {large}")


def test_in_a_small_sample_jarque_bera_speaks_of_the_hc3_ses_the_conclusion_follows(wooldridge_data):
    house = wooldridge_data("hprice1")
    result = diagnostic_test(
        house,
        {"outcome": "price", "regressors": HPRICE, "estimator": {"kind": "ols"}, "se": "classical"},
        "jarqueBera",
        small_sample=True,
    )
    assert result["p"] < 0.05
    assert result["reading"].endswith(
        "With the HC3 SEs the conclusion follows and 88 rows, inference rests on large-sample results, "
        "not on normality."
    )
    assert "classical" not in result["reading"]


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
    cutoff = 4 / len(used)
    close([result["influential"]["cutoff"]], [cutoff])
    assert result["influential"]["rows"] == used.index[influence.cooks_distance[0] > cutoff].tolist()
    assert 0 < len(result["influential"]["rows"]) < len(used)
    close(result["studentized"], influence.resid_studentized_external.tolist())
    close([result["skewness"], result["kurtosis"]], [stats.skew(fit.resid), stats.kurtosis(fit.resid, fisher=False)])
    close(result["qq"]["theoretical"], qq.theoretical_quantiles.tolist())
    close(result["qq"]["sample"], qq.sample_quantiles.tolist())
    exog = fit.model.exog
    assert [vif["term"] for vif in result["vif"]] == EXAMPLE_76
    close(
        [vif["value"] for vif in result["vif"]], [variance_inflation_factor(exog, i) for i in range(1, exog.shape[1])]
    )
    close([vif["seFactor"] ** 2 for vif in result["vif"]], [vif["value"] for vif in result["vif"]])
    correlation = used[EXAMPLE_76].corr()
    assert [pair["terms"] for pair in result["pairs"]][:2] == [["exper", "expersq"], ["tenure", "tenursq"]]
    assert len(result["pairs"]) == 3
    every = sorted((correlation.loc[a, b] for i, a in enumerate(EXAMPLE_76) for b in EXAMPLE_76[i + 1 :]), key=abs)
    close([pair["correlation"] for pair in result["pairs"]], every[:-4:-1])
    json.dumps(result, allow_nan=False)


def test_a_balanced_panels_unit_and_year_are_a_pair_with_no_correlation():
    unit, year = np.repeat(np.arange(1.0, 546) * 1.7, 8), np.tile(np.arange(1980.0, 1988), 545)
    frame = pd.DataFrame({"unit": unit, "year": year, "y": np.random.default_rng(3).normal(size=4360)})
    assert np.corrcoef(unit, year)[0, 1] != 0
    result = diagnose(frame, {"outcome": "y", "regressors": ["unit", "year"], "se": "HC1"})
    assert result["pairs"] == [{"terms": ["unit", "year"], "correlation": 0}]


@pytest.mark.parametrize("typo", [1e2, 1e6, 1e8])
def test_a_far_out_rows_studentized_residual_is_the_t_of_a_dummy_for_it(typo):
    """Beside a row this far out the other rows' residuals are lost in a difference of two sums of squares."""
    rng = np.random.default_rng(3)
    frame = pd.DataFrame({"x": rng.normal(size=60), "only": 0.0})
    frame["y"] = frame.x + rng.normal(size=60)
    frame.loc[7, ["y", "only"]] = [typo, 1.0]
    result = diagnose(frame, {"outcome": "y", "regressors": ["x"], "se": "HC1"})
    t = native(frame, "y", ["x", "only"], "classical").tvalues["only"]
    assert result["studentized"][7] == pytest.approx(t, rel=1e-6)


@pytest.mark.parametrize("check", ["diagnose", "reset", "breuschPagan", "white", "jarqueBera"])
def test_check_refuses_a_term_one_row_alone_identifies_as_estimate_does(wage, check):
    frame = wage.assign(only=0.0)
    frame.loc[5, "only"] = 1.0
    model = {"outcome": "lwage", "regressors": ["educ", "only"], "se": "HC1"}
    with pytest.raises(EngineError, match=r"The model fits row 6 exactly \(leverage 1\): only can't be estimated"):
        diagnose(frame, model) if check == "diagnose" else diagnostic_test(frame, model, check, small_sample=False)


def exact_but_for(*rows: int, n: int = 12) -> tuple[pd.DataFrame, dict]:
    """An outcome that is 2 + 3x everywhere but in rows, on whole numbers, so no value is rounded."""
    x = np.arange(n) * 1.0
    y = 2 + 3 * x
    y[list(rows)] += 5
    return pd.DataFrame({"y": y, "x": x}), {"outcome": "y", "regressors": ["x"], "se": "HC1"}


NEEDS = "A studentized residual is the row's residual in standard deviations estimated without that row. "


def no_studentized(frame: pd.DataFrame, model: dict) -> tuple[str, list[int]]:
    """Why some rows are given no studentized residual, and which. Check's other numbers are native statsmodels'."""
    result = diagnose(frame, model)
    fit = native(frame, model["outcome"], model["regressors"], "classical")
    influence = fit.get_influence()
    close(result["leverage"], influence.hat_matrix_diag.tolist())
    # Native statsmodels leaves rounding where a row is fitted exactly.
    assert result["cooks"] == pytest.approx(influence.cooks_distance[0].tolist(), rel=1e-8, abs=1e-12)
    assert result["influential"]["rows"] == frame.index[influence.cooks_distance[0] > 4 / len(frame)].tolist()
    exog = fit.model.exog
    close([v["value"] for v in result["vif"]], [variance_inflation_factor(exog, i) for i in range(1, exog.shape[1])])
    qq = ProbPlot(influence.resid_studentized_internal)
    plotted = {
        "fitted": fit.fittedvalues,
        "residuals": fit.resid,
        "skewness": stats.skew(fit.resid),
        "kurtosis": stats.kurtosis(fit.resid, fisher=False),
    }
    for name, value in plotted.items():
        assert result[name] == pytest.approx(np.asarray(value).tolist(), rel=1e-8, abs=1e-12), name
    for name, value in (("theoretical", qq.theoretical_quantiles), ("sample", qq.sample_quantiles)):
        assert result["qq"][name] == pytest.approx(value.tolist(), rel=1e-8, abs=1e-12), name
    none = [row for row, value in zip(result["rows"], result["studentized"], strict=True) if value is None]
    return result["noStudentized"], none


def test_a_row_without_which_the_model_fits_exactly_has_no_studentized_residual_and_check_keeps_the_rest():
    frame, model = exact_but_for(7)
    reason = (
        f"{NEEDS}Without {{}} the model fits every other row exactly, within rounding, so there is no such standard "
        "deviation."
    )
    assert no_studentized(frame, model) == (reason.format("row 8"), [7])
    # A row keeps its number in the original file.
    frame.index = [*range(7), *range(1499, 1504)]
    assert no_studentized(frame, model) == (reason.format("row 1,500"), [1499])
    pair = frame.assign(pair=0.0)
    pair.iloc[[7, 9], 2] = 1.0
    both = no_studentized(pair, model | {"regressors": ["x", "pair"]})
    assert both == (reason.format("any one of rows 1,500 and 1,502"), [1499, 1501])


def test_a_row_without_which_rounding_hides_the_misfit_is_never_said_to_leave_an_exact_fit():
    frame, model = exact_but_for(7)
    frame["y"] += 1e-10 * np.random.default_rng(1).normal(size=len(frame))
    result = diagnose(frame, model)
    assert result["noStudentized"] == (
        f"{NEEDS}Without row 8, rounding leaves it unsure how far the model is from fitting every other row exactly, "
        "so that standard deviation would be a guess."
    )
    assert [value is None for value in result["studentized"]] == [row == 7 for row in range(12)]


def test_with_one_degree_of_freedom_no_row_has_a_studentized_residual_and_check_keeps_the_rest():
    rng = np.random.default_rng(3)
    frame = pd.DataFrame(rng.normal(size=(5, 3)), columns=["y", "a", "b"])
    model = {"outcome": "y", "regressors": ["a", "b"], "se": "classical"}
    assert no_studentized(frame[:4], model) == (
        f"{NEEDS}The model has 3 coefficients and 4 rows, so without any one row it fits the others exactly, and there "
        "is no such standard deviation.",
        [0, 1, 2, 3],
    )
    whole = diagnose(frame, model)
    assert "noStudentized" not in whole
    assert np.isfinite(whole["studentized"]).all()
