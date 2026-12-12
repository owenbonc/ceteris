"""Summary (5.3). Owned by agent A."""

import pandas as pd

from .contracts import ColumnRef, SummaryResult


def summarize(
    frame: pd.DataFrame, columns: list[ColumnRef], correlate: list[str], scatter: list[tuple[str, str]]
) -> SummaryResult:
    """Statistics and a histogram or frequency table per column (by the kind the user gave it), the correlation
    table of the correlate columns, and the points of each scatter pair."""
    raise NotImplementedError("summarize")
