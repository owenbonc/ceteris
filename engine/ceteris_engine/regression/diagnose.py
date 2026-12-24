"""Check (5.6): the diagnostic tests and the plots and tables behind the assumption cards."""

from math import sumprod
from typing import NamedTuple

import numpy as np
import pandas as pd
from scipy import stats
from scipy.linalg import solve_triangular
from statsmodels.graphics.gofplots import ProbPlot
from statsmodels.stats.stattools import jarque_bera

from .. import EngineError
from ..contracts import DiagnoseResult, DiagnosticTest, ModelSpec, TestResult
from .estimate import Conclusion, Sample, conclusion, follows_hc3, listed_rows, sample, standardized, wald
from .wald import Ols, lm_statistic, ols, refined, white_regressors, with_powers

# From this many rows a test rejects departures too small to matter; under FEW, a pass means little (5.6).
LARGE = 10_000
FEW = 100
# How many of the most correlated pairs of regressors the MLR.3 card lists (5.6).
CLOSEST_PAIRS = 3
# Below this share of the SSR left without a row, or of a row's leverage left under 1, a difference of near equals
# loses too much of the row's influence numbers to rounding, so the model is fitted again without the row. Lower, their
# rounding passes 1e-5 (at 1e-6 it does); at 1, every row of a large sample is a fit of its own.
REFIT = 1e-3
# From this share of the lengths they rest on, a fit's rounding shows in the rows' influence numbers and can hide a row
# without which the model fits exactly, so it is taken out: an exact product for every row and term, seconds on a large
# model and again for each fit without a row.
CORRECT = 1e-8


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
    exog, refused = with_powers(s.classical._replace(se=se, groups=s.groups))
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
    EngineError("no-test") when the data can't give RESET, Breusch-Pagan or White's test, saying why."""
    s = sample(frame, spec)
    hc3 = follows_hc3(spec["se"], small_sample)
    if kind == "reset":
        result = _reset(s, spec["se"], hc3)
    elif kind == "jarqueBera":
        statistic, p, _, _ = jarque_bera(_plotted(s.classical, s.endog.to_numpy()).residuals)
        result = {"statistic": float(statistic), "df": [2], "p": float(p)}
    else:
        regressors, refused = white_regressors(s.classical) if kind == "white" else (s.classical.x, None)
        if refused:
            raise EngineError("no-test", refused)
        (statistic, refused), df = lm_statistic(s.classical, regressors), regressors.shape[1] - 1
        if refused:
            raise EngineError("no-test", refused)
        result = {"statistic": statistic, "df": [df], "p": float(stats.chi2.sf(statistic, df))}
    verdict = conclusion(result["p"], result.get("hc3"), spec["se"])
    return {
        "test": kind,
        **result,
        "reading": _reading(kind, verdict, len(s.endog), spec["se"], hc3),
        "conclusion": verdict.verdict(),
    }


def _vifs(x: np.ndarray) -> np.ndarray:
    """How many times larger the regressors' correlation makes each slope's variance. x: the constant first."""
    triangle, *_ = standardized(x)
    inverse = solve_triangular(triangle, np.eye(len(triangle)))
    return ((triangle[1:] ** 2).sum(axis=0) * (inverse**2).sum(axis=1))[1:]


# export.py writes _missed, _corrected and _plotted into the exported script, whose Jarque-Bera test takes the same
# residuals.
def _missed(x: np.ndarray, basis: np.ndarray, triangle: np.ndarray) -> np.ndarray:
    """x less basis @ triangle, rounded only once."""
    rows = np.column_stack([x, -basis]).tolist()
    columns = np.vstack([np.eye(x.shape[1]), triangle]).T.tolist()
    return np.array([[sumprod(row, column) for column in columns] for row in rows])


def _corrected(fit: Ols, y: np.ndarray, smallest: float) -> tuple[Ols, np.ndarray]:
    """fit of y with what rounding turned its basis by taken out, where that shows in smallest, the smallest length the
    numbers rest on. And fit's own basis, but for that, as the new one @ turn."""
    if fit.rounding < CORRECT * smallest:
        return fit, np.eye(len(fit.triangle))
    columns = fit.basis + solve_triangular(fit.triangle, _missed(fit.x, fit.basis, fit.triangle).T, trans="T").T
    basis, turn = np.linalg.qr(columns)
    # On these columns, which span the regressors: near copies among those would bring the rounding back.
    effects, residuals = refined(y - fit.level, basis, columns, turn)
    corrected = fit._replace(
        basis=basis,
        triangle=turn @ fit.triangle,
        effects=effects,
        residuals=residuals,
        leverage=(basis**2).sum(axis=1),
    )
    return corrected, turn


def _plotted(fit: Ols, y: np.ndarray) -> Ols:
    """fit of y as Check reads it: with the rounding that would show in a row's influence numbers taken out."""
    # Cook's distance divides a residual's rounding by what the row's leverage leaves of 1, but for rows fitted without.
    least = (1 - fit.leverage).min(initial=1, where=1 - fit.leverage >= REFIT)
    return _corrected(fit, y, least * np.linalg.norm(fit.residuals))[0]


class _Without(NamedTuple):
    """What a fit to every row but one says of that row."""

    gap: float
    spare: float
    ssr: float
    rounding: float
    level_rounding: float


def _without(x: np.ndarray, y: np.ndarray, row: int) -> _Without:
    others = np.delete(y, row)
    fit = ols(others, np.delete(x, row, axis=0), "classical", None)
    own = solve_triangular(fit.triangle, x[row], trans="T")
    own += solve_triangular(fit.triangle, _missed(x[[row]], own[None], fit.triangle)[0], trans="T")
    # Cook's distance divides by what the row's leverage leaves of 1, so it can be large while this is next to nothing.
    scaled = (y[row] - fit.level - own @ fit.effects) / np.sqrt(1 + own @ own)
    # A row that nearly alone tells two regressors apart leaves them near copies without it, so rounding turns the
    # basis by up to 1e4 times what it does with every row.
    corrected, turn = _corrected(fit, others, min(abs(scaled), np.linalg.norm(fit.residuals)))
    own = solve_triangular(turn, own, trans="T")
    return _Without(
        gap=y[row] - fit.level - own @ corrected.effects,
        spare=1 / (1 + own @ own),
        ssr=corrected.residuals @ corrected.residuals,
        rounding=np.finfo(float).eps * fit.length,
        level_rounding=np.finfo(float).eps * abs(fit.level) * np.sqrt(len(others)),
    )


class _Influence(NamedTuple):
    fit: Ols  # as _plotted leaves it
    studentized_with_row: np.ndarray
    studentized_without_row: list[float | None]
    no_studentized: str | None  # why some rows have none
    cooks: np.ndarray


def _influence(s: Sample) -> _Influence:
    """A row has no studentized residual estimated without it when the model fits every other row exactly, within
    rounding, or rounding leaves that unsure (section 8)."""
    fit, y = s.classical, s.endog.to_numpy()
    n, k = fit.x.shape
    corrected = _plotted(fit, y)
    residuals, spare = corrected.residuals, 1 - corrected.leverage
    ssr = residuals @ residuals
    gaps = residuals / spare  # each row's outcome less what the model fitted without the row gives it
    ssr_without_row = ssr - gaps * residuals
    exact, unsure = [], []
    # With one degree of freedom every row leaves an exact fit, and only its leverage says whether to fit again.
    near = spare if fit.df == 1 else np.minimum(ssr_without_row / ssr, spare)
    for i in np.flatnonzero(near < REFIT):
        without = _without(fit.x, y, i)
        gaps[i], spare[i], ssr_without_row[i] = without.gap, without.spare, without.ssr
        length = np.sqrt(without.ssr)
        # Up to 1e6 times the fit's rounding plus 1e5 times the level's, the studentized residual can be over 1e-5 off.
        if length <= 10 * (np.sqrt(n) * without.rounding + without.level_rounding):
            exact.append(i)
        elif length <= 1e6 * without.rounding + 1e5 * without.level_rounding:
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
    scaled = gaps * np.sqrt(spare)
    with_row = scaled / np.sqrt(ssr / fit.df)
    with np.errstate(divide="ignore", invalid="ignore"):
        without_row = scaled / np.sqrt(ssr_without_row / (fit.df - 1))
    return _Influence(
        corrected,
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
    influence = _influence(s)
    fit = influence.fit
    qq = ProbPlot(influence.studentized_with_row)
    rows = s.exog.index.tolist()
    cooks = influence.cooks
    cutoff = 4 / len(cooks)
    _, _, skewness, kurtosis = jarque_bera(fit.residuals)
    terms = [term for term in s.exog.columns if term != "const"]
    correlation = s.exog[terms].corr()
    pairs = [(a, b, float(correlation.loc[a, b])) for i, a in enumerate(terms) for b in terms[i + 1 :]]
    vifs = dict(zip(terms, _vifs(fit.x).tolist(), strict=True))
    return {
        "rows": rows,
        "fitted": fit.fitted.tolist(),
        "residuals": fit.residuals.tolist(),
        "leverage": fit.leverage.tolist(),
        "cooks": cooks.tolist(),
        "studentized": influence.studentized_without_row,
        "influential": {"cutoff": cutoff, "rows": [row for row, d in zip(rows, cooks, strict=True) if d > cutoff]},
        "qq": {"theoretical": qq.theoretical_quantiles.tolist(), "sample": qq.sample_quantiles.tolist()},
        "skewness": float(skewness),
        "kurtosis": float(kurtosis),
        "vif": [{"term": term, "value": vif, "seFactor": vif**0.5} for term, vif in vifs.items()],
        "pairs": [
            {"terms": [a, b], "correlation": r}
            for a, b, r in sorted(pairs, key=lambda pair: -abs(pair[2]))[:CLOSEST_PAIRS]
        ],
        **({"noStudentized": influence.no_studentized} if influence.no_studentized else {}),
    }
