"""2SLS, its two regressions on the instruments, its tests and its refusals (P2.3), against Wooldridge's Examples 15.5,
15.7 and 15.8, statsmodels' IV2SLS for classical SEs, linearmodels for robust and clustered ones, and native OLS for the
first stage, the reduced form and the endogeneity test."""

import numpy as np
import pandas as pd
import pytest
import statsmodels.api as sm
import statsmodels.formula.api as smf
from linearmodels.iv import IV2SLS
from reference import close, native, printed
from scipy import stats
from statsmodels.sandbox.regression.gmm import IV2SLS as ClassicalIV

from ceteris_engine import EngineError
from ceteris_engine.regression import iv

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


def ran(frame, spec, kind, **test) -> dict:
    return iv.run_test(frame, spec, {"kind": kind, **test}, smaller=None)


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
    # 2.8 times the SE, as a percentage since the outcome is a log.
    close(result["mde"]["value"], 100 * np.expm1(2.8 * theirs.std_errors["educ"]))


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


# The instrument tests


def test_example_15_8s_overidentification_statistic(mroz):
    test = ran(mroz, iv_spec(["educ", *CONTROLS], [*PARENTS, "huseduc"], "classical"), "overid")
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
    nested = iv.run_test(mroz, spec, {"kind": "nested", "against": {"runId": "r1", "spec": smaller}}, smaller=mroz)
    assert (nested["statistic"], nested["against"]) == (joint["statistic"], "r1")


def test_a_nested_test_refuses_an_instrument_whose_values_changed(mroz):
    against = {"runId": "r1", "spec": iv_spec(["educ"], PARENTS)}
    changed = mroz.assign(motheduc=mroz.motheduc + 1)
    spec = iv_spec(["educ", *CONTROLS], PARENTS)
    error = refused(iv.run_test, mroz, spec, {"kind": "nested", "against": against}, smaller=changed)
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
    assert not {"leverage", "cooks", "studentized", "influential"} & set(plots)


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


# Refusals


@pytest.mark.parametrize(
    ("instruments", "regressors", "terms", "says"),
    [
        (["exper", "motheduc"], ["educ", *CONTROLS], ["exper"], "exper can't be an instrument. It is already in the"),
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
    # educ_exper is endogenous because it is built from a column educ is built from.
    recorded = [{"name": "educ", "inputs": ["kidslt6"]}, {"name": "city", "inputs": ["kidslt6"]}]
    error = refused(estimated, frame, iv_spec(["educ", "city"], ["motheduc"]), columns={}, recorded=recorded)
    assert (error.kind, error.fields) == ("bad-instrument", {"terms": ["city"]})


@pytest.mark.parametrize(
    ("regressors", "instruments", "terms"),
    [
        (["educ", "exper"], ["motheduc", "fatheduc", "parents"], {"motheduc", "fatheduc", "parents"}),
        (["educ", "exper", "age"], ["both"], {"exper", "age", "both"}),
        (["educ", "exper", "age", "both"], ["motheduc"], {"exper", "age", "both"}),
        (["educ", "exper"], ["ones"], {"const", "ones"}),
    ],
)
def test_collinear_instruments_are_named_as_2sls_3s(mroz, regressors, instruments, terms):
    frame = mroz.assign(parents=mroz.motheduc + mroz.fatheduc, both=mroz.exper + mroz.age, ones=1.0)
    error = refused(estimated, frame, iv_spec(regressors, instruments), recorded=[])
    assert (error.kind, set(error.fields["terms"])) == ("collinear", terms)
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
    assert error.kind == "bad-request" and "fit x exactly" in error.message


def test_too_few_rows_or_clusters_for_the_first_stage_are_refused(mroz):
    spec = iv_spec(["educ", *CONTROLS], PARENTS)
    assert "5 coefficients but only 5 complete rows" in refused(estimated, mroz.head(5), spec).message
    assert estimated(mroz.iloc[20:26], spec)["n"] == 6
    few = mroz.assign(age=mroz.index % 4)
    assert (
        "more clusters than slopes" in refused(estimated, few, iv_spec(["educ", *CONTROLS], PARENTS, "cluster")).message
    )


def test_a_model_that_fits_the_outcome_exactly_is_refused(mroz):
    frame = mroz.assign(made=2 * mroz.educ + mroz.exper)
    error = refused(estimated, frame, iv_spec(["educ", "exper"], PARENTS, outcome="made"), recorded=[])
    assert error.kind == "bad-request" and "fit made exactly" in error.message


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
