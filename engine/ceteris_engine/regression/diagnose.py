"""Check (5.6): the diagnostic tests and the plots and tables behind the assumption cards."""

from typing import NamedTuple

import numpy as np
import pandas as pd
from statsmodels.graphics.gofplots import ProbPlot
from statsmodels.stats.diagnostic import het_breuschpagan
from statsmodels.stats.outliers_influence import variance_inflation_factor
from statsmodels.stats.stattools import jarque_bera

from ..contracts import DiagnoseResult, DiagnosticTest, ModelSpec, TestResult
from .estimate import (
    Conclusion,
    Sample,
    collinear_error,
    conclusion,
    follows_hc3,
    inference_df,
    ols,
    orthonormal,
    sample,
    wald,
)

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


def diagnostic_reading(kind: DiagnosticTest, verdict: Conclusion, n: int, se: str, hc3: bool) -> str:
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
    basis, _ = orthonormal(s.exog.to_numpy())
    fitted = basis @ (basis.T @ s.endog.to_numpy())
    # Standardized, the powers span the same columns with far less collinearity, so every platform gets the same F.
    z = (fitted - fitted.mean()) / fitted.std()
    exog = s.exog.assign(**{"the fitted values' square": z**2, "their cube": z**3})
    powers = np.eye(2, exog.shape[1], k=exog.shape[1] - 2)
    model = ols(s.endog, exog, se, s.groups)
    return {
        **wald(model, powers, groups=s.groups),
        "df": [2, inference_df(model)],
        "classical": wald(ols(s.endog, exog, "classical", None), powers),
        **({"hc3": wald(ols(s.endog, exog, "HC3", None), powers)} if hc3 else {}),
    }


def diagnostic_test(frame: pd.DataFrame, spec: ModelSpec, kind: DiagnosticTest, *, small_sample: bool) -> TestResult:
    """RESET (powers 2 and 3 of the fitted values, F form, under spec's SE type with the classical F beside it and
    HC3 when follows_hc3), Breusch-Pagan and White's special form (LM, n times the auxiliary R-squared) or
    Jarque-Bera, with a plain-English reading that accounts for sample size and the SEs the conclusion follows."""
    s = sample(frame, spec)
    hc3 = follows_hc3(spec["se"], small_sample)
    fit = ols(s.endog, s.exog, "classical", None)
    fitted, resid = fit.fittedvalues, fit.resid
    if kind == "reset":
        result = _reset(s, spec["se"], hc3)
    elif kind == "jarqueBera":
        statistic, p, _, _ = jarque_bera(resid)
        result = {"statistic": float(statistic), "df": [2], "p": float(p)}
    else:
        # White's special form is Breusch-Pagan's auxiliary regression on the fitted values and their square.
        regressors = s.exog if kind == "breuschPagan" else np.column_stack([np.ones(len(fitted)), fitted, fitted**2])
        statistic, p, _, _ = het_breuschpagan(resid, regressors)
        result = {"statistic": float(statistic), "df": [regressors.shape[1] - 1], "p": float(p)}
    verdict = conclusion(result["p"], result.get("hc3"), spec["se"])
    return {
        "test": kind,
        **result,
        "reading": diagnostic_reading(kind, verdict, len(s.endog), spec["se"], hc3),
        "conclusion": verdict.verdict(),
    }


def closest_pairs(correlation: pd.DataFrame) -> list[dict]:
    """The most correlated pairs of regressors, largest first."""
    terms = list(correlation.columns)
    pairs = [(a, b, float(correlation.loc[a, b])) for i, a in enumerate(terms) for b in terms[i + 1 :]]
    return [
        {"terms": [a, b], "correlation": r} for a, b, r in sorted(pairs, key=lambda pair: -abs(pair[2]))[:CLOSEST_PAIRS]
    ]


def diagnose(frame: pd.DataFrame, spec: ModelSpec) -> DiagnoseResult:
    """Residuals against fitted values with their skewness and kurtosis, Q-Q points of the studentized residuals,
    VIF per term with its square root (how many times wider the SE is), the most correlated pairs of regressors,
    leverage, Cook's distance and the studentized residual (estimated without the row) per row, and the rows whose
    Cook's distance is above 4/n (5.6)."""
    s = sample(frame, spec)
    fit = ols(s.endog, s.exog, "classical", None)
    influence = fit.get_influence()
    qq = ProbPlot(influence.resid_studentized_internal)
    exog = s.exog.to_numpy()
    rows = s.exog.index.tolist()
    cooks = influence.cooks_distance[0]
    cutoff = 4 / len(cooks)
    _, _, skewness, kurtosis = jarque_bera(fit.resid)
    terms = [term for term in s.exog.columns if term != "const"]
    vifs = {term: float(variance_inflation_factor(exog, i)) for i, term in enumerate(s.exog.columns) if term != "const"}
    infinite = [term for term, vif in vifs.items() if not np.isfinite(vif)]
    if infinite:
        # Collinear within rounding though sample's exact check passed; a lone one is named with its nearest partner.
        if len(infinite) == 1:
            nearest = max((term for term in terms if term not in infinite), key=vifs.__getitem__)
            infinite = sorted([*infinite, nearest], key=terms.index)
        raise collinear_error([infinite])
    return {
        "rows": rows,
        "fitted": fit.fittedvalues.tolist(),
        "residuals": fit.resid.tolist(),
        "leverage": influence.hat_matrix_diag.tolist(),
        "cooks": cooks.tolist(),
        "studentized": influence.resid_studentized_external.tolist(),
        "influential": {"cutoff": cutoff, "rows": [row for row, d in zip(rows, cooks, strict=True) if d > cutoff]},
        "qq": {"theoretical": qq.theoretical_quantiles.tolist(), "sample": qq.sample_quantiles.tolist()},
        "skewness": float(skewness),
        "kurtosis": float(kurtosis),
        "vif": [{"term": term, "value": vif, "seFactor": vif**0.5} for term, vif in vifs.items()],
        "pairs": closest_pairs(s.exog[terms].corr()),
    }
