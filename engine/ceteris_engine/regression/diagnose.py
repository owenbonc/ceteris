"""Check (5.6): the diagnostic tests and the plots and tables behind the assumption cards."""

from typing import NamedTuple

import numpy as np
import pandas as pd
from scipy import stats
from scipy.linalg import solve_triangular
from statsmodels.graphics.gofplots import ProbPlot
from statsmodels.stats.stattools import jarque_bera

from .. import EngineError
from ..contracts import DiagnoseResult, DiagnosticTest, ModelSpec, TestResult
from .estimate import Conclusion, Sample, collinear_error, conclusion, follows_hc3, sample, wald
from .wald import Ols, lm_statistic, ols, white_regressors, with_powers

# From this many rows a test rejects departures too small to matter; under FEW, a pass means little (5.6).
LARGE = 10_000
FEW = 100
# How many of the most correlated pairs of regressors the MLR.3 card lists (5.6).
CLOSEST_PAIRS = 3


class _Says(NamedTuple):
    name: str
    rejected: str
    passed: str


_SAYS = {
    "reset": _Says(
        "RESET",
        "powers of the fitted values help predict the outcome, so the functional form may miss a square, a log or "
        "an interaction",
        "no evidence that the functional form misses a nonlinearity. It checks functional form only, not omitted "
        "variables",
    ),
    "breuschPagan": _Says(
        "Breusch-Pagan",
        "the error variance changes with the regressors (heteroskedasticity)",
        "no evidence that the error variance changes with the regressors",
    ),
    "white": _Says(
        "White's test",
        "the error variance changes with the fitted values (heteroskedasticity)",
        "no evidence that the error variance changes with the fitted values",
    ),
    "jarqueBera": _Says(
        "Jarque-Bera",
        "the residuals don't look normally distributed",
        "no evidence against normally distributed residuals",
    ),
}


def _reading(kind: DiagnosticTest, verdict: Conclusion, n: int, se: str, hc3: bool) -> str:
    """hc3: the conclusion follows HC3 (rule 10), so the SEs it rests on are robust whatever the model's type."""
    says, rejects = _SAYS[kind], verdict.rejects
    reading = f"{says.name} {'rejects' if rejects else "doesn't reject"} at the 5 percent level: "
    reading += f"{says.rejected if rejects else says.passed}.{verdict.borderline}"
    if kind in ("breuschPagan", "white") and rejects:
        if hc3:
            reading += (
                " Handled by robust SEs: the conclusion follows HC3, since the estimand has a model under 250 "
                "observations."
            )
        elif se == "classical":
            reading += " This model's classical SEs assume a constant variance."
        else:
            reading += " Handled by robust SEs, which this model uses."
    if kind == "jarqueBera":
        if hc3:
            reading += f" With the HC3 SEs the conclusion follows and {n:,} rows,"
            reading += " inference rests on large-sample results"
        elif se != "classical":
            reading += f" With robust SEs and {n:,} rows, inference rests on large-sample results"
        else:
            reading += f" With {n:,} rows, inference rests on large-sample results"
        reading += ", not on normality."
    if rejects and n >= LARGE:
        reading += f" With {n:,} rows, tests reject departures too small to matter, so judge the size from the plot."
    if not rejects and n < FEW:
        reading += f" With only {n} rows, the test has little power, so a pass means little."
    return reading


def _reset(s: Sample, se: str, hc3: bool) -> dict:
    exog, refused = with_powers(s.classical)
    if refused:
        raise EngineError("no-test", refused)
    powers = np.eye(2, exog.shape[1], k=exog.shape[1] - 2)
    classical = ols(s.endog.to_numpy(), exog, "classical", None)
    model = classical._replace(se=se, groups=s.groups)
    return {
        **wald(model, powers, test="reset"),
        "df": [2, model.df],
        "classical": wald(classical, powers, test="reset"),
        **({"hc3": wald(classical._replace(se="HC3"), powers, test="reset")} if hc3 else {}),
    }


def diagnostic_test(frame: pd.DataFrame, spec: ModelSpec, kind: DiagnosticTest, *, small_sample: bool) -> TestResult:
    """RESET (powers 2 and 3 of the fitted values, F form, under spec's SE type with the classical F beside it and
    HC3 when follows_hc3), Breusch-Pagan and White's special form (LM, n times the auxiliary R-squared) or
    Jarque-Bera, with a plain-English reading that accounts for sample size and the SEs the conclusion follows. Raises
    EngineError("no-test") when the data can't give RESET or White's test, saying why."""
    s = sample(frame, spec)
    hc3 = follows_hc3(spec["se"], small_sample)
    if kind == "reset":
        result = _reset(s, spec["se"], hc3)
    elif kind == "jarqueBera":
        statistic, p, _, _ = jarque_bera(s.classical.residuals)
        result = {"statistic": float(statistic), "df": [2], "p": float(p)}
    else:
        # White's special form is Breusch-Pagan's auxiliary regression on the fitted values and their square.
        regressors, refused = white_regressors(s.classical) if kind == "white" else (s.classical.x, None)
        if refused:
            raise EngineError("no-test", refused)
        statistic, df = lm_statistic(s.classical, regressors), regressors.shape[1] - 1
        result = {"statistic": statistic, "df": [df], "p": float(stats.chi2.sf(statistic, df))}
    verdict = conclusion(result["p"], result.get("hc3"), spec["se"])
    return {
        "test": kind,
        **result,
        "reading": _reading(kind, verdict, len(s.endog), spec["se"], hc3),
        "conclusion": verdict.verdict(),
    }


def _vif(fit: Ols, i: int) -> float:
    """How many times larger the regressors' correlation makes coefficient i's variance; infinite when the others
    explain regressor i with an R-squared of 1 in a double."""
    column = fit.x[:, i]
    turned = solve_triangular(fit.triangle, np.eye(fit.x.shape[1])[i], trans="T")
    vif = float(np.linalg.norm(column - column.mean()) * np.linalg.norm(turned)) ** 2
    return np.inf if 1 - 1 / vif == 1 else vif


class _Influence(NamedTuple):
    internal: np.ndarray  # the residuals studentized with every row
    external: np.ndarray  # and with every row but their own
    cooks: np.ndarray


def _influence(fit: Ols) -> _Influence:
    residuals, spare = fit.residuals, 1 - fit.leverage
    ssr = residuals @ residuals
    internal = residuals / np.sqrt(ssr / fit.df * spare)
    # The sum of squared residuals of the model fitted without each row.
    others = ssr - residuals**2 / spare
    for i in np.flatnonzero(others < 1e-6 * ssr):
        # Little is left beside one far-out row, so the difference is rounding: refit without it.
        without = residuals + fit.basis @ fit.basis[i] * residuals[i] / spare[i]
        without[i] = 0
        others[i] = without @ without
    # With one degree of freedom, a model without the row has none to estimate a variance from.
    variances = others / (fit.df - 1) if fit.df > 1 else np.full(len(others), np.nan)
    cooks = internal**2 * fit.leverage / spare / fit.x.shape[1]
    return _Influence(internal, residuals / np.sqrt(variances * spare), cooks)


def diagnose(frame: pd.DataFrame, spec: ModelSpec) -> DiagnoseResult:
    """Residuals against fitted values with their skewness and kurtosis, Q-Q points of the studentized residuals,
    VIF per term with its square root (how many times wider the SE is), the most correlated pairs of regressors,
    leverage, Cook's distance and the studentized residual (estimated without the row) per row, and the rows whose
    Cook's distance is above 4/n (5.6)."""
    s = sample(frame, spec)
    fit, influence = s.classical, _influence(s.classical)
    qq = ProbPlot(influence.internal)
    rows = s.exog.index.tolist()
    cooks = influence.cooks
    cutoff = 4 / len(cooks)
    _, _, skewness, kurtosis = jarque_bera(fit.residuals)
    terms = [term for term in s.exog.columns if term != "const"]
    correlation = s.exog[terms].corr()
    pairs = [(a, b, float(correlation.loc[a, b])) for i, a in enumerate(terms) for b in terms[i + 1 :]]
    vifs = {term: _vif(fit, i) for i, term in enumerate(s.exog.columns) if term != "const"}
    infinite = [term for term, vif in vifs.items() if not np.isfinite(vif)]
    if infinite:
        # Collinear within rounding though sample's exact check passed; a lone one is named with its nearest partner.
        if len(infinite) == 1:
            nearest = max((term for term in terms if term not in infinite), key=vifs.__getitem__)
            infinite = sorted([*infinite, nearest], key=terms.index)
        raise collinear_error([infinite])
    return {
        "rows": rows,
        "fitted": fit.fitted.tolist(),
        "residuals": fit.residuals.tolist(),
        "leverage": fit.leverage.tolist(),
        "cooks": cooks.tolist(),
        "studentized": influence.external.tolist(),
        "influential": {"cutoff": cutoff, "rows": [row for row, d in zip(rows, cooks, strict=True) if d > cutoff]},
        "qq": {"theoretical": qq.theoretical_quantiles.tolist(), "sample": qq.sample_quantiles.tolist()},
        "skewness": float(skewness),
        "kurtosis": float(kurtosis),
        "vif": [{"term": term, "value": vif, "seFactor": vif**0.5} for term, vif in vifs.items()],
        "pairs": [
            {"terms": [a, b], "correlation": r}
            for a, b, r in sorted(pairs, key=lambda pair: -abs(pair[2]))[:CLOSEST_PAIRS]
        ],
    }
