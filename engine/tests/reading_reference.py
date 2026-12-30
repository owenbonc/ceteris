"""The app's reading rules (5.1) with a pass over the whole file or column for each: what test_reading.py holds the
engine to, value for value. It can't show a fault in a step it imports from the engine, or in pandas."""

import re
import warnings
from datetime import date, datetime, timedelta
from io import BytesIO
from typing import Any

import pandas as pd

from ceteris_engine import EngineError
from ceteris_engine.contracts import FileFormat, Table
from ceteris_engine.io import (
    _CALLED,
    _EMPTY,
    _LABELS,
    _LIKE_A_NUMBER,
    BOOLS,
    EXACT,
    MISSING_TEXT,
    PLAIN,
    TOO_LONG,
    Undecided,
    _read_dta,
    filled,
    named,
    numbers_in,
    opened,
    rows_above,
    separator_of,
    unify,
)

PADDED = re.compile(r"\s*[+-]?0[0-9]")


def read_file(data: bytes, fmt: FileFormat, name: str = "This file", first_row: int | None = None) -> Table:
    """Reads CSV, XLSX and XLS (python-calamine, first sheet), or .dta; only empty cells are missing (P0.3).

    first_row: the first data row the user set, None for the row under the first that isn't empty (5.1).
    Raises EngineError("unreadable-file") when the bytes aren't a readable file of that format, or it has no rows;
    name is the file's in that message.
    """
    descriptions: dict[str, str] = {}
    reading = {"csv": None, "firstRow": None, "renamed": [], "textNumbers": []}
    empty, header = _EMPTY[fmt]
    try:
        if fmt == "dta":
            frame, descriptions = _read_dta(data)
        else:
            frame, reading = (read_csv if fmt == "csv" else read_excel)(data, first_row)
        reading |= {"textAbove": [], "keptText": [], "suggested": []}
    except MemoryError:
        raise
    except pd.errors.EmptyDataError:
        # Only the rows above a row the user set can be empty while the file isn't.
        why = f"has no column names above row {first_row}" if first_row else "is empty"
        raise EngineError("unreadable-file", f"{empty} {why}.") from None
    except pd.errors.ParserWarning as error:
        message = (
            f"{empty}'s rows hold more values than its first line has names, so nothing shows which column has no "
            "name. Give every column a name, or delete the lines above the names if the file starts with a title, and "
            "load it again."
        )
        raise EngineError("unreadable-file", message) from error
    except Undecided as error:
        *others, last = (f"at its {_CALLED[mark]}" for mark in error.args if mark)
        which = f"{', '.join(others)} or {last}, and nothing shows which one separates its columns"
        if "" in error.args:
            which = f"{last} or hold a single column, and nothing shows which"
        message = (
            f"{name} could be split {which}. "
            "Put quotation marks around each name and value that holds one of them, or save the file as an Excel "
            "workbook, and load it again."
        )
        raise EngineError("unreadable-file", message) from error
    except Exception as error:  # any parser failure on the user's bytes means the file can't be read
        # pandas' C tokenizer reports running out of memory as an error of the file's.
        if isinstance(error, pd.errors.ParserError) and "out of memory" in str(error):
            raise MemoryError from error
        if longer := TOO_LONG.search(str(error)):
            message = (
                f"Row {int(longer[2]):,} of {name} splits into {longer[4]} values, more than any row above it, so "
                "nothing shows which column each belongs to. Look there for an extra separator, or one inside a value "
                "that has no quotes around it, and load the file again. Rows count as in a spreadsheet, "
                "the column names included."
            )
            raise EngineError("unreadable-file", message) from error
        label = _LABELS[fmt]
        raise EngineError(
            "unreadable-file", f"{name} can't be read as {label}. It may be damaged, or not {label} at all."
        ) from error
    if frame.columns.empty:
        raise EngineError("unreadable-file", f"{empty} is empty.")
    if frame.empty:
        why = f"has nothing on row {first_row} or below" if first_row else f"has {header} but no rows"
        raise EngineError("unreadable-file", f"{empty} {why}.")
    frame.columns = [str(name) for name in frame.columns]
    for name in frame.columns:
        frame[name] = unify(frame[name])
    if fmt != "dta":
        reading["textAbove"] = [name for name in frame.columns if _text_above(frame, name)]
    for name in frame.columns:
        if not _like_numbers(frame[name]):
            continue
        # As Clean leaves it once the text that stands for missing is marked so.
        marked = frame[name].mask(frame[name].str.strip().str.lower().isin(MISSING_TEXT))
        plain = marked.dropna().str.fullmatch(PLAIN).all()
        # A whole number past what a number column holds keeps a CSV's column text beside a fraction too.
        if why := why_text(marked) or ("longWhole" if fmt == "csv" and plain and not marked.hasnans else None):
            reading["keptText"].append({"column": name, "why": why})
        # Read as number takes no exponent.
        elif not plain and not marked.str.contains("e", case=False, na=False).any():
            reading["suggested"].append(name)
    return Table(frame, descriptions, reading)


def _text_above(frame: pd.DataFrame, name: str) -> bool:
    """Whether the first row that isn't empty holds text in the column and every other value is a number (5.1)."""
    if pd.api.types.is_numeric_dtype(frame[name]) or pd.api.types.is_datetime64_any_dtype(frame[name]):
        return False
    first = frame.notna().any(axis=1).idxmax()
    top, rest = frame[name][first], frame[name].drop(first).dropna()
    if pd.isna(top) or top.strip().lower() in MISSING_TEXT or _LIKE_A_NUMBER.fullmatch(top):
        return False
    # A few values settle most text columns at a fraction of the cost.
    parts = (rest.head(100), rest)
    return len(rest) > 0 and all(pd.to_numeric(part, errors="coerce").notna().all() for part in parts)


def _like_numbers(values: pd.Series) -> bool:
    """Whether a column is text whose every value looks like a number, leaving aside text that often stands for
    missing."""
    if pd.api.types.is_numeric_dtype(values) or pd.api.types.is_datetime64_any_dtype(values):
        return False
    distinct = pd.Series(values.dropna().unique()).astype("str")
    distinct = distinct[~distinct.str.strip().str.lower().isin(MISSING_TEXT)]
    # A few values settle most text columns at a fraction of the cost.
    if distinct.empty or not distinct.head(100).str.fullmatch(_LIKE_A_NUMBER).all():
        return False
    return distinct.str.fullmatch(_LIKE_A_NUMBER).all()


def read_csv(data: bytes, first_row: int | None = None) -> tuple[pd.DataFrame, dict[str, Any]]:
    def read(encoding: str) -> tuple[pd.DataFrame, dict[str, Any]]:
        separator, start = separator_of(data, encoding, first_row)
        _, rows, above = opened(data, encoding, separator, start)
        names, renamed = named(above)
        reading = {"firstRow": len(above) + 1, "renamed": renamed, "textNumbers": []}
        reading["csv"] = {"separator": separator, "encoding": encoding}
        if not any(map(filled, rows)):
            return pd.DataFrame(columns=names), reading

        def cells(**options: Any) -> Any:
            # pandas' default float parser rounds differently on x86, arm64 and wasm; round_trip is exact everywhere.
            # low_memory would type a long file's column piece by piece, reading an id as a number in one piece and
            # text in another; index_col would read values under the next column's name where rows are longer than the
            # names.
            stream, _, _ = opened(data, encoding, separator, start)
            return pd.read_csv(
                stream,
                sep=separator,
                header=None,
                names=names,
                index_col=False,
                keep_default_na=False,
                na_values=[""],
                float_precision="round_trip",
                low_memory=False,
                **options,
            )

        with warnings.catch_warnings():
            warnings.simplefilter("error", pd.errors.ParserWarning)
            try:
                frame = cells()
            except pd.errors.ParserError as error:
                # pandas counts the lines from the first data row, and the message names the file's own row.
                longer = TOO_LONG.search(str(error))
                if longer is None:
                    raise
                message = f"{longer[1]}{len(above) + int(longer[2])}{longer[3]}"
                raise pd.errors.ParserError(message) from error
            text = cells(dtype=str)
            for name in names:
                # A column of text can change how pandas reads the one after it, so each is read with no other typed.
                frame[name] = cells(dtype={other: str for other in names if other != name})[name]
                if why_text(text[name]):
                    frame[name] = text[name]
                elif pd.api.types.is_float_dtype(frame[name]) and text[name].str.fullmatch(r"\s*[+-]?[0-9]+\s*").all():
                    # pandas rounds a whole number of 2^63 or more with a space after it.
                    frame[name] = [int(value) for value in text[name]]
        return frame, reading

    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        return read("utf-16")
    try:
        return read("utf-8-sig")
    except UnicodeDecodeError:
        # Excel on Windows saves CSV in its own code page, which cp1252 reads.
        return read("cp1252")


def why_text(values: pd.Series) -> str | None:
    """Why a column of text that reads as numbers stays text (5.1): a value has a leading zero, or one of its whole
    numbers is past 2^53 beside a gap, or past the longest a number column holds."""
    present = [value.strip() for value in values.dropna()]
    if padded(values):
        return "leadingZero"
    if not present or not all(re.fullmatch("[+-]?[0-9]+", value) for value in present):
        return None
    whole = [int(value) for value in present]
    if values.hasnans:
        return "longWhole" if max(map(abs, whole)) > EXACT else None
    top = 2**63 if min(whole) < 0 else 2**64
    return None if min(whole) >= -(2**63) and max(whole) < top else "longWhole"


def padded(values: pd.Series) -> bool:
    return bool(values.dropna().str.match(PADDED).any())


def read_excel(data: bytes, first_row: int | None = None) -> tuple[pd.DataFrame, dict[str, Any]]:
    book = pd.ExcelFile(BytesIO(data), engine="calamine").book
    rows = [[excel_cell(cell) for cell in row] for row in book.get_sheet_by_index(0).to_python(skip_empty_area=False)]
    above = rows_above(rows, first_row)
    names, renamed = named(above)
    frame = pd.DataFrame(rows[len(above) :], columns=names, dtype=object)
    reading = {"csv": None, "firstRow": len(above) + 1, "renamed": renamed, "textNumbers": []}
    for name in names:
        values = frame[name] = frame[name].mask(frame[name] == "")
        present = values.dropna()
        kinds = set(present.map(type))
        text = present[present.map(lambda cell: isinstance(cell, str))]
        if kinds <= {int, float, bool}:
            present = present.astype(float)
            if not values.hasnans and (present == present.round()).all() and (present.abs() < 2**63).all():
                present = present.astype(int)
        elif kinds == {str} and text.isin(BOOLS).all():
            present = present.map(BOOLS)
        elif kinds <= {str, int, float} and text.str.fullmatch(PLAIN).all():
            if not why_text(values.map(str, na_action="ignore")):
                present = numbers_in(present, values.hasnans)
                reading["textNumbers"].append(name)
        else:
            present = present.infer_objects()
        frame[name] = present.reindex(values.index)
    return frame, reading


def excel_cell(value: Any) -> Any:
    """A whole number without its decimal point, a day as the date and time pandas holds, a length of time as text."""
    if isinstance(value, float) and value.is_integer():
        return int(value)
    if isinstance(value, date) and not isinstance(value, datetime):
        return datetime(value.year, value.month, value.day)
    if isinstance(value, timedelta):
        minutes, seconds = divmod(abs(value.total_seconds()), 60)
        sign = "-" if value.total_seconds() < 0 else ""
        return f"{sign}{int(minutes // 60):02}:{int(minutes % 60):02}:{int(seconds):02}"
    return value
