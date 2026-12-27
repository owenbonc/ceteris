"""Estimates, SEs and Wald Fs under a fit's SEs, and the rule for when the data can give them. The exported script
carries this source too, as least_squares.py says."""

from fractions import Fraction
from math import frexp, gcd, lcm

import numpy as np
from scipy.linalg import solve_triangular

from .least_squares import ALONE, Ols, over, passes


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
