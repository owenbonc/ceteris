"""Two-stage least squares of one endogenous regressor (P2.3): the estimate with its first stage and reduced form, the
tests and plots on the model. A spec's estimator names the endogenous
regressor and the instruments; its SEs are classical, HC1 or clustered."""

from typing import NamedTuple

import numpy as np
import pandas as pd
from scipy import stats

from .. import EngineError
from ..contracts import (
    BuiltColumn,
    ColumnRecipe,
    DiagnoseResult,
    EstimateResult,
    HelperRequest,
    HelperResult,
    ModelSpec,
    TermRecipe,
    TestRequest,
    TestResult,
)
from ..summary import of_centered
from .diagnose import closest_pairs, inflation, residual_plots, vif_table
from .estimate import (
    LAST_DIGITS,
    Fit,
    Sample,
    clusters,
    coefficients,
    collinear_error,
    collinear_sets,
    complete_rows,
    conclusion,
    exact_fit_error,
    listed,
    perfect,
    results_table,
    sample,
    terms_f,
    wald,
)
from .instruments import refuse_bad_instruments, refuse_unusable
from .least_squares import ols, scaled, settled
from .reasons import no_f
from .refine import nested_test_of, reading_of, test_of
from .two_stage import overidentified, two_stage

# Under this first-stage F the instruments are weak, by Staiger and Stock's (1997) rule of thumb.
WEAK = 10


class _Model(NamedTuple):
    fit: Fit
    # The endogenous regressor and the outcome on the constant, the other regressors and, last, the instruments.
    first: Fit
    reduced: Fit


def _designs(frame: pd.DataFrame, spec: ModelSpec) -> tuple[pd.DataFrame, dict[str, int], pd.DataFrame, pd.DataFrame]:
    """The rows spec uses, as complete_rows gives them, and on them the equation's regressors and the first stage's:
    the constant, the other regressors and, last, the instruments."""
    regressors, instruments = spec["regressors"], spec["estimator"]["instruments"]
    rows, lost = complete_rows(frame, spec | {"regressors": [*regressors, *instruments]})
    exog = rows[regressors].astype(float)
    exog.insert(0, "const", 1.0)
    on = exog.drop(columns=spec["estimator"]["endogenous"]).join(rows[instruments].astype(float))
    return rows, lost, exog, on


def judge_instrument(
    frame: pd.DataFrame,
    spec: ModelSpec,
    name: str,
    *,
    recipes: list[TermRecipe],
    columns: dict[str, ColumnRecipe],
    recorded: list[BuiltColumn] | None,
) -> None:
    """Refuses name, one of spec's instruments, as estimate would for its own sake: as refuse_bad_instruments does, or
    as collinear with the other instruments and regressors (2SLS.3). recipes, columns and recorded: as estimate reads
    them. Whether the model can be estimated isn't judged, so nothing here says how the outcome moves."""
    if recorded is None:
        refuse_unusable(spec, name)
    else:
        refuse_bad_instruments(frame, spec, recipes=recipes, columns=columns, recorded=recorded, only=name)
    # Another instrument already in the equation, or named twice, is no fault of this one.
    instruments = [each for each in dict.fromkeys(spec["estimator"]["instruments"]) if each not in spec["regressors"]]
    *_, on = _designs(frame, spec | {"estimator": spec["estimator"] | {"instruments": instruments}})
    # With no more rows than terms every column is a combination of the others, whichever they are.
    if len(on) > on.shape[1] and (sets := [terms for terms in collinear_sets(on) if name in terms]):
        raise collinear_error(sets, assumption="2SLS.3")


def _model(frame: pd.DataFrame, spec: ModelSpec) -> _Model:
    """Refuses what OLS refuses, of the equation and of its two regressions on the instruments, instruments that don't
    move the endogenous regressor or that fit it exactly, and what refuse_unusable refuses."""
    refuse_unusable(spec)
    outcome, regressors = spec["outcome"], spec["regressors"]
    endogenous, instruments = spec["estimator"]["endogenous"], spec["estimator"]["instruments"]
    others = [name for name in regressors if name != endogenous]
    rows, lost, exog, on = _designs(frame, spec)
    x = exog[endogenous].to_numpy()
    # OLS's own refusals of these would call the first stage the model.
    if len(rows) <= on.shape[1]:
        raise EngineError(
            "bad-request",
            f"The first stage, {endogenous} on {listed([*instruments, *others])}, has {on.shape[1]} coefficients and "
            f"only {len(rows)} complete rows, and it needs more rows than coefficients.",
        )
    for columns in (exog, on):
        if collinear := collinear_sets(columns):
            raise collinear_error(collinear, assumption="2SLS.3")
    groups = clusters(rows, spec["clusterBy"], len(regressors)) if "clusterBy" in spec else None

    def on_instruments(name: str, exact_fit: str) -> Fit:
        terms = [*instruments, *others]
        why = f"{listed(terms)} {'fits' if len(terms) == 1 else 'fit'} {name} exactly in these rows, {exact_fit}"
        regression = {"outcome": name, "regressors": [*others, *instruments]}
        # A row the reduced form fits exactly the first stage does too, and it comes first.
        s = sample(rows, regression, exact_fit=EngineError("bad-request", why), stage=True)
        return Fit(s, s.classical._replace(se=spec["se"], groups=groups), s.classical, None)

    first = on_instruments(
        endogenous,
        "so 2SLS is OLS here and there is no first stage to show. Take out an instrument, or estimate without "
        "instruments.",
    )
    reduced = on_instruments(
        outcome,
        f"with no residual left to estimate the reduced form's standard errors from, as when {outcome} is a sum of "
        "some of them. Leave one of those out.",
    )
    stage, count = first.classical, len(instruments)
    # What the last digits of the values alone could leave of a first stage that isn't there.
    rounding = LAST_DIGITS * (stage.condition * stage.length + abs(stage.level) * np.sqrt(len(x)))
    if np.linalg.norm(stage.effects[-count:]) <= rounding:
        together = f" once {listed(others)} {'is' if len(others) == 1 else 'are'} in" if others else ""
        raise EngineError(
            "bad-request",
            f"{listed(instruments)} {"doesn't" if count == 1 else "don't"} move {endogenous} at all in these rows"
            f"{together}, so there is no first stage and no 2SLS estimate (2SLS.3). Use another instrument.",
        )
    y = reduced.sample.endog
    classical, stage = two_stage(y.to_numpy(), stage, x, exog.columns.get_loc(endogenous), count)
    if perfect(classical):
        raise exact_fit_error(outcome)
    model = classical._replace(se=spec["se"], groups=groups)
    # The first stage 2SLS rests on, whose basis its tests read.
    stage = stage._replace(outcome=endogenous)
    first = first._replace(classical=stage, model=stage._replace(se=spec["se"], groups=groups))
    return _Model(Fit(Sample(y, exog, groups, lost), model, classical, None), first, reduced)


def _fitted(frame: pd.DataFrame, spec: ModelSpec) -> Fit:
    return _model(frame, spec).fit


def estimate(
    frame: pd.DataFrame,
    spec: ModelSpec,
    *,
    focus: str,
    recipes: list[TermRecipe],
    columns: dict[str, ColumnRecipe],
    recorded: list[BuiltColumn] | None,
) -> EstimateResult:
    """2SLS of spec's outcome on its regressors, with t and F tests on n - k degrees of freedom, or clusters - 1.

    The result carries no r2 or adjR2, and firstStage and reducedForm, each the results table (coefs) and the F of the
    instruments together (f: {stat, p, df, classical}) of its regression on the instruments and the other regressors
    under spec's SE type; and in firstStage partialR2, the instruments' own share of the endogenous regressor, and
    weak, whether f is under 10, when the data give f. No hc3 column: rule 10 gives it to OLS alone. focus, recipes and
    columns: as estimate.estimate reads them. recorded: every recipe the loaded columns have or had,
    or None for a model already looked at, whose instruments aren't judged again.
    Raises EngineError("bad-instrument", terms=[...]) as refuse_bad_instruments does, and EngineError("collinear",
    terms=[...]) for collinear regressors or instruments (2SLS.3).
    """
    if recorded is not None:
        refuse_bad_instruments(frame, spec, recipes=recipes, columns=columns, recorded=recorded)
    model = _model(frame, spec)
    count, stage = len(spec["estimator"]["instruments"]), model.first.classical

    def on_instruments(f: Fit) -> dict:
        terms = f.sample.exog.shape[1]
        return {"coefs": coefficients(f, spec["se"]), "f": terms_f(f, np.eye(terms)[-count:])}

    first = on_instruments(model.first)
    moved = float(stage.effects[-count:] @ stage.effects[-count:])
    return {
        "estimator": "2sls",
        **results_table(model.fit, frame, spec, focus=focus, recipes=recipes, columns=columns),
        "firstStage": {
            **first,
            "partialR2": moved / (moved + float(stage.residuals @ stage.residuals)),
            **({"weak": first["f"]["stat"] < WEAK} if "stat" in first["f"] else {}),
        },
        "reducedForm": on_instruments(model.reduced),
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
    """A joint, linear, restrictions, nested, overid or endogeneity test on a 2SLS model, shaped as refine's are,
    without hc3; endogeneity has its classical F beside it. smaller: the frame of a nested test's other run, whose spec
    is in test["against"] and has spec's estimator and instruments; None for every other kind.
    recipes and columns: as helper reads them.
    Raises EngineError("no-test"), saying why, when the data or the SE type can't give the test, and
    EngineError("bad-request") for a diagnostic P2.3 gives 2SLS no card for."""
    kind, read = test["kind"], {"recipes": recipes, "columns": columns}
    if kind == "nested":
        against = test["against"]
        return nested_test_of(_fitted, frame, spec, smaller, against["spec"], against=against["runId"], **read)
    if kind in ("joint", "linear", "restrictions"):
        return test_of(_fitted(frame, spec), frame, spec, test, **read)
    if kind == "overid":
        return _overid(frame, spec)
    if kind == "endogeneity":
        return _endogeneity(frame, spec)
    raise EngineError("bad-request", "This test isn't established for 2SLS models.")


def _overid(frame: pd.DataFrame, spec: ModelSpec) -> TestResult:
    """Stata's estat overid: Sargan's test under classical SEs, Wooldridge's robust score test under HC1."""
    count = len(spec["estimator"]["instruments"])
    if count == 1:
        raise EngineError("no-test", "One instrument: nothing in the data can test it. It rests on your reasoning.")
    if spec["se"] == "cluster":
        raise EngineError("no-test", "No overidentification test is defined here for clustered SEs.")
    model = _model(frame, spec)
    statistic = overidentified(model.fit.model, model.first.classical, count)
    if statistic is None:
        raise EngineError("no-test", no_f("overid", model.fit.model))
    p = float(stats.chi2.sf(statistic, count - 1))
    verdict = conclusion(p, None, spec["se"])
    return {
        "test": "overid",
        "statistic": statistic,
        "df": [count - 1],
        "p": p,
        "reading": "At least one instrument, or the model, is wrong."
        if verdict.rejects
        else "The instruments agree with each other. That can't show that any of them is valid.",
        "conclusion": verdict.verdict(),
    }


def _endogeneity(frame: pd.DataFrame, spec: ModelSpec) -> TestResult:
    """Stata's estat endogenous in its regression form: the F of the first stage's residual added to OLS."""
    model = _model(frame, spec)
    s = model.fit.sample
    # In the first stage's units of the regressor, on which no F depends.
    x = np.column_stack([s.exog, model.first.classical.residuals])
    n, k = x.shape
    if n <= k:
        raise EngineError(
            "no-test",
            f"This test adds the first stage's residual to the equation, which makes {k} coefficients, so it needs "
            f"more than {k} rows and has {n}.",
        )
    y = s.endog.to_numpy()
    classical = settled(ols(y, x, "classical", None), y)
    residual = np.eye(k)[-1:]
    fit = classical._replace(se=spec["se"], groups=s.groups)
    f = wald(fit, residual, test="endogeneity")
    verdict = conclusion(f["p"], None, spec["se"])
    return {
        "test": "endogeneity",
        **f,
        "reading": "OLS and 2SLS differ, which is consistent with using instruments."
        if verdict.rejects
        else "No evidence that OLS and 2SLS differ. OLS would be more precise. The choice is yours.",
        "conclusion": verdict.verdict(),
        "classical": wald(classical, residual, test="endogeneity"),
        **({"identifyingUnits": None} if spec["se"] == "cluster" else {}),
    }


def helper(
    frame: pd.DataFrame,
    spec: ModelSpec,
    request: HelperRequest,
    *,
    recipes: list[TermRecipe],
    columns: dict[str, ColumnRecipe],
) -> HelperResult:
    """refine.helper's readings on a 2SLS model, without hc3."""
    return reading_of(_fitted(frame, spec), frame, spec, request, recipes=recipes, columns=columns)


def diagnose(frame: pd.DataFrame, spec: ModelSpec) -> DiagnoseResult:
    """The equation's own fitted values and residuals, on the regressors as they are, as Stata's predict gives them, and
    what panel.diagnose gives beside them; the VIFs and pairs are of the regressors with what the first stage fits in
    the endogenous one's place."""
    f = _fitted(frame, spec)
    residuals = np.ldexp(f.model.residuals, f.model.unit)
    second = pd.DataFrame(scaled(f.model.x)[0], columns=f.sample.exog.columns)
    slopes = second.drop(columns="const")
    centered = slopes - slopes.mean()
    centered -= centered.mean()
    # What the first stage fits carries the rounding of the endogenous regressor's own size, in the fit's units.
    before = np.ldexp(f.sample.exog, -f.model.powers)[slopes.columns]
    correlation = of_centered(centered.to_numpy(), np.linalg.norm(centered, axis=0), np.linalg.norm(before, axis=0))
    return {
        **residual_plots(f.sample.exog.index, f.sample.endog - residuals, f.model),
        "vif": vif_table(list(slopes.columns), inflation(f.model.x)),
        "pairs": closest_pairs(list(slopes.columns), correlation),
    }
