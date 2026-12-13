"""OLS with the model's SE type (5.5, rule 10): the estimation sample, the fits results need, and the results table."""

from typing import NamedTuple

import numpy as np
import pandas as pd
import statsmodels.api as sm
from statsmodels.regression.linear_model import RegressionResultsWrapper

from .. import EngineError
from ..contracts import EstimateResult, ModelSpec

# Rule 10: a model under this many observations carries the HC3 column, and its conclusion follows HC3.
SMALL_SAMPLE = 250
# A row with leverage this close to 1 fits itself exactly, so HC2, HC3 and its Cook's distance are undefined.
SELF_FIT = 1 - 1e-8


class Sample(NamedTuple):
    """A spec's estimation sample, checked: indexed by each row's position in the original file."""

    endog: pd.Series
    exog: pd.DataFrame  # "const" first, then the regressors
    groups: np.ndarray | None  # cluster codes, for cluster-robust SEs
    lost: dict[str, int]  # rows each variable's missing values cost


class Fit(NamedTuple):
    sample: Sample
    model: RegressionResultsWrapper  # under the spec's SE type
    classical: RegressionResultsWrapper
    hc3: RegressionResultsWrapper | None  # the small-sample column (rule 10)


def listed(names: list[str]) -> str:
    """Names as a sentence lists them: "a", "a and b", "a, b and c"."""
    return names[0] if len(names) == 1 else f"{', '.join(names[:-1])} and {names[-1]}"


def sample(frame: pd.DataFrame, spec: ModelSpec) -> Sample:
    """The rows OLS uses: spec's excludeRows left out, then every row missing a model variable. Refuses what OLS
    can't estimate: absent or text variables, too few rows, perfect collinearity (MLR.3), a single cluster."""
    outcome, regressors, cluster = spec["outcome"], spec["regressors"], spec.get("clusterBy")
    names = list(dict.fromkeys([outcome, *regressors, *([cluster] if cluster else [])]))
    absent = [name for name in names if name not in frame.columns]
    if absent:
        raise EngineError("bad-request", f"The data has no variable called {listed(absent)}.")
    text = [name for name in [outcome, *regressors] if not pd.api.types.is_numeric_dtype(frame[name])]
    if text:
        raise EngineError("bad-request", f"{listed(text)} isn't numeric, so build dummies from it instead.")
    if "const" in regressors:
        raise EngineError("bad-request", "A variable called const clashes with the intercept's name: rename it.")

    kept = frame.loc[~frame.index.isin(spec.get("excludeRows", [])), names]
    lost = {name: int(kept[name].isna().sum()) for name in names}
    rows = kept.dropna()
    exog = sm.add_constant(rows[regressors].astype(float), has_constant="add")
    if len(rows) <= exog.shape[1]:
        raise EngineError(
            "bad-request",
            f"The model has {exog.shape[1]} coefficients but only {len(rows)} complete rows, and OLS needs more rows "
            "than coefficients.",
        )
    collinear = _collinear(exog)
    if collinear:
        named = listed(["the intercept" if term == "const" else term for term in collinear])
        raise EngineError(
            "collinear",
            f"{named[0].upper()}{named[1:]} are perfectly collinear: one is an exact combination of the others, so "
            "their separate effects can't be estimated (MLR.3). Leave one of them out.",
            terms=collinear,
        )
    groups = pd.factorize(rows[cluster])[0] if cluster else None
    if groups is not None and groups.max() < 1:
        raise EngineError("bad-request", f"Cluster-robust SEs need at least two groups, and {cluster} has one here.")
    return Sample(rows[outcome].astype(float), exog, groups, lost)


def _collinear(exog: pd.DataFrame) -> list[str]:
    """The terms in an exact linear relation: those the null space of the column-scaled design involves."""
    norms = np.linalg.norm(exog.to_numpy(), axis=0)
    if not norms.all():
        # An all-zero column is a constant, collinear with the intercept.
        return ["const", *exog.columns[norms == 0]]
    _, singular, vt = np.linalg.svd(exog.to_numpy() / norms, full_matrices=False)
    rank = int((singular > singular[0] * max(exog.shape) * np.finfo(float).eps).sum())
    return list(exog.columns[(np.abs(vt[rank:]) > 1e-8).any(axis=0)])


def ols(endog: pd.Series, exog: pd.DataFrame | np.ndarray, se: str, groups: np.ndarray | None):
    """OLS under one SE type, with t and F reference distributions for every type, as Stata and Wooldridge use."""
    return sm.OLS(endog, exog).fit(
        cov_type="nonrobust" if se == "classical" else se,
        cov_kwds={"groups": groups} if se == "cluster" else None,
        use_t=True,
    )


def fit(frame: pd.DataFrame, spec: ModelSpec, *, small_sample: bool) -> Fit:
    """spec under its SE type, classically, and under HC3 when small_sample is set or the model has under 250 rows."""
    s = sample(frame, spec)
    se = spec["se"]
    model = ols(s.endog, s.exog, se, s.groups)
    classical = model if se == "classical" else ols(s.endog, s.exog, "classical", None)
    small = small_sample or len(s.endog) < SMALL_SAMPLE
    if (small or se in ("HC2", "HC3")) and (classical.get_influence().hat_matrix_diag >= SELF_FIT).any():
        raise EngineError(
            "bad-request",
            "Some rows fit the model exactly, as when a dummy is 1 for only one row, so HC2 and HC3 standard errors "
            "are undefined. Merge that category with another or leave the term out.",
        )
    return Fit(s, model, classical, ols(s.endog, s.exog, "HC3", None) if small else None)


def wald(results: RegressionResultsWrapper, restrictions: np.ndarray, values: np.ndarray | None = None) -> dict:
    """The Wald F test that restrictions @ coefficients equal values (zero by default), under results' SE type."""
    test = results.f_test(restrictions if values is None else (restrictions, values))
    return {"statistic": float(np.squeeze(test.fvalue)), "p": float(test.pvalue)}


def _column(results: RegressionResultsWrapper, term: str) -> dict:
    return {
        "se": float(results.bse[term]),
        "t": float(results.tvalues[term]),
        "p": float(results.pvalues[term]),
        "ci": results.conf_int().loc[term].tolist(),
    }


def estimate(frame: pd.DataFrame, spec: ModelSpec, *, focus: str, small_sample: bool) -> EstimateResult:
    """OLS of spec's outcome on its regressors and a constant, leaving out rows missing any of them and spec's
    excludeRows (original row positions, the frame's index).

    Every number under spec's SE type, classical SEs beside it, and the hc3 column when small_sample is set or the
    model has under 250 observations. mde: 2.8 times focus's SE under the SE the conclusion follows.
    Raises EngineError("collinear", terms=[...]) on perfect collinearity (MLR.3).
    """
    if focus not in spec["regressors"]:
        raise EngineError("bad-request", f"The variable of interest, {focus}, isn't in the model.")
    f = fit(frame, spec, small_sample=small_sample)
    terms = list(f.sample.exog.columns)
    slopes = np.eye(len(terms))[1:]
    coefs = []
    for term in terms:
        coef = {"term": term, "estimate": float(f.model.params[term]), **_column(f.model, term)}
        coef["classicalSe"] = float(f.classical.bse[term])
        if f.hc3 is not None:
            coef["hc3"] = _column(f.hc3, term)
        coefs.append(coef)
    overall = wald(f.model, slopes)
    return {
        "n": int(f.model.nobs),
        "df": int(f.model.df_resid),
        "rowsLost": f.sample.lost,
        "coefs": coefs,
        "r2": float(f.model.rsquared),
        "adjR2": float(f.model.rsquared_adj),
        "f": {
            "stat": overall["statistic"],
            "p": overall["p"],
            "robust": spec["se"] != "classical",
            "classical": wald(f.classical, slopes),
            **({"hc3": wald(f.hc3, slopes)} if f.hc3 is not None else {}),
        },
        "seType": spec["se"],
        **({"clusterBy": spec["clusterBy"]} if "clusterBy" in spec else {}),
        "mde": 2.8 * float((f.hc3 if f.hc3 is not None else f.model).bse[focus]),
    }
