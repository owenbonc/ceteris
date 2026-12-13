"""Which columns of a built frame the data show, row by row, are built from the columns rule 5 hides (5.1).

The mask's own check, apart from the Data step's labels: every column against every hidden one, products and dummies
with every other column, on every row where the inputs are present, to a fixpoint. A first pass on a few rows only
rejects a real mismatch. Columns are compared with columns only, never with an outcome (rule 4).
"""

from collections.abc import Callable

import numpy as np
import pandas as pd

from .io import _FEW_CATEGORIES, _SINGLE, _decimal_places, _error, _matches, _power, _screen

type _Rows = np.ndarray | slice
type _Form = Callable[[np.ndarray, float], tuple[np.ndarray, np.ndarray]]
_ALL = slice(None)
_SCALES = [10.0**k for k in range(-3, 4)]
# A whole-number column needs this many values where it is compared before matching a rounded form can't be chance.
_ROUNDED_VALUES = 10


def built_from(frame: pd.DataFrame, focus: list[str]) -> list[str]:
    """The frame's other columns, in its order, built from focus or from a column found built from it: an affine
    function of one of them or of its log, square or cube, or a column one of them is the log, square or cube of; its
    product with any other column; or a dummy for one of its categories, alone or narrowed by a category of a
    categorical, binary or small-integer column that occurs outside it too, or by a category of a column that splits its
    categories (5.1). A category that only happens to fall inside one of its categories, a constant column, and one only
    equal to its product's or dummy's other column, are not."""
    columns = _Columns(frame)
    hidden = {name for name in focus if name in frame.columns}
    fresh = list(hidden)
    while fresh:
        found = [c for c in columns.varying if c not in hidden and any(columns.built(c, h) for h in fresh)]
        hidden.update(found)
        fresh = found
    return [name for name in frame.columns if name in hidden and name not in focus]


def _same(x: np.ndarray, places: float) -> tuple[np.ndarray, np.ndarray]:
    return x, _error(x, places)


def _log(x: np.ndarray, places: float) -> tuple[np.ndarray, np.ndarray]:
    # log moves most, by -log(1 - e/x), when x was rounded up by e.
    error = _error(x, places)
    with np.errstate(divide="ignore", invalid="ignore"):
        inside = x > error
        return np.log(np.where(inside, x, np.nan)), np.where(inside, -np.log1p(-error / x), np.nan)


def _square(x: np.ndarray, places: float) -> tuple[np.ndarray, np.ndarray]:
    return tuple(part.ravel() for part in _power(x, places, 2))


def _cube(x: np.ndarray, places: float) -> tuple[np.ndarray, np.ndarray]:
    return tuple(part.ravel() for part in _power(x, places, 3))


_FORMS: list[_Form] = [_same, _log, _square, _cube]


def _affine(y: np.ndarray, y_error: np.ndarray, u: np.ndarray, u_error: np.ndarray) -> bool | None:
    """Whether y = a + bu with b not 0 on every row where both are present, within both roundings; None when those rows
    can't tell. a and b come from the rows where u is least and most, with the error that carries."""
    both = np.isfinite(y) & np.isfinite(u) & np.isfinite(u_error)
    y, y_error, u, u_error = y[both], y_error[both], u[both], u_error[both]
    if not y.size:
        return None
    i, j = u.argmin(), u.argmax()
    span, span_error = u[j] - u[i], u_error[i] + u_error[j]
    if not span > span_error:
        return None
    b = (y[j] - y[i]) / span
    b_error = (y_error[i] + y_error[j] + abs(b) * span_error) / (span - span_error)
    tolerance = y_error + y_error[i] + (abs(b) + b_error) * (u_error + u_error[i]) + b_error * np.abs(u - u[i])
    if not (np.abs(y - y[i] - b * (u - u[i])) <= tolerance).all():
        return False
    # A b that rounding can't tell from 0 leaves y as good as constant, which is no recipe.
    return True if abs(b) > b_error else None


def _distinct(codes: np.ndarray) -> int:
    """How many categories the codes hold, counting two for more than one; -1 is missing."""
    present = codes[codes >= 0]
    return 0 if not present.size else 1 if present.min() == present.max() else 2


class _Columns:
    def __init__(self, frame: pd.DataFrame) -> None:
        self.frame = frame
        counts = self.counts = frame.nunique()
        self.varying = [name for name in frame.columns if counts[name] > 1]
        numbers = [name for name in frame.columns if pd.api.types.is_numeric_dtype(frame[name])]
        self.index = {name: i for i, name in enumerate(numbers)}
        values = frame[numbers].to_numpy(dtype=float, na_value=np.nan)
        # An infinity is no value a recipe could have made, so it counts as missing.
        self.values = np.where(np.isfinite(values), values, np.nan)
        self.places = _decimal_places(self.values)
        self.errors = _error(self.values, self.places)
        self.probe = _screen(len(frame))
        present = {name: self.values[:, i][np.isfinite(self.values[:, i])] for name, i in self.index.items()}
        whole = {name: bool((values % 1 == 0).all()) for name, values in present.items()}
        self.binary = {name for name, values in present.items() if np.isin(values, (0, 1)).all()}
        self.groups = [
            name
            for name in frame.columns
            if name not in self.index or (whole[name] and counts[name] <= _FEW_CATEGORIES)
        ]
        self.codes: dict[str, np.ndarray] = {}
        self.support: dict[str, np.ndarray] = {}

    def built(self, c: str, h: str) -> bool:
        numbers = c in self.index and h in self.index
        if numbers and (self._one_input(c, h) or self._rounded(c, h) or self._product(c, h)):
            return True
        return c in self.binary and self._dummy(c, h)

    def _column(self, name: str, rows: _Rows) -> tuple[np.ndarray, np.ndarray]:
        i = self.index[name]
        return self.values[rows, i], self.errors[rows, i]

    def _one_input(self, c: str, h: str) -> bool:
        """c is an affine function of h, or of h's log, square or cube; or h is one of c's log, square or cube."""
        # A column of two values gains nothing from a log, square or cube that its affine forms don't already say.
        forms = [(c, h, _same)] + [(y, x, f) for f in _FORMS[1:] for y, x in ((c, h), (h, c)) if self.counts[x] > 2]
        return any(self._fits(y, x, form) for y, x, form in forms)

    def _fits(self, y: str, x: str, form: _Form) -> bool:
        def on(rows: _Rows) -> bool | None:
            u, u_error = form(self.values[rows, self.index[x]], self.places[self.index[x]])
            return _affine(*self._column(y, rows), u, u_error)

        return on(self.probe) is not False and on(_ALL) is True

    def _rounded(self, c: str, h: str) -> bool:
        """c holds whole numbers: h, or its log, square or cube, times a power of ten, rounded on every row."""
        # Fewer values in either can't hold the values the match needs.
        if self.places[self.index[c]] != 0 or min(self.counts[c], self.counts[h]) < _ROUNDED_VALUES:
            return False

        def on(rows: _Rows, form: _Form, scale: float) -> bool:
            y = self.values[rows, self.index[c]]
            u, u_error = form(self.values[rows, self.index[h]], self.places[self.index[h]])
            both = np.isfinite(y) & np.isfinite(u)
            close = np.abs(y - scale * u) <= 0.5 + scale * u_error + _SINGLE * np.abs(y)
            return bool(close[both].all()) and (rows is not _ALL or np.unique(y[both]).size >= _ROUNDED_VALUES)

        return any(on(self.probe, f, s) and on(_ALL, f, s) for f in _FORMS for s in _SCALES)

    def _product(self, c: str, h: str) -> bool:
        """c is h times another column, and isn't only equal to that column (as when h is 1 wherever it isn't 0)."""
        others = np.array([i for i in self.index.values() if i != self.index[c]], dtype=int)
        for rows in (self.probe, self._support(c), _ALL):
            whole = rows is _ALL
            y, (x, x_error) = self.values[rows, self.index[c]][:, None], self._column(h, rows)
            z, z_error = self.values[rows][:, others], self.errors[rows][:, others]
            spread = (np.abs(x) + x_error)[:, None] * (np.abs(z) + z_error) - np.abs(x)[:, None] * np.abs(z)
            fits = _matches(y, self.places[[self.index[c]]], x[:, None] * z, spread, evidence=whole)
            if whole:
                fits &= ~_matches(y, self.places[[self.index[c]]], z, z_error)
            others = others[fits]
            if not others.size:
                return False
        return True

    def _support(self, c: str) -> np.ndarray:
        """Some of the rows where c isn't 0, the only rows that tell its product's other column apart."""
        if c not in self.support:
            y, y_error = self._column(c, _ALL)
            rows = np.flatnonzero(np.abs(y) > y_error)
            self.support[c] = rows[_screen(rows.size)]
        return self.support[c]

    def _dummy(self, c: str, h: str) -> bool:
        """c is 1 exactly where h takes one category, or where it and a category of another group column meet, when that
        category also occurs outside h's (it narrows h's) or the column splits h's categories."""
        y = self.values[:, self.index[c]]
        category = self._codes(h)
        ones = (y == 1) & (category >= 0)
        if _distinct(category[ones]) != 1:
            return False
        inside = category == category[ones][0]
        present = np.isfinite(y) & (category >= 0)
        if ((y == 1) == inside)[present].all():
            return True
        # Outside h's category c is 0 already, so only the rows inside it tell a combination apart.
        on, off = np.flatnonzero(inside & (y == 1)), np.flatnonzero(inside & (y == 0))
        for group in self.groups:
            if group in (c, h) or _distinct(self._codes(group)[on[_screen(on.size)]]) == 2:
                continue
            codes = self._codes(group)
            if _distinct(codes[on]) == 1:
                value = codes[on][codes[on] >= 0][0]
                if (codes[off] == value).any() or self._copy(c, group):
                    continue
                if (codes[(category >= 0) & ~inside] == value).any() or self._splits(group, h):
                    return True
        return False

    def _splits(self, group: str, h: str) -> bool:
        """Every category of group sits inside one of h's, and at least two of h's hold more than one of group's."""
        g, k = self._codes(group), self._codes(h)
        both = (g >= 0) & (k >= 0)
        width = k.max() + 1
        pairs = np.unique(g[both] * width + k[both])
        inner, outer = pairs // width, pairs % width
        return np.unique(inner).size == inner.size and int((np.bincount(outer) > 1).sum()) >= 2

    def _copy(self, c: str, other: str) -> bool:
        if other not in self.index:
            return False
        x, x_error = self._column(other, _ALL)
        i = self.index[c]
        return bool(_matches(self.values[:, [i]], self.places[[i]], x[:, None], x_error[:, None])[0])

    def _codes(self, name: str) -> np.ndarray:
        if name not in self.codes:
            self.codes[name] = pd.factorize(self.frame[name])[0]
        return self.codes[name]
