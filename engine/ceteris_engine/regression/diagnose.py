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
from ..summary import correlations
from .added_terms import lm_statistic, white_regressors, with_powers
from .estimate import Conclusion, Sample, conclusion, follows_hc3, listed_rows, sample, standardized, wald
from .least_squares import CORRECT, REFIT, Ols, corrected, ols, over, passes, scaled

# From this many rows a test rejects departures too small to matter; under FEW, a pass means little (5.6).
LARGE = 10_000
FEW = 100
# From this many rows classical SEs' tests rest on large-sample results; under it, without HC3, on normality (P2.1).
ASYMPTOTIC = 250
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


def diagnostic_reading(
    kind: DiagnosticTest, verdict: Conclusion, n: int, groups: np.ndarray | None, se: str, hc3: bool
) -> str:
    """groups: each row's cluster, under cluster SEs. hc3: the conclusion follows HC3 (rule 10), so the SEs it rests on
    are robust whatever the model's type."""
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
        if se == "classical" and not hc3 and n < ASYMPTOTIC:
            reading += f" With classical SEs and {n:,} rows, the t and F tests rest on normality."
        else:
            size = f"{n:,} rows"
            if hc3:
                size = f"the HC3 SEs the conclusion follows and {size}"
            elif se == "cluster":
                size = f"clustered SEs and {int(groups.max()) + 1:,} clusters"
            elif se != "classical":
                size = f"robust SEs and {size}"
            reading += f" With {size}, inference rests on large-sample results, not on normality."
    if rejects and n >= LARGE:
        reading += f" With {n:,} rows, tests reject departures too small to matter, so judge the size from the plot."
    if not rejects and n < FEW:
        reading += f" With only {n} rows, the test has little power, so a pass means little."
    return reading


def _reset(s: Sample, se: str, hc3: bool) -> dict:
    exog, refused = with_powers(s.classical._replace(se=se, groups=s.groups), s.endog.to_numpy())
    if refused:
        raise EngineError("no-test", refused)
    powers = np.eye(2, exog.shape[1], k=exog.shape[1] - 2)
    classical = ols(s.endog.to_numpy(), exog, "classical", None)
    model = classical._replace(se=se, groups=s.groups)
    return {
        **wald(model, powers, test="reset"),
        "classical": wald(classical, powers, test="reset"),
        **({"identifyingUnits": None} if se == "cluster" else {}),
        **({"hc3": wald(classical._replace(se="HC3"), powers, test="reset")} if hc3 else {}),
    }


def diagnostic_test(frame: pd.DataFrame, spec: ModelSpec, kind: DiagnosticTest, *, small_sample: bool) -> TestResult:
    """RESET (powers 2 and 3 of the fitted values, F form, under spec's SE type with the classical F beside it and
    HC3 when follows_hc3), Breusch-Pagan and White's special form (LM, n times the auxiliary R-squared) or
    Jarque-Bera, with a plain-English reading that accounts for sample size and the SEs the conclusion follows. Raises
    EngineError("no-test") when the data can't give RESET, Breusch-Pagan or White's test, saying why."""
    s = sample(frame, spec)
    hc3 = follows_hc3(spec["se"], small_sample)
    if kind == "reset":
        result = _reset(s, spec["se"], hc3)
    elif kind == "jarqueBera":
        statistic, p, _, _ = jarque_bera(s.classical.residuals)
        result = {"statistic": float(statistic), "df": [2], "p": float(p)}
    else:
        y = s.endog.to_numpy()
        regressors, refused = white_regressors(s.classical, y) if kind == "white" else (None, None)
        if refused:
            raise EngineError("no-test", refused)
        statistic, refused = lm_statistic(s.classical, y, regressors)
        df = (s.classical.x if regressors is None else regressors).shape[1] - 1
        if refused:
            raise EngineError("no-test", refused)
        result = {"statistic": statistic, "df": [df], "p": float(stats.chi2.sf(statistic, df))}
    verdict = conclusion(result["p"], result.get("hc3"), spec["se"])
    return {
        "test": kind,
        **result,
        "reading": diagnostic_reading(kind, verdict, len(s.endog), s.groups, spec["se"], hc3),
        "conclusion": verdict.verdict(),
    }


def closest_pairs(terms: list[str], correlation: np.ndarray) -> list[dict]:
    """The most correlated pairs of regressors, largest first."""
    pairs = [(a, b, float(correlation[i, j])) for i, a in enumerate(terms) for j, b in enumerate(terms) if i < j]
    return [
        {"terms": [a, b], "correlation": r} for a, b, r in sorted(pairs, key=lambda pair: -abs(pair[2]))[:CLOSEST_PAIRS]
    ]


def residual_plots(rows: pd.Index, fitted: np.ndarray, fit: Ols) -> dict:
    """What an estimator without leverage gives Check: fit's residuals against the fitted values, in the data's units,
    their skewness and kurtosis, and the Q-Q points of the residuals in standard deviations."""
    _, _, skewness, kurtosis = jarque_bera(fit.residuals)
    qq = ProbPlot(fit.residuals / np.sqrt(fit.variance))
    return {
        "rows": rows.tolist(),
        "fitted": fitted.tolist(),
        "residuals": np.ldexp(fit.residuals, fit.unit).tolist(),
        "qq": {"theoretical": qq.theoretical_quantiles.tolist(), "sample": qq.sample_quantiles.tolist()},
        "skewness": float(skewness),
        "kurtosis": float(kurtosis),
    }


def vif_table(terms: list[str], vifs: np.ndarray) -> list[dict]:
    return [{"term": term, "value": vif, "seFactor": vif**0.5} for term, vif in zip(terms, vifs.tolist(), strict=True)]


def inflation(x: np.ndarray) -> np.ndarray:
    """How many times larger the regressors' correlation makes each slope's variance. x: the constant first."""
    triangle, *_ = standardized(x)
    inverse = solve_triangular(triangle, np.eye(len(triangle)))
    return ((triangle[1:] ** 2).sum(axis=0) * (inverse**2).sum(axis=1))[1:]


class _Without(NamedTuple):
    """What a fit to every row but one says of that row, in the units of the outcome it was given."""

    gap: float
    spare: float
    length: float  # the residuals' norm
    rounding: float
    level_rounding: float


def _without(x: np.ndarray, y: np.ndarray, row: int) -> _Without:
    others = np.delete(y, row)
    fit = ols(others, np.delete(x, row, axis=0), "classical", None)
    left = np.ldexp(x[[row]], -fit.powers)
    own = over(left, fit.triangle, solve_triangular(fit.triangle, left.T, trans="T").T, 1)[0]
    outcome = np.ldexp(y[row], -fit.unit)
    # Cook's distance divides by what the row's leverage leaves of 1, so it can be large while this is next to nothing.
    adjusted = (outcome - fit.level - own @ fit.effects) / np.sqrt(1 + own @ own)
    # A row that nearly alone tells two regressors apart leaves them near copies without it, so rounding turns the
    # basis by up to 1e4 times what it does with every row.
    enough = CORRECT * min(abs(adjusted), np.linalg.norm(fit.residuals))
    fit = corrected(fit, others, passes(fit.condition, fit.length, enough))
    if fit.turn is not None:
        own = solve_triangular(fit.turn, own, trans="T")
    return _Without(
        gap=np.ldexp(outcome - fit.level - own @ fit.effects, fit.unit),
        spare=1 / (1 + own @ own),
        length=np.ldexp(np.linalg.norm(fit.residuals), fit.unit),
        rounding=np.ldexp(np.finfo(float).eps * fit.length, fit.unit),
        level_rounding=np.ldexp(np.finfo(float).eps * abs(fit.level) * np.sqrt(len(others)), fit.unit),
    )


class _Influence(NamedTuple):
    studentized_with_row: np.ndarray
    studentized_without_row: list[float | None]
    no_studentized: str | None  # why some rows have none
    cooks: np.ndarray


def _influence(s: Sample) -> _Influence:
    """A row has no studentized residual estimated without it when the model fits every other row exactly, within
    rounding, or rounding leaves that unsure (section 8)."""
    # The outcome in the fit's units, in which no square leaves a double's range.
    fit, (y, _) = s.classical, scaled(s.endog.to_numpy())
    n, k = fit.x.shape
    residuals, spare = fit.residuals, 1 - fit.leverage
    ssr = residuals @ residuals
    gaps = residuals / spare  # each row's outcome less what the model fitted without the row gives it
    ssr_without_row = ssr - gaps * residuals
    # Rounding can take a square below 0 only in a row fitted without below.
    lengths = np.sqrt(np.maximum(ssr_without_row, 0))
    exact, unsure = [], []
    # With one degree of freedom every row leaves an exact fit, and only its leverage says whether to fit again.
    near = spare if fit.df == 1 else np.minimum(ssr_without_row / ssr, spare)
    for i in np.flatnonzero(near < REFIT):
        without = _without(fit.x, y, i)
        gaps[i], spare[i], lengths[i] = without.gap, without.spare, without.length
        # Up to 1e6 times the fit's rounding plus 1e5 times the level's, the studentized residual can be over 1e-5 off.
        if without.length <= 10 * (np.sqrt(n) * without.rounding + without.level_rounding):
            exact.append(i)
        elif without.length <= 1e6 * without.rounding + 1e5 * without.level_rounding:
            unsure.append(i)
    if fit.df == 1:
        none = np.ones(n, dtype=bool)
        why = [
            f"The model has {k} coefficients and {n} rows, so without any one row it fits the others exactly, and "
            "there is no such standard deviation."
        ]
    else:
        none = np.isin(np.arange(n), exact + unsure)
        endings = (
            " the model fits every other row exactly, within rounding, so there is no such standard deviation.",
            ", rounding leaves it unsure how far the model is from fitting every other row exactly, so that standard "
            "deviation would be a guess.",
        )
        why = [
            f"Without {'any one of ' if len(rows) > 1 else ''}{listed_rows(s.exog.index[rows].tolist())}{ending}"
            for rows, ending in zip((exact, unsure), endings, strict=True)
            if rows
        ]
    adjusted = gaps * np.sqrt(spare)
    with_row = adjusted / np.sqrt(ssr / fit.df)
    with np.errstate(divide="ignore", invalid="ignore"):
        without_row = adjusted / (lengths / np.sqrt(fit.df - 1))
    return _Influence(
        with_row,
        [None if gone else value for gone, value in zip(none, without_row.tolist(), strict=True)],
        " ".join(
            ["A studentized residual is the row's residual in standard deviations estimated without that row.", *why]
        )
        if why
        else None,
        with_row**2 * (1 - spare) / spare / k,
    )


def diagnose(frame: pd.DataFrame, spec: ModelSpec) -> DiagnoseResult:
    """Residuals against fitted values with their skewness and kurtosis, Q-Q points of the studentized residuals,
    VIF per term with its square root (how many times wider the SE is), the most correlated pairs of regressors,
    leverage, Cook's distance and the studentized residual (estimated without the row) per row, and the rows whose
    Cook's distance is above 4/n (5.6). noStudentized: why some rows' studentized residual is None."""
    s = sample(frame, spec)
    influence, fit = _influence(s), s.classical
    qq = ProbPlot(influence.studentized_with_row)
    rows = s.exog.index.tolist()
    cooks = influence.cooks
    cutoff = 4 / len(cooks)
    _, _, skewness, kurtosis = jarque_bera(fit.residuals)
    terms = [term for term in s.exog.columns if term != "const"]
    return {
        "rows": rows,
        "fitted": np.ldexp(fit.fitted, fit.unit).tolist(),
        "residuals": np.ldexp(fit.residuals, fit.unit).tolist(),
        "leverage": fit.leverage.tolist(),
        "cooks": cooks.tolist(),
        "studentized": influence.studentized_without_row,
        "influential": {"cutoff": cutoff, "rows": [row for row, d in zip(rows, cooks, strict=True) if d > cutoff]},
        "qq": {"theoretical": qq.theoretical_quantiles.tolist(), "sample": qq.sample_quantiles.tolist()},
        "skewness": float(skewness),
        "kurtosis": float(kurtosis),
        "vif": vif_table(terms, inflation(fit.x)),
        "pairs": closest_pairs(terms, correlations(fit.x[:, 1:])),
        **({"noStudentized": influence.no_studentized} if influence.no_studentized else {}),
    }
