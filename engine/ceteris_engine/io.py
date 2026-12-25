"""Reading datasets (5.1), comparing their rows (5.4) and paging the data grid."""

import csv
import json
import math
import re
import warnings
from io import BytesIO, TextIOWrapper
from itertools import islice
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
_TOO_LONG = re.compile(r"Expected \d+ fields in line (\d+), saw (\d+)")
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
# JavaScript's largest safe integer: past it, the app's numbers merge neighbouring whole numbers.
EXACT = 2**53 - 1


def read_file(data: bytes, fmt: FileFormat, name: str = "This file") -> Table:
    """Reads CSV, XLSX and XLS (python-calamine, first sheet), or .dta; only empty cells are missing (P0.3).

    Raises EngineError("unreadable-file") when the bytes aren't a readable file of that format, or it has no rows;
    name is the file's in that message.
    """
    descriptions: dict[str, str] = {}
    empty, header = _EMPTY[fmt]
    try:
        if fmt == "csv":
            frame = read_csv(data)
        elif fmt in ("xlsx", "xls"):
            frame = pd.read_excel(BytesIO(data), engine="calamine", keep_default_na=False, na_values=[""])
        else:
            frame, descriptions = _read_dta(data)
    except MemoryError:
        raise
    except pd.errors.EmptyDataError:
        raise EngineError("unreadable-file", f"{empty} is empty.") from None
    except pd.errors.ParserWarning as error:
        message = (
            f"{empty}'s rows hold more values than its first line has names, so nothing shows which column has no "
            "name. Give every column a name and load it again."
        )
        raise EngineError("unreadable-file", message) from error
    except Exception as error:  # any parser failure on the user's bytes means the file can't be read
        # pandas' C tokenizer reports running out of memory as an error of the file's.
        if isinstance(error, pd.errors.ParserError) and "out of memory" in str(error):
            raise MemoryError from error
        if longer := _TOO_LONG.search(str(error)):
            message = (
                f"Row {int(longer[1]):,} of {name} splits into {longer[2]} values, more than any row above it, so "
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
        raise EngineError("unreadable-file", f"{empty} has {header} but no rows.")
    frame.columns = [str(name) for name in frame.columns]
    for name in frame.columns:
        frame[name] = unify(frame[name])
    return Table(frame, descriptions)


def read_csv(data: bytes) -> pd.DataFrame:
    def read(encoding: str) -> pd.DataFrame:
        # pandas' default float parser rounds differently on x86, arm64 and wasm; round_trip is exact everywhere.
        # low_memory would type a long file's column piece by piece, reading a zero-padded id as a number in one piece
        # and text in another; index_col would read values under the next column's name where rows are longer than the
        # header.
        with warnings.catch_warnings():
            warnings.simplefilter("error", pd.errors.ParserWarning)
            return pd.read_csv(
                BytesIO(data),
                sep=separator_of(data, encoding),
                encoding=encoding,
                index_col=False,
                keep_default_na=False,
                na_values=[""],
                float_precision="round_trip",
                low_memory=False,
            )

    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        return read("utf-16")
    try:
        return read("utf-8-sig")
    except UnicodeDecodeError:
        # Excel on Windows saves CSV in its own code page, which cp1252 reads.
        return read("cp1252")


def separator_of(data: bytes, encoding: str) -> str:
    """The tab, semicolon or comma that splits the first two lines alike, else that splits both, else the comma. Commas
    come last because names and decimal numbers hold them too."""
    splits = {separator: widths(data, encoding, separator) for separator in "\t;,"}
    alike = [separator for separator, (header, row) in splits.items() if header == row > 1]
    both = [separator for separator, (header, row) in splits.items() if header > 1 and row > 1]
    return [*alike, *both, ","][0]


def widths(data: bytes, encoding: str, separator: str) -> tuple[int, int]:
    lines = csv.reader(TextIOWrapper(BytesIO(data), encoding, newline=""), delimiter=separator)
    try:
        first = list(islice((len(line) for line in lines if any(line)), 2))
    except csv.Error:  # a cell past csv's own limit
        first = []
    return (first[0], first[1]) if len(first) == 2 else (0, 0)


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
        return column.astype(float if column.hasnans else int)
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
    return data, Table(read_file(data, "csv").frame, descriptions)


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
    numeric = [name for name, kind in kinds.items() if kind == "numeric" and frame[name].nunique() > 1]
    binary = [name for name, kind in kinds.items() if kind == "binary" and frame[name].nunique() > 1]
    found: dict[str, ColumnRecipe] = {
        y: {"kind": "log", "inputs": [x], "params": {}} for y, x in _logs(frame[numeric]).items()
    }
    found |= _arithmetic(frame, [name for name in numeric if name not in found], numeric + binary)
    return found | _dummies(frame, kinds, binary)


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


def _dummies(frame: pd.DataFrame, kinds: dict[str, ColumnKind], targets: list[str]) -> dict[str, ColumnRecipe]:
    """Each binary target that is 1 exactly where one column takes one category, or two categorical or binary columns
    one combination, among the rows where they and it are present. One column may also be a numeric one with few
    values, such as a code."""
    sources = [
        name
        for name, kind in kinds.items()
        if kind in ("categorical", "binary", "numeric") and 1 < frame[name].nunique() <= _FEW_CATEGORIES
    ]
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
    """Each target equal row by row to a square, cube, constant multiple or product of inputs, preferred in that
    order and then in file order: tried on a handful of rows, then on the screened rows, then on every row."""
    values = frame[inputs].to_numpy(dtype=float, na_value=np.nan)
    rows = _screen(len(values))
    screen, places = values[rows], _decimal_places(values[rows])
    quick = screen[:: max(1, -(-len(rows) // _QUICK_ROWS))]
    columns = np.array([inputs.index(name) for name in targets], dtype=int)
    width = min(len(inputs), _PRODUCT_INPUTS)
    forms = [(power - 2, (j,), f"power{power}") for j in range(len(inputs)) for power in (2, 3)]
    forms += [(2, (j,), "rescale") for j in range(len(inputs))]
    forms += [(3, (a, b), "product") for a in range(width) for b in range(a + 1, width)]
    candidates: list[list[tuple[int, tuple[int, ...], str]]] = [[] for _ in targets]
    for rank, used, kind in forms:
        fits = _fitting(quick, places, columns, kind, used, evidence=False)
        if fits.size:
            for t in fits[_fitting(screen, places, columns[fits], kind, used)]:
                candidates[t].append((rank, used, kind))

    full = np.full(len(inputs), np.nan)
    found: dict[str, ColumnRecipe] = {}
    for target, column, ranked in zip(targets, columns, candidates, strict=True):
        for _, used, kind in sorted(ranked):
            needed = [column, *used]
            full[needed] = _decimal_places(values[:, needed])
            present = np.isfinite(values[:, needed]).all(axis=1)
            # Each input takes two values where all are present, so the data can tell the recipe apart.
            if (
                all(np.unique(values[present, i]).size > 1 for i in used)
                and _fitting(values, full, [column], kind, used, distinct=True).size
            ):
                found[target] = _recipe(
                    kind, [inputs[i] for i in used], values[:, column], values[:, used[0]], full[[column, used[0]]]
                )
                break
    return found


def _fitting(
    sample: np.ndarray,
    places: np.ndarray,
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
    y, y_places = sample[:, columns], places[columns]
    xs, xs_places = [sample[:, i] for i in used], [places[i] for i in used]
    if kind == "rescale":
        f, spread, multiple = _rescale(y, y_places, xs[0], xs_places[0])
        fits = _matches(y, y_places, f, spread, evidence=evidence) & multiple
    elif kind == "product":
        fits = _matches(y, y_places, *_product(xs[0], xs_places[0], xs[1], xs_places[1]), evidence=evidence)
    else:
        fits = _matches(y, y_places, *_power(xs[0], xs_places[0], int(kind.removeprefix("power"))), evidence=evidence)
    for x, p in zip(xs, xs_places, strict=True) if distinct else ():
        fits &= ~_matches(y, y_places, x[:, None], _error(x, p)[:, None])
    return np.flatnonzero(fits)


def _recipe(kind: str, names: list[str], y: np.ndarray, x: np.ndarray, places: np.ndarray) -> ColumnRecipe:
    if kind == "rescale":
        c, dc, _ = _multiple(y[:, None], places[:1], x, places[1])
        return {"kind": "rescale", "inputs": names, "params": {"factor": _simplest(c[0], dc[0])}}
    if kind == "product":
        return {"kind": "interaction", "inputs": names, "params": {}}
    return {"kind": "power", "inputs": names, "params": {"power": int(kind.removeprefix("power"))}}


def _screen(rows: int) -> np.ndarray:
    return np.unique(np.linspace(0, rows - 1, min(rows, _SCREEN_ROWS)).astype(int))


def _error(x: np.ndarray, places: float) -> np.ndarray:
    """How far each stored value can be from the one computed: half its last decimal place, and float32 storage."""
    return _half_unit(np.asarray(places), whole=0.0) + _SINGLE * np.abs(x)


def _matches(
    y: np.ndarray, y_places: np.ndarray, f: np.ndarray, spread: np.ndarray, *, evidence: bool = True
) -> np.ndarray:
    """Per column of y, whether it is f to within both roundings on every row where both are present, and, given
    evidence, on one at least. Without it only a real mismatch fails, so a check on some rows rejects nothing true."""
    with np.errstate(invalid="ignore"):
        close = np.abs(y - f) <= _half_unit(y_places, whole=0.0) + _SINGLE * np.abs(y) + spread
    both = np.isfinite(y) & np.isfinite(f)
    fits = (close | ~both).all(axis=0)
    return fits & both.any(axis=0) if evidence else fits


def _power(x: np.ndarray, places: float, power: int) -> tuple[np.ndarray, np.ndarray]:
    size, error = np.abs(x), _error(x, places)
    return (x**power)[:, None], ((size + error) ** power - size**power)[:, None]


def _product(a: np.ndarray, a_places: float, b: np.ndarray, b_places: float) -> tuple[np.ndarray, np.ndarray]:
    size_a, size_b = np.abs(a), np.abs(b)
    spread = (size_a + _error(a, a_places)) * (size_b + _error(b, b_places)) - size_a * size_b
    return (a * b)[:, None], spread[:, None]


def _multiple(y: np.ndarray, y_places: np.ndarray, x: np.ndarray, places: float) -> tuple[np.ndarray, ...]:
    """Per column of y, the multiple c of x read where |x| is largest, how far off rounding can make it, and whether
    the two are present together on some row."""
    both = np.isfinite(y) & (np.isfinite(x) & (x != 0))[:, None]
    row = np.where(both, np.abs(x)[:, None], -1).argmax(axis=0)
    xr, yr = x[row], y[row, np.arange(y.shape[1])]
    error = _error(xr, places)
    with np.errstate(divide="ignore", invalid="ignore"):
        c = yr / xr
        dc = (_half_unit(y_places, whole=0.0) + _SINGLE * (np.abs(yr) + 1) + np.abs(c) * error) / (np.abs(xr) - error)
    return c, dc, both.any(axis=0)


def _rescale(y: np.ndarray, y_places: np.ndarray, x: np.ndarray, places: float) -> tuple[np.ndarray, ...]:
    """Per column of y, c times x, the spread c's error allows, and, where the two are present together, whether c is
    a multiple other than 0 and 1."""
    c, dc, together = _multiple(y, y_places, x, places)
    dx = _error(x, places)[:, None]
    with np.errstate(invalid="ignore"):
        spread = np.abs(c) * dx + (np.abs(x)[:, None] + dx) * dc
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
            off = np.abs(scaled - np.round(scaled))
            some = (np.abs(np.round(scaled)) > 0).any(axis=0)
            stored = some & ((off <= 1e-9 * np.maximum(1, np.abs(scaled))) | ~np.isfinite(off)).all(axis=0)
            places = np.where(stored, p, places)
    return places


def _half_unit(places: np.ndarray, *, whole: float) -> np.ndarray:
    return np.where(places > 0, 0.5 * 10.0**-places, whole)


def inferred_kind(column: pd.Series) -> ColumnKind:
    if pd.api.types.is_datetime64_any_dtype(column):
        return "date"
    values = column.dropna()
    if pd.api.types.is_numeric_dtype(column):
        return "binary" if len(values) and values.isin([0, 1]).all() else "numeric"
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
