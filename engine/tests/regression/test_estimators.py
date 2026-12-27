"""What the engine answers for every estimator, asked as the app asks it: each test, reading, table and plot is the
estimator's own by native statsmodels or linearmodels, or a refusal in words, and never OLS's in its place (rules 2 and
10)."""

import json

import numpy as np
import pandas as pd
import pytest
import statsmodels.api as sm
from conftest import COMMAS
from linearmodels.iv import IV2SLS
from linearmodels.panel import PanelOLS, RandomEffects
from reference import close
from scipy import stats
from statsmodels.stats.diagnostic import het_breuschpagan, linear_reset
from statsmodels.stats.stattools import jarque_bera

from ceteris_engine import protocol

KINDS = ["ols", "fe", "re", "2sls"]
TERMS = ["union", "married", "hours"]
INSTRUMENTS = ["south", "manuf"]
SPECS = {
    kind: {"outcome": "lwage", "regressors": TERMS, "estimator": {"kind": kind, **own}, "se": "classical"}
    for kind, own in {
        "ols": {},
        "fe": {"unit": "nr"},
        "re": {"unit": "nr"},
        "2sls": {"endogenous": "union", "instruments": INSTRUMENTS},
    }.items()
}


@pytest.fixture
def rows(wooldridge_data) -> pd.DataFrame:
    """WAGEPAN's first 60 workers."""
    return wooldridge_data("wagepan").head(480)


def ask(type_: str, payload: dict, data: bytes | None = None) -> dict:
    return json.loads(protocol.respond(json.dumps({"id": "r", "type": type_, "payload": payload}), data))


def result_of(response: dict) -> dict:
    assert response["ok"], response
    return response["result"]


def refusal(why: str) -> dict:
    return {"id": "r", "ok": False, "error": {"kind": "bad-request", "message": why}}


def held(frame: pd.DataFrame) -> dict:
    """The key of the frame as the engine holds it, once loaded."""
    loaded = ask("loadDataset", {"name": "w.csv", "format": "csv"}, frame.to_csv(index=False).encode())
    dataset = loaded["result"]["hash"]
    built = ask("applyPipeline", {"dataset": dataset, "firstRow": 2, "csv": COMMAS, "clean": [], "terms": []})["result"]
    return {"dataset": dataset, "pipeline": built["pipelineHash"], "recipes": built["recipeHash"]}


def native(kind: str, rows: pd.DataFrame, terms: list[str] = TERMS):
    """The model by a library of its own: its coefficients, classical covariance, residuals and degrees of freedom."""
    panel = rows.set_index(["nr", "year"])
    y, x = panel.lwage, sm.add_constant(panel[terms].astype(float))
    n, k, units = len(rows), len(terms) + 1, rows.nr.nunique()
    if kind == "ols":
        fit = sm.OLS(y, x).fit()
        return fit.params, fit.cov_params(), fit.resid, n - k
    if kind == "fe":
        fit = PanelOLS(y, x[terms], entity_effects=True).fit(cov_type="unadjusted")
        return fit.params, fit.cov, fit.resids, n - units - k + 1
    if kind == "re":
        fit = RandomEffects(y, x).fit(cov_type="unadjusted")
        return fit.params, fit.cov, fit.resids, units - 1
    others = [term for term in terms if term != "union"]
    fit = IV2SLS(y, x[["const", *others]], x[["union"]], panel[INSTRUMENTS]).fit(cov_type="unadjusted", debiased=True)
    order = ["const", *terms]
    return fit.params[order], fit.cov.loc[order, order], fit.resids, n - k


def f_of(params: pd.Series, covariance: pd.DataFrame, rows: list[dict], values: list[float]) -> float:
    r = pd.DataFrame(rows, columns=params.index).fillna(0).to_numpy()
    gap = r @ params.to_numpy() - values
    return gap @ np.linalg.solve(r @ covariance.to_numpy() @ r.T, gap) / len(rows)


def zero(kind: str, rows: pd.DataFrame) -> float:
    params, covariance, *_ = native(kind, rows)
    return f_of(params, covariance, [{"married": 1}, {"hours": 1}], [0, 0])


def linear(kind: str, rows: pd.DataFrame) -> float:
    params, v, *_ = native(kind, rows)
    variance = v.loc["union", "union"] + v.loc["married", "married"] - 2 * v.loc["union", "married"]
    return (params["union"] - params["married"] - 0.05) / variance**0.5


def restrictions(kind: str, rows: pd.DataFrame) -> float:
    params, covariance, *_ = native(kind, rows)
    return f_of(params, covariance, [{"union": 1, "married": -1}, {"married": 2}], [0, 0.1])


def normality(kind: str, rows: pd.DataFrame) -> float:
    return jarque_bera(native(kind, rows)[2])[0]


def reset(_: str, rows: pd.DataFrame) -> float:
    fit = sm.OLS(rows.lwage, sm.add_constant(rows[TERMS].astype(float))).fit()
    return float(linear_reset(fit, power=3, use_f=True).fvalue)


def breusch_pagan(_: str, rows: pd.DataFrame) -> float:
    fit = sm.OLS(rows.lwage, sm.add_constant(rows[TERMS].astype(float))).fit()
    return het_breuschpagan(fit.resid, fit.model.exog)[0]


def white(_: str, rows: pd.DataFrame) -> float:
    fit = sm.OLS(rows.lwage, sm.add_constant(rows[TERMS].astype(float))).fit()
    return het_breuschpagan(fit.resid, np.column_stack([np.ones(len(rows)), fit.fittedvalues, fit.fittedvalues**2]))[0]


def instrumented(rows: pd.DataFrame):
    x = sm.add_constant(rows[["married", "hours"]].astype(float))
    return IV2SLS(rows.lwage, x, rows[["union"]], rows[INSTRUMENTS]).fit(cov_type="unadjusted", debiased=True)


def hausman(_: str, rows: pd.DataFrame) -> float:
    (within, v_within, *_), (both, v_both, *_) = native("fe", rows), native("re", rows)
    d = within - both[TERMS]
    return d @ np.linalg.solve(v_within - v_both.loc[TERMS, TERMS], d)


WEIGHED = [{"term": "union", "weight": 1}, {"term": "married", "weight": -1}]
SMALLER = ["union"]
TESTS = {
    "reset": {},
    "breuschPagan": {},
    "white": {},
    "jarqueBera": {},
    "overid": {},
    "endogeneity": {},
    "hausman": {},
    "joint": {"terms": ["married", "hours"]},
    "linear": {"combination": WEIGHED, "value": 0.05},
    "restrictions": {
        "restrictions": [
            {"combination": WEIGHED, "value": 0},
            {"combination": [{"term": "married", "weight": 2}], "value": 0.1},
        ]
    },
    "nested": {},
}
EVERY = {"joint": zero, "linear": linear, "restrictions": restrictions, "nested": zero}
ANSWERS = {
    "ols": EVERY | {"reset": reset, "breuschPagan": breusch_pagan, "white": white, "jarqueBera": normality},
    "fe": EVERY | {"jarqueBera": normality, "hausman": hausman},
    "re": EVERY | {"hausman": hausman},
    "2sls": EVERY
    | {
        "overid": lambda _, rows: instrumented(rows).sargan.stat,
        "endogeneity": lambda _, rows: instrumented(rows).wu_hausman().stat,
    },
}
NEEDS_A_PANEL = "The Hausman test compares fixed and random effects, so it needs a model with one of them."
NO_INSTRUMENTS = "This test is about a model's instruments, and this model has none."
NOT_FOR_A_PANEL = "This test isn't established for fixed and random effects models."
NOT_FOR_2SLS = "This test isn't established for 2SLS models."
REFUSED = {
    "ols": {"hausman": NEEDS_A_PANEL, "overid": NO_INSTRUMENTS, "endogeneity": NO_INSTRUMENTS},
    "fe": dict.fromkeys(["reset", "breuschPagan", "white", "overid", "endogeneity"], NOT_FOR_A_PANEL),
    "re": dict.fromkeys(["reset", "breuschPagan", "white", "overid", "endogeneity"], NOT_FOR_A_PANEL)
    | {"jarqueBera": "Random effects tests rest on large-sample results, so its residuals need no normality test."},
    "2sls": dict.fromkeys(["reset", "breuschPagan", "white", "jarqueBera"], NOT_FOR_2SLS) | {"hausman": NEEDS_A_PANEL},
}
# The tests whose p rests on the model's SEs, which rule 10 gives an HC3 one beside it.
UNDER_SES = {"reset", "joint", "linear", "restrictions", "nested"}


def asked(key: dict, kind: str, **more) -> dict:
    return {"key": key, "spec": SPECS[kind], "smallSample": True, "recipes": {}, **more}


def ran(key: dict, kind: str, test: str) -> dict:
    against = {"runId": "A", "spec": SPECS[kind] | {"regressors": SMALLER}}
    against |= {"pipelineHash": key["pipeline"], "recipeHash": key["recipes"]}
    request = {"kind": test} | (TESTS[test] if test != "nested" else {"against": against})
    return ask("runTest", asked(key, kind, test=request))


@pytest.mark.parametrize("test", TESTS)
@pytest.mark.parametrize("kind", KINDS)
def test_every_test_is_the_estimators_own_or_is_refused_in_words(rows, kind, test):
    """In a small-sample estimand, where OLS alone carries HC3 (rule 10)."""
    assert (test in ANSWERS[kind]) != (test in REFUSED[kind])
    response = ran(held(rows), kind, test)
    if test in REFUSED[kind]:
        assert response == refusal(REFUSED[kind][test])
        return
    result = result_of(response)
    statistic = result["textbook"]["statistic"] if test == "hausman" else result["statistic"]
    # linearmodels sums squares its own way, so its last digits differ.
    assert statistic == pytest.approx(ANSWERS[kind][test](kind, rows), rel=1e-7)
    assert ("hc3" in result) == (kind == "ols" and test in UNDER_SES)
    if test in EVERY:
        assert result["df"][-1] == native(kind, rows)[3]


@pytest.mark.parametrize(
    ("kind", "judged"),
    [("ols", {}), ("fe", {}), ("re", {}), ("2sls", {"recorded": []}), ("2sls", {"recorded": None})],
)
def test_every_model_is_estimated_and_read_by_its_own_estimator_and_only_ols_carries_hc3(rows, kind, judged):
    key = held(rows)
    params, covariance, _, df = native(kind, rows)
    result = result_of(ask("estimate", asked(key, kind, focus="married", **judged)))
    assert (result["estimator"], result["df"]) == (kind, df)
    assert {coef["term"]: coef["estimate"] for coef in result["coefs"]} == pytest.approx(params.to_dict(), rel=1e-7)
    for coef in result["coefs"]:
        assert coef["se"] == pytest.approx(covariance.loc[coef["term"], coef["term"]] ** 0.5, rel=1e-7)
        assert ("hc3" in coef) == (kind == "ols")
    assert ("hc3" in result["f"]) == (kind == "ols")

    logged = {"lwage": {"kind": "log", "inputs": ["wage"], "params": {}}}
    reading = ask("helper", asked(key, kind, helper={"kind": "logs", "term": "married"}) | {"recipes": logged})
    effect = result_of(reading)["effect"]
    assert effect["estimate"] == pytest.approx(100 * params["married"], rel=1e-7)
    assert effect["se"] == pytest.approx(100 * covariance.loc["married", "married"] ** 0.5, rel=1e-7)
    assert ("hc3" in effect) == (kind == "ols")


@pytest.mark.parametrize("kind", KINDS)
def test_every_model_is_diagnosed_by_its_own_estimators_residuals(rows, kind):
    result = result_of(ask("diagnose", {"key": held(rows), "spec": SPECS[kind]}))
    assert ("leverage" in result) == (kind == "ols")
    residuals = native(kind, rows)[2]
    if kind == "re":  # those of the transformed model
        panel = rows.set_index(["nr", "year"])
        fit = RandomEffects(panel.lwage, sm.add_constant(panel[TERMS].astype(float))).fit()
        errors = panel.lwage - fit.model.exog.values2d @ fit.params.to_numpy()
        residuals = errors - fit.theta.iloc[0, 0] * errors.groupby("nr").transform("mean")
    np.testing.assert_allclose(result["residuals"], residuals, rtol=1e-6, atol=1e-10)


SOME_SES = {
    "fe": "classical or cluster for fixed and random effects",
    "re": "classical or cluster for fixed and random effects",
    "2sls": "classical, HC1 or cluster for 2SLS",
}


@pytest.mark.parametrize("se", ["classical", "HC0", "HC1", "HC2", "HC3", "cluster"])
@pytest.mark.parametrize("kind", KINDS)
def test_an_se_type_an_estimator_doesnt_have_is_refused_and_every_other_is_its_own(rows, kind, se):
    spec = SPECS[kind] | {"se": se} | ({"clusterBy": "nr"} if se == "cluster" else {})
    test = {"kind": "joint", "terms": ["married"]}
    response = ask("runTest", asked(held(rows), kind, test=test) | {"spec": spec})
    if kind == "ols" or se in SOME_SES[kind]:
        result = result_of(response)
        assert result["statistic"] > 0
        assert ("hc3" in result) == (kind == "ols" and se != "cluster")
        assert result["df"][1] == (59 if se == "cluster" else native(kind, rows)[3])
    else:
        wanted = f"The engine got a malformed request: se should be {SOME_SES[kind]}."
        assert response == refusal(wanted)


@pytest.mark.parametrize("kind", KINDS)
def test_a_nested_test_counts_the_smaller_models_rows_by_the_same_estimator(rows, kind):
    """Every seventh row lacks what the estimator alone needs, so OLS would count more."""
    own = {"fe": ["nr"], "re": ["nr"], "2sls": ["south"]}.get(kind, [])
    lacking = {name: rows[name].where(rows.index % 7 != 0) for name in own}
    frame = rows.assign(hours=rows.hours.where(rows.index % 9 != 0), **lacking)
    result = result_of(ran(held(frame), kind, "nested"))
    smaller, bigger = (len(frame.dropna(subset=needed)) for needed in (own, [*own, "hours"]))
    assert f"The smaller run used {smaller} rows and this one {bigger};" in result["reading"]
    close(result["p"], stats.f.sf(result["statistic"], *result["df"]))
