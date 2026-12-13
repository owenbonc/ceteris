"""Clean (5.2): the block pipeline and the data health check."""

import operator
from collections.abc import Callable
from typing import Any

import numpy as np
import pandas as pd

from . import EngineError
from .contracts import BlockEffect, CleanBlock, HealthReport
from .io import cell

_MISSING_TEXT = {"", "na", "n/a", "#n/a", "none", "null", "nan", ".", "?", "-", "missing"}
_MISSING_CODES = [sign * (10**digits - 1) for digits in range(1, 7) for sign in (1, -1)]
_CODE_MIN_ROWS = 2
_CODE_TIMES_NEIGHBOURS = 5
_NEIGHBOURS_EACH_SIDE = 5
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
    if pd.api.types.is_numeric_dtype(values) or pd.api.types.is_datetime64_any_dtype(values):
        return values
    parsed = pd.to_numeric(values, errors="coerce")
    return parsed if parsed.notna().sum() == values.notna().sum() else values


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


def numbers(frame: pd.DataFrame, name: str) -> pd.Series:
    """A numeric column as floats, refused in plain English when it holds text."""
    values = column(frame, name)
    if not pd.api.types.is_numeric_dtype(values):
        raise EngineError("bad-request", f"{name} holds text, so it can't be used as a number.")
    return values.astype(float)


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
        found = [code for code in _MISSING_CODES if code in counts.index and _stands_out(counts, code)]
    else:
        found = [value for value in counts.index if isinstance(value, str) and value.strip().lower() in _MISSING_TEXT]
    return [{"column": values.name, "value": cell(value), "count": int(counts[value])} for value in found]


def _stands_out(counts: pd.Series, code: int) -> bool:
    values = counts.index.to_numpy(dtype=float)
    # Only whole numbers are neighbours: measured data heap on them (a wage of exactly 9.00) as much as a code does.
    whole = counts[(values == np.round(values)) & (values != code)].sort_index()
    near = pd.concat(
        [whole[whole.index < code].tail(_NEIGHBOURS_EACH_SIDE), whole[whole.index > code].head(_NEIGHBOURS_EACH_SIDE)]
    )
    typical = near.median() if len(near) else 0
    return bool(counts[code] >= max(_CODE_MIN_ROWS, _CODE_TIMES_NEIGHBOURS * typical))
