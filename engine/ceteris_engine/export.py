"""The runnable Python script every project exports (5.10): analysis.py in the project file (5.11).

The script reuses the engine's semantics in plain pandas and statsmodels, without importing ceteris_engine, so it runs
without the app. It holds the project's recipes and specs, never a fitted number: it reaches the file through the
renderer, where rule 5 forbids hidden numbers.

Every value from the project reaches the script's text through _literal or _comment, except a filter's comparison,
checked against the engine's own: the script is run and shared, and its names, labels and notes come from datasets and
users.
"""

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
from .clean import _OPS, renamed
from .contracts import CleanBlock, ColumnRecipe, Project, TermRecipe
from .regression.estimate import NO_OVERALL_F, mde_form, product_of

_LIBRARIES = {"numpy": numpy, "scipy": scipy, "pandas": pandas, "statsmodels": statsmodels, "patsy": patsy}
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

import platform
import warnings
from io import BytesIO
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pandas as pd
import patsy
import scipy
import statsmodels
import statsmodels.api as sm
from scipy import stats
from scipy.linalg import solve_triangular
from statsmodels.regression.linear_model import OLSResults, RegressionResultsWrapper
from statsmodels.stats.diagnostic import het_breuschpagan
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
        try:
            frame = read_csv(data, "utf-8-sig")
        except UnicodeDecodeError:
            # Excel on Windows saves CSV in its own code page.
            frame = read_csv(data, "cp1252")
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
        frame[name] = tidy(frame[name])
    return frame


def read_csv(data, encoding):
    # pandas' default float parser rounds differently on different processors; round_trip is exact everywhere.
    return pd.read_csv(
        BytesIO(data), encoding=encoding, keep_default_na=False, na_values=[""], float_precision="round_trip"
    )


def tidy(column):
    """Value labels become their values, true and false become 1 and 0, and empty text is missing."""
    if isinstance(column.dtype, pd.CategoricalDtype):
        column = column.astype(column.cat.categories.dtype)
    if pd.api.types.infer_dtype(column, skipna=True) == "boolean":
        return column.astype(float if column.hasnans else int)
    if pd.api.types.is_string_dtype(column) or column.dtype == object:
        return column.mask(column == "")
    return column


def mark_missing(frame, columns, values):
    """The values become missing; a text column left holding only numbers becomes a number column."""
    frame = frame.copy()
    for name in columns:
        column = frame[name].mask(frame[name].isin(values))
        if not (pd.api.types.is_numeric_dtype(column) or pd.api.types.is_datetime64_any_dtype(column)):
            parsed = pd.to_numeric(column, errors="coerce")
            if parsed.notna().sum() == column.notna().sum():
                column = parsed
        frame[name] = column
    return frame


def dummy(frame, columns, values):
    """1 where each column has its value, 0 elsewhere, and missing where any of the columns is missing."""
    hit = pd.Series(True, index=frame.index)
    for name, value in zip(columns, values, strict=True):
        hit &= frame[name] == value
    return hit.astype(float).where(frame[columns].notna().all(axis=1))


def ols(y, x, se, groups):
    """OLS under one SE type, with t and F reference distributions under every type, as Stata and Wooldridge use."""
    results = sm.OLS(y, x).fit(
        cov_type="nonrobust" if se == "classical" else se,
        cov_kwds={"groups": groups} if se == "cluster" else None,
        use_t=True,
    )
    # The same model on other columns that span x's space, for wald.
    results.refit = lambda columns: ols(y, columns, se, groups)
    return results


def fit(frame, outcome, regressors, se, cluster=None, exclude=(), small_sample=False):
    """OLS on the rows that have every variable of the model, leaving out the rows in exclude (positions in the
    original file), with the classical fit beside it and the HC3 fit when the conclusion follows HC3."""
    names = list(dict.fromkeys([outcome, *regressors, *([cluster] if cluster else [])]))
    kept = frame.loc[~frame.index.isin(exclude), names]
    rows = kept.dropna()
    y = rows[outcome].astype(float)
    x = sm.add_constant(rows[regressors].astype(float), has_constant="add")
    groups = pd.factorize(rows[cluster])[0] if cluster else None
    model = ols(y, x, se, groups)
    return SimpleNamespace(
        estimator="ols",
        frame=frame,
        y=y,
        x=x,
        se=se,
        cluster=cluster,
        groups=groups,
        lost={name: int(kept[name].isna().sum()) for name in names},
        model=model,
        classical=model if se == "classical" else ols(y, x, "classical", None),
        # Once an estimand has a model under 250 observations, the conclusion follows HC3 (Long and Ervin 2000), except
        # beside cluster SEs: HC3 ignores the grouping.
        hc3=ols(y, x, "HC3", None) if se != "cluster" and small_sample else None,
    )


def averages(data, units):
    """Each row's average over its unit."""
    return data.groupby(units).transform("mean")


def changing(x, units):
    """The columns that change within a unit."""
    return [name for name, changes in x.groupby(units).nunique().gt(1).any().items() if changes]


def lengths(x):
    return np.linalg.norm(x.to_numpy(), axis=0)


def project(y, x, sizes):
    """OLS's residual sum of squares and the rank of the columns x, which may be collinear. sizes: the columns'
    lengths before any transform, which their rounding is judged against."""
    left, singular, _ = np.linalg.svd(x.to_numpy() / np.where(sizes == 0, 1, sizes), full_matrices=False)
    left = left[:, singular > max(singular[0], 1) * max(x.shape) * np.finfo(float).eps]
    residuals = y.to_numpy() - left @ (left.T @ y.to_numpy())
    return float(residuals @ residuals), left.shape[1]


def panel_ols(y, x, units, se, left, t_df):
    """OLS on transformed panel data: classical SEs with left degrees of freedom for the error variance, or SEs
    clustered by unit with Stata's small-sample factor, which doesn't count the unit effects fixed effects absorbs."""
    model = sm.OLS(y, x).fit()
    bread = np.asarray(model.normalized_cov_params)
    if se == "classical":
        covariance = bread * (model.ssr / left)
    else:
        scores = x.mul(model.resid, axis=0).groupby(units).sum().to_numpy()
        n, count, slopes = len(y), len(scores), x.shape[1] - ("const" in x)
        covariance = bread @ scores.T @ scores @ bread * count / (count - 1) * (n - 1) / (n - slopes - 1)
    inference = {"cov_params_default": covariance, "df_resid": left, "df_resid_inference": t_df}
    results = RegressionResultsWrapper(OLSResults(model.model, model.params.to_numpy(), bread, use_t=True, **inference))
    results.refit = lambda columns: panel_ols(y, columns, units, se, left, t_df)
    return results


def quasi_demeaned(run, x):
    """The outcome and x less the share of their unit averages that turns random effects' GLS into OLS."""
    row = run.row_variance
    theta = 1 - np.sqrt(row / (row + np.bincount(run.groups) * run.unit_variance))[run.groups]
    return run.y - theta * averages(run.y, run.groups), x - averages(x, run.groups).mul(theta, axis=0)


def panel_fit(frame, estimator, unit, outcome, regressors, se, exclude=()):
    """Fixed effects ("fe", the within estimator, Stata's xtreg, fe) or random effects ("re", GLS with the variance
    components xtreg, re takes by default), on the rows that have every variable of the model and a unit."""
    names = list(dict.fromkeys([outcome, *regressors, unit]))
    kept = frame.loc[~frame.index.isin(exclude), names]
    rows = kept.dropna()
    units = pd.factorize(rows[unit])[0]
    y, slopes = rows[outcome].astype(float), rows[regressors].astype(float)
    n, count, k = len(y), int(units.max()) + 1, len(regressors)
    within_y, within_x = y - averages(y, units), slopes - averages(slopes, units)
    ssr, rank = project(within_y, within_x, lengths(slopes))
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
        y, x, left, t_df = within_y, within_x, n - count - k, n - count - k
    else:
        means = run.x.groupby(units).mean()
        between, rank = project(y.groupby(units).mean(), means, lengths(means))
        share = run.row_variance * np.mean(1 / np.bincount(units))
        run.unit_variance = max(0, between / (count - rank) - share)
        (y, x), left, t_df = quasi_demeaned(run, run.x), n - k - 1, count - 1
    run.classical = panel_ols(y, x, units, "classical", left, t_df)
    run.model = run.classical if se == "classical" else panel_ols(y, x, units, se, left, count - 1)
    if estimator == "fe":
        run.unit_variance = float((run.y - slopes @ run.classical.params).groupby(units).mean().var())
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
        return {"r2": float(run.classical.rsquared), "panel": {**numbers, "absorbed": len(counts)}}
    slopes = run.x.drop(columns="const")
    moving = changing(slopes, run.groups)
    within, fitted = slopes[moving] @ run.model.params[moving], slopes @ run.model.params[slopes.columns]
    r2 = {
        "within": squared_correlation(within - averages(within, run.groups), run.y - averages(run.y, run.groups)),
        "between": squared_correlation(fitted.groupby(run.groups).mean(), run.y.groupby(run.groups).mean()),
        "overall": squared_correlation(fitted, run.y),
    }
    return {"r2": r2["overall"], "panel": {**numbers, "r2": r2}}


def df(results):
    """The t and F tests' denominator degrees of freedom: the number of clusters less one under cluster SEs."""
    return int(getattr(results, "df_resid_inference", results.df_resid))


def orthonormal(x):
    """x as basis @ triangle, the basis orthonormal: a model fitted on it loses no precision to a regressor's scale or
    its correlation with the others."""
    sizes = np.linalg.norm(x, axis=0)
    basis, triangle = np.linalg.qr(x / sizes)
    return basis, triangle * sizes


def tested(x, matrix):
    """orthonormal's basis and triangle of the regressors x, an orthonormal basis of the restrictions in its terms, and
    what turns the restrictions' values into that basis's."""
    regressors, triangle = orthonormal(x)
    return regressors, triangle, *np.linalg.qr(solve_triangular(triangle, matrix.T, trans="T"))


def too_few_clusters(x, matrix, groups):
    """Whether the terms vary in too few clusters for these restrictions to be tested together, as three dummies that
    are 1 for the same two units do: the scores of the clusters whose rows alone identify some of the restrictions span
    fewer directions than those restrictions, and the F would be huge whatever the data. groups: each row's cluster,
    None unless the SEs are clustered."""
    if groups is None or len(matrix) < 2:
        return False
    q, _, basis, _ = tested(x, matrix)
    # The scores of a drawn outcome: the actual one may never vary in some clusters, however many they are.
    drawn = np.random.default_rng(0).normal(size=len(q))
    scores = q * (drawn - q @ (q.T @ drawn))[:, None]
    summed = pd.DataFrame(scores).groupby(groups).sum().to_numpy() / np.linalg.norm(scores, 2)
    _, spread, directions = np.linalg.svd(np.linalg.qr(summed, mode="r"))
    unmeasured = directions[(spread > 1e-8).sum() :]
    within = np.linalg.norm(q @ unmeasured.T, axis=1) > 1e-8
    own = q[np.isin(groups, groups[within])]
    share, directions = np.linalg.eigh(own.T @ own)
    alone = directions[:, share >= 1 - 1e-8]
    theirs = alone @ alone.T @ basis
    return bool(np.linalg.matrix_rank(summed @ theirs, tol=1e-8) < np.linalg.matrix_rank(theirs, tol=1e-8))


def clusters(run):
    return run.groups if run.se == "cluster" else None


def wald_if_any(results, matrix, values=None):
    """The Wald F that matrix @ coefficients equal values (zeros when None), under results' SEs, or None when the data
    vary too little to test them together. The model is fitted again on an orthonormal basis of its regressors, then
    with the basis turned until the tested coefficients are uncorrelated, because statsmodels' pseudo-inverse of their
    covariance drops a restriction where regressors differ widely in scale or are nearly collinear, or the outcome
    varies far more in some rows than in others."""
    regressors, triangle, basis, mix = tested(results.model.exog, matrix)

    def refit(columns):
        return results.refit(pd.DataFrame(columns, results.resid.index, results.model.exog_names))

    _, axes = np.linalg.eigh(basis.T @ refit(regressors).cov_params().to_numpy() @ basis)
    turned, signs = np.linalg.qr(basis @ axes, mode="complete")
    fitted = refit(regressors @ turned)
    ses = fitted.bse.to_numpy()[: len(mix)]
    condition = np.linalg.cond(triangle / np.linalg.norm(triangle, axis=0))
    # An SE this small is zero within rounding.
    if ses.min() <= 5e-15 * condition * np.linalg.norm(results.model.endog):
        return None
    target = np.zeros(len(mix))
    if values is not None:
        target = signs.diagonal() * (axes.T @ solve_triangular(mix, values, trans="T"))
    test = fitted.f_test((np.eye(*signs.T.shape) / ses[:, None], target / ses))
    return {"statistic": float(np.squeeze(test.fvalue)), "p": float(test.pvalue)}


def wald(results, matrix, values=None, groups=None):
    if too_few_clusters(results.model.exog, matrix, groups):
        raise ValueError("The tested terms vary in too few clusters to be tested together under clustered SEs.")
    test = wald_if_any(results, matrix, values)
    if test is None:
        raise ValueError("The outcome or the tested terms vary too little for these SEs to test them together.")
    return test


NO_OVERALL_F = $no_overall_f


def overall_f(run):
    """The Wald F of every slope under the model's SEs, with the classical and HC3 ones beside it, or why there is
    none."""
    slopes = np.eye(run.x.shape[1])[run.x.columns != "const"]

    def none(kind, se):
        return {"kind": kind, "unavailable": NO_OVERALL_F[kind].format(se=se)}

    def under(results, se):
        return wald_if_any(results, slopes) or none("too-little-variation", se)

    if too_few_clusters(run.model.model.exog, slopes, clusters(run)):
        return none("too-few-clusters", run.se)
    overall = under(run.model, run.se)
    if "unavailable" in overall:
        return overall
    f = {"stat": overall["statistic"], "p": overall["p"], "df": [len(slopes), df(run.model)]}
    f["robust"] = run.se != "classical"
    f["classical"] = under(run.classical, "classical")
    if run.hc3 is not None:
        f["hc3"] = under(run.hc3, "HC3")
    return f


def column(results, term):
    return {
        "se": float(results.bse[term]),
        "t": float(results.tvalues[term]),
        "p": float(results.pvalues[term]),
        "ci": results.conf_int().loc[term].tolist(),
    }


def conclusion(result):
    """Significant at 5 percent, following HC3 where it is there; borderline where the model's p and HC3's disagree."""
    significant = result.get("hc3", result)["p"] < 0.05
    return {"significant": significant, "borderline": "hc3" in result and (result["p"] < 0.05) != significant}


def concluded(test):
    """A test's result with its conclusion, as for a coefficient."""
    return {**test, "conclusion": conclusion(test)}


def mde(run, focus, unit, held):
    """2.8 times the SE, under the SEs the conclusion follows, of the variable of interest's effect: its coefficient
    plus each held term's times factor * prod(mean(v) ** k), the means over the run's rows. The effect the model
    has an 80 percent chance to detect at 5 percent, in the units of the result's reading: log points of the outcome
    when its percentage is too large for a number."""
    results = run.model if run.hc3 is None else run.hc3
    means = {v: float(run.frame.loc[run.x.index, v].mean()) for _, _, powers in held for v in powers}
    weights = pd.Series(0, index=run.x.columns, dtype=float)
    weights[focus] = 1
    for term, factor, powers in held:
        weights[term] += factor * np.prod([means[v] ** k for v, k in powers.items()])
    se = float(np.squeeze(results.t_test(weights.to_numpy()[None, :]).sd))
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


def estimate(run, focus, unit, held, product=()):
    """The coefficient table, the 0/1 regressors, R-squared, the overall F and the minimum detectable effect, and
    what a panel model says of its units. product: the two variables the variable of interest is the product of. When
    both are 0/1 and in the model, its coefficient is the extra gap: how much one's gap differs between the other's
    groups, in the outcome's units. Fixed effects' unit effects hold a variable that never changes within a unit."""
    coefs = []
    for term in run.x.columns:
        coef = {"term": term, "estimate": float(run.model.params[term]), **column(run.model, term)}
        coef["classicalSe"] = float(run.classical.bse[term])
        if run.hc3 is not None:
            coef["hc3"] = column(run.hc3, term)
        # A robustness row under another SE type is judged by its own p, not by the HC3 the conclusion follows.
        coef["conclusion"] = {**conclusion(coef), "ownSignificant": coef["p"] < 0.05}
        coefs.append(coef)
    binary = zero_one(run.x)
    held_groups = binary
    if run.estimator == "fe":
        absent = run.frame.loc[run.x.index, [v for v in product if v not in run.x and v in run.frame]]
        held_groups = binary + [v for v in zero_one(absent) if not changing(absent[[v]], run.groups)]
    gap = None
    if product and set(product) <= set(held_groups):
        gap = {"term": focus, "of": product[1], "at": product[0]}
    result = {
        "n": int(run.model.nobs),
        "df": df(run.model),
        "rowsLost": run.lost,
        "coefs": coefs,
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
        return {**result, "r2": float(run.model.rsquared), "adjR2": float(run.model.rsquared_adj)}
    return {**result, **panel_numbers(run)}


def reset(run):
    """RESET: do the squares and cubes of the fitted values help predict the outcome?"""
    basis, _ = orthonormal(run.x.to_numpy())
    fitted = basis @ (basis.T @ run.y.to_numpy())
    # Standardized, the powers span the same columns with far less collinearity.
    z = (fitted - fitted.mean()) / fitted.std()
    x = np.column_stack([run.x, z**2, z**3])
    powers = np.eye(2, x.shape[1], k=x.shape[1] - 2)
    model = ols(run.y, x, run.se, run.groups)
    result = {"test": "reset", **wald(model, powers, groups=run.groups), "df": [2, df(model)]}
    result["classical"] = wald(ols(run.y, x, "classical", None), powers)
    if run.hc3 is not None:
        result["hc3"] = wald(ols(run.y, x, "HC3", None), powers)
    return result


def breusch_pagan(run):
    """Does the error variance change with the regressors? The LM form, n times the auxiliary R-squared."""
    statistic, p, _, _ = het_breuschpagan(run.classical.resid, run.x)
    return {"test": "breuschPagan", "statistic": float(statistic), "df": [run.x.shape[1] - 1], "p": float(p)}


def white(run):
    """White's special form: Breusch-Pagan's regression on the fitted values and their square."""
    fitted = run.classical.fittedvalues
    regressors = np.column_stack([np.ones(len(fitted)), fitted, fitted**2])
    statistic, p, _, _ = het_breuschpagan(run.classical.resid, regressors)
    return {"test": "white", "statistic": float(statistic), "df": [2], "p": float(p)}


def normality(run):
    """Jarque-Bera: are the residuals' skewness and kurtosis those of a normal distribution?"""
    statistic, p, _, _ = jarque_bera(run.classical.resid)
    return {"test": "jarqueBera", "statistic": float(statistic), "df": [2], "p": float(p)}


def matrix(run, restrictions):
    """Each restriction, a list of (term, weight) pairs and the value their weighted sum takes, as a row of R b = q."""
    names = list(run.x.columns)
    rows = np.zeros((len(restrictions), len(names)))
    for row, (combination, _) in enumerate(restrictions):
        for term, weight in combination:
            rows[row, names.index(term)] += weight
    return rows, np.array([value for _, value in restrictions], dtype=float)


def f_test(run, test, restrictions):
    """A Wald F test of the restrictions together, under the model's SEs, with the classical and HC3 versions."""
    rows, values = matrix(run, restrictions)
    result = {"test": test, **wald(run.model, rows, values, clusters(run)), "df": [len(restrictions), df(run.model)]}
    result["classical"] = wald(run.classical, rows, values)
    if run.hc3 is not None:
        result["hc3"] = wald(run.hc3, rows, values)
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

    def t(results, one_sided):
        test = results.t_test((rows, values))
        result = {"statistic": float(np.squeeze(test.tvalue)), "p": float(test.pvalue)}
        if one_sided and direction is not None:
            tail = stats.t.sf if direction == "+" else stats.t.cdf
            result["oneSidedP"] = float(tail(result["statistic"], df(results)))
        return result

    result = {"test": "linear", **t(run.model, True), "df": [df(run.model)], "classical": t(run.classical, False)}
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
        return int((singular > max(singular[0], 1) * len(x) * np.finfo(float).eps).sum()) if r.shape[1] else 0

    within = triangle(moving - averages(moving, units), lengths(moving))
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
    r, added = triangle(both, lengths(both)), list(x.columns)
    for name in own:
        if rank(r[[*added, f"{name} average"]]) > len(added):
            added.append(f"{name} average")
            compared.append(name)
    y, design = quasi_demeaned(random, both[added])
    q, count, k = len(compared), int(units.max()) + 1, len(added)
    robust = panel_ols(y, design, units, "cluster", len(y) - k, count - 1)
    result = {"test": "hausman", **wald(robust, np.eye(k)[-q:]), "df": [q, count - 1], "terms": compared}
    fixed = classical("fe", held)
    d = (fixed.classical.params[compared] - random.classical.params[compared]).to_numpy()
    variance = fixed.classical.cov_params().loc[compared, compared].to_numpy()
    scale = np.sqrt(np.diag(variance))
    gap = (variance - random.classical.cov_params().loc[compared, compared].to_numpy()) / np.outer(scale, scale)
    if np.linalg.eigvalsh(gap)[0] <= 1e-10:
        unavailable = "The textbook statistic can't be computed here: the difference between the two estimators' "
        return {**result, "textbook": {"unavailable": unavailable + "variances isn't positive definite."}}
    statistic = float(d / scale @ np.linalg.solve(gap, d / scale))
    return {**result, "textbook": {"statistic": statistic, "df": q, "p": float(stats.chi2.sf(statistic, q))}}


def show(name, record):
    """Prints a run's results to 4 significant figures; results holds them in full."""
    result = record["result"]
    print(f"\\n{name}")
    if "panel" in result:
        kind = "overall" if "r2" in result["panel"] else "within"
        fitted = f"{result['panel']['units']} units, {kind} R-squared = {result['r2']:.4g}"
    else:
        fitted = f"R-squared = {result['r2']:.4g}, adjusted {result['adjR2']:.4g}"
    f = result["f"]
    overall = f", F = {f['stat']:.4g} (p = {f['p']:.4g})" if "stat" in f else ""
    print(f"n = {result['n']}, {fitted}{overall}")
    for test in (f, f.get("classical", {}), f.get("hc3", {})):
        if "unavailable" in test:
            print(test["unavailable"])
    table = pd.DataFrame(
        {
            "estimate": [c["estimate"] for c in result["coefs"]],
            f"SE ({result['seType']})": [c["se"] for c in result["coefs"]],
            "t": [c["t"] for c in result["coefs"]],
            "p": [c["p"] for c in result["coefs"]],
            **({"HC3 SE": [c["hc3"]["se"] for c in result["coefs"]]} if "hc3" in result["coefs"][0] else {}),
        },
        index=[c["term"] for c in result["coefs"]],
    )
    print(table.to_string(float_format=lambda value: f"{value:.4g}"))
    if "gap" in result:
        term, of, at = (result["gap"][key] for key in ("term", "of", "at"))
        gap = f"{of} = 1 against {of} = 0, at {at} = 1 against {at} = 0"
        print(f"{term} is the extra gap: {gap}, in the outcome's units")
    for test in record["tests"]:
        print(f"{test['test']}: statistic {test['statistic']:.4g}, p = {test['p']:.4g}")
        if "textbook" in test:
            book = test["textbook"]
            said = book.get("unavailable") or f"chi-squared {book['statistic']:.4g}, p = {book['p']:.4g}"
            print(f"hausman, textbook: {said}")
''')


def export_python(project: Project) -> str:
    """A pandas and statsmodels script that rebuilds each run's pipeline and terms from their snapshots and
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
            no_overall_f=json.dumps(NO_OVERALL_F, indent=4),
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
            # A sample is kept under its bundled file name, which read_sample gives as its lower-case name.
            stored = f"{meta['name'].lower()}.csv" if meta["format"] == "sample" else meta["name"]
            fmt = "csv" if meta["format"] == "sample" else meta["format"]
            # A shared project file can be edited by hand, and the script must never read outside its data folder.
            if stored != PurePath(stored).name or "\\" in stored or stored in {".", ".."}:
                raise EngineError("bad-request", f"A dataset's file name can't be a path: {stored!r}.")
            source = ", ".join(map(_literal, (meta["hash"], stored, fmt)))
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
    values = f"{frame}[{_literal(params['column'])}]"
    op = params["op"]
    # The comparison is the one value from the project written as code, so it must be one of the engine's own.
    if op not in _OPS:
        raise EngineError("bad-request", f"A filter can't compare with {op!r}.")
    return (
        f"# A missing value meets no condition, so the filter keeps only rows known to meet it.\n"
        f"{frame} = {frame}[({values} {op} {_literal(params['value'])}) & {values}.notna()]"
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
    if estimator["kind"] != "ols":
        title += f"{_PANEL_ESTIMATORS[estimator['kind']]} by {estimator['unit']}, "
    title += f"{spec['se']} SEs"
    if spec["se"] == "cluster":
        title += f" by {spec['clusterBy']}"
    if spec.get("excludeRows"):
        title += f", without rows {', '.join(map(str, spec['excludeRows']))}"
    if run.get("note"):
        title += f" ({run['note']})"
    function, arguments = "fit", [*map(_literal, (spec["outcome"], spec["regressors"], spec["se"]))]
    if estimator["kind"] != "ols":
        function, arguments = "panel_fit", [_literal(estimator["kind"]), _literal(estimator["unit"]), *arguments]
    elif spec["se"] == "cluster":
        arguments.append(f"cluster={_literal(spec['clusterBy'])}")
    if spec.get("excludeRows"):
        arguments.append(f"exclude={_literal(spec['excludeRows'])}")
    if estimator["kind"] == "ols":
        arguments.append(f"small_sample={_literal(small_sample)}")
    tests = [f"concluded({_test(test, spec)})" for test in run["tests"]]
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
    kind = test["kind"]
    if kind in _DIAGNOSTICS:
        return f"{_DIAGNOSTICS[kind]}(run)"
    if kind == "joint":
        return f"joint(run, {_literal(test['terms'])})"
    if kind == "linear":
        direction = f", direction={_literal(test['direction'])}" if "direction" in test else ""
        return f"linear(run, {_pairs(test['combination'])}, {_literal(test['value'])}{direction})"
    if kind == "restrictions":
        restrictions = ", ".join(f"({_pairs(r['combination'])}, {_literal(r['value'])})" for r in test["restrictions"])
        return f'f_test(run, "restrictions", [{restrictions}])'
    if kind == "hausman":
        return f"hausman(run, time={_literal(test.get('time'))})"
    against = test["against"]
    extra = [term for term in spec["regressors"] if term not in against["spec"]["regressors"]]
    return f"nested(run, {_literal(extra)}, against={_literal(against['runId'])})"


_DIAGNOSTICS = {"reset": "reset", "breuschPagan": "breusch_pagan", "white": "white", "jarqueBera": "normality"}
