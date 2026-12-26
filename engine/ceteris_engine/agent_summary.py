"""What an ask of Claude may carry about the data (P3.2): the guard for rule 1, with every threshold on rows."""

import math
import re
from typing import Any

import numpy as np
import pandas as pd

from .clean import _MISSING_TEXT, BOOLS, column, health_check, meant, renamed
from .contracts import AgentSummary, CleanBlock
from .io import cell, dates_of, iso_dates

# Anything held by fewer rows may stand for one person's.
_MIN_ROWS = 10
_MIN_VALUES_FOR_MEAN = 3
_MOST_LABELS = 50
_MONTH = re.compile(
    "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?"
    "|nov(?:ember)?|dec(?:ember)?"
)
_WEEKDAY_OR_ORDINAL = re.compile("(?:mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)(?:day)?|st|nd|rd|th|of")
_CLOCK_WORD = re.compile("t|z|am|pm|a|p|m|utc|gmt|[ecmp][sd]t|[cew]es?t|bst|ist|jst")
_WORDS = re.compile(r"[^\W\d_]+")
_CLOCK = re.compile(r"\d:\d\d")
_DAY_IN_NUMBERS = re.compile(r"\d\W\d+\W\d")
# Stata's periods and quarters, by example: 1990q1, 1990m12d3 and Q1 1990.
_PERIOD = re.compile(r"\d{4}[\W_]?[qmwh]\d{1,2}(?:d\d{1,2})?|(?:q[1-4]|[1-4]q|h[12])[\W_]*\d{4}", re.IGNORECASE)
_CURRENCY = "(?:usd|eur|gbp|jpy|cny|inr|cad|aud|chf)"
# Numbers with a currency or a unit, by example: 1200 USD, GBP 1,200, $1.2m and 70 kg.
_WRITTEN_NUMBER = re.compile(
    rf"[\W\d]*\d\s*(?:{_CURRENCY}|kg|mg|lbs?|oz|km|cm|mm|ml)\W*|{_CURRENCY}\s[\W\d]*|\W*[$£€¥][\W\d]*(?:k|m|mn|bn)",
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
    """Whether the file's first row of values became its names: a column holds its own name as a value, or every column
    of numbers or dates has a name that reads as data, passing over a missing word and pandas' name for a blank."""
    if any(_holds_its_name(loaded, name) for name in loaded.columns):
        return True
    names = [
        name for name in loaded.columns if not name.startswith("Unnamed: ") and not _is_missing(_REPEAT.sub("", name))
    ]
    # Names first: a column's values take longer to read.
    data, own = [name for name in names if _reads_as_data(name)], [name for name in names if not _reads_as_data(name)]
    return any(_holds_numbers_or_dates(loaded[name]) for name in data) and not any(
        _holds_numbers_or_dates(loaded[name]) for name in own
    )


def _holds_its_name(loaded: pd.DataFrame, name: str) -> bool:
    values = loaded[name]
    # pandas numbers only a name that is there without the number.
    written = {name, _REPEAT.sub("", name)}.intersection(loaded.columns)
    return any((values == meant(values, text)).any() for text in written)


def _holds_numbers_or_dates(values: pd.Series) -> bool:
    """Whether a column's values, missing words aside, all read as data, whatever type it loaded as."""
    distinct = values.dropna().unique()
    if pd.api.types.is_numeric_dtype(values) or pd.api.types.is_datetime64_any_dtype(values):
        return len(distinct) > 0
    present = pd.Series([value for value in distinct if not _is_missing(value)], dtype="str")
    # dates_of reads a whole column of dates at once; one by one, 100,000 take over 10 seconds.
    return len(present) > 0 and (dates_of(present) is not None or all(map(_reads_as_data, present)))


def _is_missing(text: str) -> bool:
    return text.strip().lower() in _MISSING_TEXT


def _reads_as_data(name: str) -> bool:
    """Whether a name or a value reads as a number, a date or a true-or-false value; text with a digit and no letter
    does too, such as 1,250 or 18-24."""
    return any(
        text in BOOLS or _is_number(text) or _is_written_number_or_date(text)
        for text in (name.strip(), _REPEAT.sub("", name.strip()))
    )


def _is_written_number_or_date(text: str) -> bool:
    return any(c.isdigit() for c in text) and (
        not any(c.isalpha() for c in text)
        or _is_written_date(text)
        or _WRITTEN_NUMBER.fullmatch(text) is not None
        or not pd.isna(iso_dates(text))
    )


def _is_written_date(text: str) -> bool:
    """Whether text with a digit is a date or a time of day iso_dates doesn't read, such as 5th January 2020,
    Mon 05/01/2020 or 10:00 UTC: it holds no word but a date's, or a time's beside a time."""
    words = _WORDS.findall(text.lower())
    clock = _CLOCK.search(text)
    if clock:
        words = [word for word in words if not _CLOCK_WORD.fullmatch(word)]
    rest = [word for word in words if not _MONTH.fullmatch(word)]
    dated = clock or len(rest) < len(words) or _DAY_IN_NUMBERS.search(text)
    return bool(dated and all(map(_WEEKDAY_OR_ORDINAL.fullmatch, rest))) or _PERIOD.fullmatch(text) is not None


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
        # In double precision: a .dta file's single-precision column can overflow its own.
        exact = values.dropna().astype(float)
        mean, sd = float(exact.mean()), float(exact.std())
        # An infinity among the values leaves neither.
        if math.isfinite(mean) and math.isfinite(sd) and not _few_carry(exact):
            about |= {"mean": float(f"{mean:.3g}"), "sd": float(f"{sd:.3g}")}
    return about


def _few_carry(values: pd.Series) -> bool:
    """Whether fewer than _MIN_ROWS rows hold more than half of what the values add up to by size, or of their squared
    distances from the mean, so that the mean or the standard deviation would describe those rows."""
    return _most_in_few(values.abs()) or _most_in_few((values - values.mean()) ** 2)


def _most_in_few(amounts: pd.Series) -> bool:
    amounts = np.sort(amounts)
    return bool(amounts[-(_MIN_ROWS - 1) :].sum() > amounts.sum() / 2)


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
