"""OLS with the model's SE type (5.5, rule 10): the estimation sample, the fits results need, and the results table."""

from collections.abc import Callable, Collection
from typing import NamedTuple

import numpy as np
import pandas as pd
import statsmodels.api as sm
from scipy import stats
from scipy.sparse.csgraph import connected_components

from .. import EngineError
from ..contracts import ColumnRecipe, EstimateResult, ModelSpec, TermRecipe
from ..panel_data import by_date
from .added_terms import many_valued
from .inference import combined, raised, too_few_clusters, wald_f
from .least_squares import Ols, mean, ols, scaled, settled
from .panel_ols import within_units
from .reasons import no_f, no_se

# A residual sum of squares this small a share of the total is a perfect fit, within rounding.
EXACT_FIT = 1e-12
# How far rounding moves a stored value in its last digits, as a share of it.
LAST_DIGITS = 4 * np.finfo(float).eps
# Regressors are collinear when the smallest singular value of the centered and scaled columns is this small a share of
# the largest. Combinations of one another but for their last digits stay under a fifth of it, and a year beside its
# square and cube stays 100 times above it. A column's spread counts as at least LAST_DIGITS / COLLINEAR of its level,
# or a copy at a high level would pass for a regressor of its own by its last digits.
COLLINEAR = 256 * LAST_DIGITS


class Sample(NamedTuple):
    """A spec's estimation sample, checked: indexed by each row's position in the original file."""

    endog: pd.Series
    exog: pd.DataFrame  # "const" first, then the regressors; a fixed effects model has no const
    groups: np.ndarray | None  # each row's cluster, under cluster SEs
    lost: dict[str, int]  # rows each variable's missing values cost
    classical: Ols | None = None  # OLS's, which its checks read; a panel model's fit is made from the sample
    units: np.ndarray | None = None  # each row's unit, in a panel model


class Fit(NamedTuple):
    sample: Sample
    model: Ols
    classical: Ols
    hc3: Ols | None  # the small-sample column (rule 10)


class Conclusion(NamedTuple):
    rejects: bool
    borderline: str

    def verdict(self) -> dict:
        """The result's conclusion as the contract carries it: significant at 5 percent, and borderline (rule 10)."""
        return {"significant": self.rejects, "borderline": bool(self.borderline)}


def listed(names: list[str]) -> str:
    return names[0] if len(names) == 1 else f"{', '.join(names[:-1])} and {names[-1]}"


def listed_rows(positions: list[int]) -> str:
    """Rows by their positions in the original file, counted from 1 as the app does."""
    numbers = [f"{position + 1:,}" for position in positions]
    return f"row {numbers[0]}" if len(numbers) == 1 else f"rows {listed(numbers)}"


def perfect(fit: Ols) -> bool:
    """Whether the regressors fit the outcome exactly, within rounding."""
    return bool(fit.residuals @ fit.residuals <= EXACT_FIT * fit.length**2)


# The outcome and the fit of the last model, which each of its SE types, cards and tests asks for: in the app one beside
# near copies takes 13 s on 100,000 rows of 50 terms.
_kept: list[tuple[np.ndarray, Ols]] = []


def forget() -> None:
    """Lets the kept fit go, which can hold hundreds of megabytes."""
    _kept.clear()


def _keep(y: np.ndarray, fit: Ols) -> None:
    y = y.copy()  # the outcome as given is a view that would hold every variable's rows
    for part in (y, *fit):
        if isinstance(part, np.ndarray):
            part.setflags(write=False)
    _kept.append((y, fit))


def _kept_fit(y: np.ndarray, x: np.ndarray) -> Ols | None:
    """The kept fit when it is of these very numbers, to the last bit."""

    def same(a: np.ndarray, b: np.ndarray) -> bool:
        return np.array_equal(a.view(np.int64), b.view(np.int64))

    return next((fit for outcome, fit in _kept if same(outcome, y) and same(fit.x, x)), None)


def complete_rows(frame: pd.DataFrame, spec: ModelSpec, unit: str | None = None) -> tuple[pd.DataFrame, dict[str, int]]:
    """The rows a model uses, of its variables, unit and clusterBy: spec's excludeRows left out, then every row missing
    any of them, with the rows each one's missing values cost. A unit or cluster that is a date is given as one, however
    a row writes it. Refuses absent, text and infinite variables."""
    outcome, regressors = spec["outcome"], spec["regressors"]
    groups = [name for name in (unit, spec.get("clusterBy")) if name is not None]
    names = list(dict.fromkeys([outcome, *regressors, *groups]))
    absent = [name for name in names if name not in frame.columns]
    if absent:
        raise EngineError("bad-request", f"The data has no variable called {listed(absent)}.")
    text = [name for name in [outcome, *regressors] if not pd.api.types.is_numeric_dtype(frame[name])]
    if text:
        raise EngineError("bad-request", f"{listed(text)} isn't numeric, so build dummies from it instead.")
    if "const" in regressors:
        raise EngineError("bad-request", "A variable called const clashes with the intercept's name: rename it.")

    kept = frame.loc[~frame.index.isin(spec.get("excludeRows", [])), names].copy()
    for name in groups:
        kept[name] = by_date(frame[name])
    lost = {name: int(kept[name].isna().sum()) for name in names}
    rows = kept.dropna()
    for name in [outcome, *regressors]:
        infinite = rows.index[np.isinf(rows[name].to_numpy(dtype=float))].tolist()
        if infinite:
            raise EngineError(
                "bad-request",
                f"{name} is infinite in {listed_rows(infinite)}, which no estimator can use. Filter "
                f"{'that row' if len(infinite) == 1 else 'those rows'} out in Clean, or mark the value as missing.",
            )
    return rows, lost


def sample(
    frame: pd.DataFrame, spec: ModelSpec, *, exact_fit: EngineError | None = None, stage: bool = False
) -> Sample:
    """The rows OLS uses, as complete_rows gives them, and its classical fit. Refuses what OLS can't estimate: too few
    rows, a constant outcome, perfect collinearity (MLR.3), no more clusters than slopes, a term that one row alone
    identifies (leverage 1), and a perfect fit, which exact_fit words when the regressors aren't the user's own.
    stage: whether it is a first stage, which the reason of a leverage of 1 then names."""
    outcome, regressors, cluster = spec["outcome"], spec["regressors"], spec.get("clusterBy")
    rows, lost = complete_rows(frame, spec)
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
    y, x = endog.to_numpy(), exog.to_numpy()
    classical = _kept_fit(y, x)
    if classical is None:
        forget()  # before the next fit takes its own memory
        collinear = collinear_sets(exog)
        if collinear:
            raise collinear_error(collinear)
    groups = clusters(rows, cluster, len(regressors)) if cluster else None
    if classical is None:
        first = ols(y, x, "classical", None)
        # Rounding beside near copies can leave a perfect fit a residual or take a real one away, and so with a leverage
        # of 1. A perfect fit whose rounding is under the cut too is refused as it is, without the exact product.
        plain = perfect(first) and first.rounding**2 <= EXACT_FIT * first.length**2
        classical = first if plain else settled(first, y)
        _keep(y, classical)
    exact = classical.exact
    if exact.any():
        identified = {term for terms in collinear_sets(exog[~exact]) for term in terms}
        # Without such a term the rows sit so far out on a regressor that they fix its slope alone, within rounding.
        terms = [term for term in exog.columns[1:] if term in identified] or [farthest(exog.iloc[:, 1:], exact)]
        raise EngineError(
            "bad-request",
            f"The {'first stage' if stage else 'model'} fits {listed_rows(exog.index[exact].tolist())} exactly "
            f"(leverage 1): {listed(terms)} can't be estimated from the other rows, so robust "
            "standard errors mean nothing there, as when a dummy is 1 for one row only. Combine the category with "
            "another, leave the term out, or filter the row out.",
        )
    if perfect(classical):
        raise exact_fit or exact_fit_error(outcome)
    return Sample(endog, exog, groups, lost, classical)


def clusters(rows: pd.DataFrame, by: str, slopes: int) -> np.ndarray:
    """Each row's cluster, numbered from 0. Refuses no more clusters than the model's slopes."""
    groups = pd.factorize(rows[by])[0]
    if groups.max() + 1 <= slopes:
        raise EngineError(
            "bad-request",
            f"Cluster-robust SEs need more clusters than slopes: {by} has {groups.max() + 1} here and the model has "
            f"{slopes}. Cluster by a column with more groups or pick another SE type.",
        )
    return groups


def exact_fit_error(outcome: str) -> EngineError:
    return EngineError(
        "bad-request",
        f"The regressors fit {outcome} exactly, with no residual left to estimate standard errors from, as when "
        f"{outcome} or a rescale of it is among them. Leave out the regressor that restates {outcome}.",
    )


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


def farthest(slopes: pd.DataFrame, rows: np.ndarray) -> str:
    """The regressor whose values in rows lie the most standard deviations from its mean."""
    x, _ = scaled(slopes.to_numpy())
    far = np.abs(x[rows] - x.mean(axis=0)) / x.std(axis=0)
    return str(slopes.columns[far.max(axis=0).argmax()])


def _named(terms: list[str]) -> str:
    return listed(["the intercept" if term == "const" else term for term in terms])


def standardized(
    x: np.ndarray, lengths: np.ndarray | None = None
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """The triangle of x, the constant first, once centered and scaled, with each column's mean, scale and length, all
    three over the power of two that scaled takes it by. It is built from blocks of rows, because over many rows at once
    its rounding grows with their number. lengths: the columns' before a transform made them, whose rounding they
    carry."""
    x, powers = scaled(x)
    lengths = np.linalg.norm(x, axis=0) if lengths is None else np.ldexp(lengths, -powers)
    lengths = np.where(lengths == 0, 1, lengths)
    means = mean(x, x[:, 0])
    means[0] = 0
    rows, block = x - np.outer(x[:, 0], means), max(1024, 2 * x.shape[1])
    while len(rows) >= 2 * block:
        parts = np.array_split(rows, len(rows) // block)
        rows = np.vstack([np.linalg.qr(part, mode="r") for part in parts])
    triangle = np.linalg.qr(rows, mode="r")
    # The triangle's columns are as long as the centered ones.
    sizes = np.maximum(np.linalg.norm(triangle, axis=0), lengths * LAST_DIGITS / COLLINEAR)
    return triangle / sizes, means, sizes, lengths


def collinear_sets(exog: pd.DataFrame, lengths: np.ndarray | None = None) -> list[list[str]]:
    """Each independent set of terms in a linear relation. A set of one is a constant, so the intercept joins it. A
    term whose share of the relation is under COLLINEAR times the condition number the columns have but for the relation
    can go unnamed, because rounding alone could give it that share, but the relation is found all the same. lengths:
    as standardized takes them."""
    x = exog.to_numpy()
    triangle, means, sizes, lengths = standardized(x, lengths)

    def independent(columns: list[int]) -> bool:
        singular = np.linalg.svd(triangle[:, columns], compute_uv=False)
        return len(singular) == len(columns) and singular[-1] > COLLINEAR * singular[0]

    if independent([*range(x.shape[1])]):
        return []
    # shortcut: an SVD a term, so refusing 300 terms takes 2 s; find the relations from one QR if models grow past that.
    linked, basis = np.zeros((x.shape[1], x.shape[1]), dtype=bool), [0]
    for column in range(1, x.shape[1]):
        if independent([*basis, column]):
            basis.append(column)
            continue
        # The relation holds the terms without which the rest are independent.
        others = [term for term in basis[1:] if independent([*(kept for kept in basis if kept != term), column])]
        terms = [0, *others, column]
        _, singular, vt = np.linalg.svd(triangle[:, terms])
        weights = vt[-1] / sizes[terms]
        # Centering takes the intercept out, so it is in the relation when the terms' means don't cancel.
        level = abs(weights[0] - weights[1:] @ means[terms[1:]]) * lengths[0]
        rounding = COLLINEAR * singular[0] / singular[len(others)] * (np.abs(weights[1:]) @ lengths[terms[1:]])
        related = terms if level > rounding else terms[1:]
        linked[np.ix_(related, related)] = True
    _, labels = connected_components(linked, directed=False)
    involved = linked.diagonal()
    sets = [list(exog.columns[involved & (labels == label)]) for label in dict.fromkeys(labels[involved])]
    return [["const", *terms] if len(terms) == 1 else terms for terms in sets]


def collinear_within(exog: pd.DataFrame, units: np.ndarray) -> list[list[str]]:
    """collinear_sets of the regressors' changes within a unit. A set of one, which the intercept joins, never changes
    but by rounding."""
    x, _ = scaled(exog.assign(const=1.0)[["const", *exog.columns]].to_numpy())
    changes = pd.DataFrame(within_units(x, units, np.zeros(len(units))), exog.index, ["const", *exog.columns])
    return collinear_sets(changes.assign(const=1.0), np.linalg.norm(x, axis=0))


def independent(terms: list[str], relations: Callable[[list[str]], list[list[str]]]) -> tuple[list[str], set[str]]:
    """terms less the last of each set that relations finds among them, until it finds none, as Stata leaves them out;
    and every term of those sets."""
    involved = set()
    while sets := relations(terms):
        involved |= {term for found in sets for term in found}
        terms = [term for term in terms if term not in {found[-1] for found in sets}]
    return terms, involved


def fit(frame: pd.DataFrame, spec: ModelSpec, *, small_sample: bool) -> Fit:
    s = sample(frame, spec)
    se = spec["se"]
    model = s.classical._replace(se=se, groups=s.groups)
    hc3 = s.classical._replace(se="HC3") if follows_hc3(se, small_sample) else None
    return Fit(s, model, s.classical, hc3)


def follows_hc3(se: str, small_sample: bool) -> bool:
    """Rule 10: in a small-sample estimand, as the request names it, an unclustered model carries the HC3 column and
    its conclusion follows HC3. A clustered model's conclusion follows its cluster-robust SE, since HC3 ignores the
    grouping. A model's own row count never decides it: a robustness row never switches the rule on (5.8)."""
    return se != "cluster" and small_sample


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


def verdicts(column: dict, se: str) -> dict:
    """What the p of a coefficient or a combination says at 5 percent. ownSignificant: by its own p, which judges a
    robustness row under another SE type (5.8). conclusion: under rule 10, when any hc3 p is given too."""
    if "p" not in column:
        return {}
    own = {"ownSignificant": column["p"] < 0.05}
    if "p" not in column.get("hc3", column):
        return own
    return own | {"conclusion": conclusion(column["p"], column.get("hc3"), se).verdict()}


def _wald(fit: Ols, restrictions: np.ndarray, values: np.ndarray | None = None, test: str = "joint") -> dict:
    """The Wald F that restrictions @ coefficients equal values (zeros when None), under fit's SEs, or why the data
    can't give it."""
    f = wald_f(fit, restrictions, values)
    if f is None:
        few = too_few_clusters(fit, restrictions)
        kind = "too-few-clusters" if few else "too-little-variation"
        return {"kind": kind, "unavailable": no_f(test, fit, len(restrictions) if few else 0)}
    return {"statistic": f, "df": [len(restrictions), fit.df], "p": float(stats.f.sf(f, len(restrictions), fit.df))}


def wald(fit: Ols, restrictions: np.ndarray, values: np.ndarray | None = None, *, test: str = "joint") -> dict:
    """The Wald F of a test the user asks for, as _wald gives it. Raises EngineError("no-test") when there is none."""
    f = _wald(fit, restrictions, values, test)
    if "unavailable" in f:
        raise EngineError("no-test", f["unavailable"])
    return f


def coefficients(f: Fit, se: str) -> list[dict]:
    """The results table, a row a term, as estimate describes it."""
    terms = list(f.sample.exog.columns)
    each = np.eye(len(terms))
    estimates, *_ = combined(f.model, each)
    classical, hc3 = columns_of(f.classical, each), columns_of(f.hc3, each) if f.hc3 is not None else None
    coefs = []
    for i, (term, column) in enumerate(zip(terms, columns_of(f.model, each), strict=True)):
        beside = classical[i].get("se", classical[i])
        coef = {"term": term, "estimate": float(estimates[i]), **column, "classicalSe": beside}
        if hc3 is not None:
            coef["hc3"] = hc3[i]
        coefs.append(coef | verdicts(coef, se))
    return coefs


def terms_f(f: Fit, tested: np.ndarray, test: str = "joint") -> dict:
    """The Wald F that the coefficients tested's rows pick are all zero, under the model's SEs with the classical one
    beside it. In place of any the data can't give, why; without the model's own there is no other."""
    model = _wald(f.model, tested, test=test)
    if "unavailable" in model:
        return model
    return {
        "stat": model["statistic"],
        "p": model["p"],
        "df": model["df"],
        "classical": _wald(f.classical, tested, test=test),
    }


def _overall_f(f: Fit, se: str, slopes: np.ndarray) -> dict:
    """terms_f of every slope, with the HC3 one beside it too."""
    overall = terms_f(f, slopes, "overall")
    if "unavailable" in overall:
        return overall
    return {
        **overall,
        "robust": se != "classical",
        **({"hc3": _wald(f.hc3, slopes, test="overall")} if f.hc3 is not None else {}),
    }


def two_sided(t: np.ndarray, df: int) -> np.ndarray:
    return 2 * stats.t.sf(np.abs(t), df)


def interval(estimates: np.ndarray, ses: np.ndarray, df: int) -> np.ndarray:
    """Each estimate's 95 percent confidence interval, as a row."""
    half = stats.t.isf(0.05 / 2, df) * ses
    return np.column_stack([estimates - half, estimates + half])


def columns_of(fit: Ols, weights: np.ndarray) -> list[dict]:
    """The SE, t, p and confidence interval of each row of weights @ coefficients under fit's SEs, or why the data can't
    give them."""
    estimates, ses, t, given = combined(fit, weights)
    rows = zip(weights, given, ses, t, two_sided(t, fit.df), interval(estimates, ses, fit.df), strict=True)
    return [
        {"se": float(se), "t": float(t), "p": float(p), "ci": ci.tolist()} if told else {"unavailable": no_se(fit, row)}
        for row, told, se, t, p, ci in rows
    ]


# The largest x whose 100(e^x - 1) a float holds.
_LARGEST_EXPONENT = np.log(np.finfo(float).max / 100)
# The minimum detectable effect's unit by whether the outcome and the variable of interest are logged (5.5).
_UNITS = {(False, False): "level", (True, False): "percent", (True, True): "elasticity", (False, True): "perPercent"}


# The recipes a variable is opened by into what it multiplies together; a log is opened for its own derivative.
_OPENED = {"power", "interaction", "rescale"}


class Held(NamedTuple):
    """A term whose coefficient joins the focus's effect with weight prod(factors) * prod(mean(v) ** k): more than one
    adds up where a term does so in several ways."""

    term: str
    factors: list[float]  # apart, because their product can leave a double's range where the weight doesn't
    powers: dict[str, int]  # under 0 where the effect divides by the mean, as a log's does


def opened(
    name: str, built: dict[str, ColumnRecipe | TermRecipe], ends: Collection[str], tangled: Collection[str]
) -> tuple[list[float], dict[str, int]]:
    """name as prod(factors) * prod(v ** k): powers, products and rescales opened down to ends and other variables.
    Raises EngineError("bad-request") at one of tangled."""
    recipe = built.get(name)
    if name in ends or recipe is None or recipe["kind"] not in _OPENED:
        return [], {name: 1}
    if name in tangled:
        raise EngineError(
            "bad-request",
            f"The recipe of {name} is built from {name} itself, so it can't be told which column was made from which, "
            "and the effect may depend on it. On Data, clear the recipe of the one that wasn't made from the others.",
        )
    parts = [opened(source, built, ends, tangled) for source in recipe["inputs"]]
    if recipe["kind"] == "power":
        factors, powers = parts[0]
        p = recipe["params"]["power"]
        return factors * p, {v: k * p for v, k in powers.items()}
    if recipe["kind"] == "rescale":
        return [recipe["params"]["factor"], *parts[0][0]], parts[0][1]
    (a, first), (b, second) = parts
    return a + b, {v: first.get(v, 0) + second.get(v, 0) for v in first | second}


def built_by_name(recipes: list[TermRecipe], columns: dict[str, ColumnRecipe]) -> dict[str, ColumnRecipe | TermRecipe]:
    """The recipes built in Model and the loaded columns' (5.1), by frame name; a set of dummies has no one name."""
    return columns | {recipe["name"]: recipe for recipe in recipes if recipe["kind"] != "dummies"}


def reach(name: str, built: dict[str, ColumnRecipe | TermRecipe], kinds: set[str], ends: Collection[str]) -> set[str]:
    """What name is built from, however indirectly, by recipes of kinds down to ends: itself where they lead back."""
    reached, left = set(), [name]
    while left:
        source = left.pop()
        if source in built and built[source]["kind"] in kinds and source not in ends:
            left += [each for each in built[source]["inputs"] if each not in reached]
            reached.update(built[source]["inputs"])
    return reached


def loops(focus: str, regressors: list[str], built: dict[str, ColumnRecipe | TermRecipe]) -> tuple[set[str], set[str]]:
    """The columns built from themselves (5.1). ends: one of each column a file holds in two units, each a multiple of
    the other, that stands for both. It is the first met from focus and the regressors down through what they are built
    from, since the other can miss values on the model's rows. tangled: the rest, as an amount in two currencies beside
    the rate and its inverse, each the other's product, where nothing says which was made from which."""
    met = list(dict.fromkeys([focus, *regressors]))
    ends: set[str] = set()
    for name in met:
        if name in reach(name, built, {"rescale"}, ends):
            ends.add(name)
        met += [source for source in built[name]["inputs"] if source not in met] if name in built else []
    return ends, {name for name in met if name in reach(name, built, _OPENED, ends)}


def built_from(focus: str, regressors: list[str], built: dict[str, ColumnRecipe | TermRecipe]) -> list[Held]:
    """The derivative in focus of every other regressor built from it (5.5), by the product rule: one Held for each
    part of a term that moves with focus. Those are focus itself with all that it is made of, a log of either, a log of
    that, and for a focus that is a log its level, since one more of the log moves the level by itself.

    Raises EngineError("bad-request") for a term built from tangled columns that may move with focus."""

    def is_log(name: str) -> bool:
        return name in built and built[name]["kind"] == "log"

    def over(powers: dict[str, int], divisor: dict[str, int]) -> dict[str, int]:
        return {v: k for v in powers | divisor if (k := powers.get(v, 0) - divisor.get(v, 0))}

    logged = is_log(focus)
    level = built[focus]["inputs"][0] if logged else focus
    ends, tangled = loops(focus, regressors, built)
    scale, makings = opened(level, built, ends | tangled, ())
    ends |= {focus} | ({level} & tangled)

    def holds(powers: dict[str, int]) -> int:
        """How many times over a product holds what focus, or its level, is made of."""
        return min(powers.get(v, 0) // k for v, k in makings.items())

    def moves(powers: dict[str, int], within: tuple[str, ...] = ()) -> list[tuple[int, dict[str, int]]]:
        """The derivative in focus of a product's log, as the sum of times / divisor over what is found."""
        found = [(powers[focus], {focus: 1})] if focus in powers else []
        if focus not in makings and (whole := holds(powers)):
            found.append((whole, {} if logged else {focus: 1}))
        for v, k in powers.items():
            if v != focus and v not in within and is_log(v):
                inside = moves(opened(built[v]["inputs"][0], built, ends, tangled)[1], (*within, v))
                found += [(k * times, {v: 1} | divisor) for times, divisor in inside]
        return found

    def parts(term: str) -> list[Held]:
        factors, powers = opened(term, built, ends, tangled)
        if not logged and (whole := holds(powers)):
            # What focus is made of, put back together: the term is read at focus's own mean and in its units.
            made = {v: k * whole for v, k in makings.items()}
            powers = over(powers, made | {focus: made.get(focus, 0) - whole})
            factors += [1 / factor for factor in scale for _ in range(whole)]
        return [Held(term, [times, *factors], over(powers, divisor)) for times, divisor in moves(powers)]

    held = []
    for term in regressors:
        if term == focus:
            continue
        try:
            held += parts(term)
        except EngineError:
            # What it is built from has nothing of focus's, whichever was made from which, so it doesn't move with it.
            kinds = _OPENED | {"log"}
            if not reach(term, built, kinds, ()).isdisjoint({focus} | reach(focus, built, kinds, ())):
                raise
    return held


def mde_form(
    spec: ModelSpec, focus: str, *, recipes: list[TermRecipe], columns: dict[str, ColumnRecipe]
) -> tuple[str, list[Held]]:
    """The minimum detectable effect's unit, and what every term built from focus adds to focus's effect, read from the
    recipes built in Model and the loaded columns' (by frame name, 5.1), never from the data or a fit."""
    built = built_by_name(recipes, columns)
    logged = [name in built and built[name]["kind"] == "log" for name in (spec["outcome"], focus)]
    return _UNITS[(logged[0], logged[1])], built_from(focus, spec["regressors"], built)


def interaction_by(
    spec: ModelSpec, focus: str, *, recipes: list[TermRecipe], columns: dict[str, ColumnRecipe]
) -> str | None:
    """The other variable, in the model too, where one product with it is all that moves with focus: the effect is read
    at that variable's values (5.7). None when focus's effect is read at the averages alone, as beside a product with a
    power or a product, whose mean isn't the one that what it is made of gives."""
    built = built_by_name(recipes, columns)
    terms = {h.term for h in built_from(focus, spec["regressors"], built)}
    recipe = built.get(terms.pop()) if len(terms) == 1 else None
    if recipe is None or recipe["kind"] != "interaction" or focus not in recipe["inputs"]:
        return None
    by = next((name for name in recipe["inputs"] if name != focus and name in spec["regressors"]), None)
    ends, tangled = loops(focus, spec["regressors"], built)
    return by if by is not None and sum(opened(by, built, ends, tangled)[1].values()) == 1 else None


def product_of(focus: str, *, recipes: list[TermRecipe], columns: dict[str, ColumnRecipe]) -> tuple[str, str] | None:
    """The two variables focus is the product of, by its recipe built in Model or a loaded column's; else None."""
    recipe = built_by_name(recipes, columns).get(focus)
    return tuple(recipe["inputs"]) if recipe is not None and recipe["kind"] == "interaction" else None


def zero_one(rows: pd.DataFrame) -> list[str]:
    """The columns whose values in rows, the estimation sample's, are exactly 0 and 1."""
    x = rows.to_numpy(dtype=float)
    return rows.columns[~many_valued(x) & (np.ptp(x, axis=0) == 1)].tolist()


def identifying_units(
    x: pd.DataFrame, weights: np.ndarray, groups: np.ndarray, units: np.ndarray | None = None
) -> int | None:
    """How many of groups, each row's cluster, identify the 0/1 terms of x that the tested weights, a row a restriction,
    weigh, or None when none is 0/1: the fewest behind any set of rows those terms set apart between them, by the rule
    below, a category's base among them. units: each row's, under fixed effects, whose effects leave a term only
    what changes within them."""
    dummies = zero_one(x.loc[:, weights.any(axis=0)])
    if not dummies:
        return None
    # One row for each cluster, unit and combination.
    own = pd.DataFrame(x[dummies].to_numpy() == 1)
    own = own.assign(cluster=groups, unit=groups if units is None else units).drop_duplicates()
    cluster, unit = (pd.factorize(own.pop(name))[0] for name in ("cluster", "unit"))
    weighed = weights[:, x.columns.isin(dummies)]

    def count(rows: np.ndarray) -> int:
        if units is not None:
            ones = np.bincount(unit, rows)
            rows = ((ones > 0) & (ones < np.bincount(unit)))[unit]
        return len(np.unique(cluster[rows]))

    # Each set's rows, their weight in each restriction, their clusters and, as bits, the sets they share no row with.
    sets, totals, counts, apart = [], [], [], []

    def add(rows: np.ndarray, total: np.ndarray) -> None:
        if not rows.any() or rows.all() or len(sets) >= most or any(np.array_equal(rows, known) for known in sets):
            return
        new, others = 1 << len(sets), [not (rows & known).any() for known in sets]
        for k in np.flatnonzero(others):
            apart[k] |= new
        sets.append(rows)
        totals.append(total)
        counts.append(count(rows))
        apart.append(sum(1 << k for k, clear in enumerate(others) if clear))

    most = np.inf
    for rows, total in zip(own.to_numpy().T, weighed.T, strict=True):
        add(rows, total)
    # Dozens of dummies that hardly overlap would never end.
    most, few = len(sets) + 300, len(sets) <= 20
    # Sets that share no row leave out a set of their own, as a category's dummies do their base. Each two such sets
    # start a family of them, which takes in every other that fits.
    families = []
    for i, first in enumerate(sets):
        for j in range(i + 1):
            if i != j and not apart[i] >> j & 1:
                continue
            # Under fixed effects fewer clusters may change between two sets and the rest than between the two.
            if units is not None and i != j and count(both := first | sets[j]) < min(counts[i], counts[j]):
                add(both, totals[i] + totals[j])
            pair, fits = 1 << i | 1 << j, apart[i] & apart[j]
            had = [family for family in families if family & pair == pair]
            # Each set that fits the two is in some family with them. shortcut: past 20 terms the first family does,
            # for time. Either way crossed categories can hide the scarcest set, often past 20; search the span then.
            left = fits if few else 0
            for family in had:
                left &= ~family
            while left or not had:
                family, room, turn = pair, fits, left
                while room:
                    at = turn & room or room
                    k = (at & -at).bit_length() - 1
                    family, room, turn = family | 1 << k, room & apart[k], 0
                had.append(family)
                families.append(family)
                left &= ~family
                members = [k for k in range(len(sets)) if family >> k & 1]
                add(~np.any([sets[k] for k in members], axis=0), -sum(totals[k] for k in members))
    # A set the test puts no weight on isn't tested, as the base when it weighs a category's dummies against others.
    nothing = 1e-8 * np.abs(weighed).sum(axis=1)
    return min(n for n, total in zip(counts, totals, strict=True) if (np.abs(total) > nothing).any())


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
        held += [v for v in zero_one(absent) if absent[v].groupby(f.sample.units).nunique().max() == 1]
    if not set(product) <= set(held):
        return None
    return {"term": focus, "of": product[1], "at": product[0]}


def at_means(terms: list[str], rows: pd.DataFrame, focus: str, held: list[Held]) -> tuple[np.ndarray, dict[str, float]]:
    """The weights on the terms' coefficients, in order, that give focus's effect with every variable held at its mean
    over rows, the estimation sample's, and those means by variable: focus's coefficient alone when nothing is held."""
    means = {}
    for h in held:
        absent = [v for v in h.powers if v not in rows.columns]
        if absent:
            raise EngineError(
                "bad-request", f"The recipe of {h.term} names {listed(absent)}, which the data has no variable called."
            )
        for v in h.powers:
            if not pd.api.types.is_numeric_dtype(rows[v]) or not rows[v].count():
                raise EngineError(
                    "bad-request",
                    f"{v} has no numbers in the rows the model uses, so it has no mean to read {focus}'s effect at.",
                )
            means[v] = float(rows[v].mean())
    weights = dict.fromkeys(terms, 0.0) | {focus: 1.0}
    for h in held:
        weights[h.term] += raised(h.factors, means, h.powers)
    return np.array(list(weights.values())), means


def divided_by_zero(focus: str, means: dict[str, float], held: list[Held]) -> str | None:
    """Why focus has no effect at the means: it divides by one that is 0, as a log's does."""
    name = next((v for h in held for v, k in h.powers.items() if k < 0 and means[v] == 0), None)
    if name is None:
        return None
    return f"The mean of {name} is 0, and {focus}'s effect at the averages divides by it, so there is no such effect."


def mde(fit: Ols, terms: list[str], rows: pd.DataFrame, focus: str, unit: str, held: list[Held]) -> dict:
    """The SE of focus's effect at the means (at_means) times t(0.975) + t(0.80) at that SE's degrees of freedom, for 80
    percent power at 5 percent, in unit (5.5): it reads the SEs alone, never a coefficient. terms: fit's, in order; se:
    that SE; at: each held variable's mean, when any is held; percentTooLarge: the percentage is beyond what a float
    holds, so the effect is in log points of the outcome. Only unavailable, saying why, when the data can't give that
    SE or there is no effect at the means."""
    weights, means = at_means(terms, rows, focus, held)
    if why := divided_by_zero(focus, means, held):
        return {"unavailable": why}
    _, (se,), _, (given,) = combined(fit, weights[None, :])
    if not given:
        return {"unavailable": no_se(fit, weights)}
    detectable = (stats.t.isf(0.025, fit.df) + stats.t.isf(0.2, fit.df)) * se
    too_large = unit == "percent" and detectable > _LARGEST_EXPONENT
    if too_large:
        unit = "level"
    value = (
        100 * np.expm1(detectable) if unit == "percent" else detectable / 100 if unit == "perPercent" else detectable
    )
    return {
        "value": float(value),
        "unit": unit,
        "se": float(se),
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

    Every number under spec's SE type, classical SEs beside it, and the hc3 column when follows_hc3, each saying why
    in its place where the data can't give it (section 8), and each coefficient's verdicts. binary: the regressors, and
    the variables whose means the focus's effect is read at, whose values in the estimation sample are exactly 0 and
    1: they read as two groups compared, and their mean as a share (5.7). mde: under
    the SE the conclusion follows, in the unit and at the means mde_form reads from recipes (Model's) and columns (the
    loaded columns', by frame name). gap: the focus's extra_gap, when it is one; the difference between two percentage
    gaps is no one percentage, so its mde stays in the outcome's units.
    Raises EngineError("collinear", terms=[...]) on perfect collinearity (MLR.3).
    """
    f = fit(frame, spec, small_sample=small_sample)
    return {
        "estimator": "ols",
        **results_table(f, frame, spec, focus=focus, recipes=recipes, columns=columns),
        "r2": f.model.r2,
        "adjR2": f.model.adjusted_r2,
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
    gap = extra_gap(f, frame, spec, focus, recipes=recipes, columns=columns)
    unit, held = mde_form(spec, focus, recipes=recipes, columns=columns)
    rows = frame.loc[f.sample.exog.index]
    detectable = mde(
        f.hc3 if f.hc3 is not None else f.model,
        terms,
        rows,
        focus,
        "level" if gap and unit == "percent" else unit,
        held,
    )
    read_at = list(dict.fromkeys(v for h in held for v in h.powers if v not in terms))
    return {
        "n": len(f.sample.endog),
        "df": f.model.df,
        "rowsLost": f.sample.lost,
        "coefs": coefficients(f, spec["se"]),
        "binary": zero_one(f.sample.exog) + zero_one(rows[read_at]),
        **({"gap": gap} if gap else {}),
        "f": _overall_f(f, spec["se"], slopes),
        "seType": spec["se"],
        **({"clusterBy": spec["clusterBy"], "clusters": int(f.sample.groups.max()) + 1} if "clusterBy" in spec else {}),
        "mde": detectable,
    }
