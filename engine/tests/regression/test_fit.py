"""The engine's least squares and the exported script's, judged against exact rational arithmetic on seeded designs
(exact.py). TOLERANCE and ENVELOPE, as test_wald.py states them for the F, say what holds of the fit on these: every SE,
t and p given is this close to the exact one, and an SE is given whenever the exact one isn't zero and the design is
inside the envelope."""

import json
import tracemalloc
from collections.abc import Iterator
from fractions import Fraction
from typing import NamedTuple

import numpy as np
import pandas as pd
import pytest
from exact import (
    SE_TYPES,
    Design,
    Exact,
    _solve,
    copied_designs,
    designs,
    fitted_designs,
    flat_designs,
    framed,
    leveled_designs,
    leveled_fits,
    nearly_flat_designs,
    nearly_level_designs,
)
from reference import PLAIN
from scipy import stats
from test_influence import thirteen_rows
from test_wald import EACH, ENVELOPE, FULL_ENVELOPE, TOLERANCE

from ceteris_engine import EngineError
from ceteris_engine.regression import added_terms
from ceteris_engine.regression.added_terms import CELLS, TERMS, white_regressors, with_powers
from ceteris_engine.regression.diagnose import diagnose, diagnostic_test
from ceteris_engine.regression.estimate import EXACT_FIT, estimate, fit, wald
from ceteris_engine.regression.inference import combined
from ceteris_engine.regression.least_squares import missed, ols, settled
from ceteris_engine.regression.refine import helper, restriction_test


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


def spec(regressors: list[str], se: str) -> dict:
    return {"outcome": "y", "regressors": regressors, "se": se} | ({"clusterBy": "firm"} if se == "cluster" else {})


def first_restriction(design: Design) -> tuple[list[tuple[str, float]], float]:
    parts = [(f"x{i}", float(w)) for i, w in enumerate(design.restrictions[0, 1:]) if w]
    return parts, float(design.values[0])


def engine_answer(design: Design, se: str) -> tuple[dict, dict]:
    """The estimate, and the t test of the design's first restriction or why there is none."""
    frame, regressors = framed(design)
    parts, value = first_restriction(design)
    test = {"kind": "linear", "combination": [{"term": t, "weight": w} for t, w in parts], "value": value}
    model = spec(regressors, se)
    try:
        linear = restriction_test(frame, model, test, small_sample=True, **PLAIN)
    except EngineError as refused:
        assert refused.kind == "no-test"
        linear = {"unavailable": refused.message}
    return estimate(frame, model, focus="x0", small_sample=True, recipes=[], columns={}), linear


@pytest.fixture(scope="module", params=["engine", "script"])
def answers(request, judged) -> list[tuple[Judged, str, dict, dict]]:
    if request.param == "engine":
        return [(case, se, *engine_answer(case.design, se)) for case in judged for se in SE_TYPES]
    names = request.getfixturevalue("script")

    def script_answer(design: Design, se: str) -> tuple[dict, dict]:
        frame, regressors = framed(design)
        cluster = "firm" if se == "cluster" else None
        run = names["fit"](frame, "y", regressors, se, cluster=cluster, small_sample=True)
        linear = names["tested"]("linear", names["linear"], run, *first_restriction(design))
        return names["estimate"](run, "x0", "level", []), linear

    return [(case, se, *script_answer(case.design, se)) for case in judged for se in SE_TYPES]


def near(t: float, p: float, exact: float, df: int) -> bool:
    """t is the exact one within TOLERANCE, relative, or absolute below 1, and p is that of a t this close."""
    slack = TOLERANCE * max(abs(exact), 1)
    least, most = (2 * stats.t.sf(max(abs(exact) + move, 0), df) for move in (slack, -slack))
    return abs(t - exact) <= slack and least <= p <= most


class Column(NamedTuple):
    """What an answer gives under one SE type for a coefficient, or for the t test of the design's first restriction."""

    case: Judged
    se: str
    i: int  # the coefficient's place, or one past the last for the restriction
    found: dict
    estimate: float  # the exact one
    variance: Fraction
    df: int

    def named(self) -> tuple:
        design = self.case.design
        return design.family, self.se, self.i, self.found, self.estimate, float(self.variance), design.difficulty


def columns(answers: list[tuple[Judged, str, dict, dict]]) -> Iterator[Column]:
    """Every column of every answer; a t test the data can't give has none."""
    for case, se, result, linear in answers:
        estimates, n, k = case.exact.estimates().astype(float), case.exact.n, case.exact.k
        rows = [*result["coefs"], *([] if "unavailable" in linear else [linear])]
        for i, row in enumerate(rows):
            classical = row.get("classicalSe", row.get("classical"))
            shown = {se: row, "classical": classical if isinstance(classical, dict) else {"se": classical}}
            if se != "cluster":
                shown["HC3"] = row["hc3"] if se != "HC3" else row
                assert row["hc3"].keys() >= shown["HC3"].keys() & {"se", "t", "p", "ci", "unavailable"}
            for type_, found in shown.items():
                df = len(set(case.design.groups)) - 1 if type_ == "cluster" else n - k
                yield Column(case, type_, i, found, estimates[i], case.exact.variances(type_)[i], df)


def exact(column: Column) -> bool:
    """Every number the column gives is the exact one, within TOLERANCE of its SE or, for a t, as near says."""
    found, se, reach = column.found, float(column.variance) ** 0.5, stats.t.ppf(0.975, column.df)
    t = found.get("t", found.get("statistic"))
    good = t is None or near(t, found["p"], column.estimate / se, column.df)
    good &= abs(found.get("se", se) - se) <= TOLERANCE * se
    good &= abs(found.get("estimate", column.estimate) - column.estimate) <= TOLERANCE * se
    ends = np.array([column.estimate - reach * se, column.estimate + reach * se])
    return good and bool(np.abs(found.get("ci", ends) - ends).max() <= TOLERANCE * (1 + reach) * se)


def test_every_se_t_p_and_interval_given_is_the_exact_one(answers):
    given = [column for column in columns(answers) if "unavailable" not in column.found and column.variance]
    assert len(given) > 10_000
    wrong = [column.named() for column in given if not exact(column)]
    assert not wrong, (len(wrong), len(given), wrong[:3])


def test_a_column_whose_exact_se_is_zero_keeps_only_the_exact_estimate(answers):
    zero = [column for column in columns(answers) if not column.variance]
    assert {(c.case.design.family, c.se) for c in zero} >= {
        (family, se) for family in ("fixed groups", "fixed base group") for se in SE_TYPES if se != "classical"
    }
    wrong = []
    for column in zero:
        kept = column.found.get("estimate", column.estimate)
        classical = float(column.case.exact.variances("classical")[column.i]) ** 0.5
        numbers = column.found.keys() & {"se", "t", "p", "ci", "statistic", "conclusion"}
        if numbers or "unavailable" not in column.found or abs(kept - column.estimate) > TOLERANCE * classical:
            wrong.append(column.named())
    assert not wrong, (len(wrong), len(zero), wrong[:3])


def test_an_estimate_is_given_as_zero_whenever_the_exact_one_is_and_inside_the_envelope_only_then(answers):
    wrong, zeros = [], 0
    for case, se, result, _ in answers:
        for coef, exact in zip(result["coefs"], case.exact.estimates(), strict=False):
            zeros += exact == 0
            given = str(coef["estimate"])
            if given != "0.0" if exact == 0 else given == "0.0" and case.design.difficulty < ENVELOPE:
                wrong.append((case.design.family, se, coef, float(exact), case.design.difficulty))
    assert zeros > 100
    assert not wrong, (len(wrong), wrong[:3])


def slopes_and_level(name: str, script: dict, y: np.ndarray, *regressors: np.ndarray) -> np.ndarray:
    """The estimates of the constant and of each regressor's coefficient, from the engine or the script."""
    given = script if name == "script" else {"ols": ols, "combined": combined}
    x = np.column_stack([np.ones(len(y)), *regressors])
    return given["combined"](given["ols"](y, x, "HC1", None), np.eye(x.shape[1]))[0]


@pytest.mark.parametrize("name", ["engine", "script"])
def test_two_rows_mean_of_exactly_zero_is_given_as_zero_beside_a_large_group_far_from_them(script, name):
    """The hardest exact zeros found on 3,000 rows: up to 23 times the measure of rounding, against a cut of 100."""
    second = np.repeat([0.0, 1.0], [2, 2998])
    for seed in range(100):
        rng = np.random.default_rng(seed)
        errors = rng.integers(1, 8, 1500).repeat(2) * np.tile([0.25, -0.25], 1500)
        assert slopes_and_level(name, script, rng.integers(3, 2000) * second + errors, second)[0] == 0


@pytest.mark.parametrize("name", ["engine", "script"])
def test_groups_whose_outcome_is_one_figure_differ_by_exactly_zero_beside_a_group_a_million_away(script, name):
    """Their rounding reaches three millionths of the classical SE, and an estimate is given as 0 below ten."""
    for seed in range(100):
        group = np.repeat(np.arange(4), np.random.default_rng(seed).integers(100, 500, 4).tolist())
        y = np.where(group == 2, np.where(np.arange(len(group)) % 2, 1, -1), 0) + (group == 3) * 1e6
        assert slopes_and_level(name, script, y, *((group == g) * 1.0 for g in (1, 2, 3)))[:2].tolist() == [0, 0]


def slope(name: str, script: dict, y: np.ndarray, *regressors: np.ndarray) -> tuple[float, float | None]:
    """The first regressor's estimate and its HC1 SE, None when the data can't give one."""
    given = script if name == "script" else {"ols": ols, "combined": combined}
    x = np.column_stack([np.ones(len(y)), *regressors])
    (estimate,), (se,), _, (told,) = given["combined"](given["ols"](y, x, "HC1", None), np.eye(1, x.shape[1], k=1))
    return float(estimate), float(se) if told else None


@pytest.mark.parametrize("name", ["engine", "script"])
def test_a_difference_a_double_can_hold_is_given_and_one_under_its_rounding_is_zero(script, name):
    """Two groups of 100, each row as far above its group's mean as the next is below."""
    second = np.repeat([0.0, 1.0], 100)
    errors = np.random.default_rng(1).integers(1, 8, 100).repeat(2) * np.tile([0.25, -0.25], 100)
    for sign in (1, -1):
        assert slopes_and_level(name, script, errors + sign * 2.0**-45 * second, second).tolist() == [0, 0]
        level, difference = slopes_and_level(name, script, errors + sign * 2.0**-35 * second, second)
        assert level == 0 and difference == pytest.approx(sign * 2.0**-35, rel=1e-3)


@pytest.mark.parametrize("name", ["engine", "script"])
def test_an_estimate_of_exactly_zero_is_given_as_zero_on_200_000_rows_and_beside_a_near_copy(script, name):
    rng = np.random.default_rng(1)
    for _ in range(5):
        group = np.sort(rng.choice(4, 100_000, p=[0.4, 0.3, 0.2, 0.1])).repeat(2)
        dummies = [(group == g) * 1.0 for g in (1, 2, 3)]
        y = (group == 3) + np.tile([0.25, -0.25], 100_000)
        assert slopes_and_level(name, script, y, *dummies)[:3].tolist() == [0, 0, 0]
    for _ in range(50):
        x = rng.integers(-64, 65, 100).repeat(2) / 16.0
        copy = x + 1e-6 * rng.normal(size=100).repeat(2)
        y = x + rng.integers(1, 8, 100).repeat(2) * np.tile([0.25, -0.25], 100)
        level, slope, other = slopes_and_level(name, script, y, x, copy)
        assert (level, other) == (0, 0) and slope == pytest.approx(1, abs=1e-3)  # its SE is about 1e5


@pytest.mark.parametrize("name", ["engine", "script"])
@pytest.mark.parametrize("ses", [3, 0.0005])
def test_an_estimate_its_se_tells_from_zero_is_never_given_as_zero_however_far_another_group_spreads(script, ses, name):
    """A million rows in three groups with SDs of 1, 1 and 3e8, each row as far above its group's mean as the next is
    below."""
    each = 333_334
    group, sign = np.repeat(np.arange(3), each), np.tile([1.0, -1.0], 3 * each // 2)
    se = (2 / each * 3 * each / (3 * each - 3)) ** 0.5
    y = np.where(group == 2, 3e8, 1) * sign + np.where(group == 1, ses * se, 0)
    estimate, given = slope(name, script, y, (group == 1) * 1.0, (group == 2) * 1.0)
    assert (estimate, given) == (pytest.approx(ses * se, abs=TOLERANCE * se), pytest.approx(se, rel=TOLERANCE))


@pytest.mark.parametrize("name", ["engine", "script"])
def test_a_near_copys_real_estimates_are_never_given_as_zero(script, name):
    rng = np.random.default_rng(5)
    x = rng.normal(size=200)
    x = np.column_stack([x, x + 1e-10 * rng.normal(size=200)])
    y = x[:, 0] + 0.001 * rng.normal(size=200)
    exact = Exact(Design("copy", y, x, np.arange(200), np.eye(2, 3, k=1), np.zeros(2), 1.0))
    found, ses = slopes_and_level(name, script, y, *x.T)[1:], np.sqrt(exact.variances("classical").astype(float))
    assert np.abs(found).min() > 1e5
    assert found == pytest.approx(exact.estimates().astype(float), abs=TOLERANCE * ses.min())


def t_test(name: str, script: dict, frame: pd.DataFrame, term: str, weight: float, value: float) -> dict:
    """The t test under HC1, with HC3's beside it, that weight times term's coefficient equals value."""
    if name == "engine":
        test = {"kind": "linear", "combination": [{"term": term, "weight": weight}], "value": value}
        return restriction_test(frame, spec(["x0", "x1"], "HC1"), test, small_sample=True, **PLAIN)
    return script["linear"](script["fit"](frame, "y", ["x0", "x1"], "HC1", small_sample=True), [(term, weight)], value)


@pytest.mark.parametrize("name", ["engine", "script"])
@pytest.mark.parametrize("level", [0, 1000])
def test_a_combination_that_equals_the_value_it_is_tested_against_has_a_t_of_exactly_zero(script, name, level):
    """Three groups whose means are typed to a decimal, each row as far above its group's as the next is below."""
    wrong = []
    for seed in range(40):
        rng = np.random.default_rng(seed)
        base, first, second = rng.integers(1, 100, 3) / 10
        group, errors = np.repeat(np.arange(3), 40), rng.integers(1, 8, 60).repeat(2) * np.tile([0.25, -0.25], 60)
        x0, x1 = (group == 1) * 1.0, (group == 2) * 1.0
        frame = pd.DataFrame({"x0": x0, "x1": x1, "y": level + base + first * x0 + second * x1 + errors})
        for term, value in (("const", level + base), ("x0", first)):
            for weight in (1, -1):
                result = t_test(name, script, frame, term, weight, weight * value)
                for column in (result, result["hc3"], result["classical"]):
                    if (str(column["statistic"]), column["p"]) != ("0.0", 1):
                        wrong.append((seed, term, value, weight, column))
                se = 1 / abs(t_test(name, script, frame, term, weight, weight * value + 1)["statistic"])
                near = t_test(name, script, frame, term, weight, weight * value - se / 1000)["statistic"]
                assert near == pytest.approx(0.001, rel=1e-4)
    assert not wrong, (len(wrong), wrong[:3])


def test_a_sound_se_inside_the_envelope_is_never_left_out(answers):
    sound = [c for c in columns(answers) if c.variance and c.case.design.difficulty < ENVELOPE]
    assert len(sound) > 10_000
    missing = [column.named() for column in sound if "unavailable" in column.found]
    assert not missing, (len(missing), len(sound), missing[:3])


def given_ses_off(y: np.ndarray, x: np.ndarray, groups: np.ndarray, se: str) -> list[tuple]:
    """The coefficients whose SE under se is given and isn't the exact one within two parts in a thousand."""
    design = Design("", y, x, groups, np.eye(x.shape[1] + 1), np.zeros(x.shape[1] + 1), 1.0)
    frame, regressors = framed(design)
    coefs = estimate(frame, spec(regressors, se), focus="x0", small_sample=False, recipes=[], columns={})["coefs"]
    exact = np.sqrt(Exact(design).variances(se).astype(float))
    return [
        (se, c["term"], c["se"], e) for c, e in zip(coefs, exact, strict=True) if abs(c.get("se", e) / e - 1) > 2e-3
    ]


def test_no_se_is_given_many_times_too_large_where_a_few_clusters_vary_far_more_beside_a_near_copy():
    """A dummy marks 16 rows whose outcome varies 68 million times more than the rest, beside a copy that differs by
    2**-26 in 8 rows, in 250 clusters: computed, the copy's clustered SE is over twice the exact one."""
    rows = np.arange(1000)
    marked = rows < 16
    x = np.column_stack([marked, marked + 2.0**-26 * ((rows >= 16) & (rows < 24))]) * 1.0
    y = np.random.default_rng(139).integers(-500, 501, 1000) * np.where(marked, 68137777.0, 1)
    assert not given_ses_off(y, x, rows % 250, "cluster")


def test_no_se_is_given_off_on_13_rows_beside_a_copy_a_hundred_billionth_apart():
    """The worst found of a family of near copies: computed, an HC3 SE is 1 percent off and the intercept's t 9."""
    rng = np.random.default_rng([31, 1])
    for _ in range(579):  # the draw that found it
        n = int(rng.integers(10, 80))
        a, b, e = rng.normal(size=(3, n))
        y = a + rng.choice([0, 1]) * b * 10 ** rng.uniform(-3, 3) + e
        x = np.column_stack([a, a + 10 ** rng.uniform(-12, -3) * b])
    assert [off for se in ("classical", "HC1", "HC3") for off in given_ses_off(y, x, np.arange(n), se)] == []


def test_the_t_test_of_a_combination_is_refused_exactly_when_one_of_its_ses_is_left_out(answers):
    wrong, refused = [], 0
    for case, se, _, linear in answers:
        variances = [
            case.exact.variances(type_)[-1] for type_ in {se, "classical", "cluster" if se == "cluster" else "HC3"}
        ]
        refused += "unavailable" in linear
        if "unavailable" in linear and all(variances) and case.design.difficulty < ENVELOPE:
            wrong.append((case.design.family, se, linear, "sound"))
        if "unavailable" not in linear and not all(variances):
            wrong.append((case.design.family, se, linear, "zero"))
    assert refused > 100
    assert not wrong, (len(wrong), wrong[:3])


def test_a_coefficients_t_is_given_exactly_when_the_joint_test_of_it_alone_is_and_squares_to_its_f(answers):
    wrong, seen = [], {True: 0, False: 0}
    for case, se, result, _ in answers:
        d = case.design
        frame, regressors = framed(d)
        model = fit(frame, spec(regressors, se), small_sample=False).model
        for coef, restriction in zip(result["coefs"], np.eye(case.exact.k), strict=True):
            try:
                f = wald(model, restriction[None, :])["statistic"]
            except EngineError:
                f = None
            seen["t" in coef] += 1
            # Outside the envelope the two are as close as each is to the exact one.
            slack = 1e-9 if d.difficulty < ENVELOPE else 3 * TOLERANCE
            if ("t" in coef) != (f is not None) or (f is not None and abs(coef["t"] ** 2 - f) > slack * max(f, 1)):
                wrong.append((d.family, se, coef, f, d.difficulty))
    assert min(seen.values()) > 500
    assert not wrong, (len(wrong), wrong[:3])


def test_a_conclusion_is_there_exactly_when_the_columns_it_rests_on_are(answers):
    seen = set()
    for case, se, result, _ in answers:
        for coef in result["coefs"]:
            own, small = "unavailable" not in coef, "unavailable" not in coef.get("hc3", {})
            assert ("conclusion" in coef) == (own and small), (case.design.family, se, coef)
            seen.add((own, small, isinstance(coef["classicalSe"], float)))
    assert {(True, True, True), (True, False, True), (False, False, True), (False, False, False)} <= seen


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
        if (result["df"], linear.get("df", [df])) != (df, [df]):
            wrong.append((case.design.family, se, df, result["df"], linear.get("df")))
    assert not wrong, (len(wrong), wrong[:3])


def test_no_answer_holds_an_infinite_or_undefined_number(answers):
    for case, se, result, linear in answers:
        try:
            json.dumps([result, linear], allow_nan=False)
        except ValueError:
            pytest.fail(f"{case.design.family} under {se}: {result} {linear}")


def test_r_squared_and_every_estimate_are_the_exact_ones_however_near_the_copies(answers):
    """Past the envelope too, where no SE is given. R-squared is judged by the smaller of the share of the outcome's
    variation it gives and the share it leaves, an estimate by its exact classical SE. The intercept is the outcome's
    mean less each slope times its regressor's mean, and beside slopes in the hundreds of millions it also carries the
    rounding of those products."""
    wrong, past = [], 0
    for case, _, result, _ in answers:
        r2, spare = case.exact.r2(), (case.exact.n - 1) / (case.exact.n - case.exact.k)
        past += case.design.difficulty >= ENVELOPE
        off = abs(Fraction(result["r2"]) - r2) > TOLERANCE * min(r2, 1 - r2)
        off |= abs(result["adjR2"] - (1 - float(1 - r2) * spare)) > TOLERANCE * float(1 - r2) * spare
        found = np.array([coef["estimate"] for coef in result["coefs"]])
        estimates = case.exact.estimates()[: len(found)].astype(float)
        slack = TOLERANCE * case.exact.variances("classical")[: len(found)].astype(float) ** 0.5
        slack[0] += 2 * np.finfo(float).eps * np.abs(estimates[1:] * case.design.x.mean(axis=0)).sum()
        if off or result["r2"] > 1 or (np.abs(found - estimates) > slack).any():
            wrong.append((case.design.family, float(r2), result["r2"], result["adjR2"], case.design.difficulty))
    assert past > 400
    assert not wrong, (len(wrong), wrong[:3])


@pytest.mark.parametrize("name", ["engine", "script"])
def test_r_squared_and_the_slopes_are_the_exact_ones_beside_a_copy_a_hundred_billionth_apart(script, name):
    """On the fit as rounding leaves it, R-squared reads 1.0000353."""
    y, x = thirteen_rows()
    design = Design("", y, x, np.arange(13), np.eye(3), np.zeros(3), 1.0)
    frame, regressors = framed(design)
    if name == "script":
        result = script["estimate"](script["fit"](frame, "y", regressors, "classical"), "x0", "level", [])
    else:
        result = estimate(frame, spec(regressors, "classical"), focus="x0", small_sample=False, recipes=[], columns={})
    exact = Exact(design)
    left = float(1 - exact.r2())
    assert left == pytest.approx(1.59e-6, rel=1e-2)
    assert (1 - result["r2"], 1 - result["adjR2"]) == pytest.approx((left, left * 12 / 10), rel=1e-6)
    slopes = [coef["estimate"] for coef in result["coefs"][1:]]
    assert slopes == pytest.approx(exact.estimates()[1:].astype(float), rel=1e-9)


def test_a_fit_that_is_exact_behind_near_copies_is_refused_whatever_residual_rounding_left_it():
    """The outcome is 2**34 times the gap between two regressors, and rounding leaves the fit as first computed a
    residual on most seeds. Its R-squared never passes 1 for it."""
    hidden = 0
    for seed in range(30):
        a, b = np.round(np.random.default_rng(seed).normal(size=(2, 20)) * 1024) / 1024
        frame = pd.DataFrame({"x0": a, "x1": a + 2.0**-34 * b, "y": b})
        first = ols(b, np.column_stack([np.ones(20), frame[["x0", "x1"]]]), "classical", None)
        hidden += first.residuals @ first.residuals > EXACT_FIT * first.length**2
        assert settled(first, b).r2 <= 1
        with pytest.raises(EngineError, match="fit y exactly"):
            estimate(frame, spec(["x0", "x1"], "HC1"), focus="x0", small_sample=False, recipes=[], columns={})
    assert hidden > 10


def test_a_row_fitted_exactly_behind_near_copies_is_refused_whatever_rounding_left_of_its_leverage():
    """Three regressors that span a dummy for the first row, where rounding leaves the fit as first computed a leverage
    short of 1 on most seeds."""
    hidden = 0
    for seed in range(30):
        a, b, y = np.round(np.random.default_rng(seed).normal(size=(3, 12)) * 1024) / 1024
        frame = pd.DataFrame({"x0": a, "x1": a + 2.0**-24 * b, "x2": b + 2.0**-14 * (np.arange(12) == 0), "y": y})
        regressors = ["x0", "x1", "x2"]
        first = ols(y, np.column_stack([np.ones(12), frame[regressors]]), "classical", None)
        hidden += not first.exact.any()
        with pytest.raises(EngineError, match=r"fits row 1 exactly \(leverage 1\)"):
            estimate(frame, spec(regressors, "HC3"), focus="x0", small_sample=False, recipes=[], columns={})
    assert hidden > 10


def test_a_fit_that_is_perfect_as_first_computed_is_refused_without_the_exact_product(monkeypatch):
    """A rescale of the outcome among the regressors: on a million rows the product would take a minute to say so."""
    monkeypatch.setattr(
        "ceteris_engine.regression.least_squares.missed", lambda *_: pytest.fail("the exact product was taken")
    )
    x, y = np.random.default_rng(0).normal(size=(2, 50))
    frame = pd.DataFrame({"x0": x, "x1": 3 * y + 1, "y": y})
    with pytest.raises(EngineError, match="fit y exactly"):
        estimate(frame, spec(["x0", "x1"], "HC1"), focus="x0", small_sample=False, recipes=[], columns={})


def test_a_row_fitted_exactly_is_named_though_the_fit_is_perfect_too():
    y = np.random.default_rng(0).normal(size=50)
    frame = pd.DataFrame({"x0": (np.arange(50) == 0).astype(float), "x1": 3 * y + 1, "y": y})
    with pytest.raises(EngineError, match=r"fits row 1 exactly \(leverage 1\)"):
        estimate(frame, spec(["x0", "x1"], "HC1"), focus="x0", small_sample=False, recipes=[], columns={})


def test_a_fit_that_only_rounding_made_perfect_behind_near_copies_is_estimated():
    """Four rows whose share left is 5.4e-10, which the fit as first computed can lose whole to its rounding."""
    b = np.array([0.8564453125, 0.2392578125, 1.1708984375, -0.0029296875])
    a, y = np.array([-5.0, 5, 3, 3]), b + 2.0**-13 * (np.arange(4) == 0)
    design = Design("", y, np.column_stack([a, a + 2.0**-37 * b]), np.arange(4), np.eye(3), np.zeros(3), 1.0)
    frame, regressors = framed(design)
    result = estimate(frame, spec(regressors, "HC1"), focus="x0", small_sample=False, recipes=[], columns={})
    left = float(1 - Exact(design).r2())
    assert left == pytest.approx(5.4e-10, rel=1e-2)
    assert 1 - result["r2"] == pytest.approx(left, rel=TOLERANCE, abs=0)


def test_a_tiny_r_squared_is_the_exact_one():
    """Taken as 1 less the share left, it is a few hundredths of itself off."""
    x, noise = np.random.default_rng(4).normal(size=(2, 50))
    x, noise = x - x.mean(), noise - noise.mean()
    noise -= x * (x @ noise) / (x @ x)
    design = Design("", noise + 2.0**-24 * x, x[:, None], np.arange(50), np.eye(2), np.zeros(2), 1.0)
    result = estimate(*framed(design)[:1], spec(["x0"], "HC1"), focus="x0", small_sample=False, recipes=[], columns={})
    r2 = float(Exact(design).r2())
    assert r2 < 1e-14
    assert result["r2"] == pytest.approx(r2, rel=1e-6, abs=0)


def beside_copies(seed: int, pairs: int) -> Design:
    """A regressor before one or two pairs of near copies it is correlated with, and an outcome that follows what sets
    the copies apart, so that their slopes are in the trillions. Tested: every slope, then the sum of each pair's."""
    z, *draws = np.round(np.random.default_rng(seed).normal(size=(2 + 2 * pairs, 100)) * 1024) / 1024
    x, y = [z], z + draws.pop() * 2.0**-15
    for b, gap in zip(draws[::2], draws[1::2], strict=True):
        x += [z + b, z + b + 2.0**-38 * gap]
        y = y + z + b + 4 * gap
    sums = [[0, 0, *(1.0 * (place // 2 == pair) for place in range(2 * pairs))] for pair in range(pairs)]
    k = 2 * pairs + 1
    rows = np.vstack([np.eye(k, k + 1, k=1), sums])
    return Design("copies", y, np.column_stack(x), np.arange(100), rows, np.zeros(len(rows)), 1.0)


@pytest.mark.parametrize("name", ["engine", "script"])
@pytest.mark.parametrize("pairs", [1, 2])
def test_a_slope_listed_before_near_copies_is_the_exact_one_though_it_has_no_se(script, name, pairs):
    """Solving for it goes through the copies' slopes, so rounding what sets the copies apart puts it many of its exact
    standard errors off; so does, with two pairs, the square of the rounding that one exact product leaves."""
    for seed in range(12):
        design = beside_copies(seed, pairs)
        frame, regressors = framed(design)
        exact = Exact(design)
        estimates, k = exact.estimates().astype(float), len(regressors)
        errors = exact.variances("classical").astype(float) ** 0.5
        if name == "script":
            run = script["fit"](frame, "y", regressors, "HC1")
            coefs, model = script["estimate"](run, "x0", "level", [])["coefs"], run.model
        else:
            model = fit(frame, spec(regressors, "HC1"), small_sample=False).model
            result = estimate(frame, spec(regressors, "HC1"), focus="x0", small_sample=False, recipes=[], columns={})
            coefs = result["coefs"]
        assert all("unavailable" in coef for coef in coefs)
        off = np.array([coef["estimate"] for coef in coefs[1:]]) - estimates[:k]
        assert (np.abs(off) <= TOLERANCE * errors[:k]).all(), (seed, off / errors[:k])
        sums, ses, *_ = (script["combined"] if name == "script" else combined)(
            model._replace(se="classical"), design.restrictions[k:]
        )
        assert (np.abs(sums - estimates[k:]) <= TOLERANCE * errors[k:]).all(), (seed, sums, estimates[k:])
        assert ses == pytest.approx(errors[k:], rel=TOLERANCE)


@pytest.mark.parametrize("name", ["engine", "script"])
def test_a_slope_of_exactly_zero_listed_before_near_copies_is_given_as_zero(script, name):
    """Each row twice, as far above what the copies alone give it as below."""
    regressors = ["x0", "x1", "x2"]
    for seed in range(12):
        z, b, gap = np.round(np.random.default_rng(seed).normal(size=(3, 50)) * 1024) / 1024
        errors = np.random.default_rng(seed).integers(1, 8, 50) * 0.25
        x, fitted = np.column_stack([z, z + b, z + b + 2.0**-38 * gap]), z + b + 1024 * gap
        frame = pd.DataFrame(np.tile(x, (2, 1)), columns=regressors)
        frame["y"] = np.concatenate([fitted + errors, fitted - errors])
        if name == "script":
            result = script["estimate"](script["fit"](frame, "y", regressors, "HC1"), "x0", "level", [])
        else:
            result = estimate(frame, spec(regressors, "HC1"), focus="x0", small_sample=False, recipes=[], columns={})
        assert result["coefs"][1]["estimate"] == 0


def test_r_squared_on_a_million_rows_of_a_raw_years_cubic_is_the_exact_one():
    """Where the fit is settled its new basis comes from blocks of rows, as the first does: one QR of a million rows
    leaves R-squared ten thousand times further off."""
    rng = np.random.default_rng(1)
    n = 1_000_000
    since = rng.integers(0, 4, n)
    whole = np.round(1024 * (3 + 0.4 * since + rng.normal(size=n))).astype(np.int64)
    powers = [np.array([1, year, year**2, year**3], dtype=object) for year in range(2015, 2019)]
    xx = sum(int((since == i).sum()) * np.outer(v, v) for i, v in enumerate(powers))
    xy = sum(int(whole[since == i].sum()) * v for i, v in enumerate(powers))
    yy = int(whole @ whole)
    r2 = 1 - (yy - _solve(xx, xy[:, None])[1][:, 0] @ xy) / (yy - Fraction(int(whole.sum()) ** 2, n))
    year = 2015.0 + since
    y = whole / 1024
    fit = settled(ols(y, np.column_stack([np.ones(n), year, year**2, year**3]), "classical", None), y)
    assert abs(Fraction(fit.r2) - r2) < Fraction(1, 10**14) * r2


def test_the_exact_product_holds_a_block_of_rows_as_python_numbers_at_a_time():
    """All the rows at once take seven times the memory of the regressors and the basis, and a million rows of 36 terms
    run Pyodide out of it."""
    x = np.random.default_rng(0).normal(size=(60_000, 10))
    basis, triangle = np.linalg.qr(x)
    tracemalloc.start()
    missed(x, basis, triangle)
    peak = tracemalloc.get_traced_memory()[1]
    tracemalloc.stop()
    assert peak < 2 * (x.nbytes + basis.nbytes)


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


@pytest.mark.parametrize("name", ["engine", "script"])
def test_breusch_pagan_and_white_inside_the_envelope_are_the_exact_ones(judged, script, name):
    wrong, seen = [], {1: 0, 2: 0}
    for case in judged:
        if case.design.difficulty >= ENVELOPE:
            continue
        adds, white = case.exact.white()
        seen[adds] += 1
        answers = [answer(name, test, case.design, script, se="HC1") for test in (PAGAN[name], "white")]
        exacts = [(case.exact.breusch_pagan(), case.exact.k - 1), (white, adds)]
        for (found, why), (exact, df) in zip(answers, exacts, strict=True):
            good = found and found["df"] == [df] and abs(found["statistic"] - exact) <= TOLERANCE * max(exact, 1)
            if not (good and found["p"] == pytest.approx(stats.chi2.sf(float(exact), df), rel=1e-3)):
                wrong.append((case.design.family, found or why, float(exact), df, case.design.difficulty))
    assert min(seen.values()) > 10
    assert not wrong, (len(wrong), wrong[:3])


# Breusch-Pagan's and White's statistics are given whenever Exact.squares_difficulty is below this: with normal errors,
# whenever the outcome's level is under 1e8 residual SDs on 100,000 rows, or 1e9 on 1,000.
SQUARES_ENVELOPE = 4e10
UNSURE_SQUARES = (
    "This test asks whether the squared residuals are larger in some rows than in others in step with the model. Here "
    "rounding leaves it unsure how much they vary, if at all, as when the outcome's level is many orders of magnitude "
    "above the size of the residuals, the model fits the outcome almost exactly beside regressors that are almost an "
    "exact combination of others, or the residuals are almost all the same size. The statistic would be a guess."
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
def test_squared_residuals_that_vary_by_a_hundred_thousandth_beside_a_raw_years_cubic_give_the_exact_statistic(
    script, name
):
    """Residuals of 200.000 in the first two of four years and 200.001 in the others."""
    year = np.arange(1000) // 2 % 4
    whole = 5_000_000.0 + 300_000 * year + (200_000 + (year > 1)) * np.tile([1, -1], 500)
    x = np.column_stack([(2010.0 + year) ** power for power in (1, 2, 3)])
    design = Design("years", whole / 1000, x, year, np.eye(1, 4, k=1), np.zeros(1), 1.0)
    assert Exact(design._replace(y=whole)).breusch_pagan() == 1000
    assert lm_statistics(name, design, script)[0] == pytest.approx(1000, rel=TOLERANCE)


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


@pytest.fixture(scope="module")
def whites(judged) -> list[White]:
    cases = []
    for design, exact in [*judged, *(Judged(d, Exact(d)) for d in fitted_designs(EACH))]:
        cases.append(White(design, exact, design.condition * max(design.spread, exact.white_spread())))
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
    """Inside the envelope White's test is given."""
    wrong, seen = [], {"1 df": 0, "2 df": 0, "refused": 0}
    for case in whites:
        found, _ = answer(name, "white", case.design, script)
        if found is None:
            seen["refused"] += 1
            if case.difficulty < ENVELOPE:
                wrong.append((case.design.family, "refused", case.difficulty))
            continue
        adds, exact = case.exact.white()
        exact = float(exact or 0)
        seen[f"{adds} df"] += 1
        good = found["df"] == [adds] and abs(found["statistic"] - exact) <= TOLERANCE * max(exact, 1)
        if not (good and found["p"] == pytest.approx(stats.chi2.sf(exact, adds), rel=1e-3)):
            wrong.append((case.design.family, found["statistic"], found["df"], exact, adds, case.difficulty))
    assert min(seen.values()) > 10, seen
    assert not wrong, (len(wrong), wrong[:3])


@pytest.mark.parametrize("name", ["engine", "script"])
def test_white_on_exactly_two_fitted_values_has_one_degree_of_freedom(whites, script, name):
    """Whether the regressors' few distinct rows show it by their count or only the exact fit on them does."""
    two = [case for case in whites if case.exact.white()[0] == 1 and case.difficulty < 50 * ENVELOPE]
    counted = [len(np.unique(case.design.x, axis=0)) == 2 for case in two]
    assert min(sum(counted), len(two) - sum(counted)) > EACH
    answers = [answer(name, "white", case.design, script)[0] for case in two]
    assert [found and found["df"] for found in answers] == [[1]] * len(two)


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
            # A model whose powers both add something can still leave its F to rounding (test_wald.py).
            good = said in ("unsure", None) or said == {0: "neither", 1: "only one"}.get(adds)
            if adds < 2 and case.difficulty < ENVELOPE:
                # That a power adds nothing is said by exact arithmetic alone, on few distinct rows.
                many_valued = (~np.isin(case.design.x, (0, 1))).any(axis=0).sum()
                few = len(np.unique(case.design.x, axis=0)) <= CELLS and many_valued <= TERMS
                good = said == (("neither", "only one")[adds] if few else "unsure")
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
    "one": "RESET adds the square and cube of the fitted values to the model and tests the two together. Here at most "
    "one of them adds anything new, as when the fitted values take too few different values for both, and rounding "
    "leaves it unsure whether that one does.",
}
ALL_THE_SAME = (
    "White's test asks whether the squared residuals change with the fitted values and their square. Here the fitted "
    "values are all the same, so there is nothing for them to change with. That isn't a fault in the model."
)


# Beside any level, White's test keeps its degrees of freedom while the level over the fitted values' SD, over the
# share of their length their square adds, is below this.
LEVEL_ENVELOPE = 8e8


@pytest.mark.parametrize("name", ["engine", "script"])
def test_the_rounding_of_a_decimal_outcomes_level_is_never_read_as_fitted_values_that_vary(script, name):
    """Nor as a square that adds something to two of them, or as powers that add something to RESET's dummies. And
    nothing but exact arithmetic is evidence that nothing varies or adds anything."""
    wrong, seen = [], {"given": 0, "unsure whether the square": 0, "unsure how much": 0, "all the same": 0}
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
            good = distinct > 2 and (adds == 1 or varied > LEVEL_ENVELOPE)
        elif why == ALL_THE_SAME:
            good = adds == 0 and Exact(design).white()[0] == 0
        elif why == UNSURE["fitted"]:
            good = adds == 0 or design.spread > LEVEL_ENVELOPE
        else:
            good = adds > 0 and why == UNSURE_SQUARES
        reset, why = answer(name, "reset", design, script)
        # Exact arithmetic is on the doubles that hold the outcome, which can differ where its decimals tie.
        added = Exact(design).reset()[0] if distinct <= CELLS else 2
        good &= reset is None and ("neither adds" in why if added == 0 else why == UNSURE[("one", "reset")[added - 1]])
        if not good:
            wrong.append((design.family, len(whole), found, why, adds, statistic, design.spread))
    assert min(seen.values()) > 10, seen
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
@pytest.mark.parametrize("slope", [0.3, 0.02])
def test_white_on_four_raw_years_is_the_exact_one_however_little_they_explain(script, name, slope):
    """Their square adds a second degree of freedom: without it the statistic is 18.9, not 43.7."""
    design = few_years(slope)
    adds, exact = Exact(design).white()
    found, why = answer(name, "white", design, script)
    assert found, why
    assert (found["df"], adds) == ([2], 2) and found["statistic"] == pytest.approx(float(exact), rel=TOLERANCE)


def dummy_beside_years(
    rows: int, years: int, effect: float, wider: float = 0.05, first: int = 2010, spread: float = 0.25
) -> Design:
    """A dummy beside that many raw years with their square and cube, the years' effect this share of the dummy's. Each
    row has a twin with the opposite error, so the fit is the one built in, but for the last digits of an error no
    double holds. The errors are wider where the year is late and the dummy 1, or early and 0, so White's statistic
    rests on the square."""
    rng, half = np.random.default_rng(1), rows // 2
    middle = np.arange(half) % years - (years - 1) / 2
    d = (rng.random(half) < 0.5) * 1.0
    errors = rng.integers(1, 8, half) * spread * (1 + wider * (middle * (2 * d - 1) > 0))
    fitted, year = d + effect * middle, middle + first + (years - 1) / 2
    x = np.tile(np.column_stack([d, year, year**2, year**3]), (2, 1))
    y = np.concatenate([fitted + errors, fitted - errors])
    return Design("years", y, x, np.arange(rows) % half, np.eye(4, 5, k=1), np.zeros(4), 1.0)


@pytest.mark.parametrize("name", ["engine", "script"])
@pytest.mark.parametrize("effect", [3e-5, 3e-8])
def test_white_on_100_000_rows_beside_four_raw_years_keeps_a_square_that_adds_a_ten_millionth(script, name, effect):
    """The square adds a ten-thousandth of the fitted values' length, or a ten-millionth, and the fit has had its own
    rounding taken out. Read as adding nothing, it left 5.9 on 1 degree of freedom in place of 172.7 on 2."""
    design = dummy_beside_years(100_000, 4, effect)
    adds, exact = Exact(design).white()
    found, why = answer(name, "white", design, script)
    assert found, why
    assert (found["df"], adds) == ([2], 2) and found["statistic"] == pytest.approx(float(exact), rel=TOLERANCE)


def dummy_beside_a_copy(rows: int, apart: float | None, effect: float) -> Design:
    """A dummy beside a regressor of four values and its copy this far off, or no copy, the regressor's effect this
    share of the dummy's, with a twin for each row as in dummy_beside_years."""
    rng, half = np.random.default_rng(1), rows // 2
    d = (rng.random(half) < 0.5) * 1.0
    x = np.arange(half) % 4 * 1.0
    errors, fitted = rng.integers(1, 8, half) * 0.25, d + effect * x
    columns = [d, x] if apart is None else [d, x, x + apart * rng.normal(size=half)]
    y, k = np.concatenate([fitted + errors, fitted - errors]), len(columns)
    regressors = np.tile(np.column_stack(columns), (2, 1))
    return Design("copy", y, regressors, np.arange(rows) % half, np.eye(k, k + 1, k=1), np.zeros(k), 1.0)


def white_is_exact(name: str, design: Design, script: dict) -> None:
    adds, exact = Exact(design).white()
    found, why = answer(name, "white", design, script)
    assert found, why
    assert found["df"] == [adds] and found["statistic"] == pytest.approx(float(exact), rel=TOLERANCE)


# Fits that keep their rounding, whose fitted values take eight values where a dummy alone would leave two.
BARELY_MORE_THAN_TWO = [
    dummy_beside_a_copy(10_000, 2.0**-18, 2.0**-24),
    dummy_beside_a_copy(10_000, 2.0**-24, 2.0**-25),
    dummy_beside_years(60, 8, 5e-8),
]


@pytest.mark.parametrize("name", ["engine", "script"])
@pytest.mark.parametrize("design", BARELY_MORE_THAN_TWO)
def test_powers_a_fit_that_keeps_its_rounding_is_unsure_of_are_judged_with_that_rounding_taken_out(
    script, name, design
):
    """The square adds one to four ten-millionths of the fitted values' length, hundreds of times what rounding leaves
    of it and less than the fit's own rounding allows for. Read as adding nothing, it left White's test beside the
    copies on 1 degree of freedom, 1.15 where 8.02 on 2 is exact. The cube adds a part in a hundred million million
    more, which no fit tells from rounding, so RESET is left out as unsure."""
    assert (Exact(design).white()[0], Exact(design).reset()[0]) == (2, 2)
    white_is_exact(name, design, script)
    assert answer(name, "reset", design, script) == (None, UNSURE["reset"])


# Squares that add something, each too little for a fit to tell from rounding: a millionth of fitted values that are a
# two-millionth of the outcome's length; 2 and 20 parts in a million million beside a condition number of 1 and of 288;
# and two that were read as adding nothing, which left White's test at 5.87 and 5.17 on 1 degree of freedom where 172.68
# and 32.84 on 2 are exact.
TOO_LITTLE_TO_SEE = [
    dummy_beside_years(4_000, 8, 1e-7, spread=2.0**18),
    dummy_beside_a_copy(10_000, None, 4e-13),
    dummy_beside_a_copy(10_000, 2.0**-7, 4.5e-12),
    dummy_beside_years(100_000, 4, 3e-13),
    dummy_beside_years(124, 4, 1e-14, first=20100),
]
# Fitted values of exactly two values on more distinct rows than two: on 8 or 16, beside raw years, and on 5,000, beside
# a near copy.
TWO_ON_FEW_ROWS = [
    dummy_beside_years(60, 8, 0, wider=1 / 16, spread=1),
    dummy_beside_years(400, 8, 0, wider=1 / 16, spread=2.0**16),
    dummy_beside_years(100_000, 4, 0, wider=1 / 16),
]
TWO_ON_MANY_ROWS = [dummy_beside_a_copy(10_000, 2.0**-18, 0), dummy_beside_a_copy(10_000, 2.0**-24, 0)]


@pytest.mark.parametrize("name", ["engine", "script"])
@pytest.mark.parametrize(
    ("design", "adds"), [*((d, 2) for d in TOO_LITTLE_TO_SEE), *((d, 1) for d in TWO_ON_MANY_ROWS)]
)
def test_a_square_no_fit_tells_from_rounding_is_unsure_whether_it_adds_a_little_or_nothing(script, name, design, adds):
    """Only exact arithmetic says that a power adds nothing, and on many distinct rows it isn't done. A fit can't: what
    a real square adds can be less than rounding shows, so White's test is left out, never given on 1 degree of freedom,
    and so is RESET."""
    assert Exact(design).white()[0] == adds
    assert answer(name, "white", design, script) == (None, UNSURE["white"])
    assert answer(name, "reset", design, script) == (None, UNSURE["reset"])


def test_white_never_fails_on_a_square_it_is_unsure_of():
    frame, regressors = framed(TWO_ON_MANY_ROWS[0])
    with pytest.raises((EngineError, TypeError)) as raised:
        diagnostic_test(frame, spec(regressors, "classical"), "white", small_sample=False)
    assert raised.type is EngineError


@pytest.mark.parametrize("name", ["engine", "script"])
@pytest.mark.parametrize("design", TWO_ON_FEW_ROWS)
def test_exactly_two_fitted_values_on_few_distinct_rows_have_one_degree_of_freedom_however_noisy(script, name, design):
    """The exact fit on those rows shows it beside raw years and an outcome 60,000 times as wide as they are apart."""
    assert Exact(design).white()[0] == 1
    white_is_exact(name, design, script)
    assert "neither adds anything new" in answer(name, "reset", design, script)[1]


def cells(x: list[list[float]], outcomes: list[list[float]]) -> Design:
    """A row for each outcome of each row of x."""
    counts = [len(values) for values in outcomes]
    x, y = np.repeat(np.array(x, dtype=float), counts, axis=0), np.concatenate(outcomes).astype(float)
    k = x.shape[1]
    return Design("cells", y, x, np.arange(len(y)), np.eye(k, k + 1, k=1), np.zeros(k), 1.0)


def successes(rows: int, *counts: int) -> list[list[float]]:
    return [[1.0] * count + [0.0] * (rows - count) for count in counts]


ARMS = [[0, 0], [1, 0], [0, 1]]
FACTORIAL = [[0, 0], [1, 0], [0, 1], [1, 1]]
# Group means that tie by chance, as 0/1 and count outcomes have: each design, and how many powers of its fitted values
# White's test has and how many RESET adds.
TIES = {
    "three arms, two alike": (cells(ARMS, successes(50, 20, 25, 25)), 1, 0),
    "three arms, two alike further out": (cells(ARMS, successes(50, 30, 50, 50)), 1, 0),
    "two of three groups at 100 percent": (cells(ARMS, successes(20, 13, 20, 20)), 1, 0),
    "a factorial, one factor of no effect": (cells(FACTORIAL, successes(25, 10, 15, 10, 15)), 1, 0),
    "a factorial, two equal effects": (cells(FACTORIAL, successes(25, 5, 10, 10, 16)), 2, 1),
    "counts": (cells(ARMS, [[0, 1, 2, 0, 3], [1, 1, 0, 2, 0, 2], [4, 0, 0, 1, 0]]), 1, 0),
}


@pytest.mark.parametrize("name", ["engine", "script"])
@pytest.mark.parametrize("tie", TIES)
def test_group_means_that_tie_leave_white_one_degree_of_freedom_and_reset_the_powers_exact_arithmetic_counts(
    script, name, tie
):
    design, adds, added = TIES[tie]
    assert (Exact(design).white()[0], Exact(design).reset()[0]) == (adds, added)
    white_is_exact(name, design, script)
    reset, why = answer(name, "reset", design, script)
    assert reset is None and ("neither adds" if added == 0 else "only one of them adds") in why


def test_white_on_three_arms_of_which_two_tie_is_the_statistic_worked_out_by_hand():
    """Squared residuals of 0.36 for 20 of the first 50 rows and 0.16 for the other 30, and 0.25 for the 100 others: n
    times what the arms' two means, 0.24 and 0.25, explain of them."""
    squares = 50 * 100 / 150 * 0.01**2, 20 * 0.36**2 + 30 * 0.16**2 + 100 * 0.25**2 - 150 * (37 / 150) ** 2
    found, why = answer("engine", "white", TIES["three arms, two alike"][0], {})
    assert found, why
    assert (
        found["statistic"] == pytest.approx(150 * squares[0] / squares[1], rel=1e-9) == pytest.approx(1.0345, abs=5e-5)
    )


def tied_designs(each: int) -> Iterator[Design]:
    """Three arms and 2x2 factorials without their interaction, on 0/1 and count outcomes."""
    rng = np.random.default_rng(13)
    for _ in range(each):
        for x in (ARMS, FACTORIAL):
            rates = rng.choice([0.02, 0.03, 0.4, 0.5, 1], len(x))
            sizes = rng.choice([10, 20, 50], len(x)) if rng.random() < 0.3 else [rng.choice([10, 20, 50])] * len(x)
            yield cells(x, [(rng.random(size) < rate) * 1.0 for size, rate in zip(sizes, rates, strict=True)])
            yield cells(x, [rng.poisson(rate, size) for size, rate in zip(sizes, np.sort(rates), strict=True)])


@pytest.mark.parametrize("name", ["engine", "script"])
def test_white_and_reset_on_three_arms_or_a_factorial_are_never_unsure_and_always_the_exact_ones(script, name):
    wrong, seen = [], {0: 0, 1: 0, 2: 0}
    for design in tied_designs(100):
        exact = Exact(design)
        # The engine refuses an outcome that never varies, and one the model fits exactly.
        if not np.ptp(design.y) or exact.r2() == 1:
            continue
        adds, statistic = exact.white()
        seen[adds] += 1
        found, why = answer(name, "white", design, script)
        if adds == 0:
            good = why == ALL_THE_SAME
        else:
            # The squared residuals never vary where each cell's outcome does as much as every other's.
            good = found and found["df"] == [adds]
            good = good and abs(found["statistic"] - (statistic or 0)) <= TOLERANCE * max(statistic or 0, 1)
        (added, _), (reset, why) = exact.reset(), answer(name, "reset", design, script)
        if not (good and reset is None and ("neither adds", "only one of them adds")[added] in why):
            wrong.append((design.y.tolist(), found, why, adds, statistic, added))
    assert min(seen[1], seen[2]) > 40, seen
    assert not wrong, (len(wrong), wrong[:3])


@pytest.mark.parametrize("name", ["engine", "script"])
def test_means_of_decimals_tie_where_the_doubles_that_hold_them_do(script, name):
    """0.1, 0.2 and 0.3 have one sum in any order, which rounding makes two of. 0.1 and 0.2 have the sum of 0.3 and 0 in
    decimals, and one a last digit larger as doubles, which a fit can't see. And 1e-17 more than 1 is lost in a double,
    where the exact sum keeps it."""
    first = [0.7, 0.9, 0.8, 1.5]
    assert 0.1 + 0.2 + 0.3 != 0.3 + 0.2 + 0.1
    tied = cells(ARMS, [first, [0.1, 0.2, 0.3], [0.3, 0.2, 0.1]])
    assert Exact(tied).white()[0] == 1
    white_is_exact(name, tied, script)
    for others in ([0.1, 0.2], [0.3, 0.0]), ([1.0, 1e-17], [1.0, 0.0]):
        apart = cells(ARMS, [first, *others])
        assert Exact(apart).white()[0] == 2
        assert answer(name, "white", apart, script) == (None, UNSURE["white"])


@pytest.mark.parametrize("name", ["engine", "script"])
def test_reset_says_at_most_one_power_adds_something_where_exact_arithmetic_rules_the_other_out(script, name):
    """Four cells and three terms leave room for one power. Means of tenths that tie in decimals but not in doubles make
    it add a last digit, which no fit sees."""
    rng = np.random.default_rng(5)
    seen = {"neither adds": 0, "only one of them adds": 0, "at most one of them adds": 0}
    for _ in range(100):
        design = cells(FACTORIAL, (rng.integers(0, 4, (4, 10)) / 10).tolist())
        reset, why = answer(name, "reset", design, script)
        said = next((words for words in seen if words in why), None)
        assert reset is None and said, why
        seen[said] += 1
        assert Exact(design).reset()[0] == (said != "neither adds")
        assert said != "at most one of them adds" or why == UNSURE["one"]
    assert min(seen["only one of them adds"], seen["at most one of them adds"]) > 3, seen
    x = np.arange(60) % 3
    three_values = cells(
        [[0], [1], [2]], [1e12 + (x + np.random.default_rng(1).normal(size=60))[x == v] for v in range(3)]
    )
    assert answer(name, "reset", three_values, script) == (None, UNSURE["one"])


def exact_fits(name: str, script: dict, monkeypatch) -> list[tuple[int, int]]:
    """The rows and terms of each exact fit made from here on."""
    calls = []
    names = script["white_regressors"].__globals__ if name == "script" else vars(added_terms)
    exactly_added = names["exactly_added"]
    monkeypatch.setitem(names, "exactly_added", lambda *given: calls.append(given[0].shape) or exactly_added(*given))
    return calls


@pytest.mark.parametrize("name", ["engine", "script"])
def test_the_exact_fit_is_made_only_for_powers_that_are_unsure_on_at_most_100_distinct_rows(script, name, monkeypatch):
    """It takes seconds on many. A dummy beside a regressor of exactly no effect leaves the square unsure, and one of
    a real effect leaves nothing unsure."""

    def ramp(distinct: int, effect: float) -> Design:
        x = np.arange(distinct)
        errors = 1 + x % 3
        fitted = x % 2 + effect * (x // 2)
        return cells(np.column_stack([x % 2, x // 2]), np.column_stack([fitted - errors, fitted + errors]).tolist())

    calls = exact_fits(name, script, monkeypatch)
    white_is_exact(name, ramp(100, 0), script)
    assert calls == [(200, 3)]
    assert Exact(ramp(101, 0)).white()[0] == 1
    assert answer(name, "white", ramp(101, 0), script) == (None, UNSURE["white"])
    white_is_exact(name, ramp(100, 0.25), script)
    assert calls == [(200, 3)]


@pytest.mark.parametrize("name", ["engine", "script"])
def test_the_exact_fit_is_never_made_for_a_power_the_count_of_the_rows_rules_out(script, name, monkeypatch):
    """The square on one dummy's two distinct rows, and both powers on three arms' three."""
    calls = exact_fits(name, script, monkeypatch)
    white_is_exact(name, cells([[0], [1]], successes(50, 20, 25)), script)
    assert "neither adds" in answer(name, "reset", TIES["three arms, two alike"][0], script)[1]
    assert calls == []


@pytest.mark.parametrize("name", ["engine", "script"])
def test_the_exact_fit_is_made_only_beside_at_most_25_terms_that_are_not_0_or_1(script, name, monkeypatch):
    """The digits of such terms are what it costs. A dummy of a real effect beside a category of exactly none, whose
    columns are 0/1 or 0/2, which is no dummy."""

    def beside_groups(twos: int, others: int) -> Design:
        groups = 1 + twos + others
        d, group = np.tile([0, 1], groups), np.arange(groups).repeat(2)
        x = np.column_stack([d, (group[:, None] == np.arange(1, groups)) * np.repeat([2.0, 1.0], [twos, others])])
        errors = 1 + group % 3
        return cells(x, np.column_stack([d - errors, d + errors]).tolist())

    calls = exact_fits(name, script, monkeypatch)
    white_is_exact(name, beside_groups(25, 5), script)
    white_is_exact(name, beside_groups(0, 45), script)
    assert calls == [(124, 32), (184, 47)]
    assert Exact(beside_groups(26, 0)).white()[0] == 1
    assert answer(name, "white", beside_groups(26, 0), script) == (None, UNSURE["white"])
    assert answer(name, "reset", beside_groups(26, 0), script) == (None, UNSURE["reset"])
    assert len(calls) == 2


@pytest.fixture(scope="module")
def rare() -> list[Judged]:
    """One category of 41 to 100 groups, whose 0/1 outcome is 1 in about one row of 100."""
    cases = []
    for groups, rows in ((41, 10), (41, 30), (50, 10), (50, 20), (60, 20), (77, 5), (100, 5)):
        counts = np.random.default_rng([1, groups]).binomial(rows, 0.01, groups)
        design = cells((np.arange(groups)[:, None] == np.arange(1, groups)) * 1.0, successes(rows, *counts))
        cases.append(Judged(design, Exact(design)))
    return cases


@pytest.mark.parametrize("name", ["engine", "script"])
def test_one_category_of_up_to_100_groups_with_a_rare_outcome_keeps_whites_exact_answer(rare, script, name):
    """The groups' means often take only two values, and are never unsure. RESET's powers add nothing to the dummies."""
    seen = {1: 0, 2: 0}
    for design, exact in rare:
        adds, statistic = exact.white()
        seen[adds] += 1
        found, why = answer(name, "white", design, script)
        assert found, why
        assert found["df"] == [adds] and found["statistic"] == pytest.approx(float(statistic), rel=TOLERANCE)
        assert exact.reset()[0] == 0
        reset, why = answer(name, "reset", design, script)
        assert reset is None and "neither adds anything new" in why
    fifty_by_ten = rare[2].exact
    assert fifty_by_ten.white()[0] == 1 and min(seen.values()) > 1, seen


def test_the_exact_count_is_the_same_in_any_order_of_the_columns():
    """Dummies, a 0/2 column and regressors of many digits, the constant anywhere among them."""
    rng, seen = np.random.default_rng(14), set()
    for number in range(40):
        distinct, dummies = rng.integers(9, 14), rng.integers(1, 4)
        x = np.column_stack(
            [rng.random((distinct, dummies)) < 0.5, 2 * (rng.random(distinct) < 0.5), rng.normal(size=(distinct, 2))]
        )
        middle = [x[:, 0], np.zeros(distinct), x[:, -1], x[:, 0] + x[:, -3]][number % 4]
        design = cells(x, np.column_stack([middle - 1, middle + 1]).tolist())
        columns = np.column_stack([np.ones(len(design.y)), design.x])
        if np.linalg.matrix_rank(columns) < columns.shape[1]:
            continue
        exact = Exact(design)
        counts = exact.white()[0], exact.reset()[0]
        seen.add(counts)
        for _ in range(4):
            shuffled = columns[:, rng.permutation(columns.shape[1])]
            found = [
                added_terms.exactly_added(shuffled, design.y, *powers) for powers in (([1, 2], True), ([2, 3], False))
            ]
            assert found == list(counts)
    assert len(seen) > 3, seen


def test_regressors_that_are_exactly_collinear_leave_white_and_reset_unsure():
    """Their exact fit isn't one fit, so it says nothing of the powers, even where the outcome's means take two values
    or one. The engine refuses such a model before this."""
    x = np.arange(60) % 6 * 1.0
    noise = np.random.default_rng(1).normal(size=60)
    errors = 1.0 + np.arange(60) // 6 % 2 * -2
    for y in (x + noise, (x == 5) + errors, errors):
        fit = ols(y, np.column_stack([np.ones(60), x == 5, 3 * (x == 5), x]), "classical", None)
        assert white_regressors(fit, y)[1] in (UNSURE["fitted"], UNSURE["white"])
        assert with_powers(fit, y)[1] == UNSURE["reset"]


@pytest.mark.parametrize("name", ["engine", "script"])
@pytest.mark.parametrize("arms", [2, 3])
def test_group_means_that_are_all_the_same_leave_white_nothing_to_run_on_and_it_says_so(script, name, arms):
    design = cells([arm[: arms - 1] for arm in ARMS[:arms]], successes(50, *[20] * arms))
    assert Exact(design).white()[0] == 0
    assert answer(name, "white", design, script) == (None, ALL_THE_SAME)
    assert "neither adds anything new" in answer(name, "reset", design, script)[1]


@pytest.mark.parametrize("name", ["engine", "script"])
def test_reset_never_blames_too_few_fitted_values_for_a_square_the_model_already_holds(script, name):
    """A regressor and its square over six values, whose means lie on a line: the fitted values take six, the model
    holds their square, and only their cube is new."""
    x = np.arange(6.0)
    design = cells(np.column_stack([x, x**2]), [[v - 1, v + 1, v - 2, v + 2] for v in x])
    assert (len(set(Exact(design).fitted())), Exact(design).reset()[0]) == (6, 1)
    reset, why = answer(name, "reset", design, script)
    assert reset is None and "only one of them adds anything new, as when the fitted values" in why


def years_that_explain_little(rows: int, years: int, seed: int = 1) -> Design:
    """A raw year with its square and cube over a few years, which explain a few thousandths of the outcome."""
    rng = np.random.default_rng(seed)
    year = rng.integers(2010, 2010 + years, rows).astype(float)
    middle = (year - year.mean()) / year.std()
    y = np.round((5 + 0.05 * middle - 0.05 * middle**2 / 3 + rng.normal(size=rows) * (1 + 0.1 * middle)) * 1024) / 1024
    x = np.column_stack([year, year**2, year**3])
    return Design("years", y, x, np.arange(rows), np.eye(3, 4, k=1), np.zeros(3), 1.0)


@pytest.mark.parametrize("name", ["engine", "script"])
@pytest.mark.parametrize(("rows", "years"), [(2_000, 5), (2_000, 6), (50_000, 7)])
def test_white_beside_a_raw_years_cubic_over_more_than_four_years_that_explains_little_is_the_exact_one(
    script, name, rows, years
):
    """Over four years the fit's rounding is taken out for every number. Over more it is left in, and for it the
    square of the fitted values, a small share of a noisy outcome, was unsure."""
    white_is_exact(name, years_that_explain_little(rows, years), script)


@pytest.mark.parametrize("name", ["engine", "script"])
@pytest.mark.parametrize(("rows", "years"), [(20_000, 7), (100_000, 8)])
def test_reset_beside_a_raw_years_cubic_over_more_than_four_years_that_explains_little_is_the_exact_one(
    script, name, rows, years
):
    design = years_that_explain_little(rows, years)
    adds, exact = Exact(design).reset()
    found, why = answer(name, "reset", design, script)
    assert found, why
    assert adds == 2 and abs(found["classical"]["statistic"] - exact) <= TOLERANCE * max(exact, 1)


@pytest.mark.parametrize("name", ["engine", "script"])
def test_white_beside_years_in_the_20_000s_is_given_only_clear_of_what_the_exact_products_can_leave(script, name):
    """Their cubic has 100 times the condition number of years in the 2,000s. Each exact product can leave what was
    there times the share it took out, so a square that adds a ten-millionth of the fitted values' length is given
    and one that adds a few billionths is left out as unsure."""
    for effect in (3e-5, 3e-7, 3e-8):
        white_is_exact(name, dummy_beside_years(400, 4, effect, wider=1, first=20100), script)
    design = dummy_beside_years(400, 4, 1e-9, wider=1, first=20100)
    assert Exact(design).white()[0] == 2
    assert answer(name, "white", design, script) == (None, UNSURE["white"])


@pytest.mark.parametrize("name", ["engine", "script"])
def test_reset_beside_years_in_the_20_000s_is_unsure_of_a_cube_its_f_needs_clearer_of_rounding(script, name):
    """Each row has a twin with the opposite error, so the exact F is next to 0."""
    adds, exact = Exact(dummy_beside_years(400, 4, 3e-5, wider=1, first=20100)).reset()
    found, why = answer(name, "reset", dummy_beside_years(400, 4, 3e-5, wider=1, first=20100), script)
    assert found, why
    assert adds == 2 and found["statistic"] == pytest.approx(exact, abs=TOLERANCE)
    design = dummy_beside_years(400, 4, 1e-5, wider=1, first=20100)
    assert Exact(design).reset()[0] == 2
    assert answer(name, "reset", design, script) == (None, UNSURE["reset"])


def noisy_years(start: float) -> Design:
    """300,000 rows of a dummy beside four years counted from start, with their square and cube, and an error whose
    spread changes with both."""
    rng = np.random.default_rng(10)
    step = rng.integers(0, 4, 300_000) * 1.0
    d = (rng.random(300_000) < 0.5) * 1.0
    y = np.round((d + (1.2 + 0.1 * step * (2 * d - 1)) * rng.normal(size=300_000)) * 1024) / 1024
    x = np.column_stack([d, *((start + step) ** power for power in (1, 2, 3))])
    return Design("years", y, x, np.arange(300_000), np.eye(4, 5, k=1), np.zeros(4), 1.0)


@pytest.mark.parametrize("name", ["engine", "script"])
def test_reset_on_300_000_rows_beside_four_raw_years_is_the_exact_one_as_it_is_with_the_years_centered(script, name):
    """Both powers add something, the cube two ten-thousandths of its length, and the F is 0.9."""
    adds, exact = Exact(noisy_years(2010)).reset()
    assert adds == 2
    for start in (2010, -1.5):
        found, why = answer(name, "reset", noisy_years(start), script)
        assert found, why
        assert found["statistic"] == pytest.approx(exact, rel=1e-10)


@pytest.mark.parametrize("name", ["engine", "script"])
@pytest.mark.parametrize("se", ["classical", "HC1", "HC3", "cluster"])
def test_reset_beside_a_near_copy_is_the_exact_one_under_every_se_type(script, name, se):
    rng = np.random.default_rng(5)
    x, gap, noise = np.round(rng.normal(size=(3, 100)) * 1024) / 1024
    y, x = np.round((x + 0.2 * x**2 + noise) * 1024) / 1024, np.column_stack([x, x + 2.0**-36 * gap])
    design = Design("copy", y, x, np.arange(100) // 4, np.eye(2, 3, k=1), np.zeros(2), 1.0)
    # The powers of the exact fitted values, about their mean and over the largest, to a double's last digit.
    exact = Exact(design)
    fitted = exact.n * exact.fitted() - int(exact.fitted().sum())
    z = np.array([float(Fraction(int(v), int(max(abs(fitted))))) for v in fitted])
    both = design._replace(x=np.column_stack([x, z**2, z**3]), restrictions=np.eye(2, 5, k=3))
    found, why = answer(name, "reset", design, script, se)
    assert found, why
    assert found["statistic"] == pytest.approx(Exact(both).f(se), rel=TOLERANCE)


def closest_copies(rows: int, apart: float, noise: float, seed: int = 5) -> Design:
    """A regressor, one it moves with and a copy of the first this far off, and an error that varies with it."""
    rng = np.random.default_rng(seed)
    x, own, gap, error = np.round(rng.normal(size=(4, rows)) * 1024) / 1024
    y = x + noise * error * (1 + 0.5 * (x > 0))
    k = 3
    return Design(
        "copy",
        y,
        np.column_stack([x + own, x, x + apart * gap]),
        np.arange(rows),
        np.eye(k, k + 1, k=1),
        np.zeros(k),
        1.0,
    )


@pytest.mark.parametrize("name", ["engine", "script"])
@pytest.mark.parametrize("rows", [12, 200, 20_000])
@pytest.mark.parametrize("apart", [2.0**-20, 2.0**-30, 2.0**-34, 2.0**-38])
def test_breusch_pagan_and_white_beside_the_closest_copies_are_the_exact_ones(script, name, rows, apart):
    for noise in (1, 0.01):
        design = closest_copies(rows, apart, noise)
        white_is_exact(name, design, script)
        found, why = answer(name, PAGAN[name], design, script)
        assert found, why
        exact = float(Exact(design).breusch_pagan())
        assert found["df"] == [3] and found["statistic"] == pytest.approx(exact, rel=TOLERANCE)


@pytest.mark.parametrize("name", ["engine", "script"])
def test_a_model_that_leaves_almost_nothing_beside_the_closest_copies_leaves_the_squared_residuals_unsure(script, name):
    design = closest_copies(200, 2.0**-39, 3e-6)
    assert lm_statistics(name, design, script) == [None, None]


@pytest.mark.parametrize("name", ["engine", "script"])
def test_fitted_values_that_barely_vary_beside_a_near_copy_are_never_said_to_be_all_the_same(script, name):
    """Each row's outcome is as far above its fitted value as the next's is below, so RESET's exact F is 0. The exact
    products leave White's test and Breusch-Pagan the numbers they have in exact arithmetic."""
    rng = np.random.default_rng(5)
    x = np.repeat(rng.normal(size=10_000), 2)
    y = 0.003 * x + rng.integers(1, 8, 10_000).repeat(2) * np.tile([0.25, -0.25], 10_000)
    x = np.column_stack([x, x + 1e-10 * rng.normal(size=10_000).repeat(2)])
    design = Design("copy", y, x, np.arange(20_000), np.eye(2, 3, k=1), np.zeros(2), 1.0)
    white_is_exact(name, design, script)
    assert answer(name, "reset", design, script)[0]["statistic"] == pytest.approx(0, abs=1e-20)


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
