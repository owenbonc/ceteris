"""Check's numbers for each row, judged against exact rational arithmetic (exact.py) on designs with a row far out on a
regressor or on the outcome. Inside the envelope test_wald.py states, with the smallest residual SD taken without the
row, each residual, fitted value, leverage, Cook's distance and studentized residual of these designs is given and is
the exact one within TOLERANCE, and beside near copies far outside it too. A studentized residual the model leaves
infinite, because it fits every other row exactly, is never given, and Check's other numbers are the exact ones beside
it."""

import time
from fractions import Fraction

import numpy as np
import pandas as pd
import pytest
from exact import Design, Exact
from statsmodels.stats.stattools import jarque_bera
from test_wald import ENVELOPE, TOLERANCE

from ceteris_engine.regression import wald
from ceteris_engine.regression.diagnose import _without, diagnose, diagnostic_test
from ceteris_engine.regression.wald import combined, ols

EXACT = "the model fits every other row exactly, within rounding"
UNSURE = "rounding leaves it unsure how far the model is from fitting every other row exactly"


def checked(y: np.ndarray, x: np.ndarray) -> dict:
    regressors = [f"x{i}" for i in range(x.shape[1])]
    frame = pd.DataFrame(x, columns=regressors).assign(y=y)
    return diagnose(frame, {"outcome": "y", "regressors": regressors, "se": "classical"})


def answer(y: np.ndarray, x: np.ndarray) -> dict | str:
    """The reason when some row is given no studentized residual."""
    result = checked(y, x)
    return result.get("noStudentized", result)


def kept_from(result: dict, studentized: np.ndarray) -> bool:
    """Whether result leaves out the studentized residuals that are infinite, saying the fit is exact, and no other."""
    none = [value is None for value in result["studentized"]]
    return EXACT in result.get("noStudentized", "") and none == np.isinf(studentized).tolist()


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


def misfit(fit: Exact, y: np.ndarray) -> np.ndarray:
    """The exact residuals, in y's units."""
    return (fit.residuals * Fraction(float(y.max())) / (int(fit.y.max()) * fit.det)).astype(float)


def plotted_off(result: dict, fit: Exact, y: np.ndarray) -> dict[str, float]:
    """How far Check's other numbers are from the exact ones, the residuals and fitted values in residual SDs."""
    residuals = misfit(fit, y)
    _, _, skewness, kurtosis = jarque_bera(residuals)
    return {
        "residuals": np.abs(result["residuals"] - residuals).max() / residuals.std(),
        "fitted": np.abs(result["fitted"] - (y - residuals)).max() / residuals.std(),
        "leverage": np.abs(result["leverage"] - fit.leverage().astype(float)).max(),
        "skewness": abs(result["skewness"] - skewness),
        "kurtosis": abs(result["kurtosis"] - kurtosis) / kurtosis,
    }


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


def copies(rng: np.random.Generator) -> tuple[np.ndarray, np.ndarray]:
    """Near copies that row 3 nearly alone tells apart. The other rows' outcome follows what tells them apart, and row
    3's doesn't."""
    n, k = int(rng.integers(8, 61)), int(rng.integers(2, 5))
    x, apart = rng.normal(size=(n, k)), rng.normal(size=n)
    apart[3] = np.sqrt(n) * 10.0 ** rng.uniform(1, 4)
    follows = np.where(np.arange(n) == 3, rng.normal(), apart) * 10.0 ** rng.uniform(-1, 1)
    x[:, 1] = x[:, 0] + 10.0 ** rng.uniform(-7, -4) / apart[3] * np.sqrt(n) * apart
    return rng.choice([0, 10]) + x[:, 0] + follows + rng.normal(size=n) * 10.0 ** rng.uniform(-1, 1), x


@pytest.mark.parametrize("family", [far_out, copies])
def test_every_rows_numbers_are_the_exact_ones_beside_a_row_far_out(family):
    rng, wrong, seen = np.random.default_rng(0), [], 0
    for _ in range(1_000):
        y, x = family(rng)
        fit, difficulty = exact(y, x)
        # The model itself is refused with a leverage of 1 or an R-squared of 1, within rounding.
        if difficulty >= ENVELOPE or min(fit.spare) < 2e-8 * fit.det or 1 - fit.r2() < 2e-12:
            continue
        seen += 1
        result, (cooks, studentized) = answer(y, x), fit.influence()
        if isinstance(result, str):
            wrong.append(("refused", difficulty))
            continue
        for name, value in (("leverage", fit.leverage().astype(float)), ("cooks", cooks), ("studentized", studentized)):
            off = np.abs(np.abs(result[name]) - value) / np.maximum(value, 1)
            if not off.max() <= TOLERANCE:
                wrong.append((name, off.max(), difficulty))
        wrong += [(name, off, difficulty) for name, off in plotted_off(result, fit, y).items() if not off <= TOLERANCE]
    assert seen > 500
    assert not wrong, (len(wrong), seen, wrong[:5])


def test_a_row_that_nearly_alone_tells_two_copies_apart_is_given_its_studentized_residual():
    """Without row 3 the R-squared is 0.46."""
    a, apart, errors = np.random.default_rng(133).normal(size=(3, 20))
    follows, apart[2] = np.where(np.arange(20) == 2, 0, apart), 6_000
    y, x = (a + follows + 1.2 * errors).round(3), np.column_stack([a, a + 2e-6 / 6_000 * apart])
    fit, difficulty = exact(y, x)
    assert 8e6 < difficulty < ENVELOPE
    result = answer(y, x)
    assert isinstance(result, dict), result
    assert abs(result["studentized"][2]) == pytest.approx(2.618086, abs=TOLERANCE)
    assert fit.influence()[1][2] == pytest.approx(2.618086, abs=1e-6)


@pytest.mark.parametrize("beside", ["nothing", "a row of leverage near 1", "a near copy"])
def test_rounding_barely_shows_in_check_beside_three_rows_a_million_times_further_out(beside):
    """The fit's own residuals are this exact, so Check's are too: with every row, without the one of high leverage,
    and with the rounding of a near copy taken out."""
    for seed in range(5):
        rng = np.random.default_rng(seed)
        far, a, apart = np.arange(2_000) < 3, rng.integers(-64, 65, 2_000) / 64, rng.integers(-8, 9, 2_000)
        if beside == "a row of leverage near 1":
            a[7] = 20_000
        x = np.column_stack([far, a, a + apart / 2**30] if beside == "a near copy" else [far, a])
        y = 4e9 * far + a + rng.integers(-500, 501, 2_000)
        result, (cooks, studentized) = answer(y, x), exact(y, x)[0].influence()
        assert isinstance(result, dict), result
        assert np.abs(result["studentized"]) == pytest.approx(studentized, rel=0, abs=2e-8)
        assert result["cooks"] == pytest.approx(cooks, rel=2e-8, abs=2e-8)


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


def leveled(rng: np.random.Generator) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """An outcome typed to at most three decimals, at a level of 0 to 1e12, that the model fits exactly or misses by one
    to 1e4 units of the last decimal, but for a typo in row 6. Last, the outcome in those units, which no double
    rounds."""
    n, k, unit = int(10 ** rng.uniform(0.9, 2.8)), int(rng.integers(1, 4)), 10 ** rng.integers(0, 4)
    x = rng.integers(-2_000, 2_000, (n, k)) / 64
    misfit = rng.choice([0, 10.0 ** rng.uniform(0, 4)], p=[0.3, 0.7])
    whole = np.round(rng.choice([0, 1], p=[0.1, 0.9]) * 10.0 ** rng.uniform(0, 12) * unit)
    whole = whole + x @ (rng.integers(-9, 10, k) * 64) + np.round(misfit * rng.normal(size=n))
    whole[5] += np.round(max(misfit, 1) * np.sqrt(n) * 10.0 ** rng.uniform(2, 4))
    return whole / unit, x, whole


def test_a_decimal_outcomes_level_never_passes_its_rounding_off_as_a_misfit():
    """Judged by the decimals as typed. Rounding leaves the other rows' misfit unsure only from a level over 4e10 times
    its SD, and hides it only from 4e14 times."""
    rng, wrong, seen = np.random.default_rng(6), [], {"infinite": 0, "given": 0, "unsure": 0}
    for _ in range(1_000):
        y, x, whole = leveled(rng)
        fit, difficulty = exact(whole, x)
        assert difficulty < ENVELOPE or difficulty == np.inf
        given, (cooks, studentized) = checked(y, x), fit.influence()
        result = given.get("noStudentized", given)
        if np.isinf(studentized[5]):
            seen["infinite"] += 1
            if not kept_from(given, studentized):
                wrong.append(("infinite", len(y), abs(y).max(), result if isinstance(result, str) else "given"))
            continue
        if isinstance(result, dict):
            seen["given"] += 1
            off = max(
                (np.abs(np.abs(result[name]) - value) / np.maximum(value, 1)).max()
                for name, value in (("cooks", cooks), ("studentized", studentized))
            )
            if not off <= TOLERANCE:
                wrong.append(("given", len(y), off))
            continue
        seen["unsure"] += 1
        if [value is None for value in given["studentized"]] != [row == 5 for row in range(len(y))]:
            wrong.append(("left out", len(y), given["studentized"][:7]))
        known, others = np.delete(np.column_stack([np.ones(len(y)), x]), 5, axis=0), np.delete(whole, 5)
        sd = (others - known @ np.linalg.lstsq(known, others)[0]).std()
        if others.mean() < (4e14 if EXACT in result else 4e10) * sd:
            wrong.append((result, len(y), others.mean() / sd))
    assert min(seen.values()) > 20, seen
    assert not wrong, (len(wrong), seen, wrong[:5])


@pytest.mark.parametrize(("rows", "misfit", "left_out"), [(40, 0, True), (20_000, 0, True), (40, 1e-3, False)])
def test_a_typo_beside_an_outcome_of_eight_figures(rows, misfit, left_out):
    """misfit: by how much of the outcome's SD the other rows miss 12,345,678 + 0.1 x, typed to one decimal or, with
    a misfit, to six."""
    x = np.arange(1.0, rows + 1)
    tenths = 123_456_780 + x
    whole = np.round((tenths + misfit * tenths.std() * np.random.default_rng(1).normal(size=rows)) * 100_000)
    whole[5] += 3_000_000
    result, (cooks, studentized) = checked(whole / 1e6, x[:, None]), exact(whole, x[:, None])[0].influence()
    assert np.isinf(studentized[5]) == left_out
    assert result["cooks"] == pytest.approx(cooks, rel=TOLERANCE)
    if left_out:
        assert f"Without row 6 {EXACT}" in result["noStudentized"]
        assert result["studentized"][5] is None
        result["studentized"][5] = studentized[5]
    # Typed to one decimal, an outcome of eight figures is rounded by more than the other rows miss it by.
    close = {"rel": TOLERANCE, "abs": TOLERANCE if left_out else None}
    assert np.abs(result["studentized"]) == pytest.approx(studentized, **close)


def test_a_studentized_residual_that_is_infinite_is_never_given():
    rng, given, seen = np.random.default_rng(2), [], 0
    for _ in range(300):
        y, x = all_but_one(rng)
        fit, difficulty = exact(y, x)
        assert difficulty == np.inf and np.isinf(fit.influence()[1]).any()
        seen += 1
        if not kept_from(checked(y, x), fit.influence()[1]):
            given.append((x.shape, y[:7]))
    assert not given, (len(given), seen, given[:3])


@pytest.mark.parametrize("misfit", [(-7, -1), (10, 20)])
def test_an_infinite_studentized_residual_is_never_given_beside_near_copies(misfit):
    """However small the one residual there is, when every row's rounding is a large share of it, or however large.
    misfit: the powers of two it runs over."""
    rng, given, seen = np.random.default_rng(4), [], 0
    for _ in range(1_000):
        n, size = int(rng.integers(8, 41)), 2.0 ** -rng.integers(24, 34)
        a, apart, other = rng.integers(-2_000, 2_000, (3, n)) / 64
        x = np.column_stack([a, a + size * np.round(apart), other])
        y = x @ [1 - 1 / size, 1 / size, 3]
        y[3] += 2.0 ** rng.integers(*misfit)
        fit, _ = exact(y, x)
        if min(fit.spare) < 2e-8 * fit.det or 1 - fit.r2() < 2e-12:
            continue
        seen += 1
        assert np.isinf(fit.influence()[1][3])
        result = checked(y, x)
        if not kept_from(result, fit.influence()[1]):
            given.append((size, result.get("noStudentized"), result["studentized"][3]))
    assert seen > 500
    assert not given, (len(given), seen, given[:5])


def test_however_near_the_copies_every_rows_numbers_are_the_exact_ones():
    """The condition number passes 1e12, with row 3 or without it."""
    rng, wrong, seen = np.random.default_rng(3), [], 0
    for _ in range(1_000):
        n = int(rng.integers(8, 61))
        (a, apart, errors), size = rng.normal(size=(3, n)), 10.0 ** rng.uniform(-12, -7)
        apart[3] = np.sqrt(n) * 10.0 ** rng.uniform(-1, 4)
        slope = rng.choice([0, 10.0 ** rng.uniform(-3, 0)])
        y, x = a + slope * apart + errors * 10.0 ** rng.uniform(-8, 0), np.column_stack([a, a + size * apart])
        fit, _ = exact(y, x)
        if min(fit.spare) < 2e-8 * fit.det or 1 - fit.r2() < 2e-12:
            continue
        seen += 1
        result = answer(y, x)
        if isinstance(result, str):
            wrong.append((result, size))
            continue
        for name, value in zip(("cooks", "studentized"), fit.influence(), strict=True):
            off = np.abs(np.abs(result[name]) - value) / np.maximum(value, 1)
            if not off.max() <= TOLERANCE:
                wrong.append((name, off.max(), size))
        wrong += [(name, off, size) for name, off in plotted_off(result, fit, y).items() if not off <= TOLERANCE]
    assert seen > 500
    assert not wrong, (len(wrong), seen, wrong[:5])


def thirteen_rows() -> tuple[np.ndarray, np.ndarray]:
    """An outcome that rests on what sets a copy apart from the other regressor, by 1.4e-11 at most."""
    rng = np.random.default_rng([31, 1])
    for _ in range(579):
        a, b, errors = rng.normal(size=(3, int(rng.integers(10, 80))))
        y = a + rng.choice([0, 1]) * b * 10 ** rng.uniform(-3, 3) + errors
        x = np.column_stack([a, a + 10 ** rng.uniform(-12, -3) * b])
    return y, x


def test_the_plotted_residuals_agree_with_cooks_distance_however_near_the_copies():
    y, x = thirteen_rows()
    fit, _ = exact(y, x)
    result = answer(y, x)
    assert isinstance(result, dict), result
    assert len(y) == 13 and np.abs(x[:, 1] - x[:, 0]).max() < 1.5e-11
    assert max(plotted_off(result, fit, y).values()) < 1e-9
    assert result["cooks"] == pytest.approx(fit.influence()[0], abs=1e-9)


@pytest.mark.parametrize("name", ["engine", "script"])
def test_jarque_bera_agrees_with_the_skewness_and_kurtosis_beside_it_however_near_the_copies(script, name):
    y, x = thirteen_rows()
    frame, model = pd.DataFrame(x, columns=["x0", "x1"]).assign(y=y), {"outcome": "y", "regressors": ["x0", "x1"]}
    if name == "script":
        result = script["normality"](script["fit"](frame, **model, se="classical"))
    else:
        result = diagnostic_test(frame, model | {"se": "classical"}, "jarqueBera", small_sample=False)
    statistic, p, _, _ = jarque_bera(misfit(exact(y, x)[0], y))
    assert statistic == pytest.approx(7.914776, abs=1e-6)
    assert (result["statistic"], result["p"]) == pytest.approx((statistic, p), rel=1e-9)


@pytest.mark.parametrize("name", ["engine", "script"])
def test_jarque_bera_takes_the_residuals_check_plots_beside_a_leverage_of_99_percent(script, name):
    """Near copies three times past the cut that the leverage sets: corrected for Cook's distance, so for this too."""
    rng = np.random.default_rng(1)
    x = rng.normal(size=(500, 4))
    x[:, 1] = x[:, 0] + 3e-6 * x[:, 1]
    x[3, 3] = 222
    regressors = [f"x{i}" for i in range(4)]
    frame = pd.DataFrame(x, columns=regressors).assign(y=x[:, :3].sum(axis=1) + rng.normal(size=500))
    model = {"outcome": "y", "regressors": regressors}
    if name == "script":
        result = script["normality"](script["fit"](frame, **model, se="classical"))
    else:
        result = diagnostic_test(frame, model | {"se": "classical"}, "jarqueBera", small_sample=False)
    plotted = np.array(diagnose(frame, model | {"se": "classical"})["residuals"])
    assert result["statistic"] == jarque_bera(plotted)[0]


def test_a_corrected_fits_coefficient_is_the_exact_one_beside_a_copy_a_hundred_billionth_apart():
    """The fit's own is a hundred-thousandth off: what turns the basis has to turn the triangle too."""
    y, x = thirteen_rows()
    fit = ols(y, np.column_stack([np.ones(13), x]), "classical", None)
    corrected, _ = wald.corrected(fit, y, 0)
    estimate = combined(corrected, np.eye(1, 3, k=1))[0][0]
    assert estimate == pytest.approx(float(exact(y, x)[0].estimates()[0]), rel=1e-9)


@pytest.mark.parametrize(("far", "size"), [((0, 1.4), (-10, -7)), ((2.5, 3.9), (-8, -6))])
def test_a_cooks_distance_is_the_exact_one_however_small_the_rows_residual(far, size):
    """Row 3 tells two near copies apart and lies 1 to 5 residual SDs off what the other rows give it, which its
    leverage makes next to nothing of a residual and much of a Cook's distance. far: powers of ten its distance out
    runs over, up to the refit's cut and past it. size: those of how far apart the copies are."""
    wrong, seen = [], 0
    for seed in range(1_000):
        rng = np.random.default_rng([9, seed])
        n = int(rng.integers(8, 61))
        (a, apart, errors), others = rng.normal(size=(3, n)), np.arange(n) != 3
        apart[3] = apart[others].mean() + 10.0 ** rng.uniform(*far) * np.sqrt(n) * apart[others].std()
        y, x = a + errors, np.column_stack([a, a + 10.0 ** rng.uniform(*size) * apart])
        known = np.column_stack([np.ones(n), a, apart])
        y[3] = known[3] @ np.linalg.lstsq(known[others], y[others])[0] + rng.uniform(1, 5)
        fit, _ = exact(y, x)
        if min(fit.spare) < 2e-8 * fit.det:
            continue
        seen += 1
        result, (cooks, _) = answer(y, x), fit.influence()
        assert isinstance(result, dict), result
        off = np.abs(result["cooks"] - cooks) / np.maximum(cooks, 1)
        if not off.max() <= TOLERANCE:
            wrong.append((seed, off.max()))
    assert seen > 500
    assert not wrong, (len(wrong), seen, wrong[:5])


def test_a_cooks_distance_is_the_exact_one_beside_a_leverage_just_short_of_a_refit():
    """Row 5 tells two near copies apart, whose rounding is just under CORRECT times the residuals' length. Cook's
    distance divides that by what the leverage leaves of 1."""
    rng = np.random.default_rng([77, 5171, 3])
    n = int(rng.integers(10, 80))
    (a, b, errors), others = rng.normal(size=(3, n)), np.arange(n) != 4
    b[4] = np.sqrt((b[others] ** 2).sum() / 10 ** rng.uniform(-3, -2))
    y, known = a + errors, np.column_stack([np.ones(n), a, b])
    y[4] = known[4] @ np.linalg.lstsq(known[others], y[others])[0] + rng.uniform(0.5, 5)
    x = np.column_stack([a, a + b / np.linalg.norm(b) * np.sqrt(n) / 10 ** rng.uniform(6.8, 7.8)])
    result, (cooks, _) = answer(y, x), exact(y, x)[0].influence()
    assert isinstance(result, dict), result
    assert result["leverage"][4] == pytest.approx(0.998572, abs=1e-6)
    assert np.abs(result["cooks"] - cooks).max() <= TOLERANCE


@pytest.mark.parametrize(
    ("noise", "reason"),
    [
        (1e-7, None),
        (1e-8, None),
        (1e-9, None),
        (2e-10, UNSURE),
        (1e-11, UNSURE),
        (1e-13, UNSURE),
        (1e-14, EXACT),
        (1e-15, EXACT),
    ],
)
def test_the_other_rows_misfit_must_stand_clear_of_rounding(noise, reason):
    """Given anyway, the studentized residual would be off by up to 1.4e-5 at 1e-11, and by 1e-4 at 1e-13."""
    rng = np.random.default_rng(1)
    x = rng.normal(size=(60, 2))
    y = x @ [1, 2] + noise * rng.normal(size=60)
    y[5] += 10
    result = answer(y, x)
    if reason:
        assert isinstance(result, str)
        assert reason in result
    else:
        assert isinstance(result, dict), result
        assert np.abs(result["studentized"]) == pytest.approx(exact(y, x)[0].influence()[1], rel=TOLERANCE)


@pytest.mark.parametrize(("noise", "reason"), [(1e-11, UNSURE), (1e-13, UNSURE), (1e-15, EXACT)])
def test_a_row_given_no_studentized_residual_costs_check_no_other_number(noise, reason):
    rng = np.random.default_rng(1)
    x = rng.normal(size=(60, 2))
    y = x @ [1, 2] + noise * rng.normal(size=60)
    y[5] += 10
    result, (fit, _) = checked(y, x), exact(y, x)
    cooks, studentized = fit.influence()
    assert reason in result["noStudentized"]
    assert [value is None for value in result["studentized"]] == [row == 5 for row in range(60)]
    result["studentized"][5] = studentized[5]
    assert np.abs(result["studentized"]) == pytest.approx(studentized, rel=TOLERANCE, abs=TOLERANCE)
    assert result["cooks"] == pytest.approx(cooks, rel=TOLERANCE, abs=TOLERANCE)
    assert result["leverage"] == pytest.approx(fit.leverage().astype(float), rel=TOLERANCE)
    assert [v["value"] for v in result["vif"]] == pytest.approx(fit.vifs().astype(float), rel=TOLERANCE)
    assert result["influential"]["rows"] == [5]
    assert not [name for name, off in plotted_off(result, fit, y).items() if not off <= TOLERANCE]


@pytest.mark.parametrize(("apart", "separate"), [(3e-9, False), (1e-10, True)])
def test_near_copies_beside_a_row_of_high_leverage_are_never_said_to_fit_every_other_row(apart, separate):
    """separate: the row is far out on a regressor of its own, so the copies stay near copies without it."""
    rng = np.random.default_rng(1)
    a, noise, errors, other = rng.normal(size=(4, 80))
    (other if separate else a)[3] = 400
    x = np.column_stack([a, a + apart * noise, other])
    y = a + errors
    result = answer(y, x)
    assert isinstance(result, dict), result
    assert max(result["leverage"]) > 0.999
    assert np.abs(result["studentized"]) == pytest.approx(exact(y, x)[0].influence()[1], abs=TOLERANCE)


def test_a_leverage_within_4e_8_of_1_leaves_the_studentized_residual_exact():
    """Taken as 1 less that leverage, what the row's residual is scaled by would be off by up to 2.7e-5."""
    rng, wrong, seen = np.random.default_rng(5), [], 0
    for _ in range(500):
        n = int(rng.integers(8, 30))
        a, apart, errors = rng.normal(size=(3, n))
        others = np.delete(apart, 3)
        follows, apart[3] = apart.copy(), np.sqrt(((others - others.mean()) ** 2).sum() / rng.uniform(2.2e-8, 4e-8))
        follows[3] = rng.normal()
        x = np.column_stack([a, a + 2 * np.sqrt(n) / apart[3] / 10.0 ** rng.uniform(7, 7.6) * apart])
        y = a + follows + errors
        fit, _ = exact(y, x)
        if min(fit.spare) < 2e-8 * fit.det:
            continue
        seen += 1
        result, value = answer(y, x), fit.influence()[1][3]
        off = np.inf if isinstance(result, str) else abs(abs(result["studentized"][3]) - value) / max(value, 1)
        if not off <= TOLERANCE:
            wrong.append((off, value))
    assert seen > 200
    assert not wrong, (len(wrong), seen, wrong[:5])


def test_a_model_with_nearly_as_many_terms_as_rows_is_not_fitted_again_for_each(monkeypatch):
    """Every row then has a high leverage, but none near enough to 1 for rounding to show: a fit of its own for each
    would take minutes on hundreds of terms."""
    refitted = []

    def without(x, y, row):
        refitted.append(row)
        return _without(x, y, row)

    monkeypatch.setattr("ceteris_engine.regression.diagnose._without", without)
    rng = np.random.default_rng(1)
    x = rng.normal(size=(30, 24))
    y = x.sum(axis=1) + rng.normal(size=30)
    result, (cooks, studentized) = answer(y, x), exact(y, x)[0].influence()
    assert isinstance(result, dict), result
    assert min(result["leverage"]) > 0.5
    assert np.abs(result["studentized"]) == pytest.approx(studentized, rel=TOLERANCE)
    assert result["cooks"] == pytest.approx(cooks, rel=TOLERANCE)
    assert refitted == []


def test_a_large_sample_is_never_fitted_again_row_by_row():
    rng = np.random.default_rng(1)
    x = rng.normal(size=(60_000, 5))
    y = x.sum(axis=1) + rng.normal(size=60_000)
    y[3] += 1e6
    began = time.process_time()
    assert isinstance(answer(y, x), dict)
    assert time.process_time() - began < 5


@pytest.fixture
def corrected(monkeypatch) -> list[int]:
    """How many rows each exact product so far was taken for."""
    rows = []

    def missed(x, *rest):
        rows.append(len(x))
        return product(x, *rest)

    product = wald.missed
    monkeypatch.setattr("ceteris_engine.regression.wald.missed", missed)
    monkeypatch.setattr("ceteris_engine.regression.diagnose.missed", missed)
    return rows


@pytest.mark.parametrize(("far", "size"), [(0, 1e-5), (1, 1e-5), (3, 1e-3), (3, 1e-5)])
def test_a_fit_whose_rounding_never_shows_is_not_corrected(corrected, far, size):
    """Correcting it takes an exact product for every row and term: seconds on a large model, and again for each row far
    out. The far-out row's own product is one row's. size: how far apart two near copies are."""
    rng = np.random.default_rng(1)
    x = rng.normal(size=(500, 4))
    x[:, 1] = x[:, 0] + size * x[:, 1]
    x[np.arange(1, far), np.arange(1, far) + 1] += 2_000
    y = x.sum(axis=1) + rng.normal(size=500)
    y[0] += 1e6 * (far > 0)
    assert isinstance(answer(y, x), dict)
    assert corrected == [1] * far


@pytest.mark.parametrize(("size", "rows"), [(3e-5, []), (3e-6, [500])])
def test_beside_a_leverage_of_99_percent_a_fit_is_corrected_from_a_hundredth_of_the_rounding(corrected, size, rows):
    """A third of the cut, and three times it."""
    rng = np.random.default_rng(1)
    x = rng.normal(size=(500, 4))
    x[:, 1] = x[:, 0] + size * x[:, 1]
    x[3, 3] = 222
    result = answer(x[:, :3].sum(axis=1) + rng.normal(size=500), x)
    assert isinstance(result, dict), result
    assert max(result["leverage"]) == pytest.approx(0.99, abs=1e-3)
    assert corrected == rows
