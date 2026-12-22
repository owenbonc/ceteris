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
# Scores that sum to this small a share of themselves over every cluster are zero, within rounding.
_NO_SCORE = 1e-8
# On an orthonormal basis, an SE this small a share of the outcome's length times the design's condition number is zero,
# within rounding.
_NO_SE = 5e-15
# Why an overall F is left out, by kind, under the SEs named.
NO_OVERALL_F = {
    "too-few-clusters": "There is no overall F: some regressors vary in too few of the groups the SEs are clustered by "
    "for all the slopes to be tested together.",
    "too-little-variation": "There is no overall F under {se} SEs: the outcome or some regressors don't vary enough to "
    "test all the slopes together, as when the outcome is the same for everyone in two of the groups dummies mark.",
}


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


def complete_rows(frame: pd.DataFrame, spec: ModelSpec, group: str | None) -> tuple[pd.DataFrame, dict[str, int]]:
    """The rows a model uses, of its variables and group, the column that groups the rows: spec's excludeRows left out,
    then every row missing any of them, with the rows each one's missing values cost. Refuses absent, text and infinite
    variables."""
    outcome, regressors = spec["outcome"], spec["regressors"]
    names = list(dict.fromkeys([outcome, *regressors, *([group] if group else [])]))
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
                f"{name} is infinite in {where}, which no estimator can use. Filter those rows out in Clean, or mark "
                "the value as missing.",
            )
    return rows, lost


def sample(frame: pd.DataFrame, spec: ModelSpec) -> Sample:
    """The rows OLS uses, as complete_rows gives them. Refuses what OLS can't estimate: too few rows, a constant
    outcome, perfect collinearity (MLR.3), no more clusters than slopes, a term that one row alone identifies
    (leverage 1), and a perfect fit."""
    outcome, regressors, cluster = spec["outcome"], spec["regressors"], spec.get("clusterBy")
    rows, lost = complete_rows(frame, spec, cluster)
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
    collinear = collinear_sets(exog)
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
        identified = {term for terms in collinear_sets(exog[~exact]) for term in terms}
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


def collinear_error(sets: list[list[str]], *, where: str = "", assumption: str = "MLR.3") -> EngineError:
    """The refusal of each independent set of terms in an exact linear relation, by the assumption it breaks. where:
    said of the relation when it holds only there, such as within a panel's units."""
    return EngineError(
        "collinear",
        " ".join(
            f"Perfectly collinear{where}: {_named(terms)}. One is an exact combination of the others, so their "
            f"separate effects can't be estimated ({assumption}). Leave one of them out."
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


def collinear_sets(exog: pd.DataFrame, sizes: np.ndarray | None = None) -> list[list[str]]:
    """Each independent set of terms in an exact linear relation: a connected part of the null space of the
    column-scaled design. A set of one is a column of zeros, a constant, so the intercept joins it. sizes: the columns'
    norms before a transform, whose rounding is judged against them."""
    x = exog.to_numpy()
    norms = np.linalg.norm(x, axis=0) if sizes is None else sizes
    # QR first, so the SVD gives every null vector even when x has fewer rows than columns.
    _, singular, vt = np.linalg.svd(np.linalg.qr(x / np.where(norms == 0, 1, norms), mode="r"))
    rank = int((singular > max(singular[0], 1) * max(x.shape) * np.finfo(float).eps).sum())
    linked = np.abs(vt[rank:].T @ vt[rank:]) > 1e-8
    _, labels = connected_components(linked, directed=False)
    # By any link, since a term's own is its share squared: a period dummy's beside a calendar year is next to nothing.
    involved = linked.any(axis=1)
    sets = [list(exog.columns[involved & (labels == label)]) for label in dict.fromkeys(labels[involved])]
    return [["const", *terms] if len(terms) == 1 else terms for terms in sets]


def ols(endog: pd.Series, exog: pd.DataFrame | np.ndarray, se: str, groups: np.ndarray | None):
    """OLS under one SE type, with t and F reference distributions for every type, as Stata and Wooldridge use.
    refit: the same model on other columns that span exog's space, and se: its SE type, as wald needs of any results it
    tests."""
    results = sm.OLS(endog, exog).fit(
        cov_type="nonrobust" if se == "classical" else se,
        cov_kwds={"groups": groups} if se == "cluster" else None,
        use_t=True,
    )
    results.refit = lambda columns: ols(endog, columns, se, groups)
    results.se = se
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


class _Tested(NamedTuple):
    """Restrictions on a model fitted on orthonormal's basis: basis' coefficients equal mix'^-1 values."""

    regressors: np.ndarray
    triangle: np.ndarray
    basis: np.ndarray
    mix: np.ndarray


def _tested(exog: np.ndarray, restrictions: np.ndarray) -> _Tested:
    regressors, triangle = orthonormal(exog)
    return _Tested(regressors, triangle, *np.linalg.qr(solve_triangular(triangle, restrictions.T, trans="T")))


def too_few_clusters(exog: np.ndarray, restrictions: np.ndarray, groups: np.ndarray | None) -> bool:
    """Whether the regressors vary in too few clusters for restrictions to be tested together. groups: each row's
    cluster, None unless the SEs are clustered.

    Three effects that only two units' rows identify leave those two units' scores to measure them, which span one
    direction, so their F is huge whatever the data. The full covariance's rank can't tell, since the other
    coefficients' variance fills what is missing with next to nothing. So the clusters whose scores leave some direction
    of the model unmeasured are found, and the restrictions only their rows identify are judged on the directions only
    their rows identify. All of it is in the space the regressors span, so no choice of base group or units counts."""
    if groups is None or len(restrictions) < 2:
        return False
    q, _, basis, _ = _tested(exog, restrictions)
    # The scores of a drawn outcome: the actual one may never vary in some clusters, however many they are.
    drawn = np.random.default_rng(0).normal(size=len(q))
    scores = q * (drawn - q @ (q.T @ drawn))[:, None]
    summed = pd.DataFrame(scores).groupby(groups).sum().to_numpy() / np.linalg.norm(scores, 2)
    _, spread, directions = np.linalg.svd(np.linalg.qr(summed, mode="r"))
    unmeasured = directions[(spread > _NO_SCORE).sum() :]
    within = np.linalg.norm(q @ unmeasured.T, axis=1) > _NO_SCORE
    own = q[np.isin(groups, groups[within])]
    share, directions = np.linalg.eigh(own.T @ own)
    alone = directions[:, share >= SELF_FIT]
    tested = alone @ alone.T @ basis
    return bool(np.linalg.matrix_rank(summed @ tested, tol=_NO_SCORE) < np.linalg.matrix_rank(tested, tol=_NO_SCORE))


def _wald(results: RegressionResultsWrapper, restrictions: np.ndarray, values: np.ndarray | None = None) -> dict | None:
    """The Wald F that restrictions @ coefficients equal values (zeros when None), under results' SEs, or None when
    their covariance has too low a rank for that many restrictions."""
    # statsmodels inverts the restrictions' covariance by a pseudo-inverse, which drops a restriction where regressors
    # differ widely in scale or are nearly collinear, or the outcome varies far more in some rows than in others. So the
    # same model is fitted again on an orthonormal basis, then with it turned until the tested coefficients are
    # uncorrelated, and each is tested in units of its own SE.
    regressors, triangle, basis, mix = _tested(results.model.exog, restrictions)

    def refit(columns: np.ndarray) -> RegressionResultsWrapper:
        return results.refit(pd.DataFrame(columns, results.resid.index, results.model.exog_names))

    _, axes = np.linalg.eigh(basis.T @ refit(regressors).cov_params().to_numpy() @ basis)
    turned, signs = np.linalg.qr(basis @ axes, mode="complete")
    fitted = refit(regressors @ turned)
    ses = fitted.bse.to_numpy()[: len(mix)]
    condition = np.linalg.cond(triangle / np.linalg.norm(triangle, axis=0))
    if ses.min() <= _NO_SE * condition * np.linalg.norm(results.model.endog):
        return None
    target = (
        np.zeros(len(mix)) if values is None else signs.diagonal() * (axes.T @ solve_triangular(mix, values, trans="T"))
    )
    test = fitted.f_test((np.eye(*signs.T.shape) / ses[:, None], target / ses))
    return {"statistic": float(np.squeeze(test.fvalue)), "p": float(test.pvalue)}


def wald(
    results: RegressionResultsWrapper,
    restrictions: np.ndarray,
    values: np.ndarray | None = None,
    *,
    groups: np.ndarray | None = None,
) -> dict:
    """The Wald F of a test the user asks for, as _wald gives it. groups: as too_few_clusters takes them.
    Raises EngineError("too-few-clusters") where they are, and "bad-request" when there is no F for any other
    reason."""
    if too_few_clusters(results.model.exog, restrictions, groups):
        names = [results.model.exog_names[i] for i in np.flatnonzero(restrictions.any(axis=0))]
        raise EngineError(
            "too-few-clusters",
            f"{listed(names)} vary in too few of the groups the SEs are clustered by to be tested together, as when "
            "several dummies are 1 for the same two units only, so the F statistic would mean nothing. Test fewer of "
            "them together, or use classical SEs.",
        )
    test = _wald(results, restrictions, values)
    if test is None:
        raise EngineError(
            "bad-request",
            f"The outcome or these terms vary too little for {results.se} SEs to test them together, as when the "
            "outcome is the same for everyone in two of the groups dummies mark. Test fewer of them together, leave "
            "some out, or pick another SE type.",
        )
    return test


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


def product_of(focus: str, *, recipes: list[TermRecipe], columns: dict[str, ColumnRecipe]) -> tuple[str, str] | None:
    """The two variables focus is the product of, by its recipe built in Model or a loaded column's; else None."""
    recipe = (columns | {recipe["name"]: recipe for recipe in recipes if recipe["kind"] != "dummies"}).get(focus)
    return tuple(recipe["inputs"]) if recipe is not None and recipe["kind"] == "interaction" else None


def zero_one(exog: pd.DataFrame) -> list[str]:
    """The terms whose values in the estimation sample are exactly 0 and 1."""
    return [name for name in exog.columns if set(exog[name].unique()) == {0, 1}]


def extra_gap(
    f: Fit,
    frame: pd.DataFrame,
    spec: ModelSpec,
    focus: str,
    *,
    recipes: list[TermRecipe],
    columns: dict[str, ColumnRecipe],
) -> dict | None:
    """Where focus is the product of two 0/1 variables that are both in the model, its coefficient is how much the gap
    between of's two groups differs between at's (5.7); without either of them it compares two groups like any dummy.
    Fixed effects' unit effects hold a variable that never changes within a unit, so there it counts as in the model."""
    product = product_of(focus, recipes=recipes, columns=columns)
    if product is None:
        return None
    exog = f.sample.exog
    held = zero_one(exog)
    if spec["estimator"]["kind"] == "fe":
        absent = frame.loc[exog.index, [v for v in product if v not in exog and v in frame]]
        held += [v for v in zero_one(absent) if absent[v].groupby(f.sample.groups).nunique().max() == 1]
    if not set(product) <= set(held):
        return None
    return {"term": focus, "of": product[1], "at": product[0]}


def mde(results: RegressionResultsWrapper, rows: pd.DataFrame, focus: str, unit: str, held: list[Held]) -> dict:
    """2.8 times the SE of focus's marginal effect at the means over the estimation sample's rows of the held
    variables (the coefficient itself when nothing is held), in unit (5.5): it reads results' covariance alone, never
    a coefficient. se: that SE; at: each held variable's mean, when any is held; percentTooLarge: the percentage is
    beyond what a float holds, so the effect is in log points of the outcome."""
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
    too_large = unit == "percent" and detectable > _LARGEST_EXPONENT
    if too_large:
        unit = "level"
    value = (
        100 * np.expm1(detectable) if unit == "percent" else detectable / 100 if unit == "perPercent" else detectable
    )
    return {
        "value": float(value),
        "unit": unit,
        "se": se,
        **({"at": means} if means else {}),
        **({"percentTooLarge": True} if too_large else {}),
    }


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
    conclusion: significant at 5 percent and borderline under rule 10, and ownSignificant, the verdict of its own p
    under spec's SE type, which judges a robustness row under another SE type (5.8). binary: the regressors whose
    values in the estimation sample are exactly 0 and 1, read as two groups compared (5.7). mde: under the SE the
    conclusion follows, in the unit and at the means mde_form reads from recipes (Model's) and columns (the loaded
    columns', by frame name). gap: the focus's extra_gap, when it is one; the difference between two percentage gaps is
    no one percentage, so its mde stays in the outcome's units.
    Raises EngineError("collinear", terms=[...]) on perfect collinearity (MLR.3).
    """
    f = fit(frame, spec, small_sample=small_sample)
    return {
        "estimator": "ols",
        **results_table(f, frame, spec, focus=focus, recipes=recipes, columns=columns),
        "r2": float(f.model.rsquared),
        "adjR2": float(f.model.rsquared_adj),
    }


def _overall_f(f: Fit, se: str, slopes: np.ndarray) -> dict:
    """The Wald F of every slope under the model's SEs, with the classical and HC3 ones beside it. In place of any the
    data can't give, why; without the model's own there is no other."""

    def none(kind: str, se: str) -> dict:
        return {"kind": kind, "unavailable": NO_OVERALL_F[kind].format(se=se)}

    def under(results: RegressionResultsWrapper) -> dict:
        return _wald(results, slopes) or none("too-little-variation", results.se)

    if too_few_clusters(f.model.model.exog, slopes, f.sample.groups if se == "cluster" else None):
        return none("too-few-clusters", se)
    overall = under(f.model)
    if "unavailable" in overall:
        return overall
    return {
        "stat": overall["statistic"],
        "p": overall["p"],
        "df": [len(slopes), inference_df(f.model)],
        "robust": se != "classical",
        "classical": under(f.classical),
        **({"hc3": under(f.hc3)} if f.hc3 is not None else {}),
    }


def results_table(
    f: Fit,
    frame: pd.DataFrame,
    spec: ModelSpec,
    *,
    focus: str,
    recipes: list[TermRecipe],
    columns: dict[str, ColumnRecipe],
) -> EstimateResult:
    """What every estimator's result holds, as estimate describes it: all but the estimator and its R-squared."""
    if focus not in spec["regressors"]:
        raise EngineError("bad-request", f"The variable of interest, {focus}, isn't in the model.")
    terms = list(f.sample.exog.columns)
    slopes = np.eye(len(terms))[[term != "const" for term in terms]]
    coefs = []
    for term in terms:
        coef = {"term": term, "estimate": float(f.model.params[term]), **_column(f.model, term)}
        coef["classicalSe"] = float(f.classical.bse[term])
        if f.hc3 is not None:
            coef["hc3"] = _column(f.hc3, term)
        coef["conclusion"] = conclusion(coef["p"], coef.get("hc3"), spec["se"]).verdict()
        coef["conclusion"]["ownSignificant"] = coef["p"] < 0.05
        coefs.append(coef)
    gap = extra_gap(f, frame, spec, focus, recipes=recipes, columns=columns)
    unit, held = mde_form(spec, focus, recipes=recipes, columns=columns)
    return {
        "n": int(f.model.nobs),
        "df": inference_df(f.model),
        "rowsLost": f.sample.lost,
        "coefs": coefs,
        "binary": zero_one(f.sample.exog),
        **({"gap": gap} if gap else {}),
        "f": _overall_f(f, spec["se"], slopes),
        "seType": spec["se"],
        **({"clusterBy": spec["clusterBy"]} if "clusterBy" in spec else {}),
        "mde": mde(
            f.hc3 if f.hc3 is not None else f.model,
            frame.loc[f.sample.exog.index],
            focus,
            "level" if gap and unit == "percent" else unit,
            held,
        ),
    }
