"""What Read values may show and send (P3.8): the guard for rule 1, with its thresholds on rows and values."""

from typing import Any

import pandas as pd

from .clean import column, renamed
from .contracts import CleanBlock, ColumnValues
from .io import cell

# A count under this describes a few people's rows.
_MIN_ROWS = 10
_MOST_VALUES = 500


def column_values(
    loaded: pd.DataFrame, frame: pd.DataFrame, blocks: list[CleanBlock], columns: list[str]
) -> ColumnValues:
    """The different values in frame, what blocks make of the loaded data, of each column, by its loaded name."""
    return {
        "columns": [{"column": name, **_listed(frame[renamed(column(loaded, name).name, blocks)])} for name in columns]
    }


def _listed(values: pd.Series) -> dict[str, Any]:
    counts = values.value_counts()
    if len(counts) > _MOST_VALUES:
        return {"leftOut": f"more than {_MOST_VALUES} different values"}
    # Equally common values go by value, since value_counts leaves them in row order, and so do all those under the
    # minimum, whose order would otherwise rank the counts not given.
    told = counts.where(counts >= _MIN_ROWS, 0).sort_index().sort_values(ascending=False, kind="stable")
    return {
        "values": [
            {"value": cell(value), "count": int(count) if count else f"fewer than {_MIN_ROWS}"}
            for value, count in told.items()
        ]
    }
