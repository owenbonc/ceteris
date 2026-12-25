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
from ceteris_engine.regression.refine import helper, restriction_test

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
    return found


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
    """Every number of an answer by its place in it."""
    if isinstance(value, dict | list | tuple):
        items = value.items() if isinstance(value, dict) else enumerate(value)
        return {k: v for key, item in items for k, v in numbers(item, f"{at}.{key}").items()}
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
    *((y, [0]) for y in (-996, -540, -520, 505, 996)),
    *((0, [x]) for x in (-996, -540, -520, 505, 996)),
    *((y, [x]) for y in (-300, -149, 149, 300) for x in (-149, 300)),
    (996, [996]),
    (-996, [-996]),
    (0, [900, -900, 0]),
    (-540, [400, -600]),
]


@pytest.mark.parametrize("name", ["engine", "script"])
@pytest.mark.parametrize("se", SE_TYPES)
def test_a_models_numbers_and_its_tests_are_the_same_in_any_units(script, name, se):
    for design in few(2):
        kept = [numbers(in_first_units(answers(name, script, design, se)[0], 0, [0]))]
        kept += [numbers(answers(name, script, design, se)[1]), numbers(diagnostics(name, script, design, se))]
        assert len(kept[0]) > 30 and len(kept[2]) > 8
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
        for shown, kind in ((result["f"], se), (result["f"]["classical"], "classical")):
            assert shown.get("stat", shown.get("statistic")) == pytest.approx(slopes.f(kind), rel=TOLERANCE)
        estimates, variances = exact.estimates(), exact.variances(se)
        for coef, estimated, variance in zip([*result["coefs"], linear], estimates, variances, strict=True):
            t = coef.get("t", coef.get("statistic"))
            assert not off(t, estimated**2 / variance, estimated), (design.family, se, coef)
            if "se" in coef:
                assert not off(1, Fraction(coef["se"]) ** 2 / variance), (design.family, se, coef)
                assert float((Fraction(coef["estimate"]) - estimated) ** 2 / variance) ** 0.5 < TOLERANCE


@pytest.mark.parametrize("name", ["engine", "script"])
def test_r_squared_is_the_exact_one_where_the_outcomes_squares_lose_their_last_digits(script, name):
    rng = np.random.default_rng(6)
    x = rng.normal(size=40)
    y = x + rng.normal(size=40)
    for power in range(-158, -150):
        design = Design("small", y * 10.0**power, x[:, None], np.arange(40) // 4, np.eye(1, 2, k=1), np.zeros(1), 1.0)
        found, exact = answers(name, script, design, "classical")[0], float(Exact(design).r2())
        assert found["r2"] == pytest.approx(exact, rel=1e-12), power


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
        found = [restriction_test(here, model, both, small_sample=True)]
        found.append(
            restriction_test(here, model, {"kind": "linear", "combination": weigh, "value": 1}, small_sample=True)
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
    ):
        assert asked(powers) == [pytest.approx(each, rel=1e-9) for each in kept], powers
    assert asked({"x": 990, "z": -30}) == [pytest.approx(each, rel=1e-9) for each in kept[:2]]
