"""The engine's least squares, the rule for when a Wald F can be computed, and what RESET and White's test add.
export.py writes these definitions' source into the exported script, so the app and the script share one fit and one
rule: each needs only numpy, pandas, NamedTuple, solve_triangular and BLOCK_ROWS."""

from typing import NamedTuple

import numpy as np
import pandas as pd
from scipy.linalg import solve_triangular

# In Pyodide, against blocks of 1,024 rows, the worst F found is at least 5 times nearer the exact one, and a fit of
# 100,000 rows on 20 regressors takes 0.11 s in place of 0.07. 128, 256 and 512 are faster, and each less exact.
BLOCK_ROWS = 64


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


def orthonormal(x: np.ndarray) -> tuple[np.ndarray, np.ndarray, float, np.ndarray]:
    """x, the constant first and the others less their means, as basis @ triangle with the basis orthonormal, the
    condition number of these columns once scaled, and the means: a model fitted on the basis loses no precision to a
    regressor's level or scale."""
    means = x.mean(axis=0)
    means[0] = 0
    centered = x - means
    sizes = np.linalg.norm(centered, axis=0)
    basis, triangle = in_blocks(centered / sizes)
    return basis, triangle * sizes, float(np.linalg.cond(triangle)), means


class Ols(NamedTuple):
    """Least squares of y on x under one SE type. _replace(se=, groups=) reads the same fit under another."""

    se: str
    groups: np.ndarray | None  # each row's cluster, numbered from 0, under cluster SEs
    x: np.ndarray
    basis: np.ndarray
    triangle: np.ndarray
    condition: float
    level: float  # y's mean
    length: float  # the norm of y about its mean
    effects: np.ndarray  # y's coefficients on the basis
    residuals: np.ndarray
    leverage: np.ndarray

    @property
    def df(self) -> int:
        """The t and F tests' denominator degrees of freedom: rows less coefficients, or clusters less one."""
        return int(self.groups.max()) if self.se == "cluster" else self.x.shape[0] - self.x.shape[1]

    @property
    def fitted(self) -> np.ndarray:
        return self.level + self.basis @ self.effects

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
        return float((self.effects**2).sum() / self.length**2)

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
    level = y.mean()
    y = y - level
    effects, residuals = refined(y, basis, x - means, triangle)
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


def scored(fit: Ols, turned: np.ndarray) -> tuple[np.ndarray, float]:
    """Rows whose cross product is the covariance of turned.T @ fit.effects under fit's SEs, but for the correction
    beside them. Their cross product is never formed, because that loses the small variances beside large ones."""
    n, k = fit.x.shape
    if fit.se == "classical":
        return turned * np.sqrt(np.mean(fit.residuals**2)), n / (n - k)
    scores = (fit.basis @ turned) * fit.residuals[:, None]
    if fit.se == "HC1":
        return scores, n / (n - k)
    if fit.se in ("HC2", "HC3"):
        spare = 1 - fit.leverage
        return scores / (np.sqrt(spare) if fit.se == "HC2" else spare)[:, None], 1.0
    if fit.se == "cluster":
        scores = np.column_stack([np.bincount(fit.groups, column) for column in scores.T])
        clusters = len(scores)
        return scores, clusters / (clusters - 1) * (n - 1) / (n - k)
    return scores, 1.0


def combined(fit: Ols, weights: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Each row of weights @ coefficients, and its SE under fit's SEs."""
    # An infinite weight gives an undefined number, which no answer carries (section 8), rather than an exception.
    turned = solve_triangular(fit.triangle, weights.T, trans="T", check_finite=False)
    scores, correction = scored(fit, turned)
    return turned.T @ fit.effects + weights[:, 0] * fit.level, np.sqrt(correction) * np.linalg.norm(scores, axis=0)


def sound(fit: Ols, turned: np.ndarray, smallest: float) -> bool:
    """Whether rounding is small enough beside smallest, the smallest singular value of scored(fit, turned), for a test
    on turned's orthonormal columns to be trusted."""
    # Rounding moves the F in proportion to the rounding of the outcome's SD over the smallest residual SD, and by up to
    # the root of the number of rows more where a few rows vary far more than the rest beside regressors that are near
    # copies. From 2e-7 there is no F. One given is within 1e-5 of the exact one but there, where the worst found is
    # off by 2e-3, on a million rows in Pyodide, and for restrictions that weigh together regressors whose SDs are
    # twelve orders of magnitude or more apart, which this doesn't count.
    # An F that exists is given while the condition number times the ratio of those SDs is under 8e8, on any number of
    # rows. The smallest residual SD is the one that the SEs of the tested effects, or of any combination of them, stand
    # for: where the scores of a few clusters nearly cancel, that is far below the rows' own.
    if not fit.rounding / np.sqrt(len(fit.x)) < 2e-7 * smallest:
        return False
    if fit.se not in ("HC2", "HC3"):
        return True
    # These divide a row's residual by what its leverage leaves of 1, and with it the residual's rounding, which grows
    # with the rows that a row far out is summed with. From 2e-6 there is no F, which keeps what this adds under 1e-5.
    # One that exists is given while the condition number plus the root of the number of rows, times that root and
    # the ratio of SDs above, over 1 less the largest leverage, is under 9e9.
    n, spare = len(fit.x), 1 - fit.leverage
    carried = np.linalg.norm(fit.basis @ turned, axis=1) / (np.sqrt(spare) if fit.se == "HC2" else spare)
    rounding = np.finfo(float).eps * (fit.condition + np.sqrt(n)) * fit.length
    return bool(rounding * carried.max() < 2e-6 * smallest)


def wald_f(fit: Ols, restrictions: np.ndarray, values: np.ndarray | None = None) -> float | None:
    """The Wald F that restrictions @ coefficients equal values (zeros when None) under fit's SEs, or None when the
    data can't give it."""
    q = len(restrictions)
    if fit.se in ("HC2", "HC3") and fit.exact.any():
        return None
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


def no_f(test: str, se: str) -> str:
    """Why a test has no F under these SEs, for the user."""
    name = "clustered" if se == "cluster" else se
    if test == "reset":
        return (
            f"With the square and cube of the fitted values in the model, too little variation is left for {name} SEs "
            "to test the two, as when one row alone decides a term or the model then fits the outcome exactly."
        )
    example, far = "one term is almost an exact combination of others", ""
    if se == "cluster":
        example = f"several dummies are 1 for the same few clusters only, or {example}"
    elif se != "classical":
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
