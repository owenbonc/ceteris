"""Panel data (P2.2): fixed and random effects, the tests and plots on their models, the Hausman test, and what a
dataset's panel is. A spec's estimator names the unit column; its SEs are classical or clustered by that column."""

import pandas as pd

from .. import EngineError
from ..contracts import (
    CleanBlock,
    ColumnRecipe,
    DiagnoseResult,
    EstimateResult,
    HelperRequest,
    HelperResult,
    ModelSpec,
    Panel,
    PanelShape,
    Table,
    TermRecipe,
    TestRequest,
    TestResult,
)


def _not_implemented(what: str) -> EngineError:
    return EngineError("notImplemented", f"The engine doesn't compute {what} yet.")


def estimate(
    frame: pd.DataFrame,
    spec: ModelSpec,
    *,
    focus: str,
    recipes: list[TermRecipe],
    columns: dict[str, ColumnRecipe],
) -> EstimateResult:
    """Fixed effects (the within estimator) or random effects (GLS as Stata's xtreg, re) of spec's outcome on its
    regressors, by spec's estimator. Rows missing the unit are left out and counted in rowsLost.

    The result carries estimator, panel (units, rowsPerUnit, singletons and unitShare; absorbed for fe; the three
    R-squareds in panel's r2 for re), r2 (within for fe, overall for re), no adjR2, and no const among an fe model's
    coefs. No hc3 column: rule 10 gives it to OLS alone, so a conclusion follows spec's SE type and is never
    borderline. focus, recipes and columns: as estimate.estimate reads them.
    Raises EngineError("bad-request") naming each regressor that never changes within a unit (fe), and
    EngineError("collinear", terms=[...]) for one the unit effects make collinear.
    """
    raise _not_implemented("fixed or random effects")


def run_test(frame: pd.DataFrame, spec: ModelSpec, test: TestRequest, *, smaller: pd.DataFrame | None) -> TestResult:
    """A joint, linear, restrictions, nested or diagnostic test on a fixed or random effects model, shaped as refine's
    and diagnose's are, without hc3. smaller: the frame of a nested test's other run, whose spec is in
    test["against"] and has spec's estimator; None for every other kind.
    Raises EngineError("bad-request") for a diagnostic P2.2 gives these models no card for."""
    raise _not_implemented("tests on a fixed or random effects model")


def hausman(frame: pd.DataFrame, spec: ModelSpec, *, time: str | None) -> TestResult:
    """Whether the fixed and random effects estimates differ, on either one's spec. statistic, df (two numbers) and p:
    the robust test, a Wald F under SEs clustered by unit of the regressors' unit averages added to the random effects
    model; textbook: {statistic, df, p} of the chi-squared on the classical estimates, or {unavailable: why}.
    Raises EngineError("bad-request") when there is no coefficient to compare."""
    raise _not_implemented("the Hausman test")


def helper(
    frame: pd.DataFrame,
    spec: ModelSpec,
    request: HelperRequest,
    *,
    recipes: list[TermRecipe],
    columns: dict[str, ColumnRecipe],
) -> HelperResult:
    """refine.helper's readings on a fixed or random effects model, without hc3."""
    raise _not_implemented("readings of a fixed or random effects model")


def diagnose(frame: pd.DataFrame, spec: ModelSpec) -> DiagnoseResult:
    """Fitted values, residuals with their skewness and kurtosis, Q-Q points, VIFs and the most correlated pairs, on
    the transformed model; no leverage, cooks, studentized or influential."""
    raise _not_implemented("the diagnostics of a fixed or random effects model")


def suggest_panel(table: Table) -> Panel | None:
    """The first pair of table's columns, in column order, that together identify every row as P2.2 describes: the one
    with more distinct values as unit, the other as time; None when no pair does. Compares columns only (rule 4)."""
    raise _not_implemented("a panel suggestion")


def panel_shape(frame: pd.DataFrame, declared: Panel) -> PanelShape:
    """What the cleaned frame's panel is, declared in the frame's names: {units, rowsPerUnit: [fewest, average, most],
    noUnit, periods}, rowsPerUnit [0, 0, 0] when no row has a unit; periods is None without a time column, otherwise
    {count, balanced, repeats, noTime}. noUnit, repeats and noTime are {count, rows}, rows the first 100 positions."""
    raise _not_implemented("a panel's shape")


def repeated_rows(frame: pd.DataFrame, blocks: list[CleanBlock], declared: Panel) -> dict:
    """The health check's repeats: {count, rows, handled}, the rows of the data as loaded that share a unit and period
    with another, declared in loaded names with a time column. handled: after blocks no row does."""
    raise _not_implemented("rows that repeat a unit and period")


def constant_within(frame: pd.DataFrame, names: list[str], unit: str) -> dict[str, bool]:
    """For each named column, whether it never changes within a unit."""
    raise _not_implemented("which columns never change within a unit")
