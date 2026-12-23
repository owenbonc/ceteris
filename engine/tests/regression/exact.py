"""The Wald F in exact rational arithmetic, and the designs it judges the engine's by. A float is an exact rational, so
the reference sees the very numbers the engine does and has no rounding of its own. For a panel model it sees the data
before the transform, and the share of its unit's average each row keeps, so the transform is judged with the F; the
variance components that share comes from are judged in test_panel.py."""

import math
from collections.abc import Iterator
from fractions import Fraction
from functools import partial
from typing import NamedTuple

import numpy as np

SE_TYPES = ["classical", "HC0", "HC1", "HC2", "HC3", "cluster"]


class Design(NamedTuple):
    family: str
    y: np.ndarray
    x: np.ndarray  # the regressors, without the constant
    groups: np.ndarray
    restrictions: np.ndarray  # on the constant's coefficient, then each regressor's
    values: np.ndarray
    spread: float  # the outcome's SD over the smallest residual SD a tested effect rests on
    keep: np.ndarray | None = None  # a panel model's, by the units in groups: 0 under fixed effects
    few: bool = False  # the tested effects are as many as the clusters whose rows alone identify them, or more


def transformed(columns: np.ndarray, units: np.ndarray, keep: np.ndarray) -> np.ndarray:
    """What a panel model fits, in the columns' own arithmetic."""
    average = np.empty_like(columns)
    for unit in np.unique(units):
        average[units == unit] = columns[units == unit].sum(axis=0) / int((units == unit).sum())
    return columns - average + keep[:, None] * average


def _exactly(values: np.ndarray) -> np.ndarray:
    return np.array([Fraction(float(v)) for v in values.flat], dtype=object).reshape(values.shape)


def _integers(columns: np.ndarray) -> tuple[np.ndarray, list[int]]:
    """Each column of fractions times the smallest number that makes it whole, and those numbers."""
    scales = [math.lcm(*(v.denominator for v in column)) for column in columns.T]
    whole = [[int(v * scale) for v in column] for column, scale in zip(columns.T, scales, strict=True)]
    return np.array(whole, dtype=object).T, scales


def _solve(a: np.ndarray, b: np.ndarray) -> tuple[Fraction, np.ndarray | None]:
    """a's determinant, and the solution of a @ z = b, None when a is singular."""
    m = [[Fraction(v) for v in (*left, *right)] for left, right in zip(a, b, strict=True)]
    k, determinant = len(m), Fraction(1)
    for i in range(k):
        pivot = next((row for row in range(i, k) if m[row][i]), None)
        if pivot is None:
            return Fraction(0), None
        if pivot != i:
            m[i], m[pivot], determinant = m[pivot], m[i], -determinant
        determinant *= m[i][i]
        m[i] = [v / m[i][i] for v in m[i]]
        for row in range(k):
            if row != i and m[row][i]:
                m[row] = [v - m[row][i] * w for v, w in zip(m[row], m[i], strict=True)]
    return determinant, np.array([row[k:] for row in m], dtype=object)


class Exact:
    """A design's exact fit, whose Wald F under each SE type f gives."""

    def __init__(self, design: Design) -> None:
        x, y = _exactly(np.column_stack([np.ones(len(design.y)), design.x])), _exactly(design.y[:, None])
        absorbed = 0
        if design.keep is not None:
            keep = _exactly(design.keep)
            x, y = transformed(x, design.groups, keep), transformed(y, design.groups, keep)
            if not design.keep.any():
                x[:, 0], absorbed = Fraction(1), len(np.unique(design.groups)) - 1
        # Whole numbers throughout: each column's scale divides out of the F.
        x, scales = _integers(x)
        y, (unit,) = _integers(y)
        rows = [
            [*(Fraction(float(v)) * s for v, s in zip(row, scales, strict=True)), Fraction(float(value)) * unit]
            for row, value in zip(design.restrictions, design.values, strict=True)
        ]
        rows = np.array([[int(v * max(w.denominator for w in row)) for v in row] for row in rows], dtype=object)
        r, target = rows[:, :-1], rows[:, -1]
        determinant, inverse = _solve(x.T @ x, np.eye(x.shape[1], dtype=object))
        self.det = int(determinant)
        assert self.det, "the design is exactly collinear"
        adjugate = np.array([[int(v * self.det) for v in row] for row in inverse], dtype=object)
        self.groups = design.groups
        self.n, self.k, self.q = *x.shape, len(r)
        self.left = self.n - self.k - absorbed  # the error variance's degrees of freedom
        b = adjugate @ (x.T @ y)
        # Each below is its value times det.
        self.gap = r @ b[:, 0] - target * self.det
        self.residuals = y[:, 0] * self.det - (x @ b)[:, 0]
        self.weights = x @ (adjugate @ r.T)
        self.middle = r @ adjugate @ r.T
        self.spare = np.array([self.det - row @ (adjugate @ row) for row in x], dtype=object)  # 1 - leverage

    def covariance(self, se: str) -> np.ndarray | None:
        """The restrictions' covariance; None when a row's leverage is 1, where HC2 and HC3 divide zero by zero."""
        n, k, det = self.n, self.k, self.det
        if se == "classical":
            return self.middle * Fraction(self.residuals @ self.residuals, self.left * det**3)
        scores = self.residuals[:, None] * self.weights
        scale = Fraction(1, det**4)
        if se == "cluster":
            scores = np.array([scores[self.groups == g].sum(axis=0) for g in np.unique(self.groups)], dtype=object)
            scale *= Fraction(len(scores) * (n - 1), (len(scores) - 1) * (n - k))
        if se == "HC1":
            scale *= Fraction(n, n - k)
        if se in ("HC2", "HC3"):
            if not all(self.spare):
                return None
            power = {"HC2": 1, "HC3": 2}[se]
            shares = np.array([Fraction(det, int(spare)) ** power for spare in self.spare], dtype=object)
            return scores.T @ (scores * shares[:, None]) * scale
        return scores.T @ scores * scale

    def f(self, se: str) -> float | None:
        """None when there is no F: the covariance is singular, or isn't defined."""
        covariance = self.covariance(se)
        if covariance is None:
            return None
        gap = np.array([Fraction(int(v), self.det) for v in self.gap], dtype=object)
        _, solved = _solve(covariance, gap[:, None])
        return None if solved is None else float(gap @ solved[:, 0] / self.q)


def _pick(rng: np.random.Generator, slopes: int, size: int) -> np.ndarray:
    return np.sort(rng.choice(slopes, size, replace=False))


def _tested(
    rng: np.random.Generator, x: np.ndarray, slopes: np.ndarray, b: np.ndarray
) -> tuple[np.ndarray, np.ndarray]:
    """Restrictions on slopes: each is zero, or as often each equals a value and two of them are weighed together."""
    r = np.zeros((len(slopes), x.shape[1] + 1))
    r[np.arange(len(slopes)), slopes + 1] = 1
    if rng.random() < 0.5:
        return r, np.zeros(len(slopes))
    if len(slopes) > 1:
        # Weights in the regressors' own units, as a user weighs them.
        r[0, slopes[1] + 1] = -(2.0 ** np.round(np.log2(np.std(x[:, slopes[1]]) / np.std(x[:, slopes[0]]))))
    return r, r[:, 1:] @ (b * rng.uniform(0.5, 1.5, len(b)))


def _regress(rng: np.random.Generator, family: str, x: np.ndarray, noise: float, level: float) -> Design:
    n, k = x.shape
    b = rng.normal(size=k) / x.std(axis=0)
    errors = noise * rng.normal(size=n)
    y = level + x @ b + errors
    r, values = _tested(rng, x, _pick(rng, k, rng.integers(1, k + 1)), b)
    groups = np.arange(n) % max(k + 3, n // 4)
    return Design(family, y, x, groups, r, values, float(y.std() / errors.std()))


def _dummies(rng: np.random.Generator, family: str, group: np.ndarray, y: np.ndarray) -> Design:
    """A dummy for each group but the first, some or all of them tested."""
    cells = int(group.max())
    x = (group[:, None] == np.arange(1, cells + 1)) * 1.0
    slopes = np.arange(cells) if rng.random() < 0.5 else _pick(rng, cells, rng.integers(1, cells + 1))
    r, values = _tested(rng, x, slopes, np.zeros(cells))
    within = min(y[group == g].std() for g in range(cells + 1) if np.ptp(y[group == g]))
    # Clusters within a group, so that each group's outcome varies between them as it does between rows.
    return Design(family, y, x, np.arange(len(y)) // 2, r, values, float(y.std() / within))


def _scales(rng: np.random.Generator) -> Design:
    n, k = rng.integers(12, 61), rng.integers(1, 6)
    return _regress(rng, "scales", rng.normal(size=(n, k)) * 10.0 ** rng.uniform(-9, 9, k), 1, 0)


def _collinear(rng: np.random.Generator) -> Design:
    n, k = rng.integers(12, 61), rng.integers(2, 6)
    x = rng.normal(size=(n, k))
    x[:, 1] = x[:, 0] + 10.0 ** rng.uniform(-12, 0) * x[:, 1]
    return _regress(rng, "collinear", x, 10.0 ** rng.uniform(-3, 1), 10.0 ** rng.uniform(0, 6))


def _years(rng: np.random.Generator) -> Design:
    n = rng.integers(16, 61)
    year = rng.integers(1960, 2020) + rng.permutation(np.arange(n) % rng.integers(8, 40)).astype(float)
    x = np.column_stack([year, year**2, year**3][: rng.integers(2, 4)])
    middle = (year - year.mean()) / year.std()
    level = 10.0 ** rng.uniform(0, 5)
    y = level + middle - 0.5 * middle**2 + rng.normal(size=n)
    r, values = _tested(rng, x, _pick(rng, x.shape[1], rng.integers(1, x.shape[1] + 1)), np.zeros(x.shape[1]))
    return Design("years", y, x, np.arange(n) // 3, r, values, float(y.std()))


def _groups(rng: np.random.Generator) -> np.ndarray:
    cells = rng.integers(2, 6)
    return np.sort(np.concatenate([np.repeat(np.arange(cells), 4), rng.integers(0, cells, rng.integers(4, 40))]))


def _fixed(rng: np.random.Generator) -> Design:
    """One to three groups of one fixed outcome each, beside groups whose SDs differ by up to 1e8."""
    group = _groups(rng)
    cells = group.max() + 1
    sds = 10.0 ** rng.uniform(0, rng.uniform(0, 8), cells)
    sds[rng.permutation(cells)[: rng.integers(1, min(cells, 4))]] = 0
    y = rng.normal(20, 4, cells).round(1)[group] + sds[group] * rng.normal(size=len(group))
    return _dummies(rng, "fixed groups", group, y)


def _zero_one(rng: np.random.Generator) -> Design:
    group = _groups(rng)
    share = rng.choice([0, 0.4, 1], group.max() + 1)
    y = (rng.random(len(group)) < share[group]) * 1.0
    y[0], y[1] = 0, 1
    return _dummies(rng, "0/1 outcome", group, y)


def _spreads(rng: np.random.Generator) -> Design:
    group = _groups(rng)
    sds = 10.0 ** rng.uniform(0, rng.uniform(0, 10), group.max() + 1)
    y = rng.normal(size=group.max() + 1)[group] + sds[group] * rng.normal(size=len(group))
    return _dummies(rng, "group SDs", group, y)


def _both(rng: np.random.Generator) -> Design:
    """Nearly collinear regressors, with errors that vary far more in half of the rows than in the others."""
    n = rng.integers(16, 61)
    x = rng.normal(size=(n, rng.integers(2, 4)))
    x[:, 1] = x[:, 0] + 10.0 ** rng.uniform(-6, 0) * x[:, 1]
    half = np.arange(n) % 2 == 0
    errors = rng.normal(size=n) * np.where(half, 10.0 ** rng.uniform(0, 8), 1)
    y = x.sum(axis=1) + errors
    r, values = _tested(rng, x, _pick(rng, x.shape[1], rng.integers(1, x.shape[1] + 1)), np.ones(x.shape[1]))
    return Design("both", y, x, np.arange(n) // 2, r, values, float(y.std() / errors[~half].std()))


def _events(rng: np.random.Generator) -> Design:
    """Dummies for periods of the same few clusters, beside a regressor that varies: more of them than clusters have no
    F under clustered SEs."""
    clusters, periods = rng.integers(8, 12), rng.integers(4, 6)
    cluster, period = np.repeat(np.arange(clusters), periods), np.tile(np.arange(periods), clusters)
    dummies, count = rng.integers(1, 5), rng.integers(2, 5)
    treated = cluster < count
    x = np.column_stack([(treated & (period == p)) * 1.0 for p in range(dummies)])
    if rng.random() < 0.5:
        x = np.column_stack([x, rng.normal(size=len(cluster))])
    y = rng.normal(size=clusters)[cluster] + rng.normal(size=len(cluster))
    r, values = _tested(rng, x, np.arange(dummies), np.zeros(x.shape[1]))
    return Design("same clusters", y, x, cluster, r, values, 1.0, few=dummies >= count)


def _leverage(rng: np.random.Generator) -> Design:
    """One row far out on a regressor, or the only one a dummy marks."""
    n, k = rng.integers(12, 61), rng.integers(1, 5)
    x = rng.normal(size=(n, k))
    if rng.random() < 0.5:
        x[:, 0] = np.arange(n) == 3
    else:
        x[3, 0] = 10.0 ** rng.uniform(1, 5)
    return _regress(rng, "leverage", x, 1, 0)


def _panel(
    rng: np.random.Generator,
    kind: str,
    family: str,
    units: np.ndarray,
    x: np.ndarray,
    y: np.ndarray,
    b: np.ndarray,
    smallest: float,
    *,
    every: int | None = None,
    few: bool = False,
) -> Design:
    """y on x by fixed (fe) or random effects (re), whose units' own variance is 1e-2 to 1e8 times the rows'.
    smallest: the least residual SD a tested effect rests on. every: test the first so many slopes, not some."""
    keep = np.zeros(len(y))
    if kind == "re":
        keep = np.sqrt(1 / (1 + np.bincount(units)[units] * 10.0 ** rng.uniform(-2, 8)))
    k = x.shape[1]
    slopes = _pick(rng, k, rng.integers(1, k + 1)) if every is None else np.arange(every)
    r, values = _tested(rng, x, slopes, b)
    changes = transformed((y - y.mean())[:, None], units, keep)
    return Design(f"{kind} {family}", y, x, units, r, values, float(changes.std() / smallest), keep, few)


def _uneven(rng: np.random.Generator, units: int) -> tuple[np.ndarray, np.ndarray]:
    """Each row's unit and period, the units having 1 to 6 rows."""
    rows = np.append(rng.integers(1, 7, units - 2), [4, 5])
    return np.repeat(np.arange(units), rows), np.concatenate([np.arange(count) for count in rows])


def _moving(rng: np.random.Generator, units: np.ndarray, k: int) -> np.ndarray:
    """Regressors whose differences between units are up to 1e4 times their changes within one."""
    between = rng.normal(size=(units.max() + 1, k)) * 10.0 ** rng.uniform(-1, 4, k)
    return between[units] + rng.normal(size=(len(units), k))


def _outcome(rng: np.random.Generator, units: np.ndarray, explained: np.ndarray, noise: float) -> np.ndarray:
    """explained plus errors, a level up to 1e6 and unit effects up to 1e4 times the errors."""
    effects = rng.normal(size=units.max() + 1) * noise * 10.0 ** rng.uniform(-1, 4)
    return 10.0 ** rng.uniform(0, 6) + effects[units] + explained + noise * rng.normal(size=len(units))


def _panel_scales(rng: np.random.Generator, kind: str) -> Design:
    units, _ = _uneven(rng, rng.integers(9, 15))
    k = rng.integers(1, 5)
    scales = 10.0 ** rng.uniform(-9, 9, k)
    x, b = _moving(rng, units, k) * scales, rng.normal(size=k) / scales
    return _panel(rng, kind, "scales", units, x, _outcome(rng, units, x @ b, 1), b, 1)


def _panel_collinear(rng: np.random.Generator, kind: str) -> Design:
    units, _ = _uneven(rng, rng.integers(9, 15))
    k, noise = rng.integers(2, 5), 10.0 ** rng.uniform(-3, 1)
    x, b = _moving(rng, units, k), rng.normal(size=k)
    x[:, 1] = x[:, 0] + 10.0 ** rng.uniform(-12, 0) * rng.normal(size=len(units))
    return _panel(rng, kind, "collinear", units, x, _outcome(rng, units, x @ b, noise), b, noise)


def _panel_years(rng: np.random.Generator, kind: str) -> Design:
    units, period = _uneven(rng, rng.integers(9, 15))
    year = (rng.integers(1960, 2015) + rng.integers(0, 10, units.max() + 1)[units] + period).astype(float)
    x = np.column_stack([year, year**2, year**3][: rng.integers(2, 4)])
    middle = (year - year.mean()) / year.std()
    return _panel(rng, kind, "years", units, x, _outcome(rng, units, middle, 1), np.zeros(x.shape[1]), 1)


def _late(rng: np.random.Generator, kind: str) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Each row's unit and group, and dummies by group for each unit's last row or, as only random effects can hold, for
    every group but the first."""
    cells = rng.integers(2, 5)
    units = np.repeat(np.arange(4 * cells), rng.integers(2, 6, 4 * cells))
    group = units % cells
    if kind == "re" and rng.random() < 0.5:
        return units, group, (group[:, None] == np.arange(1, cells)) * 1.0
    late = np.append(units[1:] != units[:-1], True)
    return units, group, ((group[:, None] == np.arange(cells)) & late[:, None]) * 1.0


def _panel_groups(rng: np.random.Generator, kind: str) -> Design:
    """Groups of units whose SDs differ by up to 1e10, some of one fixed outcome."""
    units, group, x = _late(rng, kind)
    cells = group.max() + 1
    sds = 10.0 ** rng.uniform(0, rng.uniform(0, 10), cells)
    if rng.random() < 0.5:
        sds[rng.permutation(cells)[: rng.integers(1, cells)]] = 0
    y = rng.normal(20, 4, cells).round(1)[group] + sds[group] * rng.normal(size=len(group))
    return _panel(rng, kind, "groups", units, x, y, np.zeros(x.shape[1]), sds[sds > 0].min())


def _panel_zero_one(rng: np.random.Generator, kind: str) -> Design:
    units, group, x = _late(rng, kind)
    share = rng.choice([0, 0.4, 1], group.max() + 1)
    y = (rng.random(len(group)) < share[group]) * 1.0
    y[0], y[1] = 0, 1
    return _panel(rng, kind, "0/1 outcome", units, x, y, np.zeros(x.shape[1]), 0.1)


def _panel_events(rng: np.random.Generator, kind: str) -> Design:
    """Dummies for periods of the same few units, beside a regressor that varies in every unit."""
    count, periods = rng.integers(8, 12), rng.integers(5, 7)
    units, period = np.repeat(np.arange(count), periods), np.tile(np.arange(periods), count)
    dummies, treated = rng.integers(1, 5), rng.integers(2, 5)
    kept = (units <= treated) | (rng.random(len(units)) < 0.8)
    # Coded without a gap, as the engine codes units: a unit may have lost every row.
    units, period = np.unique(units[kept], return_inverse=True)[1], period[kept]
    x = np.column_stack([*((units < treated) & (period == p) for p in range(dummies)), rng.normal(size=len(units))])
    y = _outcome(rng, units, np.zeros(len(units)), 1)
    b = np.zeros(dummies + 1)
    return _panel(rng, kind, "same units", units, x, y, b, 1, every=dummies, few=dummies >= treated)


FAMILIES = [_scales, _collinear, _years, _fixed, _zero_one, _spreads, _both, _events, _leverage]
PANEL_FAMILIES = [_panel_scales, _panel_collinear, _panel_years, _panel_groups, _panel_zero_one, _panel_events]


def designs(each: int) -> Iterator[Design]:
    """each designs of every family, the panel ones under each estimator, the same ones in every run."""
    panels = [partial(family, kind=kind) for family in PANEL_FAMILIES for kind in ("fe", "re")]
    for number, family in enumerate([*FAMILIES, *panels]):
        rng = np.random.default_rng(number)
        for _ in range(each):
            yield family(rng)
