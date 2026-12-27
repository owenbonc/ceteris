"""Two-stage least squares from its first stage's basis, and the overidentification statistic. The exported script
carries this source too, as least_squares.py says."""

import numpy as np

from .inference import sound
from .least_squares import CORRECT, REFIT, Ols, corrected, passes, refined, scaled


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
