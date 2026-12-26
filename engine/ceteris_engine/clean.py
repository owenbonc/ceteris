"""Clean (5.2): the block pipeline and the data health check."""

import operator
import re
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

import numpy as np
import pandas as pd

from . import EngineError
from .contracts import BlockEffect, CleanBlock, HealthReport
from .io import EXACT, as_text, cell, dates_of, iso_dates

_MISSING_TEXT = {"", "na", "n/a", "#n/a", "none", "null", "nan", ".", "?", "-", "missing"}
LONG_WHOLE = re.compile(r"-?\d{16,40}")
_MISSING_CODES = [sign * (10**digits - 1) for digits in range(1, 7) for sign in (1, -1)]
_CODE_MIN_ROWS = 2
_CODE_TIMES_NEIGHBOURS = 5
_NEIGHBOURS_EACH_SIDE = 5
# A finding's rows sent for the card beside the list; its count says how many more there are.
_ROWS_SHOWN = 100
BOOLS = {word: int(word.lower() == "true") for word in ("True", "TRUE", "true", "False", "FALSE", "false")}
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

    Returns the cleaned frame and each enabled block's effect: the rows it dropped, the values it changed and the rows
    left after it.
    Never mutates the frame it is given: the engine caches it.
    """
    effects: list[BlockEffect] = []
    for block in blocks:
        if not block["enabled"]:
            continue
        before = len(frame)
        frame, changed = _BLOCKS[block["kind"]](frame, block["params"])
        effects.append({"block": block["id"], "dropped": before - len(frame), "changed": changed, "kept": len(frame)})
    return frame, effects


def _drop_missing(frame: pd.DataFrame, params: dict[str, Any]) -> tuple[pd.DataFrame, int]:
    return frame.dropna(subset=[column(frame, name).name for name in params["columns"]]), 0


def _filter(frame: pd.DataFrame, params: dict[str, Any]) -> tuple[pd.DataFrame, int]:
    op = params["op"]
    values, value = comparable(column(frame, params["column"]), params["value"])
    numeric = pd.api.types.is_numeric_dtype(values)
    if pd.api.types.is_datetime64_any_dtype(values):
        if pd.isna(value):
            message = (
                f"The filter compares {values.name}, which holds dates, with {params['value']!r}. Write the date as "
                "year-month-day, such as 2020-01-31."
            )
            raise EngineError("bad-request", message)
    elif numeric == isinstance(value, str):
        holds = "numbers" if numeric else "text"
        raise EngineError("bad-request", f"The filter compares {values.name}, which holds {holds}, with {value!r}.")
    elif not numeric and op not in ("==", "!="):
        message = (
            f"The filter puts {values.name} in order, but it holds text, where 10 comes before 9. Mark what isn't a "
            "number or a date in it as missing first, or compare with = or ≠."
        )
        raise EngineError("bad-request", message)
    # A missing value meets no condition, so the filter keeps only rows known to meet it.
    return frame[_OPS[op](values, value) & values.notna()], 0


def _mark_missing(frame: pd.DataFrame, params: dict[str, Any]) -> tuple[pd.DataFrame, int]:
    # Not assign: it can't take a column called self.
    frame, changed = frame.copy(), 0
    for name in params["columns"]:
        values = column(frame, name)
        frame[name] = without(values, params["values"])
        changed += int((frame[name].isna() & values.notna()).sum())
    return frame, changed


def without(values: pd.Series, codes: list[Any]) -> pd.Series:
    """The column with the codes missing; one of text left holding only numbers becomes a number column."""
    # One by one: isin turns a list of whole numbers and fractions into doubles, which merge long whole numbers.
    hit = pd.Series(False, index=values.index)
    for code in codes:
        hit |= values == held(values, code)
    return numbers_if_all(values.mask(hit))


def _recode(frame: pd.DataFrame, params: dict[str, Any]) -> tuple[pd.DataFrame, int]:
    values, given = column(frame, params["column"]), {}
    dates = pd.api.types.is_datetime64_any_dtype(values)
    fits = pd.Timestamp if dates else (int, float, np.floating) if pd.api.types.is_numeric_dtype(values) else str
    holds = "dates. Write the date as year-month-day, such as 2020-01-31." if dates else "numbers."
    for pair, (old, new) in zip(params["map"], exchanges(values, params["map"]), strict=True):
        if given.setdefault(old, new) != new:
            raise EngineError("bad-request", f"Recode values replaces {pair['from']!r} in {values.name} twice.")
        if not isinstance(new, fits) and (values == old).any():
            raise EngineError(
                "bad-request", f"Recode values can't put {pair['to']!r} into {values.name}, which holds {holds}"
            )
    result = recoded(values, params["map"])
    frame = frame.copy()
    frame[values.name] = numbers_if_all(result)
    return frame, int(((result != values) & values.notna()).sum())


def recoded(values: pd.Series, pairs: list[dict[str, Any]]) -> pd.Series:
    """The column with each pair's from replaced by its to, all at once: a value just put in is never replaced again."""
    result = values
    for old, new in exchanges(values, pairs):
        hit = values == old
        if not hit.any():
            continue
        if pd.api.types.is_integer_dtype(values):
            # Whole numbers stay whole, since doubles would merge long ones.
            room = np.iinfo(f"{values.dtype.kind}8")
            new = int(new) if float(new).is_integer() and room.min <= new <= room.max else float(new)
        # pandas refuses a number past the column's own type, or makes it infinite, so such a column takes doubles.
        result = (result.astype(float) if isinstance(new, float) else result).mask(hit, new)
    return result


def exchanges(values: pd.Series, pairs: list[dict[str, Any]]) -> list[tuple[Any, Any]]:
    """Each pair's from and to as the column holds them: a number put among text is its text."""
    if pd.api.types.is_numeric_dtype(values):
        return [(stored(values, pair["from"]), stored(values, pair["to"])) for pair in pairs]
    if pd.api.types.is_datetime64_any_dtype(values):
        return [(held(values, pair["from"]), held(values, pair["to"])) for pair in pairs]
    return [(pair["from"], as_text(pair["to"])) for pair in pairs]


def stored(values: pd.Series, value: Any) -> Any:
    """A value as a column of numbers stores it, where single precision rounds it; text when it isn't a number."""
    value = meant(values, value)
    if isinstance(value, str) or not pd.api.types.is_float_dtype(values):
        return value
    value = float(value)
    fits = np.isinf(value) or abs(value) <= float(np.finfo(values.dtype).max)
    return values.dtype.type(value) if fits else value


def numbers_if_all(values: pd.Series) -> pd.Series:
    if pd.api.types.is_numeric_dtype(values) or pd.api.types.is_datetime64_any_dtype(values):
        return values
    present = values.dropna()
    if present.isin(BOOLS).all():
        return values.map(BOOLS).astype(float)
    if pd.to_numeric(present, errors="coerce").isna().any():
        return values
    # to_numeric rounds the last digit of one value in ten; Python reads each as the file has it.
    return present.map(float).reindex(values.index)


def comparable(values: pd.Series, value: Any) -> tuple[pd.Series, Any]:
    """A column and a filter's value as the filter compares them: both as dates when the column holds only dates, with
    NaT for a value that isn't one."""
    dates = dates_of(values)
    if dates is None:
        return values, meant(values, value)
    return dates, iso_dates(value) if isinstance(value, str) else pd.NaT


def held(values: pd.Series, value: Any) -> Any:
    """A value from the app as the column holds it: an infinity, a date and a long whole number travel as text."""
    if not isinstance(value, str):
        return value
    if pd.api.types.is_datetime64_any_dtype(values):
        date = iso_dates(value)
        return value if pd.isna(date) else date.tz_localize(None)
    if pd.api.types.is_numeric_dtype(values):
        if LONG_WHOLE.fullmatch(value) and abs(int(value)) > EXACT:
            return int(value)
        if value in ("inf", "-inf"):
            return float(value)
    return value


def meant(values: pd.Series, value: Any) -> Any:
    """A filter's or a dummy group's value as the column holds it, and as a number when it was picked from text that
    Clean has since left as numbers."""
    value = held(values, value)
    if not isinstance(value, str) or not pd.api.types.is_numeric_dtype(values):
        return value
    if value in BOOLS and values.dropna().isin([0, 1]).all():
        return BOOLS[value]
    return value if pd.isna(pd.to_numeric(value, errors="coerce")) else float(value)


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
    "recode": _recode,
    "rename": _rename,
}


def renamed(column: str, blocks: list[CleanBlock]) -> str:
    """A loaded column's name after the pipeline's enabled Rename blocks, in order."""
    for block in blocks:
        if block["kind"] == "rename" and block["enabled"] and block["params"]["from"] == column:
            column = block["params"]["to"]
    return column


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


def health_check(frame: pd.DataFrame, blocks: list[CleanBlock]) -> HealthReport:
    """The data as loaded: missing values per column, likely missing codes, duplicate rows and constant columns, and
    the missing values the pipeline's blocks create. Each finding carries its rows and whether an enabled block handles
    it. Validity only, never relationships with the outcome (rule 4)."""
    done = _handled(frame, blocks)
    codes = [code for name in frame.columns for code in _likely_codes(frame[name])]
    return {
        "missing": [
            some_rows(frame.index[frame[name].isna()]) | {"column": name, "handled": name in done.dropped}
            for name in frame.columns
            if frame[name].isna().any()
        ],
        "codes": [code | {"handled": (code["column"], code["value"]) in done.marked} for code in codes],
        "duplicates": some_rows(frame.index[frame.duplicated()]) | {"handled": done.deduplicated},
        "constant": [name for name in frame.columns if frame[name].nunique() <= 1],
        "created": [
            some_rows(rows) | {"column": name, "handled": name in done.dropped_after_mark}
            for name, rows in done.created.items()
        ],
    }


def some_rows(index: pd.Index) -> dict[str, Any]:
    """How many rows, and the first of them by position in the original file."""
    return {"count": len(index), "rows": [int(position) for position in index[:_ROWS_SHOWN]]}


@dataclass
class _Done:
    dropped: set[str] = field(default_factory=set)
    marked: set[tuple[str, Any]] = field(default_factory=set)
    deduplicated: bool = False
    # The rows each column's values were marked missing on.
    created: dict[str, pd.Index] = field(default_factory=dict)
    dropped_after_mark: set[str] = field(default_factory=set)


def _handled(frame: pd.DataFrame, blocks: list[CleanBlock]) -> _Done:
    """What the enabled blocks do to the data as loaded, each column by its name as loaded."""
    loaded = {name: name for name in frame.columns}
    done = _Done()
    for block in blocks:
        if not block["enabled"]:
            continue
        params = block["params"]
        names = [loaded[name] for name in params.get("columns", [])]
        before = frame
        frame, _ = _BLOCKS[block["kind"]](frame, params)
        match block["kind"]:
            case "rename":
                loaded[params["to"]] = loaded.pop(params["from"])
            case "dropDuplicates":
                done.deduplicated = True
            case "dropMissing":
                done.dropped.update(names)
                done.dropped_after_mark.update(names)
            case "markMissing":
                for current, name in zip(params["columns"], names, strict=True):
                    done.marked.update((name, value) for value in params["values"])
                    made = frame.index[frame[current].isna() & before[current].notna()]
                    done.created[name] = done.created.get(name, pd.Index([], dtype=int)).union(made)
                    done.dropped_after_mark.discard(name)
    return done


def _likely_codes(values: pd.Series) -> list[dict[str, Any]]:
    if pd.api.types.is_datetime64_any_dtype(values):
        return []
    counts = values.value_counts()
    if pd.api.types.is_numeric_dtype(values):
        found = [code for code in _MISSING_CODES if code in counts.index and _stands_out(counts, code)]
        found += [infinity for infinity in (np.inf, -np.inf) if infinity in counts.index]
    else:
        found = [value for value in counts.index if isinstance(value, str) and value.strip().lower() in _MISSING_TEXT]
    return [
        some_rows(values.index[values == value])
        | {"column": values.name, "value": cell(value), "nearest": _nearest(values, value)}
        for value in found
    ]


def _nearest(values: pd.Series, code: Any) -> float | int | None:
    """The nearest other finite value to a numeric code: how far the code sits from the data; None for text or an
    infinity."""
    if isinstance(code, str) or np.isinf(code):
        return None
    others = values[np.isfinite(values) & (values != code)]
    return others.iloc[int((others - code).abs().to_numpy().argmin())].item() if len(others) else None


def _stands_out(counts: pd.Series, code: int) -> bool:
    values = counts.index.to_numpy(dtype=float)
    # Only whole numbers are neighbours: measured data heap on them (a wage of exactly 9.00) as much as a code does.
    whole = counts[(values == np.round(values)) & (values != code)].sort_index()
    near = pd.concat(
        [whole[whole.index < code].tail(_NEIGHBOURS_EACH_SIDE), whole[whole.index > code].head(_NEIGHBOURS_EACH_SIDE)]
    )
    typical = near.median() if len(near) else 0
    return bool(counts[code] >= max(_CODE_MIN_ROWS, _CODE_TIMES_NEIGHBOURS * typical))
