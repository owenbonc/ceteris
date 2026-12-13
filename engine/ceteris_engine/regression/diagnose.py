"""Check (5.6): the diagnostic tests and the plots and tables behind the assumption cards."""

import numpy as np
import pandas as pd
from statsmodels.graphics.gofplots import ProbPlot
from statsmodels.stats.diagnostic import het_breuschpagan
from statsmodels.stats.outliers_influence import variance_inflation_factor
from statsmodels.stats.stattools import jarque_bera

from ..contracts import DiagnoseResult, DiagnosticTest, ModelSpec, TestResult
from .estimate import SELF_FIT, SMALL_SAMPLE, Sample, ols, sample

# From this many rows a test rejects departures too small to matter; under FEW, a pass means little (5.6).
LARGE = 10_000
FEW = 100

# Each test's name, what a rejection says and what a pass says.
_SAYS = {
    "reset": (
        "RESET",
        "powers of the fitted values help predict the outcome, so the functional form may miss a square, a log or "
        "an interaction",
        "no evidence that the functional form misses a nonlinearity. It checks functional form only, not omitted "
        "variables",
    ),
    "breuschPagan": (
        "Breusch-Pagan",
        "the error variance changes with the regressors (heteroskedasticity)",
        "no evidence that the error variance changes with the regressors",
    ),
    "white": (
        "White's test",
        "the error variance changes with the fitted values (heteroskedasticity)",
        "no evidence that the error variance changes with the fitted values",
    ),
    "jarqueBera": (
        "Jarque-Bera",
        "the residuals don't look normally distributed",
        "no evidence against normally distributed residuals",
    ),
}


def _reading(kind: DiagnosticTest, p: float, n: int, se: str) -> str:
    name, rejected, passed = _SAYS[kind]
    rejects = p < 0.05
    reading = f"{name} {'rejects' if rejects else "doesn't reject"} at the 5 percent level: "
    reading += f"{rejected if rejects else passed}."
    if kind in ("breuschPagan", "white") and rejects:
        reading += (
            " This model's classical SEs assume a constant variance."
            if se == "classical"
            else " Handled by robust SEs, which this model uses."
        )
    if kind == "jarqueBera":
        if se != "classical":
            reading += " With robust SEs, inference relies on asymptotics, not normality."
        elif n >= SMALL_SAMPLE:
            reading += " In a sample this large, inference relies on asymptotics, not normality."
        elif rejects:
            reading += " With classical SEs in a sample this small, t and F tests rely on normality."
    if rejects and n >= LARGE:
        reading += f" With {n:,} rows, tests reject departures too small to matter, so judge the size from the plot."
    if not rejects and n < FEW:
        reading += f" With only {n} rows, the test has little power, so a pass means little."
    return reading


def _reset(s: Sample, spec: ModelSpec, fitted: pd.Series) -> dict:
    exog = np.column_stack([s.exog, fitted**2, fitted**3])
    powers = np.eye(2, exog.shape[1], k=exog.shape[1] - 2)
    model = ols(s.endog, exog, spec["se"], s.groups).f_test(powers)
    classical = ols(s.endog, exog, "classical", None).f_test(powers)
    return {
        "statistic": float(np.squeeze(model.fvalue)),
        "df": [int(model.df_num), int(model.df_denom)],
        "p": float(model.pvalue),
        "classical": {"statistic": float(np.squeeze(classical.fvalue)), "p": float(classical.pvalue)},
    }


def diagnostic_test(frame: pd.DataFrame, spec: ModelSpec, kind: DiagnosticTest) -> TestResult:
    """RESET (powers 2 and 3 of the fitted values, F form, under spec's SE type with the classical F beside it),
    Breusch-Pagan and White's special form (LM, n times the auxiliary R-squared) or Jarque-Bera, with a plain-English
    reading that accounts for sample size and the model's SE type."""
    s = sample(frame, spec)
    fit = ols(s.endog, s.exog, "classical", None)
    fitted, resid = fit.fittedvalues, fit.resid
    if kind == "reset":
        result = _reset(s, spec, fitted)
    elif kind == "jarqueBera":
        statistic, p, _, _ = jarque_bera(resid)
        result = {"statistic": float(statistic), "df": [2], "p": float(p)}
    else:
        # White's special form is Breusch-Pagan's auxiliary regression on the fitted values and their square.
        regressors = s.exog if kind == "breuschPagan" else np.column_stack([np.ones(len(fitted)), fitted, fitted**2])
        statistic, p, _, _ = het_breuschpagan(resid, regressors)
        result = {"statistic": float(statistic), "df": [regressors.shape[1] - 1], "p": float(p)}
    return {"test": kind, **result, "reading": _reading(kind, result["p"], len(s.endog), spec["se"])}


def diagnose(frame: pd.DataFrame, spec: ModelSpec) -> DiagnoseResult:
    """Residuals against fitted values, Q-Q points of the studentized residuals, VIF per term, and leverage and
    Cook's distance per row. A row that fits itself exactly (leverage 1) has no Cook's distance and no Q-Q point."""
    s = sample(frame, spec)
    fit = ols(s.endog, s.exog, "classical", None)
    influence = fit.get_influence()
    leverage = influence.hat_matrix_diag
    defined = leverage < SELF_FIT
    with np.errstate(divide="ignore", invalid="ignore"):
        cooks = influence.cooks_distance[0]
        qq = ProbPlot(influence.resid_studentized_internal[defined])
    exog = s.exog.to_numpy()
    return {
        "rows": s.exog.index.tolist(),
        "fitted": fit.fittedvalues.tolist(),
        "residuals": fit.resid.tolist(),
        "leverage": leverage.tolist(),
        "cooks": [float(d) if ok else None for d, ok in zip(cooks, defined, strict=True)],
        "qq": {"theoretical": qq.theoretical_quantiles.tolist(), "sample": qq.sample_quantiles.tolist()},
        "vif": [
            {"term": term, "value": float(variance_inflation_factor(exog, i))}
            for i, term in enumerate(s.exog.columns)
            if term != "const"
        ],
    }
