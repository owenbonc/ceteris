"""Fixed and random effects (P2.2), the tests and plots on their models and the Hausman test. A spec's estimator names
the unit column; its SEs are classical or clustered by that column or one it is nested in."""

from typing import NamedTuple

import numpy as np
import pandas as pd
import statsmodels.api as sm
from scipy import stats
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
from ..panel_data import by_date, changes_within
from ..summary import of_centered
from .diagnose import closest_pairs, diagnostic_reading, inflation, residual_plots, vif_table
from .estimate import (
    Fit,
    Sample,
    collinear_error,
    collinear_sets,
    collinear_within,
    complete_rows,
    conclusion,
    farthest,
    independent,
    listed,
    listed_rows,
    perfect,
    results_table,
    wald,
    zero_one,
)
from .refine import nested_test_of, reading_of, test_of
from .wald import (
    ALONE,
    Ols,
    between_ols,
    by_term,
    directions,
    fixed_spread,
    mean,
    panel_ols,
    scaled,
    shares_kept,
    unit_averages,
    unit_spread,
)

# The textbook Hausman variance difference, in units of fixed effects' variances, is rounding below this.
POSITIVE = 1e-10


class _Model(NamedTuple):
    """A fit whose sample is the data as they are and whose results are OLS on the estimator's transform of them."""

    fit: Fit
    spread: float  # the SD of what is fixed about a unit over that of the error that changes from row to row


def scaled_frame(columns: pd.DataFrame) -> pd.DataFrame:
    """The columns as scaled gives them, so that none leaves a double's range when it is averaged or squared."""
    return pd.DataFrame(scaled(columns.to_numpy())[0], columns.index, columns.columns)


def _averages[T: (pd.Series, pd.DataFrame)](data: T, units: np.ndarray) -> T:
    """Each row's average over its unit."""
    return data.groupby(units).transform("mean")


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
    """The rows a panel model uses, with its regressors alone and each row's unit and cluster as codes. Refuses units
    and an outcome neither estimator can use."""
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
    clusters = pd.factorize(rows[spec["clusterBy"]])[0] if "clusterBy" in spec else None
    return Sample(rows[outcome].astype(float), rows[spec["regressors"]].astype(float), clusters, lost, units=units)


def _unheld(s: Sample) -> tuple[list[str], list[list[str]]]:
    """What fixed effects can't hold of s's regressors: those that never change within a unit, and each other set the
    unit effects make collinear."""
    sets = collinear_within(s.exog, s.units)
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
    if s.groups is None:
        return s
    cluster, clusters = spec["clusterBy"], s.groups.max() + 1
    if changes_within(pd.DataFrame({cluster: s.groups}), s.units)[cluster]:
        raise EngineError(
            "bad-request",
            f"SEs of fixed and random effects can't be clustered by {cluster} here, because it changes within {unit}. "
            f"Cluster by {unit} or by a column that never changes within it, or use classical SEs.",
        )
    if clusters <= len(regressors):
        raise EngineError(
            "bad-request",
            f"SEs clustered by {cluster} need more {'units' if cluster == unit else 'groups'} than slopes: {cluster} "
            f"has {clusters} here and the model has {len(regressors)}. Leave some regressors out, or use classical "
            "SEs.",
        )
    return s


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
        answer = _unheld_terms(s, by_date(column(frame, time)).loc[s.exog.index] if time is not None else None)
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
        return len(independent(terms, lambda some: collinear_within(s.exog[some], s.units))[0])

    def leave_out(terms: list[str]) -> list[str] | None:
        staying = [term for term in terms if term in dummies]
        others = [term for term in terms if term not in dummies]
        held = staying and others and rank(staying) == rank(terms) == len(staying)
        return others if held else None

    return {
        "neverChange": still,
        "collinear": [{"terms": terms, "leaveOut": leave_out(terms)} for terms in collinear],
    }


def within_ols(endog: pd.Series, slopes: pd.DataFrame, units: np.ndarray) -> Ols:
    """Fixed effects of endog on the slopes it can hold: Stata leaves the others out, and the fit is the same whichever
    of a collinear set goes."""
    held, _ = independent(list(slopes.columns), lambda terms: collinear_within(slopes[terms], units))
    return panel_ols(endog.to_numpy(), slopes[held].to_numpy(), units, np.zeros(len(units)))


def between_units(endog: pd.Series, exog: pd.DataFrame, units: np.ndarray) -> Ols:
    """OLS of endog's unit averages on those of exog, the constant first, that aren't collinear."""
    values = scaled_frame(exog)
    averages = pd.DataFrame(unit_averages(values.to_numpy(), units)[0], columns=exog.columns)
    lengths = pd.Series(np.linalg.norm(values, axis=0), exog.columns)
    held, _ = independent(list(exog.columns), lambda terms: collinear_sets(averages[terms], lengths[terms].to_numpy()))
    return between_ols(endog.to_numpy(), exog[held].to_numpy(), units)


def _within_fit(s: Sample, spec: ModelSpec) -> Ols:
    """within_ols of s, whose residual variance is the rows'. Refuses a model that leaves it none."""
    outcome, unit = spec["outcome"], spec["estimator"]["unit"]
    fit = within_ols(s.endog, _slopes(s.exog), s.units)
    if fit.left < 1:
        raise EngineError(
            "bad-request",
            f"The model has {fit.absorbed} units and {fit.x.shape[1]} slopes that change within them but only "
            f"{len(s.endog)} complete rows, and fixed and random effects need more rows than the two together.",
        )
    if perfect(fit):
        raise EngineError(
            "bad-request",
            f"The regressors fit {outcome}'s changes within {unit} exactly, with no residual left to estimate standard "
            f"errors from, as when {outcome} or a rescale of it is among them. Leave out the regressor that restates "
            f"{outcome}.",
        )
    return fit


def _random_spread(s: Sample, within: Ols, unit: str) -> float:
    """unit_spread of s. Refuses fewer units than random effects needs."""
    between = between_units(s.endog, s.exog, s.units)
    if between.left < 1:
        raise EngineError(
            "bad-request",
            f"Random effects needs more units than coefficients to tell the units' own variance from the rows': {unit} "
            f"has {len(between.x)} here. Leave some regressors out.",
        )
    return unit_spread(within, between, s.units)


def _results(s: Sample, keep: np.ndarray) -> Ols:
    """OLS under classical SEs on s transformed as within_units does with keep."""
    return panel_ols(s.endog.to_numpy(), s.exog.to_numpy(), s.units, keep)


def _refuse_lone_rows(s: Sample, fit: Ols) -> None:
    """Refuses a term that one row alone identifies, as OLS does (5.5): beside the unit effects under fixed effects."""
    if fit.estimator == "fe":
        rows = np.bincount(s.units)[s.units]
        # A unit's own effect fits its only row, which is no fault.
        exact = (rows > 1) & (fit.leverage + 1 / rows >= ALONE)
    else:
        # Only where a unit alone identifies a term can one of its rows.
        near = (np.bincount(s.units, fit.leverage) >= ALONE).any()
        exact = _results(s, np.ones(len(s.endog))).exact if near else np.zeros(len(s.endog), dtype=bool)
    if not exact.any():
        return
    rest = s._replace(exog=s.exog[~exact], units=pd.factorize(s.units[~exact])[0])
    if fit.estimator == "fe":
        still, sets = _unheld(rest)
        sets = [still, *sets]
    else:
        sets = collinear_sets(rest.exog)
    identified = {term for terms in sets for term in terms}
    slopes = scaled_frame(_slopes(s.exog))
    changes = slopes - _averages(slopes, s.units) if fit.estimator == "fe" else slopes
    # Without such a term the rows sit so far out on a regressor that they fix its slope alone, within rounding.
    terms = [term for term in slopes if term in identified] or [farthest(changes, exact)]
    one = exact.sum() == 1
    raise EngineError(
        "bad-request",
        f"Without {listed_rows(s.exog.index[exact].tolist())} the model can't identify {listed(terms)}, so no SE means "
        "anything there, as when a dummy is 1 for one row only. Combine the category with another, leave the term "
        f"out, or filter the {'row' if one else 'rows'} out.",
    )


def _model(frame: pd.DataFrame, spec: ModelSpec) -> _Model:
    s = _sample(frame, spec)
    unit = spec["estimator"]["unit"]
    classical = _within_fit(s, spec)
    if spec["estimator"]["kind"] == "re":
        spread = _random_spread(s, classical, unit)
        classical = _results(s, shares_kept(s.units, spread))
    _refuse_lone_rows(s, classical)
    if spec["estimator"]["kind"] == "fe":
        spread = fixed_spread(classical, s.endog.to_numpy(), s.exog.to_numpy(), s.units)
    model = classical if s.groups is None else classical._replace(se="cluster", groups=s.groups)
    return _Model(Fit(s, model, classical, None), spread)


def _fitted(frame: pd.DataFrame, spec: ModelSpec) -> Fit:
    return _model(frame, spec).fit


def _squared_correlation(a: pd.Series, b: pd.Series, sizes: tuple[float, float]) -> float:
    """0 where either is constant, within the rounding of numbers of these sizes, which each is made from."""
    if min(np.ptp(x) - 1e-14 * size for x, size in zip((a, b), sizes, strict=True)) <= 0:
        return 0.0
    return float(np.corrcoef(a, b)[0, 1] ** 2)


def _r_squareds(s: Sample, fit: Ols) -> dict[str, float]:
    """Random effects' three as Stata reports them: the squared correlation of the outcome and its prediction from the
    slopes, of their changes within a unit, of their unit averages (one a unit) and of their values."""
    slopes = _slopes(pd.DataFrame(by_term(fit, s.exog.to_numpy()), s.exog.index, s.exog.columns))
    changes = changes_within(_slopes(s.exog), s.units)
    # A regressor that never changes adds only rounding to the changes within a unit.
    within, predicted = slopes.loc[:, changes].sum(axis=1), slopes.sum(axis=1)
    endog = pd.Series(scaled(s.endog.to_numpy())[0], s.endog.index)
    endog = endog - endog.mean()
    sizes = slopes.abs().sum(axis=1).max(), endog.abs().max()
    return {
        "within": _squared_correlation(within - _averages(within, s.units), endog - _averages(endog, s.units), sizes),
        "between": _squared_correlation(predicted.groupby(s.units).mean(), endog.groupby(s.units).mean(), sizes),
        "overall": _squared_correlation(predicted, endog, sizes),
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

    The result carries estimator, panel (units, rowsPerUnit, belowMost, singletons and unitShare; absorbed for fe; the
    three R-squareds in panel's r2 for re), r2 (within for fe, overall for re), no adjR2, and no const among an fe
    model's coefs. No hc3 column: rule 10 gives it to OLS alone, so a conclusion follows spec's SE type and is never
    borderline. focus, recipes and columns: as estimate.estimate reads them. t and F tests have units - 1 degrees of
    freedom, clusters - 1 under SEs clustered by a column above the unit, and n - units - slopes under fe's classical
    SEs.
    Raises EngineError("never-changes", terms=[...]) for regressors that never change within a unit (fe), and
    EngineError("collinear", terms=[...]) for those the unit effects make collinear.
    """
    model = _model(frame, spec)
    f, kind = model.fit, spec["estimator"]["kind"]
    s, counts = f.sample, np.bincount(f.sample.units)
    if kind == "fe":
        r2, own = f.classical.r2, {"absorbed": len(counts)}
    else:
        three = _r_squareds(s, f.model)
        r2, own = three["overall"], {"r2": three}
    return {
        "estimator": kind,
        **results_table(f, frame, spec, focus=focus, recipes=recipes, columns=columns),
        "r2": r2,
        "panel": {
            "units": len(counts),
            "rowsPerUnit": [int(counts.min()), float(counts.mean()), int(counts.max())],
            "belowMost": int((counts < counts.max()).sum()),
            "singletons": int((counts == 1).sum()),
            **own,
            "unitShare": float((model.spread / np.hypot(1, model.spread)) ** 2),
        },
    }


def run_test(
    frame: pd.DataFrame,
    spec: ModelSpec,
    test: TestRequest,
    *,
    smaller: pd.DataFrame | None,
    recipes: list[TermRecipe],
    columns: dict[str, ColumnRecipe],
) -> TestResult:
    """A joint, linear, restrictions, nested or diagnostic test on a fixed or random effects model, shaped as refine's
    and diagnose's are, without hc3. smaller: the frame of a nested test's other run, whose spec is in
    test["against"] and has spec's estimator; None for every other kind. recipes and columns: as helper reads them.
    Raises EngineError("bad-request") for a diagnostic P2.2 gives these models no card for."""
    kind, read = test["kind"], {"recipes": recipes, "columns": columns}
    if kind == "nested":
        against = test["against"]
        return nested_test_of(_fitted, frame, spec, smaller, against["spec"], against=against["runId"], **read)
    if kind in ("joint", "linear", "restrictions"):
        return test_of(_fitted(frame, spec), frame, spec, test, **read)
    if kind != "jarqueBera" or spec["estimator"]["kind"] != "fe":
        raise EngineError(
            "bad-request",
            "Random effects tests rest on large-sample results, so its residuals need no normality test."
            if kind == "jarqueBera"
            else "This test isn't established for fixed and random effects models.",
        )
    residuals = _fitted(frame, spec).model.residuals
    statistic, p, _, _ = jarque_bera(residuals)
    verdict = conclusion(float(p), None, spec["se"])
    return {
        "test": kind,
        "statistic": float(statistic),
        "df": [2],
        "p": float(p),
        "reading": diagnostic_reading(kind, verdict, len(residuals), spec["se"], False),
        "conclusion": verdict.verdict(),
    }


def hausman(frame: pd.DataFrame, spec: ModelSpec, *, time: str | None) -> TestResult:
    """Whether the fixed and random effects estimates differ, on either one's spec. statistic, df (two numbers) and p:
    the robust test, a Wald F under SEs clustered by the unit, or as spec's are, of the regressors' unit averages added
    to the random effects model; textbook: {statistic, df, p} of the chi-squared on the classical estimates, or
    {unavailable: why}. terms: the regressors whose coefficients both compare, those fixed effects can estimate less any
    that is the same for every unit in a period of time, the panel's time column, and any whose unit averages the model
    already holds.
    Raises EngineError("nothing-to-compare") when there is no coefficient to compare."""
    unit = spec["estimator"]["unit"]
    by = spec.get("clusterBy", unit)
    model = _model(frame, spec | {"estimator": {"kind": "re", "unit": unit}})
    s = model.fit.sample
    fixed, comparable = _fixed_effects_terms(s)
    if time is not None:
        same = _same_each_period(s.exog[comparable], by_date(column(frame, time)).loc[s.exog.index])
        comparable = [term for term in comparable if term not in same]
    regressors = scaled_frame(s.exog)  # whose units no F depends on
    averages = _averages(regressors[comparable], s.units).add_suffix(" average")
    exog, compared = pd.concat([regressors, averages], axis=1), comparable
    if collinear_sets(exog):
        exog, compared = regressors, []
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
    clusters = s.units if s.groups is None else s.groups
    q, count, slopes = len(compared), int(clusters.max() + 1), exog.shape[1] - 1
    if count <= slopes:
        raise EngineError(
            "bad-request",
            f"The Hausman test adds {q} unit averages to the model, which makes {slopes} slopes, and SEs clustered by "
            f"{by} need more {'units' if by == unit else 'groups'} than that: {by} has {count} here.",
        )
    # An average is rounded at its column's level, so those tested are of the columns less their means.
    tested = _averages(regressors[compared] - regressors[compared].mean(), s.units).add_suffix(" average")
    exog = pd.concat([regressors, tested], axis=1)
    robust = _results(s._replace(exog=exog), shares_kept(s.units, model.spread))._replace(se="cluster", groups=clusters)
    test = wald(robust, np.eye(slopes + 1)[-q:])
    verdict = conclusion(test["p"], None, "cluster")
    # Not a fixed effects model of its own, which a term not compared here could stop.
    held = s._replace(exog=s.exog[fixed])
    within = within_ols(held.endog, held.exog, held.units)
    return {
        "test": "hausman",
        **test,
        "reading": _hausman_reading(spec["estimator"]["kind"], verdict.rejects, listed(compared), unit),
        "conclusion": verdict.verdict(),
        "terms": compared,
        "identifyingUnits": None,
        "textbook": _textbook_hausman(Fit(held, within, within, None), model.fit, compared),
    }


def _fixed_effects_terms(s: Sample) -> tuple[list[str], list[str]]:
    """The regressors a fixed effects model can hold, one left out of each collinear relation the unit effects make as
    Stata leaves it out, and those whose coefficients don't depend on which was left out."""
    held, involved = independent(list(_slopes(s.exog).columns), lambda terms: collinear_within(s.exog[terms], s.units))
    return held, [term for term in held if term not in involved]


def _same_each_period(columns: pd.DataFrame, periods: pd.Series) -> set[str]:
    """The columns with one value in every period, such as period dummies, judged where a period has rows to compare."""
    shared = periods.notna() & periods.duplicated(keep=False)
    if columns.empty or not shared.any():
        return set()
    changes = changes_within(columns[shared], periods[shared].to_numpy())
    return {name for name in columns.columns if not changes[name]}


def _estimates(f: Fit, terms: list[str], powers: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """The classical estimates of terms, each over 2 to its power in powers, and their covariance."""
    fit, rows = f.classical, f.sample.exog.columns.get_indexer(terms)
    turned = np.ldexp(directions(fit, np.eye(len(fit.triangle))[rows]), fit.unit - fit.powers[rows] - powers)
    return turned.T @ fit.effects, turned.T @ turned * fit.variance


def _textbook_hausman(fixed: Fit, random: Fit, terms: list[str]) -> dict:
    """d'(V_fe - V_re)^-1 d of the classical estimates, chi-squared, when the difference is positive definite."""
    # Of the powers of two the data were taken by, only those the two fits don't share count.
    powers = fixed.classical.unit - fixed.classical.powers[fixed.sample.exog.columns.get_indexer(terms)]
    (within, variance), (both, smaller) = (_estimates(f, terms, powers) for f in (fixed, random))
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
    x, powers = scaled(f.model.x)
    exog = pd.DataFrame(x, columns=f.sample.exog.columns)
    # The columns as they were, in the units of what the transform left of them.
    before = _slopes(np.ldexp(f.sample.exog, -(f.model.powers + powers)))
    if "const" not in exog:
        exog.insert(0, "const", 1.0)
    # The transformed constant varies with the rows per unit; net of it a VIF means what it does under OLS.
    net = _slopes(exog - np.outer(exog["const"], mean(exog.to_numpy(), exog["const"].to_numpy())))
    correlation = of_centered(net.to_numpy(), np.linalg.norm(net, axis=0), np.linalg.norm(before, axis=0))
    return {
        **residual_plots(f.sample.exog.index, np.ldexp(f.model.fitted, f.model.unit), f.model),
        "vif": vif_table(list(net.columns), inflation(exog.to_numpy())),
        "pairs": closest_pairs(list(net.columns), correlation),
    }
