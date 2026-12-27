"""What fixed and random effects fit: least squares on their transform of the data, and the R-squareds of random
effects. The exported script carries this source too, as least_squares.py says."""

import numpy as np

from .inference import combined
from .least_squares import Ols, ols, scaled, settled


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
