"""Which columns of a built frame the data show, row by row, are built from the columns rule 5 hides, and which of
them the user may release: SPEC 5.1's closed list, and nothing else. Columns are compared with columns only, never with
an outcome (rule 4).
"""

from collections.abc import Callable, Iterable
from copy import copy
from typing import Literal

import numpy as np
import pandas as pd

from .column_recipes import matches, power_of, rescale, rounding_errors, screened_rows
from .contracts import BuiltFromFocusResult
from .regression.least_squares import scaled

type _Rows = np.ndarray | slice
type _Form = Callable[[np.ndarray, np.ndarray], tuple[np.ndarray, np.ndarray]]
type _Kind = Literal["exact", "nested"] | None
_ALL = slice(None)
# A product's first pass reads every this-many-th row of its support, which rules out most columns at little cost.
_QUICK = 16
# Rows a relation must hold on beyond those that fix it, before it can't be chance. The instrument rules (P2.3) ask as
# many rows in a stretch, or tosses of a coin that all come up heads.
BEYOND_CHANCE = 10
# A whole-number column needs this many values where it is compared before matching a rounded multiple can't be chance.
_ROUNDED_VALUES = 10


def built_from(frame: pd.DataFrame, focus: list[str], released: Iterable[str] = ()) -> BuiltFromFocusResult:
    """built: the frame's other columns, in its order, built from focus or from a column found built from it, after the
    releases; releasable: those only the releasable rule hides with nothing released (5.1)."""
    return relations(frame, decimals=True)(focus, released)


def relations(frame: pd.DataFrame, *, decimals: bool = False) -> Callable[..., BuiltFromFocusResult]:
    """built_from on one frame, whose columns are read once however many times it is asked. A column's rounding comes
    from its steps (P2.3); decimals: a relation that shows only by its decimals counts too, as for what rule 5 hides.
    any_units, of an answer: whether a product counts whatever units its columns are in."""
    read = _Columns(frame)
    if any(read.missing_codes.values()):
        read.uncoded = _Columns(read.without_codes())
    if decimals:
        for columns in filter(None, (read, read.uncoded)):
            columns.read_decimals()
    return lambda focus, released=(), any_units=False: _found(read, focus, released, any_units)


def _found(read: _Columns, focus: list[str], released: Iterable[str], any_units: bool) -> BuiltFromFocusResult:
    frame = read.frame
    seeds = [name for name in focus if name in frame.columns]
    columns = read.asked(seeds, any_units)
    exact = columns.grow(set(seeds), lambda c, h: columns.kind(c, h) == "exact")
    hidden = columns.grow(exact, lambda c, h: columns.kind(c, h) is not None)
    free = set(released)

    def joins_after_release(c: str, h: str) -> bool:
        return columns.kind(c, h) == "exact" or (c not in free and columns.kind(c, h) is not None)

    after = columns.grow(set(seeds), joins_after_release)
    return {
        "built": [name for name in frame.columns if name in after and name not in focus],
        "releasable": [name for name in frame.columns if name in hidden and name not in exact],
    }


def both_present(frame: pd.DataFrame, a: str, b: str) -> pd.DataFrame:
    """a and b on the rows where both have a value; a code for a missing value that both share is none."""
    rows = frame[[a, b]].dropna()
    if not all(pd.api.types.is_numeric_dtype(rows[name]) for name in (a, b)):
        return rows
    x, y = (_missing_codes(column) for column in rows.to_numpy(float).T)
    return rows[~_shared_codes(x, y, np.ones(len(rows), dtype=bool))]


def _missing_codes(x: np.ndarray) -> dict[float, np.ndarray]:
    """The rows of each code for a missing value in x: nines alone, as 99999, -9 or 99.9, farther from every other value
    than those lie from each other. A code is keyed as single precision stores it, so it is one in either precision."""
    found: dict[float, np.ndarray] = {}
    left = np.where(np.isfinite(x), x, np.nan)
    while True:
        for end in {least_or_most(left, initial=np.nan) for least_or_most in (np.fmin.reduce, np.fmax.reduce)}:
            if not any(set(f"{abs(end):.{digits}g}".replace(".", "")) == {"9"} for digits in (7, 15)):
                continue
            others = left[np.isfinite(left) & (left != end)]
            if others.size and np.abs(others - end).min() > np.ptp(others) > 0:
                found[float(np.float32(end))] = left == end
                left[left == end] = np.nan
                break
        else:
            return found


def _go_together(code: float, rows: np.ndarray, others: dict[float, np.ndarray], both: np.ndarray) -> list[np.ndarray]:
    """The rows of each code of another column that is the same one, on a common row, or that is on exactly the same of
    the rows where both columns have a value."""
    on = rows & both
    return [
        held
        for other, held in others.items()
        if on.any() and (np.array_equal(on, held & both) or (other == code and (on & held).any()))
    ]


def _shared_codes(x: dict[float, np.ndarray], y: dict[float, np.ndarray], both: np.ndarray) -> np.ndarray:
    """The rows of the codes that go together in two columns; none when too few of the rows in both would be left."""
    coded = np.zeros(both.size, dtype=bool)
    for code, rows in x.items():
        for held in _go_together(code, rows, y, both):
            coded |= rows | held
    return coded if (both & ~coded).sum() >= BEYOND_CHANCE + 2 else np.zeros(both.size, dtype=bool)


def _same(x: np.ndarray, error: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    return x, error


def _log(x: np.ndarray, error: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    # log moves most, by -log(1 - e/x), when x was rounded up by e, and without limit when x may have been 0.
    with np.errstate(divide="ignore", invalid="ignore"):
        logs = np.log(np.where(x > 0, x, np.nan))
        return logs, np.where(x > error, -np.log1p(-error / x), np.inf)


def _square(x: np.ndarray, error: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    return tuple(part.ravel() for part in power_of(x, error, 2))


def _cube(x: np.ndarray, error: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    return tuple(part.ravel() for part in power_of(x, error, 3))


_FORMS: list[_Form] = [_same, _log, _square, _cube]


def _affine(y: np.ndarray, y_error: np.ndarray, u: np.ndarray, u_error: np.ndarray) -> bool | None:
    """Whether y = a + bu with b not 0 on every row where both are present, within both roundings; None when those rows
    can't tell. The rows where u is least and most bound b."""
    both = np.isfinite(y) & np.isfinite(u) & np.isfinite(u_error)
    y, y_error, u, u_error = y[both], y_error[both], u[both], u_error[both]
    if y.size < BEYOND_CHANCE + 2:
        return None
    i, j = u.argmin(), u.argmax()
    span, span_error = u[j] - u[i], u_error[i] + u_error[j]
    if not span > span_error:
        return None
    b = (y[j] - y[i]) / span
    b_error = (y_error[i] + y_error[j] + abs(b) * span_error) / (span - span_error)
    tolerance = y_error + y_error[i] + (abs(b) + b_error) * (u_error + u_error[i]) + b_error * np.abs(u - u[i])
    # Rules most columns out in one pass, before the search for a line.
    if not (np.abs(y - y[i] - b * (u - u[i])) <= tolerance).all():
        return False
    # A b that rounding can't tell from 0 leaves y as good as constant, which is no recipe.
    if not abs(b) > b_error:
        return None
    return _in_a_line(y - y[i], y_error, u - u[i], u_error, b - b_error, b + b_error)


def _in_a_line(y: np.ndarray, y_error: np.ndarray, u: np.ndarray, u_error: np.ndarray, low: float, high: float) -> bool:
    """Whether one line with a slope between low and high, of one sign, passes within both roundings of every row."""

    def apart(b: float) -> float:
        """How far the line that passes nearest every row at this slope is out of reach."""
        off, reach = y - b * u, y_error + abs(b) * u_error
        return float((off - reach).max() - (off + reach).min())

    # apart falls and then rises with the slope, so each pass drops the third its least isn't in: 100 leave one double.
    for _ in range(100):
        left, right = low + (high - low) / 3, high - (high - low) / 3
        a, b = apart(left), apart(right)
        if min(a, b) <= 0:
            return True
        low, high = (low, right) if a < b else (left, high)
    return False


def _one_value(codes: np.ndarray) -> bool:
    present = codes[codes >= 0]
    return bool(present.size) and present.min() == present.max()


def _whole(values: np.ndarray) -> bool:
    """Whether they are whole numbers but for rounding, not all 0."""
    whole = np.round(values)
    return bool(whole.any() and (np.abs(values - whole) <= 1e-9).all())


def _scaled(y: np.ndarray, y_error: np.ndarray, u: np.ndarray, u_error: np.ndarray) -> bool:
    """Whether one s > 0 puts every y within a half of s*u, allowing for u's rounding and y's storage."""
    reach = 0.5 + y_error
    # s(u - e) <= y + reach and s(u + e) >= y - reach, each a bound a*s <= b on s.
    a = np.concatenate([u - u_error, -(u + u_error)])
    b = np.concatenate([y + reach, reach - y])
    with np.errstate(divide="ignore", invalid="ignore"):
        bound = b / a
    low, high = bound[a < 0].max(initial=0.0), bound[a > 0].min(initial=np.inf)
    # With no upper bound every u is within its rounding of 0, which any s fits.
    return bool((b[a == 0] >= 0).all() and low <= high and 0 < high < np.inf)


def _bits(flags: np.ndarray) -> np.ndarray:
    """Each row's flags packed into 64-bit words, so a set of columns is a mask."""
    packed = np.packbits(flags, axis=1, bitorder="little")
    words = np.zeros((flags.shape[0], 8 * ((packed.shape[1] + 7) // 8)), dtype=np.uint8)
    words[:, : packed.shape[1]] = packed
    return words.view(np.uint64)


def _enough(*codes: np.ndarray) -> bool:
    """Whether the rows outnumber the combinations of the codes' categories on them by BEYOND_CHANCE."""
    combined = np.zeros(codes[0].size, dtype=np.int64)
    for code in codes:
        combined = combined * (int(code.max(initial=0)) + 1) + code
    return combined.size >= BEYOND_CHANCE + np.unique(combined).size


class _Columns:
    def __init__(self, frame: pd.DataFrame) -> None:
        self.frame, self.steps_only = frame, True
        self.counts = frame.nunique()
        self.varying = [name for name in frame.columns if self.counts[name] > 1]
        numbers = [name for name in frame.columns if pd.api.types.is_numeric_dtype(frame[name])]
        self.index = {name: i for i, name in enumerate(numbers)}
        values = frame[numbers].to_numpy(dtype=float, na_value=np.nan)
        # An infinity is no value a recipe could have made, so it counts as missing. Far from 1, a square would leave a
        # double's range.
        self.values, _ = scaled(np.where(np.isfinite(values), values, np.nan))
        self.errors = rounding_errors(self.values, steps=True, steps_only=True)
        self.probe = screened_rows(len(frame))
        self.present: dict[str, np.ndarray] = {}
        present = {name: self.values[:, i][np.isfinite(self.values[:, i])] for name, i in self.index.items()}
        self.whole = {name: _whole(values) for name, values in present.items()}
        self.groups = [name for name in frame.columns if name not in self.index or (present[name] % 1 == 0).all()]
        # A column of two numbers is a dummy that is 1 at the larger, however the two are coded.
        self.binary = [name for name in self.varying if name in self.index and np.unique(present[name]).size == 2]
        self.flags = {name: self._flag(self.values[:, self.index[name]]) for name in self.binary}
        self.codes: dict[str, np.ndarray] = {}
        self.support: dict[str, np.ndarray] = {}
        self.one_sided: dict[str, tuple[list[str], np.ndarray, np.ndarray]] = {}
        self.by_decimals: _Columns | None = None
        self.decimals_differ = False
        codes = {name: _missing_codes(values[:, i]) for name, i in self.index.items()}
        # Nines that go together with no other column's may be a value, as 99 is a year.
        self.missing_codes = {
            name: {
                code: rows
                for code, rows in own.items()
                if any(
                    _go_together(code, rows, other, self._present(name) & self._present(z))
                    for z, other in codes.items()
                    if z != name and other
                )
            }
            for name, own in codes.items()
        }
        self.uncoded: _Columns | None = None

    def read_decimals(self) -> None:
        self.by_decimals = columns = copy(self)
        columns.steps_only, columns.support = False, {}
        columns.errors = rounding_errors(self.values, steps=True)
        self.decimals_differ = not np.array_equal(self.errors, columns.errors, equal_nan=True)

    @staticmethod
    def _flag(values: np.ndarray) -> np.ndarray:
        """1 where a column of two values takes the larger, 0 where it takes the other and missing where it is."""
        return np.where(np.isfinite(values), values == np.fmax.reduce(values), np.nan)

    def without_codes(self) -> pd.DataFrame:
        """The frame, with each column missing where it holds a code for a missing value."""
        frame = self.frame.copy(deep=False)
        for name, codes in self.missing_codes.items():
            if codes:
                frame[name] = frame[name].mask(np.logical_or.reduce(list(codes.values())))
        return frame

    def asked(self, seeds: list[str], any_units: bool) -> _Columns:
        """These columns, with what they read of the frame, about seeds: a relation depends on the rows seeds reach."""
        columns = copy(self)
        columns.seen = np.zeros(len(self.frame), dtype=bool)
        for name in seeds:
            columns.seen |= self._present(name)
        columns.kinds, columns.any_units = {}, any_units
        columns.by_decimals = self.by_decimals and self.by_decimals.asked(seeds, any_units)
        columns.uncoded = self.uncoded and self.uncoded.asked(seeds, any_units)
        return columns

    def grow(self, start: set[str], joins: Callable[[str, str], object]) -> set[str]:
        hidden, fresh = set(start), list(start)
        while fresh:
            fresh = [c for c in self.varying if c not in hidden and any(joins(c, h) for h in fresh)]
            hidden.update(fresh)
        return hidden

    def kind(self, c: str, h: str) -> _Kind:
        if (c, h) not in self.kinds:
            x, y = (self.missing_codes.get(name, {}) for name in (c, h))
            # As numbers, codes that go together would make the two look alike.
            shared = _shared_codes(x, y, self._present(c) & self._present(h)).any()
            reads = [self.uncoded, self.by_decimals if shared else self]
            kinds = {read.built(c, h) for read in reads if read}
            self.kinds[c, h] = "exact" if "exact" in kinds else "nested" if "nested" in kinds else None
        return self.kinds[c, h]

    def built(self, c: str, h: str) -> _Kind:
        if (self._present(c) & self.seen & ~self._present(h)).any():
            return None
        numbers = c in self.index and h in self.index
        if numbers and (self._made_from(c, h) or self._made_from_by_decimals(c, h)):
            return "exact"
        if c in self.binary:
            return self._dummy(c, h)
        return self._splits(c, h) if c in self.groups else None

    def _made_from(self, c: str, h: str) -> bool:
        return self._one_input(c, h) or self._rounded(c, h) or self._product(c, h)

    def _made_from_by_decimals(self, c: str, h: str) -> bool:
        if not self.by_decimals:
            return False
        # Where both readings give one rounding, only the rounded multiple is left to try.
        return self.by_decimals._made_from(c, h) if self.decimals_differ else self.by_decimals._rounded(c, h)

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
        forms = [(y, x, f) for f in _FORMS[1:] for y, x in ((c, h), (h, c)) if self.counts[x] > 2]
        line = self._fits(c, c, h, _same)
        if line is None:
            # h's values can lie too few roundings apart to bound a slope that c's bound.
            line = self._fits(c, h, c, _same)
        return line is True or any(self._fits(c, *form) for form in forms)

    def _fits(self, c: str, y: str, x: str, form: _Form) -> bool | None:
        def on(rows: _Rows) -> bool | None:
            u, u_error = form(*self._column(x, rows))
            y_values, y_error = self._column(y, rows)
            if self._unexplained(c, rows, np.isfinite(u) & np.isfinite(y_values)):
                return False
            return _affine(y_values, y_error, u, u_error)

        return False if on(self.probe) is False else on(_ALL)

    def _rounded(self, c: str, h: str) -> bool:
        """c holds whole numbers: h, or its log, square or cube, times one constant, rounded on every row."""
        # Read from its steps, a rounded multiple is a line.
        if self.steps_only or not self.whole[c] or self.counts[c] < _ROUNDED_VALUES:
            return False

        def on(rows: _Rows, form: _Form) -> bool:
            y, y_error = self._column(c, rows)
            u, u_error = form(*self._column(h, rows))
            both = np.isfinite(y) & np.isfinite(u)
            if self._unexplained(c, rows, np.isfinite(u)) or (
                rows is _ALL and np.unique(y[both]).size < _ROUNDED_VALUES
            ):
                return False
            y, y_error, u, u_error = y[both], y_error[both], u[both], u_error[both]
            return _scaled(y, y_error, u, u_error) or _scaled(y, y_error, -u, u_error)

        return any(on(self.probe, form) and on(_ALL, form) for form in _FORMS)

    def _product(self, c: str, h: str) -> bool:
        """c is h times another column, in any units if that one takes two values or any_units, and isn't that column
        alone (as when h is 1 wherever it isn't 0)."""
        others = np.array([self.index[z] for z in self.varying if z in self.index and z != c], dtype=int)
        support, two_valued = self._support(c), np.array([name in self.flags for name in self.index])
        for rows in (support[::_QUICK], support, _ALL):
            (y, y_error), (x, x_error) = self._column(c, rows), self._column(h, rows)
            z, z_error = self.values[rows][:, others], self.errors[rows][:, others]
            xz = x[:, None] * z
            spread = (np.abs(x) + x_error)[:, None] * (np.abs(z) + z_error) - np.abs(xz)
            fits = matches(y[:, None], y_error[:, None], xz, spread, evidence=False)
            other = np.flatnonzero(~fits & (two_valued[others] | self.any_units))
            if other.size:
                fits[other] = self._multiples(c, rows, xz[:, other], spread[:, other])
            if rows is _ALL:
                defined = np.isfinite(xz)
                both = np.isfinite(y)[:, None] & defined
                # A product that rounding can't tell from 0 fits any column of numbers small enough.
                told, nonzero = both & (np.abs(xz) > spread), both & (np.abs(y) > y_error)[:, None]
                fits &= (both.sum(axis=0) >= BEYOND_CHANCE) & (told.any(axis=0) | ~nonzero.any(axis=0))
                fits &= ~(np.isfinite(y)[:, None] & self.seen[:, None] & ~defined).any(axis=0)
                fits &= ~matches(y[:, None], y_error[:, None], z, z_error)
                if other.size:
                    fits[other] &= ~self._multiples(c, rows, z[:, other], z_error[:, other])
            others = others[fits]
            if not others.size:
                return False
        return True

    def _multiples(self, c: str, rows: _Rows, f: np.ndarray, f_error: np.ndarray) -> np.ndarray:
        """Per column of f, whether it is c in other units on these rows."""
        scaled_c, spread, multiple = rescale(f, f_error, *self._column(c, rows))
        return matches(f, f_error, scaled_c, spread, evidence=rows is _ALL) & multiple

    def _support(self, c: str) -> np.ndarray:
        """Some of the rows where c isn't 0, the only rows that tell its product's other column apart. The row where c
        is largest comes first, since units are read there."""
        if c not in self.support:
            y, y_error = self._column(c, _ALL)
            rows = np.flatnonzero(np.abs(y) > y_error)
            some = rows[screened_rows(rows.size)]
            self.support[c] = np.append(rows[np.abs(y[rows]).argmax()], some) if rows.size else some
        return self.support[c]

    def _dummy(self, c: str, h: str) -> _Kind:
        """c is 1 exactly where h takes one category, alone or with a category another column names, or is coded with
        its siblings as a category column that splits h's."""
        y = self.flags[c]
        category = self._codes(h)
        rows = np.isfinite(y) & (category >= 0)
        ones = rows & (y == 1)
        if not _one_value(category[ones]):
            return None
        inside = category == category[ones][0]
        if (ones == inside)[rows].all():
            return "exact" if _enough(category[rows]) else None
        if self._narrowed(c, h, rows, ones, inside):
            return "exact"
        return "nested" if self._coded(c, h, rows, ones) else None

    def _narrowed(self, c: str, h: str, rows: np.ndarray, ones: np.ndarray, inside: np.ndarray) -> bool:
        """c's 1s are where h takes its category and another column g one value w: no 0 inside h's category has w and
        some has g, and outside it g takes both w and another value."""
        on, off, outside = np.flatnonzero(ones), np.flatnonzero(rows & inside & ~ones), rows & ~inside
        for group in self.groups:
            codes = self._codes(group)
            if (codes[on] < 0).any() or not _one_value(codes[on]):
                continue
            row = on[codes[on] >= 0][0]
            if group in self.binary and self.values[row, self.index[group]] == 0:
                continue
            value = codes[row]
            if (codes[off] == value).any() or (codes[off] < 0).all():
                continue
            beside = codes[outside]
            both = rows & (codes >= 0)
            if (
                (beside == value).any()
                and ((beside >= 0) & (beside != value)).any()
                and _enough(self._codes(h)[both], codes[both])
            ):
                return True
        return False

    def _coded(self, c: str, h: str, rows: np.ndarray, ones: np.ndarray) -> bool:
        """c and the other 0/1 columns inside one of h's categories that are never 1 where it is code, by each row's
        pattern of them, a category column that splits h's."""
        names, bits, missing = self._one_sided(h)
        own = _bits(np.array([[name == c for name in names]]))[0]
        mask = ~np.bitwise_or.reduce(bits[ones], axis=0) | own
        rows = rows & ~(missing & mask).any(axis=1)
        pattern = bits[rows] & mask
        category = self._codes(h)[rows]
        codes = (
            pd.factorize(pattern[:, 0])[0]
            if pattern.shape[1] == 1
            else np.unique(pattern, axis=0, return_inverse=True)[1].ravel()
        )
        return _nests(codes, category) is not None and _enough(codes)

    def _one_sided(self, h: str) -> tuple[list[str], np.ndarray, np.ndarray]:
        """The 0/1 columns whose 1s are some, not all, of one of h's categories, with each row's 1s and missing values
        among them as bits, read once for every c compared with h."""
        if h not in self.one_sided:
            category = self._codes(h)
            names = []
            for d in self.binary:
                y = self.flags[d]
                ones = (y == 1) & (category >= 0)
                if _one_value(category[ones]) and ((category == category[ones][0]) & (y == 0)).any():
                    names.append(d)
            columns = np.column_stack([self.flags[d] for d in names])
            self.one_sided[h] = names, _bits(columns == 1), _bits(np.isnan(columns))
        return self.one_sided[h]

    def _splits(self, c: str, h: str) -> _Kind:
        """A one-to-one recode of a category column h renames it; a split, or a recode of decimals, nests in it."""
        g, k = self._codes(c), self._codes(h)
        rows = (g >= 0) & (k >= 0)
        nests = _nests(g[rows], k[rows])
        if nests is None or not _enough(g[rows]):
            return None
        return "exact" if nests == "recode" and h in self.groups else "nested"

    def _codes(self, name: str) -> np.ndarray:
        if name not in self.codes:
            self.codes[name] = pd.factorize(self.frame[name])[0]
        return self.codes[name]


def _nests(g: np.ndarray, k: np.ndarray) -> Literal["split", "recode"] | None:
    """Whether every category of g sits inside one of k's and splits at least two of them, or recodes k's one to one."""
    width = int(k.max()) + 1 if k.size else 1
    pairs = np.unique(g * width + k)
    inner, outer = pairs // width, pairs % width
    held = np.bincount(outer)
    held = held[held > 0]
    if np.unique(inner).size != inner.size:
        return None
    if (held > 1).sum() >= 2:
        return "split"
    return "recode" if held.size > 1 and (held == 1).all() else None
