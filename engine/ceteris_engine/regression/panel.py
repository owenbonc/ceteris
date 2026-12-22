"""Panel data (P2.2): fixed and random effects, the tests and plots on their models, the Hausman test, and what a
dataset's panel is. A spec's estimator names the unit column; its SEs are classical or clustered by that column."""

from itertools import combinations
from typing import NamedTuple

import numpy as np
import pandas as pd
import statsmodels.api as sm
from scipy import stats
from statsmodels.graphics.gofplots import ProbPlot
from statsmodels.regression.linear_model import OLSResults, RegressionResultsWrapper
from statsmodels.stats.stattools import jarque_bera

from .. import EngineError
from ..clean import apply_pipeline, column, renamed, some_rows
from ..contracts import (
    CleanBlock,
    ColumnRecipe,
    DiagnoseResult,
    EstimateResult,
    HelperRequest,
    HelperResult,
    ModelSpec,
    Panel,
    PanelShape,
    Table,
    TermRecipe,
    TestRequest,
    TestResult,
)
from ..io import inferred_kind
from .diagnose import closest_pairs, diagnostic_reading
from .estimate import (
    EXACT_FIT,
    SELF_FIT,
    Fit,
    Sample,
    collinear_error,
    collinear_sets,
    complete_rows,
    conclusion,
    listed,
    results_table,
    wald,
)
from .refine import nested_test_of, reading_of, test_of

# The textbook Hausman variance difference, in units of fixed effects' variances, is rounding below this.
POSITIVE = 1e-10
# shortcut: the suggestion looks at the first 60 columns that could be a unit or a time, and rules pairs out on the
# first 2,000 rows, so a 100,000 by 50 file stays inside P0.3's load times; raise them if real panels are missed.
_PAIR_COLUMNS = 60
_PAIR_ROWS = 2_000


class _Projection(NamedTuple):
    ssr: float
    rank: int


class _Model(NamedTuple):
    """A fit whose sample is the data as they are and whose results are OLS on the estimator's transform of them."""

    fit: Fit
    row_variance: float  # of the error that changes from row to row
    unit_variance: float  # of what is fixed about a unit


def _averages[T: (pd.Series, pd.DataFrame)](data: T, units: np.ndarray) -> T:
    """Each row's average over its unit."""
    return data.groupby(units).transform("mean")


def _sizes(columns: pd.DataFrame) -> np.ndarray:
    return np.linalg.norm(columns.to_numpy(), axis=0)


def _changes_within(columns: pd.DataFrame, units: pd.Series | np.ndarray) -> pd.Series:
    """For each column, whether it changes within any unit."""
    return columns.groupby(units).nunique().gt(1).any()


def _slopes(exog: pd.DataFrame) -> pd.DataFrame:
    return exog.drop(columns="const", errors="ignore")


def _never_changes(names: list[str], unit: str) -> EngineError:
    one = len(names) == 1
    return EngineError(
        "bad-request",
        f"{listed(names)} never {'changes' if one else 'change'} within {unit}, so fixed effects can't estimate "
        f"{'it' if one else 'them'}. Leave {'it' if one else 'them'} out, or use random effects.",
    )


def _sample(frame: pd.DataFrame, spec: ModelSpec) -> Sample:
    """The rows a panel model uses, with const first among a random effects model's regressors, and each row's unit as
    a code. Refuses units and regressors the estimator can't use."""
    outcome, regressors = spec["outcome"], spec["regressors"]
    fixed, unit = spec["estimator"]["kind"] == "fe", spec["estimator"]["unit"]
    rows, lost = complete_rows(frame, spec, unit)
    if rows.empty:
        raise EngineError("bad-request", "The data has no row where every variable of the model has a value.")
    units, names = pd.factorize(rows[unit])
    endog, exog = rows[outcome].astype(float), rows[regressors].astype(float)
    if len(names) < 2:
        raise EngineError("bad-request", f"The model needs at least two units, and {unit} has one value here.")
    if len(names) == len(rows):
        raise EngineError(
            "bad-request",
            f"Every {unit} has one row here, and fixed and random effects need units with more than one.",
        )
    changes = _changes_within(rows[list(dict.fromkeys([outcome, *regressors]))], units)
    still = [name for name in regressors if not changes[name]]
    if fixed and still:
        raise _never_changes(still, unit)
    if not changes[outcome]:
        raise EngineError(
            "bad-request", f"{outcome} never changes within {unit}, so fixed and random effects can't explain it."
        )
    if fixed:
        collinear = collinear_sets(exog - _averages(exog, units), _sizes(exog))
        # A set of one changes by no more than rounding.
        still = [term for terms in collinear if "const" in terms for term in terms if term != "const"]
        if still:
            raise _never_changes(still, unit)
        if collinear:
            raise collinear_error(collinear, where=f" within {unit}", assumption="FE.3")
    else:
        exog = sm.add_constant(exog, has_constant="add")
        collinear = collinear_sets(exog)
        if collinear:
            raise collinear_error(collinear, assumption="RE.3")
    if spec["se"] == "cluster" and len(names) <= len(regressors):
        raise EngineError(
            "bad-request",
            f"SEs clustered by {unit} need more units than slopes: {unit} has {len(names)} here and the model has "
            f"{len(regressors)}. Leave some regressors out, or use classical SEs.",
        )
    return Sample(endog, exog, units, lost)


def _project(endog: pd.Series, columns: pd.DataFrame, sizes: np.ndarray) -> _Projection:
    """OLS's residual sum of squares and the columns' rank, some of which may be collinear: Stata drops those, and
    the fit is the same whichever it drops. sizes: as collinear_sets takes them."""
    x, y = columns.to_numpy() / np.where(sizes == 0, 1, sizes), endog.to_numpy()
    u, singular, _ = np.linalg.svd(x, full_matrices=False)
    u = u[:, singular > max(singular[0], 1) * max(x.shape) * np.finfo(float).eps]
    residuals = y - u @ (u.T @ y)
    return _Projection(float(residuals @ residuals), u.shape[1])


def _row_variance(s: Sample, spec: ModelSpec) -> float:
    """The within regression's residual variance, with n - units - slopes degrees of freedom."""
    outcome, unit = spec["outcome"], spec["estimator"]["unit"]
    slopes = _slopes(s.exog)
    endog = s.endog - _averages(s.endog, s.groups)
    within = _project(endog, slopes - _averages(slopes, s.groups), _sizes(slopes))
    units = s.groups.max() + 1
    left = len(endog) - units - within.rank
    if left < 1:
        raise EngineError(
            "bad-request",
            f"The model has {units} units and {within.rank} slopes that change within them but only {len(endog)} "
            "complete rows, and fixed and random effects need more rows than the two together.",
        )
    if within.ssr <= EXACT_FIT * (endog @ endog):
        raise EngineError(
            "bad-request",
            f"The regressors fit {outcome}'s changes within {unit} exactly, with no residual left to estimate standard "
            f"errors from, as when {outcome} or a rescale of it is among them. Leave out the regressor that restates "
            f"{outcome}.",
        )
    return within.ssr / left


def _unit_variance(s: Sample, row_variance: float, unit: str) -> float:
    """Stata's default for xtreg, re: the variance of an unweighted regression on the unit averages less the row
    variance over the harmonic mean of the rows per unit, and 0 where that is negative."""
    averages = s.exog.groupby(s.groups).mean()
    between = _project(s.endog.groupby(s.groups).mean(), averages, _sizes(averages))
    left = len(averages) - between.rank
    if left < 1:
        raise EngineError(
            "bad-request",
            f"Random effects needs more units than coefficients to tell the units' own variance from the rows': {unit} "
            f"has {len(averages)} here. Leave some regressors out.",
        )
    return max(0.0, between.ssr / left - row_variance * float(np.mean(1 / np.bincount(s.groups))))


def _partly_demeaned(s: Sample, exog: pd.DataFrame, row_variance: float, unit_variance: float):
    """The outcome and exog less theta times their unit averages, which makes GLS of random effects OLS."""
    theta = 1 - np.sqrt(row_variance / (row_variance + np.bincount(s.groups) * unit_variance))[s.groups]
    return s.endog - theta * _averages(s.endog, s.groups), exog - _averages(exog, s.groups).mul(theta, axis=0)


def _results(
    endog: pd.Series, exog: pd.DataFrame, units: np.ndarray, se: str, *, left: int, df: int
) -> RegressionResultsWrapper:
    """OLS on transformed data. Classical SEs take the error variance over left degrees of freedom. Clustered SEs take
    Stata's small-sample factor, units / (units - 1) * (n - 1) / (n - slopes - 1), which doesn't count the unit
    effects fixed effects absorbs. t and F tests have df degrees of freedom."""
    ols = sm.OLS(endog, exog).fit()
    bread = np.asarray(ols.normalized_cov_params)
    if se == "classical":
        covariance = bread * (ols.ssr / left)
    else:
        scores = exog.mul(ols.resid, axis=0).groupby(units).sum().to_numpy()
        n, count = len(endog), len(scores)
        factor = count / (count - 1) * (n - 1) / (n - _slopes(exog).shape[1] - 1)
        covariance = factor * (bread @ scores.T @ scores @ bread)
    inference = {"cov_params_default": covariance, "df_resid_inference": df}
    return RegressionResultsWrapper(OLSResults(ols.model, ols.params.to_numpy(), bread, use_t=True, **inference))


def _refuse_lone_units(s: Sample, exog: pd.DataFrame, labels: pd.Series) -> None:
    """Refuses a term that one unit's rows alone identify: that unit's scores sum to zero, so a clustered SE of the
    term comes out near zero whatever the data, as leverage 1 does to the robust SEs of OLS."""
    q = np.linalg.qr(exog.to_numpy())[0]
    # A unit's share of the fit bounds its largest eigenvalue, so few units need the full check.
    for unit in np.flatnonzero(np.bincount(s.groups, weights=(q**2).sum(axis=1)) >= SELF_FIT):
        here = s.groups == unit
        if np.linalg.norm(q[here], 2) ** 2 < SELF_FIT:
            continue
        alone = [term for terms in collinear_sets(exog[~here], _sizes(s.exog)) for term in terms if term != "const"]
        value = labels.iloc[np.flatnonzero(here)[0]]
        raise EngineError(
            "bad-request",
            f"Only the rows of {labels.name} {int(value) if value == value // 1 else value} tell apart "
            f"{listed(alone)}, so SEs clustered by {labels.name} mean nothing there, as when a dummy is 1 for one unit "
            "only. Leave the term out, or use classical SEs.",
        )


def _model(frame: pd.DataFrame, spec: ModelSpec) -> _Model:
    s = _sample(frame, spec)
    unit = spec["estimator"]["unit"]
    row_variance = _row_variance(s, spec)
    n, units, slopes = len(s.endog), int(s.groups.max() + 1), len(spec["regressors"])
    if spec["estimator"]["kind"] == "fe":
        endog, exog = s.endog - _averages(s.endog, s.groups), s.exog - _averages(s.exog, s.groups)
        left = classical_df = n - units - slopes
    else:
        unit_variance = _unit_variance(s, row_variance, unit)
        endog, exog = _partly_demeaned(s, s.exog, row_variance, unit_variance)
        left, classical_df = n - slopes - 1, units - 1
    if spec["se"] == "cluster":
        _refuse_lone_units(s, exog, frame.loc[s.exog.index, unit])
    classical = _results(endog, exog, s.groups, "classical", left=left, df=classical_df)
    if spec["estimator"]["kind"] == "fe":
        effects = (s.endog - s.exog @ classical.params).groupby(s.groups).mean()
        unit_variance = float(effects.var())
    model = classical
    if spec["se"] == "cluster":
        model = _results(endog, exog, s.groups, "cluster", left=left, df=units - 1)
    return _Model(Fit(s, model, classical, None), row_variance, unit_variance)


def _fitted(frame: pd.DataFrame, spec: ModelSpec) -> Fit:
    return _model(frame, spec).fit


def _squared_correlation(a: pd.Series, b: pd.Series) -> float:
    """0 where either is constant, within rounding."""
    if min(np.ptp(x) - 1e-12 * np.abs(x).max() for x in (a, b)) <= 0:
        return 0.0
    return float(np.corrcoef(a, b)[0, 1] ** 2)


def _r_squareds(s: Sample, params: pd.Series) -> dict[str, float]:
    """Random effects' three as Stata reports them: the squared correlation of the outcome and its prediction from the
    slopes, of their changes within a unit, of their unit averages (one a unit) and of their values."""
    slopes = _slopes(s.exog)
    changes = _changes_within(slopes, s.groups)
    moving = slopes.loc[:, changes]
    # A regressor that never changes adds only rounding to the changes within a unit.
    within = moving @ params[moving.columns]
    predicted = slopes @ params[slopes.columns]
    return {
        "within": _squared_correlation(within - _averages(within, s.groups), s.endog - _averages(s.endog, s.groups)),
        "between": _squared_correlation(predicted.groupby(s.groups).mean(), s.endog.groupby(s.groups).mean()),
        "overall": _squared_correlation(predicted, s.endog),
    }


def estimate(
    frame: pd.DataFrame,
    spec: ModelSpec,
    *,
    focus: str,
    recipes: list[TermRecipe],
    columns: dict[str, ColumnRecipe],
) -> EstimateResult:
    """Fixed effects (the within estimator) or random effects (GLS as Stata's xtreg, re) of spec's outcome on its
    regressors, by spec's estimator. Rows missing the unit are left out and counted in rowsLost.

    The result carries estimator, panel (units, rowsPerUnit, singletons and unitShare; absorbed for fe; the three
    R-squareds in panel's r2 for re), r2 (within for fe, overall for re), no adjR2, and no const among an fe model's
    coefs. No hc3 column: rule 10 gives it to OLS alone, so a conclusion follows spec's SE type and is never
    borderline. focus, recipes and columns: as estimate.estimate reads them. t and F tests have units - 1 degrees of
    freedom, or n - units - slopes under fe's classical SEs.
    Raises EngineError("bad-request") naming each regressor that never changes within a unit (fe), and
    EngineError("collinear", terms=[...]) for one the unit effects make collinear.
    """
    model = _model(frame, spec)
    f, kind = model.fit, spec["estimator"]["kind"]
    s, counts = f.sample, np.bincount(f.sample.groups)
    if kind == "fe":
        r2, own = float(f.classical.rsquared), {"absorbed": len(counts)}
    else:
        three = _r_squareds(s, f.model.params)
        r2, own = three["overall"], {"r2": three}
    return {
        "estimator": kind,
        **results_table(f, frame, spec, focus=focus, recipes=recipes, columns=columns),
        "r2": r2,
        "panel": {
            "units": len(counts),
            "rowsPerUnit": [int(counts.min()), float(counts.mean()), int(counts.max())],
            "singletons": int((counts == 1).sum()),
            **own,
            "unitShare": model.unit_variance / (model.unit_variance + model.row_variance),
        },
    }


def run_test(frame: pd.DataFrame, spec: ModelSpec, test: TestRequest, *, smaller: pd.DataFrame | None) -> TestResult:
    """A joint, linear, restrictions, nested or diagnostic test on a fixed or random effects model, shaped as refine's
    and diagnose's are, without hc3. smaller: the frame of a nested test's other run, whose spec is in
    test["against"] and has spec's estimator; None for every other kind.
    Raises EngineError("bad-request") for a diagnostic P2.2 gives these models no card for."""
    kind, se = test["kind"], spec["se"]
    if kind == "nested":
        against = test["against"]
        return nested_test_of(_fitted, frame, spec, smaller, against["spec"], against=against["runId"])
    if kind in ("joint", "linear", "restrictions"):
        return test_of(_fitted(frame, spec), se, test)
    if kind != "jarqueBera" or spec["estimator"]["kind"] != "fe":
        raise EngineError(
            "bad-request",
            "This test isn't established for fixed and random effects models."
            if kind != "jarqueBera"
            else "A random effects model's tests rest on large-sample results, so its residuals need no normality test.",
        )
    residuals = _fitted(frame, spec).model.resid
    statistic, p, _, _ = jarque_bera(residuals)
    verdict = conclusion(float(p), None, se)
    return {
        "test": kind,
        "statistic": float(statistic),
        "df": [2],
        "p": float(p),
        "reading": diagnostic_reading(kind, verdict, len(residuals), se, False),
        "conclusion": verdict.verdict(),
    }


def hausman(frame: pd.DataFrame, spec: ModelSpec, *, time: str | None) -> TestResult:
    """Whether the fixed and random effects estimates differ, on either one's spec. statistic, df (two numbers) and p:
    the robust test, a Wald F under SEs clustered by unit of the regressors' unit averages added to the random effects
    model; textbook: {statistic, df, p} of the chi-squared on the classical estimates, or {unavailable: why}. terms:
    the regressors whose coefficients both compare, those fixed effects can estimate less any that is the same for
    every unit in a period of time, the panel's time column, and any whose unit averages the model already holds.
    Raises EngineError("bad-request") when there is no coefficient to compare."""
    raise NotImplementedError


def helper(
    frame: pd.DataFrame,
    spec: ModelSpec,
    request: HelperRequest,
    *,
    recipes: list[TermRecipe],
    columns: dict[str, ColumnRecipe],
) -> HelperResult:
    """refine.helper's readings on a fixed or random effects model, without hc3."""
    return reading_of(_fitted(frame, spec), frame, spec, request, recipes=recipes, columns=columns)
