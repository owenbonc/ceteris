"""Clean (5.2): the block pipeline and the data health check."""

import operator
from collections.abc import Callable
from typing import Any

import numpy as np
import pandas as pd

from . import EngineError
from .contracts import BlockEffect, CleanBlock, HealthReport
from .io import cell

# Text that often stands for a missing value, compared after trimming and lower-casing.
_MISSING_TEXT = {"", "na", "n/a", "#n/a", "none", "null", "nan", ".", "missing"}
# Numbers often used as missing codes: 9, 99, ... 999999 and their negatives.
_CODES = [sign * (10**digits - 1) for digits in range(1, 7) for sign in (1, -1)]
_OPS: dict[str, Callable[[Any, Any], Any]] = {
    "==": operator.eq,
    "!=": operator.ne,
    "<": operator.lt,
    "<=": operator.le,
    ">": operator.gt,
    ">=": operator.ge,
}


def apply_pipeline(frame: pd.DataFrame, blocks: list[CleanBlock]) -> tuple[pd.DataFrame, list[BlockEffect]]:
    """Applies the enabled blocks in order, keeping the index (original row positions).

    Returns the cleaned frame and each enabled block's effect: the rows it dropped and the values it changed.
    Never mutates the frame it is given: the engine caches it.
    """
    effects: list[BlockEffect] = []
    for block in blocks:
        if not block["enabled"]:
            continue
        before = len(frame)
        frame, changed = _BLOCKS[block["kind"]](frame, block["params"])
        effects.append({"block": block["id"], "dropped": before - len(frame), "changed": changed})
    return frame, effects


def _drop_missing(frame: pd.DataFrame, params: dict[str, Any]) -> tuple[pd.DataFrame, int]:
    return frame.dropna(subset=[column(frame, name).name for name in params["columns"]]), 0


def _filter(frame: pd.DataFrame, params: dict[str, Any]) -> tuple[pd.DataFrame, int]:
    values, value = column(frame, params["column"]), params["value"]
    numeric = pd.api.types.is_numeric_dtype(values)
    if numeric == isinstance(value, str):
        holds = "numbers" if numeric else "text"
        raise EngineError("bad-request", f"The filter compares {values.name}, which holds {holds}, with {value!r}.")
    # A missing value meets no condition, so the filter keeps only rows known to meet it.
    return frame[_OPS[params["op"]](values, value) & values.notna()], 0


def _mark_missing(frame: pd.DataFrame, params: dict[str, Any]) -> tuple[pd.DataFrame, int]:
    marked, changed = {}, 0
    for name in params["columns"]:
        values = column(frame, name)
        hit = values.isin(params["values"])
        changed += int(hit.sum())
        marked[name] = _numbers_if_all(values.mask(hit))
    return frame.assign(**marked), changed


def _numbers_if_all(values: pd.Series) -> pd.Series:
    """A text column holding only numbers once its missing codes are gone (such as "NA" among numbers) is numeric."""
    if pd.api.types.is_numeric_dtype(values) or pd.api.types.is_datetime64_any_dtype(values):
        return values
    numbers = pd.to_numeric(values, errors="coerce")
    return numbers if numbers.notna().sum() == values.notna().sum() else values


def _drop_duplicates(frame: pd.DataFrame, _: dict[str, Any]) -> tuple[pd.DataFrame, int]:
    return frame[~frame.duplicated()], 0


def _rename(frame: pd.DataFrame, params: dict[str, Any]) -> tuple[pd.DataFrame, int]:
    old, new = column(frame, params["from"]).name, params["to"]
    if new != old and new in frame.columns:
        raise EngineError("bad-request", f"There is already a column called {new}.")
    return frame.rename(columns={old: new}), 0


_BLOCKS: dict[str, Callable[[pd.DataFrame, dict[str, Any]], tuple[pd.DataFrame, int]]] = {
    "dropMissing": _drop_missing,
    "filter": _filter,
    "markMissing": _mark_missing,
    "dropDuplicates": _drop_duplicates,
    "rename": _rename,
}


def column(frame: pd.DataFrame, name: str) -> pd.Series:
    """A column a block, recipe or summary names, refused in plain English when the data doesn't have it."""
    if name not in frame.columns:
        raise EngineError("bad-request", f"The data has no column called {name}.")
    return frame[name]


def health_check(frame: pd.DataFrame) -> HealthReport:
    """Missing values per column, likely missing codes, duplicate rows and constant columns; validity only (rule 4)."""
    missing = frame.isna().sum()
    return {
        "missing": [{"column": name, "count": int(count)} for name, count in missing.items() if count],
        "codes": [code for name in frame.columns for code in _likely_codes(frame[name])],
        "duplicates": int(frame.duplicated().sum()),
        "constant": [name for name in frame.columns if frame[name].nunique() <= 1],
    }


def _likely_codes(values: pd.Series) -> list[dict[str, Any]]:
    if pd.api.types.is_datetime64_any_dtype(values):
        return []
    counts = values.value_counts()
    if pd.api.types.is_numeric_dtype(values):
        found = [code for code in _CODES if code in counts.index and _stands_out(counts, code)]
    else:
        found = [value for value in counts.index if isinstance(value, str) and value.strip().lower() in _MISSING_TEXT]
    return [{"column": values.name, "value": cell(value), "count": int(counts[value])} for value in found]


def _stands_out(counts: pd.Series, code: int) -> bool:
    """A code on at least 2 rows and 5 times the median count of the 5 nearest whole numbers either side of it.

    Whole numbers only, because measured data heap on them (a wage of exactly 9.00) as much as a code does.
    """
    values = counts.index.to_numpy(dtype=float)
    whole = counts[(values == np.round(values)) & (values != code)].sort_index()
    near = pd.concat([whole[whole.index < code].tail(5), whole[whole.index > code].head(5)])
    return bool(counts[code] >= max(2, 5 * (near.median() if len(near) else 0)))
