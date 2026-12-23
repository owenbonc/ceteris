"""The engine's least squares, the rule for when an SE or a Wald F can be given, and what RESET and White's test add.
export.py writes these definitions' source into the exported script, so the app and the script share one fit and one
rule: each needs only numpy, NamedTuple and solve_triangular."""

from typing import NamedTuple

import numpy as np
from scipy.linalg import solve_triangular


def orthonormal(x: np.ndarray) -> tuple[np.ndarray, np.ndarray, float]:
    """x, the constant first, as basis @ triangle with the basis orthonormal, and the condition number of its columns
    once centered and scaled: a model fitted on the basis loses no precision to a regressor's level or scale."""
    means = x.mean(axis=0)
    means[0] = 0
    centered = x - means
    sizes = np.linalg.norm(centered, axis=0)
    basis, triangle = np.linalg.qr(centered / sizes)
    condition = np.linalg.cond(triangle)
    triangle = triangle * sizes
    triangle[0] += triangle[0, 0] * means
    return basis, triangle, float(condition)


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


def ols(y: np.ndarray, x: np.ndarray, se: str, groups: np.ndarray | None) -> Ols:
    """Least squares of y on x, the constant first, on an orthonormal basis of x."""
    y, x = np.asarray(y, dtype=float), np.asarray(x, dtype=float)
    basis, triangle, condition = orthonormal(x)
    level = y.mean()
    y = y - level
    effects = basis.T @ y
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
        residuals=y - basis @ effects,
        leverage=(basis**2).sum(axis=1),
    )


def scored(fit: Ols, turned: np.ndarray) -> tuple[np.ndarray, float]:
    """Rows whose cross product is the covariance of turned.T @ fit.effects under fit's SEs, but for the correction
    beside them. Their cross product is never formed, because that loses the small variances beside large ones. All
    zero where the SEs aren't defined, so that sound gives nothing made from them."""
    n, k = fit.x.shape
    if fit.se == "classical":
        return turned * np.linalg.norm(fit.residuals), 1 / (n - k)
    scores = (fit.basis @ turned) * fit.residuals[:, None]
    if fit.se == "HC1":
        return scores, n / (n - k)
    if fit.se in ("HC2", "HC3"):
        spare = 1 - fit.leverage
        # A row the model fits exactly (leverage 1) has no residual to scale up.
        if spare.min() <= 1e-8:
            return np.zeros_like(scores), 1.0
        return scores / (np.sqrt(spare) if fit.se == "HC2" else spare)[:, None], 1.0
    if fit.se == "cluster":
        scores = np.column_stack([np.bincount(fit.groups, column) for column in scores.T])
        clusters = len(scores)
        return scores, clusters / (clusters - 1) * (n - 1) / (n - k)
    return scores, 1.0


def sound(fit: Ols, smallest: np.ndarray) -> np.ndarray:
    """Whether the data can give what is made from smallest: the least of the uncorrected SEs, as scored's columns give
    them, of the combinations it tests, each with weights of length 1 on the basis. Exactly zero in the data, it is
    computed as rounding.

    Rounding moves an SE, a t or an F by about its share of smallest. Above 1e-6 there is none, so any given is within
    1e-5 of the exact one, but for restrictions that weigh together regressors whose SDs are twelve orders of magnitude
    or more apart, which it doesn't count. One that exists is always given while the condition number times the ratio
    of the outcome's SD to the smallest residual SD is under 1e7."""
    return fit.rounding < 1e-6 * smallest


def combined(fit: Ols, weights: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Each row of weights @ coefficients, its SE under fit's SEs, and whether the data can give that SE."""
    # An infinite weight gives an undefined number, which no answer carries (section 8), rather than an exception.
    turned = solve_triangular(fit.triangle, weights.T, trans="T", check_finite=False)
    lengths = np.linalg.norm(turned, axis=0)
    scores, correction = scored(fit, turned / lengths)
    smallest = np.linalg.norm(scores, axis=0)
    ses = np.sqrt(correction) * smallest * lengths
    # An SE too large for a number isn't one the data can't give: the answer is refused for it, with its own advice.
    given = sound(fit, smallest) | ~np.isfinite(ses)
    return turned.T @ fit.effects + weights[:, 0] * fit.level, ses, given


def wald_f(fit: Ols, restrictions: np.ndarray, values: np.ndarray | None = None) -> float | None:
    """The Wald F that restrictions @ coefficients equal values (zeros when None) under fit's SEs, or None when the
    data can't give it."""
    q = len(restrictions)
    # The F is the same for any restrictions that say the same thing, so it is taken on orthonormal ones.
    turned, mix = np.linalg.qr(solve_triangular(fit.triangle, restrictions.T, trans="T"))
    target = (np.zeros(q) if values is None else values) - restrictions[:, 0] * fit.level
    gap = turned.T @ fit.effects - solve_triangular(mix, target, trans="T")
    scores, correction = scored(fit, turned)
    root = np.linalg.qr(scores, mode="r")
    if not sound(fit, np.linalg.svd(root, compute_uv=False)[-1]):
        return None
    return float((solve_triangular(root, gap, trans="T") ** 2).sum() / correction / q)


def powers_of_fitted(fit: Ols, exponents: list[int], basis: np.ndarray) -> tuple[np.ndarray, int]:
    """The standardized fitted values raised to each exponent, and how many of these columns add something to basis,
    within rounding: none when every fitted value is the same."""
    fitted = fit.basis @ fit.effects
    size = np.linalg.norm(fitted)
    if 1e-6 * size <= fit.rounding:
        return np.empty((len(fitted), 0)), 0
    # Standardized, the powers span the same columns with far less collinearity.
    z = fitted / fitted.std()
    powers = np.column_stack([z**exponent for exponent in exponents])
    new = powers / np.linalg.norm(powers, axis=0)
    new = new - basis @ (basis.T @ new)
    return powers, int((np.linalg.svd(new, compute_uv=False) > fit.rounding / size / 1e-6).sum())


def with_powers(fit: Ols) -> tuple[np.ndarray, str | None]:
    """fit's regressors with the square and cube of the fitted values added, for RESET, and why it can't test them, if
    it can't."""
    n, k = fit.x.shape
    if n <= k + 2:
        return fit.x, f"RESET adds two terms to the model, so it needs more than {k + 2} rows, and the model has {n}."
    powers, adds = powers_of_fitted(fit, [2, 3], fit.basis)
    if adds == 2:
        return np.column_stack([fit.x, powers]), None
    why = (
        "only one of them adds anything new, because the fitted values take too few different values for both, as when "
        "the only regressor takes three values"
        if adds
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
    powers, adds = powers_of_fitted(fit, [1, 2], constant / np.sqrt(len(constant)))
    if adds:
        return np.column_stack([constant, powers[:, :adds]]), None
    return constant, (
        "White's test asks whether the squared residuals change with the fitted values. Here the fitted values are all "
        "the same, within rounding, so there is nothing to compare. That isn't a fault in the model."
    )


def lm_statistic(fit: Ols, x: np.ndarray) -> float:
    """n times the R-squared of fit's squared residuals on x: Koenker's form of the Breusch-Pagan test."""
    auxiliary = ols(fit.residuals**2, x, "classical", None)
    # Squares that are all the same, within the rounding the residuals carry, leave nothing to explain.
    if auxiliary.length <= 2 * np.abs(fit.residuals).max() * fit.rounding:
        return 0
    return len(x) * auxiliary.r2


def no_f(test: str, se: str) -> str:
    """Why a test has no F under these SEs, for the user."""
    name = "clustered" if se == "cluster" else se
    if test == "reset":
        return (
            f"With the square and cube of the fitted values in the model, too little variation is left for {name} SEs "
            "to test the two, as when one row alone decides a term or the model then fits the outcome exactly."
        )
    example = "one term is almost an exact combination of others"
    if se == "cluster":
        example = f"several dummies are 1 for the same few clusters only, or {example}"
    elif se != "classical":
        example = f"the outcome is the same for everyone in two of the groups dummies mark, or {example}"
    if test == "overall":
        return (
            f"There is no overall F under {name} SEs: the outcome or some regressors don't vary enough to test all the "
            f"slopes together, as when {example}."
        )
    return f"The outcome or these terms vary too little for {name} SEs to test them, as when {example}."


def no_se(se: str) -> str:
    """Why an estimate has no SE under these SEs, nor the t, p and interval made from it, for the user."""
    others = "a term is almost an exact combination of others"
    if se == "classical":
        return f"There is no classical SE, because {others}."
    if se == "cluster":
        return (
            "There is no clustered SE, because the outcome doesn't vary between the clusters that decide the estimate, "
            "as when it never changes in the base group, which decides the intercept, or each cluster has its own "
            f"dummy, or because {others}."
        )
    return (
        f"There is no {se} SE, because the outcome doesn't vary in the rows that decide the estimate, as when a 0/1 "
        "outcome is the same for everyone in the base group and in the group a dummy marks, or because "
        f"{others}."
    )
