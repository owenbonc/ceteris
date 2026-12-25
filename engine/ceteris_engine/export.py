"""The runnable Python script every project exports (5.10): analysis.py in the project file (5.11).

The script carries the engine's own least squares (regression/wald.py) and repeats the rest of its semantics in plain
pandas, scipy and statsmodels, without importing ceteris_engine, so it runs without the app. It holds the project's
recipes and specs, never a fitted number: it reaches the file through the renderer, where rule 5 forbids hidden numbers.

Every value from the project reaches the script's text through _literal or _comment, except a filter's comparison,
checked against the engine's own: the script is run and shared, and its names, labels and notes come from datasets and
users.
"""

import inspect
import json
import platform
import unicodedata
from pathlib import PurePath
from string import Template
from typing import Any

import numpy
import pandas
import patsy
import scipy
import statsmodels

from . import EngineError
from .clean import _OPS, BOOLS, LONG_WHOLE, comparable, held, meant, numbers_if_all, renamed, without
from .contracts import CleanBlock, ColumnRecipe, Project, TermRecipe
from .io import EXACT, as_text, dates_of, iso_dates, read_csv, separator_of, unify, widths
from .regression.estimate import COLLINEAR, LAST_DIGITS, collinear_sets, listed, mde_form, product_of, standardized
from .regression.iv import WEAK
from .regression.panel import SELF_FIT
from .regression.wald import (
    BLOCK_ROWS,
    CELLS,
    CORRECT,
    LEFT,
    REFIT,
    TERMS,
    Ols,
    almost_a_copy,
    clear_powers,
    combined,
    corrected,
    exact_sum,
    exactly_added,
    in_blocks,
    lm_statistic,
    many_valued,
    mean,
    missed,
    no_f,
    no_se,
    ols,
    orthonormal,
    overidentified,
    panel_ols,
    pivots,
    powers_of_fitted,
    refined,
    scored,
    second_stage,
    settled,
    solved,
    sound,
    too_few_clusters,
    two_stage,
    typed,
    wald_f,
    white_regressors,
    whole,
    with_powers,
    within_units,
)

_CONSTANTS = {
    "BLOCK_ROWS": BLOCK_ROWS,
    "CELLS": CELLS,
    "CORRECT": CORRECT,
    "LEFT": LEFT,
    "REFIT": REFIT,
    "TERMS": TERMS,
}
_CONSTANTS |= {"LAST_DIGITS": LAST_DIGITS, "COLLINEAR": COLLINEAR, "SELF_FIT": SELF_FIT, "WEAK": WEAK}
_LIBRARIES = {"numpy": numpy, "scipy": scipy, "pandas": pandas, "statsmodels": statsmodels, "patsy": patsy}
_RULE = [in_blocks, mean, orthonormal, Ols, refined, ols, missed, corrected, settled, within_units, panel_ols, scored]
_RULE += [second_stage, two_stage, overidentified]
_RULE += [sound, combined, too_few_clusters, typed, solved, wald_f, clear_powers, whole, exact_sum, pivots, many_valued]
_RULE += [exactly_added, powers_of_fitted, with_powers, white_regressors, lm_statistic, almost_a_copy, no_f, no_se]
_RULE += [standardized, collinear_sets, listed]
_READING = [read_csv, separator_of, widths, unify, as_text, iso_dates, dates_of]
_READING += [comparable, held, meant, without, numbers_if_all]
# Pyodide loads python-calamine only for an Excel file, so the engine can't report it; tests/test_pins.py checks it.
CALAMINE = "0.6.2"

# What every script runs before its runs: the version check, then the engine's semantics as plain functions.
_PRELUDE = Template('''\
# -*- coding: utf-8 -*-
$title
#
# Ceteris wrote this from the project file. It reads each dataset from data/ exactly as Ceteris loaded it, rebuilds
# each run's Clean pipeline and built terms from the recipes that run used, re-estimates every run, reruns its tests
# and prints the results run by run. It needs only the libraries below.
#
# Ceteris ran Python $python with these libraries; other versions can change the last digits of a result:
#     pip install $pins
#     python analysis.py
# Run it in the unzipped project folder, beside data/.

import csv
import json
import platform
import re
import warnings
from fractions import Fraction
from io import BytesIO, TextIOWrapper
from itertools import islice
from math import fsum, gcd, lcm, sumprod
from pathlib import Path
from types import SimpleNamespace
from typing import Any, NamedTuple

import numpy as np
import pandas as pd
import patsy
import scipy
import statsmodels
import statsmodels.api as sm
from scipy import stats
from scipy.linalg import solve_triangular
from scipy.sparse.csgraph import connected_components
from statsmodels.stats.stattools import jarque_bera

PINNED = $versions
RUNNING = {
    "python": platform.python_version(),
    "numpy": np.__version__,
    "scipy": scipy.__version__,
    "pandas": pd.__version__,
    "statsmodels": statsmodels.__version__,
    "patsy": patsy.__version__,
}
for library, version in PINNED.items():
    if RUNNING[library] != version:
        warnings.warn(
            f"Ceteris used {library} {version} and this is {library} {RUNNING[library]}, so results may differ "
            "slightly.",
            stacklevel=1,
        )

DATA = Path(__file__).resolve().parent / "data"
# Every run's results by run id, as results.json holds them except that each test is its result alone, in the order
# the run lists its tests.
results = {}


def load(hash, name, fmt):
    """A dataset as Ceteris reads it: only empty cells count as missing."""
    data = (DATA / hash / name).read_bytes()
    if fmt == "csv":
        frame = read_csv(data)
    elif fmt in ("xlsx", "xls"):
        frame = pd.read_excel(BytesIO(data), engine="calamine", keep_default_na=False, na_values=[""])
    else:
        try:
            frame = pd.read_stata(BytesIO(data), convert_categoricals=True)
        except ValueError:
            # Repeated value labels can't become categories, so the codes load as numbers.
            frame = pd.read_stata(BytesIO(data), convert_categoricals=False)
    frame.columns = [str(name) for name in frame.columns]
    for name in frame.columns:
        frame[name] = unify(frame[name])
    return frame


$reading


def mark_missing(frame, columns, values):
    """The values become missing; a text column left holding only numbers becomes a number column."""
    frame = frame.copy()
    for name in columns:
        frame[name] = without(frame[name], values)
    return frame


def dummy(frame, columns, values):
    """1 where each column has its value, 0 elsewhere, and missing where any of the columns is missing."""
    hit = pd.Series(True, index=frame.index)
    for name, value in zip(columns, values, strict=True):
        hit &= frame[name] == meant(frame[name], value)
    return hit.astype(float).where(frame[columns].notna().all(axis=1))


$rule


def fit(frame, outcome, regressors, se, cluster=None, exclude=(), small_sample=False):
    """OLS on the rows that have every variable of the model, leaving out the rows in exclude (positions in the
    original file), with the classical fit beside it and the HC3 fit when the conclusion follows HC3."""
    names = list(dict.fromkeys([outcome, *regressors, *([cluster] if cluster else [])]))
    kept = frame.loc[~frame.index.isin(exclude), names]
    rows = kept.dropna()
    y = rows[outcome].astype(float)
    x = sm.add_constant(rows[regressors].astype(float), has_constant="add")
    groups = pd.factorize(rows[cluster])[0] if cluster else None
    classical = settled(ols(y.to_numpy(), x.to_numpy(), "classical", None), y.to_numpy())
    return SimpleNamespace(
        estimator="ols",
        frame=frame,
        y=y,
        x=x,
        se=se,
        cluster=cluster,
        groups=groups,
        lost={name: int(kept[name].isna().sum()) for name in names},
        model=classical._replace(se=se, groups=groups),
        classical=classical,
        # Once an estimand has a model under 250 observations, the conclusion follows HC3 (Long and Ervin 2000), except
        # beside cluster SEs: HC3 ignores the grouping.
        hc3=classical._replace(se="HC3") if se != "cluster" and small_sample else None,
    )


def iv_fit(frame, endogenous, instruments, outcome, regressors, se, cluster=None, exclude=()):
    """2SLS (Stata's ivregress 2sls, small), on the rows that have every variable of the model and every instrument,
    with its first stage and its reduced form: the endogenous regressor, and the outcome, on the instruments and the
    other regressors."""
    names = list(dict.fromkeys([outcome, *regressors, *instruments, *([cluster] if cluster else [])]))
    kept = frame.loc[~frame.index.isin(exclude), names]
    rows = kept.dropna()
    x = sm.add_constant(rows[regressors].astype(float), has_constant="add")
    on = x.drop(columns=endogenous).join(rows[instruments].astype(float))
    groups = pd.factorize(rows[cluster])[0] if cluster else None

    def run(y, x, classical, **more):
        model = classical._replace(se=se, groups=groups)
        return SimpleNamespace(y=y, x=x, se=se, groups=groups, model=model, classical=classical, hc3=None, **more)

    def stage(name):
        y = rows[name].astype(float)
        return run(y, on, settled(ols(y.to_numpy(), on.to_numpy(), "classical", None), y.to_numpy()))

    reduced, y = stage(outcome), x[endogenous]
    classical, first = two_stage(
        reduced.y.to_numpy(), stage(endogenous).classical, y.to_numpy(), x.columns.get_loc(endogenous), len(instruments)
    )
    lost = {name: int(kept[name].isna().sum()) for name in names}
    return run(
        reduced.y,
        x,
        classical,
        estimator="2sls",
        frame=frame,
        cluster=cluster,
        lost=lost,
        instruments=instruments,
        first=run(y, on, first),
        reduced=reduced,
    )


def averages(data, units):
    """Each row's average over its unit."""
    return data.groupby(units).transform("mean")


def changing(x, units):
    """The columns that change within a unit."""
    return [name for name, changes in x.groupby(units).nunique().gt(1).any().items() if changes]


def centered(x):
    """The columns less their means, but for the constant: a calendar year's level would hide its square and cube."""
    return x - x.mean().where(x.columns != "const", 0)


def lengths(x):
    """The centered columns' lengths, each at least a small share of its level's."""
    return np.maximum(*(np.linalg.norm(c, axis=0) for c in (centered(x), x * LAST_DIGITS / COLLINEAR)))


def rounding(singular):
    """The singular value of columns scaled by lengths that rounding alone could leave, over any number of rows."""
    return max(singular[0], 1) * COLLINEAR


def project(y, x, sizes):
    """OLS's residual sum of squares and the rank of the columns x, which may be collinear. sizes: the columns'
    lengths before any transform, which their rounding is judged against."""
    left, singular, _ = np.linalg.svd(x.to_numpy() / np.where(sizes == 0, 1, sizes), full_matrices=False)
    left = left[:, singular > rounding(singular)]
    residuals = y.to_numpy() - left @ (left.T @ y.to_numpy())
    return float(residuals @ residuals), left.shape[1]


def transformed(x, units, keep):
    return pd.DataFrame(within_units(x.to_numpy(), units, keep), x.index, x.columns)


def coefficients(x, fit):
    return pd.Series(combined(fit, np.eye(x.shape[1]))[0], x.columns)


def share_kept(run):
    """The share of its unit's average each row keeps, 1 less theta, which turns random effects' GLS into OLS."""
    row = run.row_variance
    return np.sqrt(row / (row + np.bincount(run.groups) * run.unit_variance))[run.groups]


def panel_fit(frame, estimator, unit, outcome, regressors, se, exclude=()):
    """Fixed effects ("fe", the within estimator, Stata's xtreg, fe) or random effects ("re", GLS with the variance
    components xtreg, re takes by default), on the rows that have every variable of the model and a unit."""
    names = list(dict.fromkeys([outcome, *regressors, unit]))
    kept = frame.loc[~frame.index.isin(exclude), names]
    rows = kept.dropna()
    units = pd.factorize(rows[unit])[0]
    y, slopes = rows[outcome].astype(float), rows[regressors].astype(float)
    n, count = len(y), int(units.max()) + 1
    slopes_centered = centered(slopes)
    ssr, rank = project(y - averages(y, units), slopes_centered - averages(slopes_centered, units), lengths(slopes))
    run = SimpleNamespace(
        estimator=estimator,
        frame=frame,
        y=y,
        x=slopes if estimator == "fe" else sm.add_constant(slopes, has_constant="add"),
        se=se,
        unit=unit,
        cluster=unit if se == "cluster" else None,
        groups=units,
        exclude=exclude,
        lost={name: int(kept[name].isna().sum()) for name in names},
        hc3=None,
        # The variance of the error that changes from row to row.
        row_variance=ssr / (n - count - rank),
    )
    if estimator == "fe":
        keep = np.zeros(n)
    else:
        means = centered(run.x).groupby(units).mean()
        between, rank = project(y.groupby(units).mean(), means, lengths(run.x))
        if count <= rank:
            raise NoTest(
                f"Random effects needs more units than coefficients to tell the units' own variance from the rows': "
                f"{unit} has {count} here. Leave some regressors out."
            )
        share = run.row_variance * np.mean(1 / np.bincount(units))
        run.unit_variance = max(0, between / (count - rank) - share)
        keep = share_kept(run)
    run.classical = panel_ols(run.y, run.x, units, keep)
    run.model = run.classical._replace(se=se)
    if estimator == "fe":
        run.unit_variance = float((run.y - slopes @ coefficients(slopes, run.classical)).groupby(units).mean().var())
    return run


def squared_correlation(a, b):
    if min(np.ptp(x) - 1e-12 * np.abs(x).max() for x in (a, b)) <= 0:
        return 0
    return float(np.corrcoef(a, b)[0, 1] ** 2)


def panel_numbers(run):
    """The units, the R-squared the estimator reports and the units' share of the error variance."""
    counts = np.bincount(run.groups)
    numbers = {
        "units": len(counts),
        "rowsPerUnit": [int(counts.min()), float(counts.mean()), int(counts.max())],
        "singletons": int((counts == 1).sum()),
        "unitShare": run.unit_variance / (run.unit_variance + run.row_variance),
    }
    if run.estimator == "fe":
        return {"r2": run.classical.r2, "panel": {**numbers, "absorbed": len(counts)}}
    slopes, params = run.x.drop(columns="const"), coefficients(run.x, run.model)
    moving = changing(slopes, run.groups)
    within, fitted = slopes[moving] @ params[moving], slopes @ params[slopes.columns]
    r2 = {
        "within": squared_correlation(within - averages(within, run.groups), run.y - averages(run.y, run.groups)),
        "between": squared_correlation(fitted.groupby(run.groups).mean(), run.y.groupby(run.groups).mean()),
        "overall": squared_correlation(fitted, run.y),
    }
    return {"r2": r2["overall"], "panel": {**numbers, "r2": r2}}


class NoTest(Exception):
    """A test there is no answer to, saying why."""


def wald_or_why(fit, matrix, values=None, test="joint"):
    """The Wald F that matrix @ coefficients equal values (zeros when None), under fit's SEs, or why the data can't
    give it."""
    f = wald_f(fit, matrix, values)
    if f is None:
        few = too_few_clusters(fit, matrix)
        kind = "too-few-clusters" if few else "too-little-variation"
        return {"kind": kind, "unavailable": no_f(test, fit, len(matrix) if few else 0)}
    return {"statistic": f, "p": float(stats.f.sf(f, len(matrix), fit.df))}


def wald(fit, matrix, values=None, test="joint"):
    f = wald_or_why(fit, matrix, values, test)
    if "unavailable" in f:
        raise NoTest(f["unavailable"])
    return f


def terms_f(run, rows, test="joint"):
    """The Wald F that the coefficients these rows pick are all zero, under the model's SEs with the classical one
    beside it, or why there is none."""
    own = wald_or_why(run.model, rows, test=test)
    if "unavailable" in own:
        return own
    f = {"stat": own["statistic"], "p": own["p"], "df": [len(rows), run.model.df]}
    return {**f, "classical": wald_or_why(run.classical, rows, test=test)}


def overall_f(run):
    """The Wald F of every slope, with the HC3 one beside it too."""
    slopes = np.eye(run.x.shape[1])[run.x.columns != "const"]
    f = terms_f(run, slopes, test="overall")
    if "unavailable" in f:
        return f
    f["robust"] = run.se != "classical"
    if run.hc3 is not None:
        f["hc3"] = wald_or_why(run.hc3, slopes, test="overall")
    return f


def two_sided(t, df):
    return 2 * stats.t.sf(np.abs(t), df)


def columns(fit):
    """Each coefficient's SE, t, p and confidence interval under fit's SEs, or why the data can't give them."""
    estimates, ses, given = combined(fit, np.eye(fit.x.shape[1]))
    t = np.divide(estimates, ses, out=np.zeros_like(ses), where=given)
    half = stats.t.isf(0.05 / 2, fit.df) * ses
    rows = zip(given, ses, t, two_sided(t, fit.df), estimates - half, estimates + half, strict=True)
    return [
        {"se": float(se), "t": float(t), "p": float(p), "ci": [float(a), float(b)]}
        if told
        else {"unavailable": no_se(fit)}
        for told, se, t, p, a, b in rows
    ]


def conclusion(result):
    """Significant at 5 percent, following HC3 where it is there; borderline where the model's p and HC3's disagree."""
    significant = result.get("hc3", result)["p"] < 0.05
    return {"significant": significant, "borderline": "hc3" in result and (result["p"] < 0.05) != significant}


def tested(name, test, *arguments, **options):
    """A test's result with its conclusion, as for a coefficient, or why there is none."""
    try:
        with np.errstate(all="ignore"):
            result = test(*arguments, **options)
    except NoTest as reason:
        return {"test": name, "unavailable": str(reason)}
    try:
        json.dumps(result, allow_nan=False)
    except ValueError:
        why = "The answer holds a number too large or undefined to state. Rescale the model's variables so their "
        return {"test": name, "unavailable": why + "values lie nearer 1, or leave out the one that is far off."}
    return {**result, "conclusion": conclusion(result)}


def mde(run, focus, unit, held):
    """2.8 times the SE, under the SEs the conclusion follows, of the variable of interest's effect: its coefficient
    plus each held term's times factor * prod(mean(v) ** k), the means over the run's rows. The effect the model
    has an 80 percent chance to detect at 5 percent, in the units of the result's reading: log points of the outcome
    when its percentage is too large for a number. Only why, when the data can't give that SE."""
    means = {v: float(run.frame.loc[run.x.index, v].mean()) for _, _, powers in held for v in powers}
    weights = pd.Series(0, index=run.x.columns, dtype=float)
    weights[focus] = 1
    for term, factor, powers in held:
        weights[term] += factor * np.prod([means[v] ** k for v, k in powers.items()])
    under = run.model if run.hc3 is None else run.hc3
    _, (se,), (given,) = combined(under, weights.to_numpy()[None, :])
    if not given:
        return {"unavailable": no_se(under)}
    se = float(se)
    detectable = 2.8 * se
    too_large = unit == "percent" and detectable > np.log(np.finfo(float).max / 100)
    if too_large:
        unit = "level"
    value = detectable / 100 if unit == "perPercent" else detectable
    if unit == "percent":
        value = 100 * np.expm1(detectable)
    return {
        "value": float(value),
        "unit": unit,
        "se": se,
        **({"at": means} if means else {}),
        **({"percentTooLarge": True} if too_large else {}),
    }


def zero_one(x):
    """The columns whose values are exactly 0 and 1."""
    return [name for name in x.columns if set(x[name].unique()) == {0, 1}]


def coefficient_table(run):
    """Each term's estimate with its SEs, t, p and interval. A coefficient has a conclusion when the data can give every
    SE it rests on."""
    estimates, _, _ = combined(run.model, np.eye(run.x.shape[1]))
    classical, hc3 = columns(run.classical), None if run.hc3 is None else columns(run.hc3)
    coefs = []
    for i, (term, column) in enumerate(zip(run.x.columns, columns(run.model), strict=True)):
        beside = classical[i].get("se", classical[i])
        coef = {"term": term, "estimate": float(estimates[i]), **column, "classicalSe": beside}
        if hc3 is not None:
            coef["hc3"] = hc3[i]
        if "p" in coef:
            # A robustness row under another SE type is judged by its own p, not by the HC3 the conclusion follows.
            coef["ownSignificant"] = coef["p"] < 0.05
            if "p" in coef.get("hc3", coef):
                coef["conclusion"] = conclusion(coef)
        coefs.append(coef)
    return coefs


def on_instruments(run, count):
    """The instruments are the last count terms."""
    return {"coefs": coefficient_table(run), "f": terms_f(run, np.eye(run.x.shape[1])[-count:])}


def instrument_numbers(run):
    """The first stage, with the instruments' own share of the endogenous regressor and whether they are weak by the
    rule of thumb of 10 (Staiger and Stock's), and the reduced form."""
    count, fit = len(run.instruments), run.first.classical
    first, moved = on_instruments(run.first, count), float(fit.effects[-count:] @ fit.effects[-count:])
    first["partialR2"] = moved / (moved + float(fit.residuals @ fit.residuals))
    if "stat" in first["f"]:
        first["weak"] = first["f"]["stat"] < WEAK
    return {"firstStage": first, "reducedForm": on_instruments(run.reduced, count)}


def estimate(run, focus, unit, held, product=()):
    """The coefficient table, the 0/1 regressors, R-squared, the overall F and the minimum detectable effect, and
    what a panel model says of its units or 2SLS of its instruments. product: the two variables the variable of
    interest is the product of. When both are 0/1 and in the model, its coefficient is the extra gap: how much one's
    gap differs between the other's groups, in the outcome's units. Fixed effects' unit effects hold a variable that
    never changes within a unit."""
    binary = zero_one(run.x)
    held_groups = binary
    if run.estimator == "fe":
        absent = run.frame.loc[run.x.index, [v for v in product if v not in run.x and v in run.frame]]
        held_groups = binary + [v for v in zero_one(absent) if not changing(absent[[v]], run.groups)]
    gap = None
    if product and set(product) <= set(held_groups):
        gap = {"term": focus, "of": product[1], "at": product[0]}
    result = {
        "n": len(run.y),
        "df": run.model.df,
        "rowsLost": run.lost,
        "coefs": coefficient_table(run),
        "binary": binary,
        "f": overall_f(run),
        "seType": run.se,
        # The difference between two percentage gaps is no one percentage.
        "mde": mde(run, focus, "level" if gap and unit == "percent" else unit, held),
    }
    if gap:
        result["gap"] = gap
    if run.cluster:
        result["clusterBy"] = run.cluster
    if run.estimator == "ols":
        return {**result, "r2": run.model.r2, "adjR2": run.model.adjusted_r2}
    if run.estimator == "2sls":
        return {**result, **instrument_numbers(run)}
    return {**result, **panel_numbers(run)}


def reset(run):
    """RESET: do the squares and cubes of the fitted values help predict the outcome?"""
    x, refused = with_powers(run.model, run.y.to_numpy())
    if refused:
        raise NoTest(refused)
    powers = np.eye(2, x.shape[1], k=x.shape[1] - 2)
    classical = ols(run.y.to_numpy(), x, "classical", None)
    model = classical._replace(se=run.se, groups=run.groups)
    result = {"test": "reset", **wald(model, powers, test="reset"), "df": [2, model.df]}
    result["classical"] = wald(classical, powers, test="reset")
    if run.hc3 is not None:
        result["hc3"] = wald(classical._replace(se="HC3"), powers, test="reset")
    return result


def variance_test(run, test, regressors):
    """Do these regressors explain the squared residuals? The LM form, n times the auxiliary R-squared."""
    (statistic, refused), df = lm_statistic(run.classical, regressors), regressors.shape[1] - 1
    if refused:
        raise NoTest(refused)
    return {"test": test, "statistic": statistic, "df": [df], "p": float(stats.chi2.sf(statistic, df))}


def breusch_pagan(run):
    """Does the error variance change with the regressors?"""
    return variance_test(run, "breuschPagan", run.classical.x)


def white(run):
    """White's special form: does the error variance change with the fitted values and their square?"""
    regressors, refused = white_regressors(run.classical, run.y.to_numpy())
    if refused:
        raise NoTest(refused)
    return variance_test(run, "white", regressors)


def normality(run):
    """Jarque-Bera: are the residuals' skewness and kurtosis those of a normal distribution?"""
    statistic, p, _, _ = jarque_bera(run.classical.residuals)
    return {"test": "jarqueBera", "statistic": float(statistic), "df": [2], "p": float(p)}


def overid(run):
    """Do the instruments agree with one another? Sargan's test under classical SEs and Wooldridge's robust score
    test under HC1, as Stata's estat overid."""
    spare = len(run.instruments) - 1
    if not spare:
        raise NoTest("One instrument: nothing in the data can test it. It rests on your reasoning.")
    if run.se == "cluster":
        raise NoTest("No overidentification test is defined here for clustered SEs.")
    statistic = overidentified(run.model, run.first.classical, spare + 1)
    if statistic is None:
        raise NoTest(no_f("overid", run.model))
    return {"test": "overid", "statistic": statistic, "df": [spare], "p": float(stats.chi2.sf(statistic, spare))}


def endogeneity(run):
    """Do OLS and 2SLS differ? The F of the first stage's residual added to OLS, as Stata's estat endogenous."""
    x = np.column_stack([run.x, run.first.classical.residuals])
    n, k = x.shape
    if n <= k:
        raise NoTest(
            f"This test adds the first stage's residual to the equation, which makes {k} coefficients, so it needs "
            f"more than {k} rows and has {n}."
        )
    y, residual = run.y.to_numpy(), np.eye(k)[-1:]
    classical = settled(ols(y, x, "classical", None), y)
    model = classical._replace(se=run.se, groups=run.groups)
    return {
        "test": "endogeneity",
        **wald(model, residual, test="endogeneity"),
        "df": [1, model.df],
        "classical": wald(classical, residual, test="endogeneity"),
    }


def matrix(run, restrictions):
    """The weights and values of the restrictions, each a list of (term, weight) pairs and the value their weighted sum
    takes, solved for one another."""
    names = list(run.x.columns)
    placed = [([(names.index(term), weight) for term, weight in weights], value) for weights, value in restrictions]
    rows = typed(placed, len(names))
    if rows is None:
        raise NoTest(
            "A weight or value here has more than 15 significant digits, or lies too close to zero, so the engine "
            "can't be sure of its last digits. Shorten it, or rescale the model's variables so it lies nearer 1."
        )
    apart = solved(run.classical, rows)
    if apart is None:
        raise NoTest(
            "These restrictions can't be tested together: one repeats or contradicts another, or its weights cancel."
        )
    return apart


def f_test(run, test, restrictions):
    """A Wald F test of the restrictions together, under the model's SEs, with the classical and HC3 versions."""
    rows, values = matrix(run, restrictions)
    result = {"test": test, **wald(run.model, rows, values), "df": [len(restrictions), run.model.df]}
    if run.hc3 is not None:
        result["hc3"] = wald(run.hc3, rows, values)
    result["classical"] = wald(run.classical, rows, values)
    return result


def joint(run, terms):
    """Are these coefficients all zero?"""
    return f_test(run, "joint", [([(term, 1)], 0) for term in terms])


def nested(run, extra, against):
    """Does this run's model improve on the smaller run's? An F test of the terms it adds, on this run's sample."""
    return {**f_test(run, "nested", [([(term, 1)], 0) for term in extra]), "against": against}


def linear(run, combination, value, direction=None):
    """A t test that the weighted sum of coefficients equals value, with the one-sided p in the expected direction."""
    rows, values = matrix(run, [(combination, value)])

    def t(fit, one_sided):
        (gap,), (se,), (given,) = combined(fit, rows, values)
        if not given:
            raise NoTest(no_se(fit))
        statistic = gap / se
        result = {"statistic": float(statistic), "p": float(two_sided(statistic, fit.df))}
        if one_sided and direction is not None:
            tail = stats.t.sf if direction == "+" else stats.t.cdf
            result["oneSidedP"] = float(tail(statistic, fit.df))
        return result

    result = {"test": "linear", **t(run.model, True), "df": [run.model.df], "classical": t(run.classical, False)}
    if run.hc3 is not None:
        result["hc3"] = t(run.hc3, True)
    return result


def hausman(run, time=None):
    """Do the fixed and random effects estimates differ? The robust test: the unit averages of the regressors fixed
    effects can estimate, added to random effects and tested together under SEs clustered by unit. The textbook test:
    chi-squared from the two classical estimates. Both leave out what is the same for every unit in a period of time,
    and any regressor whose averages the model already holds."""
    regressors = [name for name in run.x.columns if name != "const"]

    def classical(estimator, names):
        return panel_fit(run.frame, estimator, run.unit, run.y.name, names, "classical", run.exclude)

    random = classical("re", regressors)
    x, units = random.x, random.groups
    moving = x[changing(x, units)]

    def triangle(columns, sizes):
        """The columns' QR factor, which has the rank of the columns for any choice of them."""
        r = np.linalg.qr(columns.to_numpy() / np.where(sizes == 0, 1, sizes), mode="r")
        return pd.DataFrame(r, columns=columns.columns)

    def rank(r):
        singular = np.linalg.svd(r.to_numpy(), compute_uv=False)
        return int((singular > rounding(singular)).sum()) if r.shape[1] else 0

    level = centered(moving)
    within = triangle(level - averages(level, units), lengths(moving))
    held, compared = [], []
    for name in moving:
        if rank(within[[*held, name]]) > len(held):
            held.append(name)
    # A coefficient is fixed effects' own when no combination of the other regressors could stand in for it.
    own = [name for name in held if rank(within.drop(columns=name)) < len(held)]
    if time is not None:
        periods = run.frame.loc[x.index, time]
        shared = periods.notna() & periods.duplicated(keep=False)
        if shared.any():
            own = [name for name in own if name in changing(x.loc[shared, own], periods[shared].to_numpy())]
    means = averages(x[own], units).add_suffix(" average")
    both = pd.concat([x, means], axis=1)
    added = list(x.columns)
    for name in own:
        if not collinear_sets(both[[*added, f"{name} average"]]):
            added.append(f"{name} average")
            compared.append(name)
    if not compared:
        raise NoTest(
            "The fixed and random effects estimates have nothing to compare: the model has no regressor that changes "
            f"within {run.unit}, beyond any that is the same for every {run.unit} in a period."
        )
    q, count, k = len(compared), int(units.max()) + 1, len(added)
    if count < k:
        raise NoTest(
            f"The Hausman test adds {q} unit averages to the model, which makes {k - 1} slopes, and SEs clustered by "
            f"{run.unit} need more units than that: {run.unit} has {count} here."
        )
    turned = transformed(centered(both[added]), units, share_kept(random))
    basis = np.linalg.qr(turned.to_numpy())[0]
    # A unit whose rows alone identify a term makes its clustered SE near zero whatever the data.
    for unit in np.flatnonzero(np.bincount(units, weights=(basis**2).sum(axis=1)) >= SELF_FIT):
        here = units == unit
        if np.linalg.norm(basis[here], 2) ** 2 < SELF_FIT:
            continue
        rest = triangle(turned[~here], lengths(both[added]))
        alone = [name for name in added[1:] if rank(rest.drop(columns=name)) == rank(rest)] or added
        lone = [name for name in compared if f"{name} average" in alone]
        if lone:
            value = run.frame.loc[x.index[np.argmax(here)], run.unit]
            if isinstance(value, pd.Timestamp):
                value = as_text(value)
            elif isinstance(value, float) and value.is_integer():
                value = int(value)
            raise NoTest(
                f"Only the rows of {run.unit} {value} identify {listed(lone)}, so SEs clustered by {run.unit} mean "
                "nothing there, as when a dummy is 1 for one unit only. Leave the term out, or use classical SEs."
            )
    robust = panel_ols(random.y, both[added], units, share_kept(random))._replace(se="cluster")
    result = {"test": "hausman", **wald(robust, np.eye(k)[-q:]), "df": [q, count - 1], "terms": compared}

    def estimates(run):
        fit, rows = run.classical, run.x.columns.get_indexer(compared)
        turned = solve_triangular(fit.triangle, np.eye(len(fit.triangle))[rows].T, trans="T")
        return turned.T @ fit.effects, turned.T @ turned * (fit.residuals @ fit.residuals / fit.left)

    (own_estimates, variance), (random_estimates, smaller) = estimates(classical("fe", held)), estimates(random)
    d, scale = own_estimates - random_estimates, np.sqrt(np.diag(variance))
    gap = (variance - smaller) / np.outer(scale, scale)
    if np.linalg.eigvalsh(gap)[0] <= 1e-10:
        unavailable = "The textbook statistic can't be computed here: the difference between the two estimators' "
        return {**result, "textbook": {"unavailable": unavailable + "variances isn't positive definite."}}
    statistic = float(d / scale @ np.linalg.solve(gap, d / scale))
    return {**result, "textbook": {"statistic": statistic, "df": q, "p": float(stats.chi2.sf(statistic, q))}}


def show_coefs(coefs, se):
    table = pd.DataFrame(
        {
            "estimate": [c["estimate"] for c in coefs],
            f"SE ({se})": [c.get("se") for c in coefs],
            "t": [c.get("t") for c in coefs],
            "p": [c.get("p") for c in coefs],
            **({"HC3 SE": [c["hc3"].get("se") for c in coefs]} if "hc3" in coefs[0] else {}),
        },
        index=[c["term"] for c in coefs],
        dtype=float,
    )
    print(table.to_string(float_format=lambda value: f"{value:.4g}", na_rep=""))
    missing = {}
    for c in coefs:
        for column in (c, c.get("hc3", {})):
            if "unavailable" in column:
                missing.setdefault(column["unavailable"], []).append(c["term"])
    for reason, terms in missing.items():
        print(f"{', '.join(terms)}: {reason}")


def show(name, record):
    """Prints a run's results to 4 significant figures; results holds them in full."""
    result = record["result"]
    print(f"\\n{name}")
    if "panel" in result:
        kind = "overall" if "r2" in result["panel"] else "within"
        fitted = f", {result['panel']['units']} units, {kind} R-squared = {result['r2']:.4g}"
    elif "firstStage" in result:
        fitted = ""  # a 2SLS R-squared can be negative and doesn't measure fit
    else:
        fitted = f", R-squared = {result['r2']:.4g}, adjusted {result['adjR2']:.4g}"
    f = result["f"]
    overall = f", F = {f['stat']:.4g} (p = {f['p']:.4g})" if "stat" in f else ""
    print(f"n = {result['n']}{fitted}{overall}")
    for test in (f, f.get("classical", {}), f.get("hc3", {})):
        if "unavailable" in test:
            print(test["unavailable"])
    show_coefs(result["coefs"], result["seType"])
    if "gap" in result:
        term, of, at = (result["gap"][key] for key in ("term", "of", "at"))
        gap = f"{of} = 1 against {of} = 0, at {at} = 1 against {at} = 0"
        print(f"{term} is the extra gap: {gap}, in the outcome's units")
    for key, title in (("firstStage", "First stage"), ("reducedForm", "Reduced form")):
        if key in result:
            f = result[key]["f"]
            own = f.get("unavailable") or f"F of the instruments = {f['stat']:.4g} (p = {f['p']:.4g})"
            share = f", partial R-squared = {result[key]['partialR2']:.4g}" if "partialR2" in result[key] else ""
            print(f"{title}: {own}{share}")
            show_coefs(result[key]["coefs"], result["seType"])
    for test in record["tests"]:
        numbers = "" if "unavailable" in test else f"statistic {test['statistic']:.4g}, p = {test['p']:.4g}"
        print(f"{test['test']}: {test.get('unavailable', numbers)}")
        if "textbook" in test:
            book = test["textbook"]
            said = book.get("unavailable") or f"chi-squared {book['statistic']:.4g}, p = {book['p']:.4g}"
            print(f"hausman, textbook: {said}")
''')


def export_python(project: Project) -> str:
    """A Python script that rebuilds each run's pipeline and terms from their snapshots and
    re-estimates every run, pinned to the library versions the app uses."""
    versions = {"python": platform.python_version()} | {name: lib.__version__ for name, lib in _LIBRARIES.items()}
    pins = " ".join(f"{name}=={version}" for name, version in versions.items() if name != "python")
    if any(dataset["meta"]["format"] in ("xlsx", "xls") for dataset in project["datasets"]):
        pins += f" python-calamine=={CALAMINE}"
    parts = [
        _PRELUDE.substitute(
            title=_comment(f"Ceteris analysis script for the project {project['name']}."),
            python=versions["python"],
            pins=pins,
            versions=json.dumps(versions, indent=4),
            reading="\n\n".join(
                [
                    f"EXACT = {EXACT}\nLONG_WHOLE = {LONG_WHOLE!r}\nBOOLS = {BOOLS}\n",
                    *map(inspect.getsource, _READING),
                ]
            ).strip(),
            rule="\n\n".join(
                [
                    "\n".join(f"{name} = {value}" for name, value in _CONSTANTS.items()) + "\n",
                    *map(inspect.getsource, _RULE),
                ]
            ).strip(),
        )
    ]
    loaded: dict[str, str] = {}
    built: dict[tuple[str, str, str], str] = {}
    for number, thread in enumerate(project["threads"], 1):
        runs = [run for run in project["runs"] if run["threadId"] == thread["id"]]
        if not runs:
            continue
        meta = next(d["meta"] for d in project["datasets"] if d["meta"]["hash"] == thread["dataset"])
        parts += [
            "\n\n" + _comment(f"Estimand {number}: {thread['estimand']['text']}"),
            _comment(f"On {meta['name']}. Each run below is one model Ceteris estimated, in the order it was made."),
        ]
        if thread["smallSample"]:
            parts.append("# A model here had under 250 observations, so every unclustered OLS run carries HC3.")
        if meta["hash"] not in loaded:
            dataset = loaded[meta["hash"]] = f"dataset_{len(loaded) + 1}"
            fmt = "csv" if meta["format"] == "sample" else meta["format"]
            source = ", ".join(map(_literal, (meta["hash"], stored_name(meta), fmt)))
            parts.append(f"\n{dataset} = load({source})  {_comment(meta['name'])}")
        for index, run in enumerate(runs, 1):
            clean, recipes = project["pipelines"][run["pipelineHash"]], project["recipes"][run["recipeHash"]]
            key = (meta["hash"], run["pipelineHash"], run["recipeHash"])
            if key not in built:
                built[key] = f"frame_{len(built) + 1}"
                parts.append(_frame(built[key], loaded[meta["hash"]], clean, recipes))
            focus = _focus(thread, clean, recipes)
            known = {"recipes": recipes, "columns": _column_recipes(meta, clean)}
            unit, held = mde_form(run["spec"], focus, **known)
            reading = [focus, unit, [tuple(h) for h in held]]
            if product := product_of(focus, **known):
                reading.append(product)
            parts.append(_run(index, run, built[key], reading, thread["smallSample"]))
    return "\n".join(parts) + "\n"


def stored_name(meta: dict[str, Any]) -> str:
    """The dataset's file name in its folder of data/."""
    # A sample is kept under its bundled file name, which read_sample gives as its lower-case name.
    stored = f"{meta['name'].lower()}.csv" if meta["format"] == "sample" else meta["name"]
    # A shared project file can be edited by hand, and a script must never read outside its data folder.
    if stored != PurePath(stored).name or "\\" in stored or stored in {".", ".."}:
        raise EngineError("bad-request", f"A dataset's file name can't be a path: {stored!r}.")
    return stored


def _literal(value: Any) -> str:
    """A value from the project as a Python literal: JSON's strings, numbers, booleans, lists and objects all repr
    to code that rebuilds them and nothing else."""
    return repr(value)


def _comment(text: str) -> str:
    """Text from the project as a comment that stays a comment: one line, with no control or format characters (a
    bidirectional override could make code look like the comment, or the comment like code)."""
    visible = "".join(" " if unicodedata.category(c).startswith("C") else c for c in str(text))
    return "# " + " ".join(visible.split())


def _frame(name: str, source: str, clean: list[CleanBlock], recipes: list[TermRecipe]) -> str:
    lines = [
        f"\n# The data for the runs below: {source} through its Clean steps, then its built terms.",
        f"{name} = {source}.copy()",
    ]
    for block in clean:
        if block["enabled"]:
            lines.append(_CLEAN[block["kind"]](name, block["params"]))
    for recipe in recipes:
        lines += _TERMS[recipe["kind"]](name, recipe)
    return "\n".join(lines)


def _drop_missing(frame: str, params: dict[str, Any]) -> str:
    return f"{frame} = {frame}.dropna(subset={_literal(params['columns'])})"


def _filter(frame: str, params: dict[str, Any]) -> str:
    op = params["op"]
    # The comparison is the one value from the project written as code, so it must be one of the engine's own.
    if op not in _OPS:
        raise EngineError("bad-request", f"A filter can't compare with {op!r}.")
    return (
        f"# A missing value meets no condition, so the filter keeps only rows known to meet it.\n"
        f"values, value = comparable({frame}[{_literal(params['column'])}], {_literal(params['value'])})\n"
        f"{frame} = {frame}[(values {op} value) & values.notna()]"
    )


def _mark_missing(frame: str, params: dict[str, Any]) -> str:
    return f"{frame} = mark_missing({frame}, {_literal(params['columns'])}, {_literal(params['values'])})"


def _drop_duplicates(frame: str, _: dict[str, Any]) -> str:
    return f"{frame} = {frame}[~{frame}.duplicated()]"


def _rename(frame: str, params: dict[str, Any]) -> str:
    return f"{frame} = {frame}.rename(columns={{{_literal(params['from'])}: {_literal(params['to'])}}})"


_CLEAN = {
    "dropMissing": _drop_missing,
    "filter": _filter,
    "markMissing": _mark_missing,
    "dropDuplicates": _drop_duplicates,
    "rename": _rename,
}


def _number(frame: str, name: str) -> str:
    return f"{frame}[{_literal(name)}].astype(float)"


def _log(frame: str, recipe: TermRecipe) -> list[str]:
    target, x = f"{frame}[{_literal(recipe['name'])}]", _number(frame, recipe["inputs"][0])
    if not recipe["params"]["dropNonPositive"]:
        return [f"{target} = np.log({x})"]
    return [
        "# The log isn't defined at zero or below, so those rows leave any model that uses it.",
        f"{target} = np.log({x}.where({x} > 0))",
    ]


def _power(frame: str, recipe: TermRecipe) -> list[str]:
    x, power = _number(frame, recipe["inputs"][0]), _literal(recipe["params"]["power"])
    return [f"{frame}[{_literal(recipe['name'])}] = {x} ** {power}"]


def _interaction(frame: str, recipe: TermRecipe) -> list[str]:
    first, second = (_number(frame, name) for name in recipe["inputs"])
    return [f"{frame}[{_literal(recipe['name'])}] = {first} * {second}"]


def _dummies(frame: str, recipe: TermRecipe) -> list[str]:
    inputs, base = recipe["inputs"], recipe["params"]["base"]
    lines = [_comment(f"Dummies from {', '.join(inputs)}; the base group, left out, is {', '.join(map(repr, base))}.")]
    for each in recipe["params"]["dummies"]:
        lines.append(
            f"{frame}[{_literal(each['name'])}] = dummy({frame}, {_literal(inputs)}, {_literal(each['values'])})"
        )
    return lines


def _rescale(frame: str, recipe: TermRecipe) -> list[str]:
    x, factor = _number(frame, recipe["inputs"][0]), _literal(recipe["params"]["factor"])
    return [f"{frame}[{_literal(recipe['name'])}] = {x} * {factor}"]


_TERMS = {"log": _log, "power": _power, "interaction": _interaction, "dummies": _dummies, "rescale": _rescale}


def _column_recipes(meta: dict[str, Any], clean: list[CleanBlock]) -> dict[str, ColumnRecipe]:
    """The loaded columns' recipes by their names after the Rename blocks, inputs renamed too, as the app sends them."""
    return {
        renamed(column["name"], clean): column["recipe"]
        | {"inputs": [renamed(name, clean) for name in column["recipe"]["inputs"]]}
        for column in meta["columns"]
        if "recipe" in column
    }


def _focus(thread: dict[str, Any], clean: list[CleanBlock], recipes: list[TermRecipe]) -> str:
    """The variable of interest's name in the run's frame: its column after any renames, or its built term. Unlike
    @ceteris/project's variableName, a dummy set on a term that isn't dummies is ignored rather than refused."""
    ref = thread["estimand"]["focus"] or {}
    if "column" in ref:
        return renamed(ref["column"], clean)
    recipe = next((r for r in recipes if r["id"] == ref.get("term")), None)
    if recipe is not None and recipe["kind"] != "dummies":
        return recipe["name"]
    if recipe is not None:
        found = next((d["name"] for d in recipe["params"]["dummies"] if d["id"] == ref.get("dummy")), None)
        if found is not None:
            return found
    text = " ".join(thread["estimand"]["text"].split())
    raise EngineError("bad-request", f"A run of the estimand {text!r} lacks its variable of interest.")


_PANEL_ESTIMATORS = {"fe": "fixed effects", "re": "random effects"}


def _run(index: int, run: dict[str, Any], frame: str, reading: list[Any], small_sample: bool) -> str:
    """reading: estimate's arguments after the run, how the variable of interest reads."""
    spec = run["spec"]
    estimator = spec["estimator"]
    title = f"Run {index}: {spec['outcome']} on {', '.join(spec['regressors'])}, "
    if estimator["kind"] == "2sls":
        title += f"2SLS with instruments for {estimator['endogenous']}: {', '.join(estimator['instruments'])}, "
    elif estimator["kind"] != "ols":
        title += f"{_PANEL_ESTIMATORS[estimator['kind']]} by {estimator['unit']}, "
    title += f"{spec['se']} SEs"
    if spec["se"] == "cluster":
        title += f" by {spec['clusterBy']}"
    if spec.get("excludeRows"):
        title += f", without rows {', '.join(map(str, spec['excludeRows']))}"
    if run.get("note"):
        title += f" ({run['note']})"
    function, arguments = "fit", [*map(_literal, (spec["outcome"], spec["regressors"], spec["se"]))]
    if estimator["kind"] == "2sls":
        function = "iv_fit"
        arguments = [_literal(estimator["endogenous"]), _literal(estimator["instruments"]), *arguments]
    if estimator["kind"] in _PANEL_ESTIMATORS:
        function, arguments = "panel_fit", [_literal(estimator["kind"]), _literal(estimator["unit"]), *arguments]
    elif spec["se"] == "cluster":
        arguments.append(f"cluster={_literal(spec['clusterBy'])}")
    if spec.get("excludeRows"):
        arguments.append(f"exclude={_literal(spec['excludeRows'])}")
    if estimator["kind"] == "ols":
        arguments.append(f"small_sample={_literal(small_sample)}")
    tests = [f"tested({_literal(test['kind'])}, {_test(test, spec)})" for test in run["tests"]]
    held = f"results[{_literal(run['id'])}]"
    lines = [
        "\n" + _comment(title),
        f"run = {function}({', '.join([frame, *arguments])})",
        f"{held} = {{",
        f'    "result": estimate(run, {", ".join(map(_literal, reading))}),',
        '    "tests": [' + "".join(f"\n        {test}," for test in tests) + ("\n    ]," if tests else "],"),
        "}",
        f"show({_literal(title)}, {held})",
    ]
    return "\n".join(lines)


def _pairs(combination: list[dict[str, Any]]) -> str:
    return "[" + ", ".join(f"({_literal(part['term'])}, {_literal(part['weight'])})" for part in combination) + "]"


def _test(test: dict[str, Any], spec: dict[str, Any]) -> str:
    """The script's function for the test and its arguments, as the script's tested takes them."""
    kind = test["kind"]
    if kind in _DIAGNOSTICS:
        return f"{_DIAGNOSTICS[kind]}, run"
    if kind == "joint":
        return f"joint, run, {_literal(test['terms'])}"
    if kind == "linear":
        direction = f", direction={_literal(test['direction'])}" if "direction" in test else ""
        return f"linear, run, {_pairs(test['combination'])}, {_literal(test['value'])}{direction}"
    if kind == "restrictions":
        restrictions = ", ".join(f"({_pairs(r['combination'])}, {_literal(r['value'])})" for r in test["restrictions"])
        return f'f_test, run, "restrictions", [{restrictions}]'
    if kind == "hausman":
        return f"hausman, run, time={_literal(test.get('time'))}"
    against = test["against"]
    extra = [term for term in spec["regressors"] if term not in against["spec"]["regressors"]]
    return f"nested, run, {_literal(extra)}, against={_literal(against['runId'])}"


_DIAGNOSTICS = {"reset": "reset", "breuschPagan": "breusch_pagan", "white": "white", "jarqueBera": "normality"}
_DIAGNOSTICS |= {"overid": "overid", "endogeneity": "endogeneity"}
