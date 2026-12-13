"""Summary (5.3)."""

import math
from typing import Any

import numpy as np
import pandas as pd

from . import EngineError
from .clean import column
from .contracts import ColumnRef, SummaryResult
from .io import cell


def summarize(
    frame: pd.DataFrame, columns: list[ColumnRef], correlate: list[str], scatter: list[tuple[str, str]]
) -> SummaryResult:
    """Statistics and a histogram or frequency table per column (by the kind the user gave it), the correlation
    table of the correlate columns, and the points of each scatter pair."""
    for name in correlate:
        _numbers(frame, name)
    matrix = frame[correlate].astype(float).corr().to_numpy()
    return {
        "columns": [_summary(frame, ref["name"], ref["kind"]) for ref in columns],
        "correlations": {"columns": correlate, "matrix": [[_stat(r) for r in row] for row in matrix]},
        "scatter": [_points(frame, x, y) for x, y in scatter],
    }


def _summary(frame: pd.DataFrame, name: str, kind: str) -> dict[str, Any]:
    values = column(frame, name)
    counts = {"name": name, "count": int(values.notna().sum()), "missing": int(values.isna().sum())}
    if kind == "categorical":
        frequencies = [{"value": cell(value), "count": int(n)} for value, n in values.value_counts().items()]
        return {"kind": "categorical", **counts, "frequencies": frequencies}
    if kind not in ("numeric", "binary"):
        return {"kind": "other", **counts}
    x = _numbers(frame, name)
    q1, median, q3 = x.quantile([0.25, 0.5, 0.75])
    finite = x[np.isfinite(x)]
    bars, edges = np.histogram(finite, bins=2 if kind == "binary" else "sturges") if len(finite) else ([], [])
    return {
        "kind": "numeric",
        **counts,
        "mean": _stat(x.mean()),
        "sd": _stat(x.std()),
        "min": _stat(x.min()),
        "q1": _stat(q1),
        "median": _stat(median),
        "q3": _stat(q3),
        "max": _stat(x.max()),
        "histogram": {"edges": [float(edge) for edge in edges], "counts": [int(n) for n in bars]},
    }


def _points(frame: pd.DataFrame, x: str, y: str) -> dict[str, Any]:
    xs, ys = _numbers(frame, x).to_numpy(), _numbers(frame, y).to_numpy()
    both = np.isfinite(xs) & np.isfinite(ys)
    return {"x": x, "y": y, "xs": xs[both].tolist(), "ys": ys[both].tolist()}


def _numbers(frame: pd.DataFrame, name: str) -> pd.Series:
    values = column(frame, name)
    if not pd.api.types.is_numeric_dtype(values):
        raise EngineError("bad-request", f"{name} holds text, so it has no mean, histogram or correlation.")
    return values.astype(float)


def _stat(value: float) -> float | None:
    """A statistic as JSON carries it: None when there is none, such as the sd of one value."""
    return float(value) if math.isfinite(value) else None
