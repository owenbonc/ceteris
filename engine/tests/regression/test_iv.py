"""2SLS, its two regressions on the instruments, its tests and its refusals (P2.3), against Wooldridge's Examples 15.5,
15.7 and 15.8, statsmodels' IV2SLS for classical SEs, linearmodels for robust and clustered ones, and native OLS for the
first stage, the reduced form and the endogeneity test."""

from fractions import Fraction

import numpy as np
import pandas as pd
import pytest
import statsmodels.api as sm
import statsmodels.formula.api as smf
from linearmodels.iv import IV2SLS
from reference import PLAIN, close, detectable, native, printed
from scipy import stats
from statsmodels.sandbox.regression.gmm import IV2SLS as ClassicalIV

from ceteris_engine import EngineError
from ceteris_engine.regression import iv
from ceteris_engine.regression.estimate import mde_form

PARENTS = ["motheduc", "fatheduc"]
CONTROLS = ["exper", "expersq"]
CARD_CONTROLS = ["exper", "expersq", "black", "smsa", "south", "smsa66", *[f"reg66{i}" for i in range(2, 10)]]
SE_TYPES = ["classical", "HC1", "cluster"]
LWAGE = {"lwage": {"kind": "log", "inputs": ["wage"], "params": {}}}
RECORDED = [{"name": "lwage", "inputs": ["wage"]}, {"name": "expersq", "inputs": ["exper"]}]


@pytest.fixture
def mroz(wooldridge_data) -> pd.DataFrame:
    return wooldridge_data("mroz")


@pytest.fixture
def card(wooldridge_data) -> pd.DataFrame:
    return wooldridge_data("card")


def iv_spec(regressors, instruments, se="HC1", *, endogenous="educ", by="age", outcome="lwage", **more) -> dict:
    return {
        "outcome": outcome,
        "regressors": regressors,
        "estimator": {"kind": "2sls", "endogenous": endogenous, "instruments": instruments},
        "se": se,
        **({"clusterBy": by} if se == "cluster" else {}),
        **more,
    }


# Example 15.5's model, just identified and overidentified, with the endogenous regressor first and in the middle, and
# CARD's Table 15.1.
MODELS = {
    "mroz, two instruments": ("mroz", ["educ", *CONTROLS], PARENTS),
    "mroz, one instrument": ("mroz", ["educ", *CONTROLS], ["fatheduc"]),
    "mroz, three instruments": ("mroz", ["exper", "educ", "expersq"], [*PARENTS, "huseduc"]),
    "mroz, no other regressor": ("mroz", ["educ"], PARENTS),
    "card, one instrument": ("card", ["educ", *CARD_CONTROLS], ["nearc4"]),
    "card, two instruments": ("card", [*CARD_CONTROLS, "educ"], ["nearc2", "nearc4"]),
}


@pytest.fixture(params=MODELS)
def model(request, wooldridge_data):
    name, regressors, instruments = MODELS[request.param]
    return wooldridge_data(name), regressors, instruments


def estimated(frame, spec, focus="educ", columns=LWAGE, recorded=RECORDED, recipes=()) -> dict:
    result = iv.estimate(frame, spec, focus=focus, recipes=list(recipes), columns=columns, recorded=recorded)
    return result | {"by": {coef["term"]: coef for coef in result["coefs"]}}


def allowed(*arguments, **keywords) -> dict:
    """estimated, for a model whose refusal is the fault a test looks for."""
    try:
        return estimated(*arguments, **keywords)
    except EngineError as error:
        pytest.fail(f"refused: {error.message}")


def ran(frame, spec, kind, **test) -> dict:
    return iv.run_test(frame, spec, {"kind": kind, **test}, smaller=None, **PLAIN)


def by(frame) -> str:
    """The column to cluster by, with more groups than the model has slopes; KWW is missing on some of CARD's rows."""
    return "KWW" if "KWW" in frame else "age"


def refused(call, *arguments, **keywords) -> EngineError:
    with pytest.raises(EngineError) as error:
        call(*arguments, **keywords)
    return error.value


def complete(frame, regressors, instruments, se="classical") -> pd.DataFrame:
    return frame.dropna(subset=["lwage", *regressors, *instruments, *([by(frame)] if se == "cluster" else [])])


def reference(frame, regressors, instruments, se):
    """linearmodels' 2SLS with the factors of Stata's ivregress, small: n / (n - k), and under clustered SEs
    G / (G - 1) (n - 1) / (n - k)."""
    rows = complete(frame, regressors, instruments, se)
    exog = sm.add_constant(rows[[name for name in regressors if name != "educ"]])
    options = {
        "classical": {"cov_type": "unadjusted"},
        "HC1": {"cov_type": "robust"},
        "cluster": {"cov_type": "clustered", "clusters": rows[by(frame)]},
    }[se]
    return rows, IV2SLS(rows.lwage, exog, rows[["educ"]], rows[instruments]).fit(debiased=True, **options)


def check_coefs(coefs: list[dict], params: pd.Series, covariance: pd.DataFrame, df: int) -> None:
    assert [coef["term"] for coef in coefs] == list(params.index)
    for coef in coefs:
        b, se = params[coef["term"]], np.sqrt(covariance.loc[coef["term"], coef["term"]])
        close(coef["estimate"], b)
        close(coef["se"], se)
        close(coef["t"], b / se)
        close(coef["p"], 2 * stats.t.sf(abs(b / se), df))
        half = stats.t.ppf(0.975, df) * se
        close(coef["ci"], [b - half, b + half])
        assert coef["ownSignificant"] == (coef["p"] < 0.05)
        assert coef["conclusion"] == {"significant": coef["p"] < 0.05, "borderline": False}
        assert "hc3" not in coef


def check_f(f: dict, params: pd.Series, covariance: pd.DataFrame, names: list[str], df: int) -> None:
    b, v = params[names].to_numpy(), covariance.loc[names, names].to_numpy()
    statistic = b @ np.linalg.solve(v, b) / len(names)
    close(f["stat"], statistic)
    close(f["p"], stats.f.sf(statistic, len(names), df))
    assert f["df"] == [len(names), df]


def in_order(regressors: list[str]) -> list[str]:
    return ["const", *regressors]


# The estimates


def test_example_15_5_prints_the_books_coefficients_and_ses(mroz):
    """Wooldridge Example 15.5, its values recalled from the book, not read from it."""
    by = estimated(mroz, iv_spec(["educ", *CONTROLS], PARENTS, "classical"))["by"]
    for name, estimate, se in [
        ("const", ".048", ".400"),
        ("educ", ".061", ".031"),
        ("exper", ".044", ".013"),
        ("expersq", "-.0009", ".0004"),
    ]:
        printed(by[name]["estimate"], estimate)
        printed(by[name]["se"], se)


def test_card_prints_table_15_1s_return_to_education(card):
    """Wooldridge Table 15.1, column 2, recalled from the book: .132 (.055) on 3,010 men."""
    result = estimated(card, iv_spec(["educ", *CARD_CONTROLS], ["nearc4"], "classical"))
    printed(result["by"]["educ"]["estimate"], ".132")
    printed(result["by"]["educ"]["se"], ".055")
    assert result["n"] == 3010


def test_classical_2sls_is_statsmodels_iv2sls(model):
    frame, regressors, instruments = model
    rows = complete(frame, regressors, instruments)
    exog = sm.add_constant(rows[regressors])
    exogenous = [name for name in exog if name != "educ"]
    theirs = ClassicalIV(rows.lwage, exog, pd.concat([exog[exogenous], rows[instruments]], axis=1)).fit()
    result = estimated(frame, iv_spec(regressors, instruments, "classical"))
    check_coefs(result["coefs"], theirs.params, theirs.cov_params(), len(rows) - exog.shape[1])


@pytest.mark.parametrize("se", SE_TYPES)
def test_every_se_type_is_linearmodels_with_statas_small_factors(model, se):
    frame, regressors, instruments = model
    rows, theirs = reference(frame, regressors, instruments, se)
    order = in_order(regressors)
    params, covariance = theirs.params[order], theirs.cov.loc[order, order]
    df = rows[by(frame)].nunique() - 1 if se == "cluster" else len(rows) - len(order)
    result = estimated(frame, iv_spec(regressors, instruments, se, by=by(frame)))
    check_coefs(result["coefs"], params, covariance, df)
    check_f(result["f"], params, covariance, regressors, df)
    assert (result["n"], result["df"], result["estimator"], result["seType"]) == (len(rows), df, "2sls", se)
    assert result["f"]["robust"] == (se != "classical")
    classical = reference(rows, regressors, instruments, "classical")[1]
    for name in order:
        close(result["by"][name]["classicalSe"], classical.std_errors[name])
    assert "r2" not in result and "adjR2" not in result and "panel" not in result
    # A multiple of the SE, as a percentage since the outcome is a log.
    close(result["mde"]["value"], 100 * np.expm1(detectable(df) * theirs.std_errors["educ"]))


def test_rows_missing_an_instrument_are_left_out_and_counted(mroz):
    frame = mroz.assign(motheduc=mroz.motheduc.mask(mroz.index % 7 == 0))
    result = estimated(frame, iv_spec(["educ", *CONTROLS], PARENTS, excludeRows=[1, 2]))
    kept = frame.drop(index=[1, 2])
    assert result["rowsLost"]["motheduc"] == kept.motheduc.isna().sum()
    assert result["rowsLost"]["lwage"] == kept.lwage.isna().sum()
    assert result["n"] == len(complete(kept, ["educ", *CONTROLS], PARENTS))
    close(result["by"]["educ"]["estimate"], reference(kept, ["educ", *CONTROLS], PARENTS, "HC1")[1].params["educ"])


def test_with_one_instrument_the_estimate_is_the_reduced_form_over_the_first_stage(card):
    result = estimated(card, iv_spec(["educ", *CARD_CONTROLS], ["nearc4"]))
    on = {
        part: next(c for c in result[part]["coefs"] if c["term"] == "nearc4") for part in ("firstStage", "reducedForm")
    }
    close(result["by"]["educ"]["estimate"], on["reducedForm"]["estimate"] / on["firstStage"]["estimate"])


# The first stage and the reduced form


def test_example_15_5s_first_stage_f_is_the_books_and_is_not_weak(mroz):
    first = estimated(mroz, iv_spec(["educ", *CONTROLS], PARENTS, "classical"))["firstStage"]
    printed(first["f"]["stat"], "55.40")
    assert first["f"]["df"] == [2, 423]
    assert first["weak"] is False


@pytest.mark.parametrize("se", SE_TYPES)
@pytest.mark.parametrize(("part", "outcome"), [("firstStage", "educ"), ("reducedForm", "lwage")])
def test_the_first_stage_and_the_reduced_form_are_native_ols_on_the_instruments(model, se, part, outcome):
    frame, regressors, instruments = model
    rows = complete(frame, regressors, instruments, se)
    terms = [*[name for name in regressors if name != "educ"], *instruments]
    theirs = native(rows, outcome, terms, se, rows[by(frame)] if se == "cluster" else None)
    df = rows[by(frame)].nunique() - 1 if se == "cluster" else int(theirs.df_resid)
    named = {"Intercept": "const"}
    params, covariance = theirs.params.rename(named), theirs.cov_params().rename(index=named, columns=named)
    result = estimated(frame, iv_spec(regressors, instruments, se, by=by(frame)))[part]
    check_coefs(result["coefs"], params, covariance, df)
    check_f(result["f"], params, covariance, instruments, df)
    plain = native(rows, outcome, terms, "classical").f_test(" = ".join([*instruments, "0"]))
    close(result["f"]["classical"]["statistic"], plain.fvalue)
    close(result["f"]["classical"]["p"], plain.pvalue)
    assert result["f"]["classical"]["df"] == [len(instruments), theirs.df_resid]
    if part == "firstStage":
        without = smf.ols(f"{outcome} ~ {' + '.join(['1', *[t for t in terms if t not in instruments]])}", rows).fit()
        full = native(rows, outcome, terms, "classical")
        close(result["partialR2"], 1 - full.ssr / without.ssr)
        assert result["weak"] == (result["f"]["stat"] < 10)


def test_weak_follows_the_models_se_type_at_the_rule_of_ten(card):
    """nearc2 and nearc4: the classical F is 7.89, and the rule judges the model's own."""
    first = estimated(card, iv_spec(["educ", *CARD_CONTROLS], ["nearc2", "nearc4"]))["firstStage"]
    assert first["f"]["stat"] < 10 and first["weak"] is True
    # nearc4 alone: 13.26 under classical SEs.
    first = estimated(card, iv_spec(["educ", *CARD_CONTROLS], ["nearc4"], "classical"))["firstStage"]
    printed(first["f"]["stat"], "13.26")
    assert first["weak"] is False
    weak = card.assign(noise=np.random.default_rng(1).normal(size=len(card)))
    first = estimated(weak, iv_spec(["educ", "exper"], ["noise"]))["firstStage"]
    assert first["f"]["stat"] < 2 and first["weak"] is True


def test_weak_is_an_f_under_ten_and_not_one_just_over_it():
    rng = np.random.default_rng(7)
    z, noise, y = rng.normal(size=(3, 200))
    z = z - z.mean()
    r = noise - noise.mean() - z * (noise @ z) / (z @ z)
    for f, weak in ((9.999, True), (10.001, False)):
        x = z * np.sqrt(f * (r @ r) / 198 / (z @ z)) + r
        frame = pd.DataFrame({"x": x, "z": z, "y": y})
        first = estimated(frame, iv_spec(["x"], ["z"], "classical", endogenous="x", outcome="y"), "x", {}, [])
        assert first["firstStage"]["f"]["stat"] == pytest.approx(f, rel=1e-9)
        assert first["firstStage"]["weak"] is weak


def test_an_f_of_exactly_the_rule_is_not_weak(mroz, monkeypatch):
    """The rule moved to where a model's F is, since no data promise an F of exactly 10."""
    spec = iv_spec(["educ", *CONTROLS], PARENTS)
    monkeypatch.setattr(iv, "WEAK", estimated(mroz, spec)["firstStage"]["f"]["stat"])
    assert estimated(mroz, spec)["firstStage"]["weak"] is False


# The instrument tests


def test_example_15_8s_overidentification_statistic(mroz):
    """Wooldridge Example 15.8 (P2-18), its values recalled from the book, not read from it."""
    test = ran(mroz, iv_spec(["educ", *CONTROLS], [*PARENTS, "huseduc"], "classical"), "overid")
    printed(test["statistic"], "1.115")
    # The book's 1.11 is 428 times its R-squared as printed.
    printed(test["statistic"] / 428, ".0026")
    assert test["df"] == [2]
    assert test["reading"] == "The instruments agree with each other. That can't show that any of them is valid."


@pytest.mark.parametrize("se", ["classical", "HC1"])
def test_overid_is_sargans_under_classical_ses_and_the_robust_score_under_hc1(model, se):
    frame, regressors, instruments = model
    spec = iv_spec(regressors, instruments, se, by=by(frame))
    if len(instruments) == 1:
        error = refused(ran, frame, spec, "overid")
        assert error.kind == "no-test"
        assert error.message.startswith("One instrument: nothing in the data can test it.")
        return
    _, theirs = reference(frame, regressors, instruments, se)
    wanted = theirs.sargan if se == "classical" else theirs.wooldridge_overid
    test = ran(frame, spec, "overid")
    close(test["statistic"], wanted.stat)
    close(test["p"], wanted.pval)
    assert (test["test"], test["df"]) == ("overid", [len(instruments) - 1])
    assert test["conclusion"] == {"significant": test["p"] < 0.05, "borderline": False}


def test_overid_has_no_version_under_clustered_ses(mroz):
    error = refused(ran, mroz, iv_spec(["educ", *CONTROLS], PARENTS, "cluster"), "overid")
    assert error.kind == "no-test" and "clustered SEs" in error.message


def test_overid_rejects_an_instrument_that_enters_the_outcome(mroz):
    frame = mroz.assign(lwage=mroz.lwage + 0.3 * mroz.huseduc)
    for se in ("classical", "HC1"):
        test = ran(frame, iv_spec(["educ", *CONTROLS], [*PARENTS, "huseduc"], se), "overid")
        assert test["conclusion"]["significant"]
        assert test["reading"] == "At least one instrument, or the model, is wrong."


def test_example_15_7s_endogeneity_test_is_its_t_squared(mroz):
    test = ran(mroz, iv_spec(["educ", *CONTROLS], PARENTS, "classical"), "endogeneity")
    printed(test["statistic"] ** 0.5, "1.67")
    assert test["df"] == [1, 423]
    assert not test["conclusion"]["significant"]
    assert test["reading"].startswith("No evidence that OLS and 2SLS differ.")


@pytest.mark.parametrize("se", SE_TYPES)
def test_endogeneity_adds_the_first_stages_residual_to_ols(model, se):
    frame, regressors, instruments = model
    rows = complete(frame, regressors, instruments, se)
    terms = [*[name for name in regressors if name != "educ"], *instruments]
    added = rows.assign(residual=native(rows, "educ", terms, "classical").resid)
    groups = rows[by(frame)] if se == "cluster" else None
    theirs = native(added, "lwage", [*regressors, "residual"], se, groups)
    test = ran(frame, iv_spec(regressors, instruments, se, by=by(frame)), "endogeneity")
    close(test["statistic"], theirs.tvalues["residual"] ** 2)
    df = rows[by(frame)].nunique() - 1 if se == "cluster" else int(theirs.df_resid)
    close(test["p"], stats.f.sf(theirs.tvalues["residual"] ** 2, 1, df))
    assert test["df"] == [1, df]
    plain = native(added, "lwage", [*regressors, "residual"], "classical")
    close(test["classical"]["statistic"], plain.tvalues["residual"] ** 2)
    assert test["classical"]["df"] == [1, plain.df_resid]
    if se == "classical":
        close(test["statistic"], reference(frame, regressors, instruments, se)[1].wu_hausman().stat)


def test_a_rejecting_endogeneity_test_is_consistent_with_instruments():
    rng = np.random.default_rng(3)
    z, u = rng.normal(size=(2, 2000))
    x = z + u + rng.normal(size=2000)
    frame = pd.DataFrame({"x": x, "z": z, "y": x + u})
    test = ran(frame, iv_spec(["x"], ["z"], endogenous="x", outcome="y"), "endogeneity")
    assert test["conclusion"]["significant"]
    assert test["reading"].startswith("OLS and 2SLS differ, which is consistent with using instruments.")


# Tests and readings on the model


@pytest.mark.parametrize("se", SE_TYPES)
def test_wald_tests_run_under_the_models_ses(mroz, se):
    regressors = ["educ", *CONTROLS]
    rows, theirs = reference(mroz, regressors, PARENTS, se)
    spec, df = iv_spec(regressors, PARENTS, se), rows.age.nunique() - 1 if se == "cluster" else len(rows) - 4
    b, v = theirs.params, theirs.cov
    joint = ran(mroz, spec, "joint", terms=CONTROLS)
    check_f({"stat": joint["statistic"], "p": joint["p"], "df": joint["df"]}, b, v, CONTROLS, df)
    combination = [{"term": "educ", "weight": 1}, {"term": "exper", "weight": -1}]
    linear = ran(mroz, spec, "linear", combination=combination, value=0.02, direction="+")
    se_gap = np.sqrt(v.loc["educ", "educ"] + v.loc["exper", "exper"] - 2 * v.loc["educ", "exper"])
    t = (b["educ"] - b["exper"] - 0.02) / se_gap
    close(linear["statistic"], t)
    close(linear["oneSidedP"], stats.t.sf(t, df))
    smaller = iv_spec(["educ"], PARENTS[::-1], se)
    nested = iv.run_test(
        mroz, spec, {"kind": "nested", "against": {"runId": "r1", "spec": smaller}}, smaller=mroz, **PLAIN
    )
    assert (nested["statistic"], nested["against"]) == (joint["statistic"], "r1")


def test_a_coefficient_one_cluster_alone_identifies_keeps_its_estimate_and_has_no_clustered_se(mroz):
    """A dummy only one cluster has, and an instrument that moves educ in that cluster only."""
    rows = mroz.dropna(subset=["lwage"]).reset_index(drop=True)
    rows["firm"] = rows.index % 40
    here = rows.firm == 3
    rows = rows.assign(here=here * 1.0, only=here * rows.motheduc, first=here * (rows.index < 200))
    for regressors, instruments, lone, kept in [
        (["educ", "first", *CONTROLS], PARENTS, "first", "educ"),
        (["educ", "here"], ["only"], "educ", "here"),
    ]:
        answers = {
            se: estimated(rows, iv_spec(regressors, instruments, se, by="firm"))["by"]
            for se in ("classical", "cluster")
        }
        assert "one cluster alone" in answers["cluster"][lone]["unavailable"]
        close(answers["cluster"][lone]["estimate"], answers["classical"][lone]["estimate"])
        assert (kept == "educ") == ("se" in answers["cluster"][kept])


def test_a_nested_test_refuses_an_instrument_whose_values_changed(mroz):
    against = {"runId": "r1", "spec": iv_spec(["educ"], PARENTS)}
    changed = mroz.assign(motheduc=mroz.motheduc + 1)
    spec = iv_spec(["educ", *CONTROLS], PARENTS)
    error = refused(iv.run_test, mroz, spec, {"kind": "nested", "against": against}, smaller=changed, **PLAIN)
    assert "motheduc has different values in the two runs" in error.message


@pytest.mark.parametrize("kind", ["reset", "breuschPagan", "white", "jarqueBera", "hausman"])
def test_a_check_with_no_2sls_version_is_refused(mroz, kind):
    assert refused(ran, mroz, iv_spec(["educ", *CONTROLS], PARENTS), kind).kind == "bad-request"


def test_a_helper_reads_the_2sls_estimate(mroz):
    _, theirs = reference(mroz, ["educ", *CONTROLS], PARENTS, "HC1")
    request = {"kind": "logs", "term": "educ"}
    reading = iv.helper(mroz, iv_spec(["educ", *CONTROLS], PARENTS), request, recipes=[], columns=LWAGE)
    close(reading["effect"]["estimate"], 100 * theirs.params["educ"])
    close(reading["effect"]["se"], 100 * theirs.std_errors["educ"])


@pytest.mark.parametrize("se", SE_TYPES)
def test_a_controls_effect_at_its_average_has_the_2sls_se_and_degrees_of_freedom(mroz, script, se):
    regressors = ["educ", *CONTROLS]
    rows, theirs = reference(mroz, regressors, PARENTS, se)
    df = rows.age.nunique() - 1 if se == "cluster" else len(rows) - len(regressors) - 1
    weights = pd.Series(0.0, theirs.params.index)
    weights["exper"], weights["expersq"] = 1, 2 * rows.exper.mean()
    estimate, error = theirs.params @ weights, np.sqrt(weights @ theirs.cov @ weights)
    square = {"id": "s", "name": "expersq", "kind": "power", "inputs": ["exper"], "params": {"power": 2}}
    spec, known = iv_spec(regressors, PARENTS, se), {"recipes": [square], "columns": {}}
    unit, held = mde_form(spec, "exper", **known)
    run = script["iv_fit"](mroz, "educ", PARENTS, "lwage", regressors, se, spec.get("clusterBy"))
    of = ("exper", unit, [tuple(h) for h in held])
    for found in (estimated(mroz, spec, "exper", {}, [], [square])["mde"], script["estimate"](run, *of)["mde"]):
        assert (found["se"], found["value"]) == pytest.approx((error, detectable(df) * error), rel=1e-6)
        assert found["at"] == pytest.approx({"exper": rows.exper.mean()})
    effect = iv.helper(mroz, spec, {"kind": "average", "term": "exper"}, **known)["effect"]
    for found in (effect, *script["effects"](run, *of)):
        assert (found["estimate"], found["se"], found["t"]) == pytest.approx(
            (estimate, error, estimate / error), rel=1e-6
        )
        assert found["p"] == pytest.approx(2 * stats.t.sf(abs(estimate / error), df), rel=1e-5)
        assert "hc3" not in found


def test_diagnose_gives_the_equations_own_residuals_and_the_second_stages_vifs(model):
    frame, regressors, instruments = model
    rows, theirs = reference(frame, regressors, instruments, "HC1")
    plots = iv.diagnose(frame, iv_spec(regressors, instruments))
    assert plots["rows"] == rows.index.tolist()
    fitted = sm.add_constant(rows[regressors])[in_order(regressors)] @ theirs.params[in_order(regressors)]
    np.testing.assert_allclose(plots["fitted"], fitted, rtol=1e-8)
    np.testing.assert_allclose(plots["residuals"], rows.lwage - fitted, atol=1e-10)
    residuals = rows.lwage - fitted
    close(plots["skewness"], stats.skew(residuals))
    close(plots["kurtosis"], stats.kurtosis(residuals, fisher=False))
    np.testing.assert_allclose(plots["qq"]["sample"], np.sort(residuals) / np.sqrt(theirs.s2), rtol=1e-6, atol=1e-9)
    terms = [*[name for name in regressors if name != "educ"], *instruments]
    second = rows.assign(educ=native(rows, "educ", terms, "classical").fittedvalues)[regressors]
    assert [vif["term"] for vif in plots["vif"]] == regressors
    inverse = np.atleast_2d(np.linalg.inv(np.atleast_2d(np.corrcoef(second.T))))
    np.testing.assert_allclose([vif["value"] for vif in plots["vif"]], np.diag(inverse), rtol=1e-7)
    for pair in plots["pairs"]:
        assert pair["correlation"] == pytest.approx(second.corr().loc[*pair["terms"]], rel=1e-7)
    assert not {"leverage", "cooks", "studentized", "influential"} & set(plots)


def test_a_pair_whose_correlation_only_rounding_makes_has_none():
    rng = np.random.default_rng(3)
    year, moves = np.tile(np.arange(1980.0, 1988), 100), np.tile([0.1, 0.2, 0.3, 0.2, 0.2, 0.3, 0.2, 0.1], 100)
    noise = rng.normal(size=(3, 800))
    frame = pd.DataFrame({"year": year, "moves": moves, "z": noise[0], "educ": noise[0] + noise[1], "lwage": noise[2]})
    pairs = iv.diagnose(frame, iv_spec(["educ", "year", "moves"], ["z"]))["pairs"]
    assert {"terms": ["year", "moves"], "correlation": 0} in pairs


def test_rounding_in_what_a_nearly_irrelevant_instrument_fits_makes_no_correlation():
    rng = np.random.default_rng(3)
    wave, z = np.tile(np.arange(1.0, 9), 100), np.tile([0.1, 0.2, 0.3, 0.2, 0.2, 0.3, 0.2, 0.1], 100)
    block = np.repeat(np.append(np.arange(-50.0, 0), np.arange(1.0, 51)), 8)
    frame = pd.DataFrame({"wave": wave, "z": z, "educ": z / 16384 + block, "lwage": rng.normal(size=800)})
    pairs = iv.diagnose(frame, iv_spec(["educ", "wave"], ["z"]))["pairs"]
    assert pairs == [{"terms": ["educ", "wave"], "correlation": 0}]


# Precision


def test_a_raw_calendar_years_powers_and_any_units_leave_every_number_as_it_is():
    """The same model with its year as it is, beside its square and cube, and counted from the middle."""
    rng = np.random.default_rng(5)
    n = 3000
    year, z, w, u = rng.integers(1960, 2020, n).astype(float), *rng.normal(size=(3, n))
    s = (year - 1990) / 10
    x = z + 0.5 * w + u + rng.normal(size=n)
    base = pd.DataFrame({"x": x, "z": z, "z2": w, "y": x + s - 0.1 * s**3 + u})
    raw = base.assign(a=year, b=year**2, c=year**3, z=base.z * 1e9 + 1e11, y=base.y * 1e-6)
    centred = base.assign(a=s, b=s**2, c=s**3)
    spec = iv_spec(["a", "x", "b", "c"], ["z", "z2"], endogenous="x", outcome="y")
    ours, theirs = (estimated(frame, spec, "x", {}, []) for frame in (raw, centred))
    for number in ("estimate", "se"):
        assert ours["by"]["x"][number] * 1e6 == pytest.approx(theirs["by"]["x"][number], rel=1e-7)
    assert ours["by"]["x"]["t"] == pytest.approx(theirs["by"]["x"]["t"], rel=1e-7)
    assert ours["firstStage"]["f"]["stat"] == pytest.approx(theirs["firstStage"]["f"]["stat"], rel=1e-7)
    for kind in ("overid", "endogeneity"):
        a, b = (ran(frame, spec, kind)["statistic"] for frame in (raw, centred))
        assert a == pytest.approx(b, rel=1e-6)


def near_copies(seed: int, control: float, level: float, moves: float, instrument: float) -> pd.DataFrame:
    """12 rows with a control and an instrument that nearly repeat the others, which move x by next to nothing."""
    z, z2, w, w2, u, e = np.random.default_rng(seed).normal(size=(6, 12))
    z2 = z + instrument * z2
    x = moves * z + moves * z2 + w + u
    w2, y = w + control * w2 + level, 1 + 0.5 * x + w + u + e
    return pd.DataFrame({"z": z, "z2": z2, "w": w, "w2": w2, "x": x, "y": y})


def dot(a: list[Fraction], b: list[Fraction]) -> Fraction:
    return sum(p * q for p, q in zip(a, b, strict=True))


def centred(a: list[Fraction]) -> list[Fraction]:
    mean = sum(a) / len(a)
    return [value - mean for value in a]


def test_sargans_statistic_on_near_copies_is_the_exact_one():
    """Against rational arithmetic, which rounds nothing."""
    frame = near_copies(1470, 1e-6, 1e6, 3e-6, 3e-7)
    columns = {name: [Fraction(value) for value in frame[name]] for name in frame}

    def rest(a, basis):
        for b in basis:
            share = dot(a, b) / dot(b, b)
            a = [p - share * q for p, q in zip(a, b, strict=True)]
        return a

    others = [[Fraction(1)] * len(frame)]
    others.append(rest(columns["w"], others))
    others.append(rest(columns["w2"], others))
    every = [*others, rest(columns["z"], others)]
    every.append(rest(columns["z2"], every))
    moved = [p - q for p, q in zip(rest(columns["x"], others), rest(columns["x"], every), strict=True)]
    slope = dot(columns["y"], moved) / dot(columns["x"], moved)
    left = rest([y - slope * x for y, x in zip(columns["y"], columns["x"], strict=True)], others)
    exact = len(frame) * (1 - dot(rest(left, every), left) / dot(left, left))
    spec = iv_spec(["w", "x", "w2"], ["z", "z2"], "classical", endogenous="x", outcome="y")
    assert ran(frame, spec, "overid")["statistic"] == pytest.approx(float(exact), rel=1e-6, abs=0)


@pytest.mark.parametrize("se", ["classical", "HC1"])
def test_overid_says_why_when_rounding_would_decide_it(se):
    frame = near_copies(1, 1e-3, 0, 1e-3, 1e-9)
    error = refused(ran, frame, iv_spec(["w", "x", "w2"], ["z", "z2"], se, endogenous="x", outcome="y"), "overid")
    assert error.kind == "no-test" and "too little to test whether the instruments agree" in error.message


@pytest.mark.parametrize("se", ["classical", "HC1"])
def test_endogeneity_says_why_when_the_first_stages_residual_completes_the_outcome(se):
    x, z = np.random.default_rng(9).normal(size=(2, 50))
    on = sm.add_constant(z)
    frame = pd.DataFrame({"x": x, "z": z, "y": x + sm.OLS(x, on).fit().resid})
    error = refused(ran, frame, iv_spec(["x"], ["z"], se, endogenous="x", outcome="y"), "endogeneity")
    assert error.kind == "no-test" and "first stage's residual varies too little" in error.message


def exact_ses(frame: pd.DataFrame) -> dict[str, float]:
    """The classical and HC1 SEs of x's slope with z its instrument, y the outcome and no control, in rational
    arithmetic until the root."""
    x, z, y = (centred([Fraction(value) for value in frame[name]]) for name in "xzy")
    moved, n = dot(z, x), len(frame)
    slope = dot(z, y) / moved
    left = [b - slope * a for a, b in zip(x, y, strict=True)]
    variances = {
        "classical": dot(left, left) / (n - 2) * dot(z, z) / moved**2,
        "HC1": Fraction(n, n - 2) * sum(a * a * u * u for a, u in zip(z, left, strict=True)) / moved**2,
    }
    return {se: float(variance) ** 0.5 for se, variance in variances.items()}


def test_an_se_beside_a_first_stage_next_to_nothing_is_the_exact_one_or_left_out_with_its_reason():
    """The instrument moves x by a tenth to a trillionth of the rest of it: under a billionth, rounding shows."""
    for seed in range(40):
        z, v, u = np.random.default_rng(seed).normal(size=(3, 50))
        on = sm.add_constant(z)
        v = v - on @ np.linalg.lstsq(on, v)[0]
        for tenths in range(1, 13):
            x = v + 10.0**-tenths * z
            frame = pd.DataFrame({"x": x, "z": z, "y": 1 + 0.5 * x + 0.6 * v + u})
            exact = exact_ses(frame)
            for se in ("classical", "HC1"):
                result = allowed(frame, iv_spec(["x"], ["z"], se, endogenous="x", outcome="y"), "x", {}, [])
                slope = result["by"]["x"]
                if tenths < 8:
                    assert "se" in slope, (seed, tenths)
                if tenths > 9:
                    assert "se" not in slope, (seed, tenths)
                    left_out = [slope["unavailable"], result["mde"]["unavailable"], result["f"]["unavailable"]]
                    weighed = {"combination": [{"term": "x", "weight": 1}], "value": 1}
                    spec = iv_spec(["x"], ["z"], se, endogenous="x", outcome="y")
                    left_out.append(refused(ran, frame, spec, "linear", **weighed).message)
                    logs = {"kind": "logs", "term": "x"}
                    reading = iv.helper(frame, spec, logs, recipes=[], columns={"y": LWAGE["lwage"]})
                    left_out.append(reading["effect"]["unavailable"])
                    assert all("the instruments hardly move the regressor they are for" in why for why in left_out)
                else:
                    assert slope.get("se", exact[se]) == pytest.approx(exact[se], rel=1e-6, abs=0), (seed, tenths)


# Refusals


@pytest.mark.parametrize(
    ("instruments", "regressors", "terms", "says"),
    [
        (["exper", "motheduc"], ["educ", *CONTROLS], ["exper"], "exper can't be an instrument. It is already in the"),
        (["educ"], ["educ"], ["educ"], "educ can't be an instrument. It is already in the equation."),
        (["motheduc", "motheduc"], ["educ"], ["motheduc"], "motheduc is an instrument twice."),
        (["lwage"], ["educ"], ["lwage"], "lwage can't be an instrument. It is the outcome,"),
        (
            ["wage", "motheduc"],
            ["educ"],
            ["wage"],
            "wage can't be an instrument. lwage is the log of wage, so the first stage would show the result that "
            "waits for the lock.",
        ),
        (["motheduc"], ["educ", "wage"], ["wage"], "wage can't stay in a model with instruments. lwage is the log of"),
        (
            ["educ_sq"],
            ["educ"],
            ["educ_sq"],
            "educ_sq can't be an instrument. educ_sq is built from educ, so educ_sq is as",
        ),
        (
            ["motheduc"],
            ["educ", "educ_exper"],
            ["educ_exper"],
            "educ_exper is built from educ, so it is endogenous too and needs its own instrument. Take it out, or "
            "estimate without instruments.",
        ),
    ],
)
def test_a_variable_that_cannot_be_an_instrument_or_stay_beside_one_is_refused_with_its_reason(
    mroz, instruments, regressors, terms, says
):
    frame = mroz.assign(educ_sq=mroz.educ**2, educ_exper=mroz.educ * mroz.exper)
    recipes = [
        {"id": "a", "name": "educ_sq", "kind": "power", "inputs": ["educ"], "params": {"power": 2}},
        {"id": "b", "name": "educ_exper", "kind": "interaction", "inputs": ["educ", "exper"], "params": {}},
    ]
    error = refused(estimated, frame, iv_spec(regressors, instruments), recipes=recipes)
    assert (error.kind, error.fields) == ("bad-instrument", {"terms": terms})
    assert error.message.startswith(says)


def judged(frame, spec, name, columns=LWAGE, recorded=RECORDED, recipes=()) -> None:
    return iv.judge_instrument(frame, spec, name, recipes=list(recipes), columns=columns, recorded=recorded)


@pytest.mark.parametrize(
    ("instruments", "regressors", "name"),
    [
        (["motheduc", "exper"], ["educ", *CONTROLS], "exper"),
        (["educ"], ["educ"], "educ"),
        (["motheduc", "motheduc"], ["educ"], "motheduc"),
        (["motheduc", "lwage"], ["educ"], "lwage"),
        (["wage"], ["educ"], "wage"),
        (["lwage2"], ["educ"], "lwage2"),
        (["motheduc", "quarter"], ["educ"], "quarter"),
        (["educ_sq"], ["educ"], "educ_sq"),
        (["motheduc", "fatheduc", "parents"], ["educ", "exper"], "parents"),
        (["parents", "motheduc", "fatheduc"], ["educ", "exper"], "motheduc"),
        (["both"], ["educ", "exper", "age"], "both"),
        (["ones"], ["educ"], "ones"),
        (["word"], ["educ"], "word"),
        (["nowhere"], ["educ"], "nowhere"),
    ],
)
def test_an_instrument_judged_as_it_is_dropped_is_refused_in_estimates_own_words(mroz, instruments, regressors, name):
    frame = mroz.assign(educ_sq=mroz.educ**2, lwage2=mroz.lwage**2, parents=mroz.motheduc + mroz.fatheduc, ones=1.0)
    frame = frame.assign(both=mroz.exper + mroz.age, word="a", quarter=pd.qcut(mroz.wage, 4, labels=False))
    spec = iv_spec(regressors, instruments)
    error, whole = refused(judged, frame, spec, name), refused(estimated, frame, spec)
    assert (error.kind, error.message, error.fields) == (whole.kind, whole.message, whole.fields)


def test_judging_an_instrument_blames_it_for_nothing_the_rest_of_the_model_does(mroz):
    """Another instrument, a term of the equation, regressors that are collinear without it, and too few rows."""
    frame = mroz.assign(both=mroz.exper + mroz.age, educ_sq=mroz.educ**2)
    for regressors, instruments in (
        (["educ"], ["wage", "motheduc"]),
        (["educ"], ["fatheduc", "fatheduc", "motheduc"]),
        (["educ", "wage"], ["motheduc"]),
        (["educ", "educ_sq"], ["motheduc"]),
        (["educ", "exper", "age", "both"], ["motheduc"]),
        (["educ"], ["exper", "age", "both", "motheduc"]),
    ):
        spec = iv_spec(regressors, instruments)
        assert judged(frame, spec, "motheduc") is None
        assert refused(estimated, frame, spec).kind in ("bad-instrument", "collinear")
    assert judged(frame.head(3), iv_spec(["educ", *CONTROLS], PARENTS), "motheduc") is None


def test_a_variable_the_data_no_longer_has_is_named(mroz):
    for frame in (mroz.drop(columns="lwage"), mroz.drop(columns="motheduc")):
        error = refused(estimated, frame, iv_spec(["educ"], ["motheduc"]))
        assert error.kind == "bad-request" and error.message.startswith("The data has no variable called")


def test_judging_an_instrument_says_nothing_of_how_the_outcome_moves_with_it(mroz):
    """An outcome that the instruments fit exactly, or that never moves, is estimate's to refuse, and any other values
    of the outcome on the same rows leave the answer as it is."""
    rng = np.random.default_rng(8)
    noise = pd.Series(rng.normal(size=len(mroz)), mroz.index)
    frame = mroz.assign(a=noise, b=mroz.lwage - noise)
    spec = iv_spec(["educ"], ["a", "b"])
    assert "fit lwage exactly" in refused(estimated, frame, spec, recorded=[]).message
    assert judged(frame, spec, "b", {}, []) is None
    flat = frame.assign(lwage=frame.lwage.where(frame.lwage.isna(), 1.0))
    assert judged(flat, spec, "b", {}, []) is None
    collinear = iv_spec(["educ", "exper"], ["motheduc", "twice"])
    said = set()
    for _ in range(5):
        values = pd.Series(rng.permutation(mroz.lwage.to_numpy()), mroz.index).where(mroz.lwage.notna(), 0.5)
        drawn = mroz.assign(lwage=values.where(mroz.lwage.notna()), twice=2 * mroz.exper)
        said.add(refused(judged, drawn, collinear, "twice", {}, []).message)
        assert judged(drawn, iv_spec(["educ"], ["motheduc"]), "motheduc", {}, []) is None
    assert len(said) == 1


def test_collinearity_is_judged_on_the_rows_the_model_would_use(mroz):
    """The copy differs from exper only where the wage is missing."""
    frame = mroz.assign(copy=mroz.exper.where(mroz.lwage.notna(), 7.0))
    assert refused(judged, frame, iv_spec(["educ", "exper"], ["copy"]), "copy").kind == "collinear"
    assert judged(frame, iv_spec(["educ"], ["copy"]), "copy") is None


def test_an_instrument_of_a_model_already_looked_at_is_judged_by_the_equation_alone(mroz):
    spec = iv_spec(["educ", "exper"], ["wage", "exper"])
    assert judged(mroz, spec, "wage", recorded=None) is None
    assert refused(judged, mroz, spec, "exper", recorded=None).kind == "bad-instrument"


@pytest.mark.parametrize("name", ["wage", "wagesq", "lwage2", "twice"])
def test_a_form_of_the_outcome_only_the_data_show_is_refused_too(mroz, name):
    """No recipe is recorded: each is found as 5.1 finds what is built from the variable of interest."""
    frame = mroz.assign(wagesq=mroz.wage**2, lwage2=mroz.lwage**2, twice=2 * mroz.lwage + 1)
    for spec in (iv_spec(["educ"], [name, "motheduc"]), iv_spec(["educ", name], ["motheduc"])):
        error = refused(estimated, frame, spec, recorded=[])
        assert (error.kind, error.fields) == ("bad-instrument", {"terms": [name]})
        assert "the first stage would show the result that waits for the lock" in error.message


def test_a_form_of_the_endogenous_regressor_only_the_data_show_is_refused_too(mroz):
    frame = mroz.assign(months=12 * mroz.educ, educ2=mroz.educ**2)
    assert refused(estimated, frame, iv_spec(["educ"], ["months"]), recorded=[]).kind == "bad-instrument"
    error = refused(estimated, frame, iv_spec(["educ", "educ2"], ["motheduc"]), recorded=[])
    assert (error.kind, error.fields) == ("bad-instrument", {"terms": ["educ2"]})


def test_what_the_outcome_or_the_endogenous_regressor_is_built_from_is_refused_by_its_records(mroz):
    """A recipe in a form the builder doesn't make, or one the column had before, is only in the records."""
    frame = mroz.assign(bin=(mroz.wage > 3) * 1.0, noise=np.arange(len(mroz)) % 7)
    recorded = [{"name": "lwage", "inputs": ["noise"]}, {"name": "bin", "inputs": ["noise"]}]
    for name in ("noise", "bin"):
        error = refused(estimated, frame, iv_spec(["educ"], [name]), columns={}, recorded=recorded)
        assert (error.kind, error.fields) == ("bad-instrument", {"terms": [name]})
    assert "bin and lwage are both built from noise, so" in error.message
    # city is endogenous because it is built from a column educ is built from.
    recorded = [{"name": "educ", "inputs": ["kidslt6"]}, {"name": "city", "inputs": ["kidslt6"]}]
    error = refused(estimated, frame, iv_spec(["educ", "city"], ["motheduc"]), columns={}, recorded=recorded)
    assert (error.kind, error.fields) == ("bad-instrument", {"terms": ["city"]})


def test_the_outcome_is_traced_however_far_back_or_on_its_relations_go(mroz):
    """Two records apart; a record and then the data; a column that makes the outcome with another; a term's recipe."""
    rng = np.random.default_rng(4)
    names = ["base", "mid", "other", "low"]
    frame = mroz.assign(**dict(zip(names, rng.normal(size=(4, len(mroz))), strict=True)), logged=np.log(mroz.age))
    frame = frame.assign(twice=2 * frame.mid + 1, made=frame.base * frame.other)
    chain = [{"name": "lwage", "inputs": ["mid"]}, {"name": "mid", "inputs": ["base"]}]
    onward = [{"name": "mid", "inputs": ["lwage"]}]
    dummies = [{"id": "d", "name": "cuts", "kind": "dummies", "inputs": ["lwage"], "params": {}}]
    dummies[0]["params"]["dummies"] = [{"name": "low"}]
    logged = [{"id": "l", "name": "logged", "kind": "log", "inputs": ["age"], "params": {"dropNonPositive": False}}]
    for name, outcome, recorded, recipes, says in [
        ("base", "lwage", chain, [], "lwage is built from base, so"),
        ("twice", "lwage", onward, [], "The data read as if twice and lwage were built one from the other or from"),
        ("base", "made", [], [], "The data read as if base and made were built one from the other or from"),
        ("low", "lwage", [], dummies, "low is built from lwage, so"),
        ("age", "logged", [], logged, "logged is the log of age, so"),
    ]:
        for spec in (
            iv_spec(["educ"], ["motheduc", name], outcome=outcome),
            iv_spec(["educ", name], ["motheduc"], outcome=outcome),
        ):
            error = refused(estimated, frame, spec, columns={}, recorded=recorded, recipes=recipes)
            assert (error.kind, error.fields) == ("bad-instrument", {"terms": [name]})
            assert says in error.message
            otherwise = f" If {name} weren't, nothing in the data can show it: leave {name} out, or estimate without"
            assert (otherwise in error.message) == says.startswith("The data read")


def schools() -> pd.DataFrame:
    """60 schools of 20 in 6 regions, with a number for each school and a pupil's own."""
    rng = np.random.default_rng(6)
    school = np.repeat(np.arange(60), 20)
    distance, size = (rng.permutation(600)[:60][school].astype(float) for _ in range(2))
    pupil, noise = rng.normal(size=(2, 1200))
    treated = (distance / 600 + rng.normal(size=60)[school] > 0.5) * 1.0
    level = (treated + rng.normal(size=60)[school]).round(1)
    region = (school // 10).astype(float)
    return pd.DataFrame(
        {"distance": distance, "size": size, "treated": treated, "level": level, "own": treated + pupil + noise}
        | {"pupil": pupil + distance / 600, "region": region, "place": school + 100.0}
    )


def test_a_relation_5_1_lets_the_user_call_chance_counts_for_the_outcome_and_not_for_the_endogenous_regressor():
    """A school's distance and size sit inside a school-level treatment's groups, or a school-level outcome's."""
    frame = schools()
    spec = iv_spec(["treated", "size"], ["distance"], endogenous="treated", outcome="own")
    assert allowed(frame, spec, "treated", {}, [])["n"] == 1200
    for regressors, instruments in ((["pupil", "treated"], ["distance"]), (["pupil", "distance"], ["own"])):
        spec = iv_spec(regressors, instruments, endogenous="pupil", outcome="level")
        error = refused(estimated, frame, spec, "pupil", {}, [])
        assert (error.kind, error.fields) == ("bad-instrument", {"terms": ["distance"]})


def test_a_band_of_the_outcome_is_refused_with_no_recipe_recorded(mroz):
    """Whatever order its codes are in, one band alone, two bands apart, the first of them beside a single value,
    with a group of one value, with some of it missing, and beside a log of what it bands."""
    frame = mroz.assign(band=mroz.hours // 500, middle=mroz.hours.between(1000, 1999) * 1.0)
    frame["apart"] = (mroz.hours.between(500, 999) | mroz.hours.between(1500, 1999)) * 1.0
    frame["low"] = (mroz.hours.between(1, 499) | mroz.hours.between(1500, 1999)) * 1.0
    frame = frame.assign(shuffled=frame.band * 3 % 11, some=frame.band.where(mroz.index % 7 > 0))
    frame["quarter"] = pd.qcut(mroz.wage, 4, labels=False)
    bands = [("hours", name) for name in ("band", "shuffled", "middle", "apart", "low", "some", "inlf")]
    bands.append(("lwage", "quarter"))
    for outcome, name in bands:
        for spec in (iv_spec(["educ"], ["motheduc", name]), iv_spec(["educ", name], ["motheduc"])):
            error = refused(estimated, frame, spec | {"outcome": outcome}, recorded=RECORDED)
            assert (error.kind, error.fields) == ("bad-instrument", {"terms": [name]})
            assert "the first stage would show the result that waits for the lock" in error.message


@pytest.mark.parametrize(
    ("stretches", "rows", "banded"),
    [
        ([5, 10, 10, 10, 5], 1, True),
        ([15, 9, 10, 10, 15], 1, False),
        ([15, 9, 10, 10, 15], 2, False),
        ([15, 10, 10, 10, 10, 15], 1, True),
        ([1, *[10] * 12, 1], 1, True),
        ([15, 10, 10, 10, 9, 10, 15], 1, False),
    ],
)
def test_a_dummy_whose_groups_take_turns_is_a_band_in_long_stretches_alone(stretches, rows, banded):
    """stretches: how many values of the outcome lie between the dummy's changes, each value on so many rows."""
    turns = np.repeat(np.arange(len(stretches)) % 2, stretches).repeat(rows) * 1.0
    y = np.arange(sum(stretches)).repeat(rows) * 1.0
    z, noise = np.random.default_rng(6).normal(size=(2, len(y)))
    frame = pd.DataFrame({"y": y, "x": z + noise, "z": z, "turns": turns})
    spec = iv_spec(["x", "turns"], ["z"], endogenous="x", outcome="y")
    if banded:
        assert refused(estimated, frame, spec, "x", {}, []).fields == {"terms": ["turns"]}
    else:
        assert allowed(frame, spec, "x", {}, [])["n"] == len(y)


def test_a_term_built_from_a_band_of_the_outcome_is_refused_as_the_band_is(mroz):
    """By a term's recipe and by a loaded column's record, one step away and two."""
    frame = mroz.assign(both=mroz.inlf * mroz.fatheduc, more=mroz.inlf * mroz.fatheduc * mroz.exper)
    recipe = {"id": "b", "name": "both", "kind": "interaction", "inputs": ["inlf", "fatheduc"], "params": {}}
    recorded = [{"name": "more", "inputs": ["both", "exper"]}]
    for name in ("both", "more"):
        for spec in (iv_spec(["educ"], [name]), iv_spec(["educ", name], ["motheduc"])):
            error = refused(estimated, frame, spec | {"outcome": "hours"}, recipes=[recipe], recorded=recorded)
            assert (error.kind, error.fields) == ("bad-instrument", {"terms": [name]})
            assert f"{name} is built from inlf, which reads as a form of hours, so the first stage" in error.message


def test_a_term_built_from_what_the_data_show_the_outcome_is_built_from_is_refused_as_that_is(mroz):
    """months comes from yrs by rounding, which no recipe records."""
    yrs = np.random.default_rng(3).uniform(1, 20, len(mroz)).round(2)
    frame = mroz.assign(yrs=yrs, months=(12 * yrs).round(), product=yrs * mroz.fatheduc)
    recipe = {"id": "p", "name": "product", "kind": "interaction", "inputs": ["yrs", "fatheduc"], "params": {}}
    for name in ("yrs", "product"):
        for spec in (iv_spec(["educ"], [name]), iv_spec(["educ", name], ["motheduc"])):
            error = refused(estimated, frame, spec | {"outcome": "months"}, recipes=[recipe], recorded=[])
            assert (error.kind, error.fields) == ("bad-instrument", {"terms": [name]})
    assert "product is built from yrs, which reads as a form of months" in error.message


def test_a_term_built_from_a_column_of_text_is_judged_beside_it(mroz):
    """No value of the outcome is in two places, and the places take turns too often to band it."""
    place = pd.Series(np.array(list("abc"))[mroz.hours % 3])
    frame = mroz.assign(place=place, b=(place == "b") * 1.0)
    recorded = [{"name": "b", "inputs": ["place"]}]
    assert allowed(frame, iv_spec(["educ", "b"], ["motheduc"], outcome="hours"), recorded=recorded)["n"] == 753


def test_a_control_built_from_a_column_gone_from_the_data_stays(mroz):
    recorded = [{"name": "age", "inputs": ["born"]}]
    assert allowed(mroz, iv_spec(["educ", "age"], ["motheduc"]), recorded=recorded)["n"] == 428


def test_any_number_of_ranges_and_a_number_that_turns_with_the_outcome_are_refused_with_no_recipe_recorded(mroz):
    hours = mroz.hours
    made = {"three": (hours // 300).isin([1, 3, 5]) * 1.0, "turns": (hours // 300 % 3).where(hours < 1800, 0) * 1.0}
    made |= {"distance": (hours - hours.mean()) ** 2, "wave": np.sin(hours / 700)}
    frame = mroz.assign(**made)
    for name in made:
        for spec in (iv_spec(["educ"], ["motheduc", name]), iv_spec(["educ", name], ["motheduc"])):
            error = refused(estimated, frame, spec | {"outcome": "hours"}, recorded=[])
            assert (error.kind, error.fields) == ("bad-instrument", {"terms": [name]})


def test_a_number_that_turns_too_soon_for_chance_is_no_form_of_the_outcome():
    y, z, noise = np.random.default_rng(7).normal(size=(3, 60))
    late = np.abs(np.argsort(np.argsort(y)) - 53.0)
    frame = pd.DataFrame({"y": y, "x": z + noise, "z": z, "late": late})
    assert allowed(frame, iv_spec(["x", "late"], ["z"], endogenous="x", outcome="y"), "x", {}, [])["n"] == 60


@pytest.mark.parametrize("sign", [1, -1])
def test_a_number_in_the_outcomes_own_order_or_its_reverse_is_refused_with_no_recipe_recorded(mroz, sign):
    """A function no recipe makes, the ranks, a function rounded until some values meet, and a term built from one, in
    a sample where no two wages are the same."""
    mroz = mroz.dropna(subset=["wage"]).drop_duplicates("wage")
    made = {"curve": np.arctan(mroz.wage / 7), "rank": mroz.wage.rank(), "rounded": np.sqrt(mroz.wage).round(4)}
    frame = mroz.assign(**{name: sign * values for name, values in made.items()})
    frame["product"] = frame.curve * mroz.fatheduc
    recipe = {"id": "p", "name": "product", "kind": "interaction", "inputs": ["curve", "fatheduc"], "params": {}}
    for name in (*made, "product"):
        for spec in (iv_spec(["educ"], ["motheduc", name]), iv_spec(["educ", name], ["motheduc"])):
            error = refused(estimated, frame, spec, recipes=[recipe], recorded=RECORDED)
            assert (error.kind, error.fields) == ("bad-instrument", {"terms": [name]})
            assert "the first stage would show the result that waits for the lock" in error.message
        error = refused(judged, frame, iv_spec(["educ"], ["motheduc", name]), name, recipes=[recipe])
        assert (error.kind, error.fields) == ("bad-instrument", {"terms": [name]})
    # Two rows out of the outcome's order are enough to stay.
    low, high = frame.wage.idxmin(), frame.wage.idxmax()
    frame.loc[[low, high], "curve"] = frame.loc[[high, low], "curve"].to_numpy()
    assert allowed(frame, iv_spec(["educ", "curve"], ["motheduc"]))["n"] == len(frame)


def test_two_series_that_grow_every_year_are_refused_beside_each_other(wooldridge_data):
    """consump's population and consumption, which the data can't tell from one made from the other."""
    spec = iv_spec(["i3", "pop"], ["inf"], endogenous="i3", outcome="rcons")
    error = refused(estimated, wooldridge_data("consump"), spec, "i3", {}, [])
    assert error.fields == {"terms": ["pop"]}


def test_the_outcomes_order_is_read_on_the_rows_used_and_on_every_row_that_has_both():
    y, z, noise = np.random.default_rng(12).normal(size=(3, 40))
    frame = pd.DataFrame({"y": y, "x": z + noise, "z": z, "c": np.arctan(y)})
    spec = iv_spec(["x", "c"], ["z"], endogenous="x", outcome="y")
    # Out of order in one row alone, which counts only while the model uses it.
    frame.loc[0, "c"] = 5
    assert allowed(frame, spec, "x", {}, [])["n"] == 40
    without = [(frame.assign(z=z).replace({"z": {z[0]: np.nan}}), spec), (frame, spec | {"excludeRows": [0]})]
    # In order in 40 rows, of which the model uses 6, and in 39 beside one that has no value.
    few = frame.assign(c=np.arctan(y), z=frame.z.where(frame.index < 6))
    without += [(few, spec), (few.assign(c=few.c.where(few.index != 20)), spec)]
    for each, model in without:
        assert refused(estimated, each, model, "x", {}, []).fields == {"terms": ["c"]}


@pytest.mark.parametrize(
    ("c", "refuses"),
    [
        ([1, 2, 4, 8, 16, 32, 64], True),
        ([1, 2, 4, 8, 16, 32], False),
        ([64, 32, 16, 8, 4, 2, 1], True),
        ([1, 1, 2, 4, 8, 16, 32], True),
        ([1, 1, 1, 2, 4, 8, 16], False),
        ([1, 1, 2, 2, 4, 4, 8], False),
        ([1, 1, 2, 2, 4, 4, 8, 8], True),
        ([1, 1, 1, 1, 1, 2, 2, 4, 4], False),
        ([1, 1, 1, 2, 2, 4, 4, 8], False),
    ],
)
def test_the_outcomes_order_counts_from_ten_tosses_of_a_coin(c, refuses):
    """2 x 1!.. / 7! is 1 in 2,520 and 2 / 6! 1 in 360; a pair alike halves 7 rows' to 1 in 1,260, three make it 1 in
    420, three pairs 1 in 315 and four pairs in 8 rows 1 in 1,260; five and two pairs in 9 rows are 1 in 378, and three
    and two pairs in 8 rows 1 in 840."""
    n = len(c)
    z, noise = np.random.default_rng(13).normal(size=(2, n))
    frame = pd.DataFrame({"y": np.arange(n) ** 1.5, "x": z + noise, "z": z, "c": np.array(c, float)}).sample(
        frac=1, random_state=1, ignore_index=True
    )
    spec = iv_spec(["x", "c"], ["z"], endogenous="x", outcome="y")
    if refuses:
        assert refused(estimated, frame, spec, "x", {}, []).fields == {"terms": ["c"]}
    else:
        assert allowed(frame, spec, "x", {}, [])["n"] == n


def test_a_column_the_outcome_is_a_function_of_is_refused_though_it_splits_the_outcomes_ties(mroz):
    """Whether someone works at all or part time, beside hours; income cut off at a top or put in brackets, beside
    income; and a term built from such a column. A few hours that break the rule are enough to stay."""
    frame = mroz.assign(part=mroz.hours.between(1, 999) * 1.0, top=mroz.faminc.clip(upper=60_000))
    frame = frame.assign(bracket=np.sqrt(mroz.faminc // 10_000), hours_age=mroz.hours * mroz.age)
    recipe = {"id": "p", "name": "hours_age", "kind": "interaction", "inputs": ["hours", "age"], "params": {}}
    sources = [("inlf", "hours"), ("part", "hours"), ("top", "faminc"), ("bracket", "faminc"), ("inlf", "hours_age")]
    for outcome, name in sources:
        for spec in (iv_spec(["educ"], ["motheduc", name]), iv_spec(["educ", name], ["motheduc"])):
            error = refused(estimated, frame, spec | {"outcome": outcome}, columns={}, recipes=[recipe], recorded=[])
            assert (error.kind, error.fields) == ("bad-instrument", {"terms": [name]})
            assert "the first stage would show the result that waits for the lock" in error.message
        spec = iv_spec(["educ"], ["motheduc", name], outcome=outcome)
        error = refused(judged, frame, spec, name, columns={}, recipes=[recipe], recorded=[])
        assert (error.kind, error.fields) == ("bad-instrument", {"terms": [name]})
    broken = frame.assign(hours=frame.hours.where(frame.index >= 3, 0.5))
    broken.loc[broken.index[-3:], "hours"] = 0.5
    spec = iv_spec(["educ", "hours"], ["motheduc"], outcome="inlf")
    assert allowed(broken, spec, columns={}, recorded=[])["n"] == 753


@pytest.mark.parametrize(
    ("y", "refuses"),
    [
        ([0] * 7 + [1] * 7, True),
        ([0] * 7 + [1] * 6, False),
        ([1] * 7 + [0] * 7, True),
        ([0] * 5 + [1] * 8 + [0] * 5, True),
        ([1] * 4 + [0] * 8 + [1] * 5, True),
        ([0] * 4 + [1] * 7 + [0] * 5, False),
        ([1] * 5 + [0] * 5 + [1] * 5 + [0] * 5, False),
        ([1, 1, 1, 1, 2, 2, 2, 3, 3, 3], True),
        ([1, 1, 1, 2, 2, 2, 3, 3, 3], False),
        ([1, 1, 1, 1, 3, 3, 3, 3, 2, 2, 2, 2], False),
    ],
)
def test_an_outcome_that_is_a_function_of_a_column_counts_from_ten_tosses_of_a_coin(y, refuses):
    """7 rows and 7 fall so by chance 2 times in 3,432, and 7 and 6 2 in 1,716. A stretch of 8 rows in 18 lies whole 18
    times in 43,758, one of 8 in 17 17 in 24,310 and one of 7 in 16 16 in 11,440. Groups of 4, 3 and 3 are in order 2
    times in 4,200, and three of 3 2 in 1,680. Two stretches, or three groups out of order, are what a city's or a
    school's outcome has beside any other number of theirs."""
    n = len(y)
    z, noise = np.random.default_rng(14).normal(size=(2, n))
    frame = pd.DataFrame({"y": np.array(y, float), "score": np.arange(n) ** 1.5 + 0.5, "z": z, "x": z + noise})
    spec = iv_spec(["x", "score"], ["z"], endogenous="x", outcome="y")
    if refuses:
        assert refused(estimated, frame, spec, "x", {}, []).fields == {"terms": ["score"]}
    else:
        assert allowed(frame, spec, "x", {}, [])["n"] == n


def test_a_citys_outcome_stays_beside_another_number_of_its_city(wooldridge_data):
    """mlb1's share of whites in a city, which its income tells but in no order."""
    spec = iv_spec(["years", "pcinc"], ["runsyr"], endogenous="years", outcome="percwhte")
    assert allowed(wooldridge_data("mlb1"), spec, "years", {}, [])["n"] == 330


def test_text_has_no_order_to_share_with_the_outcome():
    """A term recorded as built from codes that sort as the outcome does."""
    y, z, noise = np.random.default_rng(15).normal(size=(3, 40))
    code = [f"c{rank:02}" for rank in np.argsort(np.argsort(y))]
    frame = pd.DataFrame({"y": y, "x": z + noise, "z": z, "code": code, "term": z * noise})
    recorded = [{"name": "term", "inputs": ["code"]}]
    spec = iv_spec(["x", "term"], ["z"], endogenous="x", outcome="y")
    assert allowed(frame, spec, "x", {}, recorded)["n"] == 40
    frame["y"] = (y > 0) * 1.0
    assert allowed(frame, spec, "x", {}, recorded)["n"] == 40


@pytest.mark.parametrize(
    ("n", "control", "refuses"),
    [
        (12, lambda rank: (rank // 4 == 1) * 1.0, True),
        (11, lambda rank: (rank // 4 == 1) * 1.0, False),
        (60, lambda rank: np.abs(rank - 10.0), True),
        (60, lambda rank: np.abs(rank - 9.0), False),
        (60, lambda rank: np.abs(rank - 49.0), True),
        (60, lambda rank: np.abs(rank - 50.0), False),
    ],
    ids=["middle of 12", "middle of 11", "turns at 10", "turns at 9", "turns 10 from the end", "turns 9 from the end"],
)
def test_a_band_takes_ten_rows_past_its_groups_and_a_turn_ten_values_on_each_side(n, control, refuses):
    y, z, noise = np.random.default_rng(11).normal(size=(3, n))
    frame = pd.DataFrame({"y": y, "x": z + noise, "z": z, "c": control(np.argsort(np.argsort(y)))})
    spec = iv_spec(["x", "c"], ["z"], endogenous="x", outcome="y")
    if refuses:
        assert refused(estimated, frame, spec, "x", {}, []).fields == {"terms": ["c"]}
    else:
        assert allowed(frame, spec, "x", {}, [])["n"] == n


def test_a_control_whose_groups_happen_to_hold_the_outcome_is_no_band_of_it(wooldridge_data):
    """A region around a number for each school, and CEOSAL2's college, which 5 CEOs lack: no salary they share."""
    frame = schools().assign(place=lambda rows: (rows.place * 37) % 101)
    spec = iv_spec(["pupil", "region"], ["own"], endogenous="pupil", outcome="place")
    assert allowed(frame, spec, "pupil", {}, [])["n"] == 1200
    firms = wooldridge_data("ceosal2")
    spec = iv_spec(["ceoten", "college", "age"], ["comten"], endogenous="ceoten", outcome="salary")
    assert allowed(firms, spec, "ceoten", {}, [])["n"] == 177


def test_a_control_whose_few_repeats_fall_inside_a_rare_outcomes_groups_by_chance_stays(wooldridge_data):
    """CEOSAL2's salary: the few CEOs who share one all went to college, as 172 of the 177 did."""
    firms = wooldridge_data("ceosal2")
    for regressors, instruments in ((["ceoten", "salary", "age"], ["comten"]), (["ceoten", "age"], ["salary"])):
        spec = iv_spec(regressors, instruments, endogenous="ceoten", outcome="college")
        assert allowed(firms, spec, "ceoten", {}, [])["n"] == 177
    # A score the outcome marks the top of has as few repeats, and what it says of the outcome isn't chance.
    scored = firms.assign(top=(firms.salary >= firms.salary.nlargest(5).min()) * 1.0)
    spec = iv_spec(["ceoten", "age"], ["salary"], endogenous="ceoten", outcome="top")
    assert refused(estimated, scored, spec, "ceoten", {}, []).fields == {"terms": ["salary"]}


@pytest.mark.parametrize("built", [False, True])
def test_a_control_a_rare_mark_bands_is_refused_however_few_its_repeats(built):
    """The mark is on the two highest scores of 60 people, 24 of whom share theirs with another. It is the outcome or
    what the outcome is built from, and the same two marks on scores taken at random are chance."""
    rng = np.random.default_rng(0)
    own = rng.permutation(60)
    own[:12] = own[12:24]
    noise, z, error = rng.normal(size=(3, 60))

    def frame(marked) -> pd.DataFrame:
        mark = np.isin(own, marked) * 1.0
        columns = {"mark": mark, "y": 2 * mark + noise} if built else {"y": mark}
        return pd.DataFrame(columns | {"own": own, "x": z + error, "z": z})

    recorded = [{"name": "y", "inputs": ["mark"]}] if built else []
    spec = iv_spec(["x", "own"], ["z"], endogenous="x", outcome="y")
    scores = np.unique(own)
    assert refused(estimated, frame(scores[-2:]), spec, "x", {}, recorded).fields == {"terms": ["own"]}
    assert allowed(frame(scores[[15, 30]]), spec, "x", {}, recorded)["n"] == 60


@pytest.mark.parametrize("nests", [False, True])
def test_a_nesting_in_what_the_outcome_is_built_from_counts_as_one_in_the_outcome_does(nests):
    """30 pairs, two of which have the outcome, say little of it, but of a tier each pair shares they say all."""
    rng = np.random.default_rng(8)
    own, z, noise = np.arange(30).repeat(2), *rng.normal(size=(2, 60))
    tier = rng.permutation(30)[own] % 3 if nests else rng.integers(0, 3, 60)
    y = np.isin(own, (4, 21)) * 1.0
    frame = pd.DataFrame({"y": y, "tier": tier, "own": own * 7 % 31, "x": z + noise, "z": z})
    spec = iv_spec(["x", "own"], ["z"], endogenous="x", outcome="y")
    recorded = [{"name": "y", "inputs": ["tier"]}]
    if nests:
        assert refused(estimated, frame, spec, "x", {}, recorded).fields == {"terms": ["own"]}
    else:
        assert allowed(frame, spec, "x", {}, recorded)["n"] == 60


def test_a_number_that_a_rare_school_level_outcome_holds_past_chance_is_refused():
    """Each school's own number, where one school in ten has the outcome, whichever they are."""
    frame = schools().assign(rare=lambda rows: rows.place.isin([103, 117, 122, 141, 150, 158]) * 1.0)
    spec = iv_spec(["pupil"], ["distance"], endogenous="pupil", outcome="rare")
    assert refused(estimated, frame, spec, "pupil", {}, []).fields == {"terms": ["distance"]}


def test_a_dummy_for_one_row_is_refused_naming_the_row_whatever_the_data_seem_to_show(mroz):
    """Of any column whose value in that row no other row has, the dummy is both a band and a category."""
    working = mroz.dropna(subset=["lwage"]).reset_index(drop=True)
    for column in ("hours", "educ"):
        row = working.index[~working[column].duplicated(keep=False)][0]
        frame = working.assign(one=(working.index == row) * 1.0, other=(working.index != row) * 1.0)
        for name in ("one", "other"):
            for spec in (iv_spec(["educ"], ["motheduc", name]), iv_spec(["educ", name], ["motheduc"])):
                error = refused(estimated, frame, spec | {"outcome": "hours"}, recorded=[])
                assert error.kind == "bad-request"
                assert error.message.startswith(
                    f"The first stage fits row {row + 1} exactly (leverage 1): {name} can't"
                )
    # A second such row that a missing value leaves out changes nothing.
    twin = frame[frame.one == 1].assign(motheduc=np.nan)
    spec = iv_spec(["educ", "one"], ["motheduc"], outcome="hours")
    error = refused(estimated, pd.concat([frame, twin], ignore_index=True), spec, recorded=[])
    assert "exactly (leverage 1): one can't" in error.message
    # But not a copy of an outcome that itself marks one row.
    frame["copy"] = frame.one
    spec = iv_spec(["educ"], ["copy"], outcome="one")
    assert refused(estimated, frame, spec, recorded=[]).fields == {"terms": ["copy"]}


@pytest.mark.parametrize("ones", [20, 21])
def test_a_nesting_counts_from_ten_tosses_of_a_coin(ones):
    """Ten pairs that each agree on the outcome are ten tosses when half of the 42 rows have it, and fewer otherwise."""
    rng = np.random.default_rng(5)
    own = np.append(np.arange(10).repeat(2), np.arange(10, 32))
    y = np.append(own[:20] % 2, np.arange(22) < ones - 10) * 1.0
    frame = pd.DataFrame({"y": y, "own": own * 37 % 101 * 1.0, "z": rng.normal(size=42)})
    frame["x"] = frame.z + rng.normal(size=42)
    spec = iv_spec(["x", "own"], ["z"], endogenous="x", outcome="y")
    if ones == 21:
        assert refused(estimated, frame, spec, "x", {}, []).fields == {"terms": ["own"]}
    else:
        assert allowed(frame, spec, "x", {}, [])["n"] == 42


def test_a_control_with_hardly_two_rows_alike_or_a_rare_dummy_is_no_band_of_the_outcome():
    """Of an outcome no two rows share, every group of a control holds values no other does."""
    rng = np.random.default_rng(4)
    y, z, noise = rng.normal(size=(3, 60))
    control = np.append(np.arange(59.0), 58)[rng.permutation(60)]
    rare = np.isin(np.argsort(np.argsort(y)), (5, 58, 59)) * 1.0
    frame = pd.DataFrame({"y": y, "x": z + noise, "z": z, "control": control, "rare": rare})
    for name in ("control", "rare"):
        assert allowed(frame, iv_spec(["x", name], ["z"], endogenous="x", outcome="y"), "x", {}, [])["n"] == 60


def test_a_control_that_nearly_sorts_the_outcome_is_no_band_of_it():
    """A treatment worth five times the noise, whose rows overlap the others' at one place in the outcome's order."""
    rng = np.random.default_rng(6)
    treated = np.repeat([0.0, 1.0], 100)
    y = np.sort(rng.normal(size=200)) + 5 * treated
    y[99], y[100] = y[100], y[99]
    z, noise = rng.normal(size=(2, 200))
    frame = pd.DataFrame({"y": y, "x": z + noise, "z": z, "treated": treated})
    spec = iv_spec(["x", "treated"], ["z"], endogenous="x", outcome="y")
    assert allowed(frame, spec, "x", {}, [])["n"] == 200


def test_an_offer_whose_outcome_is_0_without_it_and_for_some_with_it_stays_an_instrument_in_a_file_sorted_by_it():
    """In 16 rows, because in more the sort by the outcome mixes the ones it is 0 for."""
    offer = np.repeat([0.0, 1.0], 8)
    spent = np.maximum(np.arange(16) - 10.0, 0)
    frame = pd.DataFrame({"y": spent, "x": offer + np.random.default_rng(5).normal(size=16), "offer": offer})
    spec = iv_spec(["x"], ["offer"], endogenous="x", outcome="y")
    assert allowed(frame, spec, "x", {}, [])["n"] == 16


def test_what_the_endogenous_regressor_is_built_from_stays_unless_the_data_show_it_is_the_same_variable(mroz):
    frame = mroz.assign(educ_age=mroz.educ * mroz.age, educ2=mroz.educ**2)
    recorded = [{"name": "educ_age", "inputs": ["educ", "age"]}, {"name": "educ2", "inputs": ["educ"]}]
    spec = iv_spec(["educ_age", "educ", "age"], ["motheduc"], endogenous="educ_age")
    assert allowed(frame, spec, "educ_age", recorded=recorded)["n"] == 428
    error = refused(
        estimated, frame, iv_spec(["educ2", "educ"], ["motheduc"], endogenous="educ2"), "educ2", recorded=recorded
    )
    assert error.message.startswith("educ2 is built from educ, so educ is endogenous too")


def test_a_model_already_looked_at_is_not_judged_again(mroz):
    """Neither by a recipe recorded after the look (rule 5) nor by the data."""
    recorded = [{"name": "motheduc", "inputs": ["educ"]}]
    for name in ("motheduc", "wagesq"):
        frame, spec = mroz.assign(wagesq=mroz.wage**2), iv_spec(["educ"], [name])
        assert refused(estimated, frame, spec, recorded=recorded).kind == "bad-instrument"
        assert estimated(frame, spec, recorded=None)["n"] == 428


@pytest.mark.parametrize(
    ("regressors", "instruments", "terms"),
    [
        (["educ", "exper"], ["motheduc", "fatheduc", "parents"], {"motheduc", "fatheduc", "parents"}),
        (["educ", "exper", "age"], ["both"], {"exper", "age", "both"}),
        (["educ", "exper", "age", "both"], ["motheduc"], {"exper", "age", "both"}),
        (["educ", "exper"], ["ones"], {"const", "ones"}),
        (["educ", "exper", "whole"], ["motheduc"], {"educ", "exper", "whole"}),
    ],
)
def test_collinear_instruments_are_named_as_2sls_3s(mroz, regressors, instruments, terms):
    frame = mroz.assign(parents=mroz.motheduc + mroz.fatheduc, both=mroz.exper + mroz.age, ones=1.0)
    frame = frame.assign(whole=mroz.educ + mroz.exper)
    error = refused(estimated, frame, iv_spec(regressors, instruments), recorded=[])
    assert (error.kind, set(error.fields.get("terms", []))) == ("collinear", terms)
    assert "2SLS.3" in error.message


def test_instruments_that_do_not_move_the_regressor_or_fit_it_exactly_are_refused():
    rng = np.random.default_rng(2)
    z = np.tile([1.0, -1, 1, -1], 50)
    x = np.repeat(rng.normal(size=100), 2)
    frame = pd.DataFrame({"x": x, "z": z, "y": rng.normal(size=200), "a": rng.normal(size=200)})
    spec = iv_spec(["x"], ["z"], endogenous="x", outcome="y")
    error = refused(estimated, frame, spec, "x", {}, [])
    assert error.kind == "bad-request" and "doesn't move x at all" in error.message
    exact = frame.assign(b=frame.x - frame.a)
    error = refused(estimated, exact, iv_spec(["x"], ["a", "b"], endogenous="x", outcome="y"), "x", {}, [])
    assert error.kind == "bad-request" and "there is no first stage to show" in error.message


def test_an_instrument_that_moves_nothing_is_refused_beside_near_copies_whose_rounding_looks_like_a_move():
    """z and x share only w's gap to its copy, so with both in z moves x by exactly nothing, and rounding by up to the
    condition number times a double's precision."""
    signs = np.tile([[1.0, 1, -1, -1], [1, -1, 1, -1]], 10)
    for seed in range(10):
        w, gap, p, q = np.round(np.random.default_rng(seed).normal(size=(4, 10)) * 1024).repeat(4, axis=1) / 1024
        frame = pd.DataFrame({"w": w, "copy": w + 2.0**-18 * gap, "x": gap + p * signs[0], "z": gap + q * signs[1]})
        frame["y"] = np.random.default_rng(seed).normal(size=40)
        spec = iv_spec(["x", "w", "copy"], ["z"], endogenous="x", outcome="y")
        assert "doesn't move x at all" in refused(estimated, frame, spec, "x", {}, None).message


def test_an_instrument_that_moves_the_regressor_beside_near_copies_is_not_said_not_to():
    """The copies are 1e-12 apart, which leaves no SE or F to trust, but an exact first stage has an F of 20 or more."""
    for seed in range(10):
        rng = np.random.default_rng(seed)
        w, gap, z, u, e = np.round(rng.normal(size=(5, 40)) * 1024) / 1024
        frame = pd.DataFrame({"w": w, "copy": w + 2.0**-40 * gap, "z": z, "x": z + u, "y": u + e})
        spec = iv_spec(["x", "w", "copy"], ["z"], endogenous="x", outcome="y")
        assert "kind" in allowed(frame, spec, "x", {}, None)["firstStage"]["f"]


@pytest.mark.parametrize(("move", "refuses"), [(2.0**-46, False), (2.0**-51, True)])
def test_an_instrument_moves_the_regressor_from_four_times_a_doubles_precision(move, refuses):
    z, w = np.tile([-1.0, 1], 32), np.tile([-1.0, -1, 1, 1], 16)
    frame = pd.DataFrame({"x": w + move * z, "z": z, "y": w + np.random.default_rng(1).normal(size=64)})
    spec = iv_spec(["x"], ["z"], endogenous="x", outcome="y")
    if refuses:
        assert "doesn't move x at all" in refused(estimated, frame, spec, "x", {}, None).message
    else:
        assert "unavailable" in allowed(frame, spec, "x", {}, None)["by"]["x"]


def test_an_instrument_that_moves_only_the_last_digits_of_a_regressor_at_a_high_level_is_refused():
    signs = np.tile([[1.0, 1, -1, -1], [1, -1, 1, -1]], 10)
    for seed in range(10):
        rng = np.random.default_rng(seed)
        p, q = rng.normal(size=(2, 10)).repeat(4, axis=1)
        frame = pd.DataFrame({"x": 1e9 + p * signs[0] + rng.uniform(-1e-7, 1e-7, 40), "z": q * signs[1]})
        frame["y"] = rng.normal(size=40)
        spec = iv_spec(["x"], ["z"], endogenous="x", outcome="y")
        assert "doesn't move x at all" in refused(estimated, frame, spec, "x", {}, None).message


def test_a_first_stages_reasons_name_the_regressor_it_explains(mroz):
    """educ is 12 for everyone in the base group and in the south, so their robust SEs are zero."""
    region, rng = np.repeat(np.arange(4), 75), np.random.default_rng(3)
    frame = pd.DataFrame({"educ": np.where(region > 1, rng.normal(12, 2, 300), 12), "lwage": rng.normal(size=300)})
    frame = frame.assign(south=(region == 1) * 1.0, east=(region == 2) * 1.0, west=(region == 3) * 1.0)
    first = allowed(frame, iv_spec(["educ"], ["south", "east", "west"]), recorded=None)["firstStage"]
    assert "because educ doesn't vary in the rows that decide" in first["coefs"][0]["unavailable"]
    assert first["f"]["unavailable"].startswith("These terms or educ vary too little for HC1 SEs to test them")
    assert "as when educ is the same for everyone in two of the groups" in first["f"]["unavailable"]


def test_a_cluster_of_one_row_where_there_are_as_many_clusters_as_leave_the_f_barely_possible_is_named():
    rng = np.random.default_rng(1)
    a, b, c, u, e = rng.normal(size=(5, 200))
    frame = pd.DataFrame({"a": a, "b": b, "c": c, "x": a + b + c + u, "y": u + e, "g": np.arange(200) % 3})
    frame.loc[0, "g"] = 3
    spec = iv_spec(["x"], ["a", "b", "c"], "cluster", by="g", endogenous="x", outcome="y")
    f = allowed(frame, spec, "x", {}, None)["firstStage"]["f"]
    assert f["kind"] == "too-few-clusters"
    assert f["unavailable"].endswith("or there are hardly more clusters than terms and one is a single row.")


def test_a_clustered_first_stages_reason_names_the_regressor_too():
    group, rng = np.repeat(np.arange(60), 5), np.random.default_rng(3)
    region = group % 4
    frame = pd.DataFrame({"x": np.where(region > 1, rng.normal(12, 2, 300), 12), "y": rng.normal(size=300), "g": group})
    frame = frame.assign(**{f"r{i}": (region == i) * 1.0 for i in (1, 2, 3)})
    spec = iv_spec(["x"], ["r1", "r2", "r3"], "cluster", by="g", endogenous="x", outcome="y")
    first = allowed(frame, spec, "x", {}, None)["firstStage"]
    assert first["coefs"][0]["unavailable"].startswith("There is no clustered SE, because x doesn't vary between")


def test_an_endogeneity_test_one_cluster_decides_says_so(mroz):
    working = mroz.dropna(subset=["lwage"]).reset_index(drop=True).assign(g=lambda rows: rows.index % 40)
    frame = working.assign(z=(working.g == 3) * working.motheduc)
    error = refused(ran, frame, iv_spec(["educ"], ["z"], "cluster", by="g"), "endogeneity")
    assert error.kind == "no-test"
    assert error.message.startswith("One cluster's rows alone decide this test")


def test_too_few_rows_for_the_first_stage_are_refused_by_its_own_count(mroz):
    """The equation has 4 coefficients, so its 5 rows would do; the first stage has 5."""
    spec = iv_spec(["educ", *CONTROLS], PARENTS)
    message = refused(estimated, mroz.head(5), spec).message
    assert message.startswith("The first stage, educ on motheduc, fatheduc, exper and expersq, has 5 coefficients and")
    assert estimated(mroz.iloc[20:26], spec)["n"] == 6


def test_clusters_are_counted_against_the_equations_slopes_and_not_the_first_stages(mroz):
    """4 clusters: enough for the equation's 3 slopes or 1, whatever the first stage's 4 can and can't be tested on."""
    frame = mroz.assign(age=mroz.index % 4, few=mroz.index % 3)
    for regressors, instruments in ((["educ", *CONTROLS], PARENTS), (["educ"], [*PARENTS, "huseduc", "city"])):
        rows, theirs = reference(frame, regressors, instruments, "cluster")
        result = allowed(frame, iv_spec(regressors, instruments, "cluster"))
        order = in_order(regressors)
        check_coefs(result["coefs"], theirs.params[order], theirs.cov.loc[order, order], 3)
        check_f(result["f"], theirs.params, theirs.cov, regressors, 3)
        terms = [*regressors[1:], *instruments]
        for part, outcome in (("firstStage", "educ"), ("reducedForm", "lwage")):
            on = native(rows, outcome, terms, "cluster", rows.age)
            named = {"Intercept": "const"}
            params, covariance = on.params.rename(named), on.cov_params().rename(index=named, columns=named)
            check_coefs(result[part]["coefs"], params, covariance, 3)
            if len(instruments) == 2:
                check_f(result[part]["f"], params, covariance, instruments, 3)
            else:
                assert result[part]["f"] == {
                    "kind": "too-few-clusters",
                    "unavailable": "Clustered SEs can only test fewer terms together than there are clusters. Here "
                    "there are 4 clusters and 4 terms.",
                }
        assert ("weak" in result["firstStage"]) == (len(instruments) == 2)
    two = allowed(mroz.assign(age=mroz.index % 2), iv_spec(["educ"], PARENTS, "cluster"))
    assert two["firstStage"]["f"]["unavailable"].endswith("Here there are 2 clusters and 2 terms.")
    rng, firm = np.random.default_rng(1), np.arange(200) % 4
    z = np.where(firm < 2, rng.normal(size=200), 0)
    of = pd.DataFrame({"x": z + rng.normal(size=200), "z": z, "c": firm == 2, "d": firm == 3, "age": firm}).astype(
        float
    )
    of["y"] = of.x + rng.normal(size=200)
    enough = allowed(of, iv_spec(["x"], ["z", "c", "d"], "cluster", endogenous="x", outcome="y"), "x", {}, [])
    assert enough["firstStage"]["f"]["unavailable"].startswith("These terms vary in too few of the clusters")
    error = refused(estimated, frame, iv_spec(["educ", *CONTROLS], PARENTS, "cluster", by="few"))
    assert error.kind == "bad-request" and "few has 3 here and the model has 3." in error.message


def test_a_model_that_fits_the_outcome_exactly_is_refused(mroz):
    frame = mroz.assign(made=2 * mroz.educ + mroz.exper)
    error = refused(estimated, frame, iv_spec(["educ", "exper"], PARENTS, outcome="made"), recorded=[])
    assert error.kind == "bad-request" and "fit made exactly" in error.message


def test_instruments_that_fit_the_outcome_exactly_are_named_and_not_the_equations_regressors(mroz):
    """Two that add up to it, alone and with a control."""
    noise = np.random.default_rng(3).normal(size=len(mroz))
    frame = mroz.assign(a=noise, b=mroz.lwage - noise, c=mroz.lwage - noise - mroz.exper)
    for regressors, last, names in ((["educ"], "b", "a and b"), (["educ", "exper"], "c", "a, c and exper")):
        error = refused(estimated, frame, iv_spec(regressors, ["a", last]))
        assert error.kind == "bad-request"
        assert error.message.startswith(f"{names} fit lwage exactly in these rows, with no residual left")
    twice = mroz.assign(twice=2 * mroz.educ)
    message = refused(estimated, twice, iv_spec(["educ"], ["twice"]), recorded=None).message
    assert message.startswith("twice fits educ exactly in these rows, so 2SLS is OLS here")


@pytest.mark.parametrize(
    ("fitted", "says"), [("x", "there is no first stage to show"), ("y", "the reduced form's standard errors")]
)
def test_an_exact_fit_that_near_copies_hide_blames_the_instruments_too(fitted, says):
    """fitted is 2**34 times the gap between the two instruments, which rounding leaves a residual on most seeds."""
    for seed in range(30):
        a, b, other = np.round(np.random.default_rng(seed).normal(size=(3, 20)) * 1024) / 1024
        frame = pd.DataFrame({"a": a, "a2": a + 2.0**-34 * b, "x": a + other, "y": other} | {fitted: b})
        error = refused(estimated, frame, iv_spec(["x"], ["a", "a2"], endogenous="x", outcome="y"), "x", {}, [])
        assert error.kind == "bad-request"
        assert error.message.startswith(f"a and a2 fit {fitted} exactly in these rows") and says in error.message


def test_a_test_or_f_the_data_cannot_give_says_why(mroz):
    """Two instruments that are 1 for the same two clusters only can't be tested together under clustered SEs."""
    rows = mroz.dropna(subset=["lwage"]).reset_index(drop=True)
    group = rows.index % 40
    noise = np.random.default_rng(8).normal(size=(2, len(rows)))
    here = group < 2
    frame = rows.assign(group=group, a=here * noise[0], b=here * noise[1], c=here * noise[0] * noise[1])
    result = estimated(frame, iv_spec(["educ"], ["a", "b", "c"], "cluster", by="group"))
    for part in ("firstStage", "reducedForm"):
        assert result[part]["f"]["kind"] == "too-few-clusters"
    assert "weak" not in result["firstStage"]
    few = mroz.iloc[20:24]
    error = refused(ran, few, iv_spec(["educ", "exper"], ["motheduc"]), "endogeneity")
    assert error.kind == "no-test" and "more than 4 rows" in error.message
