"""Specification and hypothesis tests (5.5, 5.7) and the interpretation helpers."""

from collections.abc import Callable

import numpy as np
import pandas as pd
from scipy import stats
from statsmodels.regression.linear_model import RegressionResultsWrapper

from .. import EngineError
from ..contracts import HelperRequest, HelperResult, ModelSpec, TermRecipe, TestRequest, TestResult
from .estimate import Fit, fit, listed, sample, wald

type Restriction = dict  # {combination: [{term, weight}], value}
type Measure = Callable[[RegressionResultsWrapper], tuple[float, float, list[float]]]

_CONFOUNDER = " For a causal question, a confounder belongs in the model whatever its significance."


def _written(restriction: Restriction) -> str:
    """The null as written, such as "educ - exper = 0"."""
    text = ""
    for part in restriction["combination"]:
        weight = part["weight"]
        size = "" if abs(weight) == 1 else f"{abs(weight):g} "
        sign = ("-" if weight < 0 else "") if not text else (" - " if weight < 0 else " + ")
        text += f"{sign}{size}{part['term']}"
    return f"{text} = {restriction['value']:g}"


def _matter(terms: list[str]) -> str:
    return f"{terms[0]} matters" if len(terms) == 1 else f"{listed(terms)} matter together"


def _terms(restrictions: list[Restriction]) -> list[str]:
    return list(dict.fromkeys(part["term"] for r in restrictions for part in r["combination"]))


def _matrix(f: Fit, restrictions: list[Restriction]) -> tuple[np.ndarray, np.ndarray]:
    names = list(f.sample.exog.columns)
    absent = [term for term in _terms(restrictions) if term not in names]
    if absent:
        raise EngineError("bad-request", f"The model has no term called {listed(absent)}.")
    matrix = np.zeros((len(restrictions), len(names)))
    for row, restriction in enumerate(restrictions):
        for part in restriction["combination"]:
            matrix[row, names.index(part["term"])] += part["weight"]
    if np.linalg.matrix_rank(matrix) < len(restrictions):
        raise EngineError(
            "bad-request",
            "These restrictions can't be tested together: one repeats or contradicts another, or its weights cancel.",
        )
    return matrix, np.array([r["value"] for r in restrictions], dtype=float)


def _df(results: RegressionResultsWrapper) -> int:
    """The t and F tests' denominator degrees of freedom: the number of clusters less one under cluster SEs."""
    return int(getattr(results, "df_resid_inference", results.df_resid))


def _conclusion(p: float, hc3: dict | None, se: str) -> tuple[bool, str]:
    """Whether the test rejects at 5 percent, following HC3 when the model has its column (rule 10), and the
    borderline note when the model's SEs and HC3 disagree."""
    if hc3 is None:
        return p < 0.05, ""
    rejects = hc3["p"] < 0.05
    if (p < 0.05) == rejects:
        return rejects, ""
    label = {"classical": "classical SEs", "cluster": "cluster-robust SEs"}.get(se, se)
    return rejects, (
        f" Borderline: {label} and HC3 disagree at the 5 percent level, and the conclusion follows HC3, as it does "
        "for every estimand with a model under 250 observations."
    )


def _f_test(f: Fit, se: str, restrictions: list[Restriction], says: tuple[str, str]) -> dict:
    """A Wald F test under the model's SE type, the classical F and HC3 beside it; says: the reading on a rejection
    and on a pass."""
    matrix, values = _matrix(f, restrictions)
    model = wald(f.model, matrix, values)
    hc3 = wald(f.hc3, matrix, values) if f.hc3 is not None else None
    rejects, note = _conclusion(model["p"], hc3, se)
    return {
        **model,
        "df": [len(restrictions), _df(f.model)],
        "reading": (says[0] if rejects else says[1]) + note,
        "terms": _terms(restrictions),
        "hypothesis": ", ".join(map(_written, restrictions)),
        "classical": wald(f.classical, matrix, values),
        **({"hc3": hc3} if hc3 is not None else {}),
    }


def _t_test(f: Fit, se: str, restriction: Restriction, direction: str | None) -> dict:
    """The t test of one linear combination, with the one-sided p in the expected sign's direction."""
    matrix, values = _matrix(f, [restriction])
    hypothesis = _written(restriction)

    def t(results: RegressionResultsWrapper) -> dict:
        test = results.t_test((matrix, values))
        return {"statistic": float(np.squeeze(test.tvalue)), "p": float(test.pvalue)}

    model, hc3 = t(f.model), t(f.hc3) if f.hc3 is not None else None
    rejects, note = _conclusion(model["p"], hc3, se)
    reading = (
        f"The data reject {hypothesis} at the 5 percent level."
        if rejects
        else f"No evidence at the 5 percent level against {hypothesis}."
    )
    result = {
        "test": "linear",
        **model,
        "df": [_df(f.model)],
        "reading": reading + note,
        "terms": _terms([restriction]),
        "hypothesis": hypothesis,
        "classical": t(f.classical),
        **({"hc3": hc3} if hc3 is not None else {}),
    }
    if direction is not None:
        tail = stats.t.sf if direction == "+" else stats.t.cdf
        result["oneSidedP"] = float(tail(model["statistic"], _df(f.model)))
    return result


def restriction_test(frame: pd.DataFrame, spec: ModelSpec, test: TestRequest, *, small_sample: bool) -> TestResult:
    """A joint Wald F, a t test of a linear combination (with the one-sided p in test's direction) or several
    restrictions together, under spec's SE type with the classical version beside it and HC3 when small_sample."""
    f = fit(frame, spec, small_sample=small_sample)
    se = spec["se"]
    if test["kind"] == "linear":
        return _t_test(f, se, test, test.get("direction"))
    if test["kind"] == "restrictions":
        says = (
            "The data reject these restrictions together at the 5 percent level.",
            "No evidence at the 5 percent level against these restrictions together.",
        )
        return {"test": "restrictions", **_f_test(f, se, test["restrictions"], says)}
    zero = [{"combination": [{"term": term, "weight": 1}], "value": 0} for term in test["terms"]]
    says = (
        f"{_matter(test['terms'])} at the 5 percent level.",
        f"No evidence at the 5 percent level that {_matter(test['terms'])}.{_CONFOUNDER}",
    )
    return {"test": "joint", **_f_test(f, se, zero, says)}


def nested_test(
    frame: pd.DataFrame,
    spec: ModelSpec,
    smaller: pd.DataFrame,
    smaller_spec: ModelSpec,
    *,
    against: str,
    small_sample: bool,
) -> TestResult:
    """F test of spec's extra terms over smaller_spec, on spec's sample; the reading says when the smaller run used
    more rows. Raises EngineError("bad-request") when the runs don't nest, saying why."""
    if smaller_spec["outcome"] != spec["outcome"]:
        raise EngineError("bad-request", "The runs explain different outcomes, so an F test can't compare them.")
    lacking = [term for term in smaller_spec["regressors"] if term not in spec["regressors"]]
    if lacking:
        raise EngineError(
            "bad-request", f"This run lacks {listed(lacking)}, which the other run has, so the runs don't nest."
        )
    extra = [term for term in spec["regressors"] if term not in smaller_spec["regressors"]]
    if not extra:
        raise EngineError("bad-request", "The runs have the same terms, so there is no difference to test.")
    small_n = len(sample(smaller, smaller_spec).endog)
    f = fit(frame, spec, small_sample=small_sample)
    rows = f.sample.exog.index.intersection(smaller.index)
    for name in [spec["outcome"], *smaller_spec["regressors"]]:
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
    zero = [{"combination": [{"term": term, "weight": 1}], "value": 0} for term in extra]
    says = (
        f"{_matter(extra)} at the 5 percent level.{rows_note}",
        f"No evidence at the 5 percent level that {_matter(extra)}.{rows_note}{_CONFOUNDER}",
    )
    return {"test": "nested", **_f_test(f, spec["se"], zero, says), "against": against}


def _with_ci(f: Fit, measure: Measure) -> dict:
    estimate, se, ci = measure(f.model)
    result = {"estimate": estimate, "se": se, "ci": ci}
    if f.hc3 is not None:
        _, hc3_se, hc3_ci = measure(f.hc3)
        result["hc3"] = {"se": hc3_se, "ci": hc3_ci}
    return result


def _combination(weights: dict[str, float]) -> Measure:
    """A linear combination of coefficients, through the t test of its value."""

    def measure(results: RegressionResultsWrapper) -> tuple[float, float, list[float]]:
        test = results.t_test(np.array([[weights.get(name, 0.0) for name in results.model.exog_names]]))
        return float(np.squeeze(test.effect)), float(np.squeeze(test.sd)), np.squeeze(test.conf_int()).tolist()

    return measure


def _exact_percent(term: str) -> Measure:
    """100(e^b - 1): its SE by the delta method, its CI the transformed ends of b's, which keeps their coverage."""

    def measure(results: RegressionResultsWrapper) -> tuple[float, float, list[float]]:
        b = results.params[term]
        ci = results.conf_int().loc[term].to_numpy()
        return float(100 * np.expm1(b)), float(100 * np.exp(b) * results.bse[term]), (100 * np.expm1(ci)).tolist()

    return measure


def _turning_point(term: str, square: str) -> Measure:
    """-b1 / (2 b2), its SE by the delta method."""

    def measure(results: RegressionResultsWrapper) -> tuple[float, float, list[float]]:
        b1, b2 = results.params[term], results.params[square]
        point = -b1 / (2 * b2)
        gradient = np.array([-1 / (2 * b2), b1 / (2 * b2**2)])
        se = float(np.sqrt(gradient @ results.cov_params().loc[[term, square], [term, square]].to_numpy() @ gradient))
        half = stats.t.ppf(0.975, _df(results)) * se
        return float(point), se, [float(point - half), float(point + half)]

    return measure


# Which log reading a term gets, by whether the outcome and the term are logs: the form and the effect's weight on b.
_LOG_FORMS = {(True, False): ("log-level", 100.0), (True, True): ("log-log", 1.0), (False, True): ("level-log", 0.01)}


def helper(
    frame: pd.DataFrame, spec: ModelSpec, request: HelperRequest, *, recipes: list[TermRecipe], small_sample: bool
) -> HelperResult:
    """Log readings, a quadratic's marginal effect and turning point (delta method), or an interaction's effect at
    values, each with its SE and confidence interval under spec's SE type. recipes tell which terms are logs."""
    f = fit(frame, spec, small_sample=small_sample)
    exog = f.sample.exog
    absent = [request[key] for key in ("term", "square", "interaction") if key in request and request[key] not in exog]
    if absent:
        raise EngineError("bad-request", f"The model has no term called {listed(absent)}.")
    term = request["term"]

    if request["kind"] == "logs":
        logs = {recipe["name"] for recipe in recipes if recipe["kind"] == "log"}
        form = _LOG_FORMS.get((spec["outcome"] in logs, term in logs))
        if form is None:
            raise EngineError("bad-request", f"Neither {term} nor the outcome is a log, so there is no log reading.")
        result = {"kind": "logs", "form": form[0], "effect": _with_ci(f, _combination({term: form[1]}))}
        if form[0] == "log-level":
            result["exact"] = _with_ci(f, _exact_percent(term))
        return result

    if request["kind"] == "quadratic":
        square, x = request["square"], exog[term]
        if not np.allclose(exog[square], x**2):
            raise EngineError("bad-request", f"{square} isn't the square of {term}, so there is no quadratic reading.")
        at = float(request.get("at", x.mean()))
        turning = _with_ci(f, _turning_point(term, square))
        return {
            "kind": "quadratic",
            "at": at,
            "marginal": _with_ci(f, _combination({term: 1.0, square: 2 * at})),
            "turningPoint": turning,
            "sharePast": float((x > turning["estimate"]).mean()),
        }

    by, product = request["by"], request["interaction"]
    if by not in frame or not np.allclose(exog[product], exog[term] * frame.loc[exog.index, by]):
        raise EngineError("bad-request", f"{product} isn't {term} times {by}, so there is no interaction reading.")
    effects = [{"at": value, **_with_ci(f, _combination({term: 1.0, product: value}))} for value in request["at"]]
    return {"kind": "interaction", "effects": effects}
