"""The engine's least squares and the exported script's, judged against exact rational arithmetic on seeded designs
(exact.py). TOLERANCE and ENVELOPE, as test_wald.py states them for the F, say what holds of the fit on these."""

from fractions import Fraction
from typing import NamedTuple

import numpy as np
import pandas as pd
import pytest
from exact import (
    SE_TYPES,
    Design,
    Exact,
    copied_designs,
    designs,
    fitted_designs,
    flat_designs,
    leveled_designs,
    leveled_fits,
    nearly_flat_designs,
    nearly_level_designs,
)
from scipy import stats
from test_wald import EACH, ENVELOPE, FULL_ENVELOPE, TOLERANCE

from ceteris_engine import EngineError
from ceteris_engine.regression.diagnose import diagnose, diagnostic_test
from ceteris_engine.regression.estimate import estimate
from ceteris_engine.regression.refine import helper, restriction_test
from ceteris_engine.regression.wald import ols


class Judged(NamedTuple):
    design: Design
    exact: Exact  # of every coefficient, then of the design's first restriction


def reference(design: Design) -> Exact:
    k = design.x.shape[1] + 1
    rows = np.vstack([np.eye(k), design.restrictions[:1]])
    return Exact(design._replace(restrictions=rows, values=np.append(np.zeros(k), design.values[0])))


@pytest.fixture(scope="module")
def judged() -> list[Judged]:
    """The designs the engine estimates: with a leverage within 1e-8 of 1 it refuses the model."""
    cases = [Judged(design, reference(design)) for design in designs(EACH)]
    return [case for case in cases if min(case.exact.spare) > case.exact.det * Fraction(2, 10**8)]


def framed(design: Design) -> tuple[pd.DataFrame, list[str]]:
    regressors = [f"x{i}" for i in range(design.x.shape[1])]
    return pd.DataFrame(design.x, columns=regressors).assign(y=design.y, firm=design.groups), regressors


def spec(regressors: list[str], se: str) -> dict:
    return {"outcome": "y", "regressors": regressors, "se": se} | ({"clusterBy": "firm"} if se == "cluster" else {})


def first_restriction(design: Design) -> tuple[list[tuple[str, float]], float]:
    parts = [(f"x{i}", float(w)) for i, w in enumerate(design.restrictions[0, 1:]) if w]
    return parts, float(design.values[0])


def engine_answer(design: Design, se: str) -> tuple[dict, dict]:
    """The estimate, and the t test of the design's first restriction."""
    frame, regressors = framed(design)
    parts, value = first_restriction(design)
    test = {"kind": "linear", "combination": [{"term": t, "weight": w} for t, w in parts], "value": value}
    model = spec(regressors, se)
    return (
        estimate(frame, model, focus="x0", small_sample=True, recipes=[], columns={}),
        restriction_test(frame, model, test, small_sample=True),
    )


@pytest.fixture(scope="module", params=["engine", "script"])
def answers(request, judged) -> list[tuple[Judged, str, dict, dict]]:
    if request.param == "engine":
        return [(case, se, *engine_answer(case.design, se)) for case in judged for se in SE_TYPES]
    names = request.getfixturevalue("script")

    def script_answer(design: Design, se: str) -> tuple[dict, dict]:
        frame, regressors = framed(design)
        cluster = "firm" if se == "cluster" else None
        run = names["fit"](frame, "y", regressors, se, cluster=cluster, small_sample=True)
        return names["estimate"](run, "x0", "level", []), names["linear"](run, *first_restriction(design))

    return [(case, se, *script_answer(case.design, se)) for case in judged for se in SE_TYPES]


def near(t: float, p: float, exact: float, df: int) -> bool:
    """t is the exact one within TOLERANCE, relative, or absolute below 1, and p is that of a t this close."""
    slack = TOLERANCE * max(abs(exact), 1)
    least, most = (2 * stats.t.sf(max(abs(exact) + move, 0), df) for move in (slack, -slack))
    return abs(t - exact) <= slack and least <= p <= most


def test_every_coefficient_se_t_p_and_interval_inside_the_envelope_is_the_exact_one(answers):
    wrong, seen = [], 0
    for case, se, result, linear in answers:
        if case.design.difficulty >= ENVELOPE:
            continue
        n, k = case.exact.n, case.exact.k
        estimates = case.exact.estimates().astype(float)
        columns = [(se, result["coefs"] + [linear], len(set(case.design.groups)) - 1 if se == "cluster" else n - k)]
        if se != "cluster":
            columns.append(("HC3", [c["hc3"] for c in [*result["coefs"], linear]], n - k))
        for type_, column, df in columns:
            variances = case.exact.variances(type_)
            for i, (found, exact) in enumerate(zip(column, estimates, strict=True)):
                if not variances[i]:
                    continue  # an SE of exactly zero has no t
                exact_se, reach = float(variances[i]) ** 0.5, stats.t.ppf(0.975, df)
                good = near(found.get("t", found.get("statistic")), found["p"], exact / exact_se, df)
                if "se" in found:
                    good &= abs(found["se"] - exact_se) <= TOLERANCE * exact_se
                    good &= abs(found.get("estimate", exact) - exact) <= TOLERANCE * exact_se
                    ends = np.array(found["ci"]) - [exact - reach * exact_se, exact + reach * exact_se]
                    good &= bool(np.abs(ends).max() <= TOLERANCE * (1 + reach) * exact_se)
                seen += 1
                if not good:
                    wrong.append((case.design.family, type_, i, exact, exact_se, found, case.design.difficulty))
        classical = case.exact.variances("classical")
        for i, coef in enumerate(result["coefs"]):
            exact_se = float(classical[i]) ** 0.5
            if abs(coef["classicalSe"] - exact_se) > TOLERANCE * exact_se:
                wrong.append(
                    (case.design.family, "classicalSe", i, exact_se, coef["classicalSe"], case.design.difficulty)
                )
    assert seen > 10_000
    assert not wrong, (len(wrong), seen, wrong[:3])


@pytest.mark.parametrize("name", ["engine", "script"])
def test_the_residuals_are_the_exact_ones_beside_three_rows_billions_of_times_further_out(script, name):
    """Only the outcome's own last digits show in them: they are the regressors' own, and sum to zero."""
    fit = (script if name == "script" else {"ols": ols})["ols"]
    rows = np.arange(2000)
    x = np.column_stack([rows < 3, 8 * (rows < 3) + (rows < 400)]) * 1.0
    for seed in range(5):
        y = 1e12 * x[:, 0] + np.random.default_rng(seed).integers(-500, 501, len(rows))
        exact = Exact(Design("far", y, x, rows, np.eye(2, 3, k=1), np.zeros(2), 1.0))
        residuals = np.array([float(Fraction(int(v), exact.det)) for v in exact.residuals]) * (y.max() / max(exact.y))
        found = fit(y, np.column_stack([np.ones(len(rows)), x]), "classical", None)
        assert np.abs(found.residuals - residuals).max() < 5e-6 * residuals.std()
        assert np.abs(found.basis.T @ found.residuals).max() < 2e-7 * np.linalg.norm(residuals)
        assert abs(found.residuals.sum()) < 5e-8 * np.abs(residuals).sum()


def test_degrees_of_freedom_are_rows_less_coefficients_or_clusters_less_one_on_every_design(answers):
    wrong = []
    for case, se, result, linear in answers:
        df = len(set(case.design.groups)) - 1 if se == "cluster" else case.exact.n - case.exact.k
        if (result["df"], linear["df"]) != (df, [df]):
            wrong.append((case.design.family, se, df, result["df"], linear["df"]))
    assert not wrong, (len(wrong), wrong[:3])


def test_no_coefficient_whose_se_isnt_zero_has_an_infinite_or_undefined_number(answers):
    wrong = []
    for case, se, result, linear in answers:
        variances = case.exact.variances(se)
        for i, found in enumerate([*result["coefs"], linear]):
            numbers = [v for key in ("estimate", "se", "t", "p", "statistic") if (v := found.get(key)) is not None]
            if variances[i] and not np.isfinite([*numbers, *found.get("ci", [])]).all():
                wrong.append((case.design.family, se, i, found))
    assert not wrong, (len(wrong), wrong[:3])


def test_r_squared_inside_the_envelope_is_the_exact_one(answers):
    wrong = []
    for case, _, result, _ in answers:
        if case.design.difficulty >= ENVELOPE:
            continue
        r2, spare = float(case.exact.r2()), (case.exact.n - 1) / (case.exact.n - case.exact.k)
        if abs(result["r2"] - r2) > TOLERANCE * r2 or abs(result["adjR2"] - (1 - (1 - r2) * spare)) > TOLERANCE:
            wrong.append((case.design.family, r2, result["r2"], result["adjR2"], case.design.difficulty))
    assert not wrong, (len(wrong), wrong[:3])


def test_checks_numbers_inside_the_envelope_are_the_exact_ones(judged):
    """Leverage, Cook's distance and the studentized residual per row, and each regressor's VIF. A model that fits
    every row but one exactly gives that row no studentized residual, since it is infinite, and the rest as ever."""
    wrong = []
    for case in judged:
        if case.design.difficulty >= ENVELOPE:
            continue
        frame, regressors = framed(case.design)
        cooks, studentized = case.exact.influence()
        result = diagnose(frame, spec(regressors, "classical"))
        infinite = np.isinf(studentized)
        assert [value is None for value in result["studentized"]] == infinite.tolist()
        assert ("the model fits every other row exactly" in result.get("noStudentized", "")) == infinite.any()
        given = np.array([0 if value is None else value for value in result["studentized"]])
        found = {
            "leverage": (np.array(result["leverage"]), case.exact.leverage().astype(float)),
            "cooks": (np.array(result["cooks"]), cooks),
            "studentized": (np.abs(given), np.where(infinite, 0, studentized)),
            "vif": (np.array([v["value"] for v in result["vif"]]), case.exact.vifs().astype(float)),
        }
        for name, (value, exact) in found.items():
            off = np.abs(value - exact) / (exact if name == "vif" else np.maximum(exact, 1))
            if not off.max() <= TOLERANCE:
                wrong.append((case.design.family, name, off.max(), case.design.difficulty))
    assert not wrong, (len(wrong), wrong[:3])


def lm_answers(name: str, case: Judged, script: dict) -> tuple[dict, dict]:
    """Breusch-Pagan's and White's result from the engine or the script."""
    frame, regressors = framed(case.design)
    if name == "engine":
        model = spec(regressors, "HC1")
        return tuple(diagnostic_test(frame, model, kind, small_sample=False) for kind in ("breuschPagan", "white"))
    run = script["fit"](frame, "y", regressors, "HC1")
    return script["breusch_pagan"](run), script["white"](run)


@pytest.mark.parametrize("name", ["engine", "script"])
def test_breusch_pagan_and_white_inside_the_envelope_are_the_exact_ones(judged, script, name):
    wrong, seen = [], {1: 0, 2: 0}
    for case in judged:
        if case.design.difficulty >= ENVELOPE:
            continue
        adds, white = case.exact.white()
        seen[adds] += 1
        for found, exact, df in zip(
            lm_answers(name, case, script), (case.exact.breusch_pagan(), white), (case.exact.k - 1, adds), strict=True
        ):
            good = found["df"] == [df] and abs(found["statistic"] - exact) <= TOLERANCE * max(exact, 1)
            if not (good and found["p"] == pytest.approx(stats.chi2.sf(float(exact), df), rel=1e-3)):
                wrong.append((case.design.family, found, float(exact), df, case.design.difficulty))
    assert min(seen.values()) > 10
    assert not wrong, (len(wrong), wrong[:3])


# Breusch-Pagan's and White's statistics are given whenever Exact.squares_difficulty is below this: with normal errors,
# whenever the outcome's level is under 1e8 residual SDs on 100,000 rows, or 1e9 on 1,000.
SQUARES_ENVELOPE = 4e10
UNSURE_SQUARES = (
    "This test asks whether the squared residuals are larger in some rows than in others in step with the model. Here "
    "rounding leaves it unsure how much they vary, if at all, as when the outcome's level is many orders of magnitude "
    "above the size of the residuals, some regressors are almost an exact combination of others, or the residuals are "
    "almost all the same size. The statistic would be a guess."
)


PAGAN = {"engine": "breuschPagan", "script": "breusch_pagan"}


def lm_statistics(name: str, design: Design, script: dict) -> list[float | None]:
    """Breusch-Pagan's statistic, and White's where its degrees of freedom are sure: None for one that is refused
    because of the squared residuals."""
    pagan, why = answer(name, PAGAN[name], design, script)
    assert pagan or why == UNSURE_SQUARES
    found, why = answer(name, "white", design, script)
    return [
        result and result["statistic"] for result in ([pagan, found] if found or why == UNSURE_SQUARES else [pagan])
    ]


def two_sizes(level: int, size: int, apart: int, unit: int) -> tuple[Design, np.ndarray]:
    """200 rows on one dummy, whose residuals are size in one group and size + apart in the other, in whole units of
    the outcome's last decimal: the design, and its outcome, as flat_designs gives them."""
    x = np.arange(200) // 2 % 2
    whole = (level + (size + apart * x) * np.tile([1, -1], 100)).astype(float)
    return Design("two sizes", whole / unit, x[:, None] * 1.0, x, np.eye(1, 2, k=1), np.zeros(1), level / size), whole


@pytest.mark.parametrize("name", ["engine", "script"])
def test_squared_residuals_that_never_vary_give_a_statistic_of_zero_until_the_outcomes_level_hides_that(script, name):
    """An outcome of 16.6 is no exact double, so its level adds rounding of its own to residuals of 0.5. From a level
    9e7 times the residuals' size, the squares could vary by a millionth of themselves unseen, and the test is
    refused."""
    wrong, whites, refused = [], 0, 0
    for design, whole in [*flat_designs(400), *(two_sizes(level, 5, 0, 10) for level in (161, 4 * 10**8, 5 * 10**8))]:
        assert Exact(design._replace(y=whole)).breusch_pagan() is None
        found = lm_statistics(name, design, script)
        whites += len(found) - 1
        refused += None in found
        if set(found) != ({0} if design.spread < 9e7 else {None}):
            wrong.append((design.spread, len(design.y), found))
    assert whites > 200 and refused > 50
    assert not wrong, (len(wrong), wrong[:3])


@pytest.mark.parametrize("name", ["engine", "script"])
def test_a_few_rows_far_from_thousands_leave_squared_residuals_that_never_vary_a_statistic_of_zero(script, name):
    """The fit's rounding then adds up over the rows, and equal squares come out furthest apart."""
    for seed in range(40):
        rng = np.random.default_rng(seed)
        far = rng.random(1500) < 0.001
        far[:2] = [False, True]
        far = np.repeat(far, 2)
        y = (rng.integers(-1000, 1000) + 10_000 * far + np.tile([1, -1], 1500)) / 10
        design = Design("far", y, far[:, None] * 1.0, far, np.eye(1, 2, k=1), np.zeros(1), 1.0)
        assert lm_statistics(name, design, script)[0] == 0


@pytest.mark.parametrize("name", ["engine", "script"])
def test_beside_a_near_copy_breusch_pagan_is_given_up_to_twice_its_envelope(script, name):
    """The fit's own rounding moves the statistic by half of what the level's does."""
    for design in copied_designs(40, 1.7 * SQUARES_ENVELOPE):
        exact, found = Exact(design).breusch_pagan(), lm_statistics(name, design, script)[0]
        assert found is not None and abs(found - exact) <= TOLERANCE * max(exact, 1)


@pytest.mark.parametrize("name", ["engine", "script"])
def test_a_statistic_that_rounding_brings_to_zero_is_refused(script, name):
    """Above 2**52 a double holds no decimals, so residuals 0.3 larger in one group are lost, and with them all that
    the squares have to do with it."""
    x = np.arange(200) // 2 % 2
    sizes = np.where(np.arange(200) // 4 % 2, 11_000, 10_000) + 3 * x
    tenths = sizes * np.tile([1.0, -1.0], 100)
    design = Design("lost", 1.5 * 2**52 + tenths / 10, x[:, None] * 1.0, x, np.eye(1, 2, k=1), np.zeros(1), 1.0)
    assert Exact(design).breusch_pagan() == 0
    assert Exact(design._replace(y=tenths)).breusch_pagan() > 100 * TOLERANCE
    assert lm_statistics(name, design, script)[0] is None


class Leveled(NamedTuple):
    design: Design
    difficulty: float  # what SQUARES_ENVELOPE bounds
    exact: list[float]  # Breusch-Pagan's statistic and White's


@pytest.fixture(scope="module")
def leveled() -> list[Leveled]:
    cases = []
    for design, whole in leveled_designs(500):
        exact = Exact(design._replace(y=whole))
        statistics = [exact.breusch_pagan(), exact.white()[1]]
        if statistics[0] is not None and exact.r2() < 1 - Fraction(2, 10**12):
            cases.append(Leveled(design, exact.squares_difficulty(design), [float(v) for v in statistics]))
    return cases


@pytest.mark.parametrize("name", ["engine", "script"])
def test_beside_any_level_breusch_pagan_and_white_are_the_exact_ones_or_refused_and_given_in_their_envelope(
    leveled, script, name
):
    wrong, given, refused = [], 0, 0
    for design, difficulty, exact in leveled:
        for found, statistic in zip(lm_statistics(name, design, script), exact, strict=False):
            given, refused = given + (found is not None), refused + (found is None)
            if (
                difficulty < SQUARES_ENVELOPE
                if found is None
                else abs(found - statistic) > TOLERANCE * max(statistic, 1)
            ):
                wrong.append((design.family, len(design.y), found, statistic, difficulty))
    assert min(given, refused) > 50, (given, refused)
    assert not wrong, (len(wrong), wrong[:3])


@pytest.mark.parametrize("name", ["engine", "script"])
def test_squared_residuals_that_vary_by_little_more_than_rounding_are_never_said_not_to(script, name):
    for design, whole in nearly_level_designs(50):
        assert Exact(design._replace(y=whole)).breusch_pagan() > 1
        assert set(lm_statistics(name, design, script)) == {None}


@pytest.mark.parametrize("name", ["engine", "script"])
@pytest.mark.parametrize("size", [1000, 10_000])
def test_squared_residuals_that_vary_by_less_than_rounding_but_by_a_ten_thousandth_are_never_said_not_to(
    script, name, size
):
    """Residuals of 1000.0 in one group and 1000.1 in the other, or a tenth of those sizes, beside a level whose
    rounding is 0.01."""
    design, whole = two_sizes(45 * 10**13, size, 1, 10)
    assert Exact(design._replace(y=whole)).breusch_pagan() == 200
    assert lm_statistics(name, design, script)[0] is None


@pytest.mark.parametrize("name", ["engine", "script"])
def test_squared_residuals_that_vary_by_a_hundred_thousandth_are_never_said_not_to_at_any_level(script, name):
    """Residuals of 100.000 in one group and 100.001 in the other, or a thousandth of those sizes."""
    found = {}
    for level in [0, *(10**power for power in range(16))]:
        for unit in (1000, 1_000_000):
            design, whole = two_sizes(level, 100_000, 1, unit)
            assert Exact(design._replace(y=whole)).breusch_pagan() == 200
            found[level, unit] = lm_statistics(name, design, script)[0]
    given = [statistic for statistic in found.values() if statistic is not None]
    assert given == pytest.approx([200] * len(given), rel=TOLERANCE)
    assert 10 < len(given) < len(found)


@pytest.mark.parametrize("name", ["engine", "script"])
def test_a_raw_year_with_its_powers_never_hides_squared_residuals_that_vary_by_a_hundred_thousandth(script, name):
    """Residuals of 200.000 in the first two of four years and 200.001 in the others."""
    year = np.arange(1000) // 2 % 4
    whole = 5_000_000.0 + 300_000 * year + (200_000 + (year > 1)) * np.tile([1, -1], 500)
    x = np.column_stack([(2010.0 + year) ** power for power in (1, 2, 3)])
    design = Design("years", whole / 1000, x, year, np.eye(1, 4, k=1), np.zeros(1), 1.0)
    assert Exact(design._replace(y=whole)).breusch_pagan() == 1000
    assert lm_statistics(name, design, script)[0] is None


@pytest.mark.parametrize("name", ["engine", "script"])
@pytest.mark.parametrize(("level", "sd"), [(1e11, 1.0), (1e7, 1e-4), (1e12, 0.01)])
def test_a_level_far_above_the_residuals_never_hides_a_variance_that_changes(script, name, level, sd):
    rng = np.random.default_rng(1)
    x = rng.integers(0, 2, 100_000)
    y = level + sd * x + sd * (1 + 2 * x) * rng.normal(size=len(x))
    design = Design("level", y, x[:, None] * 1.0, x, np.eye(1, 2, k=1), np.zeros(1), 1.0)
    assert set(lm_statistics(name, design, script)) == {None}


@pytest.mark.parametrize("name", ["engine", "script"])
def test_squared_residuals_that_vary_by_a_millionth_of_a_percent_give_the_exact_statistic(script, name):
    wrong = []
    for design in nearly_flat_designs(100):
        exact = Exact(design)
        for found, statistic in zip(
            lm_statistics(name, design, script), (exact.breusch_pagan(), exact.white()[1]), strict=False
        ):
            if not (found and abs(found - statistic) <= TOLERANCE * max(statistic, 1)):
                wrong.append((found, float(statistic), len(design.y)))
    assert not wrong, (len(wrong), wrong[:3])


class White(NamedTuple):
    design: Design
    exact: Exact
    difficulty: float  # as Design.difficulty, over all White's test rests on: ENVELOPE bounds it
    lost: bool  # what the square adds, if anything, is no more than rounding moves the fitted values
    guess: bool  # the square adds nothing, which the engine has no sure way to tell


def level_hides(design: Design) -> bool:
    """Whether the rounding of the outcome's level is no longer small beside the fit's own, which alone may say that a
    column adds nothing. The other sure way is that the regressors take too few distinct rows."""
    return bool(abs(design.y.mean()) >= design.condition * np.linalg.norm(design.y - design.y.mean()))


@pytest.fixture(scope="module")
def whites(judged) -> list[White]:
    cases = []
    for design, exact in [*judged, *(Judged(d, Exact(d)) for d in fitted_designs(EACH))]:
        condition, spread = design.condition, exact.white_spread()
        rounding = np.finfo(float).eps * condition * spread * exact.n**0.5
        guess = exact.white()[0] == 1 and len(np.unique(design.x, axis=0)) > 2 and level_hides(design)
        cases.append(White(design, exact, condition * max(design.spread, spread), 20 * rounding > 1, guess))
    return cases


def answer(name: str, test: str, design: Design, script: dict, se: str = "classical") -> tuple[dict | None, str]:
    """RESET's, Breusch-Pagan's or White's result from the engine or the script, or None and why there is none."""
    frame, regressors = framed(design)
    if name == "engine":
        try:
            return diagnostic_test(frame, spec(regressors, se), test, small_sample=False), ""
        except EngineError as refused:
            assert refused.kind == "no-test"
            return None, refused.message
    try:
        return script[test](script["fit"](frame, "y", regressors, se, cluster="firm" if se == "cluster" else None)), ""
    except script["NoTest"] as refused:
        return None, str(refused)


@pytest.mark.parametrize("name", ["engine", "script"])
def test_every_white_statistic_given_is_the_exact_one_on_the_exact_degrees_of_freedom(whites, script, name):
    """Inside the envelope White's test is given unless its degrees of freedom would be a guess. Outside it, a square
    that adds no more than rounding does adds nothing."""
    wrong, seen = [], {"1 df": 0, "2 df": 0, "refused": 0}
    for case in whites:
        found, _ = answer(name, "white", case.design, script)
        if found is None:
            seen["refused"] += 1
            if case.difficulty < ENVELOPE and not case.guess:
                wrong.append((case.design.family, "refused", case.difficulty))
            continue
        adds, exact = case.exact.white()
        if found["df"] == [1] and adds == 2 and case.lost:
            adds, exact = 1, case.exact.white_on(1)
        exact = float(exact or 0)
        seen[f"{adds} df"] += 1
        good = found["df"] == [adds] and abs(found["statistic"] - exact) <= TOLERANCE * max(exact, 1)
        if not (good and found["p"] == pytest.approx(stats.chi2.sf(exact, adds), rel=1e-3)):
            wrong.append((case.design.family, found["statistic"], found["df"], exact, adds, case.difficulty))
    assert min(seen.values()) > 20, seen
    assert not wrong, (len(wrong), wrong[:3])


@pytest.mark.parametrize("name", ["engine", "script"])
def test_white_on_exactly_two_fitted_values_has_one_degree_of_freedom(whites, script, name):
    """However many regressors make them, and beyond the envelope for as long as they surely vary, unless only the
    rounding of the outcome's level could say so."""
    two = [case for case in whites if case.exact.white()[0] == 1 and case.difficulty < 50 * ENVELOPE]
    sure, guesses = ([case for case in two if case.guess is guess] for guess in (False, True))
    assert len(two) > EACH and sum(case.difficulty > 10 * ENVELOPE for case in sure) > 5 and len(guesses) > 5
    answers = [answer(name, "white", case.design, script)[0] for case in sure]
    assert [found and found["df"] for found in answers] == [[1]] * len(sure)
    assert [answer(name, "white", case.design, script) for case in guesses] == [(None, UNSURE["white"])] * len(guesses)


# RESET's F under classical SEs is given whenever the first number of Exact.reset_difficulty is below this and the
# second is inside FULL_ENVELOPE.
RESET_ENVELOPE = 8e9


@pytest.mark.parametrize("name", ["engine", "script"])
def test_every_reset_given_is_the_exact_one_and_a_refusal_says_truly_what_the_powers_add(whites, script, name):
    wrong, seen = [], {"given": 0, "neither": 0, "only one": 0, "unsure": 0}
    for case in whites:
        # Exact arithmetic on the powers of a longer sample takes too long.
        if case.exact.n > 5000:
            continue
        adds, exact = case.exact.reset()
        found, why = answer(name, "reset", case.design, script)
        if found is not None:
            seen["given"] += 1
            good = adds == 2 and abs(found["statistic"] - exact) <= TOLERANCE * max(exact, 1)
        elif adds == 2 and np.less(case.exact.reset_difficulty(case.design), (RESET_ENVELOPE, FULL_ENVELOPE)).all():
            good = False
        else:
            said = next((words for words in ("neither", "only one", "unsure") if words in why), None)
            if said:
                seen[said] += 1
            # Powers that both add something, one of them no more than rounding does, may read as one. A model whose
            # powers both do can still leave its F to rounding (test_wald.py).
            lost = adds == 2 and case.design.family == "nearly two fitted values"
            good = lost or said in ("unsure", None) or said == {0: "neither", 1: "only one"}.get(adds)
            if adds < 2 and case.difficulty < ENVELOPE:
                good = said == ("neither", "only one")[adds]
        if not good:
            wrong.append((case.design.family, found and found["statistic"], why, adds, exact, case.difficulty))
    assert min(seen.values()) > 4, seen
    assert not wrong, (len(wrong), wrong[:3])


@pytest.mark.parametrize("name", ["engine", "script"])
def test_reset_under_the_ses_of_two_clusters_is_refused_for_their_number_and_given_with_three(script, name):
    """The scores of G clusters sum to zero, so their covariance has rank G - 1 at most."""
    rng = np.random.default_rng(1)
    x = rng.normal(size=(60, 1))
    y = x[:, 0] + rng.normal(size=60)

    def reset(clusters: int) -> tuple[dict | None, str]:
        groups = np.arange(60) % clusters
        design = Design("few clusters", y, x, groups, np.eye(1, 2, k=1), np.zeros(1), 1.0)
        return answer(name, "reset", design, script, se="cluster")

    assert reset(2) == (
        None,
        "RESET tests the two terms it adds to the model together, which clustered SEs can do only with more than 2 "
        "clusters, and the model has 2.",
    )
    assert reset(3)[0]["df"] == [2, 2]


ALMOST = "as when some regressors are almost an exact combination of others, or the fitted values barely vary or take "
UNSURE = {
    "fitted": "White's test asks whether the squared residuals change with the fitted values and their square. Here "
    "rounding leaves it unsure how much the fitted values vary, if at all, as when they barely vary, the outcome's "
    "level is many orders of magnitude above its spread, or some regressors are almost an exact combination of others. "
    "The statistic would be a guess.",
    "white": "White's test asks whether the squared residuals change with the fitted values and their square. Here "
    f"rounding leaves it unsure whether the square adds anything, {ALMOST}almost only two values. The test's degrees "
    "of freedom would be a guess.",
    "reset": "RESET adds the square and cube of the fitted values to the model and tests the two together. Here "
    f"rounding leaves it unsure whether both add anything new, {ALMOST}almost too few different values.",
}


# Beside any level, White's test keeps its degrees of freedom while the level over the fitted values' SD, over the
# share of their length their square adds, is below this.
LEVEL_ENVELOPE = 8e8


@pytest.mark.parametrize("name", ["engine", "script"])
def test_the_rounding_of_a_decimal_outcomes_level_is_never_read_as_fitted_values_that_vary(script, name):
    """Nor as a square that adds something to two of them, or as powers that add something to RESET's dummies. And never
    as evidence that nothing varies or adds anything."""
    wrong, seen = [], {"given": 0, "all the same": 0, "unsure whether the square": 0, "unsure how much": 0}
    for design, whole in leveled_fits(400):
        exact = Exact(design._replace(y=whole))
        adds, statistic = exact.white()
        found, why = answer(name, "white", design, script)
        said = "given" if found else next((words for words in seen if words in why), None)
        assert said, why
        seen[said] += 1
        distinct = len(np.unique(design.x, axis=0))
        if found:
            good = found["df"] == [adds] and abs(found["statistic"] - statistic) <= TOLERANCE * max(statistic, 1)
        elif why == UNSURE["white"]:
            varied = design.spread * exact.white_spread() * float(exact.r2()) ** 0.5
            good = distinct > 2 and ((adds == 1 and level_hides(design)) or varied > LEVEL_ENVELOPE)
        elif why == UNSURE["fitted"]:
            good = design.spread > LEVEL_ENVELOPE if adds else level_hides(design)
        else:
            good = why == UNSURE_SQUARES if adds else said == "all the same" and not level_hides(design)
        reset, why = answer(name, "reset", design, script)
        dummies = distinct == design.x.shape[1] + 1
        sure = dummies or not level_hides(design)
        good &= reset is None and ("neither adds anything new" in why if sure else why == UNSURE["reset"])
        if not good:
            wrong.append((design.family, len(whole), found, why, adds, statistic, design.spread))
    assert min(seen.values()) > 20, seen
    assert not wrong, (len(wrong), wrong[:3])


def one_dummy(level: float, unit: int, third: float = 1.0) -> tuple[Design, np.ndarray]:
    """100 rows on a dummy, one of them at third in place of 1, and an outcome of SD 2 to 4 about level, in whole units
    of its last decimal: the design, and its outcome, as flat_designs gives them."""
    rng = np.random.default_rng([12, int(level) % 2**32, unit])
    x = np.arange(100) % 2 * 1.0
    whole = np.round((level + x + rng.uniform(2, 4) * rng.normal(size=100)) * unit)
    x[1] = third
    return Design("dummy", whole / unit, x[:, None], x > 0, np.eye(1, 2, k=1), np.zeros(1), 1.0), whole


@pytest.mark.parametrize("name", ["engine", "script"])
def test_a_third_fitted_value_that_a_decimal_outcomes_level_could_hide_is_never_read_as_none(script, name):
    """One row at 1.000000015 beside a dummy's 0 and 1, and an outcome in cents."""
    for level in range(10**7, 10**7 + 20):
        design, whole = one_dummy(level, 100, third=1.000000015)
        assert Exact(design._replace(y=whole)).white()[0] == 2
        assert answer(name, "white", design, script) == (None, UNSURE["white"])
        found, why = answer(name, "reset", design, script)
        assert found is None and "neither" not in why


@pytest.mark.parametrize("name", ["engine", "script"])
@pytest.mark.parametrize("level", [0, 15.6, 16.6, *(10.0**power for power in range(3, 13))])
def test_white_on_one_dummy_is_breusch_pagan_and_reset_adds_nothing_to_it_at_any_level(script, name, level):
    """A dummy's fitted values take two values whatever rounding does to them, so only whether they vary, and how much
    the squared residuals do, is ever unsure."""
    design, whole = one_dummy(level, 10)
    adds, statistic = Exact(design._replace(y=whole)).white()
    (white, why), (pagan, _) = (answer(name, test, design, script) for test in ("white", PAGAN[name]))
    assert adds == 1
    if level < 1e8 or white:
        assert white["df"] == pagan["df"] == [1]
        for found in (white, pagan):
            assert found["statistic"] == pytest.approx(float(statistic), rel=TOLERANCE, abs=TOLERANCE)
    else:
        assert why in (UNSURE["fitted"], UNSURE_SQUARES)
    reset, why = answer(name, "reset", design, script)
    assert reset is None and "neither adds anything new" in why


def few_years(slope: float) -> Design:
    """2,000 rows of the raw years 2010 to 2013 with their square and cube."""
    rng = np.random.default_rng(1)
    year = rng.integers(2010, 2014, 2000).astype(float)
    middle = year - year.mean()
    y = 5 + slope * middle - slope * middle**2 / 3 + rng.normal(size=2000) * (1 + 0.1 * middle)
    x = np.column_stack([year, year**2, year**3])
    return Design("years", y, x, np.arange(2000) // 4, np.eye(3, 4, k=1), np.zeros(3), 1.0)


@pytest.mark.parametrize("name", ["engine", "script"])
def test_white_on_four_raw_years_is_the_exact_one_or_refused_when_they_explain_next_to_nothing(script, name):
    """Their square adds a second degree of freedom either way: without it the statistic is 18.9, not 43.7."""
    given, refused = few_years(0.3), few_years(0.02)
    adds, exact = Exact(given).white()
    found, _ = answer(name, "white", given, script)
    assert (found["df"], adds) == ([2], 2) and found["statistic"] == pytest.approx(float(exact), rel=TOLERANCE)
    assert Exact(refused).white()[0] == 2
    assert answer(name, "white", refused, script) == (None, UNSURE["fitted"])


@pytest.mark.parametrize("name", ["engine", "script"])
@pytest.mark.parametrize(("test", "unsure"), [("white", "fitted"), ("reset", "reset")])
def test_a_regressor_beside_its_near_copy_is_never_said_to_leave_the_fitted_values_all_the_same(
    script, test, unsure, name
):
    rng = np.random.default_rng(5)
    x = rng.normal(size=200)
    x = np.column_stack([x, x + 1e-10 * rng.normal(size=200)])
    y = x[:, 0] + 0.01 * rng.normal(size=200)
    design = Design("copy", y, x, np.arange(200), np.eye(2, 3, k=1), np.zeros(2), 1.0)
    assert answer(name, test, design, script) == (None, UNSURE[unsure])


@pytest.mark.parametrize("name", ["engine", "script"])
@pytest.mark.parametrize(("test", "unsure"), [("white", "fitted"), ("reset", "reset")])
def test_fitted_values_that_barely_vary_beside_a_near_copy_are_never_said_to_be_all_the_same(
    script, test, unsure, name
):
    rng = np.random.default_rng(5)
    x = np.repeat(rng.normal(size=10_000), 2)
    y = 0.003 * x + rng.integers(1, 8, 10_000).repeat(2) * np.tile([0.25, -0.25], 10_000)
    x = np.column_stack([x, x + 1e-10 * rng.normal(size=10_000).repeat(2)])
    design = Design("copy", y, x, np.arange(20_000), np.eye(2, 3, k=1), np.zeros(2), 1.0)
    assert answer(name, test, design, script) == (None, UNSURE[unsure])


@pytest.mark.parametrize("name", ["engine", "script"])
@pytest.mark.parametrize("test", ["white", "reset"])
def test_fitted_values_that_barely_vary_beside_a_high_level_are_never_said_to_be_all_the_same(script, test, name):
    """Two groups 0.04 apart at a level of 1e12, on enough rows that the fit's own rounding would hide more. RESET adds
    nothing to one dummy, whether they vary or not."""
    x = np.arange(20_000) // 2 % 2
    y = 1e12 + 0.04 * x + np.random.default_rng(5).integers(100, 500, 10_000).repeat(2) * np.tile([1, -1], 10_000)
    design = Design("level", y, x[:, None] * 1.0, x, np.eye(1, 2, k=1), np.zeros(1), 1.0)
    found, why = answer(name, test, design, script)
    assert found is None and (why == UNSURE["fitted"] if test == "white" else "neither adds anything new" in why)


def year_design(first: int, last: int) -> Design:
    """200 rows, an outcome on a raw year, its square and its cube, and firms of four rows."""
    rng = np.random.default_rng(2)
    year = rng.integers(first, last + 1, 200).astype(float)
    middle = (year - year.mean()) / year.std()
    y = 10 + middle - 0.5 * middle**2 + rng.normal(size=200)
    x = np.column_stack([year, year**2, year**3])
    return Design("years", y, x, np.arange(200) // 4, np.eye(3, 4, k=1), np.zeros(3), 1.0)


@pytest.mark.parametrize("se", SE_TYPES)
@pytest.mark.parametrize("years", [(1980, 1987), (1960, 2019)])
def test_a_raw_year_beside_its_square_and_cube_has_the_exact_table(years, se):
    design = year_design(*years)
    exact, (frame, regressors) = Exact(design), framed(design)
    result = estimate(frame, spec(regressors, se), focus="x2", small_sample=False, recipes=[], columns={})
    assert result["df"] == (49 if se == "cluster" else 196)
    estimates, ses = exact.estimates().astype(float), np.sqrt(exact.variances(se).astype(float))
    coefs = result["coefs"][1:]
    assert [c["se"] for c in coefs] == pytest.approx(ses, rel=TOLERANCE)
    assert [c["t"] for c in coefs] == pytest.approx(estimates / ses, rel=TOLERANCE)
    # The cube's t never changes when the year is centered and scaled, and neither does the fit.
    middle = (frame.x0 - 1980) / 10
    centered = frame.assign(x0=middle, x1=middle**2, x2=middle**3)
    other = estimate(centered, spec(regressors, se), focus="x2", small_sample=False, recipes=[], columns={})
    cube, same = coefs[2], other["coefs"][3]
    assert [cube["t"], cube["p"], cube["estimate"], cube["se"]] == pytest.approx(
        [same["t"], same["p"], same["estimate"] / 1000, same["se"] / 1000], rel=1e-6
    )
    assert [result["r2"], result["adjR2"]] == pytest.approx([other["r2"], other["adjR2"]], rel=1e-6)


@pytest.mark.parametrize("se", SE_TYPES)
def test_a_raw_years_turning_point_and_marginal_effect_are_the_exact_ones(se):
    design = year_design(1980, 1987)
    design = design._replace(x=design.x[:, :2])
    frame, regressors = framed(design)
    request = {"kind": "quadratic", "term": "x0", "square": "x1", "at": 1984}
    result = helper(frame, spec(regressors, se), request, recipes=[], columns={}, small_sample=False)
    b1, b2 = Exact(design._replace(restrictions=np.eye(2, 3, k=1), values=np.zeros(2))).estimates()
    gradient = [0.0, float(-1 / (2 * b2)), float(b1 / (2 * b2**2))]
    exact = Exact(design._replace(restrictions=np.array([gradient, [0, 1, 2 * 1984]]), values=np.zeros(2)))
    turning, marginal = (float(v) ** 0.5 for v in exact.variances(se))
    assert result["turningPoint"]["se"] == pytest.approx(turning, rel=TOLERANCE)
    assert result["turningPoint"]["estimate"] == pytest.approx(float(-b1 / (2 * b2)), abs=TOLERANCE * turning)
    assert result["marginal"]["se"] == pytest.approx(marginal, rel=TOLERANCE)
    assert result["marginal"]["estimate"] == pytest.approx(float(exact.estimates()[1]), abs=TOLERANCE * marginal)


@pytest.mark.parametrize("apart", [1e15, 1e18])
@pytest.mark.parametrize("se", SE_TYPES)
def test_regressors_any_distance_apart_in_scale_keep_their_t_and_degrees_of_freedom(se, apart):
    rng = np.random.default_rng(4)
    a, b = rng.normal(size=(2, 300))
    frame = pd.DataFrame({"x0": a, "x1": b, "y": a + 0.2 * b + rng.normal(size=300), "firm": np.arange(300) // 5})
    alike, far = (
        estimate(data, spec(["x0", "x1"], se), focus="x1", small_sample=False, recipes=[], columns={})
        for data in (frame, frame.assign(x1=frame.x1 * apart))
    )
    assert alike["df"] == far["df"] == (59 if se == "cluster" else 297)
    for one, other in zip(alike["coefs"], far["coefs"], strict=True):
        assert [other["t"], other["p"]] == pytest.approx([one["t"], one["p"]], rel=1e-9)
