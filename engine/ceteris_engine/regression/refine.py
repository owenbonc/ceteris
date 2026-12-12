"""Specification and hypothesis tests (5.5, 5.7) and the interpretation helpers. Owned by agent B."""

import pandas as pd

from ..contracts import HelperRequest, HelperResult, ModelSpec, TermRecipe, TestRequest, TestResult


def restriction_test(frame: pd.DataFrame, spec: ModelSpec, test: TestRequest, *, small_sample: bool) -> TestResult:
    """A joint Wald F, a t test of a linear combination (with the one-sided p in test's direction) or several
    restrictions together, under spec's SE type with the classical version beside it and HC3 when small_sample."""
    raise NotImplementedError("restriction_test")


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
    raise NotImplementedError("nested_test")


def helper(
    frame: pd.DataFrame, spec: ModelSpec, request: HelperRequest, *, recipes: list[TermRecipe], small_sample: bool
) -> HelperResult:
    """Log readings, a quadratic's marginal effect and turning point (delta method), or an interaction's effect at
    values, each with its SE and confidence interval under spec's SE type. recipes tell which terms are logs."""
    raise NotImplementedError("helper")
