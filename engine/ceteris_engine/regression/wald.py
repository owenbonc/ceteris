"""The engine's least squares, the rule for when an SE or a Wald F can be given, and what RESET and White's test add.
export.py writes these definitions' source into the exported script, so the app and the script share one fit and one
rule: each needs only numpy, pandas, NamedTuple, Callable, Fraction, frexp, fsum, gcd, lcm, sumprod, solve_triangular
and the constants below."""

from collections.abc import Callable
from fractions import Fraction
from math import frexp, fsum, gcd, lcm, sumprod
from typing import NamedTuple

import numpy as np
import pandas as pd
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
# With at most this many distinct rows of regressors, exact fractions say which powers of the fitted values add nothing:
# 0.05 s on a million rows of three arms.
CELLS = 100
# And with at most this many terms that take a value other than 0 and 1, whose digits are what costs: beside dummies,
# 100 rows take up to 3 s with 30 of them and 8 with 40.
TERMS = 25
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


def within_units(columns: np.ndarray, units: np.ndarray, keep: np.ndarray, levels: np.ndarray | float = 0):
    """What a panel estimator fits: each column's changes within its unit, plus keep, each row's share, of the unit's
    average less the column's level. Fixed effects keep none of it and random effects 1 less theta."""

    def averages(values: np.ndarray) -> np.ndarray:
        totals = np.column_stack([np.bincount(units, column) for column in values.T])
        return (totals / np.bincount(units)[:, None])[units]

    changes = columns - averages(columns)
    # Twice, since rounding the first average leaves a share of the column's level in the changes.
    return changes - averages(changes) + keep[:, None] * averages(columns - levels)


def two_sum(a: np.ndarray, b: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """a + b, and what rounding took out of it, exactly (Knuth's)."""
    total = a + b
    kept = total - a
    return total, (a - (total - kept)) + (b - kept)


def two_product(a: np.ndarray, b: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """a times b, and what rounding took out of it, exactly (Dekker's)."""

    def halves(x: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        high = x * 134217729.0  # 2**27 + 1, half a double's digits
        high = high - (high - x)
        return high, x - high

    product, (a_high, a_low), (b_high, b_low) = a * b, halves(a), halves(b)
    return product, ((a_high * b_high - product) + a_high * b_low + a_low * b_high) + a_low * b_low


def unit_averages(columns: np.ndarray, units: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Each unit's average of each column, a row a unit, and what rounding took out of it."""
    counts, order = np.bincount(units)[:, None], np.argsort(units, kind="stable")
    totals, lost, units = columns[order], np.zeros(columns.shape), units[order]
    # Each pass adds a unit's rows in pairs, until it has one.
    while len(units) > len(counts):
        first = np.flatnonzero((np.arange(len(units)) - np.searchsorted(units, units)) % 2 == 0)
        a = first[np.append(units, -1)[first + 1] == units[first]]
        totals[a], off = two_sum(totals[a], totals[a + 1])
        lost[a] += lost[a + 1] + off
        totals, lost, units = totals[first], lost[first], units[first]
    given = (totals + lost) / counts
    product, off = two_product(given, counts)
    return given, ((totals - product) - off + lost) / counts


def lost_within(
    columns: np.ndarray, units: np.ndarray, keep: np.ndarray, levels: np.ndarray, within: np.ndarray
) -> np.ndarray:
    """What rounding took out of within, which is within_units(columns, units, keep, levels)."""
    averages, rests = (part[units] for part in unit_averages(columns, units))
    keep = keep[:, None]
    (kept, more), (level, less) = two_product(keep, averages), two_product(keep, levels)
    left, lost = columns, (keep - 1) * rests + more - less
    for part in (-averages, kept, -level, -within):
        left, off = two_sum(left, part)
        lost += off
    return left + lost


def between_ols(y: np.ndarray, x: np.ndarray, units: np.ndarray) -> Ols:
    """OLS of y's unit averages on those of x, the constant first, under classical SEs, each less its level: the
    constant's coefficient is of those."""
    (y, unit), (x, powers) = scaled(y), scaled(x)

    def averaged(columns: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        averages, lost = unit_averages(columns, units)
        # The digits a level rounded out of the averages fit once it is gone.
        averages, off = two_sum(averages, -averages.mean(axis=0))
        return two_sum(averages, off + lost)

    (averages, lost), (outcome, _) = averaged(x), averaged(y[:, None])
    averages[:, 0] = 1
    fit = settled(ols(outcome[:, 0], averages, "classical", None), outcome[:, 0], lambda: lost)
    return fit._replace(unit=fit.unit + int(unit), powers=fit.powers + powers)


def panel_ols(y: np.ndarray, x: np.ndarray, units: np.ndarray, keep: np.ndarray) -> Ols:
    """Fixed effects, when keep is 0 throughout, or random effects of y on x by units, under classical SEs: least
    squares on what within_units makes of them with keep. x has the constant first under random effects and none under
    fixed effects."""
    (y, unit), (x, powers) = (scaled(np.asarray(each, dtype=float)) for each in (y, x))
    fixed = not keep.any()
    if fixed:
        x, powers = np.insert(x, 0, 1, axis=1), np.insert(powers, 0, 0)
    # The levels go to the constant before the transform, which would round them into what it leaves.
    level, levels = y.mean(), x.mean(axis=0)
    levels[0] = 0
    y = within_units(y[:, None], units, keep, level)[:, 0]
    within = within_units(x, units, keep, levels)
    if fixed:
        # A constant, which no change within a unit is correlated with, stands for the unit effects' average.
        within[:, 0] = 1

    def lost() -> np.ndarray:
        off = lost_within(x, units, keep, levels, within)
        off[:, 0] = 0  # neither estimator's constant is rounded
        return off

    fit = settled(ols(y, within, "classical", units), y, lost)
    # What the transform leaves can lie as far from 1 again, so ols may have taken it by powers of its own.
    own, own_unit = fit.powers, fit.unit
    fit = fit._replace(unit=own_unit + int(unit), powers=own + powers)
    if not fixed:
        triangle = fit.triangle.copy()
        triangle[0] += triangle[0, 0] * np.ldexp(levels, own[0] - own)
        return fit._replace(
            estimator="re", triangle=triangle, level=fit.level + float(np.ldexp(level, own[0] - own_unit))
        )
    basis = fit.basis[:, 1:]
    return fit._replace(
        estimator="fe",
        absorbed=int(units.max()) + 1,
        x=fit.x[:, 1:],
        powers=fit.powers[1:],
        basis=basis,
        # Both triangles are upper, so what is left of their product is the product of what is left of them.
        turn=None if fit.turn is None else fit.turn[1:, 1:],
        triangle=fit.triangle[1:, 1:],
        level=0.0,
        effects=fit.effects[1:],
        leverage=(basis**2).sum(axis=1),
    )


def unit_spread(within: Ols, between: Ols, units: np.ndarray) -> float:
    """The unit effects' SD over that of the error that changes from row to row, by Stata's default for xtreg, re: their
    variance is that of the unweighted regression on the unit averages less the rows' over the harmonic mean of the rows
    per unit, and 0 where that is negative."""
    ratio = float(np.ldexp(np.sqrt(between.variance / within.variance), between.unit - within.unit))
    least = float(np.sqrt(np.mean(1 / np.bincount(units))))
    # The root of the difference of their squares, neither of which is formed: either could leave a double's range.
    return float(np.sqrt(max(0.0, ratio - least)) * np.sqrt(ratio + least))


def shares_kept(units: np.ndarray, spread: float) -> np.ndarray:
    """The share of its unit's average each row keeps, 1 less theta, which turns random effects' GLS into OLS. spread:
    unit_spread's."""
    return (1 / np.hypot(1, np.sqrt(np.bincount(units)) * spread))[units]


def by_term(fit: Ols, x: np.ndarray) -> np.ndarray:
    """What each regressor gives each row's prediction beyond what its average gives, in the fit's units of y. x: the
    regressors in the data's."""
    in_fit, x = fit._replace(unit=0, powers=np.zeros_like(fit.powers)), np.ldexp(x, -fit.powers)
    # Before the product, which would round a level into what its regressor changes by.
    return (x - x.mean(axis=0)) * combined(in_fit, np.eye(x.shape[1]))[0]


def fixed_spread(fit: Ols, y: np.ndarray, x: np.ndarray, units: np.ndarray) -> float:
    """As unit_spread, by the unit effects that fixed effects' fit of y on x leaves."""
    y = np.ldexp(y, -fit.unit)
    left = y - y.mean() - by_term(fit, x).sum(axis=1)
    effects, power = scaled(np.bincount(units, left) / np.bincount(units))
    return float(np.ldexp(effects.std(ddof=1) / np.sqrt(fit.variance), power))


def squared_correlation(a: np.ndarray, b: np.ndarray, sizes: list[float]) -> float:
    """0 where either is constant, within the last digits of the numbers of these sizes that each is made from."""
    if min(np.ptp(x) - 8 * np.finfo(float).eps * size for x, size in zip((a, b), sizes, strict=True)) <= 0:
        return 0.0
    return float(np.corrcoef(a, b)[0, 1] ** 2)


def r_squareds(fit: Ols, y: np.ndarray, x: np.ndarray, units: np.ndarray) -> dict[str, float]:
    """Random effects' three as Stata reports them: the squared correlation of y and its prediction from the slopes, of
    their changes within a unit, of their unit averages (one a unit) and of their values."""

    def parts(columns: np.ndarray) -> list[np.ndarray]:
        averages, lost = unit_averages(columns, units)
        # Each keeps the digits that one far larger beside it, or a level, would round away.
        between, off = two_sum(averages, -averages.mean(axis=0))
        within, between = columns - averages[units] - lost[units], between + (off + lost)
        return [within, between, within + between[units]]

    fit, x = fit._replace(powers=np.zeros_like(fit.powers)), np.ldexp(x, -fit.powers)
    given, own = [by_term(fit, part) for part in parts(x)], [part[:, 0] for part in parts(scaled(y[:, None])[0])]
    sizes = [np.abs(given[2]).sum(axis=1).max(), np.abs(own[2]).max()]
    pairs = zip(["within", "between", "overall"], given, own, strict=True)
    return {name: squared_correlation(a.sum(axis=1), b, sizes) for name, a, b in pairs}


def two_stage(y: np.ndarray, first: Ols, x: np.ndarray, place: int, instruments: int) -> tuple[Ols, Ols]:
    """2SLS of y under classical SEs, from its first stage: the classical fit of x on the constant, the other regressors
    and, last, the instruments. The result's x holds what the first stage fits in x's place, column place among the
    regressors, and its residuals are y's from the equation with x itself. And the first stage it rests on."""
    fit = second_stage(y, first, x, place, instruments)
    # As settled judges a fit: where rounding would show in this one's numbers, it is taken out of the basis.
    least = (1 - first.leverage).min(initial=1, where=1 - first.leverage >= REFIT)
    length = fit.rounding / (np.finfo(float).eps * first.condition)
    count = passes(first.condition, length, CORRECT * least * np.linalg.norm(fit.residuals))
    if count <= first.taken:
        return fit, first
    first = corrected(first, x, count)
    return second_stage(y, first, x, place, instruments), first


def second_stage(y: np.ndarray, first: Ols, x: np.ndarray, place: int, instruments: int) -> Ols:
    """two_stage on the first stage's own basis, whose last columns are what the instruments add to the others: a
    regression on the fitted values as computed would round away a weak instrument's small part of them."""
    basis, added = first.basis[:, :-instruments], first.basis[:, -instruments:]
    others = basis.shape[1]
    y, unit = scaled(y)
    level = y.mean()
    effects, left = refined(y - level, first.basis, first.basis, np.eye(len(first.triangle)))
    moves = first.effects[-instruments:]  # what the instruments move x by
    size = np.linalg.norm(moves)
    slope = moves @ effects[-instruments:] / size**2
    # The fitted x, last, on the basis: its level is the constant's, the basis's first column but for scale.
    own = np.append(first.effects[:others], size)
    first_triangle = first.triangle if first.turn is None else first.turn @ first.triangle
    own[0] += first_triangle[0, 0] * first.level
    triangle = np.column_stack([np.vstack([first_triangle[:others, :others], np.zeros(others)]), own])
    turn, triangle = np.linalg.qr(np.insert(triangle[:, :-1], place, own, axis=1))
    basis = np.column_stack([basis, added @ (moves / size)]) @ turn
    fitted = np.insert(first.x[:, :others], place, x - np.ldexp(first.residuals, first.unit), axis=1)
    return Ols(
        se="classical",
        groups=None,
        x=fitted,
        unit=int(unit),
        powers=np.insert(first.powers[:others], place, first.unit),
        basis=basis,
        triangle=triangle,
        turn=None,
        # The fitted x carries the first stage's rounding, which counts the more the less the instruments move x.
        condition=first.condition * first.length / size,
        taken=first.taken,
        level=float(level),
        length=float(np.linalg.norm(y - level)),
        effects=turn.T @ np.append(effects[:others], slope * size),
        residuals=left - slope * first.residuals + added @ (effects[-instruments:] - slope * moves),
        leverage=(basis**2).sum(axis=1),
        estimator="2sls",
    )


def overidentified(fit: Ols, first: Ols, instruments: int) -> float | None:
    """The chi-squared statistic that 2SLS's instruments agree with one another, with one degree of freedom fewer than
    there are instruments: Sargan's under classical SEs, n times the R-squared of the residuals on every instrument and
    regressor, and Wooldridge's robust score under HC1. None when the data can't give it."""
    n, moves = len(fit.x), first.effects[-instruments:]
    # What the instruments hold beyond the fitted x and the other regressors.
    beyond = first.basis[:, -instruments:] @ np.linalg.qr(moves[:, None], mode="complete")[0][:, 1:]
    if fit.se == "classical":
        size = np.linalg.norm(fit.residuals)
        if not sound(fit, beyond, size / np.sqrt(n)):
            return None
        return float(n * ((beyond.T @ fit.residuals) ** 2).sum() / size**2)
    scores = beyond * fit.residuals[:, None]
    if not sound(fit, beyond, np.linalg.svd(scores, compute_uv=False)[-1]):
        return None
    # n less the squared residuals of 1 on the scores.
    return float((np.linalg.qr(scores)[0].sum(axis=0) ** 2).sum())


def weighed(fit: Ols, weights: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Rows of weights on the coefficients in the user's units as weights on fit's, each row over the power of two that
    takes its largest under 1, and those powers."""
    parts, powers = np.frexp(weights)
    powers = np.where(parts == 0, np.iinfo(powers.dtype).min // 2, powers - fit.powers)
    largest = powers.max(axis=1)
    return np.ldexp(parts, powers - largest[:, None]), largest


def stated(values: np.ndarray, powers: np.ndarray) -> np.ndarray:
    """values times 2 to these powers, undefined where that is too close to zero for a double to hold in full."""
    found = np.ldexp(values, powers)
    return np.where((values != 0) & (np.abs(found) < np.finfo(float).tiny), np.nan, found)


def raised(factors: list[float], means: dict[str, float], powers: dict[str, int]) -> float:
    """The product of factors and of each mean to its power, undefined where that is too close to zero for a double to
    hold in full, or a mean of 0 is divided by. It is kept apart from its power of two, since a product on the way can
    leave a double's range."""
    found, power = 1.0, 0
    raises = [(means[name], 1 if times > 0 else -1) for name, times in powers.items() for _ in range(abs(times))]
    for number, sign in [*((factor, 1) for factor in factors), *raises]:
        part, two = frexp(number)
        if sign < 0:
            part, two = 1 / part if part else float("nan"), -two
        found, more = frexp(found * part)
        power += two + more
    return float(stated(found, power))


def directions(fit: Ols, weights: np.ndarray) -> np.ndarray:
    """For each row of weights on fit's coefficients a column, whose product with its effects is that row @ them."""
    found = solve_triangular(fit.triangle, weights.T, trans="T", check_finite=False)
    if fit.turn is None:
        return found
    # Solving rounds as the basis did, so where that was taken out this is too.
    found = over(weights, fit.triangle, found.T, passes(fit.condition, 1, np.finfo(float).eps)).T
    return solve_triangular(fit.turn, found, trans="T", check_finite=False)


def scored(fit: Ols, turned: np.ndarray) -> tuple[np.ndarray, float]:
    """Rows whose cross product is the covariance of turned.T @ fit.effects under fit's SEs, but for the correction
    beside them. Their cross product is never formed, because that loses the small variances beside large ones. All
    zero where the SEs aren't defined, so that sound gives nothing made from them."""
    n, k = fit.x.shape
    if fit.se == "classical":
        return turned * np.sqrt(np.mean(fit.residuals**2)), n / fit.left
    scores = (fit.basis @ turned) * fit.residuals[:, None]
    if fit.se == "HC1":
        return scores, n / (n - k)
    if fit.se in ("HC2", "HC3"):
        if fit.exact.any():
            return np.zeros_like(scores), 1.0
        spare = 1 - fit.leverage
        return scores / (np.sqrt(spare) if fit.se == "HC2" else spare)[:, None], 1.0
    if fit.se == "cluster":
        scores = np.column_stack([np.bincount(fit.groups, column) for column in scores.T])
        clusters = len(scores)
        # As Stata's xtreg, fe does, this counts fixed effects' constant but not the unit effects they absorb.
        return scores, clusters / (clusters - 1) * (n - 1) / (n - k - (fit.estimator == "fe"))
    return scores, 1.0


def sound(fit: Ols, turned: np.ndarray, smallest: float) -> bool:
    """Whether the data can give what is made from smallest: the least uncorrected SE, as scored(fit, turned) gives
    them, of the effects that turned's orthonormal columns weigh on the basis: one column for an SE and its t, one for
    each restriction for an F. An SE that is exactly zero in the data is computed as rounding."""
    # This measures the rounding of the outcome's SD over the smallest residual SD, and from 2e-7 there is no SE, t or
    # F. Under 2.2e-9, where the condition number times the ratio of those SDs is under 1e7, one given is within 1e-5
    # of the exact one on up to 1e5 rows and 2e-5 on a million. Between the two the worst F found is 1.4e-3 off, on a
    # million rows in Pyodide, where a few vary far more than the rest beside regressors that are near copies. One that
    # exists is given while the condition number times the ratio of those SDs is under 8e8, on any number of rows. The
    # smallest residual SD is the one that the SEs of the tested effects, or of any combination of them, stand for:
    # where the scores of a few clusters nearly cancel, that is far below the rows' own.
    if not fit.rounding / np.sqrt(len(fit.x)) < 2e-7 * smallest:
        return False
    if fit.se not in ("HC2", "HC3"):
        return True
    # These divide a row's residual by what its leverage leaves of 1, and with it the residual's rounding, which grows
    # with the rows that a row far out is summed with. The F moves by up to four times the product below over smallest,
    # and an SE of exactly 0 comes out about as large as that product. From 2e-6 there is no F and no SE, which keeps
    # what this adds under 1e-5. One that exists is given while the condition number plus the root of the number of
    # rows, times that root and the ratio of SDs above, over 1 less the largest leverage, is under 9e9.
    n, spare = len(fit.x), 1 - fit.leverage
    carried = np.linalg.norm(fit.basis @ turned, axis=1) / (np.sqrt(spare) if fit.se == "HC2" else spare)
    rounding = np.finfo(float).eps * (fit.condition + np.sqrt(n)) * fit.length
    return bool(rounding * carried.max() < 2e-6 * smallest)


def decided_by_one(fit: Ols, turned: np.ndarray) -> np.ndarray:
    """Whether, under clustered SEs, one cluster's rows alone identify some of each effect that turned's columns, of
    length 1, weigh on the basis. That cluster's scores sum to zero there whatever its error is, so an SE leaves the
    error out."""
    found = np.zeros(turned.shape[1], dtype=bool)
    if fit.se != "cluster":
        return found
    # A cluster's share of the whole fit bounds its share of any one direction, so few clusters need the full check.
    for group in np.flatnonzero(np.bincount(fit.groups, fit.leverage) >= ALONE):
        _, shares, directions = np.linalg.svd(fit.basis[fit.groups == group], full_matrices=False)
        found |= ((directions[shares**2 >= ALONE] @ turned) ** 2).sum(axis=0) > 1 - ALONE
    return found


def combined(
    fit: Ols, weights: np.ndarray, values: np.ndarray | None = None
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Each row of weights @ coefficients less its value (zeros when None), exactly 0 when that is smaller than its own
    rounding and next to nothing beside its SE, its SE under fit's SEs, its t, and whether the data can give the two:
    without them the t is 0. An estimate or an SE that no double holds is infinite or undefined, and its t is not."""
    rows, powers = weighed(fit, weights)
    # An infinite weight gives an undefined number, which no answer carries (section 8), rather than an exception.
    turned = directions(fit, rows)
    lengths = np.linalg.norm(turned, axis=0)
    unit = turned / lengths
    scores, correction = scored(fit, unit)
    smallest = np.linalg.norm(scores, axis=0)
    ses = np.sqrt(correction) * smallest * lengths
    shown = stated(ses, powers + fit.unit)
    # An SE no double holds isn't one the data can't give: the answer is refused for it, with its own advice.
    given = np.array([sound(fit, unit[:, [i]], least) for i, least in enumerate(smallest)]) | ~np.isfinite(ses)
    given &= ~decided_by_one(fit, unit)
    targets = 0 if values is None else np.ldexp(values, -powers - fit.unit)
    estimates = turned.T @ fit.effects + rows[:, 0] * fit.level - targets
    # An estimate that is exactly zero is computed as rounding, whose sign means nothing. In Pyodide that reaches a
    # quarter of the cut, a hundred times this measure, over two thousand rows and all of it over a hundred thousand,
    # and now and then passes it from two hundred thousand. A real one can be that small beside a long outcome, so to be
    # given as 0 it must also be under a hundred-thousandth of its SE, or of the classical one where the data can't give
    # its own: that moves no p by 1e-5.
    rounding = np.finfo(float).eps * (fit.condition + np.sqrt(len(fit.x))) * fit.length * lengths
    classical = np.linalg.norm(fit.residuals) / np.sqrt(fit.left) * lengths
    least = np.minimum(100 * rounding, 1e-5 * np.where(given, ses, classical))
    estimates = np.where(np.abs(estimates) < least, 0, estimates)
    ts = np.divide(estimates, ses, out=np.zeros_like(ses), where=given)
    return stated(estimates, powers + fit.unit), shown, ts, given


def too_few_clusters(fit: Ols, restrictions: np.ndarray) -> bool:
    """Whether, under clustered SEs, the regressors vary in too few clusters for the restrictions to be tested: one
    cluster alone decides some of them, or a few clusters can't tell them apart.

    Three effects that only two units' rows identify leave those two units' scores to measure them, which span one
    direction, so their F is huge whatever the data. The full covariance's rank can't tell, since the other
    coefficients' variance fills what is missing with next to nothing. So the clusters whose scores leave some direction
    of the model unmeasured are found, and the restrictions only their rows identify are judged on the directions only
    their rows identify. All of it is in the space the regressors span, so no choice of base group or units counts."""
    if fit.se != "cluster":
        return False
    basis, groups, rounding = fit.basis, fit.groups, 1e-8
    turned = np.linalg.qr(directions(fit, weighed(fit, restrictions)[0]))[0]
    if decided_by_one(fit, turned).any():
        return True
    if len(restrictions) < 2:
        return False
    # The scores of a drawn outcome: the actual one may never vary in some clusters, however many they are.
    drawn = np.random.default_rng(0).normal(size=len(basis))
    scores = basis * (drawn - basis @ (basis.T @ drawn))[:, None]
    summed = np.column_stack([np.bincount(groups, column) for column in scores.T]) / np.linalg.norm(scores, 2)
    _, spread, ways = np.linalg.svd(np.linalg.qr(summed, mode="r"))
    unmeasured = ways[(spread > rounding).sum() :]
    within = np.linalg.norm(basis @ unmeasured.T, axis=1) > rounding
    own = basis[np.isin(groups, groups[within])]
    share, ways = np.linalg.eigh(own.T @ own)
    alone = ways[:, share >= 1 - rounding]
    tested = alone @ alone.T @ turned
    rank = np.linalg.matrix_rank
    return bool(rank(summed @ tested, tol=rounding) < rank(tested, tol=rounding))


def typed(restrictions: list[tuple[list[tuple[int, float]], float]], terms: int) -> np.ndarray | None:
    """Restrictions, each (a term's position, weight) pairs and the value their weighted sum takes, as rows of a weight
    for each of this many terms and then the value, every number the shortest decimal its double stands for: the one the
    user typed, up to the 15 significant digits a double is sure of. None when a number has more and a term is weighed
    twice, as what is left of two weights or values can be made of the digits lost, or when one is below the least
    normal double, which is sure of fewer. A longer number passes where no term is weighed twice, off by rounding."""
    rows = np.full((len(restrictions), terms + 1), Fraction())
    for row, (weights, value) in zip(rows, restrictions, strict=True):
        for position, number in [*weights, (terms, value)]:
            row[position] += Fraction(str(number))
    positions = [position for weights, _ in restrictions for position, _ in weights]
    twice = len(set(positions)) < len(positions)
    for number in [v for weights, value in restrictions for v in (*(weight for _, weight in weights), value)]:
        if 0 < abs(number) < np.finfo(float).tiny or (twice and float(f"{number:.15g}") != number):
            return None
    return rows


def centred(row: np.ndarray, unit: int) -> np.ndarray:
    """A row of whole numbers over unit and the power of two that puts its largest and its smallest as far either side
    of 1, infinite where that is too far for a double."""
    lengths = [int(v).bit_length() for v in row if v]
    shift = unit.bit_length() - (max(lengths) + min(lengths)) // 2
    unit, row = unit << max(-shift, 0), row * (1 << max(shift, 0))
    # An infinite number keeps every answer from carrying what is made from it (section 8). So far off, a double holds
    # the smallest in full whenever it holds the largest.
    most = int(np.finfo(float).max) >> 4
    return np.array([v / unit if abs(v) <= most * unit else np.inf for v in row])


# shortcut: 100 restrictions that each weigh 100 terms to 15 digits take 11 s; solve modulo primes if anyone tests that.
def solved(fit: Ols, rows: np.ndarray) -> tuple[np.ndarray, np.ndarray] | None:
    """The weights and values of restrictions, given as rows of exact numbers with the value last, once each is solved
    for a coefficient that no other weighs and on which its weight is a power of two: the one that counts most in it in
    units of the regressors' SDs, in which two that mix regressors of very different scales can differ by less than
    rounding. None when a restriction repeats or contradicts others, or its weights cancel."""
    sizes = np.append(abs(fit.triangle[0, 0]), np.linalg.norm(fit.triangle[1:, 1:], axis=0))
    scales = [lcm(*(v.denominator for v in row)) for row in rows]
    # Whole numbers kept over their common divisor: fractions reduce at every step, which takes many times longer.
    rows = np.array([[int(v * scale) for v in row] for row, scale in zip(rows, scales, strict=True)], dtype=object)
    owns = []
    for i, row in enumerate(rows):
        counts = np.abs(row[:-1])
        if not counts.any():
            return None
        shares, _ = weighed(fit, centred(counts, 1)[None])
        own = np.argmax(shares[0] / sizes)
        owns.append(own)
        # Out of the restrictions before it too: beside the constant's, a weight left there on a regressor far from zero
        # makes the F a difference of large numbers.
        for j, other in enumerate(rows):
            if j != i and other[own]:
                other[:] = other * row[own] - other[own] * row
                other //= gcd(*other) or 1
    apart = np.array([centred(row, abs(row[own])) for row, own in zip(rows, owns, strict=True)])
    return apart[:, :-1], apart[:, -1]


def wald_f(fit: Ols, restrictions: np.ndarray, values: np.ndarray | None = None) -> float | None:
    """The Wald F that restrictions @ coefficients equal values (zeros when None) under fit's SEs, or None when the
    data can't give it. Restrictions that share a coefficient are as solved gives them."""
    if not np.isfinite(restrictions).all():
        return np.nan
    if too_few_clusters(fit, restrictions):
        return None
    q = len(restrictions)
    rows, powers = weighed(fit, restrictions)
    turned, mix = np.linalg.qr(directions(fit, rows))
    target = (np.zeros(q) if values is None else np.ldexp(values, -powers - fit.unit)) - rows[:, 0] * fit.level
    gap = turned.T @ fit.effects - solve_triangular(mix, target, trans="T", check_finite=False)
    scores, correction = scored(fit, turned)
    root = np.linalg.qr(scores, mode="r")
    smallest = np.linalg.svd(root, compute_uv=False)[-1]
    if not sound(fit, turned, smallest):
        return None
    return float((solve_triangular(root, gap, trans="T", check_finite=False) ** 2).sum() / correction / q)


def clear_powers(
    fit: Ols, exponents: list[int], beside: np.ndarray | None, enough: float
) -> tuple[np.ndarray, list[bool]]:
    """The standardized fitted values of this fit raised to each exponent, and whether a first, a second and so on of
    these columns adds to beside, the fit's own basis when None, enough times what rounding could have made of it. None
    does when the fitted values themselves vary by less than that."""
    basis = fit.basis if beside is None else beside
    fitted = fit.basis @ fit.effects
    size, rows = np.linalg.norm(fitted), len(fitted)
    # A decimal outcome is no exact double, so its level's rounding can fake a column too.
    rounding = fit.drift * fit.length + np.finfo(float).eps * abs(fit.level) * np.sqrt(rows)
    if size <= enough * rounding:
        return np.empty((rows, 0)), [False] * len(exponents)
    z = fitted / fitted.std()
    powers = np.column_stack([z**exponent for exponent in exponents])
    new = powers / np.linalg.norm(powers, axis=0)
    new = new - basis @ (basis.T @ new)
    return powers, [bool(share * size > enough * rounding) for share in np.linalg.svd(new, compute_uv=False)]


def whole(column: list) -> list[int]:
    """A column of doubles, or of exact sums of them, as whole numbers, times one power of two."""
    ratios = [value.as_integer_ratio() for value in column]
    unit = max(denominator for _, denominator in ratios)
    return [numerator * (unit // denominator) for numerator, denominator in ratios]


def exact_sum(values: list[float]) -> Fraction:
    # Each pass gives what is left, rounded once, so a few passes leave exactly nothing.
    parts = []
    try:
        while left := fsum([*values, *parts]):
            parts.append(-left)
    except OverflowError:  # a running sum past a double's range; fractions take many times longer
        return sum(map(Fraction, values), Fraction())
    return -sum(map(Fraction, parts), Fraction())


def pivots(rows: list[list[int]]) -> tuple[list[int], list[list[int]]]:
    """Which columns of these whole numbers are no exact combination of those before them, and the rows with each such
    column eliminated from all rows but its own, where it leaves the same number in every column."""
    found, last = [], 1
    for column in range(len(rows[0])):
        at = len(found)
        lead = next((i for i in range(at, len(rows)) if rows[i][column]), None)
        if lead is None:
            continue
        rows[at], rows[lead] = rows[lead], rows[at]
        top = rows[at]
        # Bareiss's elimination: the pivot before this one divides every row exactly, so the numbers stay short.
        rows = [
            row if i == at else [(top[column] * v - row[column] * w) // last for v, w in zip(row, top, strict=True)]
            for i, row in enumerate(rows)
        ]
        found, last = [*found, column], top[column]
    return found, rows


def many_valued(x: np.ndarray) -> np.ndarray:
    """Which columns take a value other than 0 and 1."""
    return ~((x == 0) | (x == 1)).all(axis=0)


def exactly_added(x: np.ndarray, y: np.ndarray, exponents: list[int], beside_constant: bool) -> int | None:
    """How many of the fitted values of y on x raised to these exponents add something to the constant, or else to x,
    in exact arithmetic on x's distinct rows. None when x is exactly collinear."""
    codes = pd.DataFrame(x).groupby(list(range(x.shape[1])), sort=False).ngroup().to_numpy()
    _, firsts, counts = np.unique(codes, return_index=True, return_counts=True)
    distinct = x[firsts]
    # The columns' order leaves the count as it is, and the numbers stay short for longer with the dummies eliminated
    # first. A column's scale, or the outcome's, scales the fitted values or nothing, and either leaves it too.
    columns = [whole(column) for column in distinct[:, np.argsort(many_valued(distinct), kind="stable")].T.tolist()]
    cells = list(zip(*columns, strict=True))
    sums = whole([exact_sum(part.tolist()) for part in np.split(y[np.argsort(codes)], np.cumsum(counts)[:-1])])
    weighed = [[count * v for count, v in zip(counts.tolist(), column, strict=True)] for column in columns]
    normal = [
        [*(sumprod(w, column) for column in columns), sumprod(own, sums)]
        for w, own in zip(weighed, columns, strict=True)
    ]
    found, solved = pivots(normal)
    if found[: len(columns)] != list(range(len(columns))):
        return None
    fitted = [sumprod(cell, [row[-1] for row in solved]) for cell in cells]
    basis = [(1,)] * len(cells) if beside_constant else cells
    found, _ = pivots([[*row, *(v**exponent for exponent in exponents)] for row, v in zip(basis, fitted, strict=True)])
    return sum(column >= len(basis[0]) for column in found)


def powers_of_fitted(
    fit: Ols, y: np.ndarray, exponents: list[int], beside: np.ndarray | None, enough: float
) -> tuple[np.ndarray, list[bool | None]]:
    """The standardized fitted values of this fit of y raised to each exponent, and whether a first, a second and so on
    of these columns adds something to beside, the fit's own basis when None: None when rounding leaves that unsure.
    That one adds nothing is said only by exact arithmetic, since a column that adds less than rounding shows can't be
    told from none: the fitted values take at most one value per distinct row of x, so once the basis has as many
    columns as there are such rows less one, at most one more adds something, and with as many as the rows none does,
    whatever rounding makes of them. Where those rows and the many-valued terms are few, exactly_added counts the powers
    that do. A fit that keeps more rounding than corrected leaves is judged again with it taken out, where that could
    change the answer."""
    powers, sure = clear_powers(fit, exponents, beside, enough)
    cells = len(fit.x) - pd.DataFrame(fit.x).duplicated().sum()
    room = cells - (fit.basis if beside is None else beside).shape[1]
    if not all(sure[:room]) and (cleaner := cleared(fit, y)) is not fit:
        powers, sure = clear_powers(cleaner, exponents, beside, enough)
    if not all(sure[:room]) and cells <= CELLS and many_valued(fit.x).sum() <= TERMS:
        added = exactly_added(fit.x, y, exponents, beside is not None)
        room = room if added is None else added
    return powers, [(found or None) if i < room else False for i, found in enumerate(sure)]


def with_powers(fit: Ols, y: np.ndarray) -> tuple[np.ndarray, str | None]:
    """The constant and the basis of this fit of y with the square and cube of the fitted values added, for RESET, and
    why it can't test them, if it can't. The powers' F is the one they have beside the regressors, which span the same,
    but near copies among those would leave it too little precision."""
    n, k = fit.x.shape
    if n <= k + 2:
        return fit.x, f"RESET adds two terms to the model, so it needs more than {k + 2} rows, and the model has {n}."
    if fit.se == "cluster" and fit.df < 2:
        return fit.x, (
            "RESET tests the two terms it adds to the model together, which clustered SEs can do only with more than 2 "
            f"clusters, and the model has {fit.df + 1}."
        )
    # RESET's F moves by about rounding / share, so above this cut it is within 1e-5 of the exact one.
    powers, new = powers_of_fitted(fit, y, [2, 3], None, 5e5)
    if all(new):
        return np.column_stack([fit.x[:, 0], fit.basis[:, 1:], powers]), None
    if new == [None, False]:
        return fit.x, (
            "RESET adds the square and cube of the fitted values to the model and tests the two together. Here at most "
            "one of them adds anything new, as when the fitted values take too few different values for both, and "
            "rounding leaves it unsure whether that one does."
        )
    if None in new:
        return fit.x, (
            "RESET adds the square and cube of the fitted values to the model and tests the two together. Here "
            "rounding leaves it unsure whether both add anything new, as when some regressors are almost an exact "
            "combination of others, or the fitted values barely vary or take almost too few different values."
        )
    why = (
        "only one of them adds anything new, as when the fitted values take too few different values for both because "
        "the only regressor takes three"
        if any(new)
        else "neither adds anything new, as when the fitted values take too few different values because the model has "
        "only one category's dummies"
    )
    return fit.x, (
        "RESET adds the square and cube of the fitted values to the model and tests the two together. Here "
        f"{why}. That isn't a fault in the model."
    )


def white_regressors(fit: Ols, y: np.ndarray) -> tuple[np.ndarray, str | None]:
    """The constant, the fitted values of this fit of y and, unless they take only two values, their square, for White's
    special form, and why there is no test, if there is none."""
    constant = np.ones((len(fit.x), 1))
    # White's statistic moves by more than RESET's F, so it takes a higher cut to be within 1e-5 of the exact one.
    powers, (varies, square) = powers_of_fitted(fit, y, [1, 2], constant / np.sqrt(len(constant)), 5e6)
    if varies is False:
        return constant, (
            "White's test asks whether the squared residuals change with the fitted values and their square. Here the "
            "fitted values are all the same, so there is nothing for them to change with. That isn't a fault in the "
            "model."
        )
    if varies is None:
        return constant, (
            "White's test asks whether the squared residuals change with the fitted values and their square. Here "
            "rounding leaves it unsure how much the fitted values vary, if at all, as when they barely vary, the "
            "outcome's level is many orders of magnitude above its spread, or some regressors are almost an exact "
            "combination of others. The statistic would be a guess."
        )
    if square is None:
        return constant, (
            "White's test asks whether the squared residuals change with the fitted values and their square. Here "
            "rounding leaves it unsure whether the square adds anything, as when some regressors are almost an exact "
            "combination of others, or the fitted values barely vary or take almost only two values. The test's "
            "degrees of freedom would be a guess."
        )
    return np.column_stack([constant, powers[:, : 1 + square]]), None


def explained(fit: Ols, x: np.ndarray) -> float | None:
    """n times the R-squared of fit's squared residuals on x: 0 when they never vary, within rounding, and None when
    rounding leaves that or the statistic unsure."""
    n, squares = len(x), fit.residuals**2
    auxiliary = ols(squares, x, "classical", None)
    length = np.ldexp(auxiliary.length, auxiliary.unit)
    # How far rounding moves the squares' length. A residual carries that of the outcome's level, as a decimal outcome
    # is no exact double, and the fit's own.
    level = np.linalg.norm(fit.residuals) * np.finfo(float).eps * abs(fit.level)
    own = np.abs(fit.residuals).max() * fit.drift * fit.length
    hidden = 50 * (level + np.sqrt(n) * own)
    if length <= hidden:
        # Past a millionth of the squares, rounding could hide that they vary. Equal ones pass it once the outcome's
        # level, or the share that the fit's rounding moves times its length, is 9e7 times the residuals' size.
        return 0 if hidden < 1e-6 * np.linalg.norm(squares) else None
    statistic, moved = n * auxiliary.r2, (level + own / 2) / length
    # About the most the statistic is off by, which it is when the rounding lines up with x.
    return statistic if np.sqrt(n * statistic) * moved + n * moved**2 <= 1e-5 * max(statistic, 1) else None


def lm_statistic(fit: Ols, y: np.ndarray, x: np.ndarray | None) -> tuple[float | None, str | None]:
    """n times the R-squared of this fit of y's squared residuals on x, or on the fit's own regressors when None,
    Koenker's form of the Breusch-Pagan test, and why there is no statistic, if there is none. A fit that rounding
    leaves unsure of it is judged again with that taken out."""
    # On the basis, which spans the regressors: near copies among those would bring the rounding back.
    statistic = explained(fit, np.column_stack([fit.x[:, 0], fit.basis[:, 1:]]) if x is None else x)
    if statistic is not None:
        return statistic, None
    if (cleaner := cleared(fit, y)) is not fit:
        return lm_statistic(cleaner, y, x)
    return None, (
        "This test asks whether the squared residuals are larger in some rows than in others in step with the model. "
        "Here rounding leaves it unsure how much they vary, if at all, as when the outcome's level is many orders of "
        "magnitude above the size of the residuals, the model fits the outcome almost exactly beside regressors that "
        "are almost an exact combination of others, or the residuals are almost all the same size. The statistic would "
        "be a guess."
    )


def almost_a_copy(fit: Ols, what: str) -> str:
    """The example of rounding that hides an SE or an F, by what is almost a copy."""
    hardly = ", or the instruments hardly move the regressor they are for" if fit.estimator == "2sls" else ""
    return f"{what} is almost an exact combination of others{hardly}"


def no_f(test: str, fit: Ols, few: int = 0) -> str:
    """Why a test has no F under this fit's SEs, for the user. few: how many terms it tests, when the clusters are too
    few for them."""
    se, name = fit.se, "clustered" if fit.se == "cluster" else fit.se
    if few:
        if fit.df < few:
            return (
                "Clustered SEs can only test fewer terms together than there are clusters. Here there are "
                f"{fit.df + 1} clusters and {few} terms."
            )
        too_few = "vary in too few of the clusters for"
        if test == "reset":
            return f"The square and cube of the fitted values {too_few} {name} SEs to test the two together."
        if test == "endogeneity":
            return (
                "One cluster's rows alone decide this test, and clustered SEs would leave out that cluster's own error."
            )
        example = (
            "as when a dummy is 1 for one cluster only, several are 1 for the same few, or there are hardly more "
            "clusters than terms and one is a single row"
        )
        if test == "overall":
            return (
                f"There is no overall F under {name} SEs: some regressors {too_few} all the slopes to be tested "
                f"together, {example}."
            )
        return f"These terms {too_few} {name} SEs to test them, {example}."
    if test == "reset":
        return (
            f"With the square and cube of the fitted values in the model, too little variation is left for {name} SEs "
            "to test the two, as when one row alone decides a term, the model then fits the outcome exactly, or the "
            "two are almost an exact combination of the regressors."
        )
    if test == "overid":
        return (
            "The outcome or the instruments vary too little to test whether the instruments agree, as when "
            f"{almost_a_copy(fit, 'one instrument')}."
        )
    if test == "endogeneity":
        return (
            f"The outcome or the first stage's residual varies too little for {name} SEs to test whether OLS and 2SLS "
            "differ, as when the instruments hardly move the regressor or the model then fits the outcome exactly."
        )
    example, far = almost_a_copy(fit, "one term"), ""
    if se != "classical":
        example = f"{fit.outcome} is the same for everyone in two of the groups dummies mark, or {example}"
    if se in ("HC2", "HC3"):
        far = f", or one row lies so far from the others that rounding leaves too little of an {se} F to trust"
        example += ", or one row holds a typo or a missing-value code such as 999999"
    if test == "overall":
        return (
            f"There is no overall F under {name} SEs: the outcome or some regressors don't vary enough to test all "
            f"the slopes together{far}, as when {example}."
        )
    return f"These terms or {fit.outcome} vary too little for {name} SEs to test them{far}, as when {example}."


def no_se(fit: Ols, weights: np.ndarray) -> str:
    """Why weights @ coefficients has no SE under fit's SEs, nor the t, p and interval made from it, for the user."""
    turned = directions(fit, weighed(fit, weights[None])[0])
    if decided_by_one(fit, turned / np.linalg.norm(turned)).any():
        return (
            "There is no clustered SE, because the rows of one cluster alone identify this estimate, as when a dummy "
            "is 1 for one cluster only. The SE would leave out that cluster's own error and be far too small."
        )
    se, others = fit.se, almost_a_copy(fit, "a term")
    if se == "classical":
        return f"There is no classical SE, because {others}."
    typo = "a few rows hold a typo many orders of magnitude out"
    if se == "cluster":
        return (
            f"There is no clustered SE, because {fit.outcome} doesn't vary between the clusters that decide the "
            "estimate, or varies so much less between them than between others that rounding hides it, as when it "
            "never changes in the base group, which decides the intercept, or "
            f"{typo}, or because {others}."
        )
    return (
        f"There is no {se} SE, because {fit.outcome} doesn't vary in the rows that decide the estimate, or varies so "
        "much less there than in other rows that rounding hides it, as when a 0/1 outcome is the same for everyone in "
        f"the base group and in the group a dummy marks, or {typo}, or because "
        f"{others}{' or one row alone decides the estimate' if se in ('HC2', 'HC3') else ''}."
    )
