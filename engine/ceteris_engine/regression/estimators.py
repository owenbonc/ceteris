"""What each estimator does, by the kind a spec names: every request looks its estimator up here, so none is answered by
another's numbers."""

from collections.abc import Callable
from typing import NamedTuple

import pandas as pd

from ..contracts import DiagnoseResult, EstimateResult, ModelSpec, TestRequest, TestResult
from . import diagnose, estimate, iv, panel

SE_TYPES = ("classical", "HC0", "HC1", "HC2", "HC3", "cluster")


class Estimator(NamedTuple):
    """fit, estimate and each of tests take small_sample, which rule 10 gives to OLS alone: the other estimators'
    entries stop it here."""

    models: str  # what its models are called
    ses: tuple[str, ...]
    fit: Callable[..., estimate.Fit]
    estimate: Callable[..., EstimateResult]
    tests: dict[str, Callable[..., TestResult]]  # its own, beside the Wald tests every fit has (refine)
    refused: dict[str, str]  # why it lacks another, where there is more to say
    diagnose: Callable[..., DiagnoseResult]


_NEEDS_A_PANEL = "The Hausman test compares fixed and random effects, so it needs a model with one of them."
_NO_INSTRUMENTS = "This test is about a model's instruments, and this model has none."


def _diagnostic(frame: pd.DataFrame, spec: ModelSpec, test: TestRequest, small_sample: bool) -> TestResult:
    return diagnose.diagnostic_test(frame, spec, test["kind"], small_sample=small_sample)


_OLS = Estimator(
    models="OLS",
    ses=SE_TYPES,
    fit=estimate.fit,
    estimate=estimate.estimate,
    tests=dict.fromkeys(("reset", "breuschPagan", "white", "jarqueBera"), _diagnostic),
    refused={"hausman": _NEEDS_A_PANEL, "overid": _NO_INSTRUMENTS, "endogeneity": _NO_INSTRUMENTS},
    diagnose=diagnose.diagnose,
)
_FE = Estimator(
    models="fixed and random effects",
    ses=("classical", "cluster"),
    fit=lambda frame, spec, small_sample: panel.fitted(frame, spec).fit,
    estimate=lambda frame, spec, small_sample, **read: panel.estimate(frame, spec, **read),
    tests={
        "jarqueBera": lambda frame, spec, test, small_sample: panel.normality(frame, spec),
        "hausman": lambda frame, spec, test, small_sample: panel.hausman(frame, spec, time=test.get("time")),
    },
    refused={},
    diagnose=panel.diagnose,
)
_RE = _FE._replace(
    tests={"hausman": _FE.tests["hausman"]},
    refused={
        "jarqueBera": "Random effects tests rest on large-sample results, so its residuals need no normality test."
    },
)
_2SLS = Estimator(
    models="2SLS",
    ses=("classical", "HC1", "cluster"),
    fit=lambda frame, spec, small_sample: iv.fitted(frame, spec).fit,
    estimate=lambda frame, spec, small_sample, **read: iv.estimate(frame, spec, **read),
    tests={
        "overid": lambda frame, spec, test, small_sample: iv.overid(frame, spec),
        "endogeneity": lambda frame, spec, test, small_sample: iv.endogeneity(frame, spec),
    },
    refused={"hausman": _NEEDS_A_PANEL},
    diagnose=iv.diagnose,
)
ESTIMATORS = {"ols": _OLS, "fe": _FE, "re": _RE, "2sls": _2SLS}


def estimator_of(spec: ModelSpec) -> Estimator:
    return ESTIMATORS[spec["estimator"]["kind"]]
