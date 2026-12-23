"""The rule for when a Wald F can be computed, and what RESET adds. export.py writes these functions' source into the
exported script, so the app and the script share one rule: each needs only numpy and solve_triangular."""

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


def wald_f(
    y: np.ndarray,
    x: np.ndarray,
    se: str,
    groups: np.ndarray | None,
    restrictions: np.ndarray,
    values: np.ndarray | None = None,
) -> float | None:
    """The Wald F that restrictions @ coefficients equal values (zeros when None), or None when the data can't give
    it."""
    (n, k), q = x.shape, len(restrictions)
    basis, triangle, condition = orthonormal(x)
    # The F is the same for any restrictions that say the same thing, so it is taken on orthonormal ones.
    turned, mix = np.linalg.qr(solve_triangular(triangle, restrictions.T, trans="T"))
    tested = basis @ turned
    target = (np.zeros(q) if values is None else values) - restrictions[:, 0] * y.mean()
    y = y - y.mean()
    residuals = y - basis @ (basis.T @ y)
    gap = tested.T @ y - solve_triangular(mix, target, trans="T")
    # Rows whose cross product is the covariance of the gap, but for the correction. Its square root is never squared,
    # because that loses the small variances beside large ones.
    scores, correction = tested * residuals[:, None], 1.0
    if se == "classical":
        scores, correction = np.eye(q) * np.linalg.norm(residuals), 1 / (n - k)
    elif se == "HC1":
        correction = n / (n - k)
    elif se in ("HC2", "HC3"):
        spare = 1 - (basis**2).sum(axis=1)
        # A row the model fits exactly (leverage 1) has no residual to scale up, so these SEs aren't defined.
        if spare.min() <= 1e-8:
            return None
        scores = scores / (np.sqrt(spare) if se == "HC2" else spare)[:, None]
    elif se == "cluster":
        scores = np.column_stack([np.bincount(groups, column) for column in scores.T])
        clusters = len(scores)
        correction = clusters / (clusters - 1) * (n - 1) / (n - k)
    root = np.linalg.qr(scores, mode="r")
    smallest = np.linalg.svd(root, compute_uv=False)[-1]
    # Rounding moves the F by about this share: a double's precision, times the regressors' condition number, times the
    # outcome's length over the smallest SE. Above 1e-6 there is no F, so any F given is within 1e-5 of the exact one,
    # but for restrictions that weigh together regressors whose SDs are twelve orders of magnitude or more apart,
    # which it doesn't count.
    # An F that exists is always given while the condition number times the ratio of the outcome's SD to the smallest
    # residual SD is under 1e7.
    rounding = np.finfo(float).eps * condition * np.linalg.norm(y)
    if not rounding < 1e-6 * smallest:
        return None
    return float((solve_triangular(root, gap, trans="T") ** 2).sum() / correction / q)


def with_powers(y: np.ndarray, x: np.ndarray) -> tuple[np.ndarray, str | None]:
    """x with the square and cube of the fitted values added, for RESET, and why it can't test them, if it can't."""
    n, k = x.shape
    if n <= k + 2:
        return x, f"RESET adds two terms to the model, so it needs more than {k + 2} rows, and the model has {n}."
    basis, _, condition = orthonormal(x)
    y = y - y.mean()
    fitted = basis @ (basis.T @ y)
    rounding, adds = np.finfo(float).eps * condition * np.linalg.norm(y) / 1e-6, 0
    # Otherwise every fitted value is the same, within rounding.
    if np.linalg.norm(fitted) > rounding:
        # Standardized, the powers span the same columns with far less collinearity.
        z = fitted / fitted.std()
        powers = np.column_stack([z**2, z**3])
        new = powers / np.linalg.norm(powers, axis=0)
        new = new - basis @ (basis.T @ new)
        adds = (np.linalg.svd(new, compute_uv=False) > rounding / np.linalg.norm(fitted)).sum()
    if adds == 2:
        return np.column_stack([x, powers]), None
    why = (
        "only one of them adds anything new, because the fitted values take too few different values for both, as when "
        "the only regressor takes three values"
        if adds
        else "neither adds anything new, because the fitted values take too few different values, as in a model of one "
        "category's dummies"
    )
    return x, (
        "RESET adds the square and cube of the fitted values to the model and tests the two together. Here "
        f"{why}. That isn't a fault in the model."
    )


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
