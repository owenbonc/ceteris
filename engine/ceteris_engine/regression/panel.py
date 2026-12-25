"""Fixed and random effects (P2.2), the tests and plots on their models and the Hausman test. A spec's estimator names
the unit column; its SEs are classical or clustered by that column."""

from collections.abc import Iterator
from typing import NamedTuple

import numpy as np
import pandas as pd
import statsmodels.api as sm
from scipy import stats
from scipy.linalg import solve_triangular
from scipy.sparse.csgraph import connected_components
from statsmodels.graphics.gofplots import ProbPlot
from statsmodels.stats.stattools import jarque_bera

from .. import EngineError
from ..clean import column
from ..contracts import (
    ColumnRecipe,
    DiagnoseResult,
    EstimateResult,
    FixedEffectsTerms,
    HelperRequest,
    HelperResult,
    ModelSpec,
    TermRecipe,
    TestRequest,
    TestResult,
)
from ..io import cell
from ..panel_data import changes_within
from .diagnose import closest_pairs, diagnostic_reading
from .estimate import (
    COLLINEAR,
    EXACT_FIT,
    LAST_DIGITS,
    Fit,
    Sample,
    collinear_error,
    collinear_sets,
    complete_rows,
    conclusion,
    listed,
    results_table,
    wald,
    zero_one,
)
from .refine import nested_test_of, reading_of, test_of
from .wald import Ols, combined, panel_ols, within_units

# A unit whose share of the fit is this close to 1 alone identifies a term, so a clustered SE of it means nothing.
SELF_FIT = 1 - 1e-8
# The textbook Hausman variance difference, in units of fixed effects' variances, is rounding below this.
POSITIVE = 1e-10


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


def _centered(exog: pd.DataFrame) -> pd.DataFrame:
    """exog's slopes less their means: beside a calendar year's level, its square and cube would pass for copies."""
    return exog - exog.mean().where(exog.columns != "const", 0)


def _within(exog: pd.DataFrame, units: np.ndarray) -> pd.DataFrame:
    """Each regressor's changes within its unit."""
    centered = _centered(exog)
    return centered - _averages(centered, units)


def _sizes(exog: pd.DataFrame) -> np.ndarray:
    """The lengths of the centered columns, which the rounding of any transform of them is judged against. A column's
    spread counts as at least the share of its level that collinear_sets gives it."""
    return np.maximum(*(np.linalg.norm(x, axis=0) for x in (_centered(exog), exog * LAST_DIGITS / COLLINEAR)))


def _rounding(singular: np.ndarray, shape: tuple[int, ...]) -> float:
    """The singular value of columns scaled by _sizes that rounding alone could leave."""
    return max(singular[0], 1) * max(max(shape) * np.finfo(float).eps, COLLINEAR)


def _collinear_within(exog: pd.DataFrame, sizes: np.ndarray) -> list[list[str]]:
    """Each independent set of terms in an exact linear relation once transformed: a connected part of the null space of
    the column-scaled design. A set of one is a column of zeros, which never changes, so the intercept joins it. sizes:
    _sizes of the columns before the transform."""
    x = exog.to_numpy()
    # QR first, so the SVD gives every null vector even when x has fewer rows than columns.
    _, singular, vt = np.linalg.svd(np.linalg.qr(x / np.where(sizes == 0, 1, sizes), mode="r"))
    rank = int((singular > _rounding(singular, x.shape)).sum())
    linked = np.abs(vt[rank:].T @ vt[rank:]) > 1e-8
    _, labels = connected_components(linked, directed=False)
    # By any link, since a term's own is its share squared: a period dummy's beside a calendar year is next to nothing.
    involved = linked.any(axis=1)
    sets = [list(exog.columns[involved & (labels == label)]) for label in dict.fromkeys(labels[involved])]
    return [["const", *terms] if len(terms) == 1 else terms for terms in sets]


def _slopes(exog: pd.DataFrame) -> pd.DataFrame:
    return exog.drop(columns="const", errors="ignore")


def _never_changes(names: list[str], unit: str) -> EngineError:
    one = len(names) == 1
    return EngineError(
        "never-changes",
        f"{listed(names)} never {'changes' if one else 'change'} within {unit}, so fixed effects can't estimate "
        f"{'it' if one else 'them'}. Leave {'it' if one else 'them'} out, or use random effects.",
        terms=names,
    )


def _rows(frame: pd.DataFrame, spec: ModelSpec) -> Sample:
    """The rows a panel model uses, with its regressors alone and each row's unit as a code. Refuses units and an
    outcome neither estimator can use."""
    outcome, unit = spec["outcome"], spec["estimator"]["unit"]
    rows, lost = complete_rows(frame, spec, unit)
    if rows.empty:
        raise EngineError("bad-request", "The data has no row where every variable of the model has a value.")
    units, names = pd.factorize(rows[unit])
    if len(names) < 2:
        raise EngineError("bad-request", f"The model needs at least two units, and {unit} has one value here.")
    if len(names) == len(rows):
        raise EngineError(
            "bad-request",
            f"Every {unit} has one row here, and fixed and random effects need units with more than one.",
        )
    if not changes_within(rows[[outcome]], units)[outcome]:
        raise EngineError(
            "bad-request", f"{outcome} never changes within {unit}, so fixed and random effects can't explain it."
        )
    return Sample(rows[outcome].astype(float), rows[spec["regressors"]].astype(float), units, lost)


def _unheld(s: Sample) -> tuple[list[str], list[list[str]]]:
    """What fixed effects can't hold of s's regressors: those that never change within a unit, and each other set the
    unit effects make collinear."""
    sets = _collinear_within(_within(s.exog, s.groups), _sizes(s.exog))
    # A set of one, which const joins, is a regressor that changes by no more than rounding.
    still = [term for terms in sets if "const" in terms for term in terms if term != "const"]
    return still, [terms for terms in sets if "const" not in terms]


def _sample(frame: pd.DataFrame, spec: ModelSpec) -> Sample:
    """_rows' sample, with const first among a random effects model's regressors. Refuses regressors the estimator
    can't use."""
    regressors, unit = spec["regressors"], spec["estimator"]["unit"]
    s = _rows(frame, spec)
    if spec["estimator"]["kind"] == "fe":
        still, collinear = _unheld(s)
        if still:
            raise _never_changes(still, unit)
        if collinear:
            raise collinear_error(collinear, where=f" within {unit}", assumption="FE.3")
    else:
        s = s._replace(exog=sm.add_constant(s.exog, has_constant="add"))
        collinear = collinear_sets(s.exog)
        if collinear:
            raise collinear_error(collinear, assumption="RE.3")
    units = s.groups.max() + 1
    if spec["se"] == "cluster" and units <= len(regressors):
        raise EngineError(
            "bad-request",
            f"SEs clustered by {unit} need more units than slopes: {unit} has {units} here and the model has "
            f"{len(regressors)}. Leave some regressors out, or use classical SEs.",
        )
    return s


def _project(endog: pd.Series, columns: pd.DataFrame, sizes: np.ndarray) -> _Projection:
    """OLS's residual sum of squares and the columns' rank, some of which may be collinear: Stata drops those, and
    the fit is the same whichever it drops. sizes: as _collinear_within takes them."""
    x, y = columns.to_numpy() / np.where(sizes == 0, 1, sizes), endog.to_numpy()
    u, singular, _ = np.linalg.svd(x, full_matrices=False)
    u = u[:, singular > _rounding(singular, x.shape)]
    residuals = y - u @ (u.T @ y)
    return _Projection(float(residuals @ residuals), u.shape[1])


def _period_dummies(exog: pd.DataFrame, periods: pd.Series) -> set[str]:
    """The 0/1 columns that are 1 on every row of one period and on no other row."""
    ones = {name: periods[exog[name] == 1] for name in zero_one(exog)}
    return {name for name, own in ones.items() if ((periods == own.iloc[0]) == (exog[name] == 1)).all()}


def fixed_effects_terms(frame: pd.DataFrame, spec: ModelSpec, *, time: str | None) -> FixedEffectsTerms:
    """What the fixed effects model spec can't hold, judged on the rows the terms that stay have. neverChange: the
    regressors that never change within a unit. collinear: each set the unit effects make collinear, with leaveOut, the
    terms to leave out of it: its period dummies stay (by time, the panel's time column) when they alone already hold
    every other term, as they hold experience; otherwise which to leave out is a choice, and leaveOut is None. Raises
    EngineError("bad-request") where fixed effects can't use the units or the outcome."""
    regressors = spec["regressors"]

    def ask(terms: list[str]) -> tuple[FixedEffectsTerms, list[str], int]:
        """The answer on the rows terms have together, the terms it leaves out, and how many rows those are."""
        s = _rows(frame, spec | {"regressors": terms})
        answer = _unheld_terms(s, column(frame, time).loc[s.exog.index] if time is not None else None)
        left_out = [term for held in answer["collinear"] for term in held["leaveOut"] or []]
        return answer, [*answer["neverChange"], *left_out], len(s.endog)

    if not regressors:
        return {"neverChange": [], "collinear": []}
    answer, named, rows = ask(regressors)
    stay = [term for term in regressors if term not in named]
    if not named or len(_rows(frame, spec | {"regressors": stay}).endog) == rows:
        return answer
    # A term left out no longer costs the model the rows it misses, on which another may be held after all. Where each
    # could stay without the others, one goes and the rest are asked about again.
    gone = [term for term in named if term in ask([*stay, term])[1]] or named[-1:]
    kept = [term for term in regressors if term not in gone]
    rest = fixed_effects_terms(frame, spec | {"regressors": kept}, time=time)
    # What a term was held by, or the rows that held it, may have gone since: one that adds no relation comes back.
    dropped = {*rest["neverChange"], *(term for held in rest["collinear"] for term in held["leaveOut"] or [])}
    settled = [term for term in kept if term not in dropped]
    choices = {"neverChange": [], "collinear": [held for held in rest["collinear"] if held["leaveOut"] is None]}
    for term in [*gone]:
        if ask([*settled, term])[0] == choices:
            settled.append(term)
            gone.remove(term)
    never = {term for term in answer["neverChange"] if term in gone} | set(rest["neverChange"])
    without = [{**held, "leaveOut": [t for t in held["leaveOut"] or [] if t in gone]} for held in answer["collinear"]]
    return {
        "neverChange": [term for term in regressors if term in never],
        "collinear": [held for held in without if held["leaveOut"]] + rest["collinear"],
    }


def _unheld_terms(s: Sample, periods: pd.Series | None) -> FixedEffectsTerms:
    """fixed_effects_terms' answer on s's rows, periods being each one's."""
    still, collinear = _unheld(s)
    dummies = _period_dummies(s.exog, periods) if periods is not None else set()

    def rank(terms: list[str]) -> int:
        columns = s.exog[terms]
        return _project(s.endog, _within(columns, s.groups), _sizes(columns)).rank

    def leave_out(terms: list[str]) -> list[str] | None:
        staying = [term for term in terms if term in dummies]
        others = [term for term in terms if term not in dummies]
        held = staying and others and rank(staying) == rank(terms) == len(staying)
        return others if held else None

    return {
        "neverChange": still,
        "collinear": [{"terms": terms, "leaveOut": leave_out(terms)} for terms in collinear],
    }


def _row_variance(s: Sample, spec: ModelSpec) -> float:
    """The within regression's residual variance, with n - units - slopes degrees of freedom."""
    outcome, unit = spec["outcome"], spec["estimator"]["unit"]
    slopes = _slopes(s.exog)
    endog = s.endog - _averages(s.endog, s.groups)
    within = _project(endog, _within(slopes, s.groups), _sizes(slopes))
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
    averages = _centered(s.exog).groupby(s.groups).mean()
    between = _project(s.endog.groupby(s.groups).mean(), averages, _sizes(s.exog))
    left = len(averages) - between.rank
    if left < 1:
        raise EngineError(
            "bad-request",
            f"Random effects needs more units than coefficients to tell the units' own variance from the rows': {unit} "
            f"has {len(averages)} here. Leave some regressors out.",
        )
    return max(0.0, between.ssr / left - row_variance * float(np.mean(1 / np.bincount(s.groups))))


def _keep(units: np.ndarray, row_variance: float, unit_variance: float) -> np.ndarray:
    """The share of its unit's average each row keeps, 1 less theta, which makes GLS of random effects OLS."""
    return np.sqrt(row_variance / (row_variance + np.bincount(units) * unit_variance))[units]


def _transformed(columns: pd.DataFrame, units: np.ndarray, keep: np.ndarray) -> pd.DataFrame:
    return pd.DataFrame(within_units(columns.to_numpy(), units, keep), columns.index, columns.columns)


def _results(s: Sample, keep: np.ndarray) -> Ols:
    """OLS under classical SEs on s transformed as within_units does with keep."""
    return panel_ols(s.endog.to_numpy(), s.exog.to_numpy(), s.groups, keep)


def _lone_units(units: np.ndarray, exog: pd.DataFrame, sizes: np.ndarray) -> Iterator[tuple[int, list[str]]]:
    """Each unit whose rows alone identify some terms of the transformed exog, with the terms: the unit's scores sum
    to zero, so a clustered SE of such a term comes out near zero whatever the data, as leverage 1 does to OLS's
    robust SEs. sizes: as _collinear_within takes them."""
    q = np.linalg.qr(exog.to_numpy())[0]
    # A unit's share of the fit bounds its largest eigenvalue, so few units need the full check.
    for unit in np.flatnonzero(np.bincount(units, weights=(q**2).sum(axis=1)) >= SELF_FIT):
        here = units == unit
        if np.linalg.norm(q[here], 2) ** 2 >= SELF_FIT:
            alone = {term for terms in _collinear_within(exog[~here], sizes) for term in terms} - {"const"}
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
    if spec["estimator"]["kind"] == "fe":
        keep = np.zeros(len(s.endog))
    else:
        unit_variance = _unit_variance(s, row_variance, unit)
        keep = _keep(s.groups, row_variance, unit_variance)
    if spec["se"] == "cluster":
        for code, terms in _lone_units(s.groups, _transformed(_centered(s.exog), s.groups, keep), _sizes(s.exog)):
            raise _alone(frame, s, code, terms, unit)
    classical = _results(s, keep)
    if spec["estimator"]["kind"] == "fe":
        effects = (s.endog - s.exog @ _coefficients(s, classical)).groupby(s.groups).mean()
        unit_variance = float(effects.var())
    return _Model(Fit(s, classical._replace(se=spec["se"]), classical, None), row_variance, unit_variance)


def _coefficients(s: Sample, fit: Ols) -> pd.Series:
    return pd.Series(combined(fit, np.eye(s.exog.shape[1]))[0], s.exog.columns)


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
    changes = changes_within(slopes, s.groups)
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
    Raises EngineError("never-changes", terms=[...]) for regressors that never change within a unit (fe), and
    EngineError("collinear", terms=[...]) for those the unit effects make collinear.
    """
    model = _model(frame, spec)
    f, kind = model.fit, spec["estimator"]["kind"]
    s, counts = f.sample, np.bincount(f.sample.groups)
    if kind == "fe":
        r2, own = f.classical.r2, {"absorbed": len(counts)}
    else:
        three = _r_squareds(s, _coefficients(s, f.model))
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
    residuals = _fitted(frame, spec).model.residuals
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
    Raises EngineError("nothing-to-compare") when there is no coefficient to compare."""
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
            "nothing-to-compare",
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
    keep = _keep(s.groups, model.row_variance, model.unit_variance)
    for code, terms in _lone_units(s.groups, _transformed(_centered(exog), s.groups, keep), _sizes(exog)):
        lone = [term for term in compared if f"{term} average" in terms]
        if lone:
            raise _alone(frame, s, code, lone, unit)
    robust = _results(s._replace(exog=exog), keep)._replace(se="cluster")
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
    changing = slopes.loc[:, changes_within(slopes, s.groups)]
    within, sizes = _within(changing, s.groups), pd.Series(_sizes(changing), changing.columns)
    held, involved = list(changing.columns), set()
    while held and (sets := _collinear_within(within[held], sizes[held].to_numpy())):
        involved |= {term for terms in sets for term in terms}
        held = [term for term in held if term not in {terms[-1] for terms in sets}]
    return held, [term for term in held if term not in involved]


def _same_each_period(columns: pd.DataFrame, periods: pd.Series) -> set[str]:
    """The columns with one value in every period, such as period dummies, judged where a period has rows to compare."""
    shared = periods.notna() & periods.duplicated(keep=False)
    if columns.empty or not shared.any():
        return set()
    changes = changes_within(columns[shared], periods[shared].to_numpy())
    return {name for name in columns.columns if not changes[name]}


def _estimates(f: Fit, terms: list[str]) -> tuple[np.ndarray, np.ndarray]:
    """The classical estimates of terms, and their covariance."""
    fit, rows = f.classical, f.sample.exog.columns.get_indexer(terms)
    turned = solve_triangular(fit.triangle, np.eye(len(fit.triangle))[rows].T, trans="T")
    return turned.T @ fit.effects, turned.T @ turned * (fit.residuals @ fit.residuals / fit.left)


def _textbook_hausman(fixed: Fit, random: Fit, terms: list[str]) -> dict:
    """d'(V_fe - V_re)^-1 d of the classical estimates, chi-squared, when the difference is positive definite."""
    (within, variance), (both, smaller) = (_estimates(f, terms) for f in (fixed, random))
    d = within - both
    # In units of fixed effects' SEs, so no regressor's scale decides what is rounding.
    sizes = np.sqrt(np.diag(variance))
    difference = (variance - smaller) / np.outer(sizes, sizes)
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
    residuals = f.model.residuals
    exog = pd.DataFrame(f.model.x, columns=f.sample.exog.columns)
    slopes = _slopes(exog)
    if "const" in exog:
        # The transformed constant varies with the rows per unit; net of it a VIF means what it does under OLS.
        const = exog["const"]
        slopes = slopes - np.outer(const, const @ slopes / (const @ const))
    scaled = slopes / np.linalg.norm(slopes, axis=0)
    vifs = (np.linalg.inv(np.linalg.qr(scaled.to_numpy(), mode="r")) ** 2).sum(axis=1)
    _, _, skewness, kurtosis = jarque_bera(residuals)
    qq = ProbPlot(residuals / np.sqrt(residuals @ residuals / f.model.left))
    return {
        "rows": f.sample.exog.index.tolist(),
        "fitted": f.model.fitted.tolist(),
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
