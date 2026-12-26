"""Reading datasets (5.1), comparing their rows (5.4) and paging the data grid."""

import csv
import json
import math
import re
import warnings
from collections.abc import Iterator
from datetime import date, datetime, timedelta
from io import BytesIO, TextIOWrapper
from itertools import product
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

from . import EngineError
from .contracts import ColumnKind, ColumnMeta, ColumnRecipe, FileFormat, RowsResult, SampleName, Table

SAMPLES = Path(__file__).parent / "samples"
_LABELS = {"csv": "a CSV file", "xlsx": "an Excel workbook", "xls": "an .xls workbook", "dta": "a Stata .dta file"}
# What a refusal of a file with nothing to load names as empty, and what its header holds (5.1).
_EMPTY = {
    "csv": ("The CSV file", "column names"),
    "xlsx": ("The workbook's first sheet", "column names"),
    "xls": ("The workbook's first sheet", "column names"),
    "dta": ("The .dta file", "variables"),
}
# pandas' words for a row longer than those above it. Its line counts as a spreadsheet's rows do: blank lines too, and a
# value's own line breaks not.
TOO_LONG = re.compile(r"(Expected \d+ fields in line )(\d+)(, saw (\d+))")
# What can separate a CSV's columns, and what a refusal calls each (5.1).
SEPARATORS = "\t;|,"
ENCODINGS = ("utf-8-sig", "utf-16", "cp1252")
_CALLED = {"\t": "tabs", ";": "semicolons", "|": "vertical bars", ",": "commas"}
_FEW_CATEGORIES = 50
_REPEATS_PER_CATEGORY = 20
# shortcut: the Data step's labels miss a recipe whose columns are present together on none of the screened rows, so
# the user names it (5.1); rule 5's own check (built_from) reads every row. Screen more rows if real files miss one.
_SCREEN_ROWS = 256
# shortcut: the Data step's labels seek products among the first 60 number columns only (1,770 pairs, about 0.2 s in
# Pyodide), so a wider file's later products are named by hand (5.1); rule 5's own check (built_from) reads every
# column. Raise it if wide files load well inside P0.3's limits.
_PRODUCT_INPUTS = 60
# A first pass on this many of the screened rows, which rules out most forms at a fraction of the cost.
_QUICK_ROWS = 16
# Four rounding steps of a single-precision float, which wooldridge's files and many .dta files store numbers as.
_SINGLE = 2.0**-22
# Two of a double's.
_DOUBLE = 2.0**-52
# A column spans this many steps before the step between its values says what they were rounded to.
_STEPS = 100
# With fewer values than this a column is codes, which storage in single precision keeps.
_CODES = 10
_MOST_STEPS_IN_A_GAP = 20_000
_DIFFERENCES_READ = 50
_FEW_VALUES = 60
# JavaScript's largest safe integer: past it, the app's numbers merge neighbouring whole numbers.
EXACT = 2**53 - 1
BOOLS = {word: int(word.lower() == "true") for word in ("True", "TRUE", "true", "False", "FALSE", "false")}
MISSING_TEXT = {"", "na", "n/a", "#n/a", "none", "null", "nan", ".", "?", "-", "missing"}
# Unicode's currency signs.
SIGNS = "$\u00a2-\u00a5\u058f\u060b\u09f2\u09f3\u0e3f\u17db\u20a0-\u20cf\ufdfc\ufe69\uff04\uffe0\uffe1\uffe5\uffe6"
# Text that Read as number may read, however it is written (5.2).
_LIKE_A_NUMBER = re.compile(
    rf"\s*+[+\u2212-]?\s*+[{SIGNS}]?\s*+[+\u2212-]?\s*+[0-9]++([.,'\u2019\s][0-9]{{3}})*([.,][0-9]*+)?([eE][+-]?[0-9]++)?"
    rf"\s*+[{SIGNS}]?\s*+%?\s*+"
)
# A number as text that reads one way only (5.1), and one with a leading zero: alone, and as a cell of what bare gives.
PLAIN = re.compile(r"[+-]?([0-9]+[.]?[0-9]*|[.][0-9]+)")
PADDED = re.compile(r"\s*[+-]?0[0-9]")
PADDED_CELL = re.compile(rb"\n([+-]?0[0-9]+(?:\.[0-9]*)?(?:[eE][+-]?[0-9]+)?)(?=[\n\0]|\Z)")


def read_file(
    data: bytes,
    fmt: FileFormat,
    name: str = "This file",
    first_row: int | None = None,
    chosen: dict[str, str] | None = None,
) -> Table:
    """Reads CSV, XLSX and XLS (python-calamine, first sheet), or .dta; only empty cells are missing (P0.3).

    first_row: the first data row the user set, None for the row under the first that isn't empty (5.1). chosen: the
    separator and encoding a CSV file was loaded with, None to choose them now.
    Raises EngineError("unreadable-file") when the bytes aren't a readable file of that format, or it has no rows;
    name is the file's in that message.
    """
    descriptions: dict[str, str] = {}
    reading = {"csv": None, "firstRow": None, "renamed": [], "textNumbers": []}
    empty, header = _EMPTY[fmt]
    try:
        if fmt == "dta":
            frame, descriptions = _read_dta(data)
        elif chosen:
            frame, read = read_separated(data, chosen["encoding"], chosen["separator"], first_row)
            reading |= read | {"csv": chosen}
        else:
            frame, read = (read_csv if fmt == "csv" else read_excel)(data, first_row)
            reading |= read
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
        *others, last = (f"at its {_CALLED[separator]}" for separator in error.args if separator)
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
        first = frame.notna().any(axis=1).idxmax()
        reading["textAbove"] = [name for name in frame.columns if _text_above(frame[name], first)]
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


def _text_above(values: pd.Series, first: int) -> bool:
    """Whether the first row that isn't empty holds text in the column and every other value is a number (5.1)."""
    if pd.api.types.is_numeric_dtype(values) or pd.api.types.is_datetime64_any_dtype(values):
        return False
    top = values[first]
    if pd.isna(top) or top.strip().lower() in MISSING_TEXT or _LIKE_A_NUMBER.fullmatch(top):
        return False
    rest = values.drop(first)
    # A few values settle most text columns at a fraction of the cost.
    parts = (rest.head(100).dropna(), rest.dropna())
    return len(parts[1]) > 0 and all(pd.to_numeric(part, errors="coerce").notna().all() for part in parts)


def _like_numbers(values: pd.Series) -> bool:
    """Whether a column is text whose every value looks like a number, leaving aside text that often stands for
    missing."""
    if pd.api.types.is_numeric_dtype(values) or pd.api.types.is_datetime64_any_dtype(values):
        return False
    # A few values settle most text columns at a fraction of the cost.
    for part in (values.head(100), values):
        distinct = pd.Series(part.dropna().unique()).astype("str")
        distinct = distinct[~distinct.str.strip().str.lower().isin(MISSING_TEXT)]
        if not distinct.str.fullmatch(_LIKE_A_NUMBER).all():
            return False
    return not distinct.empty


def read_csv(data: bytes, first_row: int | None = None) -> tuple[pd.DataFrame, dict[str, Any]]:
    def read(encoding: str) -> tuple[pd.DataFrame, dict[str, Any]]:
        separator, start = separator_of(data, encoding, first_row)
        frame, reading = read_separated(data, encoding, separator, start)
        return frame, reading | {"csv": {"separator": separator, "encoding": encoding}}

    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        return read("utf-16")
    try:
        return read("utf-8-sig")
    except UnicodeDecodeError:
        # Excel on Windows saves CSV in its own code page, which cp1252 reads.
        return read("cp1252")


def read_separated(
    data: bytes, encoding: str, separator: str, first_row: int | None
) -> tuple[pd.DataFrame, dict[str, Any]]:
    _, rows, above = opened(data, encoding, separator, first_row)
    names, renamed = named(above)
    reading = {"firstRow": len(above) + 1, "renamed": renamed, "textNumbers": []}
    if not any(map(filled, rows)):
        return pd.DataFrame(columns=names), reading

    def cells(**options: Any) -> Any:
        # pandas' default float parser rounds differently on x86, arm64 and wasm; round_trip is exact everywhere.
        # low_memory would type a long file's column piece by piece, reading an id as a number in one piece and
        # text in another; index_col would read values under the next column's name where rows are longer than the
        # names.
        stream, _, _ = opened(data, encoding, separator, first_row)
        # Where lines end in a lone carriage return and a row starts with a space, pandas can refuse the file, add a
        # row, or take memory without end.
        if re.search(rb"\r(?!\n)", data):
            text = without_returns(stream.read(), separator).encode()
            stream = TextIOWrapper(BytesIO(text), "utf-8", newline="")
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

    def as_written(columns: list[str], **options: Any) -> Any:
        # pandas refuses usecols where no row it reads reaches the last column, whose empty cells a suspect hides.
        alone = {} if frame[names[-1]].hasnans or names[-1] in suspects else {"usecols": columns}
        return cells(dtype=dict.fromkeys(columns, str), **alone, **options)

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
        numeric = [name for name in names if pd.api.types.is_numeric_dtype(frame[name])]
        # pandas gives whole numbers too long for a number column without their leading zeros, signs and spaces. And
        # after a column of text that starts as a number past every double, it takes any whole numbers for too long:
        # unsigned, with 0 for an empty cell, or as if text.
        suspects = [
            name
            for name in names
            if frame[name].dtype == "uint64"
            or (frame[name].dtype == object and pd.api.types.infer_dtype(frame[name]) == "integer")
        ]
        written = bare(data.decode(encoding).encode() if encoding == "utf-16" else data, separator)
        # pandas takes the least whole number a column holds, -2**63, for a missing value where another is missing,
        # and rounds one of 2**63 or more with a space after it.
        least = str(2**63).encode() in written
        for name in (name for name in numeric if name not in suspects):
            if (least and frame[name].hasnans) or (frame[name].dtype == float and frame[name].abs().max() > EXACT):
                suspects.append(name)
        # Past the last name, where any value refuses the file, only a read as text tells it from an empty cell.
        for _ in cells(dtype=str, chunksize=50_000) if least else ():
            pass
        # Reading a column again as text is slow, so only one with the value of a cell that has a leading zero is.
        if codes := {float(cell) for cell in set(PADDED_CELL.findall(written))}:
            coded = [name for name in numeric if name not in suspects and frame[name].astype(float).isin(codes).any()]
            # In pieces, since a cell of text takes several times the memory of a number.
            for piece in as_written(coded, chunksize=50_000) if coded else ():
                suspects += [name for name in coded if name not in suspects and padded(piece[name])]
        text = as_written(suspects) if suspects else frame
        for name in suspects:
            present = text[name].dropna()
            if why_text(text[name]):
                frame[name] = text[name]
            elif len(present) and present.str.fullmatch(r"\s*[+-]?[0-9]+\s*").all():
                frame[name] = present.map(int).reindex(frame.index)
    return frame, reading


def without_returns(text: str, separator: str) -> str:
    """A CSV's text with a line feed for each lone carriage return that ends a line. A quoted cell keeps its own."""
    # UTF-16's bytes don't tell a lone one from a pair.
    if not re.search(r"\r(?!\n)", text):
        return text
    return re.sub(rf"\r(?!\n)|{quoted(separator)}", lambda found: "\n" if found[0] == "\r" else found[0], text)


def bare(data: bytes, separator: str) -> bytes:
    """A CSV's bytes without quotes and blanks, which can stand anywhere in a cell that is a number, and with a line
    feed at each edge of a cell."""
    split = separator.encode()
    return data.translate(bytes.maketrans(b"\r" + split, b"\n\n"), b'" \t\v\f'.replace(split, b""))


def quoted(separators: str) -> str:
    """The pattern of a quoted cell between any of the separators."""
    return rf'"(?<![^{separators}\r\n]")[^"]*+(?:""[^"]*+)*+(?:"|\Z)'


class Undecided(ValueError):
    """Two or more separators could split a CSV, its arguments, and nothing shows which one does. An empty one stands
    for a file of one column."""


def separator_of(data: bytes, encoding: str, first_row: int | None) -> tuple[str, int | None]:
    """What separates a CSV's columns, and the first data row where its rows had to be read to tell (5.1): the only one
    that splits the names and a row, or every row alike, else the comma where no other splits the names. Quotation
    marks break a tie, and one that doesn't split the names gives way to one that gives them and every row as many
    values."""
    found = [separator for separator in SEPARATORS if separator.encode() in data]
    if found in ([], [","]):
        return ",", first_row
    text = data.decode(encoding)
    word = re.compile(rf'[^\s"{SEPARATORS}]')
    if first_row is None:
        # A row of separators is empty whichever of them is the file's, so the names stand where the first word does.
        first = word.search(text)
        if first is None:
            raise pd.errors.EmptyDataError
        above = re.sub(quoted(SEPARATORS), "", text[: first.start()])
        first_row = len(re.findall(r"\r\n?|\n", above)) + 2
    could, splits, fits = [], [], []
    # The text from the names on, as each separator reads the rows above them.
    under = {}
    for separator in found:
        _, _, head = opened(data, encoding, separator, first_row)
        names = len(names_row(head))
        if not names:
            raise pd.errors.EmptyDataError
        empty = {len(row) for row in head if not word.search("".join(row)) and (len(row) > 1 or filled(row))}
        # A line of tabs alone is blank.
        empty = set() if separator == "\t" else empty
        titles = rf"(?:(?:{quoted(separator)}|[^\r\n])*+(?:\r\n?|\n)){{0,{first_row - 2}}}"
        under[separator] = text[re.match(titles, text).end() :]
        # Without its quoted cells, each line is a row and each separator splits it, as the reader does.
        kept = re.sub(quoted(separator), '""', under[separator])
        rows, lines = [], TextIOWrapper(BytesIO(kept.encode()), "utf-8")
        next(lines, None)
        for line in filter(str.strip, lines):
            cells = line.count(separator) + 1
            rows.append(cells - (cells == names + 1 and line.rstrip("\n").endswith(separator)))
        some = max(rows, default=names) > 1
        if (some and (names > 1 or len(set(rows)) == 1)) or max(empty, default=1) > 1:
            could.append(separator)
        if names > 1 and rows:
            splits.append(separator)
            if set(rows) | empty == {names}:
                fits.append(separator)
    if not could:
        if splits in ([], [","]):
            return ",", first_row
        # Only the names hold one, as those of a file of one column may.
        raise Undecided(*splits, *([""] if len(splits) == 1 else []))
    pool = [mark for mark in found if mark in could or mark in splits]
    if len(pool) > 1:
        if len({len(under[mark]) for mark in pool}) > 1:
            raise Undecided(*pool)
        # The text without the cells that each quotes, between its own separators or ends of a row. A quoted cell with
        # more after it is stepped over whole and kept, or its last quotation mark could open another.
        outside = {
            mark: re.sub(rf'{quoted(mark)}(?<=")(?=[{mark}\r\n]|\Z)|({quoted(mark)})', r"\1", under[mark])
            for mark in pool
        }

        def cuts(mark: str, other: str) -> bool:
            return outside[other].count(mark) < under[other].count(mark)

        def loses(mark: str, other: str) -> bool:
            return cuts(mark, other) and not cuts(other, mark)

        def yields(mark: str, other: str) -> bool:
            # The file's own separator stands outside every value another quotes: after its first name, at the least.
            return (cuts(mark, other) and mark not in outside[other]) or (loses(mark, other) and other in fits)

        doubts = [mark for mark in splits if mark not in could and any(cuts(other, mark) for other in could)]
        could = [mark for mark in could if not any(yields(mark, other) for other in could)] or could
        fits = [mark for mark in fits if mark in could and not any(loses(mark, other) for other in could)]
        could = [mark for mark in could if mark in splits or not fits]
        could += doubts
    if len(could) > 1:
        raise Undecided(*could)
    return could[0], first_row


def opened(data: bytes, encoding: str, separator: str, first_row: int | None) -> tuple[Any, Any, list[list[str]]]:
    """A CSV's text read up to its first data row, its rows from there on and those above. pandas starts reading there:
    its own skiprows loses a value where lines end in a lone carriage return."""
    # csv refuses a long cell unless told otherwise, and Windows takes no larger limit than this.
    csv.field_size_limit(2**31 - 1)
    stream = TextIOWrapper(BytesIO(data), encoding, newline="")
    rows = csv.reader(stream, delimiter=separator)
    return stream, rows, rows_above(rows, first_row)


def rows_above(rows: Any, first_row: int | None) -> list[list[Any]]:
    """The rows above the first data row. Without a first_row the data start under the first that isn't empty (5.1)."""
    above = []
    for row in rows:
        above.append(row)
        if len(above) + 1 == first_row or (first_row is None and filled(row)):
            break
    return above


def filled(row: list[Any]) -> bool:
    return any(str(cell).strip() for cell in row)


def names_row(above: list[list[Any]]) -> list[Any]:
    """The nearest row above the data that isn't empty, which says how many columns there are."""
    return next((row for row in reversed(above) if filled(row)), [])


def named(above: list[list[Any]]) -> tuple[list[str], list[dict[str, str]]]:
    """Each column's name, the nearest filled cell above the first data row, and those the app changed: an empty one,
    numbered from 0 at the first column, and a repeated one, with a number no other column's name has."""
    if not names_row(above):
        raise pd.errors.EmptyDataError
    found = [
        next((as_text(row[i]) for row in reversed(above) if i < len(row) and str(row[i]).strip()), "")
        for i in range(len(names_row(above)))
    ]
    names: list[str] = []
    for i, was in enumerate(found):
        name = base = was or f"Unnamed: {i}"
        again = 0
        while name in names or (name != was and name in found):
            again += 1
            name = f"{base}.{again}"
        names.append(name)
    return names, [{"column": name, "was": was} for name, was in zip(names, found, strict=True) if name != was]


def why_text(values: pd.Series) -> str | None:
    """Why a column of text that reads as numbers stays text (5.1): a value has a leading zero, or they are whole
    numbers too long for a number column, which holds doubles when it has gaps."""
    if padded(values):
        return "leadingZero"
    text = values.dropna().str.strip()
    if text.empty or not text.str.fullmatch("[+-]?[0-9]+").all():
        return None
    # Python makes no number of text with thousands of digits, and 20 are the most a number column holds.
    if text.str.len().max() > 21:
        return "longWhole"
    whole = [int(value) for value in text]
    long = max(map(abs, whole)) > EXACT if values.hasnans else pd.Series(whole).dtype == object
    return "longWhole" if long else None


def padded(values: pd.Series) -> bool:
    return any(map(PADDED.match, values.dropna().unique()))


def read_excel(data: bytes, first_row: int | None = None) -> tuple[pd.DataFrame, dict[str, Any]]:
    book = pd.ExcelFile(BytesIO(data), engine="calamine").book
    rows = book.get_sheet_by_index(0).to_python(skip_empty_area=False)
    above = [[excel_cell(cell) for cell in row] for row in rows_above(rows, first_row)]
    names, renamed = named(above)
    frame = pd.DataFrame(rows[len(above) :], columns=names, dtype=object)
    reading = {"firstRow": len(above) + 1, "renamed": renamed, "textNumbers": []}
    for name in names:
        values = frame[name] = frame[name].mask(frame[name] == "")
        present = values.dropna()
        kinds = set(map(type, present.tolist()))
        if kinds <= {int, float, bool}:
            # Adding 0 makes a cell's -0 a plain 0.
            present = present.astype(float) + 0
            if not values.hasnans and (present == present.round()).all() and (present.abs() < 2**63).all():
                # Python's own int, in Pyodide, is too short for some.
                present = present.astype("int64")
            frame[name] = present.reindex(values.index)
            continue
        if kinds != {str}:
            values = pd.Series([excel_cell(cell) for cell in values], dtype=object)
            present = values.dropna()
        text = [cell for cell in present if isinstance(cell, str)]
        if kinds == {str} and present.isin(BOOLS).all():
            present = present.map(BOOLS)
        elif kinds <= {str, int, float} and all(map(PLAIN.fullmatch, text)):
            if not why_text(values.map(str, na_action="ignore")):
                present = numbers_in(present, values.hasnans)
                reading["textNumbers"].append(name)
        else:
            present = present.infer_objects()
        frame[name] = present.reindex(values.index)
    return frame, reading


def excel_cell(value: Any) -> Any:
    """A whole number without its decimal point, a day as the date and time pandas holds, and a length of time as text,
    the way a time of day is written."""
    if isinstance(value, float) and value.is_integer():
        return int(value)
    if isinstance(value, date) and not isinstance(value, datetime):
        return datetime(value.year, value.month, value.day)
    if isinstance(value, timedelta):
        hours, rest = divmod(abs(value), timedelta(hours=1))
        return f"{'-' if value < timedelta(0) else ''}{hours:02}:{str(rest)[2:]}"
    return value


def numbers_in(present: pd.Series, gaps: bool) -> pd.Series:
    """Plain numbers, some of them text, as numbers: whole ones exactly unless the column has gaps or fractions, which
    only doubles hold."""
    numbers = present.map(as_number)
    fractions = numbers.map(lambda cell: isinstance(cell, float)).any()
    return numbers.astype(float) if gaps or fractions else numbers.infer_objects()


def as_number(cell: Any) -> Any:
    return cell if not isinstance(cell, str) else float(cell) if "." in cell else int(cell)


def _read_dta(data: bytes) -> tuple[pd.DataFrame, dict[str, str]]:
    def read(convert_categoricals: bool) -> tuple[pd.DataFrame, dict[str, str]]:
        with pd.read_stata(BytesIO(data), iterator=True, convert_categoricals=convert_categoricals) as reader:
            frame = reader.read()
            return frame, {name: label for name, label in reader.variable_labels().items() if label}

    try:
        return read(True)
    except ValueError:
        # Repeated value labels can't become categories, so the codes load as numbers and the labels go unused.
        return read(False)


def unify(column: pd.Series) -> pd.Series:
    """The column with labels as their values, true and false as 1 and 0, blanks missing, and any other mix as text."""
    if isinstance(column.dtype, pd.CategoricalDtype):
        column = column.astype(column.cat.categories.dtype)
    if pd.api.types.infer_dtype(column, skipna=True) == "boolean":
        return column.astype(float if column.hasnans else "int64")
    if pd.api.types.is_string_dtype(column) or column.dtype == object:
        column = column.mask(column == "")
    return column.map(as_text, na_action="ignore").astype("str") if column.dtype == object else column


def as_text(value: Any) -> str:
    """A workbook's cell as Excel's own CSV writes it, a date as year-month-day."""
    if isinstance(value, bool):
        return str(value).upper()
    return value.isoformat().removesuffix("T00:00:00") if hasattr(value, "isoformat") else str(value)


def read_sample(name: SampleName) -> tuple[bytes, Table]:
    """A bundled wooldridge sample: the file's bytes, which give its hash, and the table read from them."""
    data = (SAMPLES / f"{name}.csv").read_bytes()
    descriptions = json.loads((SAMPLES / "descriptions.json").read_text())[name]
    return data, read_file(data, "csv")._replace(descriptions=descriptions)


def column_meta(table: Table) -> list[ColumnMeta]:
    """Each column's inferred kind, the recipe it equals row by row (5.1) and its description, in the frame's column
    order. A column whose recipe is a log has the kind log."""
    kinds = {name: inferred_kind(table.frame[name]) for name in table.frame.columns}
    recipes = _recipes(table.frame, kinds)
    meta = []
    for name in table.frame.columns:
        column: ColumnMeta = {"name": name, "kind": kinds[name]}
        if name in recipes:
            column |= {"kind": "log"} if recipes[name]["kind"] == "log" else {}
            column["recipe"] = recipes[name]
        if name in table.descriptions:
            column["description"] = table.descriptions[name]
        meta.append(column)
    return meta


def _recipes(frame: pd.DataFrame, kinds: dict[str, ColumnKind]) -> dict[str, ColumnRecipe]:
    """The recipe each column equals row by row, comparing columns only and never with an outcome (rule 4): a numeric
    column's log, power, rescale or product of others, a binary column's dummy for a category or a combination of two.
    Rows where an input is missing don't count; a constant column, or one only equal to another, gets none."""
    distinct = {name: _distinct(frame[name]) for name, kind in kinds.items() if kind not in ("date", "text")}
    numeric = [name for name, kind in kinds.items() if kind == "numeric" and distinct[name] > 1]
    binary = [name for name, kind in kinds.items() if kind == "binary" and distinct[name] > 1]
    found: dict[str, ColumnRecipe] = {
        y: {"kind": "log", "inputs": [x], "params": {}} for y, x in _logs(frame[numeric]).items()
    }
    found |= _arithmetic(frame, [name for name in numeric if name not in found], numeric + binary)
    return found | _dummies(frame, kinds, distinct, binary)


def _distinct(values: pd.Series) -> int:
    """How many different values a column holds, or only its first rows when that is past _FEW_CATEGORIES."""
    first = values.head(1000).nunique()
    return first if first > _FEW_CATEGORIES else values.nunique()


def _logs(numeric: pd.DataFrame) -> dict[str, str]:
    values = numeric.to_numpy(dtype=float, na_value=np.nan)
    screen = values[_screen(len(values))]
    places = _decimal_places(screen)
    found: dict[str, str] = {}
    for x in range(values.shape[1]):
        fits, evidence = _log_fits(screen, places, screen[:, [x]], places[[x]])
        for y in np.flatnonzero(fits & evidence):
            if numeric.columns[y] not in found and _is_log_of(values[:, [y]], values[:, [x]]):
                found[numeric.columns[y]] = numeric.columns[x]
    return found


def _is_log_of(y: np.ndarray, x: np.ndarray) -> bool:
    fits, _ = _log_fits(y, _decimal_places(y), x, _decimal_places(x))
    both = np.isfinite(y) & (x > 0)
    return bool(fits[0]) and np.unique(x[both]).size > 1


def _log_fits(
    y: np.ndarray, y_places: np.ndarray, x: np.ndarray, x_places: np.ndarray
) -> tuple[np.ndarray, np.ndarray]:
    with np.errstate(divide="ignore", invalid="ignore"):
        log_x = np.log(np.where(x > 0, x, np.nan))
        # log(x) moves most, by -log(1 - h/x), when x was rounded up by its half unit h.
        tolerance = (
            _half_unit(y_places, whole=0.0) - np.log1p(-_half_unit(x_places, whole=0.5) / x) + _SINGLE * (np.abs(y) + 1)
        )
    both = np.isfinite(y) & np.isfinite(log_x)
    return ((np.abs(y - log_x) <= tolerance) | ~both).all(axis=0), both.any(axis=0)


def _dummies(
    frame: pd.DataFrame, kinds: dict[str, ColumnKind], distinct: dict[str, int], targets: list[str]
) -> dict[str, ColumnRecipe]:
    """Each binary target that is 1 exactly where one column takes one category, or two categorical or binary columns
    one combination, among the rows where they and it are present. One column may also be a numeric one with few
    values, such as a code."""
    sources = [name for name, count in distinct.items() if 1 < count <= _FEW_CATEGORIES]
    if not sources:
        return {}
    codes = {name: pd.factorize(frame[name]) for name in sources}
    position = {name: i for i, name in enumerate(sources)}
    matrix = np.column_stack([codes[name][0] for name in sources])
    found: dict[str, ColumnRecipe] = {}
    for target in targets:
        y = frame[target].to_numpy(dtype=float, na_value=np.nan)
        # The category each source takes on every row where the target is 1, when it takes only one there.
        on = matrix[y == 1]
        low = on.min(axis=0, where=on >= 0, initial=np.iinfo(on.dtype).max)
        high = on.max(axis=0, where=on >= 0, initial=-1)
        held = {
            name: high[i] for i, name in enumerate(sources) if name != target and high[i] >= 0 and low[i] == high[i]
        }
        if not held:
            continue
        names = list(held)
        zeros = np.flatnonzero(y == 0)
        rows = zeros[_screen(zeros.size)]
        hits = (matrix[np.ix_(rows, [position[name] for name in names])] == [held[name] for name in names]).astype(
            np.float32
        )
        never_together = hits.T @ hits == 0
        index = {name: i for i, name in enumerate(names)}
        # A binary column's own 1 would make the target equal to it, which is no recipe (5.1).
        singles = [
            (name,)
            for name in held
            if not (kinds[name] == "binary" and codes[name][1][held[name]] == 1)
            and never_together[index[name], index[name]]
        ]
        paired = [index[name] for name in held if kinds[name] != "numeric"]
        pairs = [
            (names[paired[i]], names[paired[j]])
            for i, j in np.argwhere(np.triu(never_together[np.ix_(paired, paired)], 1))
        ]
        for chosen in [*singles, *pairs]:
            if _only_where(y, [(codes[name][0], held[name]) for name in chosen]):
                values = [_plain(codes[name][1][held[name]]) for name in chosen]
                found[target] = {"kind": "dummies", "inputs": list(chosen), "params": {"values": values}}
                break
    return found


def _only_where(y: np.ndarray, categories: list[tuple[np.ndarray, int]]) -> bool:
    """Whether y is 0 on every row where the inputs are present and outside the combination, and there is such a row."""
    present = np.isfinite(y) & np.all([codes >= 0 for codes, _ in categories], axis=0)
    inside = np.all([codes == code for codes, code in categories], axis=0)
    return (present & inside).any() and not (present & inside & (y == 0)).any() and (present & ~inside).any()


def _plain(value: Any) -> Any:
    return value.item() if isinstance(value, np.generic) else value


def _arithmetic(frame: pd.DataFrame, targets: list[str], inputs: list[str]) -> dict[str, ColumnRecipe]:
    """Each target equal row by row to a square, cube, product or constant multiple of inputs, preferred in that
    order and then in file order, but for a form of its own multiple, which comes last: tried on a handful of rows,
    then on the screened rows, then on every row. None is built from itself through a power."""
    values = frame[inputs].to_numpy(dtype=float, na_value=np.nan)
    rows = _screen(len(values))
    screen, errors = values[rows], _errors(values[rows])
    quick = slice(None, None, max(1, -(-len(rows) // _QUICK_ROWS)))
    columns = np.array([inputs.index(name) for name in targets], dtype=int)
    width = min(len(inputs), _PRODUCT_INPUTS)
    forms = [(power - 2, (j,), f"power{power}") for j in range(len(inputs)) for power in (2, 3)]
    forms += [(2, (a, b), "product") for a in range(width) for b in range(a + 1, width)]
    forms += [(3, (j,), "rescale") for j in range(len(inputs))]
    candidates: list[list[tuple[int, tuple[int, ...], str]]] = [[] for _ in targets]
    for rank, used, kind in forms:
        fits = _fitting(screen[quick], errors[quick], columns, kind, used, evidence=False)
        if fits.size:
            for t in fits[_fitting(screen, errors, columns[fits], kind, used)]:
                candidates[t].append((rank, used, kind))

    full = np.empty(values.shape)

    def fitted(column: int, ranked: list[tuple[int, tuple[int, ...], str]]) -> Iterator[ColumnRecipe]:
        multiples = {used[0] for _, used, kind in ranked if kind == "rescale"}
        # A column of two values equals its multiple's square too, and the multiple is what holds for any others.
        for _, used, kind in sorted(ranked, key=lambda f: (f[2] != "rescale" and not multiples.isdisjoint(f[1]), f)):
            needed = [column, *used]
            full[:, needed] = _errors(values[:, needed])
            present = np.isfinite(values[:, needed]).all(axis=1)
            # Each input takes two values where all are present, so the data can tell the recipe apart.
            if (
                all(np.unique(values[present, i]).size > 1 for i in used)
                and _fitting(values, full, [column], kind, used, distinct=True).size
            ):
                yield _recipe(kind, [inputs[i] for i in used], values[:, needed[:2]], full[:, needed[:2]])

    found: dict[str, ColumnRecipe] = {}
    # Products last: a column equals its square times its reciprocal, and only the square says how it was made.
    for products in (False, True):
        for target, column, ranked in zip(targets, columns, candidates, strict=True):
            if target in found:
                continue
            for recipe in fitted(column, ranked):
                if recipe["kind"] == "interaction" and not products:
                    break
                if not _from_its_power(target, recipe, found):
                    found[target] = recipe
                    break
    return found


def _from_its_power(target: str, recipe: ColumnRecipe, found: dict[str, ColumnRecipe]) -> bool:
    """Whether recipe builds target, through found's, from a power that is itself built from target."""
    left, reached = [(name, False) for name in recipe["inputs"]], set()
    while left:
        name, power = step = left.pop()
        if step == (target, True):
            return True
        if name in found and step not in reached:
            reached.add(step)
            left += [(source, power or found[name]["kind"] == "power") for source in found[name]["inputs"]]
    return False


def _fitting(
    sample: np.ndarray,
    errors: np.ndarray,
    columns,
    kind: str,
    used: tuple[int, ...],
    *,
    evidence: bool = True,
    distinct: bool = False,
) -> np.ndarray:
    """The positions among columns whose values equal the recipe of the inputs on every row of the sample where both
    are present, within their rounding: on one at least, given evidence; and, when distinct, equal to none of the
    inputs, which only every row can show (a column equal to another is no recipe, 5.1)."""
    y, y_error = sample[:, columns], errors[:, columns]
    xs = [(sample[:, i], errors[:, i]) for i in used]
    if kind == "rescale":
        f, spread, multiple = _rescale(y, y_error, *xs[0])
        fits = _matches(y, y_error, f, spread, evidence=evidence) & multiple
    elif kind == "product":
        fits = _matches(y, y_error, *_product(*xs[0], *xs[1]), evidence=evidence)
    else:
        fits = _matches(y, y_error, *_power(*xs[0], int(kind.removeprefix("power"))), evidence=evidence)
    for x, error in xs if distinct else ():
        fits &= ~_matches(y, y_error, x[:, None], error[:, None])
    return np.flatnonzero(fits)


def _recipe(kind: str, names: list[str], pair: np.ndarray, errors: np.ndarray) -> ColumnRecipe:
    """pair, errors: the column and its first input, and how far rounding moved each."""
    if kind == "rescale":
        c, dc, _ = _multiple(pair[:, :1], errors[:, :1], pair[:, 1], errors[:, 1])
        return {"kind": "rescale", "inputs": names, "params": {"factor": _simplest(c[0], dc[0])}}
    if kind == "product":
        return {"kind": "interaction", "inputs": names, "params": {}}
    return {"kind": "power", "inputs": names, "params": {"power": int(kind.removeprefix("power"))}}


def _screen(rows: int) -> np.ndarray:
    return np.unique(np.linspace(0, rows - 1, min(rows, _SCREEN_ROWS)).astype(int))


def _errors(values: np.ndarray, *, steps: bool = False, steps_only: bool = False) -> np.ndarray:
    """How far each stored value can be from the one computed (5.1), read from the digits its column holds and not from
    how far from zero they lie. steps: read from the step between a column's values too, but for whole numbers in steps
    of 1. steps_only: read from that step alone, whole numbers too, so that it is the same in any units (P2.3)."""
    errors = np.empty(values.shape)
    halves = np.zeros(values.shape[1]) if steps_only else _half_unit(_decimal_places(values), whole=0.0)
    for i, half in enumerate(halves):
        errors[:, i] = _error(values[:, i], half, steps, steps_only)
    return errors


def _error(x: np.ndarray, half: float, steps: bool, steps_only: bool) -> np.ndarray:
    here = np.sort(x[np.isfinite(x)])  # once, since each distinct value below is found by sorting
    if not here.size:
        return np.zeros(x.size)
    size, middle, span = np.abs(x), np.median(here), np.ptp(here)
    with np.errstate(over="ignore"):
        single = here.astype(np.float32)
    step, finest = _step(here), float(np.spacing(np.abs(single).max()))
    distinct = np.unique(here).size
    wide, blurred = distinct >= _CODES, False
    if steps_only:
        # Up to single precision's own step, at the number's size or 16 times the spread, a coarser one may be hidden.
        away = np.abs(here - middle)
        own = _SINGLE * max(np.abs(here).max(), 8 * (away.max() + away.mean()))
        hidden, by_size = (0.0, False) if step > own else _blurred_step(here)
        grid, blurred = max(step, hidden), by_size and hidden > step
        half = grid / 2 if wide or grid * _STEPS <= span else 0.0
    elif step and ((steps and step * _STEPS <= span and abs(step - 1) > 1e-9) or (step == finest and wide)):
        half = max(half, step / 2)
    worked = 4 * _SINGLE * (np.abs(x - middle) + np.abs(here - middle).mean())
    # Stored in single precision: within what nine printed digits leave, and no two values made one. Numbers in steps as
    # wide as single's own lost no more to it, but those whose steps show only through its blur did.
    stored = step < finest and (np.abs(here - single) <= 2.0**-27 * np.abs(here)).all()
    if blurred or (stored and np.unique(single).size == distinct):
        worked = np.maximum(worked, _SINGLE * size)
    return half + worked + _DOUBLE * size


def _blurred_step(here: np.ndarray) -> tuple[float, bool]:
    """_step of values that were then stored in single precision, and may since have been put in other units or at
    another level, 0 when it doesn't show in _CODES of them; and whether the blur is a share of each value's size."""
    values = np.unique(here)
    if values.size < _CODES:
        return 0.0, False
    away = np.abs(values - np.median(here))
    # One rounding to single, as stored, or a second, as rescaled, is a share of the number. A level added since hides
    # that number, and one up to about 16 times the spread is allowed for.
    size, level = np.abs(values), away + away.mean()
    once, twice = _SINGLE / 4 * size, _SINGLE / 2 * size
    errors = (once, twice, *(k * _SINGLE * level + _DOUBLE * size for k in (1, 4)))
    starts = size.argmin(), values.size // 2
    apart = np.concatenate([np.diff(values), *(np.abs(values - values[start]) for start in starts)])
    order = apart.argsort()
    steps = [_divided(values, error, starts, apart, order) for error in errors]
    # The least error that shows the step, since one too small shows a finer one.
    return next((step, i < 2) for i, step in enumerate(steps) if 2 * step >= max(steps))


def _divided(
    values: np.ndarray, error: np.ndarray, starts: tuple[int, ...], apart: np.ndarray, order: np.ndarray
) -> float:
    """The largest whole part of one gap between neighbours that every difference is a whole multiple of, each value
    within its error, by trying each: with errors this near the step, the remainders _step takes would lose it. apart:
    those gaps, then how far each value is from each of starts; order: from the least apart to the most."""
    gaps, blur = apart[: values.size - 1], error[1:] + error[:-1]
    finest = np.maximum(4 * blur, gaps / _MOST_STEPS_IN_A_GAP)
    gap = finest.argmin()
    # A step no clearer than this of the blur isn't told by enough gaps.
    least_told = 4 * np.partition(blur, _CODES - 2)[_CODES - 2]
    parts = np.arange(1, int(gaps[gap] / max(finest[gap], least_told)) + 1)
    low, high = (gaps[gap] - blur[gap]) / parts, (gaps[gap] + blur[gap]) / parts
    blurs = np.concatenate([blur, *(error + error[start] for start in starts)])
    lengths = np.geomspace(gaps[gap], apart[order[-1]], _DIFFERENCES_READ)
    of_every_length = np.searchsorted(apart[order], lengths).clip(max=order.size - 1)
    read = order[np.union1d(of_every_length, np.arange(min(_DIFFERENCES_READ, order.size)))]
    # Within its error a part may go into a difference one whole number of times or another. At first only parts sure of
    # theirs learn from it; then, among values too few for that to settle it, each number is followed.
    passes = (1, _MOST_STEPS_IN_A_GAP) if values.size <= _FEW_VALUES else (1,)
    for followed, j in product(passes, read):
        if not low.size:
            break
        short, long = apart[j] - blurs[j], apart[j] + blurs[j]
        if short <= 0:
            continue
        least = np.ceil(short / high)
        counts = np.clip(np.floor(long / low) - least + 1, 0, _MOST_STEPS_IN_A_GAP).astype(int)
        if counts.sum() > followed:
            sure, some = counts == 1, counts > 0
            low[sure] = np.maximum(low[sure], short / least[sure])
            high[sure] = np.minimum(high[sure], long / least[sure])
            low, high = low[some], high[some]
        else:
            each = np.repeat(np.arange(low.size), counts)
            times = least[each] + np.arange(each.size) - np.searchsorted(each, each)
            low, high = np.maximum(low[each], short / times), np.minimum(high[each], long / times)
    if not low.size:
        return 0.0
    step, off = (low[0] + high[0]) / 2, (high[0] - low[0]) / 2
    times = np.round(apart / step)
    # A difference whose number of steps is unsure, as across a wide hole, is no evidence either way.
    told = (4 * np.maximum(blurs, times * off) < step) & (times > 0)
    if told[: gaps.size].sum() < _CODES - 1:
        return 0.0
    return float(step) if (np.abs(apart - times * step) <= blurs + times * off).all() else 0.0


def _step(here: np.ndarray) -> float:
    """The largest number that every difference between the values is a whole multiple of, in any units; 0 when there is
    none that a double's rounding shows. Euclid's algorithm on the gaps between neighbours, whose remainders rounding
    reaches least, then the differences that number divides surely, each farther than the last, for its digits."""
    values = np.unique(here)
    rounding = 4 * _DOUBLE * np.abs(values).max()
    gaps = np.diff(values)
    apart = np.concatenate([gaps, values - values[0]])
    left = gaps[gaps > rounding]
    errors = np.full(left.size, rounding)
    if not left.size:
        return 0.0
    while True:
        step, error = left[left.argmin()], errors[left.argmin()]
        if step <= 8 * error:
            return 0.0
        times = np.round(left / step)
        rest, errors = np.abs(left - times * step), errors + times * error
        more = rest > errors
        if not more.any():
            break
        left, errors = np.append(rest[more], step), np.append(errors[more], error)
    while True:
        far = apart[apart / step < step / error / 4].max()
        times = np.round(far / step)
        if not times or rounding / times >= error:
            break
        step, error = far / times, rounding / times
    return float(step) if (np.abs(apart - step * np.round(apart / step)) <= rounding).all() else 0.0


def _matches(
    y: np.ndarray, y_error: np.ndarray, f: np.ndarray, spread: np.ndarray, *, evidence: bool = True
) -> np.ndarray:
    """Per column of y, whether it is f to within both roundings on every row where both are present, and, given
    evidence, on one at least. Without it only a real mismatch fails, so a check on some rows rejects nothing true."""
    with np.errstate(invalid="ignore"):
        close = np.abs(y - f) <= y_error + spread
    both = np.isfinite(y) & np.isfinite(f)
    fits = (close | ~both).all(axis=0)
    return fits & both.any(axis=0) if evidence else fits


def _power(x: np.ndarray, error: np.ndarray, power: int) -> tuple[np.ndarray, np.ndarray]:
    size = np.abs(x)
    return (x**power)[:, None], ((size + error) ** power - size**power)[:, None]


def _product(a: np.ndarray, a_error: np.ndarray, b: np.ndarray, b_error: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    size_a, size_b = np.abs(a), np.abs(b)
    return (a * b)[:, None], ((size_a + a_error) * (size_b + b_error) - size_a * size_b)[:, None]


def _multiple(y: np.ndarray, y_error: np.ndarray, x: np.ndarray, error: np.ndarray) -> tuple[np.ndarray, ...]:
    """Per column of y, the multiple c of x read where |x| is largest, how far off rounding can make it, and whether
    the two are present together on some row."""
    both = np.isfinite(y) & (np.isfinite(x) & (x != 0))[:, None]
    row = np.where(both, np.abs(x)[:, None], -1).argmax(axis=0)
    at = row, np.arange(y.shape[1])
    with np.errstate(divide="ignore", invalid="ignore"):
        c = y[at] / x[row]
        dc = (y_error[at] + np.abs(c) * error[row]) / (np.abs(x[row]) - error[row])
    return c, dc, both.any(axis=0)


def _rescale(y: np.ndarray, y_error: np.ndarray, x: np.ndarray, error: np.ndarray) -> tuple[np.ndarray, ...]:
    """Per column of y, c times x, the spread c's error allows, and, where the two are present together, whether c is
    a multiple other than 0 and 1."""
    c, dc, together = _multiple(y, y_error, x, error)
    error = error[:, None]
    with np.errstate(invalid="ignore"):
        spread = np.abs(c) * error + (np.abs(x)[:, None] + error) * dc
        return c * x[:, None], spread, ~together | ((np.abs(c) > dc) & (np.abs(c - 1) > dc))


def _simplest(value: float, within: float) -> float:
    """value to the fewest significant figures that stay within its error, so 12 reads 12, not 11.9999998."""
    if not np.isfinite(value) or not np.isfinite(within):
        return float(value)
    for figures in range(1, 17):
        rounded = float(f"{value:.{figures}g}")
        if abs(rounded - value) <= within:
            return rounded
    return float(value)


def _decimal_places(values: np.ndarray) -> np.ndarray:
    """Per column, the fewest decimal places, up to 9, that hold every value; inf when 9 don't, or when they hold every
    value only as 0."""
    places = np.full(values.shape[1], np.inf)
    with np.errstate(invalid="ignore"):
        for p in range(9, -1, -1):
            scaled = values * 10.0**p
            off, rounding = np.abs(scaled - np.round(scaled)), _DOUBLE * np.abs(scaled)
            some = (np.abs(np.round(scaled)) > 0).any(axis=0)
            stored = some & ((off <= 1e-9 + rounding) | ~np.isfinite(off)).all(axis=0)
            places = np.where(stored, p, places)
    return places


def _half_unit(places: np.ndarray, *, whole: float) -> np.ndarray:
    return np.where(places > 0, 0.5 * 10.0**-places, whole)


def inferred_kind(column: pd.Series) -> ColumnKind:
    if pd.api.types.is_datetime64_any_dtype(column):
        return "date"
    values = column.dropna()
    if pd.api.types.is_numeric_dtype(column):
        return "binary" if len(values) and all(v.isin([0, 1]).all() for v in (values.head(100), values)) else "numeric"
    distinct = values.unique()
    sample = pd.Series(distinct[:100]).astype(str)
    if len(distinct) and iso_dates(sample).notna().all():
        return "date"
    return "categorical" if len(distinct) <= max(_FEW_CATEGORIES, len(values) / _REPEATS_PER_CATEGORY) else "text"


def iso_dates(values: Any) -> Any:
    """A column or one text as dates, year first; NaT for what isn't one."""
    dates = pd.to_datetime(values, format="ISO8601", errors="coerce", utc=True)
    # pandas reads these two words as the moment it is asked.
    words = ["now", "today"]
    if isinstance(values, str):
        return pd.NaT if values in words else dates
    return dates if pd.api.types.is_datetime64_any_dtype(values) else dates.where(~values.isin(words))


def dates_of(column: pd.Series) -> pd.Series | None:
    """A column that holds only dates, stored as dates or as text, as dates; None for any other."""
    if pd.api.types.is_datetime64_any_dtype(column):
        return iso_dates(column)
    present = column.dropna()
    # A few values settle most text columns at a fraction of the cost.
    if pd.api.types.is_numeric_dtype(column) or present.empty or iso_dates(present.head(100)).isna().any():
        return None
    dates = iso_dates(column)
    return dates if dates.notna().sum() == len(present) else None


def compare_rows(a: pd.DataFrame, b: pd.DataFrame) -> float | None:
    """The share of a's rows found in b on their shared columns: a column numeric or dated in either frame compares
    as numbers (all but whole numbers rounded to 6 significant figures) or as dates.

    None when those columns can't tell rows apart: under 90 percent of rows unique on them in either frame (5.4).
    """
    shared = [name for name in a.columns if name in b.columns]
    if not shared or a.empty or b.empty:
        return None
    keys_a, keys_b = _row_keys(a[shared], b), _row_keys(b[shared], a)
    if min((~keys_a.duplicated(keep=False)).mean(), (~keys_b.duplicated(keep=False)).mean()) < 0.9:
        return None
    return float(keys_a.isin(keys_b).mean())


def _row_keys(frame: pd.DataFrame, other: pd.DataFrame) -> pd.Series:
    keys = {}
    for name in frame.columns:
        values, both = frame[name], (frame[name], other[name])
        if any(pd.api.types.is_datetime64_any_dtype(x) for x in both):
            keys[name] = iso_dates(values).dt.as_unit("us")
        elif any(pd.api.types.is_numeric_dtype(x) for x in both):
            keys[name] = _six_figures(pd.to_numeric(values, errors="coerce"))
        else:
            keys[name] = values
    return pd.util.hash_pandas_object(pd.DataFrame(keys, index=frame.index), index=False)


def _six_figures(column: pd.Series) -> np.ndarray:
    x = column.to_numpy(dtype=float)
    with np.errstate(divide="ignore", invalid="ignore", over="ignore"):
        scale = 10.0 ** (5 - np.floor(np.log10(np.abs(x))))
        rounded = np.round(x * scale) / scale
    # Whole numbers keep every digit, so long ids still tell rows apart; adding 0.0 makes -0.0 match 0.0.
    return np.where(np.isfinite(rounded) & (x != np.round(x)), rounded, x) + 0.0


def rows(frame: pd.DataFrame, offset: int, limit: int, positions: list[int] | None = None) -> RowsResult:
    """One page of the data grid, with each row's position in the original file; positions: only those, in order."""
    if positions is not None:
        frame = frame.loc[[position for position in positions if position in frame.index]]
    page = frame.iloc[offset : offset + limit]
    return {
        "total": len(frame),
        "positions": [int(position) for position in page.index],
        "values": [[cell(value) for value in row] for row in page.astype(object).itertuples(index=False)],
    }


def cell(value: Any) -> str | int | float | None:
    """A data value as JSON carries it: missing as None, true and false as 1 and 0, and as text an infinity, a date
    or a whole number past EXACT."""
    if pd.isna(value):
        return None
    if isinstance(value, np.generic):
        value = value.item()
    if isinstance(value, bool):
        return int(value)
    if isinstance(value, float) and not math.isfinite(value):
        return str(value)
    if isinstance(value, int) and abs(value) > EXACT:
        return str(value)
    if isinstance(value, int | float | str):
        return value
    return as_text(value)
