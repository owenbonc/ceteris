"""Clean (5.2): the block pipeline and the data health check. Owned by agent A."""

import pandas as pd

from .contracts import CleanBlock, HealthReport


def apply_pipeline(frame: pd.DataFrame, blocks: list[CleanBlock]) -> tuple[pd.DataFrame, list[str]]:
    """Applies the enabled blocks in order to a copy, keeping the index (original row positions).

    Returns the cleaned frame and plain-English warnings, such as a filter on the outcome being selection.
    Never mutates the frame it is given: the engine caches it.
    """
    raise NotImplementedError("apply_pipeline")


def health_check(frame: pd.DataFrame) -> HealthReport:
    """Missing values per column, likely missing codes, duplicate rows and constant columns; validity only (rule 4)."""
    raise NotImplementedError("health_check")
