"""Least squares on an orthonormal basis of the regressors, and what takes a fit's rounding out.

export.replication writes these definitions' source into ceteris_replication.py, so the app and the script share one
fit: each needs only what that file imports and the constants replication gives it."""

from collections.abc import Callable
from math import sumprod
from typing import NamedTuple

import numpy as np
from scipy.linalg import solve_triangular

# In Pyodide, against blocks of 1,024 rows, the worst F found is at least 5 times nearer the exact one, and a fit of
# 100,000 rows on 20 regressors takes 0.11 s in place of 0.07.
BLOCK_ROWS = 64
# Below this share of the SSR left without a row, or of a row's leverage left under 1, a difference of near equals
# loses too much of the row's influence numbers to rounding, so Check fits the model again without the row. Lower, their
# rounding passes 1e-5 (at 1e-6 it does); at 1, every row of a large sample is a fit of its own.
REFIT = 1e-3
# From this share of the lengths they rest on, a fit's rounding shows in its numbers and can hide a row without which
# the model fits exactly, so it is taken out: an exact product for every row and term, seconds on a large model and
# again for each fit without a row.
CORRECT = 1e-8
# With its rounding taken out, a fit's fitted values lie off the regressors' span by at most this many of a double's
# last digits of the outcome's length, under 1 as measured on a million rows; within the span they can be 200 off.
LEFT = 8
# The most exact products that take a fit's rounding out. Each leaves what was there times the condition number and a
# double's precision: as measured up to the largest condition number a model can have, a third changes no number.
PASSES = 2
# A column whose largest number lies over 2 to this power, or under 1 over that, is taken nearer 1 before anything is
# squared: a fit multiplies up to four of its numbers together, some a double's precision times the largest.
FAR = 150
# A row or a cluster whose share of a direction of the model is this close to 1 alone identifies it.
ALONE = 1 - 1e-8


def scaled(columns: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """columns, each whose numbers lie far from 1 over the power of two that takes its largest just under 1, and those
    powers, 0 for the rest. No digit changes but in numbers next to nothing beside the largest, no square of which then
    leaves a double's range."""
    largest = np.maximum(np.fmax.reduce(columns, initial=0), -np.fmin.reduce(columns, initial=0))
    powers = np.frexp(largest)[1]
    powers = np.where(np.abs(powers) > FAR, powers, 0)
    return np.ldexp(columns, -powers) if powers.any() else columns, powers


def in_blocks(rows: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """rows as basis @ triangle with the basis orthonormal, from the QR of each block of rows and then, the same way, of
    their triangles stacked: the rounding of one QR grows with its rows, and refining a fit on the basis can't take out
    what is in the basis itself."""
    # A block has at least twice as many rows as columns, so its triangle is square and the stack at most half as long.
    count = len(rows) // max(BLOCK_ROWS, 2 * rows.shape[1])
    if count < 2:
        return np.linalg.qr(rows)
    bases, triangles = zip(*map(np.linalg.qr, np.array_split(rows, count)), strict=True)
    turns, triangle = in_blocks(np.vstack(triangles))
    return np.vstack([basis @ turn for basis, turn in zip(bases, np.split(turns, count), strict=True)]), triangle


def mean(columns: np.ndarray, constant: np.ndarray) -> np.ndarray:
    """How much of the constant each column holds, its mean when that is 1 on every row: random effects' constant varies
    with the rows per unit."""
    return (columns * constant[:, None]).sum(axis=0) / (constant**2).sum()


def orthonormal(x: np.ndarray) -> tuple[np.ndarray, np.ndarray, float, np.ndarray]:
    """x, the constant first and the others less their means, as basis @ triangle with the basis orthonormal, the
    condition number of these columns once scaled, and the means: a model fitted on the basis loses no precision to a
    regressor's level or scale."""
    means = mean(x, x[:, 0])
    means[0] = 0
    centered = x - np.outer(x[:, 0], means)
    sizes = np.linalg.norm(centered, axis=0)
    basis, triangle = in_blocks(centered / sizes)
    return basis, triangle * sizes, float(np.linalg.cond(triangle)), means


class Ols(NamedTuple):
    """Least squares of y on x under one SE type. _replace(se=, groups=) reads the same fit under another."""

    se: str
    groups: np.ndarray | None  # each row's cluster, numbered from 0, under cluster SEs, or a panel model's unit
    x: np.ndarray  # a panel model's is panel_ols's transform of what scaled gives, for its shape and its correlations
    # The fit is of y / 2**unit on x / 2**powers, as scaled gives them, and every number of it is in those units.
    unit: int
    powers: np.ndarray
    basis: np.ndarray
    triangle: np.ndarray
    # x is basis @ turn @ triangle, or basis @ triangle where this is None, until corrected. The two are kept apart
    # because their product would round away some of what sets near copies apart, and with it other terms' slopes.
    turn: np.ndarray | None
    condition: float
    taken: int  # how many exact products corrected has taken the basis's rounding out with
    level: float  # y's mean, or how much of random effects' constant it holds
    length: float  # the norm of y about its mean
    effects: np.ndarray  # y's coefficients on the basis
    residuals: np.ndarray
    leverage: np.ndarray
    estimator: str = "ols"  # or "2sls", or "fe" or "re", whose y and x are panel_ols's transform of the data
    absorbed: int = 0  # fixed effects' unit effects
    outcome: str = "the outcome"  # what the reasons below call y

    @property
    def left(self) -> int:
        """The error variance's degrees of freedom: rows less coefficients, fixed effects' unit effects included."""
        n, k = self.x.shape
        return n - k - self.absorbed

    @property
    def variance(self) -> float:
        """The error variance, in the fit's units of y."""
        return float(self.residuals @ self.residuals / self.left)

    @property
    def df(self) -> int:
        """The t and F tests' denominator degrees of freedom: the error variance's, or clusters less one, as random
        effects takes its units under any SEs."""
        return int(self.groups.max()) if self.se == "cluster" or self.estimator == "re" else self.left

    @property
    def fitted(self) -> np.ndarray:
        """The fitted values, in the fit's units of y."""
        # Fixed effects' x has no constant, and its level is 0.
        return self.level * np.ldexp(self.x[:, 0], -self.powers[0]) + self.basis @ self.effects

    @property
    def exact(self) -> np.ndarray:
        """Whether the model fits each row exactly (leverage 1, within rounding): one row alone then decides a term, and
        HC2 and HC3 have no residual to scale up."""
        return self.leverage >= ALONE

    @property
    def rounding(self) -> float:
        """About how far rounding moves a length taken from this fit as first computed: a double's precision, times the
        regressors' condition number, times the outcome's length, or the residuals' where 2SLS's are longer, as beside
        weak instruments. What solves for a coefficient keeps that much when corrected has taken the basis's own
        out."""
        return float(np.finfo(float).eps * self.condition * max(self.length, np.linalg.norm(self.residuals)))

    @property
    def drift(self) -> float:
        """How far rounding moves the fitted values off the regressors' span, as a share of the outcome's length. Each
        exact product can leave what was there times the share the one before it took out."""
        share = np.finfo(float).eps * self.condition
        return float(LEFT * np.finfo(float).eps + share ** (self.taken + 1) if self.taken else share)

    @property
    def r2(self) -> float:
        """The share of y's variation about its mean that the fit gives. Beside a smaller share left it is 1 less that
        one: taken from the effects there, it can pass 1."""
        # What the level left of the outcome's mean is on the constant, which fixed effects don't keep.
        slopes = self.effects if self.estimator == "fe" else self.effects[1:]
        given = float((slopes**2).sum() / self.length**2)
        left = float(self.residuals @ self.residuals / self.length**2)
        return 1 - left if left < given else given

    @property
    def adjusted_r2(self) -> float:
        n, k = self.x.shape
        return 1 - (1 - self.r2) * (n - 1) / (n - k)


def refined(
    y: np.ndarray, basis: np.ndarray, columns: np.ndarray, triangle: np.ndarray
) -> tuple[np.ndarray, np.ndarray]:
    """Least squares of y on columns, which are basis @ triangle but for rounding: y's coefficients on the basis, and
    the residuals."""
    effects, residuals = np.zeros(len(triangle)), y
    # The second pass refines the fit against the columns themselves, or the first's rounding shows in the residuals.
    for _ in range(2):
        effects = effects + basis.T @ residuals
        residuals = y - columns @ solve_triangular(triangle, effects)
    return effects, residuals


def ols(y: np.ndarray, x: np.ndarray, se: str, groups: np.ndarray | None) -> Ols:
    """Least squares of y on x, the constant first, on an orthonormal basis of x."""
    (y, unit), (columns, powers) = (scaled(np.asarray(each, dtype=float)) for each in (y, x))
    basis, triangle, condition, means = orthonormal(columns)
    constant = columns[:, 0]
    level = mean(y[:, None], constant)[0]
    y = y - level * constant
    effects, residuals = refined(y, basis, columns - np.outer(constant, means), triangle)
    triangle[0] += triangle[0, 0] * means
    return Ols(
        se=se,
        groups=groups,
        x=np.asarray(x, dtype=float),
        unit=int(unit),
        powers=powers,
        basis=basis,
        triangle=triangle,
        turn=None,
        condition=condition,
        taken=0,
        level=float(level),
        # The level is rounded to its own digits, which are coarse beside the spread of an outcome far from zero.
        length=float(np.linalg.norm(y - mean(y[:, None], constant)[0] * constant)),
        effects=effects,
        residuals=residuals,
        leverage=(basis**2).sum(axis=1),
    )


def missed(x: np.ndarray, basis: np.ndarray, triangle: np.ndarray) -> np.ndarray:
    """x less basis @ triangle, rounded only once."""
    columns = np.vstack([np.eye(x.shape[1]), triangle]).T.tolist()
    # A block of rows at a time as Python numbers: a million rows of a wide model at once run Pyodide out of memory.
    blocks = (np.column_stack([x[at : at + 4096], -basis[at : at + 4096]]).tolist() for at in range(0, len(x), 4096))
    return np.vstack([np.array([[sumprod(row, column) for column in columns] for row in block]) for block in blocks])


def over(
    rows: np.ndarray, triangle: np.ndarray, found: np.ndarray, count: int, lost: np.ndarray | float = 0
) -> np.ndarray:
    """rows times the inverse of triangle, from found, which is that but for rounding: this many passes take it out.
    lost: what rounding took out of rows itself when it was made."""
    for _ in range(count):
        off = missed(rows, found, triangle) + lost
        found = found + solve_triangular(triangle, off.T, trans="T", check_finite=False).T
    return found


def passes(condition: float, length: float, enough: float) -> int:
    """How many exact products bring the rounding of a length, on regressors of this condition number, under enough."""
    share = np.finfo(float).eps * condition
    count, left = 0, share * length
    while count < PASSES and left >= enough:
        count, left = count + 1, left * share
    return count


def corrected(fit: Ols, y: np.ndarray, count: int, lost: Callable[[], np.ndarray] | None = None) -> Ols:
    """fit of y with what rounding turned its basis by taken out, by this many passes. lost: what rounding took out of
    fit.x itself when it was made."""
    if not count:
        return fit
    x, _ = scaled(fit.x)
    columns = over(x, fit.triangle, fit.basis, count, 0 if lost is None else np.ldexp(lost(), -fit.powers))
    basis, turn = in_blocks(columns)
    # On these columns, which span the regressors: near copies among those would bring the rounding back.
    effects, residuals = refined(scaled(y)[0] - fit.level * x[:, 0], basis, columns, turn)
    return fit._replace(
        basis=basis,
        turn=turn,
        taken=count,
        effects=effects,
        residuals=residuals,
        leverage=(basis**2).sum(axis=1),
    )


def settled(fit: Ols, y: np.ndarray, lost: Callable[[], np.ndarray] | None = None) -> Ols:
    """fit of y with the rounding that would show in its numbers taken out, as corrected does."""
    # Cook's distance divides a residual's rounding by what the row's leverage leaves of 1, but for rows fitted without.
    least = (1 - fit.leverage).min(initial=1, where=1 - fit.leverage >= REFIT)
    return corrected(fit, y, passes(fit.condition, fit.length, CORRECT * least * np.linalg.norm(fit.residuals)), lost)


def cleared(fit: Ols, y: np.ndarray) -> Ols:
    """fit of y with all the rounding taken out that exact products can take, and itself when that is done."""
    count = passes(fit.condition, 1, LEFT * np.finfo(float).eps)
    return corrected(fit, y, count) if count > fit.taken else fit
