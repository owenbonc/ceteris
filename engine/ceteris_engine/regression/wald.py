"""The rule for when a Wald F can be computed, and what RESET adds. export.py writes these functions' source into the
exported script, so the app and the script share one rule: each needs only numpy and solve_triangular."""

import numpy as np
from scipy.linalg import solve_triangular


def orthonormal(x: np.ndarray) -> tuple[np.ndarray, np.ndarray, float]:
    """x, the constant first, as basis @ triangle with the basis orthonormal, and the condition number of its columns
    once centered and scaled: a model fitted on the basis loses no precision to a regressor's level or scale. Random
    effects' constant varies with the rows per unit, so to center a column is to take the constant's share out of it."""
    means = x[:, 0] @ x / (x[:, 0] @ x[:, 0])
    means[0] = 0
    centered = x - np.outer(x[:, 0], means)
    sizes = np.linalg.norm(centered, axis=0)
    basis, triangle = np.linalg.qr(centered / sizes)
    condition = np.linalg.cond(triangle)
    triangle = triangle * sizes
    triangle[0] += triangle[0, 0] * means
    return basis, triangle, float(condition)


def within_units(columns: np.ndarray, units: np.ndarray, keep: np.ndarray, levels: np.ndarray | float = 0):
    """What a panel estimator fits: each column's changes within its unit, plus keep, each row's share, of the unit's
    average less the column's level. Fixed effects keep none of it and random effects 1 less theta."""

    def averages(values: np.ndarray) -> np.ndarray:
        totals = np.column_stack([np.bincount(units, column) for column in values.T])
        return (totals / np.bincount(units)[:, None])[units]

    changes = columns - averages(columns)
    # Twice, since rounding the first average leaves a share of the column's level in the changes.
    return changes - averages(changes) + keep[:, None] * averages(columns - levels)


def too_few_clusters(basis: np.ndarray, turned: np.ndarray, groups: np.ndarray) -> bool:
    """Whether the regressors, whose orthonormal basis is given, vary in too few clusters for the restrictions, whose
    orthonormal basis in its terms is turned, to be tested together. groups: each row's cluster.

    Three effects that only two units' rows identify leave those two units' scores to measure them, which span one
    direction, so their F is huge whatever the data. The full covariance's rank can't tell, since the other
    coefficients' variance fills what is missing with next to nothing. So the clusters whose scores leave some direction
    of the model unmeasured are found, and the restrictions only their rows identify are judged on the directions only
    their rows identify. All of it is in the space the regressors span, so no choice of base group or units counts."""
    if turned.shape[1] < 2:
        return False
    rounding = 1e-8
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


def wald_f(
    y: np.ndarray,
    x: np.ndarray,
    se: str,
    groups: np.ndarray | None,
    left: int,
    restrictions: np.ndarray,
    values: np.ndarray | None = None,
    keep: np.ndarray | None = None,
) -> float | str:
    """The Wald F that restrictions @ coefficients equal values (zeros when None), or the kind of reason there is none.
    left: the error variance's degrees of freedom. keep: for a panel model of y on x by the units in groups, as
    within_units takes it; x then has the constant first under random effects and none under fixed effects."""
    q = len(restrictions)
    values = np.zeros(q) if values is None else values
    if keep is not None:
        fixed = not keep.any()
        if fixed:
            # A constant, which no change within a unit is correlated with, stands for the unit effects' average.
            x, restrictions = np.insert(x, 0, 1, axis=1), np.insert(restrictions, 0, 0, axis=1)
        # The levels go to the constant before the transform, which would round them into what it leaves.
        level, levels = y.mean(), x.mean(axis=0)
        levels[0] = 0
        values = values - restrictions[:, 0] * level
        restrictions = restrictions - np.outer(restrictions[:, 0], levels)
        y = within_units(y[:, None], groups, keep, level)[:, 0]
        x = within_units(x, groups, keep, levels)
        if fixed:
            x[:, 0] = 1
    n, k = x.shape
    basis, triangle, condition = orthonormal(x)
    # The F is the same for any restrictions that say the same thing, so it is taken on orthonormal ones.
    turned, mix = np.linalg.qr(solve_triangular(triangle, restrictions.T, trans="T"))
    if se == "cluster" and too_few_clusters(basis, turned, groups):
        return "too-few-clusters"
    tested = basis @ turned
    mean = x[:, 0] @ y / (x[:, 0] @ x[:, 0])
    target = values - restrictions[:, 0] * mean
    y = y - x[:, 0] * mean
    residuals = y - basis @ (basis.T @ y)
    gap = tested.T @ y - solve_triangular(mix, target, trans="T")
    # Rows whose cross product is the covariance of the gap, but for the correction. Its square root is never squared,
    # because that loses the small variances beside large ones.
    scores, correction = tested * residuals[:, None], 1.0
    if se == "classical":
        scores, correction = np.eye(q) * np.linalg.norm(residuals), 1 / left
    elif se == "HC1":
        correction = n / left
    elif se in ("HC2", "HC3"):
        spare = 1 - (basis**2).sum(axis=1)
        # A row the model fits exactly (leverage 1) has no residual to scale up, so these SEs aren't defined.
        if spare.min() <= 1e-8:
            return "too-little-variation"
        scores = scores / (np.sqrt(spare) if se == "HC2" else spare)[:, None]
    elif se == "cluster":
        scores = np.column_stack([np.bincount(groups, column) for column in scores.T])
        clusters = len(scores)
        # As Stata's xtreg, fe does, this doesn't count the unit effects fixed effects absorb.
        correction = clusters / (clusters - 1) * (n - 1) / (n - k)
    root = np.linalg.qr(scores, mode="r")
    smallest = np.linalg.svd(root, compute_uv=False)[-1]
    # Rounding moves the F by about this share: a double's precision, times the regressors' condition number, times the
    # outcome's length over the smallest SE. Above 1e-6 there is no F, so any F given is within 1e-5 of the exact one,
    # but for restrictions that weigh together regressors whose SDs are twelve orders of magnitude or more apart,
    # which it doesn't count.
    # An F that exists is always given while the condition number times the ratio of the outcome's SD to the smallest
    # residual SD is under 1e7. Under random effects with clustered SEs that holds under 1e5 and while every row keeps
    # 0.01 or more of its unit's average: beside a group whose outcome never changes, the SEs shrink with keep squared.
    rounding = np.finfo(float).eps * condition * np.linalg.norm(y)
    if not rounding < 1e-6 * smallest:
        return "too-little-variation"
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


def no_f(test: str, se: str, kind: str) -> str:
    """Why a test has no F under these SEs, for the user. kind: as wald_f answers."""
    name = "clustered" if se == "cluster" else se
    if kind == "too-few-clusters":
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
    example = "one term is almost an exact combination of others"
    if se != "classical":
        example = f"the outcome is the same for everyone in two of the groups dummies mark, or {example}"
    if test == "overall":
        return (
            f"There is no overall F under {name} SEs: the outcome or some regressors don't vary enough to test all the "
            f"slopes together, as when {example}."
        )
    return f"The outcome or these terms vary too little for {name} SEs to test them, as when {example}."
