"""When a Wald F can be computed: the engine's rule and the exported script's, judged against exact rational arithmetic
on seeded designs (exact.py), of OLS, fixed effects and random effects. TOLERANCE and the envelopes say what holds on
those designs, run natively: they are measured, not proved."""

from collections import Counter
from collections.abc import Callable
from fractions import Fraction
from typing import NamedTuple

import numpy as np
import pandas as pd
import pytest
from exact import (
    SE_TYPES,
    Design,
    Exact,
    decimal_designs,
    designs,
    far_designs,
    few_cluster_designs,
    framed,
    leaning_designs,
    mixed_designs,
    mixed_panels,
    panel_designs,
    still_designs,
)
from reference import PLAIN

from ceteris_engine import EngineError
from ceteris_engine.regression import panel
from ceteris_engine.regression.estimate import estimate, sample, wald
from ceteris_engine.regression.inference import combined, wald_f
from ceteris_engine.regression.least_squares import Ols, ols, orthonormal
from ceteris_engine.regression.panel_ols import lost_within, panel_ols, shares_kept, unit_averages, within_units
from ceteris_engine.regression.reasons import no_f
from ceteris_engine.regression.refine import restriction_test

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
# Random effects under clustered SEs promise less: this bound, and only while every row keeps this share of its unit's
# average. Beside a group whose outcome never changes, their SEs shrink with the square of that share.
CLUSTERED_RE_ENVELOPE, CLUSTERED_RE_KEEP = 1e5, 0.01
EACH = 60  # designs a family


class Judged(NamedTuple):
    design: Design
    se: str
    exact: float | None
    difficulty: float  # what the envelope bounds
    spare: float  # 1 less the largest leverage: at 0, HC2 and HC3 divide zero by zero

    @property
    def few(self) -> bool:
        """Whether one cluster alone identifies a tested effect, or a few as many of them as they are, or more."""
        d = self.design
        lone = d.family == "leverage" and self.spare < 1e-8 and d.restrictions[:, 1].any()
        return self.se == "cluster" and (d.few or bool(lone))

    @property
    def inside(self) -> bool:
        """Whether the rule promises to give the F when there is one."""
        keep = self.design.keep
        if self.se == "cluster" and keep is not None and keep.any():
            return self.difficulty < CLUSTERED_RE_ENVELOPE and keep.min() >= CLUSTERED_RE_KEEP
        return self.difficulty < ENVELOPE


type Answer = float | str  # the F, or the reason there is none


@pytest.fixture(scope="module")
def judged() -> list[Judged]:
    cases = []
    for design in [*designs(EACH), *panel_designs(EACH)]:
        exact = Exact(design)
        spare = min(int(v) / exact.det for v in exact.spare)
        types = SE_TYPES if design.keep is None else ["classical", "cluster"]
        cases += [Judged(design, se, exact.f(se), design.difficulty, spare) for se in types]
    return cases


def engine_f(case: Judged) -> Answer:
    try:
        return wald(*_fitted(case, {"ols": ols, "panel_ols": panel_ols}), case.design.values)["statistic"]
    except EngineError as refused:
        assert refused.kind == "no-test"
        return refused.message
    except np.linalg.LinAlgError:
        return np.nan  # a rule that breaks on infinite scores gave an undefined F


def _fitted(case: Judged, given: dict) -> tuple[Ols, np.ndarray]:
    """The model as given's functions fit it, and the restrictions, without the constant fixed effects doesn't have."""
    d = case.design
    if d.keep is None:
        return given["ols"](d.y, _exog(d), case.se, d.groups), d.restrictions
    own = slice(None) if d.keep.any() else slice(1, None)
    fit = given["panel_ols"](d.y, _exog(d)[:, own], d.groups, d.keep)
    return fit._replace(se=case.se), d.restrictions[:, own]


def _exog(design: Design) -> np.ndarray:
    return np.column_stack([np.ones(len(design.y)), design.x])


@pytest.fixture(scope="module", params=["engine", "script"])
def f_of(request) -> Callable[[Judged], Answer]:
    if request.param == "engine":
        return engine_f
    script = request.getfixturevalue("script")

    def script_f(case: Judged) -> Answer:
        try:
            result = script["wald_or_why"](*_fitted(case, script), case.design.values)
        except np.linalg.LinAlgError:
            return np.nan
        return result["unavailable"] if "unavailable" in result else result["statistic"]

    return script_f


@pytest.fixture(scope="module")
def answers(f_of, judged) -> list[tuple[Judged, Answer]]:
    return [(case, f_of(case)) for case in judged]


def _named(cases: list[tuple[Judged, Answer]]) -> list[tuple]:
    return [(case.design.family, case.se, case.exact, f, case.difficulty) for case, f in cases]


def test_every_f_given_is_the_exact_one(answers):
    given = [(case, f) for case, f in answers if not isinstance(f, str) and case.exact is not None]
    assert len(given) > len(answers) / 2
    wrong = [(case, f) for case, f in given if abs(f - case.exact) > TOLERANCE * max(case.exact, 1)]
    assert not wrong, _named(wrong)


def test_no_f_is_given_when_the_exact_covariance_is_singular_or_undefined(answers):
    none = [(case, f) for case, f in answers if case.exact is None]
    families = {"fixed groups", "0/1 outcome", "leverage"}
    families |= {f"{kind} {family}" for kind in ("fe", "re") for family in ("groups", "0/1 outcome", "same units")}
    assert {case.design.family for case, _ in none} >= families
    assert not _named([(case, f) for case, f in none if not isinstance(f, str)])


def test_a_sound_f_inside_the_envelope_is_never_left_out(answers):
    sound = [(case, f) for case, f in answers if case.exact is not None and case.inside]
    # A leverage within 1e-8 of 1 is 1, within rounding.
    sound = [(case, f) for case, f in sound if case.se not in ("HC2", "HC3") or case.spare > 1e-8]
    # Effects no more clusters than they are identify have an F, but one made of the other coefficients' variance.
    sound = [(case, f) for case, f in sound if not case.few]
    assert len(sound) > len(answers) / 2
    assert not _named([(case, f) for case, f in sound if isinstance(f, str)])


def test_clusters_are_too_few_exactly_when_the_tested_effects_are_as_many(answers):
    # Whether a row far out on a regressor decides its slope alone is a matter of rounding.
    sound = [(case, f) for case, f in answers if case.exact is not None and not 0 < case.spare < 2e-8]
    said = [(case, isinstance(f, str) and "too few of the clusters" in f) for case, f in sound]
    assert {case.design.family for case, few in said if few} >= {"same clusters", "fe same units", "re same units"}
    assert not _named([(case, few) for case, few in said if few != case.few])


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


@pytest.fixture(params=["engine", "script"])
def together(request) -> Callable[..., float | str]:
    """The F a user is given for a design's restrictions, typed as its numbers over places, or why there is none."""
    script = request.getfixturevalue("script") if request.param == "script" else None

    def typed(design: Design, se: str, places: int = 1) -> float | str:
        frame, regressors = framed(design)
        names, cluster = ["const", *regressors], {"cluster": "firm"} if se == "cluster" else {}
        effects = design.family if design.keep is not None else None
        rows = [
            ([(name, float(w / places)) for name, w in zip(names, weights, strict=True) if w], float(value / places))
            for weights, value in zip(design.restrictions, design.values, strict=True)
        ]
        try:
            if script:
                if effects:
                    run = script["panel_fit"](frame, effects, "firm", "y", regressors, se, **cluster)
                else:
                    run = script["fit"](frame, "y", regressors, se, **cluster)
                found = script["tested"]("restrictions", script["f_test"], run, "restrictions", rows)
                return found.get("statistic", found.get("unavailable"))
            spec = {"outcome": "y", "regressors": regressors, "se": se}
            if cluster:
                spec["clusterBy"] = "firm"
            test = [{"combination": [{"term": t, "weight": w} for t, w in row], "value": value} for row, value in rows]
            asked = {"kind": "restrictions", "restrictions": test}
            if effects:
                spec |= {"estimator": {"kind": effects, "unit": "firm"}}
                return panel.run_test(frame, spec, asked, smaller=None, **PLAIN)["statistic"]
            return restriction_test(frame, spec, asked, small_sample=False, **PLAIN)["statistic"]
        except EngineError as refused:
            return refused.message
        except Exception as error:
            return f"an internal error: {error!r}"

    return typed


def test_restrictions_that_mix_regressors_of_any_scales_have_the_exact_f(together):
    wrong, apart, given = [], 0, 0
    for design in mixed_designs(100):
        exact, sds = Exact(design), design.x.std(axis=0)
        apart += sds.max() > 1e12 * sds.min()
        for se in SE_TYPES:
            f, exact_f = together(design, se), exact.f(se)
            given += 1
            if isinstance(f, str) or abs(f - exact_f) > TOLERANCE * max(exact_f, 1):
                wrong.append((se, f, exact_f, sds, design.restrictions, design.values))
    assert apart > 40 and given > 500, (apart, given)
    assert not wrong, (len(wrong), wrong[:3])


@pytest.mark.parametrize("kind", ["fe", "re"])
def test_restrictions_that_mix_a_panels_regressors_of_any_scales_have_the_exact_f(together, kind):
    wrong, apart, given = [], 0, 0
    for design in mixed_panels(100, kind):
        frame, regressors = framed(design)
        if kind == "re":
            spec = {"outcome": "y", "regressors": regressors, "se": "classical"}
            model = panel._model(frame, spec | {"estimator": {"kind": "re", "unit": "firm"}})
            design = design._replace(keep=shares_kept(design.groups, model.spread))
        sds = design.x.std(axis=0)
        apart += sds.max() > 1e12 * sds.min()
        for se in ("classical", "cluster"):
            f, exact_f = together(design, se), Exact(design).f(se)
            given += 1
            if isinstance(f, str) or abs(f - exact_f) > TOLERANCE * max(exact_f, 1):
                wrong.append((se, f, exact_f, sds, design.restrictions, design.values))
    assert apart > 40 and given > 150, (apart, given)
    assert not wrong, (len(wrong), wrong[:3])


REPEATS = "one repeats or contradicts another"


def test_restrictions_typed_as_decimals_have_the_f_of_the_same_ones_in_whole_numbers(together):
    wrong, seen = [], Counter()
    for design, places in decimal_designs(1200):
        seen[design.family] += 1
        f = together(design, "HC1", places)
        if design.family != "sound":
            right = isinstance(f, str) and REPEATS in f
        elif seen["sound"] <= 100:
            exact_f = Exact(design).f("HC1")
            right = not isinstance(f, str) and abs(f - exact_f) <= TOLERANCE * max(exact_f, 1)
        else:
            right = not isinstance(f, str)
        if not right:
            wrong.append((f, places, design.family, design.x.std(axis=0), design.restrictions, design.values))
    assert min(seen.values()) > 300, seen
    assert not wrong, (len(wrong), wrong[:3])


@pytest.mark.parametrize("kind", ["fe", "re"])
def test_a_panels_repeated_restrictions_typed_as_decimals_are_refused(together, kind):
    """Seven times the first is the second as typed, but not in doubles."""
    design = next(d for d in mixed_panels(100, kind) if d.x.shape[1] == 2)
    twice = design._replace(restrictions=np.array([[0, 23, 27], [0, 161, 189]]), values=np.zeros(2))
    f = together(twice, "cluster", 10)
    assert isinstance(f, str) and REPEATS in f


def test_the_exact_f_of_restrictions_in_decimals_is_that_of_the_same_ones_in_whole_numbers():
    """The second one's 0.5 and 0.1 are whole only times 10, which neither one's denominator is."""
    x, errors = np.random.default_rng(1).normal(size=(2, 40))
    typed = Design("typed", x + errors, x[:, None], np.arange(40) // 2, np.array([[0, -1], [0.5, 0]]), [0, 0.1], 1.0)
    whole = typed._replace(restrictions=np.array([[0, -1], [5, 0]]), values=[0, 1])
    for se in SE_TYPES:
        assert Exact(typed).f(se) == Exact(whole).f(se)


def _tens(rng: np.random.Generator, sds: list[float], rows: list[list[int]]) -> Design:
    """Restrictions of the value 0 on regressors of these SDs and not the constant, in whole numbers."""
    x, weights = rng.normal(size=(40, len(sds))), np.array(rows)
    y = x @ rng.normal(size=len(sds)) + rng.normal(size=40)
    whole = np.column_stack([np.zeros(len(rows), dtype=int), weights])
    return Design("typed", y, x * sds, np.arange(40) // 2, whole, np.zeros(len(rows), dtype=int), 1.0)


def test_what_doubles_leave_of_typed_decimals_never_sets_repeated_restrictions_apart(together):
    """In doubles the first set leaves 1e-14 of a weight, which beside regressors this far apart would read as a fifth
    restriction, and the second leaves a row of zeros, which would divide by zero."""
    far = [[-27, 26, -24, 29, 19], [54, -4, 78, -1, -45], [0, 18, 0, 21, 13], [8, 0, 0, -8, 16], [0, 3, -15, 3, 23]]
    alike = [[-12, 0, -63, 15, -126, 69], [6, 3, 5, -28, 25, 19], [-22, 0, -22, 11, -15, 9], [-18, 0, -1, 6, 27, -14]]
    for seed in range(20):
        rng = np.random.default_rng(seed)
        found = [
            together(_tens(rng, [26.5, 6.31e-7, 20.2, 2.34e-6, 2.04e8], far), "HC1", 10),
            together(_tens(rng, [1] * 6, alike), "HC1", 100),
        ]
        assert all(isinstance(f, str) and REPEATS in f for f in found), (seed, found)


def test_what_doubles_leave_of_typed_decimals_never_moves_a_sound_f(together):
    rows = [[0, -25, 28, -1, 30], [0, 26, 1, -1, 0], [8, 119, -100, 15, -111], [-8, 8, 18, -8, 21]]
    for seed in range(5):
        design = _tens(np.random.default_rng(seed), [5.8, 0.62, 0.13, 5.8e14, 0.17], rows)
        assert together(design, "HC1", 100) == pytest.approx(Exact(design).f("HC1"), rel=1e-8)


def test_a_regressors_level_never_moves_the_f_of_restrictions_that_weigh_it(together):
    """1e12 above zero, a regressor weighed 1e11 times two others still counts most in both restrictions."""
    a, b, c, errors = np.random.default_rng(1).normal(size=(4, 60))
    raised, weights = 1e12 + a, np.array([[0, 10**11, 1, 0], [0, 10**11, 0, 1]])
    x = np.column_stack([raised, b, c])
    design = Design("raised", raised - 1e12 + errors, x, np.arange(60) // 2, weights, np.zeros(2), 1.0)
    assert together(design, "HC1") == pytest.approx(Exact(design).f("HC1"), rel=1e-8)


def test_restrictions_on_the_constant_beside_regressors_far_from_zero_have_the_exact_f(together):
    weights = np.array([[0, -3, -1, 2], [-3, -1, 2, 3], [1, 2, 1, 0]])
    for seed in range(5):
        rng = np.random.default_rng(seed)
        z, errors = rng.normal(size=(40, 3)), rng.normal(size=40)
        x, y = z * [5.7e-9, 24, 0.45] + [2.07, 3.3e5, 4.4e7], 3e8 + z.sum(axis=1) + errors
        design = Design("far from zero", y, x, np.arange(40) // 2, weights, np.zeros(3), 1.0)
        assert together(design, "HC1") == pytest.approx(Exact(design).f("HC1"), rel=1e-10)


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
    assert not _named([(case, f) for case, f in answers if not isinstance(f, str) and not np.isfinite(f)])


@pytest.mark.parametrize("name", ["engine", "script"])
def test_a_slope_whose_robust_se_is_exactly_zero_has_no_se_t_or_f_beside_a_row_of_leverage_near_1(script, name):
    given, seen = script if name == "script" else {"ols": ols, "wald_f": wald_f, "combined": combined}, []
    for design in still_designs(200):
        exact = Exact(design)
        spare = min(int(v) / exact.det for v in exact.spare)
        for se in ("HC0", "HC1", "HC2", "HC3"):
            assert exact.f(se) is None
            fit = given["ols"](design.y, _exog(design), se, None)
            *_, (told, *_) = given["combined"](fit, design.restrictions)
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
        _, ses, _, sound = given["combined"](fit, design.restrictions)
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
        ("cluster", "clustered", "", DUMMIES, ""),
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
        f"These terms or the outcome vary too little for {name} SEs to test them{far}, as when {example}one term is "
        f"almost an exact combination of others{code}."
    )


def _no_f_of_every_slope(name: str, script: dict, fit: Ols) -> list[str]:
    """Why there is no joint F of every slope, and no overall one."""
    slopes = np.eye(fit.x.shape[1])[1:]
    given = script if name == "script" else {"wald": wald, "no_f": no_f}
    with pytest.raises((EngineError, script["NoTest"])) as raised:
        given["wald"](fit, slopes)
    return [str(raised.value), given["no_f"]("overall", fit)]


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


def test_random_effects_that_keep_almost_nothing_give_the_exact_f_or_the_reason_beside_a_group_that_never_changes(f_of):
    """Outside their envelope: dummies for the last row of each of three groups' units, the third's outcome always 0."""
    units, last = np.repeat(np.arange(12), 3), np.tile([0, 0, 1], 12)
    x = np.column_stack([(units % 3 == group) * last * 1.0 for group in range(3)])
    rng, given, left_out = np.random.default_rng(0), 0, 0
    for keep in np.repeat(10.0 ** np.arange(-6, -2), 25):
        y = np.where(units % 3 < 2, rng.normal(size=36), 0)
        design = Design("fixed group", y, x, units, np.eye(4)[1:], np.zeros(3), 1.0, np.full(36, keep))
        exact = Exact(design)
        f = f_of(Judged(design, "cluster", exact.f("cluster"), 1.0, 1.0))
        if isinstance(f, str):
            assert f.startswith("These terms or the outcome vary too little for clustered SEs to test them")
            left_out += 1
        else:
            assert np.isfinite(f)
            assert abs(f - exact.f("cluster")) <= TOLERANCE * max(f, 1)
            given += 1
    assert given and left_out


@pytest.mark.parametrize("se", ["classical", "cluster"])
@pytest.mark.parametrize("share", [0, 0.3])
def test_a_panel_f_is_the_exact_one_beside_levels_1e12_times_the_changes(f_of, share, se):
    rng = np.random.default_rng(5)
    units = np.repeat(np.arange(12), np.tile([2, 3, 5], 4))
    x = rng.normal(size=(len(units), 2))
    y = 1e12 + x[:, 0] + rng.normal(size=len(units))
    # A share that differs by unit, as random effects' does with the rows per unit.
    keep = share / np.sqrt(np.bincount(units))[units]
    design = Design("levels", y, 1e12 + x, units, np.eye(3)[1:], np.zeros(2), 1.0, keep)
    exact = Exact(design)
    f = f_of(Judged(design, se, exact.f(se), 1.0, 1.0))
    assert f == pytest.approx(exact.f(se), rel=TOLERANCE)


@pytest.mark.parametrize("sizes", [[1], [1, 1, 1], [2, 1, 7, 64], [500, 3]], ids=str)
def test_what_rounding_takes_out_of_a_panels_columns_is_exact(sizes):
    """The averages and the transform, each with what it lost, are the exact ones to another double's precision."""
    rng = np.random.default_rng(len(sizes))
    units = rng.permutation(np.repeat(np.arange(len(sizes)), sizes))
    columns = rng.normal(size=(len(units), 3)) * [1, 1e-6, 1e8] + [0.1, 2024.3, 1e12]
    averages, lost = unit_averages(columns, units)
    keep, levels = rng.random(len(sizes))[units], columns.mean(axis=0)
    within = within_units(columns, units, keep, levels)
    off = lost_within(columns, units, keep, levels, within)
    for j, level in enumerate(levels):
        finest = Fraction(1e-31 * max(abs(columns[:, j])))
        for i in range(len(sizes)):
            exact = sum(map(Fraction, columns[units == i, j])) / sizes[i]
            assert abs(averages[i, j] + Fraction(lost[i, j]) - exact) <= finest
            for row in np.flatnonzero(units == i):
                kept = Fraction(columns[row, j]) - exact + Fraction(keep[row]) * (exact - Fraction(level))
                assert abs(Fraction(within[row, j]) + Fraction(off[row, j]) - kept) <= 10 * finest
