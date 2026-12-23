"""Check's numbers for each row, judged against exact rational arithmetic (exact.py) on designs with a row far out on a
regressor or on the outcome. Inside the envelope test_wald.py states, with the smallest residual SD taken without the
row, each leverage, Cook's distance and studentized residual is given and is the exact one within TOLERANCE; one the
model leaves infinite, because it fits every other row exactly, is never given."""

import time
from fractions import Fraction

import numpy as np
import pandas as pd
import pytest
from exact import Design, Exact
from test_wald import ENVELOPE, TOLERANCE

from ceteris_engine import EngineError
from ceteris_engine.regression.diagnose import diagnose


def answer(y: np.ndarray, x: np.ndarray) -> dict | None:
    """None when the model fits every row but one exactly."""
    regressors = [f"x{i}" for i in range(x.shape[1])]
    frame = pd.DataFrame(x, columns=regressors).assign(y=y)
    try:
        return diagnose(frame, {"outcome": "y", "regressors": regressors, "se": "classical"})
    except EngineError as error:
        assert error.kind == "no-test", error.message
        return None


def exact(y: np.ndarray, x: np.ndarray) -> tuple[Exact, float]:
    """The exact fit, and the design's difficulty: the condition number times the outcome's SD over the smallest
    residual SD, with every row and without each."""
    k = x.shape[1]
    design = Design("", y, x, np.arange(len(y)), np.eye(1, k + 1, 1), np.zeros(1), 1.0)
    fit = Exact(design)
    squares = fit.residuals**2 * Fraction(1, fit.det**2)
    smallest = min(squares.sum() - squares * fit.det / fit.spare)
    total = fit.y @ fit.y - Fraction(int(fit.y.sum()) ** 2, fit.n)
    spread = float(total / smallest) ** 0.5 if smallest else np.inf
    return fit, design._replace(spread=spread).difficulty


def far_out(rng: np.random.Generator) -> tuple[np.ndarray, np.ndarray]:
    k = int(rng.integers(1, 5))
    n = int(rng.integers(k + 4, 61))
    x = rng.normal(size=(n, k))
    if k > 1 and rng.random() < 0.5:
        x[:, 1] = x[:, 0] + 10.0 ** rng.uniform(-6, 0) * x[:, 1]
    errors = rng.normal(size=n) * 10.0 ** rng.uniform(-6, 1)
    if rng.random() < 0.6:
        x[3, rng.integers(0, k)] += 10.0 ** rng.uniform(1, 4)
    if rng.random() < 0.6:
        errors[rng.choice([3, 4])] += 10.0 ** rng.uniform(1, 8) * errors.std()
    y = rng.choice([0, 10, 1e4]) + x @ (rng.normal(size=k) / x.std(axis=0)) + errors
    return y, x


def test_every_rows_numbers_are_the_exact_ones_beside_a_row_far_out():
    rng, wrong, seen = np.random.default_rng(0), [], 0
    for _ in range(800):
        y, x = far_out(rng)
        fit, difficulty = exact(y, x)
        # The model itself is refused with a leverage of 1 or an R-squared of 1, within rounding.
        if difficulty >= ENVELOPE or min(fit.spare) < 2e-8 * fit.det or 1 - fit.r2() < 2e-12:
            continue
        seen += 1
        result, (cooks, studentized) = answer(y, x), fit.influence()
        if result is None:
            wrong.append(("refused", difficulty))
            continue
        for name, value in (("leverage", fit.leverage().astype(float)), ("cooks", cooks), ("studentized", studentized)):
            off = np.abs(np.abs(result[name]) - value) / np.maximum(value, 1)
            if not off.max() <= TOLERANCE:
                wrong.append((name, off.max(), difficulty))
    assert seen > 500
    assert not wrong, (len(wrong), seen, wrong[:5])


def all_but_one(rng: np.random.Generator) -> tuple[np.ndarray, np.ndarray]:
    """Whole numbers on which the model fits every row exactly but one."""
    n = int(rng.choice([12, 60, 300]))
    if rng.random() < 0.3:
        group = np.arange(n) % 4
        y, x = rng.normal(20, 4, 4).round(1)[group], (group[:, None] == np.arange(1, 4)) * 1.0
    elif rng.random() < 0.5:
        year = rng.integers(1960, 2015) + np.arange(n) % 6 * 1.0
        y, x = 3 * year, np.column_stack([year, year**2, year**3][: rng.integers(1, 4)])
    else:
        x = rng.integers(-2_000, 2_000, (n, 2)) / 64 + 2.0 ** rng.integers(0, 20) * rng.integers(0, 2)
        x[:, 1] = x[:, 0] + (x[:, 1] - x[:, 0]) * 2.0 ** -rng.integers(0, 20)
        y = x @ rng.integers(1, 9, 2)
    y[5] += rng.choice([1, 64, 2**12])
    return y, x


def test_a_studentized_residual_that_is_infinite_is_never_given():
    rng, given, seen = np.random.default_rng(2), [], 0
    for _ in range(300):
        y, x = all_but_one(rng)
        fit, difficulty = exact(y, x)
        assert difficulty == np.inf and np.isinf(fit.influence()[1]).any()
        seen += 1
        if answer(y, x) is not None:
            given.append((x.shape, y[:7]))
    assert not given, (len(given), seen, given[:3])


@pytest.mark.parametrize(
    ("noise", "given"), [(1e-7, True), (1e-8, True), (1e-11, False), (1e-13, False), (1e-15, False)]
)
def test_the_other_rows_misfit_must_stand_clear_of_rounding(noise, given):
    """Given anyway, the studentized residual would be off by 1.1e-5 at 1e-11, and by 1.1e-3 at 1e-13."""
    rng = np.random.default_rng(1)
    x = rng.normal(size=(60, 2))
    y = x @ [1, 2] + noise * rng.normal(size=60)
    y[5] += 10
    result = answer(y, x)
    assert (result is not None) == given
    if given:
        assert np.abs(result["studentized"]) == pytest.approx(exact(y, x)[0].influence()[1], rel=TOLERANCE)


@pytest.mark.parametrize(("apart", "separate"), [(3e-9, False), (1e-10, True)])
def test_near_copies_beside_a_row_of_high_leverage_are_never_said_to_fit_every_other_row(apart, separate):
    """separate: the row is far out on a regressor of its own, so the copies stay near copies without it."""
    rng = np.random.default_rng(1)
    a, noise, errors, other = rng.normal(size=(4, 80))
    (other if separate else a)[3] = 400
    x = np.column_stack([a, a + apart * noise, other])
    y = a + errors
    result = answer(y, x)
    assert result is not None
    assert max(result["leverage"]) > 0.999
    assert np.abs(result["studentized"]) == pytest.approx(exact(y, x)[0].influence()[1], abs=TOLERANCE)


def test_a_large_sample_is_never_fitted_again_row_by_row():
    rng = np.random.default_rng(1)
    x = rng.normal(size=(60_000, 5))
    began = time.process_time()
    assert answer(x.sum(axis=1) + rng.normal(size=60_000), x)
    assert time.process_time() - began < 5
