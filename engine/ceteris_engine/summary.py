"""Summary (5.3)."""

import math
from typing import Any

import numpy as np
import pandas as pd

from .clean import column, numbers
from .contracts import ColumnRef, SummaryResult
from .io import cell, dates_of, iso_dates
from .regression.wald import FAR, scaled


def summarize(
    frame: pd.DataFrame, columns: list[ColumnRef], correlate: list[str], scatter: list[tuple[str, str]]
) -> SummaryResult:
    """Statistics and a histogram or frequency table per column (by the kind the user gave it), the correlation
    table of the correlate columns, and the points of each scatter pair."""
    for name in correlate:
        numbers(frame, name)
    values = frame[correlate].astype(float).to_numpy()
    matrix = pd.DataFrame(values).corr().to_numpy(copy=True)
    # Any number far from 1, not only a column's largest: the rows a pair shares can leave that one out. In Pyodide a
    # missing value's power is arbitrary.
    for i in np.flatnonzero((np.abs(np.frexp(np.nan_to_num(values))[1]) > FAR).any(axis=0)):
        for j in range(len(correlate)):
            both = values[~np.isnan(values[:, [i, j]]).any(axis=1)][:, [i, j]]
            matrix[i, j] = matrix[j, i] = pd.DataFrame(scaled(both)[0]).corr().iloc[0, 1]
    return {
        "columns": [_summary(frame, ref["name"], ref["kind"]) for ref in columns],
        "correlations": {"columns": correlate, "matrix": [[_stat(r) for r in row] for row in matrix]},
        "scatter": [_points(frame, x, y) for x, y in scatter],
    }


def _summary(frame: pd.DataFrame, name: str, kind: str) -> dict[str, Any]:
    values = column(frame, name)
    counts = {"name": name, "count": int(values.notna().sum()), "missing": int(values.isna().sum())}
    if kind == "categorical":
        found = values.value_counts()
        if (dates := dates_of(values)) is not None:
            # A date written two ways is one category, written as it most often is.
            written = pd.Series(found.index, iso_dates(found.index))
            found = dates.value_counts()
            found.index = written[~written.index.duplicated()][found.index]
        frequencies = [
            {"value": cell(value), "count": int(n), "share": float(n / counts["count"])} for value, n in found.items()
        ]
        return {"kind": "categorical", **counts, "frequencies": frequencies}
    if kind not in ("numeric", "log", "binary"):
        return {"kind": "other", **counts}
    x = numbers(frame, name)
    near, power = scaled(x.astype(float).to_numpy())
    near = pd.Series(near)
    q1, median, q3 = x.quantile([0.25, 0.5, 0.75])
    finite = x[np.isfinite(x)]
    bars, edges = _histogram(finite, 2 if kind == "binary" else "sturges") if len(finite) else ([], [])
    return {
        "kind": "numeric",
        **counts,
        "mean": _stat(np.ldexp(near.mean(), power)),
        "sd": _stat(np.ldexp(near.std(), power)),
        "min": _stat(x.min()),
        "q1": _stat(q1),
        "median": _stat(median),
        "q3": _stat(q3),
        "max": _stat(x.max()),
        "histogram": {
            "edges": [float(edge) for edge in edges],
            "counts": [int(n) for n in bars],
            "shares": [float(n / len(finite)) for n in bars],
        },
    }


def _histogram(finite: pd.Series, bins: int | str) -> tuple[Any, Any]:
    try:
        with np.errstate(over="ignore", invalid="ignore"):
            return np.histogram(finite, bins=bins)
    except ValueError:
        # Too close together or too far apart for doubles to space the bars' edges, so one bar holds every value.
        return [len(finite)], [finite.min(), finite.max()]


def _points(frame: pd.DataFrame, x: str, y: str) -> dict[str, Any]:
    xs, ys = numbers(frame, x).to_numpy(), numbers(frame, y).to_numpy()
    both = np.isfinite(xs) & np.isfinite(ys)
    return {"x": x, "y": y, "xs": xs[both].tolist(), "ys": ys[both].tolist()}


def _stat(value: float) -> float | None:
    return float(value) if math.isfinite(value) else None
