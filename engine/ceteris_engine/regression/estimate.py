"""OLS with the model's SE type (5.5, rule 10): the estimation sample, the fits results need, and the results table."""

from typing import NamedTuple

import numpy as np
import pandas as pd
import statsmodels.api as sm
from scipy.linalg import solve_triangular
from scipy.sparse.csgraph import connected_components
from statsmodels.regression.linear_model import RegressionResultsWrapper

from .. import EngineError
from ..contracts import ColumnRecipe, EstimateResult, ModelSpec, TermRecipe

# A row with leverage this close to 1 alone identifies a term, so robust SEs for that term mean nothing.
SELF_FIT = 1 - 1e-8
# A residual sum of squares this small a share of the total is a perfect fit, within rounding.
EXACT_FIT = 1e-12
# On an orthonormal basis, an SE this small a share of the outcome's length times the design's condition number is zero,
# within rounding.
_NO_SE = 5e-15
# Why an overall F is left out, under the SEs named.
NO_OVERALL_F = (
    "There is no overall F under {se} SEs: the outcome or some regressors don't vary enough to test all the slopes "
    "together, as when the outcome is the same for everyone in two of the groups dummies mark."
)


class Sample(NamedTuple):
    """A spec's estimation sample, checked: indexed by each row's position in the original file."""

    endog: pd.Series
    exog: pd.DataFrame  # "const" first, then the regressors
    groups: np.ndarray | None
    lost: dict[str, int]  # rows each variable's missing values cost


class Fit(NamedTuple):
    sample: Sample
    model: RegressionResultsWrapper
    classical: RegressionResultsWrapper
    hc3: RegressionResultsWrapper | None  # the small-sample column (rule 10)


class Conclusion(NamedTuple):
    rejects: bool
    borderline: str

    def verdict(self) -> dict:
        """The result's conclusion as the contract carries it: significant at 5 percent, and borderline (rule 10)."""
        return {"significant": self.rejects, "borderline": bool(self.borderline)}


def listed(names: list[str]) -> str:
    return names[0] if len(names) == 1 else f"{', '.join(names[:-1])} and {names[-1]}"


def sample(frame: pd.DataFrame, spec: ModelSpec) -> Sample:
    """The rows OLS uses: spec's excludeRows left out, then every row missing a model variable. Refuses what OLS
    can't estimate: absent or text variables, too few rows, a constant outcome, perfect collinearity (MLR.3), no more
    clusters than slopes, a term that one row alone identifies (leverage 1), and a perfect fit."""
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
    for name in [outcome, *regressors]:
        infinite = rows.index[np.isinf(rows[name].to_numpy(dtype=float))].astype(str).tolist()
        if infinite:
            where = f"row {infinite[0]}" if len(infinite) == 1 else f"rows {listed(infinite)}"
            raise EngineError(
                "bad-request",
                f"{name} is infinite in {where}, which OLS can't use. Filter those rows out in Clean, or mark the "
                "value as missing.",
            )
    endog = rows[outcome].astype(float)
    exog = sm.add_constant(rows[regressors].astype(float), has_constant="add")
    if len(rows) <= exog.shape[1]:
        raise EngineError(
            "bad-request",
            f"The model has {exog.shape[1]} coefficients but only {len(rows)} complete rows, and OLS needs more rows "
            "than coefficients.",
        )
    if endog.nunique() < 2:
        raise EngineError(
            "bad-request",
            f"The outcome, {outcome}, takes one value in every row the model uses, so there is nothing to explain.",
        )
    collinear = _collinear(exog)
    if collinear:
        raise collinear_error(collinear)
    groups = pd.factorize(rows[cluster])[0] if cluster else None
    if groups is not None and groups.max() + 1 <= exog.shape[1] - 1:
        raise EngineError(
            "bad-request",
            f"Cluster-robust SEs need more clusters than slopes: {cluster} has {groups.max() + 1} here and the model "
            f"has {exog.shape[1] - 1}. Cluster by a column with more groups or pick another SE type.",
        )
    q = np.linalg.qr(exog.to_numpy())[0]
    exact = (q**2).sum(axis=1) >= SELF_FIT
    if exact.any():
        positions = exog.index[exact].astype(str).tolist()
        where = f"row {positions[0]}" if len(positions) == 1 else f"rows {listed(positions)}"
        identified = {term for terms in _collinear(exog[~exact]) for term in terms}
        # Without such a term the rows sit so far out on a regressor that they fix its slope alone, within rounding.
        terms = [term for term in exog.columns[1:] if term in identified] or [_farthest(exog, exact)]
        raise EngineError(
            "bad-request",
            f"The model fits {where} exactly (leverage 1): {listed(terms)} can't be estimated from the other rows, so "
            "robust standard errors mean nothing there, as when a dummy is 1 for one row only. Combine the category "
            "with another, leave the term out, or filter the row out.",
        )
    y = endog.to_numpy()
    residuals = y - q @ (q.T @ y)
    if residuals @ residuals <= EXACT_FIT * ((y - y.mean()) ** 2).sum():
        raise EngineError(
            "bad-request",
            f"The regressors fit {outcome} exactly, with no residual left to estimate standard errors from, as when "
            f"{outcome} or a rescale of it is among them. Leave out the regressor that restates {outcome}.",
        )
    return Sample(endog, exog, groups, lost)


def collinear_error(sets: list[list[str]]) -> EngineError:
    """The refusal of each independent set of terms in an exact linear relation (MLR.3)."""
    return EngineError(
        "collinear",
        " ".join(
            f"Perfectly collinear: {_named(terms)}. One is an exact combination of the others, so their separate "
            "effects can't be estimated (MLR.3). Leave one of them out."
            for terms in sets
        ),
        terms=list(dict.fromkeys(term for terms in sets for term in terms)),
    )


def _farthest(exog: pd.DataFrame, rows: np.ndarray) -> str:
    """The regressor whose values in rows lie the most standard deviations from its mean."""
    slopes = exog.iloc[:, 1:]
    return str(((slopes[rows] - slopes.mean()).abs() / slopes.std()).max().idxmax())


def _named(terms: list[str]) -> str:
    return listed(["the intercept" if term == "const" else term for term in terms])


def _collinear(exog: pd.DataFrame) -> list[list[str]]:
    """Each independent set of terms in an exact linear relation: a connected part of the null space of the
    column-scaled design. A set of one is a column of zeros, a constant, so the intercept joins it."""
    x = exog.to_numpy()
    norms = np.linalg.norm(x, axis=0)
    # QR first, so the SVD gives every null vector even when x has fewer rows than columns.
    _, singular, vt = np.linalg.svd(np.linalg.qr(x / np.where(norms == 0, 1, norms), mode="r"))
    rank = int((singular > singular[0] * max(x.shape) * np.finfo(float).eps).sum())
    linked = np.abs(vt[rank:].T @ vt[rank:]) > 1e-8
    _, labels = connected_components(linked, directed=False)
    involved = linked.diagonal()
    sets = [list(exog.columns[involved & (labels == label)]) for label in dict.fromkeys(labels[involved])]
    return [["const", *terms] if len(terms) == 1 else terms for terms in sets]


def ols(endog: pd.Series, exog: pd.DataFrame | np.ndarray, se: str, groups: np.ndarray | None):
    """OLS under one SE type, with t and F reference distributions for every type, as Stata and Wooldridge use.
    refit: the same model on other columns that span exog's space, as wald needs of any results it tests."""
    results = sm.OLS(endog, exog).fit(
        cov_type="nonrobust" if se == "classical" else se,
        cov_kwds={"groups": groups} if se == "cluster" else None,
        use_t=True,
    )
    results.refit = lambda columns: ols(endog, columns, se, groups)
    return results


def fit(frame: pd.DataFrame, spec: ModelSpec, *, small_sample: bool) -> Fit:
    s = sample(frame, spec)
    se = spec["se"]
    model = ols(s.endog, s.exog, se, s.groups)
    classical = model if se == "classical" else ols(s.endog, s.exog, "classical", None)
    hc3 = ols(s.endog, s.exog, "HC3", None) if follows_hc3(se, small_sample) else None
    return Fit(s, model, classical, hc3)


def follows_hc3(se: str, small_sample: bool) -> bool:
    """Rule 10: in a small-sample estimand, as the request names it, an unclustered model carries the HC3 column and
    its conclusion follows HC3. A clustered model's conclusion follows its cluster-robust SE, since HC3 ignores the
    grouping. A model's own row count never decides it: a robustness row never switches the rule on (5.8)."""
    return se != "cluster" and small_sample


def inference_df(results: RegressionResultsWrapper) -> int:
    """The t and F tests' denominator degrees of freedom: the number of clusters less one under cluster SEs."""
    return int(getattr(results, "df_resid_inference", results.df_resid))


def conclusion(p: float, hc3: dict | None, se: str) -> Conclusion:
    """Rule 10: with the HC3 column the conclusion follows HC3, borderline where the model's SEs disagree at 5%."""
    if hc3 is None:
        return Conclusion(p < 0.05, "")
    rejects = hc3["p"] < 0.05
    if (p < 0.05) == rejects:
        return Conclusion(rejects, "")
    label = "classical SEs" if se == "classical" else se
    return Conclusion(
        rejects,
        f" Borderline: {label} and HC3 disagree at the 5 percent level, and the conclusion follows HC3, since the "
        "estimand has a model under 250 observations.",
    )


def orthonormal(exog: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """exog as basis @ triangle, the basis orthonormal: a model fitted on it loses no precision to a regressor's scale
    or its correlation with the others."""
    sizes = np.linalg.norm(exog, axis=0)
    basis, triangle = np.linalg.qr(exog / sizes)
    return basis, triangle * sizes


def _wald(results: RegressionResultsWrapper, restrictions: np.ndarray, values: np.ndarray | None = None) -> dict | None:
    """The Wald F that restrictions @ coefficients equal values (zeros when None), under results' SEs, or None when
    their covariance has too low a rank for that many restrictions."""
    # statsmodels inverts the restrictions' covariance by a pseudo-inverse, which drops a restriction where regressors
    # differ widely in scale or are nearly collinear, or the outcome varies far more in some rows than in others. So the
    # same model is fitted again on an orthonormal basis, then with it turned until the tested coefficients are
    # uncorrelated, and each is tested in units of its own SE.
    regressors, triangle = orthonormal(results.model.exog)
    basis, mix = np.linalg.qr(solve_triangular(triangle, restrictions.T, trans="T"))
    _, axes = np.linalg.eigh(basis.T @ np.asarray(results.refit(regressors).cov_params()) @ basis)
    turned, signs = np.linalg.qr(basis @ axes, mode="complete")
    fitted = results.refit(regressors @ turned)
    ses = np.asarray(fitted.bse)[: len(mix)]
    condition = np.linalg.cond(triangle / np.linalg.norm(triangle, axis=0))
    if ses.min() <= _NO_SE * condition * np.linalg.norm(results.model.endog):
        return None
    target = (
        np.zeros(len(mix)) if values is None else signs.diagonal() * (axes.T @ solve_triangular(mix, values, trans="T"))
    )
    test = fitted.f_test((np.eye(*signs.T.shape) / ses[:, None], target / ses))
    return {"statistic": float(np.squeeze(test.fvalue)), "p": float(test.pvalue)}


def wald(results: RegressionResultsWrapper, restrictions: np.ndarray, values: np.ndarray | None = None) -> dict:
    """The Wald F of a test the user asks for, as _wald gives it. Raises EngineError("bad-request") when there is
    none."""
    test = _wald(results, restrictions, values)
    if test is None:
        raise EngineError(
            "bad-request",
            f"The outcome or these terms vary too little for {results.cov_type} SEs to test them together, as when the "
            "outcome is the same for everyone in two of the groups dummies mark, or several dummies are 1 for the same "
            "two clusters only. Test fewer of them together, leave some out, or pick another SE type.",
        )
    return test


def _overall_f(f: Fit, se: str, slopes: np.ndarray) -> dict:
    """The Wald F of every slope under the model's SEs, with the classical and HC3 ones beside it. In place of any the
    data can't give, why; without the model's own there is no other."""

    def under(results: RegressionResultsWrapper, se: str) -> dict:
        return _wald(results, slopes) or {"kind": "too-little-variation", "unavailable": NO_OVERALL_F.format(se=se)}

    overall = under(f.model, se)
    if "unavailable" in overall:
        return overall
    return {
        "stat": overall["statistic"],
        "p": overall["p"],
        "df": [len(slopes), inference_df(f.model)],
        "robust": se != "classical",
        "classical": under(f.classical, "classical"),
        **({"hc3": under(f.hc3, "HC3")} if f.hc3 is not None else {}),
    }


def _column(results: RegressionResultsWrapper, term: str) -> dict:
    return {
        "se": float(results.bse[term]),
        "t": float(results.tvalues[term]),
        "p": float(results.pvalues[term]),
        "ci": results.conf_int().loc[term].tolist(),
    }


# The largest x whose 100(e^x - 1) a float holds.
_LARGEST_EXPONENT = np.log(np.finfo(float).max / 100)
# The minimum detectable effect's unit by whether the outcome and the variable of interest are logged (5.5).
_UNITS = {(False, False): "level", (True, False): "percent", (True, True): "elasticity", (False, True): "perPercent"}


class Held(NamedTuple):
    """A term whose coefficient joins the focus's marginal effect with weight factor * prod(mean(v) ** k)."""

    term: str
    factor: float
    powers: dict[str, int]


def mde_form(
    spec: ModelSpec, focus: str, *, recipes: list[TermRecipe], columns: dict[str, ColumnRecipe]
) -> tuple[str, list[Held]]:
    """The minimum detectable effect's unit, and each term built from focus with its weight in focus's derivative,
    read from the recipes built in Model and the loaded columns' (by frame name, 5.1), never from the data or a fit."""
    built = columns | {recipe["name"]: recipe for recipe in recipes if recipe["kind"] != "dummies"}
    logged = {name for name, recipe in built.items() if recipe["kind"] == "log"}

    def product(name: str, inside: tuple[str, ...]) -> tuple[float, dict[str, int]]:
        """name as factor * prod(v ** k): powers, interactions and rescales opened down to focus and other variables."""
        recipe = built.get(name)
        if name == focus or recipe is None or recipe["kind"] not in {"power", "interaction", "rescale"}:
            return 1.0, {name: 1}
        if name in inside:
            raise EngineError("bad-request", f"The recipe of {name} is built from {name} itself.")
        parts = [product(source, (*inside, name)) for source in recipe["inputs"]]
        if recipe["kind"] == "power":
            factor, powers = parts[0]
            p = recipe["params"]["power"]
            return factor**p, {v: k * p for v, k in powers.items()}
        if recipe["kind"] == "rescale":
            return recipe["params"]["factor"] * parts[0][0], parts[0][1]
        (a, first), (b, second) = parts
        return a * b, {v: first.get(v, 0) + second.get(v, 0) for v in first | second}

    held = []
    for term in spec["regressors"]:
        factor, powers = product(term, ())
        k = powers.pop(focus, 0)
        if term != focus and k:
            held.append(Held(term, factor * k, {focus: k - 1} | powers if k > 1 else powers))
    return _UNITS[(spec["outcome"] in logged, focus in logged)], held


def mde(results: RegressionResultsWrapper, rows: pd.DataFrame, focus: str, unit: str, held: list[Held]) -> dict:
    """2.8 times the SE of focus's marginal effect at the means over the estimation sample's rows of the held
    variables (the coefficient itself when nothing is held), in unit (5.5): it reads results' covariance alone, never
    a coefficient. se: that SE; at: each held variable's mean, when any is held."""
    for h in held:
        absent = [v for v in h.powers if v not in rows.columns]
        if absent:
            raise EngineError(
                "bad-request", f"The recipe of {h.term} names {listed(absent)}, which the data has no variable called."
            )
    means = {v: float(rows[v].mean()) for h in held for v in h.powers}
    weights = dict.fromkeys(results.model.exog_names, 0.0) | {focus: 1.0}
    for h in held:
        weights[h.term] += h.factor * np.prod([means[v] ** k for v, k in h.powers.items()])
    se = float(np.squeeze(results.t_test(np.array([list(weights.values())])).sd))
    detectable = 2.8 * se
    if unit == "percent" and detectable > _LARGEST_EXPONENT:
        unit = "level"
    value = (
        100 * np.expm1(detectable) if unit == "percent" else detectable / 100 if unit == "perPercent" else detectable
    )
    return {"value": float(value), "unit": unit, "se": se, **({"at": means} if means else {})}


def estimate(
    frame: pd.DataFrame,
    spec: ModelSpec,
    *,
    focus: str,
    small_sample: bool,
    recipes: list[TermRecipe],
    columns: dict[str, ColumnRecipe],
) -> EstimateResult:
    """OLS of spec's outcome on its regressors and a constant, leaving out rows missing any of them and spec's
    excludeRows (original row positions, the frame's index).

    Every number under spec's SE type, classical SEs beside it, and the hc3 column when follows_hc3. Each coefficient's
    conclusion: significant at 5 percent and borderline under rule 10. binary: the regressors whose values in the
    estimation sample are exactly 0 and 1, read as two groups compared (5.7). mde: under the SE the conclusion follows,
    in the unit and at the means mde_form reads from recipes (Model's) and columns (the loaded columns', by frame name).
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
        coef["conclusion"] = conclusion(coef["p"], coef.get("hc3"), spec["se"]).verdict()
        coefs.append(coef)
    return {
        "n": int(f.model.nobs),
        "df": inference_df(f.model),
        "rowsLost": f.sample.lost,
        "coefs": coefs,
        "binary": [t for t in terms if set(f.sample.exog[t].unique()) == {0, 1}],
        "r2": float(f.model.rsquared),
        "adjR2": float(f.model.rsquared_adj),
        "f": _overall_f(f, spec["se"], slopes),
        "seType": spec["se"],
        **({"clusterBy": spec["clusterBy"]} if "clusterBy" in spec else {}),
        "mde": mde(
            f.hc3 if f.hc3 is not None else f.model,
            frame.loc[f.sample.exog.index],
            focus,
            *mde_form(spec, focus, recipes=recipes, columns=columns),
        ),
    }
