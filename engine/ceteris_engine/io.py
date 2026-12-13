"""Reading datasets (5.1), comparing their rows (5.4) and paging the data grid."""

import json
import math
from io import BytesIO
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

from . import EngineError
from .contracts import ColumnKind, ColumnMeta, FileFormat, RowsResult, SampleName, Table

SAMPLES = Path(__file__).parent / "samples"
_LABELS = {"csv": "a CSV file", "xlsx": "an Excel workbook", "dta": "a Stata .dta file"}
_FEW_CATEGORIES = 50
_REPEATS_PER_CATEGORY = 20
# shortcut: a log pair present together on none of the screened rows is never inferred, so the user picks Log (5.1);
# screen more rows if real files miss one.
_SCREEN_ROWS = 256
# Four rounding steps of a single-precision float, which wooldridge's files and many .dta files store numbers as.
_SINGLE = 2.0**-22


def read_file(data: bytes, fmt: FileFormat) -> Table:
    """Reads CSV, XLSX (python-calamine) or .dta; only empty cells are missing (P0.3).

    Raises EngineError("unreadable-file") when the bytes aren't a readable file of that format.
    """
    descriptions: dict[str, str] = {}
    try:
        if fmt == "csv":
            frame = _read_csv(data)
        elif fmt == "xlsx":
            frame = pd.read_excel(BytesIO(data), engine="calamine", keep_default_na=False, na_values=[""])
        else:
            frame, descriptions = _read_dta(data)
    except Exception as error:  # any parser failure on the user's bytes means the file can't be read
        raise EngineError("unreadable-file", f"This isn't readable as {_LABELS[fmt]} ({error}).") from error
    frame.columns = [str(name) for name in frame.columns]
    for name in frame.columns:
        frame[name] = _unify_bools_labels_and_blanks(frame[name])
    return Table(frame, descriptions)


def _read_csv(data: bytes) -> pd.DataFrame:
    def read(encoding: str) -> pd.DataFrame:
        # pandas' default float parser rounds differently on x86, arm64 and wasm; round_trip is exact everywhere.
        return pd.read_csv(
            BytesIO(data), encoding=encoding, keep_default_na=False, na_values=[""], float_precision="round_trip"
        )

    try:
        return read("utf-8-sig")
    except UnicodeDecodeError:
        # Excel on Windows saves CSV in its own code page, which cp1252 reads.
        return read("cp1252")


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


def _unify_bools_labels_and_blanks(column: pd.Series) -> pd.Series:
    if isinstance(column.dtype, pd.CategoricalDtype):
        column = column.astype(column.cat.categories.dtype)
    if pd.api.types.infer_dtype(column, skipna=True) == "boolean":
        return column.astype(float if column.hasnans else int)
    if pd.api.types.is_string_dtype(column) or column.dtype == object:
        return column.mask(column == "")
    return column


def read_sample(name: SampleName) -> tuple[bytes, Table]:
    """A bundled wooldridge sample: the file's bytes, which give its hash, and the table read from them."""
    data = (SAMPLES / f"{name}.csv").read_bytes()
    descriptions = json.loads((SAMPLES / "descriptions.json").read_text())[name]
    return data, Table(read_file(data, "csv").frame, descriptions)


def column_meta(table: Table) -> list[ColumnMeta]:
    """Each column's inferred kind and its description, in the frame's column order. A numeric column equal to the
    natural log of another numeric column row by row is a log of it (5.1)."""
    kinds = {name: _kind(table.frame[name]) for name in table.frame.columns}
    logs = _logs(table.frame[[name for name, kind in kinds.items() if kind == "numeric"]])
    meta = []
    for name in table.frame.columns:
        column: ColumnMeta = {"name": name, "kind": kinds[name]}
        if name in logs:
            column |= {"kind": "log", "logOf": logs[name]}
        if name in table.descriptions:
            column["description"] = table.descriptions[name]
        meta.append(column)
    return meta


def _logs(numeric: pd.DataFrame) -> dict[str, str]:
    """Each column that is log(x) for another column x on every row where both are present and x is positive, to the
    rounding the file stored them with, x taking more than one value there. Pairs are screened on a few rows first."""
    values = numeric.to_numpy(dtype=float, na_value=np.nan)
    screen = values[np.unique(np.linspace(0, len(values) - 1, min(len(values), _SCREEN_ROWS)).astype(int))]
    fits, evidence = _log_fits(screen, screen)
    found: dict[str, str] = {}
    for y, x in zip(*np.nonzero(fits & evidence), strict=True):
        if numeric.columns[y] in found:
            continue
        column, other = values[:, [y]], values[:, [x]]
        fit, _ = _log_fits(column, other)
        both = np.isfinite(column) & (other > 0)
        if fit[0, 0] and np.unique(other[both]).size > 1:
            found[numeric.columns[y]] = numeric.columns[x]
    return found


def _log_fits(y: np.ndarray, x: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """For y's and x's columns, a table of whether each y is within rounding of log(x) on every row where both are
    present and x is positive, and of whether any row is."""
    ys, xs = y[:, :, None], x[:, None, :]
    with np.errstate(divide="ignore", invalid="ignore"):
        log_x = np.log(np.where(xs > 0, xs, np.nan))
        tolerance = _rounding(y)[:, None] + _rounding(x)[None, :] / xs + _SINGLE * (np.abs(ys) + 1)
    both = np.isfinite(ys) & np.isfinite(log_x)
    return ((np.abs(ys - log_x) <= tolerance) | ~both).all(axis=0), both.any(axis=0)


def _rounding(values: np.ndarray) -> np.ndarray:
    """Per column, half a unit in the last decimal place its values were stored to, for 1 to 9 places. Whole numbers
    count as exact, and so do values with more places, whose single-precision storage _SINGLE allows for."""
    half = np.zeros(values.shape[1])
    with np.errstate(invalid="ignore"):
        for places in range(9, -1, -1):
            scaled = values * 10.0**places
            off = np.abs(scaled - np.round(scaled))
            stored = ((off <= 1e-9 * np.maximum(1, np.abs(scaled))) | ~np.isfinite(off)).all(axis=0)
            half = np.where(stored, 0.5 * 10.0**-places if places else 0.0, half)
    return half


def _kind(column: pd.Series) -> ColumnKind:
    if pd.api.types.is_datetime64_any_dtype(column):
        return "date"
    values = column.dropna()
    if pd.api.types.is_numeric_dtype(column):
        return "binary" if len(values) and values.isin([0, 1]).all() else "numeric"
    distinct = values.unique()
    sample = pd.Series(distinct[:100]).astype(str)
    if len(distinct) and pd.to_datetime(sample, format="ISO8601", errors="coerce").notna().all():
        return "date"
    return "categorical" if len(distinct) <= max(_FEW_CATEGORIES, len(values) / _REPEATS_PER_CATEGORY) else "text"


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
            keys[name] = pd.to_datetime(values, format="ISO8601", errors="coerce", utc=True).dt.as_unit("us")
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


def rows(frame: pd.DataFrame, offset: int, limit: int) -> RowsResult:
    """One page of the data grid, with each row's position in the original file."""
    page = frame.iloc[offset : offset + limit]
    return {
        "total": len(frame),
        "positions": [int(position) for position in page.index],
        "values": [[cell(value) for value in row] for row in page.astype(object).itertuples(index=False)],
    }


def cell(value: Any) -> str | int | float | None:
    """A data value as JSON carries it: missing as None, true and false as 1 and 0, an infinity or a date as text."""
    if pd.isna(value):
        return None
    if isinstance(value, np.generic):
        value = value.item()
    if isinstance(value, bool):
        return int(value)
    if isinstance(value, float) and not math.isfinite(value):
        return str(value)
    if isinstance(value, int | float | str):
        return value
    return value.isoformat() if hasattr(value, "isoformat") else str(value)
