"""Panel data (P2.2): fixed and random effects, the tests and plots on their models, the Hausman test, and what a
dataset's panel is. A spec's estimator names the unit column; its SEs are classical or clustered by that column."""

from collections.abc import Iterator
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
from ..io import cell, inferred_kind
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


def _changes_within(columns: pd.DataFrame, units: np.ndarray) -> pd.Series:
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
    inference = {"cov_params_default": covariance, "df_resid": left, "df_resid_inference": df}
    return RegressionResultsWrapper(OLSResults(ols.model, ols.params.to_numpy(), bread, use_t=True, **inference))


def _lone_units(units: np.ndarray, exog: pd.DataFrame, sizes: np.ndarray) -> Iterator[tuple[int, list[str]]]:
    """Each unit whose rows alone identify some terms of the transformed exog, with the terms: the unit's scores sum
    to zero, so a clustered SE of such a term comes out near zero whatever the data, as leverage 1 does to OLS's
    robust SEs. sizes: as collinear_sets takes them."""
    q = np.linalg.qr(exog.to_numpy())[0]
    # A unit's share of the fit bounds its largest eigenvalue, so few units need the full check.
    for unit in np.flatnonzero(np.bincount(units, weights=(q**2).sum(axis=1)) >= SELF_FIT):
        here = units == unit
        if np.linalg.norm(q[here], 2) ** 2 >= SELF_FIT:
            alone = {term for terms in collinear_sets(exog[~here], sizes) for term in terms} - {"const"}
            yield int(unit), [term for term in exog.columns if term in alone] or list(_slopes(exog).columns)


def _alone(frame: pd.DataFrame, s: Sample, code: int, terms: list[str], unit: str) -> EngineError:
    value = cell(frame.loc[s.exog.index[np.argmax(s.groups == code)], unit])
    # Missing values elsewhere in the column make its whole numbers floats.
    value = int(value) if isinstance(value, float) and value.is_integer() else value
    return EngineError(
        "bad-request",
        f"Only the rows of {unit} {value} identify {listed(terms)}, so SEs clustered by {unit} mean nothing there, as "
        "when a dummy is 1 for one unit only. Leave the term out, or use classical SEs.",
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
        for code, terms in _lone_units(s.groups, exog, _sizes(s.exog)):
            raise _alone(frame, s, code, terms, unit)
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
            "Random effects tests rest on large-sample results, so its residuals need no normality test."
            if kind == "jarqueBera"
            else "This test isn't established for fixed and random effects models.",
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
    unit = spec["estimator"]["unit"]
    classical = {key: value for key, value in spec.items() if key != "clusterBy"} | {"se": "classical"}
    model = _model(frame, classical | {"estimator": {"kind": "re", "unit": unit}})
    s = model.fit.sample
    fixed, comparable = _fixed_effects_terms(s)
    if time is not None:
        same = _same_each_period(s.exog[comparable], column(frame, time).loc[s.exog.index])
        comparable = [term for term in comparable if term not in same]
    averages = _averages(s.exog[comparable], s.groups).add_suffix(" average")
    exog, compared = pd.concat([s.exog, averages], axis=1), comparable
    if collinear_sets(exog):
        exog, compared = s.exog, []
        for term in comparable:
            added = pd.concat([exog, averages[f"{term} average"]], axis=1)
            if not collinear_sets(added):
                exog, compared = added, [*compared, term]
    if not compared:
        raise EngineError(
            "bad-request",
            "The fixed and random effects estimates have nothing to compare: the model has no regressor that changes "
            f"within {unit}, beyond any that is the same for every {unit} in a period.",
        )
    q, units, slopes = len(compared), int(s.groups.max() + 1), exog.shape[1] - 1
    if units <= slopes:
        raise EngineError(
            "bad-request",
            f"The Hausman test adds {q} unit averages to the model, which makes {slopes} slopes, and SEs clustered by "
            f"{unit} need more units than that: {unit} has {units} here.",
        )
    sizes = _sizes(exog)
    endog, exog = _partly_demeaned(s, exog, model.row_variance, model.unit_variance)
    for code, terms in _lone_units(s.groups, exog, sizes):
        lone = [term for term in compared if f"{term} average" in terms]
        if lone:
            raise _alone(frame, s, code, lone, unit)
    robust = _results(endog, exog, s.groups, "cluster", left=len(endog) - slopes - 1, df=units - 1)
    test = wald(robust, np.eye(slopes + 1)[-q:])
    verdict = conclusion(test["p"], None, "cluster")
    within = classical | {"regressors": fixed, "estimator": {"kind": "fe", "unit": unit}}
    return {
        "test": "hausman",
        **test,
        "df": [q, units - 1],
        "reading": _hausman_reading(spec["estimator"]["kind"], verdict.rejects, listed(compared), unit),
        "conclusion": verdict.verdict(),
        "terms": compared,
        "textbook": _textbook_hausman(_fitted(frame.loc[s.exog.index], within), model.fit, compared),
    }


def _fixed_effects_terms(s: Sample) -> tuple[list[str], list[str]]:
    """The regressors a fixed effects model can hold, one left out of each collinear relation the unit effects make as
    Stata leaves it out, and those whose coefficients don't depend on which was left out."""
    slopes = _slopes(s.exog)
    changing = slopes.loc[:, _changes_within(slopes, s.groups)]
    within, sizes = changing - _averages(changing, s.groups), pd.Series(_sizes(changing), changing.columns)
    held, involved = list(changing.columns), set()
    while held and (sets := collinear_sets(within[held], sizes[held].to_numpy())):
        involved |= {term for terms in sets for term in terms}
        held = [term for term in held if term not in {terms[-1] for terms in sets}]
    return held, [term for term in held if term not in involved]


def _same_each_period(columns: pd.DataFrame, periods: pd.Series) -> set[str]:
    """The columns with one value in every period, such as period dummies, judged where a period has rows to compare."""
    shared = periods.notna() & periods.duplicated(keep=False)
    if columns.empty or not shared.any():
        return set()
    changes = _changes_within(columns[shared], periods[shared].to_numpy())
    return {name for name in columns.columns if not changes[name]}


def _textbook_hausman(fixed: Fit, random: Fit, terms: list[str]) -> dict:
    """d'(V_fe - V_re)^-1 d of the classical estimates, chi-squared, when the difference is positive definite."""
    d = (fixed.classical.params[terms] - random.classical.params[terms]).to_numpy()
    variance = fixed.classical.cov_params().loc[terms, terms].to_numpy()
    # In units of fixed effects' SEs, so no regressor's scale decides what is rounding.
    sizes = np.sqrt(np.diag(variance))
    difference = (variance - random.classical.cov_params().loc[terms, terms].to_numpy()) / np.outer(sizes, sizes)
    if np.linalg.eigvalsh(difference)[0] <= POSITIVE:
        return {
            "unavailable": "The textbook statistic can't be computed here: the difference between the two estimators' "
            "variances isn't positive definite."
        }
    statistic = float(d / sizes @ np.linalg.solve(difference, d / sizes))
    return {"statistic": statistic, "df": len(terms), "p": float(stats.chi2.sf(statistic, len(terms)))}


def _hausman_reading(kind: str, rejects: bool, terms: str, unit: str) -> str:
    if rejects:
        reading = f"The fixed and random effects estimates of {terms} differ at the 5 percent level, "
        if kind == "fe":
            return reading + "which is consistent with choosing fixed effects."
        return reading + (
            f"which random effects assumes they don't: what is fixed about each {unit} looks related to the regressors."
        )
    if kind == "fe":
        return (
            f"No evidence at the 5 percent level that the fixed and random effects estimates of {terms} differ. If "
            "they don't, random effects would be more precise; the choice is yours."
        )
    return (
        "No evidence at the 5 percent level against random effects: its estimates and fixed effects' don't clearly "
        f"differ for {terms}."
    )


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


def diagnose(frame: pd.DataFrame, spec: ModelSpec) -> DiagnoseResult:
    """Fitted values, residuals with their skewness and kurtosis, Q-Q points of the residuals in standard deviations,
    VIFs and the most correlated pairs, on the transformed model; no leverage, cooks, studentized or influential."""
    f = _fitted(frame, spec)
    residuals = f.model.resid
    exog = pd.DataFrame(f.model.model.exog, columns=f.model.model.exog_names)
    slopes = _slopes(exog)
    if "const" in exog:
        # The transformed constant varies with the rows per unit; net of it a VIF means what it does under OLS.
        const = exog["const"]
        slopes = slopes - np.outer(const, const @ slopes / (const @ const))
    scaled = slopes / _sizes(slopes)
    vifs = (np.linalg.inv(np.linalg.qr(scaled.to_numpy(), mode="r")) ** 2).sum(axis=1)
    _, _, skewness, kurtosis = jarque_bera(residuals)
    qq = ProbPlot(residuals / np.sqrt(f.classical.scale))
    return {
        "rows": f.sample.exog.index.tolist(),
        "fitted": f.model.fittedvalues.tolist(),
        "residuals": residuals.tolist(),
        "qq": {"theoretical": qq.theoretical_quantiles.tolist(), "sample": qq.sample_quantiles.tolist()},
        "skewness": float(skewness),
        "kurtosis": float(kurtosis),
        "vif": [
            {"term": term, "value": float(vif), "seFactor": float(vif**0.5)}
            for term, vif in zip(slopes.columns, vifs, strict=True)
        ],
        "pairs": closest_pairs(scaled.T @ scaled),
    }


class _Column(NamedTuple):
    name: str
    codes: np.ndarray
    distinct: int
    dated: bool  # whole numbers or dates, as a time column must be
    returns: bool  # every value on more than one row


def _panel_column(values: pd.Series) -> _Column | None:
    """values as a unit or a time: text, dates or whole numbers, none missing, with two rows a value on average."""
    if values.hasnans:
        return None
    whole = pd.api.types.is_numeric_dtype(values)
    if whole and not (values % 1 == 0).all():
        return None
    codes, distinct = pd.factorize(values)
    if 2 * len(distinct) > len(codes):
        return None
    dated = whole or inferred_kind(values) == "date"
    return _Column(str(values.name), codes, len(distinct), dated, bool(np.bincount(codes).min() > 1))


def suggest_panel(table: Table) -> Panel | None:
    """The first pair of table's columns, in column order, that together identify every row as P2.2 describes: a unit
    column of text, dates or whole numbers with two or more rows a value on average, and a time column of whole
    numbers or dates, every value of which appears in more than one row and which has fewer distinct values. None
    when no pair does. Compares columns only (rule 4)."""
    frame = table.frame
    found = [c for c in (_panel_column(frame[name]) for name in frame.columns) if c is not None][:_PAIR_COLUMNS]
    for pair in combinations(found, 2):
        # Of two with as many values, the one that can't be a time is the unit.
        unit, time = sorted(pair, key=lambda c: (-c.distinct, c.dated and c.returns))
        if not (time.dated and time.returns) or unit.distinct * time.distinct < len(frame):
            continue
        cells = unit.codes * time.distinct + time.codes
        if not (pd.Series(cells[:_PAIR_ROWS]).duplicated().any() or pd.Series(cells).duplicated().any()):
            return {"unit": unit.name, "time": time.name}
    return None


def _repeats(units: pd.Series, periods: pd.Series) -> pd.Index:
    """The rows that share a unit and period with another; a row missing either can't."""
    known = units.notna() & periods.notna()
    pairs = pd.DataFrame({"unit": units[known], "period": periods[known]})
    return pairs.index[pairs.duplicated(keep=False)]


def panel_shape(frame: pd.DataFrame, declared: Panel) -> PanelShape:
    """What the cleaned frame's panel is, declared in the frame's names: {units, rowsPerUnit: [fewest, average, most],
    noUnit, periods}, rowsPerUnit [0, 0, 0] when no row has a unit; periods is None without a time column, otherwise
    {count, balanced, repeats, noTime}. noUnit, repeats and noTime are {count, rows}, rows the first 100 positions."""
    units = column(frame, declared["unit"])
    counts = units.value_counts()
    shape = {
        "units": len(counts),
        "rowsPerUnit": [int(counts.min()), float(counts.mean()), int(counts.max())] if len(counts) else [0, 0, 0],
        "noUnit": some_rows(frame.index[units.isna()]),
        "periods": None,
    }
    if declared["time"] is None:
        return shape
    periods = column(frame, declared["time"])
    seen = periods[units.notna()].nunique()
    held = periods.groupby(units).nunique()
    return shape | {
        "periods": {
            "count": seen,
            "balanced": bool(len(counts)) and bool((held == seen).all()),
            "repeats": some_rows(_repeats(units, periods)),
            "noTime": some_rows(frame.index[periods.isna()]),
        }
    }


def repeated_rows(frame: pd.DataFrame, blocks: list[CleanBlock], declared: Panel) -> dict:
    """The health check's repeats: {count, rows, handled}, the rows of the data as loaded that share a unit and period
    with another, declared in loaded names with a time column. handled: after blocks no row does."""
    unit, time = declared["unit"], declared["time"]
    repeats = _repeats(column(frame, unit), column(frame, time))
    cleaned, _ = apply_pipeline(frame, blocks)
    left = _repeats(cleaned[renamed(unit, blocks)], cleaned[renamed(time, blocks)])
    return some_rows(repeats) | {"handled": bool(len(repeats)) and left.empty}


def constant_within(frame: pd.DataFrame, names: list[str], unit: str) -> dict[str, bool]:
    """For each named column, whether it never changes within a unit."""
    units = column(frame, unit).dropna()
    changes = _changes_within(frame.loc[units.index, names], units.to_numpy())
    return {name: not changes[name] for name in names}
