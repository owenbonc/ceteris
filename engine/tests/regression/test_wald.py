"""When a Wald F can be computed: the engine's rule and the exported script's, judged against exact rational arithmetic
on seeded designs (exact.py). TOLERANCE and the envelopes say what holds on those designs, run natively: they are
measured, not proved."""

from typing import NamedTuple

import numpy as np
import pandas as pd
import pytest
from exact import (
    SE_TYPES,
    Design,
    Exact,
    designs,
    far_designs,
    few_cluster_designs,
    leaning_designs,
    mixed_designs,
    still_designs,
)

from ceteris_engine import EngineError
from ceteris_engine.regression.estimate import estimate, ols, sample, wald
from ceteris_engine.regression.wald import LAST_DIGITS, Ols, combined, guessed, no_f, orthonormal, wald_f

# Every F given is this close to the exact one, relative, or absolute for an F below 1, but for those of a few rows that
# vary far more than the rest beside a near copy, which past ENVELOPE are only this close.
TOLERANCE, NOISY_TOLERANCE = 1e-5, 2e-3
# The F is given whenever the exact one exists and the condition number of the regressors (centered and scaled) times
# the ratio of the outcome's SD to the smallest residual SD is below this, on up to a million rows, unless the scores of
# a few clusters nearly cancel.
ENVELOPE = 1e7
# With those too, it is given whenever Exact.f_difficulty is below this: that counts that an SE then stands for a
# residual SD far below the rows' own.
FULL_ENVELOPE = 8e8
# And with few clusters it is left out from here.
REFUSED_FROM = 2e9
# HC2 and HC3 divide by 1 less a row's leverage, and rounding grows with that. Inside ENVELOPE one of theirs that exists
# may be left out once Leaning.leans passes this.
LEANING_ENVELOPE = 9e9
EACH = 60  # designs a family


class Judged(NamedTuple):
    design: Design
    se: str
    exact: float | None
    difficulty: float  # what ENVELOPE bounds
    spare: float  # 1 less the largest leverage: at 0, HC2 and HC3 divide zero by zero


@pytest.fixture(scope="module")
def judged() -> list[Judged]:
    cases = []
    for design in designs(EACH):
        exact = Exact(design)
        spare = min(int(v) / exact.det for v in exact.spare)
        cases += [Judged(design, se, exact.f(se), design.difficulty, spare) for se in SE_TYPES]
    return cases


def engine_f(case: Judged) -> float | None:
    d = case.design
    try:
        return wald(ols(d.y, _exog(d), case.se, d.groups), d.restrictions, d.values)["statistic"]
    except EngineError as refused:
        assert refused.kind == "no-test"
        return None
    except np.linalg.LinAlgError:
        return np.nan  # a rule that breaks on infinite scores gave an undefined F


def _exog(design: Design) -> np.ndarray:
    return np.column_stack([np.ones(len(design.y)), design.x])


@pytest.fixture(scope="module", params=["engine", "script"])
def answers(request, judged) -> list[tuple[Judged, float | None]]:
    if request.param == "engine":
        return [(case, engine_f(case)) for case in judged]
    script = request.getfixturevalue("script")

    def script_f(case: Judged) -> float | None:
        d = case.design
        try:
            result = script["wald_if_any"](script["ols"](d.y, _exog(d), case.se, d.groups), d.restrictions, d.values)
        except np.linalg.LinAlgError:
            return np.nan
        return result and result["statistic"]

    return [(case, script_f(case)) for case in judged]


def _named(cases: list[tuple[Judged, float | None]]) -> list[tuple]:
    return [(case.design.family, case.se, case.exact, f, case.difficulty) for case, f in cases]


def test_every_f_given_is_the_exact_one(answers):
    given = [(case, f) for case, f in answers if f is not None and case.exact is not None]
    assert len(given) > len(answers) / 2
    wrong = [(case, f) for case, f in given if abs(f - case.exact) > TOLERANCE * max(case.exact, 1)]
    assert not wrong, _named(wrong)


def test_no_f_is_given_when_the_exact_covariance_is_singular_or_undefined(answers):
    none = [(case, f) for case, f in answers if case.exact is None]
    assert {case.design.family for case, _ in none} >= {"fixed groups", "0/1 outcome", "leverage"}
    assert not _named([(case, f) for case, f in none if f is not None])


def test_a_sound_f_inside_the_envelope_is_never_left_out(answers):
    sound = [(case, f) for case, f in answers if case.exact is not None and case.difficulty < ENVELOPE]
    # A leverage within 1e-8 of 1 is 1, within rounding.
    sound = [(case, f) for case, f in sound if case.se not in ("HC2", "HC3") or case.spare > 1e-8]
    assert len(sound) > len(answers) / 2
    assert not _named([(case, f) for case, f in sound if f is None])


@pytest.mark.parametrize("name", ["engine", "script"])
def test_with_few_clusters_every_f_is_the_exact_one_and_given_inside_the_full_envelope_and_not_far_past_it(
    script, name
):
    given = script if name == "script" else {"ols": ols, "wald_f": wald_f}
    wrong, refused = [], 0
    for design in few_cluster_designs(500):
        exact = Exact(design)
        fit = given["ols"](design.y, _exog(design), "cluster", design.groups)
        f, exact_f = given["wald_f"](fit, design.restrictions, design.values), exact.f("cluster")
        difficulty = exact.f_difficulty("cluster", design)
        refused += f is None
        off = f is not None and abs(f - exact_f) > TOLERANCE * max(exact_f, 1)
        if off or (difficulty < FULL_ENVELOPE if f is None else difficulty > REFUSED_FROM):
            wrong.append((f, exact_f, difficulty, design.difficulty))
    assert 20 < refused < 480
    assert not wrong, (len(wrong), wrong[:3])


@pytest.mark.parametrize("name", ["engine", "script"])
def test_restrictions_that_mix_regressors_of_any_scales_have_the_exact_f_unless_it_rests_on_their_last_digits(
    script, name
):
    given = script if name == "script" else {"ols": ols, "wald": wald, "NoTest": EngineError}
    wrong, apart, seen = [], 0, {"given": 0, "a guess": 0}
    for design in mixed_designs(100):
        exact, sds = Exact(design), design.x.std(axis=0)
        apart += sds.max() > 1e12 * sds.min()
        for se in SE_TYPES:
            fit, exact_f = given["ols"](design.y, _exog(design), se, design.groups), exact.f(se)
            try:
                f = given["wald"](fit, design.restrictions, design.values)["statistic"]
            except given["NoTest"] as refused:
                assert str(refused) == no_f("digits", se)
                # Whole numbers this small have no last digits to rest on.
                assert (design.values % 1).any() and sds.max() > 1e8 * sds.min()
                seen["a guess"] += 1
                continue
            seen["given"] += 1
            if abs(f - exact_f) > TOLERANCE * max(exact_f, 1):
                wrong.append((se, f, exact_f, sds, design.restrictions, design.values))
    assert apart > 40 and min(seen.values()) > 5, (apart, seen)
    assert not wrong, (len(wrong), wrong[:3])


@pytest.mark.parametrize("name", ["engine", "script"])
def test_restrictions_that_repeat_one_another_have_no_f(script, name):
    given = script if name == "script" else {"ols": ols, "wald_f": wald_f, "guessed": guessed}
    *x, y = np.random.default_rng(1).normal(size=(4, 40))
    fit = given["ols"](y, np.column_stack([np.ones(40), *x]), "HC1", None)
    assert given["wald_f"](fit, np.array([[0, 1, 0, 0], [0, 3, 0, 0]])) is None
    # The third is seven times the sum of the others, in which the last regressor's weights leave only last digits.
    three = np.array([[0, 2.3, 0, 1.1], [0, 0, 2.9, -1.1], [0, 16.1, 20.3, 0]])
    assert given["wald_f"](fit, three, None, LAST_DIGITS) is None
    assert given["guessed"](fit, three, None, given["wald_f"](fit, three))
    assert given["wald_f"](fit, three + np.eye(3, 4, k=1) / 1000, None, LAST_DIGITS) is not None


@pytest.mark.parametrize("name", ["engine", "script"])
def test_a_sound_f_of_a_million_rows_is_given_up_to_the_envelope(script, name):
    given = script if name == "script" else {"ols": ols, "wald_f": wald_f}
    rng = np.random.default_rng(1)
    a, b, y = rng.normal(size=(3, 1_000_000))
    x = np.column_stack([np.ones(len(y)), a, a + 2.1 / ENVELOPE * b])
    for se in ("classical", "HC1", "HC3", "cluster"):
        fit = given["ols"](y, x, se, np.arange(len(y)) // 10)
        assert 0.9 * ENVELOPE < fit.condition < ENVELOPE
        assert given["wald_f"](fit, np.eye(3)[1:]) is not None, se


@pytest.mark.parametrize("name", ["engine", "script"])
def test_no_f_of_a_near_copy_is_off_however_many_the_rows(script, name):
    """A copy that is off by a whole number over 2**35 is one exactly, so its F is that of the whole number."""
    given = script if name == "script" else {"ols": ols, "wald_f": wald_f}
    for seed in range(10):
        rng = np.random.default_rng(seed)
        a, apart = rng.integers(-8, 9, (2, 200_000)).astype(float)
        y = a + rng.normal(size=len(a))
        near, exact = (
            given["wald_f"](given["ols"](y, np.column_stack([np.ones(len(a)), a, b]), "classical", None), np.eye(3)[2:])
            for b in (a + apart / 2**35, apart)
        )
        assert near is None or abs(near - exact) <= TOLERANCE * max(exact, 1)


@pytest.mark.parametrize("name", ["engine", "script"])
@pytest.mark.parametrize("seed", [1, 27, 61, 78])
def test_past_the_envelope_an_f_of_a_few_noisy_rows_beside_a_near_copy_is_still_close(script, name, seed):
    """The worst seeds of 80, fitted from a frame as the app does: how the regressors lie in memory moves the
    rounding."""
    rng, rows = np.random.default_rng([14, 10_000, seed]), 10_000
    shuffled = rng.integers(2)
    m, q = int(rng.choice([3, 4, 8, 16])), int(rng.choice([8, 20, 40, 200, 2000]))
    sd, i = np.round(10.0 ** rng.uniform(3, 8)), np.arange(rows)
    noisy, near = i < m, (i >= m) & (i < m + q)
    y = rng.integers(-500, 501, rows) * np.where(noisy, sd, 1)
    difficulty = 10.0 ** rng.uniform(5.7, 9.2)
    gap = y.std() / rng.integers(-500, 501, 99).std() * np.sqrt(m / q) / difficulty
    gap = max(1, round(min(1, gap) * 2**40)) / 2**40
    x = np.column_stack([noisy, noisy + gap * near, (i >= m + q) & (i < m + 3 * q)]) * 1.0
    if shuffled:
        order = rng.permutation(rows)
        x, y = x[order], y[order]
    frame, regressors = pd.DataFrame(x, columns=["noisy", "copy", "calm"]).assign(y=y), ["noisy", "copy", "calm"]
    if name == "script":
        fit, f_of = script["fit"](frame, "y", regressors, "HC1").model, script["wald_f"]
    else:
        f_of = wald_f
        fit = sample(frame, {"outcome": "y", "regressors": regressors, "se": "HC1"}).classical._replace(se="HC1")
    past = 0
    for restrictions in (np.eye(4)[1:], *np.eye(4)[1:, None]):
        design = Design("noisy", y, x, i, restrictions, np.zeros(len(restrictions)), 1.0)
        exact = Exact(design)
        f, exact_f, difficulty = f_of(fit, restrictions), exact.f("HC1"), exact.f_difficulty("HC1", design)
        past += f is not None and difficulty > ENVELOPE
        assert difficulty > FULL_ENVELOPE if f is None else abs(f - exact_f) <= NOISY_TOLERANCE * max(exact_f, 1)
    assert past


@pytest.mark.parametrize("name", ["engine", "script"])
def test_a_model_of_over_a_thousand_coefficients_fits_whatever_its_number_of_rows(script, name):
    rng = np.random.default_rng(1)
    x = np.column_stack([np.ones(3073), rng.normal(size=(3073, 1099))])
    fit = (script if name == "script" else {"ols": ols})["ols"](rng.normal(size=3073), x, "classical", None)
    assert np.abs(fit.basis.T @ fit.basis - np.eye(1100)).max() < 1e-12
    assert np.abs(fit.basis @ fit.triangle - x).max() < 1e-12


@pytest.mark.parametrize("name", ["engine", "script"])
@pytest.mark.parametrize("rows", [10_000, 100_000])
def test_the_basis_holds_the_regressors_to_a_doubles_precision_whatever_the_number_of_rows(script, name, rows):
    """Dummies in order, where the QR of all rows at once, or of 1,024, or of the blocks' triangles, loses digits."""
    group = np.minimum(np.arange(rows) // 38, 3)
    x = np.column_stack([np.ones(rows), group == 1, (group == 1) + (group == 2) / 2**26, group == 3])
    basis, triangle, _, means = (script if name == "script" else {"orthonormal": orthonormal})["orthonormal"](x)
    centered = x - means
    lost = np.linalg.norm(centered - basis @ triangle, axis=0) / np.linalg.norm(centered, axis=0)
    assert lost.max() < 4e-15


@pytest.mark.parametrize("name", ["engine", "script"])
@pytest.mark.parametrize("se", ["classical", "HC1"])
@pytest.mark.parametrize(("rows", "in_order"), [(20_000, True), (200_000, True), (200_000, False)])
def test_rounding_never_grows_with_the_rows_of_a_raw_year_and_its_powers(script, name, se, rows, in_order):
    """Rows over the six years from 1980, in order or not: their square and cube are nearly collinear, and the same
    model on the centered year is not."""
    given = script if name == "script" else {"ols": ols, "wald_f": wald_f}
    year = 1980.0 + np.arange(rows) % 6
    year = np.sort(year) if in_order else year
    y = np.random.default_rng(13).normal(size=len(year))

    def f(year: np.ndarray) -> float:
        fit = given["ols"](y, np.column_stack([year**power for power in range(4)]), se, None)
        return given["wald_f"](fit, np.eye(4)[3:])

    assert f(year) == pytest.approx(f(year - 1982.5), rel=1e-6)


def test_no_f_is_ever_infinite_or_undefined(answers):
    assert not _named([(case, f) for case, f in answers if f is not None and not np.isfinite(f)])


@pytest.mark.parametrize("name", ["engine", "script"])
def test_a_slope_whose_robust_se_is_exactly_zero_has_no_se_t_or_f_beside_a_row_of_leverage_near_1(script, name):
    given, seen = script if name == "script" else {"ols": ols, "wald_f": wald_f, "combined": combined}, []
    for design in still_designs(200):
        exact = Exact(design)
        spare = min(int(v) / exact.det for v in exact.spare)
        for se in ("HC0", "HC1", "HC2", "HC3"):
            assert exact.f(se) is None
            fit = given["ols"](design.y, _exog(design), se, None)
            _, _, (told, *_) = given["combined"](fit, design.restrictions)
            seen.append((spare, se, given["wald_f"](fit, design.restrictions), told))
    assert sum(1e-8 < spare < 1e-6 for spare, _, _, _ in seen) > len(seen) / 2
    assert not [case for case in seen if case[2] is not None or case[3]]


class Leaning(NamedTuple):
    design: Design
    se: str
    f: float
    ses: np.ndarray
    leans: float  # the condition number plus root n, times root n and the design's spread, over 1 less the leverage


@pytest.fixture(scope="module")
def leaning() -> list[Leaning]:
    cases = []
    for design in [*leaning_designs(150), *far_designs(300)]:
        exact = Exact(design)
        spare = min(int(v) / exact.det for v in exact.spare)
        if design.difficulty >= ENVELOPE or spare < 2e-8:
            continue
        for se in SE_TYPES if design.family == "leaning" else ("HC2", "HC3"):
            root = len(design.y) ** 0.5
            leans = (design.condition + root) * root * design.spread / spare if se in ("HC2", "HC3") else 0
            cases.append(Leaning(design, se, exact.f(se), np.sqrt(exact.variances(se).astype(float)), leans))
    return cases


@pytest.mark.parametrize("name", ["engine", "script"])
def test_beside_a_row_of_leverage_near_1_every_f_and_its_ses_are_the_exact_ones_and_given_in_their_envelope(
    leaning, script, name
):
    given = script if name == "script" else {"ols": ols, "wald_f": wald_f, "combined": combined}
    wrong, seen = [], {"given": 0, "refused": 0}
    for design, se, exact_f, exact_ses, leans in leaning:
        fit = given["ols"](design.y, _exog(design), se, design.groups)
        f = given["wald_f"](fit, design.restrictions, design.values)
        _, ses, sound = given["combined"](fit, design.restrictions)
        off = np.abs(ses / exact_ses - 1).max()
        seen["refused" if f is None else "given"] += leans > LEANING_ENVELOPE
        if leans < LEANING_ENVELOPE if f is None else abs(f - exact_f) > TOLERANCE * max(exact_f, 1) or off > TOLERANCE:
            wrong.append((design.family, len(design.y), se, f, exact_f, off, leans))
        if leans < LEANING_ENVELOPE and not sound.all():
            wrong.append((design.family, len(design.y), se, "no SE", ses, exact_ses, leans))
    assert not wrong, (len(wrong), wrong[:3])
    assert min(seen.values()) > 50, seen


@pytest.mark.parametrize("se", SE_TYPES)
def test_a_model_with_a_row_of_leverage_1_never_estimates_and_any_other_does(judged, se):
    """HC2 and HC3 scale a row's residual by its leverage, which at 1 is zero over zero: the coefficients' SEs mean as
    little there as the F, so the model is refused, naming the row, rather than given numbers made of rounding."""
    seen = set()
    for case in judged:
        d = case.design
        if case.se != se or d.family != "leverage":
            continue
        frame = pd.DataFrame(d.x, columns=[f"x{i}" for i in range(d.x.shape[1])]).assign(y=d.y, firm=d.groups)
        spec = {"outcome": "y", "regressors": [c for c in frame if c.startswith("x")], "se": se, "clusterBy": "firm"}
        try:
            estimate(frame, spec, focus="x0", small_sample=False, recipes=[], columns={})
            refused = False
        except EngineError as error:
            assert "exactly (leverage 1)" in error.message
            refused = True
        if not 0.5e-8 < case.spare < 2e-8:
            assert refused == (case.spare < 1e-8), case.spare
            seen.add(refused)
    assert seen == {True, False}


def test_the_f_of_a_raw_year_its_square_and_its_cube_is_given_beside_a_high_level_of_the_outcome():
    """100,000 rows and an outcome whose SD is 1e-4 of its level: a level is no reason to leave out an F."""
    rng = np.random.default_rng(2)
    year = rng.integers(1980, 2020, 100_000).astype(float)
    middle = (year - 2000) / 20
    y = 1e4 + 0.02 * middle - 0.02 * middle**2 + rng.normal(size=len(year))

    def f(*columns: np.ndarray) -> float:
        fit = ols(y, np.column_stack([np.ones(len(year)), *columns]), "HC1", None)
        return wald(fit, np.eye(4)[1:])["statistic"]

    # The two sets of columns span the same models, and the second's are far from collinear.
    assert f(year, year**2, year**3) == pytest.approx(f(middle, middle**2, middle**3), rel=1e-6)


@pytest.mark.parametrize("se", ["HC0", "HC1", "HC2", "HC3"])
def test_two_groups_of_one_outcome_each_give_no_f_beside_groups_whose_sds_differ_by_1e4(se):
    rng = np.random.default_rng(6)
    group = np.repeat(np.arange(4), 50)
    x = np.column_stack([np.ones(200), *((group == g) * 1.0 for g in (1, 2, 3))])
    for _ in range(100):
        y = np.select([group == 0, group == 1], [15.1, 18.3], rng.normal(size=200) * np.where(group == 2, 1, 1e4))
        with pytest.raises(EngineError, match=f"vary too little for {se} SEs to test them"):
            wald(ols(y, x, se, None), np.eye(4)[1:])


DUMMIES = "the outcome is the same for everyone in two of the groups dummies mark, or "
FAR = ", or one row lies so far from the others that rounding leaves too little of an {} F to trust"
CODE = ", or one row holds a typo or a missing-value code such as 999999"


@pytest.mark.parametrize(
    ("se", "name", "far", "example", "code"),
    [
        ("classical", "classical", "", "", ""),
        ("cluster", "clustered", "", "several dummies are 1 for the same few clusters only, or ", ""),
        ("HC1", "HC1", "", DUMMIES, ""),
        ("HC2", "HC2", FAR.format("HC2"), DUMMIES, CODE),
        ("HC3", "HC3", FAR.format("HC3"), DUMMIES, CODE),
    ],
)
def test_the_reason_names_the_ses_as_the_app_does_and_suggests_nothing(se, name, far, example, code):
    rng = np.random.default_rng(1)
    a = rng.normal(size=60)
    # Under every SE type an F of near copies this close is rounding.
    x = np.column_stack([np.ones(60), a, a + 1e-12 * rng.normal(size=60)])
    with pytest.raises(EngineError) as raised:
        wald(ols(a + rng.normal(size=60), x, se, np.arange(60) // 3), np.eye(3)[1:])
    assert raised.value.kind == "no-test"
    assert raised.value.message == (
        f"The outcome or these terms vary too little for {name} SEs to test them{far}, as when {example}one term is "
        f"almost an exact combination of others{code}."
    )


def _no_f_of_every_slope(name: str, script: dict, fit: Ols) -> list[str]:
    """Why there is no joint F of every slope, and no overall one."""
    slopes = np.eye(fit.x.shape[1])[1:]
    given = script if name == "script" else {"wald": wald, "no_f": no_f}
    with pytest.raises((EngineError, script["NoTest"])) as raised:
        given["wald"](fit, slopes)
    return [str(raised.value), given["no_f"]("overall", fit.se)]


@pytest.mark.parametrize("name", ["engine", "script"])
def test_a_missing_hc3_f_names_a_row_too_far_out_and_groups_that_never_vary(wooldridge_data, script, name):
    columns = ["cototinc", "lines", "cosign", "price", "typur"]
    loans = wooldridge_data("loanapp")[columns].dropna().to_numpy(dtype=float)
    assert np.sort(loans[:, 1])[-2:] == pytest.approx([55, 999_999.4], abs=0.1)
    group = np.repeat(np.arange(4), 50)
    dummies = (group[:, None] == [1, 2, 3]) * 1.0
    outcome = np.select([group == 0, group == 1], [15.1, 18.3], np.random.default_rng(6).normal(size=200))
    far, still = (
        (script if name == "script" else {"ols": ols})["ols"](y, np.column_stack([np.ones(len(y)), x]), "HC3", None)
        for y, x in ((loans[:, 0], loans[:, 1:]), (outcome, dummies))
    )
    assert far.condition < 1.1 and far.leverage.max() > 1 - 1e-6 and still.leverage.max() < 0.05
    for why in _no_f_of_every_slope(name, script, far):
        assert FAR.format("HC3") in why and CODE in why
    for why in _no_f_of_every_slope(name, script, still):
        assert DUMMIES in why
