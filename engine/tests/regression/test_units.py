"""Every statistic is the same whatever units the outcome and the regressors are in, from 1e-300 to 1e300. A power of
two changes no digit of a double, so a design moved by one keeps its numbers; in decimal units, exact arithmetic
judges."""

from fractions import Fraction
from itertools import islice
from typing import Any

import numpy as np
import pandas as pd
import pytest
from exact import SE_TYPES, Design, Exact, _collinear, _events, _leverage, _scales, _years, framed
from test_fit import PAGAN, answer, engine_answer, first_restriction, reference, spec
from test_wald import TOLERANCE

from ceteris_engine import EngineError
from ceteris_engine.regression.diagnose import diagnose
from ceteris_engine.regression.estimate import estimate
from ceteris_engine.regression.inference import raised
from ceteris_engine.regression.reading import mde_form
from ceteris_engine.regression.refine import helper, restriction_test
from ceteris_engine.terms import build_terms

TESTS = ("reset", "breuschPagan", "white", "jarqueBera")
SCRIPT_TESTS = dict(zip(TESTS, ("reset", "breusch_pagan", "white", "normality"), strict=True))


def few(each: int) -> list[Design]:
    """Designs of ordinary regressors, near copies, raw years, dummies and rows far out, whose first slope is tested."""
    found = []
    for number, family in enumerate([_scales, _collinear, _years, _events, _leverage]):
        rng = np.random.default_rng([20, number])
        drawn = (family(rng) for _ in range(200))
        sound = (d for d in drawn if d.difficulty < 1e7 and max(Exact(d).leverage()) < 1 - 1e-6)
        for d in islice(sound, each):
            # Near 1, so that moving them takes none out of a double's range.
            x = d.x / 2.0 ** np.round(np.log2(np.abs(d.x).max(axis=0)))
            found.append(d._replace(x=x, restrictions=np.eye(x.shape[1] + 1)[1:2], values=np.zeros(1)))
    return [*found, raw_years(), all_negative()]


def raw_years() -> Design:
    """A raw year's cubic over four years, near 1, whose fit takes an exact product to clear of rounding."""
    d, error = np.random.default_rng(9).normal(size=(2, 60))
    years = np.column_stack([(d > 0) * 1.0, *((2010 + np.arange(60) % 4) ** power * 1.0 for power in (1, 2, 3))])
    x = years / 2.0 ** np.round(np.log2(years.max(axis=0)))
    return Design("raw years", x[:, 0] + error, x, np.arange(60) // 5, np.eye(1, 5, k=1), np.zeros(1), 1.0)


def all_negative() -> Design:
    x, error = np.random.default_rng(8).normal(size=(2, 40))
    x = (-3 - np.abs(x))[:, None]
    return Design("negative", x[:, 0] + error - 9, x, np.arange(40) // 4, np.eye(1, 2, k=1), np.zeros(1), 1.0)


def moved(design: Design, y: int, x: list[int]) -> Design:
    """The outcome times 2**y, and the regressors in turn times 2 to each power in x."""
    powers = np.resize(x, design.x.shape[1])
    return design._replace(y=np.ldexp(design.y, y), x=np.ldexp(design.x, powers))


def answers(name: str, script: dict, design: Design, se: str) -> tuple[dict, dict]:
    if name == "engine":
        return engine_answer(design, se)
    frame, regressors = framed(design)
    run = script["fit"](frame, "y", regressors, se, cluster="firm" if se == "cluster" else None, small_sample=True)
    return (
        script["estimate"](run, "x0", "level", []),
        script["tested"]("linear", script["linear"], run, *first_restriction(design)),
    )


def diagnostics(name: str, script: dict, design: Design, se: str) -> dict:
    names = dict.fromkeys(TESTS) if name == "engine" else SCRIPT_TESTS
    return {test: answer(name, names[test] or test, design, script, se) for test in TESTS}


def numbers(value: Any, at: str = "") -> dict[str, float]:
    """Every number of an answer by its place in it, but for the units counted for its 0/1 terms: in other units a term
    is no longer 0/1."""
    if isinstance(value, dict | list | tuple):
        items = value.items() if isinstance(value, dict) else enumerate(value)
        return {
            k: v for key, item in items if key != "identifyingUnits" for k, v in numbers(item, f"{at}.{key}").items()
        }
    return {at: value} if isinstance(value, int | float) else {}


def in_first_units(result: dict, y: int, x: list[int]) -> dict:
    """An estimate of a moved design, its coefficients taken back to the units it had."""
    slopes = len(result["coefs"]) - 1
    powers = [-y, *(np.resize(x, slopes) - y).tolist()]

    def back(value: Any, power: int) -> Any:
        if isinstance(value, dict):
            return {k: v if k in ("t", "p") else back(v, power) for k, v in value.items()}
        if isinstance(value, list):
            return [back(v, power) for v in value]
        return float(np.ldexp(value, power)) if isinstance(value, float) else value

    coefs = [back(coef, power) for coef, power in zip(result["coefs"], powers, strict=True)]
    return result | {"coefs": coefs, "mde": back(result["mde"], powers[1])}


# The outcome's power of two and the regressors' in turn. Squares leave a double's range past 512 and below -511, and
# just inside that lose digits; products of four numbers do past 256.
MOVES = [
    *((y, [0]) for y in (-980, -540, -520, 505, 980)),
    *((0, [x]) for x in (-980, -540, -520, 505, 980)),
    *((y, [x]) for y in (-300, -149, 149, 300) for x in (-149, 300)),
    (980, [980]),
    (-980, [-980]),
    (0, [900, -900, 0]),
    (-540, [400, -600]),
]


@pytest.mark.parametrize("name", ["engine", "script"])
@pytest.mark.parametrize("se", SE_TYPES)
def test_a_models_numbers_and_its_tests_are_the_same_in_any_units(script, name, se):
    for design in few(2):
        kept = [numbers(in_first_units(answers(name, script, design, se)[0], 0, [0]))]
        kept += [numbers(answers(name, script, design, se)[1]), numbers(diagnostics(name, script, design, se))]
        assert len(kept[0]) > 15 and len(kept[2]) > 8
        for y, x in MOVES:
            there = moved(design, y, x)
            result, linear = answers(name, script, there, se)
            found = [in_first_units(result, y, x), linear, diagnostics(name, script, there, se)]
            for now, before in zip(map(numbers, found), kept, strict=True):
                assert now == pytest.approx(before, rel=1e-9, abs=1e-13), (design.family, y, x)


def test_checks_plots_and_tables_are_the_same_in_any_units():
    for design in few(4):
        frame, regressors = framed(design)
        kept = numbers(diagnose(frame, spec(regressors, "HC1")))
        for y, x in MOVES:
            found = diagnose(framed(moved(design, y, x))[0], spec(regressors, "HC1"))
            for key in ("fitted", "residuals"):
                found[key] = np.ldexp(found[key], -y).tolist()
            assert numbers(found) == pytest.approx(kept, rel=1e-9, abs=1e-13), (design.family, y, x)


def off(found: float, square: Fraction, sign: float = 1) -> bool:
    """Whether a number isn't the root of square with this sign, within TOLERANCE of itself or of 1 when smaller."""
    return abs(found - np.sign(sign) * float(square) ** 0.5) > TOLERANCE * max(float(square) ** 0.5, 1)


@pytest.mark.parametrize("name", ["engine", "script"])
@pytest.mark.parametrize("y", [1e-300, 1e-160, 1e-154, 1e154, 1e300])
@pytest.mark.parametrize("x", [1e-300, 1e-160, 1e-154, 1e154, 1e300])
def test_in_any_decimal_units_every_statistic_is_the_exact_one(script, name, y, x):
    """Slopes that the units take out of a double's range aside, which are refused."""
    for number, design in enumerate(few(1)):
        se = SE_TYPES[(number + int(y > 1) + int(x > 1)) % len(SE_TYPES)]
        design = design._replace(y=design.y * y, x=design.x * x)
        exact, pagan = reference(design), answer(name, PAGAN[name], design, script, se)[0]
        assert pagan["statistic"] == pytest.approx(float(exact.breusch_pagan()), rel=TOLERANCE, abs=TOLERANCE)
        adds, white = exact.white()
        found = answer(name, "white", design, script, se)[0]
        assert found["df"] == [adds] and found["statistic"] == pytest.approx(float(white), rel=TOLERANCE, abs=TOLERANCE)
        if not 1e-290 < y / x < 1e290:
            continue
        result, linear = answers(name, script, design, se)
        r2, spare = exact.r2(), Fraction(exact.n - 1, exact.n - exact.k)
        assert (result["r2"], result["adjR2"]) == pytest.approx((float(r2), float(1 - (1 - r2) * spare)), rel=TOLERANCE)
        slopes = Exact(design._replace(restrictions=np.eye(exact.k)[1:], values=np.zeros(exact.k - 1)))
        # Clusters too few for the dummies that share them test nothing, though exact arithmetic finds an F.
        if design.few and se == "cluster":
            assert result["f"]["kind"] == "too-few-clusters"
        else:
            for shown, kind in ((result["f"], se), (result["f"]["classical"], "classical")):
                assert shown.get("stat", shown.get("statistic")) == pytest.approx(slopes.f(kind), rel=TOLERANCE)
        estimates, variances = exact.estimates(), exact.variances(se)
        for coef, estimated, variance in zip([*result["coefs"], linear], estimates, variances, strict=True):
            t = coef.get("t", coef.get("statistic"))
            assert not off(t, estimated**2 / variance, estimated), (design.family, se, coef)
            # A raw year's intercept is a billion times its outcome.
            if "se" in coef and max(variance, estimated**2) < Fraction(10) ** 600:
                assert not off(1, Fraction(coef["se"]) ** 2 / variance), (design.family, se, coef)
                assert float((Fraction(coef["estimate"]) - estimated) ** 2 / variance) ** 0.5 < TOLERANCE


@pytest.mark.parametrize("name", ["engine", "script"])
@pytest.mark.parametrize("se", SE_TYPES)
def test_an_se_and_r_squared_are_the_exact_ones_where_the_outcomes_squares_lose_their_last_digits(script, name, se):
    rng = np.random.default_rng(6)
    x = rng.normal(size=40)
    y = x + rng.normal(size=40)
    for power in [*range(-158, -150), -160, -162]:
        design = Design("small", y * 10.0**power, x[:, None], np.arange(40) // 4, np.eye(1, 2, k=1), np.zeros(1), 1.0)
        found, exact = answers(name, script, design, se)[0], reference(design)
        assert found["r2"] == pytest.approx(float(exact.r2()), rel=1e-12), power
        for coef, variance in zip(found["coefs"], exact.variances(se)[:2], strict=True):
            assert float(Fraction(coef["se"]) ** 2 / variance) == pytest.approx(1, rel=1e-12), power


@pytest.mark.parametrize("name", ["engine", "script"])
def test_numbers_whose_sum_passes_a_doubles_range_give_the_same_tests(script, name):
    """The largest here is 1.6e308."""
    rng = np.random.default_rng(6)
    x = rng.uniform(1, 2, 60)
    design = Design(
        "", x + rng.normal(size=60) / 9, x[:, None], np.arange(60) // 6, np.eye(1, 2, k=1), np.zeros(1), 1.0
    )
    kept, linear = answers(name, script, design, "HC1")
    tests = numbers([linear, diagnostics(name, script, design, "HC1")])
    for y, up in ((1022, 1022), (1022, 0), (0, 1022)):
        there = moved(design, y, [up])
        result, linear = answers(name, script, there, "HC1")
        assert numbers([linear, diagnostics(name, script, there, "HC1")]) == pytest.approx(tests, rel=1e-9), (y, up)
        assert (result["r2"], result["f"]["p"]) == pytest.approx((kept["r2"], kept["f"]["p"]), rel=1e-9), (y, up)


@pytest.mark.parametrize("name", ["engine", "script"])
def test_squared_residuals_that_never_vary_give_a_statistic_of_0_in_any_units(script, name):
    """Each row has a twin as far below the line as it is above, so the residuals differ by rounding alone."""
    x = np.repeat(np.random.default_rng(3).normal(size=20), 2)
    design = Design("", x / 3 + np.tile([1.0, -1], 20), x[:, None], np.arange(40), np.eye(1, 2, k=1), np.zeros(1), 1.0)
    for y in (-900, -140, 0, 140, 900):
        assert answer(name, PAGAN[name], moved(design, y, [0]), script)[0]["statistic"] == 0, y


def test_every_rows_influence_beside_one_huge_outcome_is_the_exact_one():
    rng = np.random.default_rng(5)
    x = rng.normal(size=30)
    design = Design("", x + rng.normal(size=30), x[:, None], np.arange(30), np.eye(1, 2, k=1), np.zeros(1), 1.0)
    for size in (1e60, 1e150):
        design.y[3] = size
        found = diagnose(framed(design)[0], spec(["x0"], "HC1"))
        cooks, studentized = Exact(design).influence()
        assert found["cooks"] == pytest.approx(cooks.tolist(), rel=TOLERANCE)
        assert np.abs(found["studentized"]) == pytest.approx(studentized, rel=TOLERANCE)


def test_regressors_whose_squares_pass_a_doubles_range_are_never_called_collinear():
    rng = np.random.default_rng(6)
    x = rng.normal(size=(40, 2))
    model, said = spec(["x0", "x1"], "HC1"), {}
    for power in (-300, -160, 0, 154, 160, 300):
        frame = pd.DataFrame(x * 10.0**power, columns=["x0", "x1"]).assign(y=x.sum(axis=1) + rng.normal(size=40))
        try:
            estimate(frame, model, focus="x0", small_sample=False, recipes=[], columns={})
        except EngineError as refused:
            said[power] = refused.message
    assert said == {}


@pytest.mark.filterwarnings("ignore::RuntimeWarning")
@pytest.mark.parametrize("name", ["engine", "script"])
@pytest.mark.parametrize(("y", "x"), [(996, -996), (-996, 996)])
def test_a_slope_a_double_cannot_hold_is_never_stated_and_its_tests_are(script, name, y, x):
    there = moved(few(1)[0], y, [x])
    result, linear = answers(name, script, there, "HC1")
    slope = result["coefs"][1]
    assert not np.isfinite([slope["estimate"], slope["se"]]).any()
    kept = answers(name, script, few(1)[0], "HC1")[1]
    assert (linear["statistic"], linear["p"]) == pytest.approx((kept["statistic"], kept["p"]), rel=1e-9)
    for test, (found, why) in diagnostics(name, script, there, "HC1").items():
        assert found, (test, why)


def test_regressors_that_are_collinear_are_refused_in_any_units_and_named_the_same():
    rng = np.random.default_rng(3)
    a, b, y = rng.integers(-1000, 1000, (3, 40)) * 1.0
    x = np.column_stack([a, b, a + 2 * b, rng.normal(size=40)])
    for powers in ([0, 0, 0, 0], [900, 900, 900, 0], [-900, 900, 0, 900], [-960, -960, -960, -960], [960, 0, -960, 5]):
        frame = pd.DataFrame(np.ldexp(x, powers), columns=["a", "b", "both", "other"]).assign(y=y)
        with pytest.raises(EngineError) as refused:
            estimate(frame, spec(list(frame.columns[:4]), "HC1"), focus="a", small_sample=False, recipes=[], columns={})
        assert (refused.value.kind, refused.value.body()["terms"]) == ("collinear", ["a", "b", "both"])
        frame["level"] = 1e200
        with pytest.raises(EngineError) as refused:
            estimate(frame, spec(["a", "level"], "HC1"), focus="a", small_sample=False, recipes=[], columns={})
        assert (refused.value.kind, refused.value.body()["terms"]) == ("collinear", ["const", "level"])


def test_restrictions_and_readings_are_the_same_in_any_units():
    """Two regressors weighed together in units 1e300 and more apart, and a parabola's turning point."""
    rng = np.random.default_rng(4)
    x, z = rng.normal(size=(2, 60))
    frame = pd.DataFrame({"x": x, "square": x**2, "z": z, "y": x - x**2 + z + rng.normal(size=60)})
    model = spec(["x", "square", "z"], "HC1")

    def asked(powers: dict[str, int]) -> list[dict[str, float]]:
        here = frame.assign(**{name: np.ldexp(frame[name], power) for name, power in powers.items()})
        power = {name: powers.get(name, 0) - powers.get("y", 0) for name in frame}
        weigh = [{"term": t, "weight": 2.0 ** power[t] * w} for t, w in (("x", 1), ("z", -2))]
        alone = {"combination": [{"term": "square", "weight": 1}], "value": 0}
        both = {"kind": "restrictions", "restrictions": [{"combination": weigh, "value": 1}, alone]}
        found = [restriction_test(here, model, both, small_sample=True, recipes=[], columns={})]
        found.append(
            restriction_test(
                here,
                model,
                {"kind": "linear", "combination": weigh, "value": 1},
                small_sample=True,
                recipes=[],
                columns={},
            )
        )
        if power["square"] == 2 * powers.get("x", 0) - powers.get("y", 0):
            ask = {"kind": "quadratic", "term": "x", "square": "square"}
            turning = helper(here, model, ask, recipes=[], columns={}, small_sample=True)["turningPoint"]
            found.append({k: np.ldexp(v, -powers.get("x", 0)).tolist() for k, v in turning.items() if k != "hc3"})
        return [numbers(answer) for answer in found]

    kept = asked({})
    for powers in (
        {"y": -900},
        {"y": 900},
        {"x": -400, "square": -800, "y": -700},
        {"x": 450, "square": 900, "y": 600},
        {"x": -365, "square": -730},
        {"x": 345, "square": 690},
        {"x": 500, "square": 1000, "y": 990},
    ):
        assert asked(powers) == [pytest.approx(each, rel=1e-9) for each in kept], powers
    for powers in ({"x": 990, "z": -30}, {"x": 565, "z": -565}, {"x": 520, "z": -520}, {"x": -980, "z": 980}):
        assert asked(powers) == [pytest.approx(each, rel=1e-9) for each in kept[:2]], powers


def test_two_restrictions_that_one_coefficient_dominates_have_the_same_f_in_any_units():
    """Unless both are solved for the coefficient they share, one is within rounding of a multiple of the other."""
    frame = pd.DataFrame(np.random.default_rng(4).normal(size=(60, 4)), columns=["a", "b", "c", "error"])
    frame = frame.assign(a=frame["a"] + frame["c"], b=frame["b"] - frame["c"])
    frame["y"] = frame["a"] + frame["error"]
    found = []
    for unit in (1.0, 1e250, 1e-250):
        there = frame.assign(a=frame["a"] * unit, b=frame["b"] * unit)
        weighs = [[("a", unit), ("c", 1e12)], [("b", unit), ("c", 7e12)]]
        rows = [{"combination": [{"term": t, "weight": w} for t, w in row], "value": 0} for row in weighs]
        test = {"kind": "restrictions", "restrictions": rows}
        found.append(
            restriction_test(there, spec(["c", "a", "b"], "HC1"), test, small_sample=False, recipes=[], columns={})[
                "statistic"
            ]
        )
    assert found == pytest.approx([found[0]] * 3, rel=1e-9)


@pytest.mark.filterwarnings("ignore::RuntimeWarning")
def test_a_turning_point_whose_squares_coefficient_no_double_holds_is_never_given_as_a_number():
    x = np.repeat([-1.0, 0, 1], 8)
    y = x - x**2 + np.random.default_rng(2).normal(size=24)
    frame = pd.DataFrame({"x": np.ldexp(x, -510), "square": np.ldexp(x**2, -1020), "y": np.ldexp(y, 20)})
    ask = {"kind": "quadratic", "term": "x", "square": "square"}
    result = helper(frame, spec(["x", "square"], "HC1"), ask, recipes=[], columns={}, small_sample=False)
    assert not np.isfinite(result["turningPoint"]["estimate"])


def test_a_turning_point_beside_a_squares_coefficient_near_the_largest_double_is_given():
    x = np.repeat([-1.0, 0, 1], 8)
    y = 1.5 * (x - x**2) + np.random.default_rng(2).normal(size=24) / 1000
    frame = pd.DataFrame({"x": np.ldexp(x, -510), "square": np.ldexp(x**2, -1020), "y": np.ldexp(y, 3)})
    ask = {"kind": "quadratic", "term": "x", "square": "square"}
    result = helper(frame, spec(["x", "square"], "HC1"), ask, recipes=[], columns={}, small_sample=False)
    assert np.ldexp(result["turningPoint"]["estimate"], 510) == pytest.approx(0.5, rel=1e-3)


@pytest.mark.parametrize("name", ["engine", "script"])
def test_a_detectable_effect_at_the_means_is_the_same_in_any_units(script, name):
    """The mean of x and of z to their powers each leave a double's range, though what they multiply to doesn't."""
    x, z, error = np.random.default_rng(4).normal(size=(3, 80)) / 4 + np.array([[2], [3], [0]])
    held = [("both", [2], {"x": 1, "z": 2})]
    found = []
    for power in (0, 560, -560):
        frame = pd.DataFrame(
            {"x": np.ldexp(x, power), "z": np.ldexp(z, -power), "both": (x * z) ** 2, "y": x + z + error}
        )
        if name == "engine":
            built = {"xz": ("interaction", ["x", "z"], {}), "both": ("power", ["xz"], {"power": 2})}
            columns = {k: {"kind": kind, "inputs": inputs, "params": p} for k, (kind, inputs, p) in built.items()}
            model = spec(["x", "both", "z"], "HC1")
            result = estimate(frame, model, focus="x", small_sample=False, recipes=[], columns=columns)
        else:
            run = script["fit"](frame, "y", ["x", "both", "z"], "HC1", small_sample=False)
            result = script["estimate"](run, "x", "level", held)
        found.append(np.ldexp(result["mde"]["value"], power))
        assert found[-1] == pytest.approx(found[0], rel=1e-9), power


@pytest.mark.parametrize("name", ["engine", "script"])
@pytest.mark.parametrize("power", [2, 3])
@pytest.mark.parametrize("unit", [1e-110, 1e-160, 1e-200, 1e110, 1e200, 10**20])
def test_a_detectable_effect_is_the_same_whatever_factor_rescales_a_power_of_its_variable(script, name, power, unit):
    x, error = np.random.default_rng(4).normal(size=(2, 80)) + np.array([[3], [0]])
    found = []
    for factor in (1.0, unit):
        rescale = {"id": "r", "name": "near", "kind": "rescale", "inputs": ["x"], "params": {"factor": factor}}
        powered = {"id": "p", "name": "power", "kind": "power", "inputs": ["near"], "params": {"power": power}}
        recipes, model = [rescale, powered], spec(["x", "power"], "HC1")
        frame, _ = build_terms(pd.DataFrame({"x": x / factor, "y": x + x**power + error}), recipes)
        if name == "engine":
            result = estimate(frame, model, focus="x", small_sample=False, recipes=recipes, columns={})
        else:
            _, held = mde_form(model, "x", recipes=recipes, columns={})
            run = script["fit"](frame, "y", ["x", "power"], "HC1", small_sample=False)
            result = script["estimate"](run, "x", "level", [tuple(h) for h in held])
        found.append(result["mde"]["value"] / factor)
    assert found[1] == pytest.approx(found[0], rel=1e-9)


@pytest.mark.parametrize("name", ["engine", "script"])
def test_whites_test_finds_nothing_to_explain_beside_outcomes_whose_sum_passes_a_doubles_range(script, name):
    x = np.repeat([0.0, 1.0], 20)
    y = np.tile([1, 1.1, 1.2, 1.35], 10)
    said = []
    for size in (1.0, 1e307, 1.2e308):
        design = Design("", y * size, x[:, None], np.arange(40), np.eye(1, 2, k=1), np.zeros(1), 1.0)
        said.append(answer(name, "white", design, script)[1])
    assert said == [said[0]] * 3 and "fitted values are all the same" in said[0]


def test_a_term_rescaled_on_both_sides_of_a_product_is_held_with_both_factors():
    def recipe(name: str, kind: str, inputs: list[str], **params: float) -> dict:
        return {"id": name, "name": name, "kind": kind, "inputs": inputs, "params": params}

    recipes = [recipe("half", "rescale", ["x"], factor=0.5), recipe("tens", "rescale", ["z"], factor=10)]
    recipes.append(recipe("both", "interaction", ["half", "tens"]))
    _, held = mde_form(spec(["x", "both"], "HC1"), "x", recipes=recipes, columns={})
    assert held == [("both", [1, 0.5, 10], {"z": 1})]


@pytest.mark.filterwarnings("ignore::RuntimeWarning")
@pytest.mark.parametrize("name", ["engine", "script"])
def test_a_detectable_effect_that_rests_on_a_weight_no_double_holds_in_full_is_never_stated(script, name):
    x, z, error = np.random.default_rng(4).normal(size=(3, 80)) + np.array([[9], [9], [0]])
    frame = pd.DataFrame({"x": x * 1e299, "z": z * 1e-162, "y": x + error})
    built = {"near": ("rescale", ["x"], {"factor": 1e-160}), "both": ("interaction", ["near", "z"], {})}
    columns = {k: {"kind": kind, "inputs": inputs, "params": p} for k, (kind, inputs, p) in built.items()}
    model = spec(["x", "both", "z"], "HC1")
    frame["both"] = frame["x"] * 1e-160 * frame["z"]
    if name == "engine":
        result = estimate(frame, model, focus="x", small_sample=False, recipes=[], columns=columns)
    else:
        _, held = mde_form(model, "x", recipes=[], columns=columns)
        run = script["fit"](frame, "y", ["x", "both", "z"], "HC1", small_sample=False)
        result = script["estimate"](run, "x", "level", [tuple(h) for h in held])
    assert np.isnan(result["mde"].get("value", 0))


def test_a_product_of_many_powers_near_1_is_the_exact_one():
    for mean, power in ((1.0001, 1100), (0.9999, 2187)):
        assert raised([3], {"x": mean}, {"x": power}) == pytest.approx(float(3 * Fraction(mean) ** power), rel=1e-12)


@pytest.mark.parametrize("name", ["engine", "script"])
@pytest.mark.parametrize(("copy", "varies"), [(1e-6, 1e-5), (1e-7, 1e-5), (1e-10, 1e-6)])
def test_breusch_pagan_is_the_exact_one_where_near_copies_hide_how_little_the_residuals_sizes_vary(
    script, name, copy, varies
):
    a, b, size = np.random.default_rng(3).normal(size=(3, 30))
    x = np.column_stack([a, a + copy * b]).repeat(2, axis=0)
    y = x[:, 0] + np.tile([1.0, -1], 30) * (1 + varies * size).repeat(2)
    design = Design("", y, x, np.arange(60), np.eye(1, 3, k=1), np.zeros(1), 1.0)
    found, why = answer(name, PAGAN[name], design, script)
    assert found, why
    assert found["statistic"] == pytest.approx(float(Exact(design).breusch_pagan()), rel=TOLERANCE)


def test_the_regressor_farthest_out_in_a_row_that_alone_fixes_its_slope_is_named_the_same_in_any_units():
    rng = np.random.default_rng(1)
    frame = pd.DataFrame(rng.normal(size=(30, 3)), columns=["x", "far", "y"])
    frame.loc[4, "far"] = 1e12
    said = []
    for powers in ((0, 0), (900, -900), (-900, 900)):
        there = frame.assign(x=np.ldexp(frame["x"], powers[0]), far=np.ldexp(frame["far"], powers[1]))
        with pytest.raises(EngineError) as refused:
            estimate(there, spec(["x", "far"], "HC3"), focus="x", small_sample=False, recipes=[], columns={})
        said.append(refused.value.message)
    assert said == [said[0]] * 3 and "exactly (leverage 1): far can't be" in said[0]


def test_a_column_that_isnt_the_square_or_the_product_is_refused_in_any_units():
    rng = np.random.default_rng(1)
    x, z, other, noise = rng.normal(size=(4, 60))
    for power in (0, -17, -500):
        frame = pd.DataFrame(
            {"x": np.ldexp(x, power), "z": z, "other": np.ldexp(other, 2 * power), "y": x + other + noise}
        )
        model, said = spec(["x", "z", "other"], "HC1"), []
        for ask in (
            {"kind": "quadratic", "term": "x", "square": "other"},
            {"kind": "interaction", "term": "x", "by": "z", "interaction": "other"},
        ):
            try:
                said.append(helper(frame, model, ask, recipes=[], columns={}, small_sample=False)["kind"])
            except EngineError as refused:
                said.append(refused.message.split(",")[0])
        assert said == ["other isn't the square of x", "other isn't x times z"], power


@pytest.mark.parametrize("name", ["engine", "script"])
@pytest.mark.parametrize("level", [0, 1e6, 1e10, 1e13])
def test_r_squared_is_the_exact_one_at_any_level(script, name, level):
    for seed, slope in enumerate((1, 0.05)):
        x, error = np.random.default_rng([36, seed]).normal(size=(2, 60))
        design = Design("level", slope * x + error + level, (x - 0.7 * level)[:, None], None, None, None, 1.0)
        design = design._replace(groups=np.arange(60) // 5, restrictions=np.eye(2)[1:], values=np.zeros(1))
        exact = Exact(design)
        result, _ = answers(name, script, design, "classical")
        assert result["r2"] == pytest.approx(float(exact.r2()), rel=1e-12)
        assert 1 - result["adjR2"] == pytest.approx(float((1 - exact.r2()) * 59 / 58), rel=1e-12)
