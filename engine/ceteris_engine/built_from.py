"""Which columns of a built frame the data show, row by row, are built from the columns rule 5 hides (5.1).

The hidden set starts at the names asked about and grows to a fixpoint. A column c joins it when, on the rows where it
and a hidden column h are both present, c is:
- a line in h: a + b*f(h), with b not 0 and f the identity, log, square or cube; or h is a + b*f(c); or c holds at
  least ten whole numbers, each a power of ten times f(h), rounded;
- a product: h times another varying number column, and not merely equal to that column;
- a dummy: 1 exactly where h takes one category; or where h takes category A and another category column a category B
  it names (a 0/1 column's 1, any value of any other), when A without B, B without A, and neither all occur (married
  women, when married men, single women and single men exist);
- a category column, h being 0/1 or text: every category of c sits inside one of h's, and c renames h's categories or
  splits at least two of them (status splits sex). A 0/1 c whose 1s are some of one of h's categories counts as the
  category column it codes with the other such 0/1 columns that are never 1 where it is.
A relation counts only on ten rows more than the values it fits by itself, two for a line and one per combination of
categories for a dummy or a category column, so a column present on a few rows is built from nothing. Nor does it count
when c has a value where h, or the form of h compared, has none, on a row a name asked about is present on: there c
carries something h doesn't (the log of a women-only wage doesn't hide wage).

Where the data can't tell a built column from a control, the rule shows it, because 5.1 shows a category only one group
holds and these data are the same: a category only one of h's groups holds (a nurse, when only women are nurses; west
under south, beside north), a group's rows where a 0/1 column is 0 (single women as women times one minus married),
a product whose other factor isn't loaded, and a rounded form with fewer than ten values (a bin). The user names those
by hand. Columns are compared with columns only, never with an outcome (rule 4).
"""

from collections.abc import Callable

import numpy as np
import pandas as pd

from .io import _FEW_CATEGORIES, _SINGLE, _decimal_places, _error, _matches, _power, _screen

type _Rows = np.ndarray | slice
type _Form = Callable[[np.ndarray, float], tuple[np.ndarray, np.ndarray]]
_ALL = slice(None)
_SCALES = 10.0 ** np.arange(-3, 4)
# A product's first pass reads every this-many-th row of its support, which rules out most columns at little cost.
_QUICK = 16
# Rows a relation must hold on beyond those that fix it, before it can't be chance.
_ROWS = 10
# A whole-number column needs this many values where it is compared before matching a rounded form can't be chance.
_ROUNDED_VALUES = 10


def built_from(frame: pd.DataFrame, focus: list[str]) -> list[str]:
    """The frame's other columns, in its order, built from focus or from a column found built from it, by the rule
    above."""
    seeds = [name for name in focus if name in frame.columns]
    columns = _Columns(frame, seeds)
    hidden = set(seeds)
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
    if y.size < _ROWS + 2:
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


def _enough(*codes: np.ndarray) -> bool:
    """Whether the rows outnumber the combinations of the codes' categories on them by _ROWS."""
    combined = np.zeros(codes[0].size, dtype=np.int64)
    for code in codes:
        combined = combined * (int(code.max(initial=0)) + 1) + code
    return combined.size >= _ROWS + np.unique(combined).size


class _Columns:
    def __init__(self, frame: pd.DataFrame, seeds: list[str]) -> None:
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
        self.present: dict[str, np.ndarray] = {}
        self.seen = np.zeros(len(frame), dtype=bool)
        for name in seeds:
            self.seen |= self._present(name)
        present = {name: self.values[:, i][np.isfinite(self.values[:, i])] for name, i in self.index.items()}
        whole = {name: bool((values % 1 == 0).all()) for name, values in present.items()}
        self.binary = [name for name in self.varying if name in self.index and np.isin(present[name], (0, 1)).all()]
        self.groups = [
            name
            for name in frame.columns
            if name not in self.index or (whole[name] and counts[name] <= _FEW_CATEGORIES)
        ]
        self.codes: dict[str, np.ndarray] = {}
        self.support: dict[str, np.ndarray] = {}
        self.one_sided: dict[str, list[str]] = {}

    def built(self, c: str, h: str) -> bool:
        if (self._present(c) & self.seen & ~self._present(h)).any():
            return False
        numbers = c in self.index and h in self.index
        if numbers and (self._one_input(c, h) or self._rounded(c, h) or self._product(c, h)):
            return True
        if c in self.binary:
            return self._dummy(c, h)
        categories = h in self.binary or (h in self.groups and h not in self.index)
        return categories and c in self.groups and self.counts[c] <= _FEW_CATEGORIES and self._splits(c, h)

    def _present(self, name: str) -> np.ndarray:
        if name not in self.present:
            i = self.index.get(name)
            self.present[name] = (
                np.isfinite(self.values[:, i]) if i is not None else self.frame[name].notna().to_numpy()
            )
        return self.present[name]

    def _unexplained(self, c: str, rows: _Rows, defined: np.ndarray) -> bool:
        """Whether c has a value on a row the names asked about reach where the form it is compared with has none."""
        return bool((np.isfinite(self.values[rows, self.index[c]]) & self.seen[rows] & ~defined).any())

    def _column(self, name: str, rows: _Rows) -> tuple[np.ndarray, np.ndarray]:
        i = self.index[name]
        return self.values[rows, i], self.errors[rows, i]

    def _one_input(self, c: str, h: str) -> bool:
        """c is an affine function of h, or of h's log, square or cube; or h is one of c's log, square or cube."""
        # A column of two values gains nothing from a log, square or cube that its affine forms don't already say.
        forms = [(c, h, _same)] + [(y, x, f) for f in _FORMS[1:] for y, x in ((c, h), (h, c)) if self.counts[x] > 2]
        return any(self._fits(c, y, x, form) for y, x, form in forms)

    def _fits(self, c: str, y: str, x: str, form: _Form) -> bool:
        def on(rows: _Rows) -> bool | None:
            u, u_error = form(self.values[rows, self.index[x]], self.places[self.index[x]])
            y_values, y_error = self._column(y, rows)
            if self._unexplained(c, rows, np.isfinite(u) & np.isfinite(y_values)):
                return False
            return _affine(y_values, y_error, u, u_error)

        return on(self.probe) is not False and on(_ALL) is True

    def _rounded(self, c: str, h: str) -> bool:
        """c holds whole numbers: h, or its log, square or cube, times a power of ten, rounded on every row."""
        if self.places[self.index[c]] != 0 or min(self.counts[c], self.counts[h]) < _ROUNDED_VALUES:
            return False

        def on(rows: _Rows, form: _Form, scales: np.ndarray) -> np.ndarray:
            """Which of the scales fit on the rows."""
            y = self.values[rows, self.index[c]]
            u, u_error = form(self.values[rows, self.index[h]], self.places[self.index[h]])
            both = np.isfinite(y) & np.isfinite(u)
            if self._unexplained(c, rows, np.isfinite(u)) or (
                rows is _ALL and np.unique(y[both]).size < _ROUNDED_VALUES
            ):
                return np.zeros(scales.size, dtype=bool)
            y, u, u_error = y[both, None], u[both, None], u_error[both, None]
            return (np.abs(y - scales * u) <= 0.5 + scales * u_error + _SINGLE * np.abs(y)).all(axis=0)

        for form in _FORMS:
            scales = _SCALES[on(self.probe, form, _SCALES)]
            if scales.size and on(_ALL, form, scales).any():
                return True
        return False

    def _product(self, c: str, h: str) -> bool:
        """c is h times another column, and isn't only equal to that column (as when h is 1 wherever it isn't 0)."""
        others = np.array([self.index[z] for z in self.varying if z in self.index and z != c], dtype=int)
        places, support = self.places[[self.index[c]]], self._support(c)
        for rows in (support[::_QUICK], support, _ALL):
            y, (x, x_error) = self.values[rows, self.index[c]][:, None], self._column(h, rows)
            z, z_error = self.values[rows][:, others], self.errors[rows][:, others]
            xz = x[:, None] * z
            spread = (np.abs(x) + x_error)[:, None] * (np.abs(z) + z_error) - np.abs(x)[:, None] * np.abs(z)
            fits = _matches(y, places, xz, spread, evidence=False)
            if rows is _ALL:
                defined = np.isfinite(xz)
                fits &= (np.isfinite(y) & defined).sum(axis=0) >= _ROWS
                fits &= ~(np.isfinite(y) & self.seen[:, None] & ~defined).any(axis=0)
                fits &= ~_matches(y, places, z, z_error)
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
        """c is 1 exactly where h takes one category, alone or with a category another column names, or is coded with
        its siblings as a category column that splits h's."""
        y = self.values[:, self.index[c]]
        category = self._codes(h)
        rows = np.isfinite(y) & (category >= 0)
        ones = rows & (y == 1)
        if _distinct(category[ones]) != 1:
            return False
        inside = category == category[ones][0]
        if (ones == inside)[rows].all():
            return _enough(category[rows])
        return self._narrowed(c, h, rows, ones, inside) or self._coded(c, h, rows, ones)

    def _narrowed(self, c: str, h: str, rows: np.ndarray, ones: np.ndarray, inside: np.ndarray) -> bool:
        """c is 1 where h takes its category and another column a category it names, each occurring without the other,
        and rows outside both occur too."""
        # Outside h's category c is 0 already, so only the rows inside it tell a combination apart.
        on, off, outside = np.flatnonzero(ones), np.flatnonzero(rows & inside & ~ones), rows & ~inside
        for group in self.groups:
            codes = self._codes(group)
            if group in (c, h) or _distinct(codes[on[_screen(on.size)]]) == 2 or _distinct(codes[on]) != 1:
                continue
            row = on[codes[on] >= 0][0]
            if group in self.binary and self.values[row, self.index[group]] != 1:
                continue
            value = codes[row]
            if (codes[off] == value).any() or (codes[off] < 0).all():
                continue
            beside = codes[outside]
            if (beside == value).any() and ((beside >= 0) & (beside != value)).any():
                both = rows & (codes >= 0)
                return _enough(self._codes(h)[both], codes[both])
        return False

    def _coded(self, c: str, h: str, rows: np.ndarray, ones: np.ndarray) -> bool:
        """c and the other 0/1 columns inside one of h's categories that are never 1 where it is code, by each row's
        pattern of them, a category column that splits h's."""
        category = self._codes(h)
        siblings = [d for d in self._one_sided(h) if d != c and not (self.values[ones, self.index[d]] == 1).any()]
        coded = self.values[:, [self.index[name] for name in (c, *siblings)]]
        rows = rows & np.isfinite(coded).all(axis=1)
        if _distinct(category[rows & ~(coded == 1).any(axis=1)]) == 2:
            return False
        pattern = np.unique(coded[rows], axis=0, return_inverse=True)[1].ravel()
        return _splits_codes(pattern, category[rows]) and _enough(pattern)

    def _one_sided(self, h: str) -> list[str]:
        """The 0/1 columns whose 1s are some, not all, of one of h's categories."""
        if h not in self.one_sided:
            category = self._codes(h)
            self.one_sided[h] = []
            for d in self.binary:
                y = self.values[:, self.index[d]]
                ones = (y == 1) & (category >= 0)
                if _distinct(category[ones]) == 1 and ((category == category[ones][0]) & (y == 0)).any():
                    self.one_sided[h].append(d)
        return self.one_sided[h]

    def _splits(self, c: str, h: str) -> bool:
        g, k = self._codes(c), self._codes(h)
        rows = (g >= 0) & (k >= 0)
        return _splits_codes(g[rows], k[rows]) and _enough(g[rows])

    def _codes(self, name: str) -> np.ndarray:
        if name not in self.codes:
            self.codes[name] = pd.factorize(self.frame[name])[0]
        return self.codes[name]


def _splits_codes(g: np.ndarray, k: np.ndarray) -> bool:
    """Every category of g sits inside one of k's, and g renames k's or splits at least two of them."""
    width = int(k.max()) + 1 if k.size else 1
    pairs = np.unique(g * width + k)
    inner, outer = pairs // width, pairs % width
    held = np.bincount(outer)
    held = held[held > 0]
    return np.unique(inner).size == inner.size and ((held > 1).sum() >= 2 or (held.size > 1 and (held == 1).all()))
