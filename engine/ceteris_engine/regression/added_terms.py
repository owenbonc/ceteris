"""The terms RESET and White's test add to a model, in exact arithmetic where rounding leaves them unsure, and the
statistic of the tests on squared residuals. The exported script carries this source too, as least_squares.py says."""

from fractions import Fraction
from math import fsum, sumprod

import numpy as np
import pandas as pd

from .least_squares import Ols, cleared, ols

# With at most this many distinct rows of regressors, exact fractions say which powers of the fitted values add nothing:
# 0.05 s on a million rows of three arms.
CELLS = 100
# And with at most this many terms that take a value other than 0 and 1, whose digits are what costs: beside dummies,
# 100 rows take up to 3 s with 30 of them and 8 with 40.
TERMS = 25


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
