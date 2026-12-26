"""What an ask of Claude may carry about the data (P3.2): the guard for rule 1, with every threshold on rows."""

import math
import re
from typing import Any

import pandas as pd

from .clean import _MISSING_TEXT, column, health_check, renamed
from .contracts import AgentSummary, CleanBlock
from .io import cell, inferred_kind, iso_dates

# Anything held by fewer rows may stand for one person's.
_MIN_ROWS = 10
_MIN_VALUES_FOR_MEAN = 3
_MOST_LABELS = 50
_MONTH = (
    "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?"
    "|nov(?:ember)?|dec(?:ember)?"
)
# The dates iso_dates doesn't read: 05jan2020, a time with am or pm, and Stata's periods, such as 1990q1.
_WRITTEN_DATE = re.compile(
    rf"[\W\d_]*(?:{_MONTH})[\W\d_]*(?:[ap]m)?|[\W\d_]*\d:\d\d[\W\d_]*[ap]m|\d{{4}}[\W_]?[qmwh]\d{{1,2}}",
    re.IGNORECASE,
)
# What pandas adds to a name the file repeats.
_REPEAT = re.compile(r"\.\d+$")


def agent_summary(
    loaded: pd.DataFrame, frame: pd.DataFrame, blocks: list[CleanBlock], columns: list[dict[str, str]], level: str
) -> AgentSummary:
    """loaded: the data as loaded, which the findings read; frame: what blocks make of it, which the columns read.
    columns: {column, kind}, each by its loaded name with the type the project holds."""
    headerless = _headerless(loaded)
    result: AgentSummary = {"level": level, "columns": []}
    for asked in columns:
        name = asked["column"]
        place = loaded.columns.get_loc(column(loaded, name).name) + 1
        current = renamed(name, blocks)
        is_data = _reads_as_data(current) or (headerless and current in loaded.columns)
        about = {"column": name, "name": f"column {place}" if is_data else current}
        if asked["kind"] in ("categorical", "text", "binary"):
            about["labels"] = _labels(frame[current])
        if level == "summaries":
            about |= _numbers(frame[current], asked["kind"])
        result["columns"].append(about)
    if level == "summaries":
        result |= _findings(loaded, {asked["column"] for asked in columns})
    return result


def _headerless(loaded: pd.DataFrame) -> bool:
    """Whether the file's first row of values became its names: every column of numbers or dates is named by a number or
    a date, or by a missing value, which tells nothing."""
    names = [
        name
        for name in loaded.columns
        if loaded[name].notna().any()
        and inferred_kind(loaded[name]) in ("numeric", "binary", "date")
        and not name.startswith("Unnamed: ")
        and _REPEAT.sub("", name).strip().lower() not in _MISSING_TEXT
    ]
    return bool(names) and all(map(_reads_as_data, names))


def _reads_as_data(name: str) -> bool:
    """Whether a name reads as a number or a date: it holds a digit and either no letter at all or only those of an
    exponent, a month or a time."""
    return any(
        any(c.isdigit() for c in text)
        and (
            not any(c.isalpha() for c in text)
            or _is_number(text)
            or not pd.isna(iso_dates(text))
            or _WRITTEN_DATE.fullmatch(text) is not None
        )
        for text in (name.strip(), _REPEAT.sub("", name.strip()))
    )


def _is_number(text: str) -> bool:
    try:
        float(text)
    except ValueError:
        return False
    return True


def _labels(values: pd.Series) -> list[Any]:
    # Equally common ones by value: value_counts leaves them in row order.
    counts = values.value_counts().sort_index().sort_values(ascending=False, kind="stable")
    return [cell(value) for value in counts.index[counts >= _MIN_ROWS][:_MOST_LABELS]]


def _numbers(values: pd.Series, kind: str) -> dict[str, Any]:
    present, missing = int(values.count()), int(values.isna().sum())
    if present == 0:
        return {"missing": "all", "distinct": 0}
    # Said even where none is missing: a count of so few rows' values would describe them.
    if present < _MIN_ROWS:
        return {"missing": "all but fewer than 10 rows"}
    share = "none" if missing == 0 else "fewer than 10 rows" if missing < _MIN_ROWS else _percent(missing, len(values))
    distinct = values.nunique()
    about: dict[str, Any] = {"missing": share, "distinct": distinct}
    if kind in ("numeric", "log") and pd.api.types.is_numeric_dtype(values) and distinct >= _MIN_VALUES_FOR_MEAN:
        mean, sd = float(values.mean()), float(values.std())
        # An infinity among the values leaves neither.
        if math.isfinite(mean) and math.isfinite(sd):
            about |= {"mean": float(f"{mean:.3g}"), "sd": float(f"{sd:.3g}")}
    return about


def _findings(loaded: pd.DataFrame, asked: set[str]) -> dict[str, Any]:
    report = health_check(loaded, [])
    repeated = report["duplicates"]["count"]
    return {
        "codes": [
            {"column": code["column"], "value": code["value"], "share": _percent(code["count"], len(loaded))}
            for code in report["codes"]
            if code["count"] >= _MIN_ROWS and code["column"] in asked
        ],
        "duplicates": {"rows": repeated, "identifier": _has_identifier(loaded)} if repeated >= _MIN_ROWS else None,
    }


def _has_identifier(loaded: pd.DataFrame) -> bool:
    """Whether some column holds a different value on every row once each set of duplicates is counted once. One with
    a missing value doesn't: it can't tell that row from another."""
    records = loaded.drop_duplicates()
    return any(records[name].notna().all() and records[name].is_unique for name in records.columns)


def _percent(count: int, rows: int) -> int:
    return round(100 * count / rows)
