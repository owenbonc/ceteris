"""Reading datasets (5.1), comparing their rows (5.4) and paging the data grid. Owned by agent A."""

import pandas as pd

from .contracts import ColumnMeta, FileFormat, RowsResult, SampleName, Table


def read_file(data: bytes, fmt: FileFormat) -> Table:
    """Reads CSV, XLSX (python-calamine) or .dta; only empty cells are missing (P0.3).

    Raises EngineError("unreadable-file") when the bytes aren't a readable file of that format.
    """
    raise NotImplementedError("read_file")


def read_sample(name: SampleName) -> tuple[bytes, Table]:
    """A bundled wooldridge sample: the file's bytes, which give its hash, and the table read from them."""
    raise NotImplementedError("read_sample")


def column_meta(table: Table) -> list[ColumnMeta]:
    """Each column's inferred kind and its description, in the frame's column order."""
    raise NotImplementedError("column_meta")


def compare_rows(a: pd.DataFrame, b: pd.DataFrame) -> float | None:
    """The share of a's rows found in b on their shared columns, numbers rounded to 6 significant figures.

    None when those columns can't tell rows apart: under 90 percent of rows unique on them in either frame (5.4).
    """
    raise NotImplementedError("compare_rows")


def rows(frame: pd.DataFrame, offset: int, limit: int) -> RowsResult:
    """One page of the data grid, with each row's position in the original file."""
    raise NotImplementedError("rows")
