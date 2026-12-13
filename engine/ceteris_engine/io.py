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
# A text column with at most this many distinct values, or values repeating 20 times on average, is categorical.
_FEW_CATEGORIES = 50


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
            with pd.read_stata(BytesIO(data), iterator=True) as reader:
                frame = reader.read()
                descriptions = {name: label for name, label in reader.variable_labels().items() if label}
    except Exception as error:  # any parser failure on the user's bytes means the file can't be read
        raise EngineError("unreadable-file", f"This isn't readable as {_LABELS[fmt]} ({error}).") from error
    frame.columns = [str(name) for name in frame.columns]
    for name in frame.columns:
        frame[name] = _plain(frame[name])
    return Table(frame, descriptions)


def _read_csv(data: bytes) -> pd.DataFrame:
    def read(encoding: str) -> pd.DataFrame:
        return pd.read_csv(BytesIO(data), encoding=encoding, keep_default_na=False, na_values=[""])

    try:
        return read("utf-8-sig")
    except UnicodeDecodeError:
        # Excel on Windows saves CSV in its own code page, which cp1252 reads.
        return read("cp1252")


def _plain(column: pd.Series) -> pd.Series:
    """Booleans as 0 and 1, Stata value labels as their text, and an empty text cell as missing."""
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
    """Each column's inferred kind and its description, in the frame's column order."""
    meta = []
    for name in table.frame.columns:
        column: ColumnMeta = {"name": name, "kind": _kind(table.frame[name])}
        if name in table.descriptions:
            column["description"] = table.descriptions[name]
        meta.append(column)
    return meta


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
    return "categorical" if len(distinct) <= max(_FEW_CATEGORIES, len(values) / 20) else "text"


def compare_rows(a: pd.DataFrame, b: pd.DataFrame) -> float | None:
    """The share of a's rows found in b on their shared columns, numbers rounded to 6 significant figures.

    None when those columns can't tell rows apart: under 90 percent of rows unique on them in either frame (5.4).
    """
    shared = [name for name in a.columns if name in b.columns]
    if not shared or a.empty or b.empty:
        return None
    keys_a, keys_b = _row_keys(a[shared]), _row_keys(b[shared])
    if min((~keys_a.duplicated(keep=False)).mean(), (~keys_b.duplicated(keep=False)).mean()) < 0.9:
        return None
    return float(keys_a.isin(keys_b).mean())


def _row_keys(frame: pd.DataFrame) -> pd.Series:
    """A hash per row of its values, numbers rounded to 6 significant figures so a re-saved copy still matches."""
    rounded = {
        name: _six_figures(frame[name]) if pd.api.types.is_numeric_dtype(frame[name]) else frame[name]
        for name in frame.columns
    }
    return pd.util.hash_pandas_object(pd.DataFrame(rounded), index=False)


def _six_figures(column: pd.Series) -> np.ndarray:
    x = column.to_numpy(dtype=float)
    with np.errstate(divide="ignore", invalid="ignore", over="ignore"):
        scale = 10.0 ** (5 - np.floor(np.log10(np.abs(x))))
        rounded = np.round(x * scale) / scale
    # Zero, missing and infinite values have no magnitude to round at; adding 0.0 makes -0.0 match 0.0.
    return np.where(np.isfinite(rounded), rounded, x) + 0.0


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
