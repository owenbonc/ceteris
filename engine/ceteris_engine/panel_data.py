"""What a dataset's panel is (P2.2): the suggested unit and time, the declared panel's shape, the rows that repeat a
unit and period, and the columns that never change within a unit."""

from itertools import combinations
from typing import NamedTuple

import numpy as np
import pandas as pd

from . import EngineError
from .clean import apply_pipeline, column, renamed, some_rows
from .contracts import CleanBlock, Panel, PanelShape, Table
from .io import dates_of, inferred_kind

# shortcut: the suggestion looks at the first 60 columns that could be a unit or a time, and rules pairs out on the
# first 2,000 rows, so a 100,000 by 50 file stays inside P0.3's load times; raise them if real panels are missed.
_PAIR_COLUMNS = 60
_PAIR_ROWS = 2_000


def changes_within(columns: pd.DataFrame, units: np.ndarray) -> pd.Series:
    """For each column, whether it changes within any unit."""
    return columns.groupby(units).nunique().gt(1).any()


# What a unit or time column holds, in the order that makes a column of a pair the unit rather than the time.
_CATEGORY, _WHOLE, _DATE = range(3)


class _Column(NamedTuple):
    name: str
    codes: np.ndarray
    distinct: int
    kind: int  # one of _CATEGORY, _WHOLE and _DATE
    returns: bool  # every value on more than one row


def _time_kind(values: pd.Series) -> int | None:
    """_WHOLE or _DATE when values, those that aren't missing, are all one or the other, as a time column's must be."""
    if pd.api.types.is_numeric_dtype(values):
        return _WHOLE if (values.dropna() % 1 == 0).all() else None
    return _DATE if inferred_kind(values) == "date" else None


def by_date(values: pd.Series) -> pd.Series:
    """A column as a filter compares its values: a date written two ways is one, where the column holds only dates."""
    dates = dates_of(values)
    return values if dates is None else dates


def _panel_column(values: pd.Series) -> _Column | None:
    """values as a unit or a time: text, dates or whole numbers, none missing, with two rows a value on average."""
    if values.hasnans:
        return None
    kind = _time_kind(values)
    if kind is None and pd.api.types.is_numeric_dtype(values):
        return None
    codes, distinct = pd.factorize(by_date(values) if kind == _DATE else values)
    if 2 * len(distinct) > len(codes):
        return None
    returns = bool(np.bincount(codes).min() > 1)
    return _Column(str(values.name), codes, len(distinct), _CATEGORY if kind is None else kind, returns)


def suggest_panel(table: Table) -> Panel | None:
    """The first pair of table's columns, in column order, that together identify every row as P2.2 describes: a unit
    column of categories or whole numbers with two or more rows a value on average, and a time column of whole numbers
    or dates, every value of which appears in more than one row. Of two whole-number columns the one with more
    distinct values is the unit. None when no pair does. Compares columns only (rule 4)."""
    frame = table.frame
    found = [c for c in (_panel_column(frame[name]) for name in frame.columns) if c is not None][:_PAIR_COLUMNS]
    for pair in combinations(found, 2):
        # Of two whole-number columns with as many values, the one that can't be a time is the unit.
        unit, time = sorted(pair, key=lambda c: (c.kind, -c.distinct if c.kind == _WHOLE else 0, c.returns))
        if unit.kind == _DATE or time.kind == _CATEGORY or not time.returns:
            continue
        if unit.distinct * time.distinct < len(frame):
            continue
        cells = unit.codes * time.distinct + time.codes
        if not (pd.Series(cells[:_PAIR_ROWS]).duplicated().any() or pd.Series(cells).duplicated().any()):
            return {"unit": unit.name, "time": time.name}
    return None


def _repeats(units: pd.Series, periods: pd.Series) -> pd.Index:
    """The rows that share a unit and period with another; a row missing either can't."""
    units, periods = by_date(units), by_date(periods)
    known = units.notna() & periods.notna()
    pairs = pd.DataFrame({"unit": units[known], "period": periods[known]})
    return pairs.index[pairs.duplicated(keep=False)]


def panel_shape(frame: pd.DataFrame, declared: Panel) -> PanelShape:
    """What the cleaned frame's panel is, declared in the frame's names: {units, rowsPerUnit: [fewest, average, most],
    noUnit, periods}, rowsPerUnit [0, 0, 0] when no row has a unit; periods is None without a time column, otherwise
    {count, balanced, repeats, noTime}. noUnit, repeats and noTime are {count, rows}, rows the first 100 positions.
    Raises EngineError("not-a-time", column=...) for a time column of anything but whole numbers or dates."""
    units = by_date(column(frame, declared["unit"]))
    counts = units.value_counts()
    shape = {
        "units": len(counts),
        "rowsPerUnit": [int(counts.min()), float(counts.mean()), int(counts.max())] if len(counts) else [0, 0, 0],
        "noUnit": some_rows(frame.index[units.isna()]),
        "periods": None,
    }
    if declared["time"] is None:
        return shape
    periods = column(frame, declared["time"])
    if _time_kind(periods) is None:
        raise EngineError(
            "not-a-time",
            f"{declared['time']} can't be the time column: a period is a whole number or a date, and it holds other "
            "values.",
            column=declared["time"],
        )
    periods = by_date(periods)
    seen = periods[units.notna()].nunique()
    held = periods.groupby(units).nunique()
    return shape | {
        "periods": {
            "count": seen,
            "balanced": bool(len(counts)) and bool((held == seen).all()),
            "repeats": some_rows(_repeats(units, periods)),
            "noTime": some_rows(frame.index[periods.isna()]),
        }
    }


def repeated_rows(frame: pd.DataFrame, blocks: list[CleanBlock], declared: Panel) -> dict:
    """The health check's repeats: {count, rows, handled}, the rows of the data as loaded that share a unit and period
    with another, declared in loaded names with a time column. handled: after blocks no row does."""
    unit, time = declared["unit"], declared["time"]
    repeats = _repeats(column(frame, unit), column(frame, time))
    cleaned, _ = apply_pipeline(frame, blocks)
    left = _repeats(cleaned[renamed(unit, blocks)], cleaned[renamed(time, blocks)])
    return some_rows(repeats) | {"handled": bool(len(repeats)) and left.empty}


def constant_within(frame: pd.DataFrame, names: list[str], unit: str) -> dict[str, bool]:
    """For each named column, whether it never changes within a unit."""
    units = by_date(column(frame, unit)).dropna()
    columns = pd.DataFrame({name: by_date(frame[name]) for name in names}).loc[units.index]
    changes = changes_within(columns, units.to_numpy())
    return {name: not changes[name] for name in names}
