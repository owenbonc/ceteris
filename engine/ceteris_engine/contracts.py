"""Python names for the shapes in packages/contracts/src (model.ts and engine.ts), which define them.

Payloads arrive as plain dicts parsed from JSON; results go back the same way, as JSON-safe values (no NaN: use None
where the contract allows null, and leave optional fields out rather than sending null).
"""

from typing import Any, Literal, NamedTuple

import pandas as pd

type FileFormat = Literal["csv", "xlsx", "xls", "dta"]
type SampleName = Literal[
    "wage1", "wage2", "gpa1", "hprice1", "ceosal1", "401ksubs", "wagepan", "crime4", "mroz", "card"
]
type ColumnKind = Literal["numeric", "log", "binary", "categorical", "text", "date"]
type DiagnosticTest = Literal["reset", "breuschPagan", "white", "jarqueBera"]

type CleanBlock = dict[str, Any]
type TermRecipe = dict[str, Any]
type ModelSpec = dict[str, Any]
type TestRequest = dict[str, Any]
type HelperRequest = dict[str, Any]
type Project = dict[str, Any]
type ColumnRef = dict[str, Any]  # {name, kind}

type ColumnMeta = dict[str, Any]  # {name, kind, recipe? (a log recipe exactly when kind is "log"), description?}
# {kind, inputs, params}: what a column is built from (5.1), its inputs in the frame's or the loaded file's names.
type ColumnRecipe = dict[str, Any]
type BuiltColumn = dict[str, Any]  # {name, inputs}: a recipe a loaded column has or had, under the frame's names
# {built, releasable}: the frame's other columns built from the focus row by row after the releases, and those only
# the releasable rule hides (5.1)
type BuiltFromFocusResult = dict[str, Any]
# {csv, firstRow, textAbove, renamed, textNumbers, keptText, suggested}: what reading the file decided (5.1), by loaded
# names. csv: {separator, encoding}, None for any other format
type Reading = dict[str, Any]
type BlockEffect = dict[str, Any]  # {block, dropped, changed, kept}
type HealthReport = dict[str, Any]
type Panel = dict[str, Any]  # {unit, time}, time None when no column names the period (P2.2)
type PanelShape = dict[str, Any]
type FixedEffectsTerms = dict[str, Any]  # {neverChange, collinear: [{terms, leaveOut}]}, leaveOut None: no one choice
type RowsResult = dict[str, Any]
type SummaryResult = dict[str, Any]
# coefs: [{term, estimate, se, t, p, ci, ownSignificant, classicalSe, hc3?: {se, t, p, ci}, conclusion}]. Where the data
# can't give an SE (section 8), {unavailable} replaces classicalSe or hc3, and unavailable replaces the model's own se,
# t, p, ci and ownSignificant; without the model's or a present hc3's there is no conclusion ({significant, borderline},
# rule 10)
# binary: [regressor or variable the mde's or an average's at holds]; gap?: {term, of, at} (5.7); clusterBy and
# clusters, how many the rows fall in (P2.2): on every result under clustered SEs and no other
# mde: {value, unit, se, at?: {variable: mean}, percentTooLarge?} or {unavailable} (5.5)
# f: {stat, p, df, robust, classical?, hc3?} or {kind, unavailable}, as may be its classical and hc3; panel:
# on every fe and re result and no other
# firstStage: {coefs, f, partialR2, weak?} and reducedForm: {coefs, f}, on every 2sls result and no other, f being
# {stat, p, df, classical} or {kind, unavailable}, and weak there exactly with an f (P2.3)
type EstimateResult = dict[str, Any]
# conclusion: {significant, borderline}, the verdict at 5 percent (rule 10); textbook: on every hausman result and no
# other, {statistic, df, p} or {unavailable}; identifyingUnits: on every result under clustered SEs and no other, how
# many units identify the test's 0/1 terms, or None when it has none (P2.2)
type TestResult = dict[str, Any]
# Every reading: {estimate, se, ci, hc3?: {se, ci}}, with unavailable in place of an se and ci the data can't give. A
# combination of coefficients has t and p beside each se, and ownSignificant and a conclusion as a coefficient does. A
# quadratic with no turning point has {unavailable} in its place, and no sharePast (5.5)
type HelperResult = dict[str, Any]
type DiagnoseResult = dict[str, Any]


class Table(NamedTuple):
    """A dataset as read: its index is each row's position in the original file, which Clean never changes."""

    frame: pd.DataFrame
    # Column name to plain-English description, from a .dta file's variable labels or a sample's notes.
    descriptions: dict[str, str]
    reading: Reading
