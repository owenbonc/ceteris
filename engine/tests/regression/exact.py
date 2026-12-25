"""Least squares and its tests in exact rational arithmetic, and the designs they judge the engine's by. A float is an
exact rational, so the reference sees the very numbers the engine does and has no rounding of its own. For
a panel model it sees the data before the transform, and the share of its unit's average each row keeps, so the
transform is judged with the fit; the variance components that share comes from are judged in test_panel.py."""

from collections.abc import Iterator
from fractions import Fraction
from functools import cache, partial
from math import lcm
from typing import NamedTuple

import numpy as np
import pandas as pd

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
    clusters: np.ndarray | None = None  # what a panel model's SEs are clustered by when it isn't the unit

    @property
    def condition(self) -> float:
        """The condition number of what the model fits: the regressors, net of the constant and scaled."""
        centered = self.x - self.x.mean(axis=0)
        if self.keep is not None:
            centered = transformed(centered, self.groups, self.keep)
            if self.keep.any():
                centered = centered - np.outer(self.keep, self.keep @ centered / (self.keep @ self.keep))
        return np.linalg.cond(centered / np.linalg.norm(centered, axis=0))

    @property
    def difficulty(self) -> float:
        return self.condition * self.spread


def framed(design: Design) -> tuple[pd.DataFrame, list[str]]:
    regressors = [f"x{i}" for i in range(design.x.shape[1])]
    return pd.DataFrame(design.x, columns=regressors).assign(y=design.y, firm=design.groups), regressors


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
    scales = [lcm(*(v.denominator for v in column)) for column in columns.T]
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


def _r2(y: np.ndarray, x: np.ndarray) -> Fraction | None:
    """R-squared of whole numbers y on x, the constant first; None when y never varies or x is collinear."""
    total = Fraction(int(y @ y)) - Fraction(int(y.sum()) ** 2, len(y))
    _, b = _solve(x.T @ x, (x.T @ y)[:, None])
    if b is None:
        return None
    return 1 - (int(y @ y) - b[:, 0] @ (x.T @ y)) / total if total else None


def _ssr(y: np.ndarray, x: np.ndarray) -> Fraction:
    """The residual sum of squares of fractions y on x, whose columns are independent."""
    _, b = _solve(x.T @ x, (x.T @ y)[:, None])
    residuals = y - x @ b[:, 0]
    return residuals @ residuals


def components(design: Design) -> tuple[float, float]:
    """The variances of a panel design's row errors and of its units' own, as xtreg, re takes them by default. Every
    regressor changes within the units, and between them."""
    y, x = _exactly(design.y), _exactly(design.x)
    counts = np.bincount(design.groups)
    none = _exactly(np.zeros(len(y)))
    row = _ssr(transformed(y[:, None], design.groups, none)[:, 0], transformed(x, design.groups, none))
    row /= len(y) - len(counts) - x.shape[1]
    averages = np.array(
        [
            [1, *(columns[design.groups == unit].sum() / int(count) for columns in (*x.T, y))]
            for unit, count in enumerate(counts)
        ],
        dtype=object,
    )
    between = _ssr(averages[:, -1], averages[:, :-1]) / (len(counts) - x.shape[1] - 1)
    return float(row), float(max(0, between - row * sum(Fraction(1, int(count)) for count in counts) / len(counts)))


def _independent(x: np.ndarray) -> int:
    """The rank of whole numbers or fractions."""
    m, rank = [[Fraction(v) for v in row] for row in x], 0
    for column in range(x.shape[1]):
        lead = next((i for i in range(rank, len(m)) if m[i][column]), None)
        if lead is None:
            continue
        m[rank], m[lead] = m[lead], m[rank]
        for i in range(rank + 1, len(m)):
            share = m[i][column] / m[rank][column]
            m[i] = [v - share * w for v, w in zip(m[i], m[rank], strict=True)]
        rank += 1
    return rank


def decided_by_one(design: Design) -> list[bool]:
    """Whether some one cluster's rows alone identify each regressor's coefficient: without them it is a combination of
    the others, the constant or the unit effects included."""
    x = _exactly(np.column_stack([np.ones(len(design.y)), design.x]))
    if design.keep is not None and not design.keep.any():
        x = transformed(x, design.groups, _exactly(design.keep))[:, 1:]
    slopes = range(x.shape[1] - design.x.shape[1], x.shape[1])
    others = [x[design.groups != g] for g in np.unique(design.groups)]
    ranks = [_independent(rows) for rows in others]
    return [
        any(_independent(np.delete(rows, j, axis=1)) == rank for rows, rank in zip(others, ranks, strict=True))
        for j in slopes
    ]


def sparse_panel(seed: int, kind: str) -> Design:
    """8 to 12 units over 3 to 5 periods, whose regressors are 0 but in a unit or two, a dummy or small whole numbers
    there, beside one that varies everywhere."""
    rng = np.random.default_rng(seed)
    count, periods = int(rng.integers(8, 13)), int(rng.integers(3, 6))
    units = np.repeat(np.arange(count), periods)
    x = [rng.integers(-3, 4, len(units))]
    for _ in range(int(rng.integers(1, 5))):
        there = np.isin(units, rng.choice(count, int(rng.integers(1, 3)), replace=False))
        x.append(np.where(there, rng.integers(0, int(rng.integers(2, 5)), len(units)), 0))
    x = np.column_stack(x).astype(float)
    if rng.random() < 0.5:
        # The same model with the terms mixed, so that no column shows whose rows it rests on.
        x = x @ (np.eye(x.shape[1]) + np.triu(rng.integers(0, 2, (x.shape[1],) * 2), 1))
    y = x.sum(axis=1) + rng.normal(size=len(units))
    keep = {"ols": None, "fe": np.zeros(len(units)), "re": np.full(len(units), 0.5)}[kind]
    return Design("sparse", y, x, units, np.eye(x.shape[1] + 1)[1:], np.zeros(x.shape[1]), 1.0, keep)


class Exact:
    """A design's exact fit, whose Wald F under each SE type f gives, and estimates and variances each restriction's
    own."""

    def __init__(self, design: Design) -> None:
        x, y = _exactly(np.column_stack([np.ones(len(design.y)), design.x])), _exactly(design.y[:, None])
        absorbed = 0
        if design.keep is not None:
            keep = _exactly(design.keep)
            x, y = transformed(x, design.groups, keep), transformed(y, design.groups, keep)
            if not design.keep.any():
                x[:, 0], absorbed = Fraction(1), len(np.unique(design.groups)) - 1
        # Whole numbers throughout: each column's scale divides out of the F. The restrictions' numbers are the
        # decimals a user types, and the data's the doubles they are held as.
        x, scales = _integers(x)
        y, (unit,) = _integers(y)
        rows = [
            [*(Fraction(str(v)) * s for v, s in zip(row, scales, strict=True)), Fraction(str(value)) * unit]
            for row, value in zip(design.restrictions, design.values, strict=True)
        ]
        whole = [lcm(*(v.denominator for v in row)) for row in rows]
        rows = np.array([[int(v * scale) for v in row] for row, scale in zip(rows, whole, strict=True)], dtype=object)
        r, target = rows[:, :-1], rows[:, -1]
        determinant, inverse = _solve(x.T @ x, np.eye(x.shape[1], dtype=object))
        self.det = int(determinant)
        assert self.det, "the design is exactly collinear"
        adjugate = np.array([[int(v * self.det) for v in row] for row in inverse], dtype=object)
        self.groups = design.groups if design.clusters is None else design.clusters
        self.x, self.y, self.inverse = x, y[:, 0], inverse
        self.units = np.array([Fraction(unit * scale) for scale in whole], dtype=object)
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

    def estimates(self) -> np.ndarray:
        """Each restriction's combination of the coefficients less its value."""
        return self.gap * Fraction(1, self.det) / self.units

    @cache  # noqa: B019 (an Exact lives as long as its tests)
    def variances(self, se: str) -> np.ndarray | None:
        covariance = self.covariance(se)
        return None if covariance is None else covariance.diagonal() / self.units**2

    def r2(self) -> Fraction:
        return _r2(self.y, self.x)

    def leverage(self) -> np.ndarray:
        return 1 - self.spare * Fraction(1, self.det)

    def vifs(self) -> np.ndarray:
        """Each regressor's."""
        squares = np.array([Fraction(int(c @ c)) - Fraction(int(c.sum()) ** 2, self.n) for c in self.x.T], dtype=object)
        return (squares * self.inverse.diagonal())[1:]

    def influence(self) -> tuple[np.ndarray, np.ndarray]:
        """Cook's distance and the size of the studentized residual estimated without the row, for each row: infinite
        where the model fits the other rows exactly. No leverage may be 1."""
        spare, df = self.spare * Fraction(1, self.det), self.n - self.k
        squares = self.residuals**2 * Fraction(1, self.det**2)
        ssr, scaled = squares.sum(), squares / spare
        cooks = scaled * (1 - spare) / spare / (self.k * ssr / df)
        others = (ssr - scaled) / (df - 1)
        studentized = [float(s / v) ** 0.5 if v else np.inf for s, v in zip(scaled, others, strict=True)]
        return cooks.astype(float), np.array(studentized)

    def breusch_pagan(self) -> Fraction | None:
        """n times the R-squared of the squared residuals on the regressors; None when they never vary."""
        r2 = _r2(self.residuals**2, self.x)
        return None if r2 is None else self.n * r2

    def squares_difficulty(self, design: Design) -> float:
        """How hard rounding makes the squared residuals to explain: the square root of the number of rows times the
        level, and the condition number times the outcome's SD and the largest residual over the residual SD, each over
        the residual SD, all over the squares' SD in units of the residual variance."""
        residuals = np.array([int(v) / self.det for v in self.residuals])
        residuals, outcome = residuals / residuals.std(), self.y.astype(float) / residuals.std()
        carried = abs(outcome.mean()) + design.condition * outcome.std() * np.abs(residuals).max()
        return self.n**0.5 * carried / (residuals**2).std()

    def white(self) -> tuple[int, Fraction | None]:
        """How many of the fitted values and their square add something beyond the constant, and n times the R-squared
        of the squared residuals on those; None when there is none or the squared residuals never vary."""
        adds = min(len(set(self.fitted())) - 1, 2)
        return adds, self.white_on(adds) if adds else None

    def white_on(self, powers: int) -> Fraction | None:
        r2 = _r2(self.residuals**2, np.column_stack([self.fitted() ** power for power in range(powers + 1)]))
        return None if r2 is None else self.n * r2

    def fitted(self) -> np.ndarray:
        """Times det, in the whole numbers y is held in."""
        return self.y * self.det - self.residuals

    def white_spread(self) -> float:
        """The outcome's SD over the fitted values' SD, and over the share of its length their square adds beyond them,
        when it adds anything: what White's test rests on, as Design.spread is for an F."""
        fitted = self.n * self.fitted() - int(self.fitted().sum())
        if not any(fitted):
            return np.inf
        second, third, fourth = (int((fitted**power).sum()) for power in (2, 3, 4))
        share = 1 - Fraction(second**2, self.n * fourth) - Fraction(third**2, second * fourth)
        return float(self.r2() * (share or 1)) ** -0.5

    def reset(self) -> tuple[int, float | None]:
        """How many of the fitted values' square and cube add something to the model, and RESET's F of the two under
        classical SEs, when both do."""
        powers = [self.fitted() ** power for power in (2, 3)]
        full = _r2(self.y, np.column_stack([self.x, *powers]))
        if full is None:
            return int(any(_r2(self.y, np.column_stack([self.x, power])) is not None for power in powers)), None
        return 2, float((full - self.r2()) / 2 / ((1 - full) / (self.n - self.k - 2)))

    def f_difficulty(self, se: str, design: Design) -> float:
        """The condition number times the ratio of the outcome's SD to the smallest residual SD that the SEs of the
        tested effects, or of any combination of them, stand for, small-sample corrections aside: what the F rests on.
        The F must exist."""
        n, k, clusters = self.n, self.k, len(np.unique(self.groups))
        correction = Fraction(n, n - k) if se in ("classical", "HC1") else 1
        if se == "cluster":
            correction = Fraction(clusters * (n - 1), (clusters - 1) * (n - k))
        _, shares = _solve(self.covariance(se) / correction, self.middle * Fraction(1, self.det))
        # The largest of the inverse variances is at most their sum.
        return design.condition * self.y.astype(float).std() * float(shares.trace()) ** 0.5

    def reset_difficulty(self, design: Design) -> tuple[float, float]:
        """What RESET's classical F rests on when the fitted values' square and cube both add something. The condition
        number times the outcome's SD over the fitted values', over the share of their length that the two, or any
        combination of them, add to the model. And f_difficulty once they are in it."""
        fitted = self.n * self.fitted() - int(self.fitted().sum())
        powers = np.column_stack([fitted**2, fitted**3])
        cross, whole = self.x.T @ powers, powers.T @ powers
        _, shares = _solve(whole - cross.T @ self.inverse @ cross, np.diag(whole.diagonal()))
        # The largest of the inverse squared shares is at most their sum.
        own = design.condition * (float(shares.trace()) / float(self.r2())) ** 0.5
        largest = max(abs(fitted))
        z = np.array([v / largest for v in fitted])
        fuller = design._replace(x=np.column_stack([design.x, z**2, z**3]))
        left = 1 - _r2(self.y, np.column_stack([self.x, *(self.fitted() ** power for power in (2, 3))]))
        return own, fuller.condition * float(left) ** -0.5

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


def _base_fixed(rng: np.random.Generator) -> Design:
    """A 0/1 outcome that is the same for everyone in the base group and, as often as not, in others."""
    group = _groups(rng)
    share = rng.choice([0, 0.4, 1], group.max() + 1)
    share[0] = rng.integers(0, 2)
    y = (rng.random(len(group)) < share[group]) * 1.0
    y[-2], y[-1] = 0, 1
    return _dummies(rng, "fixed base group", group, y)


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


FAMILIES = [_scales, _collinear, _years, _fixed, _zero_one, _spreads, _both, _events, _leverage, _base_fixed]
PANEL_FAMILIES = [_panel_scales, _panel_collinear, _panel_years, _panel_groups, _panel_zero_one, _panel_events]


def designs(each: int) -> Iterator[Design]:
    """each designs of every family of OLS, the same ones in every run."""
    for number, family in enumerate(FAMILIES):
        rng = np.random.default_rng(number)
        for _ in range(each):
            yield family(rng)


def panel_designs(each: int) -> Iterator[Design]:
    """each designs of every panel family under each estimator, the same ones in every run."""
    panels = [partial(family, kind=kind) for family in PANEL_FAMILIES for kind in ("fe", "re")]
    for number, family in enumerate(panels, 9):
        rng = np.random.default_rng(number)
        for _ in range(each):
            yield family(rng)


def _large(rng: np.random.Generator) -> int:
    return int(10 ** rng.uniform(2.3, 4.3))


def _raw_years(rng: np.random.Generator) -> Design:
    """4 to 8 raw years with their square and cube, on 200 to 20,000 rows, that explain an outcome well or barely."""
    n, distinct = _large(rng), rng.integers(4, 9)
    year = rng.choice([1980.0, 2010.0]) + rng.permutation(np.arange(n) % distinct)
    middle = (year - year.mean()) / year.std()
    errors = rng.normal(size=n) * (1 + 0.2 * (middle - middle.min()))
    y = 10 + 10.0 ** rng.uniform(-3, 1) * middle + 10.0 ** rng.uniform(-3, 0) * middle**2 + errors
    x = np.column_stack([year, year**2, year**3])
    return Design("raw years", y, x, np.arange(n) // 4, np.eye(3, 4, k=1), np.zeros(3), float(y.std() / errors.std()))


def _paired(rng: np.random.Generator, family: str, x: np.ndarray, fitted: np.ndarray, unit: float) -> Design:
    """Two rows for each of x's, the outcome as far above fitted as below, so that fitted is the exact fit."""
    errors = rng.integers(1, 8, len(x)) * unit
    y, x = np.concatenate([fitted + errors, fitted - errors]), np.vstack([x, x])
    k = x.shape[1]
    spread = float(y.std() / np.concatenate([errors, errors]).std())
    return Design(family, y, x, np.arange(len(y)) // 2, np.eye(k, k + 1, k=1), np.zeros(k), spread)


def _two_values(rng: np.random.Generator) -> Design:
    """Three to eight groups, or raw years and their powers, whose mean outcomes take exactly two values."""
    cells = rng.integers(3, 9)
    group = np.concatenate([np.arange(cells), rng.choice(cells, _large(rng) // 2, p=rng.dirichlet(np.ones(cells)))])
    if cells < 5 and rng.random() < 0.7:
        x = np.column_stack([(rng.choice([1980.0, 2010.0]) + group) ** power for power in range(1, cells)])
    else:
        x = (group[:, None] == np.arange(1, cells)) * 1.0
    means = np.array([0, 1, *rng.integers(0, 2, cells - 2)])
    return _paired(rng, "two fitted values", x, rng.choice([0, 16, 1024]) + means[group] * 1.0, 0.25)


def _nearly_two_values(rng: np.random.Generator) -> Design:
    """Fitted values that lie from 1e-13 to 1e-3 of their SD off two values."""
    n = _large(rng) // 2
    x = np.column_stack([np.arange(n) % rng.choice([2, 10]) == 0, rng.normal(size=n)])
    return _paired(rng, "nearly two fitted values", x, x[:, 0] + 10.0 ** rng.uniform(-13, -3) * x[:, 1], 0.25)


def _barely_fitted(rng: np.random.Generator) -> Design:
    """Nearly collinear regressors that explain next to none of the outcome."""
    n = _large(rng)
    x = rng.normal(size=(n, 2))
    x[:, 1] = x[:, 0] + 10.0 ** rng.uniform(-8, 0) * x[:, 1]
    errors = rng.normal(size=n) * (1 + (x[:, 0] > 0))
    y = 10.0 ** rng.uniform(-4, 0) * x[:, 0] + errors
    return Design(
        "barely fitted", y, x, np.arange(n) // 2, np.eye(2, 3, k=1), np.zeros(2), float(y.std() / errors.std())
    )


def fitted_designs(each: int) -> Iterator[Design]:
    """each designs of every family that is hard for White's test: its answer rests on how the fitted values vary."""
    for number, family in enumerate([_raw_years, _two_values, _nearly_two_values, _barely_fitted]):
        rng = np.random.default_rng([1, number])
        for _ in range(each):
            yield family(rng)


def flat_designs(each: int) -> Iterator[tuple[Design, np.ndarray]]:
    """Groups whose outcomes, typed to one to three decimals, all lie the same distance from their group's mean, so
    that every residual is that distance: each design, and its outcome in whole units of its last decimal, which no
    double rounds. spread is the outcome's level over that distance."""
    rng = np.random.default_rng(2)
    for _ in range(each):
        cells, unit = rng.integers(2, 6), 10 ** rng.integers(1, 4)
        group = np.repeat(np.concatenate([np.arange(cells), rng.integers(0, cells, _large(rng) // 20)]), 2)
        x = (group[:, None] == np.arange(1, cells)) * 1.0
        if rng.random() < 0.5:
            x = np.column_stack([x, np.repeat(rng.normal(size=len(group) // 2), 2)])
        level = rng.choice([0, 15, 500, 50_000, 1_000_000, 10**9, 10**12])
        means = level * unit + rng.integers(-10 * unit, 10 * unit, cells)
        far = rng.integers(1, 5 * unit)
        whole = means[group] + far * np.tile([1, -1], len(group) // 2)
        k, spread = x.shape[1], float(level * unit / far)
        yield Design("flat", whole / unit, x, group, np.eye(k, k + 1, k=1), np.zeros(k), spread), whole.astype(float)


def nearly_flat_designs(each: int) -> Iterator[Design]:
    """Residuals whose size varies by 3e-9 to 1e-4 of itself."""
    rng = np.random.default_rng(3)
    for _ in range(each):
        n = _large(rng) // 20
        x = np.column_stack([np.arange(n) % 3 == 1, np.arange(n) % 3 == 2, rng.normal(size=n)]) * 1.0
        errors = 0.25 * (1 + 10.0 ** rng.uniform(-8.5, -4) * rng.random(n) * (x[:, 2] > 0))
        # In multiples a double adds to a whole number exactly, so that the fitted values are exactly the groups'.
        errors = np.round(errors * 2.0**45) / 2.0**45
        y, x = np.concatenate([x[:, 0] + errors, x[:, 0] - errors]), np.vstack([x, x])
        yield Design("nearly flat", y, x, np.arange(2 * n) // 2, np.eye(3, 4, k=1), np.zeros(3), 3.0)


def leaning_designs(each: int) -> Iterator[Design]:
    """Two regressors that are near copies of each other but for one row, whose leverage is then within 1e-2 to 1e-8
    of 1: the hardest designs for HC2 and HC3, which divide by what is left."""
    rng = np.random.default_rng(4)
    for _ in range(each):
        n, k = rng.integers(12, 61), rng.integers(2, 5)
        x, apart = rng.normal(size=(n, k)), rng.normal(size=n)
        apart[3] = 10.0 ** rng.uniform(1, 4)
        x[:, 1] = x[:, 0] + 10.0 ** rng.uniform(-7, 0) / apart[3] * apart
        yield _regress(rng, "leaning", x, 10.0 ** rng.uniform(-2, 1), 0)


def far_designs(each: int) -> Iterator[Design]:
    """One regressor on 12 to 600 rows, one of them so far out that its leverage is within 1e-4 to 1e-8 of 1. A double
    holds few of each number's digits, so that exact arithmetic on many rows is quick."""
    rng = np.random.default_rng(11)
    for _ in range(each):
        x = rng.normal(size=(int(10 ** rng.uniform(1.1, 2.8)), 1))
        x[3] = 10.0 ** rng.uniform(2, 4) * len(x) ** 0.5
        design = _regress(rng, "far", np.round(x * 2**10) / 2**10, 10.0 ** rng.uniform(-5, 0), 0)
        y = design.y * 10.0 ** rng.uniform(0, 3)
        yield design._replace(y=np.round(y * 2**20) / 2**20, restrictions=np.eye(1, 2, k=1), values=np.zeros(1))


def still_designs(each: int) -> Iterator[Design]:
    """A group whose outcome never varies, and a regressor that varies in it alone, with one row so far out that its
    leverage is within 1e-6 to 1e-8 of 1: that regressor's slope is exactly 0, and so is its SE under robust SEs."""
    rng = np.random.default_rng(5)
    for _ in range(each):
        still, rest = rng.integers(6, 31, 2)
        group = np.repeat([0.0, 1.0], [still, rest])
        lone = np.where(group == 0, rng.normal(size=len(group)), 0)
        lone[2] = 10.0 ** rng.uniform(3.4, 4.4)
        y = np.where(group == 0, round(rng.normal(20, 4), 1), rng.normal(size=len(group)))
        x = np.column_stack([lone, group, group * rng.normal(size=len(group))])[:, : rng.integers(2, 4)]
        k = x.shape[1]
        # The slope alone, or beside the difference between the groups.
        tested = np.eye(k, k + 1, k=1)[: rng.integers(1, 3)]
        yield Design("still", y, x, np.arange(len(y)) // 2, tested, np.zeros(len(tested)), 1.0)


def leveled_designs(each: int) -> Iterator[tuple[Design, np.ndarray]]:
    """Outcomes at a level of 0 to 1e12 with residuals of 1e-4 to 1e3 on 20 to 100,000 rows, as doubles, as decimals or
    0/1, or with residuals of two sizes, so that the outcome takes few values and the level's rounding lines up with
    the regressors. Each design, and its outcome as flat_designs gives it."""
    rng = np.random.default_rng(6)
    for number in range(each):
        n, sd = int(10 ** rng.uniform(1.3, 5 if number % 10 == 0 else 3.5)), 10.0 ** rng.uniform(-4, 3)
        level = rng.choice([0, 1]) * 10.0 ** rng.uniform(0, 12)
        cells = rng.integers(2, 5)
        group = np.concatenate([np.arange(2 * cells) % cells, rng.integers(0, cells, n)])
        x = (group[:, None] == np.arange(1, cells)) * 1.0
        if number % 2:
            x = rng.normal(size=(len(group), rng.integers(1, 4)))
        errors = sd * rng.normal(size=len(group)) * (1 + rng.choice([0, 0.1, 1]) * (x[:, 0] > 0))
        whole = level + x @ (sd * 10.0 ** rng.uniform(-1, 2) * rng.normal(size=x.shape[1])) + errors
        # As many decimals as a double holds at this level, up to three past the residuals' own size.
        held = np.floor(15 - np.log10(np.abs(whole).max()))
        unit = 10.0 ** max(0, min(held, np.ceil(-np.log10(sd)) + rng.integers(1, 4)))
        kind = rng.choice(["double", "decimal", "two sizes", "0/1"])
        if kind == "0/1":
            whole, unit = (rng.random(len(group)) < 0.2 + 0.5 * (x[:, 0] > 0)) * 1.0, 1
        elif kind == "decimal":
            whole = np.round(whole * unit)
        elif kind == "two sizes" and number % 2 == 0:
            size = np.ceil(10 * sd * unit)
            sizes = size + np.ceil(size * rng.choice([0.03, 0.3])) * rng.integers(0, 2, len(group))
            means = np.round(level * unit) + np.round(rng.integers(0, 20, cells) * sd * unit)
            whole = means[group] + sizes * rng.choice([-1, 1], len(group))
        else:
            unit = 1
        if len(set(whole)) < 2:
            continue
        k = x.shape[1]
        yield Design(str(kind), whole / unit, x, group, np.eye(k, k + 1, k=1), np.zeros(k), 1.0), whole


def nearly_level_designs(each: int) -> Iterator[tuple[Design, np.ndarray]]:
    """Residuals whose size varies by 1e-6 to 1e-4 of itself, in step with a dummy, beside a level whose rounding moves
    their squares by 1e-4 to 1e-3 of what they vary by. Each design, and its outcome as flat_designs gives it."""
    rng = np.random.default_rng(7)
    for _ in range(each):
        size, apart, half = 10 ** rng.integers(5, 7), rng.integers(1, 10), _large(rng) // 2
        group, larger = rng.integers(0, 2, (2, half))
        level = round(apart * 10.0 ** rng.uniform(-4, -3) / np.finfo(float).eps)
        errors = size + apart * (larger | group)
        whole = level + 3 * size * np.tile(group, 2) + np.concatenate([errors, -errors])
        x = np.tile(group, 2)[:, None] * 1.0
        yield (
            Design("nearly level", whole / 10, x, np.tile(np.arange(half), 2), np.eye(1, 2, k=1), np.zeros(1), 1.0),
            whole.astype(float),
        )


def copied_designs(each: int, difficulty: float) -> Iterator[Design]:
    """Near copies whose Exact.squares_difficulty is about difficulty, nearly all of it the fit's own."""
    rng = np.random.default_rng(10)
    for _ in range(each):
        a, b, errors = rng.normal(size=(3, _large(rng) // 10))
        spread = float((a + errors).std() / errors.std())
        design = Design("copies", a + errors, a[:, None], np.arange(len(a)), np.eye(2, 3, k=1), np.zeros(2), spread)
        apart = 1e-6
        for _ in range(2):
            design = design._replace(x=np.column_stack([a, a + apart * b]))
            apart *= Exact(design).squares_difficulty(design) / difficulty
        yield design


def leveled_fits(each: int) -> Iterator[tuple[Design, np.ndarray]]:
    """Decimal outcomes at a level of 1 to 1e14, whose fitted values are all the same, take exactly two values or
    three to five, on dummies or regressors that explain nothing. Each design, and its outcome as flat_designs gives
    it. spread is the outcome's level over the SD of its fitted values, or of the outcome where those never vary."""
    rng = np.random.default_rng(9)
    for number in range(each):
        cells, unit, half = rng.integers(3, 6), 10 ** rng.integers(1, 4), _large(rng) // 4
        group = np.concatenate([np.arange(cells), rng.integers(0, cells, half)])
        x = (group[:, None] == np.arange(1, cells)) * 1.0
        size = 10 ** rng.integers(1, 5)
        level = round(10.0 ** rng.uniform(0, 14) * unit) if number % 4 else 0
        means = size * np.array([np.zeros(cells), np.arange(cells) % 2, rng.permutation(cells)][number % 3])
        if number % 6 == 0:
            x = rng.normal(size=(len(group), 2))
        errors = rng.integers(1, 8 * 10 ** rng.integers(0, 4), len(group))
        whole = np.concatenate([level + means[group] + errors, level + means[group] - errors]).astype(float)
        if np.abs(whole).max() > 2**53:
            continue
        fitted = np.tile(means[group], 2)
        spread = float(abs(whole.mean()) / (fitted.std() or whole.std()))
        k = x.shape[1]
        design = Design(
            ["one", "two", "more"][number % 3],
            whole / unit,
            np.vstack([x, x]),
            np.tile(group, 2),
            np.eye(k, k + 1, k=1),
            np.zeros(k),
            spread,
        )
        yield design, whole


def few_cluster_designs(each: int) -> Iterator[Design]:
    """Near copies and three or four clusters, one more than the slopes: a covariance of so few scores is now and then
    close to singular by chance."""
    rng = np.random.default_rng(8)
    for _ in range(each):
        clusters, n = rng.integers(3, 5), rng.integers(100, 1000)
        x = rng.normal(size=(n, clusters - 1))
        x[:, 1] = x[:, 0] + 10.0 ** rng.uniform(-10, -6) * x[:, 1]
        design = _regress(rng, "few clusters", x, 1, 0)
        yield design._replace(groups=np.arange(n) % clusters)


def mixed_designs(each: int) -> Iterator[Design]:
    """Two or three restrictions, each weighing together regressors whose SDs are up to 1e18 apart in the same small
    whole numbers, and as often as not the constant's coefficient beside regressors far from zero. Their values are
    zeros, small whole numbers or what the restrictions come to in the fit, typed to 15 digits."""
    rng = np.random.default_rng(12)
    for _ in range(each):
        n, k = rng.integers(12, 61), rng.integers(2, 5)
        x = rng.normal(size=(n, k)) * 10.0 ** rng.choice([rng.uniform(-9, 9, k), rng.choice([-9, 9], k)])
        far = rng.random() < 0.5
        x += far * 10.0 ** rng.uniform(0, 9, k) * x.std(axis=0)
        design = _regress(rng, "mixed", x, 1, 0)
        weights = rng.integers(-3, 4, (rng.integers(2, min(k, 3) + 1), k + 1)) * 1.0
        weights[:, 0] *= far
        if np.linalg.matrix_rank(weights) < len(weights):
            continue
        slopes = np.linalg.pinv((x - x.mean(axis=0)) / x.std(axis=0)) @ design.y / x.std(axis=0)
        fitted = weights @ np.array([design.y.mean() - x.mean(axis=0) @ slopes, *slopes])
        fitted = np.array([float(f"{value:.15g}") for value in fitted])
        values = [np.zeros(len(weights)), rng.integers(-3, 4, len(weights)) * 1.0, fitted][rng.integers(0, 3)]
        yield design._replace(restrictions=weights, values=values)


def mixed_panels(each: int, kind: str) -> Iterator[Design]:
    """As mixed_designs, on panels: two or three restrictions that weigh together regressors whose SDs are up to 1e18
    apart. What random effects keeps of a unit's average is the engine's to say, so every row's is left at 0."""
    rng = np.random.default_rng(14)
    for _ in range(each):
        units, _ = _uneven(rng, rng.integers(9, 15))
        k = rng.integers(2, 5)
        moving = _moving(rng, units, k)
        weights = rng.integers(-3, 4, (rng.integers(2, min(k, 3) + 1), k + 1)) * 1.0
        weights[:, 0] = 0
        if np.linalg.matrix_rank(weights) < len(weights):
            continue
        x = moving * 10.0 ** rng.choice([rng.uniform(-9, 9, k), rng.choice([-9, 9], k)])
        y = _outcome(rng, units, moving @ rng.normal(size=k), 1)
        values = rng.integers(-3, 4, len(weights)) * float(rng.integers(0, 2))
        yield Design(kind, y, x, units, weights, values, 1.0, np.zeros(len(y)))


def decimal_designs(each: int) -> Iterator[tuple[Design, int]]:
    """Two to five restrictions on four to six regressors, whose SDs are as often as not up to 1e18 apart, and the 10 or
    100 that divides their whole numbers into the decimals of one or two places a user types. In turn the restrictions
    are sound, one of them is a combination of the others ("repeats") or it is one but for its value ("contradicts")."""
    rng = np.random.default_rng(13)
    for number in range(each):
        family = ["sound", "repeats", "contradicts"][number % 3]
        k, places = rng.integers(4, 7), rng.integers(1, 3)
        q = rng.integers(2, min(k, 5) + 1)
        sds = 10.0 ** rng.uniform(-9, 9, k) if rng.random() < 0.5 else np.ones(k)
        design = _regress(rng, family, rng.normal(size=(20, k)) * sds, 1, 0)
        whole = rng.integers(-3 * 10**places, 3 * 10**places + 1, (q, k + 2)) * (rng.random((q, k + 2)) < 0.7)
        whole[:, 0], whole[:, -1] = 0, whole[:, -1] * (rng.random() < 0.5)
        if family != "sound":
            whole[-1] = rng.integers(-3, 4, q - 1) @ whole[:-1]
            whole[-1, -1] += family == "contradicts"
        weights = whole[:, :-1]
        if not weights.any(axis=1).all() or (np.linalg.matrix_rank(weights) == q) != (family == "sound"):
            continue
        order = rng.permutation(q)
        yield design._replace(restrictions=weights[order], values=whole[order, -1]), 10**places
