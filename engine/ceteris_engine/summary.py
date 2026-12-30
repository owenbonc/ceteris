"""Summary (5.3)."""

import math
from typing import Any

import numpy as np
import pandas as pd

from .clean import column, numbers
from .contracts import ColumnRef, SummaryResult
from .io import cell, dates_of, iso_dates
from .regression.least_squares import scaled

EPS = np.finfo(float).eps


def summarize(
    frame: pd.DataFrame, columns: list[ColumnRef], correlate: list[str], scatter: list[tuple[str, str]]
) -> SummaryResult:
    """Statistics and a histogram or frequency table per column (by the kind the user gave it), the correlation
    table of the correlate columns, and the points of each scatter pair."""
    for name in correlate:
        numbers(frame, name)
    matrix = correlations(frame[correlate].astype(float).to_numpy())
    return {
        "columns": [_summary(frame, ref["name"], ref["kind"]) for ref in columns],
        "correlations": {"columns": correlate, "matrix": [[_stat(r) for r in row] for row in matrix]},
        "scatter": [_points(frame, x, y) for x, y in scatter],
    }


def correlations(columns: np.ndarray) -> np.ndarray:
    """The correlation of each pair of columns over the rows that have both, NaN where one never varies or holds an
    infinity; 0 where it is no larger than rounding could have made it (5.3)."""
    # Each column in one stretch of memory: five times faster on pairs of 100,000 rows.
    columns = np.asfortranarray(columns)
    known = ~np.isnan(columns.T)
    whole = known.all(axis=1)
    matrix = np.empty((len(known),) * 2)
    matrix[np.ix_(whole, whole)] = _of_whole_rows(columns[:, whole])
    for i in np.flatnonzero(~whole):
        for j in range(len(known)):
            if whole[j] or j <= i:
                both = known[i] & known[j]
                pair = np.array([columns[both, i], columns[both, j]]).T
                matrix[i, j] = matrix[j, i] = _of_whole_rows(pair)[0, 1]
    return matrix


def _of_whole_rows(columns: np.ndarray) -> np.ndarray:
    if not columns.size:
        return np.full((columns.shape[1],) * 2, np.nan)
    near = scaled(columns)[0]
    with np.errstate(invalid="ignore", divide="ignore"):
        centered = near - near.mean(axis=0)
        # The first mean's rounding is most of what a level far above a column's spread leaves in a product.
        centered -= centered.mean(axis=0)
        sizes = np.where(near.min(axis=0) < near.max(axis=0), np.linalg.norm(centered, axis=0), np.nan)
        return of_centered(centered, sizes, np.linalg.norm(near, axis=0))


def of_centered(centered: np.ndarray, sizes: np.ndarray, before: np.ndarray) -> np.ndarray:
    """correlations of columns whose means are out already, from their norms now and before anything was taken out."""
    matrix = centered.T @ centered / np.outer(sizes, sizes)
    rounding = 8 * EPS * before / sizes
    least = np.minimum(np.add.outer(rounding, rounding), 1e-5 / math.sqrt(len(centered)))
    matrix[np.abs(matrix) <= least] = 0
    return np.clip(matrix, -1, 1)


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
        "whole": bool((x.dropna() % 1 == 0).all()),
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
