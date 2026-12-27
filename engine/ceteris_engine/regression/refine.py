"""Specification and hypothesis tests (5.5, 5.7) and the interpretation helpers."""

from collections.abc import Callable
from typing import NamedTuple, TypedDict

import numpy as np
import pandas as pd
from scipy import stats

from .. import EngineError
from ..contracts import ColumnRecipe, HelperRequest, HelperResult, ModelSpec, TermRecipe, TestRequest, TestResult
from .estimate import (
    Conclusion,
    Fit,
    at_means,
    columns_of,
    conclusion,
    divided_by_zero,
    extra_gap,
    fit,
    interval,
    listed,
    two_sided,
    verdicts,
    wald,
)
from .identifying_units import identifying_units
from .inference import combined, solved, typed
from .least_squares import Ols
from .reading import built_by_name, mde_form, parts_moving_with
from .reasons import no_se


class Weighted(TypedDict):
    term: str
    weight: float


class Restriction(TypedDict):
    combination: list[Weighted]
    value: float


class _Says(NamedTuple):
    rejected: str
    passed: str


class _LogForm(NamedTuple):
    form: str
    weight: float


# A reading under one fit's SEs: {estimate, se, ci}, with t and p when it is a combination of coefficients, or
# {estimate, unavailable} when the data can't give that SE.
type Measure = Callable[[Ols], dict]

# A null about an extra gap's coefficient alone in words (P2.1), as a clause; None for any other.
type GapNull = Callable[[Restriction], str | None]

_CONFOUNDER = " For a causal question, a confounder belongs in the model whatever its significance."


def _written(restriction: Restriction) -> str:
    text = ""
    for part in restriction["combination"]:
        weight = part["weight"]
        size = "" if abs(weight) == 1 else f"{abs(weight):g} "
        sign = ("-" if weight < 0 else "") if not text else (" - " if weight < 0 else " + ")
        text += f"{sign}{size}{part['term']}"
    return f"{text} = {restriction['value']:g}"


def _gap_null(
    f: Fit, frame: pd.DataFrame, spec: ModelSpec, recipes: list[TermRecipe], columns: dict[str, ColumnRecipe]
) -> GapNull:
    def words(restriction: Restriction) -> str | None:
        (part, *others), value = restriction["combination"], restriction["value"]
        if others or part["weight"] != 1:
            return None
        gap = extra_gap(f, frame, spec, part["term"], recipes=recipes, columns=columns)
        if gap is None:
            return None
        of, at = gap["of"], gap["at"]
        between = f"the gap between {of} = 1 and {of} = 0"
        if value == 0:
            return f"{between} is the same at {at} = 1 as at {at} = 0"
        size = np.format_float_positional(value, trim="-")
        return f"{between} differs by exactly {size} {spec['outcome']} between {at} = 1 and {at} = 0"

    return words


def _nulls(restrictions: list[Restriction], gap_null: GapNull) -> str:
    text = ", ".join(gap_null(r) or _written(r) for r in restrictions)
    return text[0].upper() + text[1:] if gap_null(restrictions[0]) else text


def _matter(terms: list[str]) -> str:
    return f"{terms[0]} matters" if len(terms) == 1 else f"{listed(terms)} matter together"


def _terms(restrictions: list[Restriction]) -> list[str]:
    return list(dict.fromkeys(part["term"] for r in restrictions for part in r["combination"]))


def _all_zero(restrictions: list[Restriction]) -> bool:
    return all(len(r["combination"]) == 1 and r["value"] == 0 for r in restrictions)


def _matrix(f: Fit, restrictions: list[Restriction]) -> tuple[np.ndarray, np.ndarray]:
    """The restrictions' weights and values, solved for one another."""
    names = list(f.sample.exog.columns)
    absent = [term for term in _terms(restrictions) if term not in names]
    if absent:
        raise EngineError("bad-request", f"The model has no term called {listed(absent)}.")
    placed = [([(names.index(p["term"]), p["weight"]) for p in r["combination"]], r["value"]) for r in restrictions]
    rows = typed(placed, len(names))
    if rows is None:
        raise EngineError(
            "bad-request",
            "A weight or value here has more than 15 significant digits, or lies too close to zero, so the engine "
            "can't be sure of its last digits. Shorten it, or rescale the model's variables so it lies nearer 1.",
        )
    apart = solved(f.classical, rows)
    if apart is None:
        raise EngineError(
            "bad-request",
            "These restrictions can't be tested together: one repeats or contradicts another, or its weights cancel.",
        )
    return apart


def _reading(verdict: Conclusion, says: _Says, restrictions: list[Restriction]) -> str:
    if verdict.rejects:
        return says.rejected + verdict.borderline
    return says.passed + (_CONFOUNDER if _all_zero(restrictions) else "") + verdict.borderline


def _identified(f: Fit, matrix: np.ndarray) -> dict:
    """{"identifyingUnits": the units that identify the 0/1 terms matrix weighs}, under clustered SEs alone."""
    if f.model.se != "cluster":
        return {}
    units = f.sample.units if f.model.estimator == "fe" else None
    return {"identifyingUnits": identifying_units(f.sample.exog, matrix, f.sample.groups, units)}


def _f_test(f: Fit, se: str, restrictions: list[Restriction], says: _Says, gap_null: GapNull) -> dict:
    matrix, values = _matrix(f, restrictions)
    model = wald(f.model, matrix, values)
    hc3 = wald(f.hc3, matrix, values) if f.hc3 is not None else None
    verdict = conclusion(model["p"], hc3, se)
    return {
        **model,
        "reading": _reading(verdict, says, restrictions),
        "conclusion": verdict.verdict(),
        "terms": _terms(restrictions),
        "hypothesis": _nulls(restrictions, gap_null),
        "classical": wald(f.classical, matrix, values),
        **_identified(f, matrix),
        **({"hc3": hc3} if hc3 is not None else {}),
    }


def _t_test(f: Fit, se: str, restriction: Restriction, direction: str | None, gap_null: GapNull) -> dict:
    matrix, values = _matrix(f, [restriction])

    def t(fit: Ols, *, one_sided: bool) -> dict:
        _, _, (statistic,), (given,) = combined(fit, matrix, values)
        if not given:
            raise EngineError("no-test", no_se(fit, matrix[0]))
        result = {"statistic": float(statistic), "df": [fit.df], "p": float(two_sided(statistic, fit.df))}
        if one_sided and direction is not None:
            tail = stats.t.sf if direction == "+" else stats.t.cdf
            result["oneSidedP"] = float(tail(statistic, fit.df))
        return result

    model, hc3 = t(f.model, one_sided=True), t(f.hc3, one_sided=True) if f.hc3 is not None else None
    null = gap_null(restriction)
    says = (
        _Says(
            f"The data reject {_written(restriction)} at the 5 percent level.",
            f"No evidence at the 5 percent level against {_written(restriction)}.",
        )
        if null is None
        else _Says(
            f"The data reject, at the 5 percent level, that {null}.",
            f"No evidence at the 5 percent level against the null that {null}.",
        )
    )
    verdict = conclusion(model["p"], hc3, se)
    return {
        "test": "linear",
        **model,
        "reading": _reading(verdict, says, [restriction]),
        "conclusion": verdict.verdict(),
        "terms": _terms([restriction]),
        "hypothesis": _nulls([restriction], gap_null),
        "classical": t(f.classical, one_sided=False),
        **_identified(f, matrix),
        **({"hc3": hc3} if hc3 is not None else {}),
    }


def restriction_test(
    frame: pd.DataFrame,
    spec: ModelSpec,
    test: TestRequest,
    *,
    small_sample: bool,
    recipes: list[TermRecipe],
    columns: dict[str, ColumnRecipe],
) -> TestResult:
    """A joint Wald F, a t test of a linear combination (with the one-sided p in test's direction) or several
    restrictions together, under spec's SE type with the classical version beside it and HC3 when follows_hc3. Raises
    EngineError("no-test"), saying why, when the data can't give one of these. recipes and columns: as helper reads
    them, for an extra gap's null."""
    return test_of(fit(frame, spec, small_sample=small_sample), frame, spec, test, recipes=recipes, columns=columns)


def test_of(
    f: Fit,
    frame: pd.DataFrame,
    spec: ModelSpec,
    test: TestRequest,
    *,
    recipes: list[TermRecipe],
    columns: dict[str, ColumnRecipe],
) -> TestResult:
    """restriction_test on a fitted model, whichever estimator fitted it."""
    se, gap_null = spec["se"], _gap_null(f, frame, spec, recipes, columns)
    if test["kind"] == "linear":
        return _t_test(f, se, test, test.get("direction"), gap_null)
    if test["kind"] == "restrictions":
        says = _Says(
            "The data reject these restrictions together at the 5 percent level.",
            "No evidence at the 5 percent level against these restrictions together.",
        )
        return {"test": "restrictions", **_f_test(f, se, test["restrictions"], says, gap_null)}
    says = _Says(
        f"{_matter(test['terms'])} at the 5 percent level.",
        f"No evidence at the 5 percent level that {_matter(test['terms'])}.",
    )
    return {"test": "joint", **_f_test(f, se, _zero(test["terms"]), says, gap_null)}


def _zero(terms: list[str]) -> list[Restriction]:
    return [{"combination": [{"term": term, "weight": 1}], "value": 0} for term in terms]


def nested_test(
    frame: pd.DataFrame,
    spec: ModelSpec,
    smaller: pd.DataFrame,
    smaller_spec: ModelSpec,
    *,
    against: str,
    small_sample: bool,
    recipes: list[TermRecipe],
    columns: dict[str, ColumnRecipe],
) -> TestResult:
    """F test of spec's extra terms over smaller_spec, on spec's sample; the reading says when the smaller run used
    more rows. Raises EngineError("bad-request") when the runs don't nest, saying why."""

    def fitted(frame: pd.DataFrame, spec: ModelSpec) -> Fit:
        return fit(frame, spec, small_sample=small_sample)

    return nested_test_of(fitted, frame, spec, smaller, smaller_spec, against=against, recipes=recipes, columns=columns)


def nested_test_of(
    fitted: Callable[[pd.DataFrame, ModelSpec], Fit],
    frame: pd.DataFrame,
    spec: ModelSpec,
    smaller: pd.DataFrame,
    smaller_spec: ModelSpec,
    *,
    against: str,
    recipes: list[TermRecipe],
    columns: dict[str, ColumnRecipe],
) -> TestResult:
    """nested_test on runs that fitted estimates."""
    if smaller_spec["outcome"] != spec["outcome"]:
        raise EngineError("bad-request", "The runs explain different outcomes, so an F test can't compare them.")
    lacking = [term for term in smaller_spec["regressors"] if term not in spec["regressors"]]
    extra = [term for term in spec["regressors"] if term not in smaller_spec["regressors"]]
    if lacking and not extra:
        raise EngineError(
            "bad-request",
            f"The other run has every term this run has, plus {listed(lacking)}, so it is the bigger run: ask for the "
            "test on it.",
        )
    if lacking:
        raise EngineError(
            "bad-request",
            f"This run lacks {listed(lacking)}, which the other run has, and has {listed(extra)}, which the other "
            "lacks, so the runs don't nest.",
        )
    if not extra:
        raise EngineError("bad-request", "The runs have the same terms, so there is no difference to test.")
    small_n = len(fitted(smaller, smaller_spec).sample.endog)
    f = fitted(frame, spec)
    rows = f.sample.exog.index.intersection(smaller.index)
    for name in [spec["outcome"], *smaller_spec["regressors"], *smaller_spec["estimator"].get("instruments", [])]:
        here, there = frame.loc[rows, name], smaller.loc[rows, name]
        both = here.notna() & there.notna()
        if (here[both] != there[both]).any():
            raise EngineError(
                "bad-request",
                f"{name} has different values in the two runs, because its cleaning or recipe changed, so the runs "
                "don't nest.",
            )
    n = len(f.sample.endog)
    rows_note = (
        f" The smaller run used {small_n:,} rows and this one {n:,}; the test uses this run's rows, since an F test "
        "needs one sample."
        if small_n != n
        else ""
    )
    says = _Says(
        f"{_matter(extra)} at the 5 percent level.{rows_note}",
        f"No evidence at the 5 percent level that {_matter(extra)}.{rows_note}",
    )
    tested = _f_test(f, spec["se"], _zero(extra), says, _gap_null(f, frame, spec, recipes, columns))
    return {"test": "nested", **tested, "against": against}


def _with_ci(f: Fit, measure: Measure) -> dict:
    result = measure(f.model)
    if f.hc3 is not None:
        result["hc3"] = {key: value for key, value in measure(f.hc3).items() if key != "estimate"}
    return result


def _combination(f: Fit, weights: dict[str, float]) -> Measure:
    row = np.array([[weights.get(name, 0.0) for name in f.sample.exog.columns]])

    def measure(fit: Ols) -> dict:
        (estimate,), *_ = combined(fit, row)
        return {"estimate": float(estimate), **columns_of(fit, row)[0]}

    return measure


def _effect(f: Fit, weights: dict[str, float]) -> dict:
    """The combination with its own t, p and ownSignificant and, where the data can give every SE it rests on, its
    conclusion (rule 10), as a coefficient has them (estimate)."""
    result = _with_ci(f, _combination(f, weights))
    return result | verdicts(result, f.model.se)


def _exact_percent(f: Fit, weights: dict[str, float]) -> Measure:
    """100(e^c - 1) of the combination c: its SE by the delta method, its CI the transformed ends of c's, which keeps
    their coverage."""
    combination = _combination(f, weights)

    def measure(fit: Ols) -> dict:
        reading = combination(fit)
        c = reading["estimate"]
        with np.errstate(over="ignore"):
            exact = {"estimate": float(100 * np.expm1(c))}
            if "unavailable" in reading:
                return exact | {"unavailable": reading["unavailable"]}
            return exact | {
                "se": float(100 * np.exp(c) * reading["se"]),
                "ci": (100 * np.expm1(reading["ci"])).tolist(),
            }

    return measure


def _exact(f: Fit, weights: dict[str, float]) -> dict:
    """{"exact": the combination's exact percentage change}, or {"percentTooLarge": True} when a number of it is beyond
    what a float holds, or an SE of it too close to zero for one to hold in full: no answer carries an infinite number,
    or an SE of 0 that isn't one (section 8)."""
    exact = _with_ci(f, _exact_percent(f, weights))
    given = [errors for errors in (exact, exact.get("hc3", {})) if "se" in errors]
    numbers = [exact["estimate"], *(number for errors in given for number in (errors["se"], *errors["ci"]))]
    held = np.isfinite(numbers).all() and all(errors["se"] >= np.finfo(float).tiny for errors in given)
    return {"exact": exact} if held else {"percentTooLarge": True}


def _turning_point(f: Fit, term: str, square: str) -> dict:
    """{"turningPoint": -b1 / (2 b2), "sharePast": the share of rows past it}, its SE by the delta method: that of the
    combination its gradient weighs. With a b2 of 0, only why there is none, under turningPoint."""
    terms = f.sample.exog.columns
    (b1, b2), *_ = combined(f.model, np.array([terms == term, terms == square], dtype=float))
    if b2 == 0:
        why = (
            f"There is no turning point, because the coefficient on {square} is 0: the effect of {term} is the same at "
            f"every value of {term}."
        )
        return {"turningPoint": {"unavailable": why}}
    # Taken from 0, so that a b1 of 0 never gives -0. Beside a b2 too large for a number it would read as 0.
    point = float(0 - b1 / b2 / 2) if np.isfinite(b2) else np.nan
    # The gradient times b2, whose own numbers can leave a double's range.
    gradient = _combination(f, {term: 0.5, square: point})

    def measure(fit: Ols) -> dict:
        reading = gradient(fit)
        if "unavailable" in reading:
            return {"estimate": point, "unavailable": reading["unavailable"]}
        se = float(reading["se"] / abs(b2))
        return {"estimate": point, "se": se, "ci": interval(point, se, fit.df)[0].tolist()}

    return {"turningPoint": _with_ci(f, measure), "sharePast": float((f.sample.exog[term] > point).mean())}


_LOG_FORMS = {
    (True, False): _LogForm("log-level", 100.0),
    (True, True): _LogForm("log-log", 1.0),
    (False, True): _LogForm("level-log", 0.01),
}


def helper(
    frame: pd.DataFrame,
    spec: ModelSpec,
    request: HelperRequest,
    *,
    recipes: list[TermRecipe],
    columns: dict[str, ColumnRecipe],
    small_sample: bool,
) -> HelperResult:
    """Log readings, a quadratic's marginal effect and turning point (delta method), an interaction's effect at values
    of by (its sample mean unless values are given), or term's effect at the averages of what the terms built from it
    hold (5.5). Each has its SE and confidence interval under spec's SE type, and each combination of coefficients its
    own t, p and conclusion; or unavailable, saying why, in their place when the data can't give that SE (section 8),
    as in the turning point's place when the square's coefficient is 0. With a logged outcome and term in levels, a
    combination also comes as its exact percentage change, and with only term logged, per 1 percent of term. One that
    would leave out another term built from its own (5.5) is refused. An extra gap (extra_gap) is term's coefficient in
    the outcome's own units, never a percentage, at a value of by or at the averages too. A term reads by its recipe,
    built in Model (recipes) or a loaded column's (columns, by frame name, 5.1)."""
    f = fit(frame, spec, small_sample=small_sample)
    return reading_of(f, frame, spec, request, recipes=recipes, columns=columns)


def reading_of(
    f: Fit,
    frame: pd.DataFrame,
    spec: ModelSpec,
    request: HelperRequest,
    *,
    recipes: list[TermRecipe],
    columns: dict[str, ColumnRecipe],
) -> HelperResult:
    """helper on a fitted model, whichever estimator fitted it."""
    exog = f.sample.exog
    absent = [request[key] for key in ("term", "square", "interaction") if key in request and request[key] not in exog]
    if absent:
        raise EngineError("bad-request", f"The model has no term called {listed(absent)}.")
    term = request["term"]
    known = {"recipes": recipes, "columns": columns}
    built = built_by_name(recipes, columns)

    def says(name: str, kind: str, inputs: set[str]) -> bool:
        recipe = built.get(name)
        return recipe is not None and recipe["kind"] == kind and set(recipe["inputs"]) == inputs

    logs = {name for name, recipe in built.items() if recipe["kind"] == "log"}
    form = _LOG_FORMS.get((spec["outcome"] in logs, term in logs))
    gap = extra_gap(f, frame, spec, term, **known)

    def reading(weights: dict[str, float]) -> dict:
        """The combination; with a logged outcome and term in levels, also its exact percentage change; with only
        term logged, per 1 percent of term, as its logs reading is (5.5, 5.7)."""
        exact = _exact(f, weights) if form is not None and form.form == "log-level" and not gap else {}
        if form is not None and form.form == "level-log":
            weights = {name: form.weight * weight for name, weight in weights.items()}
        return {**_effect(f, weights), **exact}

    if request["kind"] == "gap":
        if gap is None:
            raise EngineError("bad-request", f"{term} isn't the product of two 0/1 variables in the model.")
        return {"kind": "gap", "of": gap["of"], "at": gap["at"], "effect": _effect(f, {term: 1.0})}

    shape = form.form if form is not None else "level"
    if request["kind"] == "average":
        _, held = mde_form(spec, term, **known)
        if not held:
            raise EngineError(
                "bad-request", f"No other term in the model is built from {term}, so its coefficient is its effect."
            )
        weights, means = at_means(list(exog.columns), frame.loc[exog.index], term, held)
        if why := divided_by_zero(term, means, held):
            raise EngineError("bad-request", why)
        effect = reading(dict(zip(exog.columns, weights.tolist(), strict=True)))
        return {"kind": "average", "form": shape, "at": means, "effect": effect}

    read = (request.get("square"), request.get("interaction"))
    others = list(
        dict.fromkeys(h.term for h in parts_moving_with(term, spec["regressors"], built) if h.term not in read)
    )
    if others:
        raise EngineError(
            "bad-request",
            f"The model also has {listed(others)}, built from {term}, so this reading would leave part of the effect "
            f"of {term} out.",
        )

    if request["kind"] == "logs":
        if form is None:
            raise EngineError("bad-request", f"Neither {term} nor the outcome is a log, so there is no log reading.")
        result = {"kind": "logs", "form": form.form, "effect": _effect(f, {term: form.weight})}
        return result | (_exact(f, {term: 1.0}) if form.form == "log-level" else {})

    if request["kind"] == "quadratic":
        square, x = request["square"], exog[term]
        said = says(square, "power", {term}) and built[square]["params"]["power"] == 2
        if not said and not np.allclose(exog[square], x**2, atol=0):
            raise EngineError("bad-request", f"{square} isn't the square of {term}, so there is no quadratic reading.")
        at = float(request.get("at", x.mean()))
        return {
            "kind": "quadratic",
            "form": shape,
            "at": at,
            "marginal": reading({term: 1.0, square: 2 * at}),
            **_turning_point(f, term, square),
        }

    by, product = request["by"], request["interaction"]
    if by not in frame or not (
        says(product, "interaction", {term, by})
        or np.allclose(exog[product], exog[term] * frame.loc[exog.index, by], atol=0)
    ):
        raise EngineError("bad-request", f"{product} isn't {term} times {by}, so there is no interaction reading.")
    values = request.get("at", [float(frame.loc[exog.index, by].mean())])
    effects = [{"at": value, **reading({term: 1.0, product: value})} for value in values]
    return {"kind": "interaction", "form": shape, "effects": effects}
