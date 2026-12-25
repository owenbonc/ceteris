"""The engine's least squares, the rule for when an SE or a Wald F can be given, and what RESET and White's test add.
export.py writes these definitions' source into the exported script, so the app and the script share one fit and one
rule: each needs only numpy, pandas, NamedTuple, sumprod, solve_triangular and the constants below."""

from math import sumprod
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
    groups: np.ndarray | None  # each row's cluster, numbered from 0, under cluster SEs; a panel model's unit, always
    x: np.ndarray
    basis: np.ndarray
    triangle: np.ndarray
    condition: float
    level: float  # y's mean
    length: float  # the norm of y about its mean
    effects: np.ndarray  # y's coefficients on the basis
    residuals: np.ndarray
    leverage: np.ndarray
    # or "fe" or "re", whose y and x are panel_ols's transform of the data, or "2sls", whose x is two_stage's
    estimator: str = "ols"

    @property
    def left(self) -> int:
        """The error variance's degrees of freedom: rows less coefficients, fixed effects' unit effects included."""
        n, k = self.x.shape
        return n - k - (int(self.groups.max()) + 1 if self.estimator == "fe" else 0)

    @property
    def df(self) -> int:
        """The t and F tests' denominator degrees of freedom: the error variance's, or clusters less one, as random
        effects takes its units under any SEs."""
        return int(self.groups.max()) if self.se == "cluster" or self.estimator == "re" else self.left

    @property
    def fitted(self) -> np.ndarray:
        return self.level * self.x[:, 0] + self.basis @ self.effects

    @property
    def exact(self) -> np.ndarray:
        """Whether the model fits each row exactly (leverage 1, within rounding): one row alone then decides a term, and
        HC2 and HC3 have no residual to scale up."""
        return self.leverage >= 1 - 1e-8

    @property
    def rounding(self) -> float:
        """About how far rounding moves a length taken from this fit: a double's precision, times the regressors'
        condition number, times the outcome's length."""
        return float(np.finfo(float).eps * self.condition * self.length)

    @property
    def r2(self) -> float:
        """The share of y's variation about its mean that the fit gives. Beside a smaller share left it is 1 less that
        one: taken from the effects there, it can pass 1."""
        given = float((self.effects**2).sum() / self.length**2)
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
    y, x = np.asarray(y, dtype=float), np.asarray(x, dtype=float)
    basis, triangle, condition, means = orthonormal(x)
    constant = x[:, 0]
    level = (y * constant).sum() / (constant**2).sum()
    y = y - level * constant
    effects, residuals = refined(y, basis, x - np.outer(constant, means), triangle)
    triangle[0] += triangle[0, 0] * means
    return Ols(
        se=se,
        groups=groups,
        x=x,
        basis=basis,
        triangle=triangle,
        condition=condition,
        level=float(level),
        length=float(np.linalg.norm(y)),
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


def corrected(fit: Ols, y: np.ndarray, smallest: float) -> tuple[Ols, np.ndarray]:
    """fit of y with what rounding turned its basis by taken out, where that shows in smallest, the smallest length the
    numbers rest on. And fit's own basis, but for that, as the new one @ turn."""
    if fit.rounding < CORRECT * smallest:
        return fit, np.eye(len(fit.triangle))
    columns = fit.basis + solve_triangular(fit.triangle, missed(fit.x, fit.basis, fit.triangle).T, trans="T").T
    basis, turn = in_blocks(columns)
    # On these columns, which span the regressors: near copies among those would bring the rounding back.
    effects, residuals = refined(y - fit.level * fit.x[:, 0], basis, columns, turn)
    return fit._replace(
        basis=basis,
        triangle=turn @ fit.triangle,
        effects=effects,
        residuals=residuals,
        leverage=(basis**2).sum(axis=1),
    ), turn


def settled(fit: Ols, y: np.ndarray) -> Ols:
    """fit of y with the rounding that would show in its numbers taken out."""
    # Cook's distance divides a residual's rounding by what the row's leverage leaves of 1, but for rows fitted without.
    least = (1 - fit.leverage).min(initial=1, where=1 - fit.leverage >= REFIT)
    return corrected(fit, y, least * np.linalg.norm(fit.residuals))[0]


def within_units(columns: np.ndarray, units: np.ndarray, keep: np.ndarray, levels: np.ndarray | float = 0):
    """What a panel estimator fits: each column's changes within its unit, plus keep, each row's share, of the unit's
    average less the column's level. Fixed effects keep none of it and random effects 1 less theta."""

    def averages(values: np.ndarray) -> np.ndarray:
        totals = np.column_stack([np.bincount(units, column) for column in values.T])
        return (totals / np.bincount(units)[:, None])[units]

    changes = columns - averages(columns)
    # Twice, since rounding the first average leaves a share of the column's level in the changes.
    return changes - averages(changes) + keep[:, None] * averages(columns - levels)


def panel_ols(y: np.ndarray, x: np.ndarray, units: np.ndarray, keep: np.ndarray) -> Ols:
    """Fixed effects, when keep is 0 throughout, or random effects of y on x by units, under classical SEs: least
    squares on what within_units makes of them with keep. x has the constant first under random effects and none under
    fixed effects."""
    y, x = np.asarray(y, dtype=float), np.asarray(x, dtype=float)
    fixed = not keep.any()
    if fixed:
        x = np.insert(x, 0, 1, axis=1)
    # The levels go to the constant before the transform, which would round them into what it leaves.
    level, levels = y.mean(), x.mean(axis=0)
    levels[0] = 0
    y = within_units(y[:, None], units, keep, level)[:, 0]
    x = within_units(x, units, keep, levels)
    if fixed:
        # A constant, which no change within a unit is correlated with, stands for the unit effects' average.
        x[:, 0] = 1
    fit = settled(ols(y, x, "classical", units), y)
    if not fixed:
        triangle = fit.triangle.copy()
        triangle[0] += triangle[0, 0] * levels
        return fit._replace(estimator="re", triangle=triangle, level=fit.level + float(level))
    basis = fit.basis[:, 1:]
    return fit._replace(
        estimator="fe",
        x=fit.x[:, 1:],
        basis=basis,
        triangle=fit.triangle[1:, 1:],
        level=0.0,
        effects=fit.effects[1:],
        leverage=(basis**2).sum(axis=1),
    )


def two_stage(y: np.ndarray, first: Ols, x: np.ndarray, place: int, instruments: int) -> tuple[Ols, Ols]:
    """2SLS of y under classical SEs, from its first stage: the classical fit of x on the constant, the other regressors
    and, last, the instruments. The result's x holds what the first stage fits in x's place, column place among the
    regressors, and its residuals are y's from the equation with x itself. And the first stage it rests on."""
    y = np.asarray(y, dtype=float)
    fit = second_stage(y, first, x, place, instruments)
    # As settled judges a fit: where rounding would show in this one's numbers, it is taken out of the basis.
    least = (1 - first.leverage).min(initial=1, where=1 - first.leverage >= REFIT)
    if fit.rounding < CORRECT * least * np.linalg.norm(fit.residuals):
        return fit, first
    first = corrected(first, x, 0)[0]
    return second_stage(y, first, x, place, instruments), first


def second_stage(y: np.ndarray, first: Ols, x: np.ndarray, place: int, instruments: int) -> Ols:
    """two_stage on the first stage's own basis, whose last columns are what the instruments add to the others: a
    regression on the fitted values as computed would round away a weak instrument's small part of them."""
    basis, added = first.basis[:, :-instruments], first.basis[:, -instruments:]
    others = basis.shape[1]
    level = y.mean()
    effects, left = refined(y - level, first.basis, first.basis, np.eye(len(first.triangle)))
    moves = first.effects[-instruments:]  # what the instruments move x by
    size = np.linalg.norm(moves)
    slope = moves @ effects[-instruments:] / size**2
    # The fitted x, last, on the basis: its level is the constant's, the basis's first column but for scale.
    own = np.append(first.effects[:others], size)
    own[0] += first.triangle[0, 0] * first.level
    triangle = np.column_stack([np.vstack([first.triangle[:others, :others], np.zeros(others)]), own])
    turn, triangle = np.linalg.qr(np.insert(triangle[:, :-1], place, own, axis=1))
    basis = np.column_stack([basis, added @ (moves / size)]) @ turn
    fitted = np.insert(first.x[:, :others], place, x - first.residuals, axis=1)
    return Ols(
        se="classical",
        groups=None,
        x=fitted,
        basis=basis,
        triangle=triangle,
        # The fitted x carries the first stage's rounding, which counts the more the less the instruments move x.
        condition=first.condition * first.length / size,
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
    regressor, and Wooldridge's (1995) robust score under HC1. None when the data can't give it."""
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
    # million rows in Pyodide, where a few vary far more than the rest beside regressors that are near copies. This
    # doesn't count restrictions that weigh together regressors whose SDs are twelve orders of magnitude or more apart.
    # One that exists is given while the condition number times the ratio of those SDs is under 8e8, on any number of
    # rows. The smallest residual SD is the one that the SEs of the tested effects, or of any combination of them, stand
    # for: where the scores of a few clusters nearly cancel, that is far below the rows' own.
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


def combined(
    fit: Ols, weights: np.ndarray, values: np.ndarray | None = None
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Each row of weights @ coefficients less its value (zeros when None), exactly 0 when that is smaller than its own
    rounding and next to nothing beside its SE, its SE under fit's SEs, and whether the data can give that SE."""
    # An infinite weight gives an undefined number, which no answer carries (section 8), rather than an exception.
    turned = solve_triangular(fit.triangle, weights.T, trans="T", check_finite=False)
    lengths = np.linalg.norm(turned, axis=0)
    unit = turned / lengths
    scores, correction = scored(fit, unit)
    smallest = np.linalg.norm(scores, axis=0)
    ses = np.sqrt(correction) * smallest * lengths
    # An SE too large for a number isn't one the data can't give: the answer is refused for it, with its own advice.
    given = np.array([sound(fit, unit[:, [i]], least) for i, least in enumerate(smallest)]) | ~np.isfinite(ses)
    estimates = turned.T @ fit.effects + weights[:, 0] * fit.level - (0 if values is None else values)
    # An estimate that is exactly zero is computed as rounding, whose sign means nothing. In Pyodide that reaches a
    # quarter of the cut, a hundred times this measure, over two thousand rows and all of it over a hundred thousand,
    # and now and then passes it from two hundred thousand. A real one can be that small beside a long outcome, so to be
    # given as 0 it must also be under a hundred-thousandth of its SE, or of the classical one where the data can't give
    # its own: that moves no p by 1e-5.
    rounding = np.finfo(float).eps * (fit.condition + np.sqrt(len(fit.x))) * fit.length * lengths
    classical = np.linalg.norm(fit.residuals) / np.sqrt(fit.left) * lengths
    least = np.minimum(100 * rounding, 1e-5 * np.where(given, ses, classical))
    return np.where(np.abs(estimates) < least, 0, estimates), ses, given


def too_few_clusters(fit: Ols, restrictions: np.ndarray) -> bool:
    """Whether, under clustered SEs, the regressors vary in too few clusters for the restrictions to be tested together.

    Three effects that only two units' rows identify leave those two units' scores to measure them, which span one
    direction, so their F is huge whatever the data. The full covariance's rank can't tell, since the other
    coefficients' variance fills what is missing with next to nothing. So the clusters whose scores leave some direction
    of the model unmeasured are found, and the restrictions only their rows identify are judged on the directions only
    their rows identify. All of it is in the space the regressors span, so no choice of base group or units counts."""
    if fit.se != "cluster" or len(restrictions) < 2:
        return False
    basis, groups, rounding = fit.basis, fit.groups, 1e-8
    turned = np.linalg.qr(solve_triangular(fit.triangle, restrictions.T, trans="T"))[0]
    # The scores of a drawn outcome: the actual one may never vary in some clusters, however many they are.
    drawn = np.random.default_rng(0).normal(size=len(basis))
    scores = basis * (drawn - basis @ (basis.T @ drawn))[:, None]
    summed = np.column_stack([np.bincount(groups, column) for column in scores.T]) / np.linalg.norm(scores, 2)
    _, spread, directions = np.linalg.svd(np.linalg.qr(summed, mode="r"))
    unmeasured = directions[(spread > rounding).sum() :]
    within = np.linalg.norm(basis @ unmeasured.T, axis=1) > rounding
    own = basis[np.isin(groups, groups[within])]
    share, directions = np.linalg.eigh(own.T @ own)
    alone = directions[:, share >= 1 - rounding]
    tested = alone @ alone.T @ turned
    rank = np.linalg.matrix_rank
    return bool(rank(summed @ tested, tol=rounding) < rank(tested, tol=rounding))


def wald_f(fit: Ols, restrictions: np.ndarray, values: np.ndarray | None = None) -> float | None:
    """The Wald F that restrictions @ coefficients equal values (zeros when None) under fit's SEs, or None when the
    data can't give it."""
    if too_few_clusters(fit, restrictions):
        return None
    q = len(restrictions)
    turned, mix = np.linalg.qr(solve_triangular(fit.triangle, restrictions.T, trans="T"))
    target = (np.zeros(q) if values is None else values) - restrictions[:, 0] * fit.level
    gap = turned.T @ fit.effects - solve_triangular(mix, target, trans="T")
    scores, correction = scored(fit, turned)
    root = np.linalg.qr(scores, mode="r")
    smallest = np.linalg.svd(root, compute_uv=False)[-1]
    if not sound(fit, turned, smallest):
        return None
    return float((solve_triangular(root, gap, trans="T") ** 2).sum() / correction / q)


def adds(share: float, rounding: float, nothing: float, enough: float) -> bool | None:
    """Whether a column whose new part is this share of its length adds something: it does when that is enough times
    rounding, which moves the share by about this much, and doesn't when it is below nothing, the most that rounding
    alone leaves, and rounding is under 1e-6. None when rounding leaves it unsure."""
    if share > enough * rounding:
        return True
    return False if rounding < 1e-6 and share < nothing else None


def powers_of_fitted(
    fit: Ols, exponents: list[int], basis: np.ndarray, enough: float
) -> tuple[np.ndarray, list[bool | None]]:
    """The standardized fitted values raised to each exponent, and whether a first, a second and so on of these columns
    adds something to basis, as adds says: when the fitted values never vary, none does. The fitted values take at most
    one value per distinct row of x, so once basis has as many columns as there are such rows less one, at most one
    more adds something, and with as many as the rows none does, exactly and whatever rounding makes of them."""
    fitted = fit.basis @ fit.effects
    size, rows = np.linalg.norm(fitted), len(fitted)
    # A decimal outcome is no exact double, and its level's rounding can hide or fake a column. So it adds to the doubt,
    # and only the fit's own, where it is the larger of the two, says that a column adds nothing.
    own, level = np.sqrt(rows) * fit.rounding, np.finfo(float).eps * abs(fit.level) * np.sqrt(rows)
    rounding, nothing = fit.rounding + level, 10 * own if level < own else 0
    varies = adds(size / fit.length, rounding / fit.length, nothing / fit.length, enough)
    if varies:
        z = fitted / fitted.std()
        powers = np.column_stack([z**exponent for exponent in exponents])
        new = powers / np.linalg.norm(powers, axis=0)
        new = new - basis @ (basis.T @ new)
        shares = np.linalg.svd(new, compute_uv=False)
        new = [adds(share, rounding / size, nothing / size, enough) for share in shares]
    else:
        powers, new = np.empty((rows, 0)), [varies] * len(exponents)
    if not all(new):
        room = rows - pd.DataFrame(fit.x).duplicated().sum() - basis.shape[1]
        new = [found if i < room else False for i, found in enumerate(new)]
    return powers, new


def with_powers(fit: Ols) -> tuple[np.ndarray, str | None]:
    """fit's regressors with the square and cube of the fitted values added, for RESET, and why it can't test them, if
    it can't."""
    n, k = fit.x.shape
    if n <= k + 2:
        return fit.x, f"RESET adds two terms to the model, so it needs more than {k + 2} rows, and the model has {n}."
    if fit.se == "cluster" and fit.df < 2:
        return fit.x, (
            "RESET tests the two terms it adds to the model together, which clustered SEs can do only with more than 2 "
            f"clusters, and the model has {fit.df + 1}."
        )
    # RESET's F moves by about rounding / share, so above this cut it is within 1e-5 of the exact one.
    powers, new = powers_of_fitted(fit, [2, 3], fit.basis, 5e5)
    if all(new):
        return np.column_stack([fit.x, powers]), None
    if None in new:
        return fit.x, (
            "RESET adds the square and cube of the fitted values to the model and tests the two together. Here "
            "rounding leaves it unsure whether both add anything new, as when some regressors are almost an exact "
            "combination of others, or the fitted values barely vary or take almost too few different values."
        )
    why = (
        "only one of them adds anything new, because the fitted values take too few different values for both, as when "
        "the only regressor takes three values"
        if any(new)
        else "neither adds anything new, because the fitted values take too few different values, as in a model of one "
        "category's dummies"
    )
    return fit.x, (
        "RESET adds the square and cube of the fitted values to the model and tests the two together. Here "
        f"{why}. That isn't a fault in the model."
    )


def white_regressors(fit: Ols) -> tuple[np.ndarray, str | None]:
    """The constant, the fitted values and, unless they take only two values, their square, for White's special form,
    and why there is no test, if there is none."""
    constant = np.ones((len(fit.x), 1))
    # White's statistic moves by more than RESET's F, so it takes a higher cut to be within 1e-5 of the exact one.
    powers, (varies, square) = powers_of_fitted(fit, [1, 2], constant / np.sqrt(len(constant)), 5e6)
    if varies is False:
        return constant, (
            "White's test asks whether the squared residuals change with the fitted values. Here the fitted values are "
            "all the same, within rounding, so there is nothing to compare. That isn't a fault in the model."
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


def lm_statistic(fit: Ols, x: np.ndarray) -> tuple[float | None, str | None]:
    """n times the R-squared of fit's squared residuals on x, Koenker's form of the Breusch-Pagan test: 0 when they
    never vary, within rounding. And why there is no statistic, if there is none."""
    n, squares = len(x), fit.residuals**2
    auxiliary = ols(squares, x, "classical", None)
    # How far rounding moves the squares' length. A residual carries that of the outcome's level, as a decimal outcome
    # is no exact double, and the fit's own.
    level = np.linalg.norm(fit.residuals) * np.finfo(float).eps * abs(fit.level)
    own = np.abs(fit.residuals).max() * fit.rounding
    hidden = 50 * (level + np.sqrt(n) * own)
    if auxiliary.length <= hidden:
        # Past a millionth of the squares, rounding could hide that they vary. Equal ones pass it once the outcome's
        # level, or the condition number times its length, is 9e7 times the residuals' size.
        if hidden < 1e-6 * np.linalg.norm(squares):
            return 0, None
    else:
        statistic, moved = n * auxiliary.r2, (level + own / 2) / auxiliary.length
        # About the most the statistic is off by, which it is when the rounding lines up with x.
        if np.sqrt(n * statistic) * moved + n * moved**2 <= 1e-5 * max(statistic, 1):
            return statistic, None
    return None, (
        "This test asks whether the squared residuals are larger in some rows than in others in step with the model. "
        "Here rounding leaves it unsure how much they vary, if at all, as when the outcome's level is many orders of "
        "magnitude above the size of the residuals, some regressors are almost an exact combination of others, or the "
        "residuals are almost all the same size. The statistic would be a guess."
    )


def no_f(test: str, se: str, few: bool = False) -> str:
    """Why a test has no F under these SEs, for the user. few: the clusters are too few for it."""
    name = "clustered" if se == "cluster" else se
    if few:
        too_few = "vary in too few of the clusters for"
        if test == "reset":
            return f"The square and cube of the fitted values {too_few} {name} SEs to test the two together."
        example = "as when several dummies are 1 for the same few clusters only"
        if test == "overall":
            return (
                f"There is no overall F under {name} SEs: some regressors {too_few} all the slopes to be tested "
                f"together, {example}."
            )
        return f"These terms {too_few} {name} SEs to test them together, {example}."
    if test == "reset":
        return (
            f"With the square and cube of the fitted values in the model, too little variation is left for {name} SEs "
            "to test the two, as when one row alone decides a term or the model then fits the outcome exactly."
        )
    if test == "overid":
        return (
            "The outcome or the instruments vary too little to test whether the instruments agree, as when one "
            "instrument is almost an exact combination of others."
        )
    if test == "endogeneity":
        return (
            f"The outcome or the first stage's residual varies too little for {name} SEs to test whether OLS and 2SLS "
            "differ, as when the instruments hardly move the regressor or the model then fits the outcome exactly."
        )
    example, far = "one term is almost an exact combination of others", ""
    if se != "classical":
        example = f"the outcome is the same for everyone in two of the groups dummies mark, or {example}"
    if se in ("HC2", "HC3"):
        far = f", or one row lies so far from the others that rounding leaves too little of an {se} F to trust"
        example += ", or one row holds a typo or a missing-value code such as 999999"
    if test == "overall":
        return (
            f"There is no overall F under {name} SEs: the outcome or some regressors don't vary enough to test all the "
            f"slopes together{far}, as when {example}."
        )
    return f"The outcome or these terms vary too little for {name} SEs to test them{far}, as when {example}."


def no_se(se: str) -> str:
    """Why an estimate has no SE under these SEs, nor the t, p and interval made from it, for the user."""
    others = "a term is almost an exact combination of others"
    if se == "classical":
        return f"There is no classical SE, because {others}."
    typo = "a few rows hold a typo many orders of magnitude out"
    if se == "cluster":
        return (
            "There is no clustered SE, because the outcome doesn't vary between the clusters that decide the estimate, "
            "or varies so much less between them than between others that rounding hides it, as when it never changes "
            "in the base group, which decides the intercept, or each cluster has its own dummy, or "
            f"{typo}, or because {others}."
        )
    return (
        f"There is no {se} SE, because the outcome doesn't vary in the rows that decide the estimate, or varies so "
        "much less there than in other rows that rounding hides it, as when a 0/1 outcome is the same for everyone in "
        f"the base group and in the group a dummy marks, or {typo}, or because "
        f"{others}{' or one row alone decides the estimate' if se in ('HC2', 'HC3') else ''}."
    )
