"""Fixed effects, random effects and 2SLS give the same statistics whatever units the outcome, the regressors and the
instruments are in, from 1e-300 to 1e300, as test_units holds OLS to: a power of two changes no digit of a double, and
in decimal units exact arithmetic judges."""

from collections.abc import Callable
from fractions import Fraction
from functools import partial
from io import BytesIO

import numpy as np
import pandas as pd
import pytest
from exact import Design, Exact, _exactly, _solve, components, framed
from reference import PLAIN
from test_units import MOVES, in_first_units, numbers, off
from test_wald import TOLERANCE

from ceteris_engine import EngineError
from ceteris_engine.built_from import built_from
from ceteris_engine.io import read_file
from ceteris_engine.regression import iv, panel, refine
from ceteris_engine.regression.instruments import Recipes, refuse_bad_instruments

# unit: clustered by the panel's unit; cluster: by a column above it, or 2SLS's own.
SES = {
    "fe": ["classical", "unit", "cluster"],
    "re": ["classical", "unit", "cluster"],
    "2sls": ["classical", "HC1", "cluster"],
}
INSTRUMENTS = ["z0", "z1"]
JOINT = {"kind": "joint", "terms": ["x0", "x1"]}
LINEAR = {"kind": "linear", "combination": [{"term": "x0", "weight": 1}], "value": 0}


def panels(seed: int) -> Design:
    """24 units of 2 to 5 rows in 8 regions, whose errors share a part in each unit and each region, near 1."""
    rng = np.random.default_rng([31, seed])
    units = np.repeat(np.arange(24), rng.integers(2, 6, 24))
    regions = rng.permutation(np.repeat(np.arange(8), 3))[units]
    x = rng.normal(size=(24, 3))[units] + rng.normal(size=(len(units), 3))
    # A near copy, whose share rounding would show in.
    x[:, 2] = x[:, 1] + 1e-4 * x[:, 2]
    y = 3 + x[:, 0] + rng.normal(size=24)[units] + rng.normal(size=8)[regions] + rng.normal(size=len(units))
    return Design("panel", y, x, units, np.eye(4)[1:], np.zeros(3), 1.0, clusters=regions)


def instrumented(seed: int) -> tuple[Design, np.ndarray]:
    """x0 moved by two instruments and by what the outcome's error holds, in 12 clusters, and the instruments."""
    rng = np.random.default_rng([32, seed])
    z, (hidden, own, error) = rng.normal(size=(72, 2)), rng.normal(size=(3, 72))
    controls = rng.normal(size=(72, 2))
    controls[:, 1] = controls[:, 0] + 1e-4 * controls[:, 1]
    x = np.column_stack([z @ [0.6, 0.4] + hidden + own + controls[:, 0], controls])
    y = 2 + x[:, 0] + controls[:, 0] + hidden + error
    return Design("2sls", y, x, np.arange(72) % 12, np.eye(4)[1:], np.zeros(3), 1.0), z


def spec_of(kind: str, se: str) -> dict:
    two_stage = {"kind": "2sls", "endogenous": "x0", "instruments": INSTRUMENTS}
    by = {"cluster": "region", "unit": "firm"}
    return {
        "outcome": "y",
        "regressors": ["x0", "x1", "x2"],
        "estimator": two_stage if kind == "2sls" else {"kind": kind, "unit": "firm"},
        "se": "cluster" if se == "unit" else se,
        **({"clusterBy": by[se] if kind != "2sls" else "firm"} if se in by else {}),
    }


def by_engine(kind: str, frame: pd.DataFrame, se: str) -> tuple[dict, dict]:
    spec = spec_of(kind, se)
    if kind == "2sls":
        result = iv.estimate(frame, spec, focus="x0", judged_by=Recipes([], {}, []), **PLAIN)
        asked = [JOINT, LINEAR, {"kind": "endogeneity"}, *([{"kind": "overid"}] if se != "cluster" else [])]
        return result, {t["kind"]: refine.run_test(frame, spec, t, small_sample=False, **PLAIN) for t in asked}
    result = panel.estimate(frame, spec, focus="x0", **PLAIN)
    tests = {t["kind"]: refine.run_test(frame, spec, t, small_sample=False, **PLAIN) for t in (JOINT, LINEAR)}
    return result, tests | {"hausman": panel.hausman(frame, spec, time=None)}


def by_script(script: dict, kind: str, frame: pd.DataFrame, se: str) -> tuple[dict, dict]:
    spec = spec_of(kind, se)
    on = ("y", spec["regressors"], spec["se"], spec.get("clusterBy"))
    if kind == "2sls":
        run = script["iv_fit"](frame, "x0", INSTRUMENTS, *on)
        asked = {name: script[name](run) for name in ("endogeneity", *(["overid"] if se != "cluster" else []))}
    else:
        run = script["panel_fit"](frame, kind, "firm", *on)
        asked = {"hausman": script["hausman"](run)}
    asked |= {"joint": script["joint"](run, JOINT["terms"]), "linear": script["linear"](run, [("x0", 1)], 0)}
    return script["estimate"](run, "x0", "level", []), asked


@pytest.fixture(params=["engine", "script"])
def answer(request) -> Callable[[str, pd.DataFrame, str], tuple[dict, dict]]:
    """A model's estimate and its tests, by the engine and by the exported script."""
    if request.param == "engine":
        return by_engine
    script = request.getfixturevalue("script")
    return lambda kind, frame, se: by_script(script, kind, frame, se)


def data(kind: str, seed: int) -> pd.DataFrame:
    if kind != "2sls":
        design = panels(seed)
        return framed(design)[0].assign(region=design.clusters)
    design, z = instrumented(seed)
    return framed(design)[0].assign(**dict(zip(INSTRUMENTS, z.T, strict=True)))


def moved(frame: pd.DataFrame, y: int, x: list[int]) -> pd.DataFrame:
    """The outcome times 2**y, and the regressors and the instruments in turn times 2 to each power in x."""
    names = [name for name in frame if name[0] in "xz"]
    powers = dict(zip(names, np.resize(x, len(names)).tolist(), strict=True))
    return frame.assign(y=np.ldexp(frame.y, y), **{name: np.ldexp(frame[name], p) for name, p in powers.items()})


def in_place(kind: str, result: dict, y: int, x: list[int]) -> dict:
    """An estimate of moved data with its numbers in the units the data had."""
    slopes = np.resize(x, 3).tolist()
    if kind == "fe":
        # It has no constant to take back.
        with_one = in_first_units(result | {"coefs": [{"term": "const"}, *result["coefs"]]}, y, x)
        return with_one | {"coefs": with_one["coefs"][1:]}
    back = in_first_units(result, y, slopes)
    if kind == "2sls":
        # The instruments' powers follow the regressors', and the first stage's outcome is x0.
        instruments = np.resize(x, 5)[3:].tolist()
        for part, outcome in (("firstStage", slopes[0]), ("reducedForm", y)):
            stage = result[part] | {"mde": 0.0}
            back[part] = in_first_units(stage, outcome, [*slopes[1:], *instruments]) | {"mde": None}
    return back


@pytest.mark.parametrize(("kind", "se"), [(kind, se) for kind, ses in SES.items() for se in ses])
def test_a_models_numbers_and_its_tests_are_the_same_in_any_units(answer, kind, se):
    for seed in range(2):
        frame = data(kind, seed)
        result, tests = answer(kind, frame, se)
        kept = [numbers(in_place(kind, result, 0, [0])), numbers(tests)]
        assert len(kept[0]) > 20 and len(kept[1]) > 8
        # Next to the largest double even a sum over a unit's rows needs the columns scaled first.
        for y, x in [*MOVES, (1020, [1020])]:
            # No double holds a first stage's slope that is one regressor's units over another's 2**1800 away.
            if kind == "2sls" and max(x) - min(x) > 1000:
                x = [power // 2 for power in x]
            result, tests = answer(kind, moved(frame, y, x), se)
            for now, before in zip(map(numbers, (in_place(kind, result, y, x), tests)), kept, strict=True):
                assert now == pytest.approx(before, rel=1e-9, abs=1e-13), (seed, y, x)


# Slopes that the units take out of a double's range are refused.
UNITS = [1e-300, 1e-154, 1e154, 1e300]


class ExactIV:
    """2SLS of a design's y in rational arithmetic, its first regressor on the instruments z and the others."""

    def __init__(self, design: Design, z: np.ndarray) -> None:
        ones = np.ones(len(design.y))
        x, on = (_exactly(np.column_stack([ones, columns])) for columns in (design.x, np.hstack([design.x[:, 1:], z])))
        y = _exactly(design.y)
        self.x, self.groups, self.k = x.copy(), design.groups, x.shape[1]
        self.x[:, 1] = on @ _solve(on.T @ on, (on.T @ x[:, 1])[:, None])[1][:, 0]
        self.inverse = _solve(self.x.T @ self.x, np.eye(self.k, dtype=object))[1]
        self.estimates = self.inverse @ (self.x.T @ y)
        self.residuals = y - x @ self.estimates

    def variances(self, se: str) -> np.ndarray:
        n, k, scores = len(self.x), self.k, self.residuals[:, None] * (self.x @ self.inverse)
        if se == "classical":
            return self.inverse.diagonal() * (self.residuals @ self.residuals) / (n - k)
        if se == "HC1":
            return (scores**2).sum(axis=0) * Fraction(n, n - k)
        sums = np.array([scores[self.groups == g].sum(axis=0) for g in np.unique(self.groups)], dtype=object)
        count = len(sums)
        return (sums**2).sum(axis=0) * Fraction(count * (n - 1), (count - 1) * (n - k))


@pytest.mark.parametrize(
    ("y", "x"), [(y, x) for y in UNITS for x in UNITS if 1e-290 < y / x < 1e290], ids=lambda unit: f"{unit:g}"
)
@pytest.mark.parametrize("kind", SES)
def test_in_any_decimal_units_every_coefficient_and_se_is_the_exact_one(answer, kind, y, x):
    for seed, se in enumerate(SES[kind]):
        if kind == "2sls":
            design, z = instrumented(seed)
            design, z = design._replace(y=design.y * y, x=design.x * x), z * x
            exact = ExactIV(design, z)
            estimates, variances = exact.estimates[1:], exact.variances(se)[1:]
            frame = framed(design)[0].assign(z0=z[:, 0], z1=z[:, 1])
        else:
            base = panels(seed)
            keep = np.zeros(len(base.y))
            if kind == "re":
                # No unit of measure is in the ratio of the two variances.
                row, unit = components(base)
                keep = np.sqrt(row / (row + np.bincount(base.groups)[base.groups] * unit))
            design = base._replace(y=base.y * y, x=base.x * x, keep=keep)
            exact = Exact(design if se == "cluster" else design._replace(clusters=None))
            estimates, variances = exact.estimates(), exact.variances("cluster" if se == "unit" else se)
            frame = framed(design)[0].assign(region=design.clusters)
        found = {coef["term"]: coef for coef in answer(kind, frame, se)[0]["coefs"]}
        for term, estimate, variance in zip(("x0", "x1", "x2"), estimates, variances, strict=True):
            coef = found[term]
            assert not off(coef["t"], estimate**2 / variance, estimate), (seed, se, term)
            assert not off(1, Fraction(coef["se"]) ** 2 / variance), (seed, se, term)
            assert float((Fraction(coef["estimate"]) - estimate) ** 2 / variance) ** 0.5 < TOLERANCE, (seed, se, term)


def test_the_hausman_tests_average_a_unit_whose_rows_add_up_past_the_largest_double(answer):
    rng = np.random.default_rng(35)
    units = np.repeat(np.arange(12), 40)
    x = 4 + rng.uniform(size=(12, 3))[units] + rng.uniform(size=(480, 3))
    y = x[:, 0] + rng.normal(size=12)[units] + rng.normal(size=480)
    frame = framed(Design("long", y, x, units, np.eye(4)[1:], np.zeros(3), 1.0))[0].assign(region=units // 2)
    kept = numbers(answer("re", frame, "unit")[1]["hausman"])
    try:
        found = numbers(answer("re", moved(frame, 0, [1020]), "unit")[1]["hausman"])
    except np.linalg.LinAlgError:  # what an infinite average comes to
        found = {}
    assert found == pytest.approx(kept, rel=1e-9)


# A column's level over its spread, up to where a double holds three digits of what is left.
LEVELS = [1e6, 1e10, 1e13]


def risen(frame: pd.DataFrame, level: float) -> tuple[pd.DataFrame, pd.DataFrame]:
    """The outcome, the regressors and the instruments at this level, every other one below zero, and the same numbers
    less that level, exactly."""
    names = [name for name in frame if name[0] in "xyz"]
    levels = pd.Series(level * np.resize([1.0, -0.7], len(names)), names)
    high = frame[names] + levels
    return frame.assign(**high), frame.assign(**high - levels)


def without_constants(result: dict) -> dict:
    """An estimate less the intercepts, the only numbers a level belongs in."""
    stages = {part: without_constants(result[part]) for part in ("firstStage", "reducedForm") if part in result}
    return result | stages | {"coefs": [coef for coef in result["coefs"] if coef["term"] != "const"]}


@pytest.mark.parametrize(("kind", "se"), [(kind, se) for kind, ses in SES.items() for se in ses])
def test_a_models_numbers_and_its_tests_are_the_same_at_any_level(answer, kind, se):
    for seed, level in enumerate(LEVELS):
        # Near copies would lose at the level what sets them apart.
        base = data(kind, seed).assign(x2=np.random.default_rng([33, seed]).normal(size=len(data(kind, seed))))
        for power in (-980, 0, 970):
            frame, near = risen(moved(base, power, [power]), np.ldexp(level, power))
            (high, high_tests), (low, low_tests) = answer(kind, frame, se), answer(kind, near, se)
            kept = numbers(without_constants(low)) | numbers(low_tests)
            assert len(kept) > 25
            found = numbers(without_constants(high)) | numbers(high_tests)
            assert found == pytest.approx(kept, rel=1e-9, abs=1e-13), (level, power)


@pytest.mark.parametrize("unit", [1e-300, 1, 1e286])
@pytest.mark.parametrize("level", LEVELS)
def test_random_effects_at_any_level_are_the_exact_ones(answer, level, unit):
    base = panels(4)
    x = base.x.copy()
    x[:, 2] = np.random.default_rng(34).normal(size=len(x))
    design = base._replace(y=(base.y + level) * unit, x=(x - level) * unit, clusters=None)
    # The two variances are floats, so the same digits near 1 give them.
    power = -int(np.log2(unit))
    row, own = components(design._replace(y=np.ldexp(design.y, power), x=np.ldexp(design.x, power)))
    exact = Exact(design._replace(keep=np.sqrt(row / (row + np.bincount(base.groups)[base.groups] * own))))
    result, _ = answer("re", framed(design)[0].assign(region=base.clusters), "classical")
    assert result["panel"]["unitShare"] == pytest.approx(own / (own + row), rel=1e-9)
    found = {coef["term"]: coef for coef in result["coefs"]}
    for term, estimate, variance in zip(
        ("x0", "x1", "x2"), exact.estimates(), exact.variances("classical"), strict=True
    ):
        assert found[term]["estimate"] == pytest.approx(float(estimate), rel=1e-9), term
        assert not off(1, Fraction(found[term]["se"]) ** 2 / variance), term


@pytest.mark.parametrize("unit", [1e-300, 1e-20, 1, 1e300])
def test_a_multiple_of_the_outcome_is_refused_as_an_instrument_in_any_units(unit):
    frame = data("2sls", 0)
    frame = frame.assign(y=frame.y * unit, z0=frame.y * unit * 2, z1=frame.z1 * unit)
    with pytest.raises(EngineError, match="z0 can't be an instrument"):
        iv.estimate(frame, spec_of("2sls", "HC1"), focus="x0", judged_by=Recipes([], {}, []), **PLAIN)


# An instrument by how it was made, and the verdict on it: allowed, or whose copy, band or form it is refused as.
ALLOWED, OUTCOME, ENDOGENOUS = None, "waits for the lock", "is as endogenous as x"
MADE: dict[str, tuple[Callable[[pd.DataFrame], pd.Series], str | None]] = {
    "its own numbers": (lambda f: f.own, ALLOWED),
    "whole numbers": (lambda f: (4 * f.own).round(), ALLOWED),
    "a dummy": (lambda f: (f.own > 0) * 1.0, ALLOWED),
    "three codes": (lambda f: f.own.round().clip(-1, 1), ALLOWED),
    "three codes in tenths": (lambda f: f.own.round().clip(-1, 1) / 10, ALLOWED),
    "a noisy copy of the outcome": (lambda f: f.y + f.noise / 8, ALLOWED),
    "a noisy copy of the endogenous": (lambda f: f.x + f.noise / 8, ALLOWED),
    "a line of the outcome": (lambda f: 3 - 2 * f.y, OUTCOME),
    "a band of the outcome": (lambda f: (f.y.abs() < 1) * 1.0, OUTCOME),
    "the outcome above a number": (lambda f: (f.y > 0.3) * 1.0, OUTCOME),
    "a rising function of the outcome": (lambda f: np.round(512 * np.arctan(f.y)) / 512, OUTCOME),
    "a line of the endogenous": (lambda f: 3 - 2 * f.x, ENDOGENOUS),
}
# Forms of the numbers themselves, which are others of the numbers plus a level, and tenths, which binary can't hold.
OF_THE_LEVEL: dict[str, tuple[Callable[[pd.DataFrame], pd.Series], str | None]] = {
    "the outcome's square": (lambda f: f.y**2, OUTCOME),
    "the endogenous one's square": (lambda f: f.x**2, ENDOGENOUS),
    "the outcome times a control": (lambda f: f.y * f.w, OUTCOME),
    "the endogenous one times a control": (lambda f: f.x * f.w, ENDOGENOUS),
}


def judged(made: Callable[[pd.DataFrame], pd.Series], seed: int) -> pd.DataFrame:
    """An outcome, an endogenous regressor, a control and an instrument z in steps of 1/512, which a double holds
    exactly up to 1e13."""
    own, hidden, error, w, noise = np.round(512 * np.random.default_rng([35, seed]).normal(size=(5, 80))) / 512
    x = own + hidden + w
    frame = pd.DataFrame({"y": x + hidden + error, "x": x, "w": w, "own": own, "noise": noise})
    return frame.assign(z=made(frame))[["y", "x", "w", "z"]]


def verdict(frame: pd.DataFrame, *, product: bool = False) -> str | None:
    """Why z can't be an instrument. What is refused as a form of x is hidden with x too, in the same units, but for a
    product, which rule 5 hides only in its own."""
    spec = {"kind": "2sls", "endogenous": "x", "instruments": ["z"]}
    try:
        model = {"outcome": "y", "regressors": ["x", "w"], "se": "HC1", "estimator": spec}
        refuse_bad_instruments(frame, model, Recipes([], {}, []))
    except EngineError as error:
        if ENDOGENOUS in error.message and not product:
            assert "z" in built_from(frame, ["x"])["built"]
        return error.message
    return None


UNITS = [2.0**-990, 1e-300, 1e-6, 0.45359237, 1e6, 1e300]


@pytest.mark.parametrize("kind", MADE | OF_THE_LEVEL)
def test_an_instruments_verdict_is_the_same_in_any_units_and_at_any_level(kind):
    made, expected = (MADE | OF_THE_LEVEL)[kind]
    changed = []
    for seed in range(3):
        frame = judged(made, seed)
        judge = partial(verdict, product="times" in kind)
        kept = judge(frame)
        assert (kept is None) if expected is None else expected in (kept or "")
        moves = {f"{name} x {unit}": frame.assign(**{name: frame[name] * unit}) for name in frame for unit in UNITS}
        if kind in MADE:
            for level in (1e7, -1e10, 1e13):
                moves |= {f"{name} + {level}": frame.assign(**{name: frame[name] + level}) for name in frame}
                moves[f"all + {level}"] = frame + level
        changed += [(seed, move, found) for move, there in moves.items() if (found := judge(there)) != kept]
    assert not changed


@pytest.mark.parametrize("level", [0, 5e6, 9e6, 1.5e7, 2e7, 1e10])
def test_a_rounded_copy_is_refused_in_any_units_and_at_any_level(level):
    """An outcome in whole dollars, an endogenous regressor in cents, and each one's source rounded in other units."""
    for seed in range(5):
        rng = np.random.default_rng([37, seed])
        dollars, cents, w = rng.uniform(0, 3000, 200), rng.uniform(0, 400, 200), rng.normal(size=200)
        frame = pd.DataFrame({"y": dollars.round() + level, "x": cents.round(2) + level, "w": w})
        for made, reason in (((0.79 * dollars).round(), OUTCOME), ((0.79 * cents).round(2), ENDOGENOUS)):
            for unit in [1, *(unit for unit in UNITS if level * unit < 1e308)]:
                found = [verdict(frame.assign(z=(made + level) * unit)), verdict((frame * unit).assign(z=made + level))]
                assert all(reason in (each or "") for each in found), (seed, unit, found)


def coarse(spread: float) -> pd.DataFrame:
    """An outcome's and an endogenous regressor's sources, each spread evenly from 0, a control and an instrument's
    own whole numbers."""
    rng = np.random.default_rng(38)
    y, x, own = rng.uniform(0, spread, (3, 120))
    return pd.DataFrame({"y": y, "x": x, "w": rng.normal(size=120), "own": own.round()})


# An instrument by the variable whose source it shares, and how the two were rounded, to a whole number or not at all.
COARSE: dict[str, tuple[str, bool, Callable[[pd.DataFrame], pd.Series]]] = {
    "the endogenous one's source in other units": ("x", True, lambda f: (0.79 * f.x).round()),
    "the outcome's source in other units": ("y", True, lambda f: (0.79 * f.y).round()),
    "the endogenous one unrounded": ("x", True, lambda f: f.x),
    "the endogenous one rounded": ("x", False, lambda f: f.x.round()),
    "its own whole numbers": ("own", True, lambda f: f.own),
}


@pytest.mark.parametrize("spread", [5, 14, 90])
@pytest.mark.parametrize("kind", COARSE)
def test_the_verdict_on_a_coarsely_rounded_column_is_the_same_in_any_units_and_at_any_level(kind, spread):
    """10 values or more may be a copy's rounded ones, and fewer are codes."""
    source, rounded, made = COARSE[kind]
    refused = {"x": ENDOGENOUS, "y": OUTCOME, "own": None}[source] if spread > 12 else None
    frame = coarse(spread)
    z = made(frame)
    frame = frame.assign(z=z, **({"x": frame.x.round(), "y": frame.y.round()} if rounded else {}))
    frame = frame[["y", "x", "w", "z"]]
    kept = verdict(frame)
    assert (kept is None) if refused is None else refused in (kept or ""), kept
    moves = {f"{name} x {unit}": frame.assign(**{name: frame[name] * unit}) for name in frame for unit in UNITS}
    moves |= {f"all x {unit}": frame * unit for unit in (*UNITS, 1e-3)}
    for level in (0.5, 1e7, -1e10):
        moves |= {f"{name} + {level}": frame.assign(**{name: frame[name] + level}) for name in frame}
        moves[f"all / 1000 + {level}"] = frame / 1000 + level
    assert {move: found for move, there in moves.items() if (found := verdict(there)) != kept} == {}


@pytest.mark.parametrize("top", [3, 400, 8000])
@pytest.mark.parametrize("copied", ["y", "x"])
def test_a_copy_among_cents_that_a_dta_file_stored_in_single_precision_is_refused(copied, top):
    """An outcome and an endogenous regressor in cents, and the source of one in cents of another currency."""
    for seed in range(3):
        rng = np.random.default_rng([39, seed])
        cents = pd.DataFrame(top * rng.beta(1, 3, (200, 2)), columns=["y", "x"])
        copy = (0.79 * cents[copied]).round(2)
        own = pd.Series(top * rng.beta(1, 3, 200)).round(2)
        for z, reason in ((copy, {"y": OUTCOME, "x": ENDOGENOUS}[copied]), (own, None)):
            file = BytesIO()
            frame = cents.round(2).assign(w=rng.normal(size=200), z=z)
            frame.astype(np.float32).to_stata(file, write_index=False)
            loaded = read_file(file.getvalue(), "dta").frame
            assert (loaded.dtypes == np.float32).all()
            for unit in (1, 0.45359237, 1e-3, 1e6):
                for there in (loaded * unit, loaded.astype(float) * unit):
                    found = verdict(there)
                    assert (found is None) if reason is None else reason in (found or ""), (seed, unit, found)


@pytest.mark.parametrize("rows", [15, 40, 150])
@pytest.mark.parametrize("middle", [6000, 12_000, 15_000])
def test_a_copy_among_cents_in_single_precision_is_refused_up_to_16000_and_on_few_rows(middle, rows):
    for seed in range(10):
        rng = np.random.default_rng([50, seed])
        x = rng.normal(middle, 300, rows)
        frame = pd.DataFrame({"x": x.round(2), "z": (0.79 * x).round(2)}).astype(np.float32).astype(float)
        frame = frame.assign(y=rng.normal(size=rows), w=rng.normal(size=rows))
        for unit in (1, 0.45359237):
            assert ENDOGENOUS in (verdict(frame.assign(x=frame.x * unit)) or ""), (seed, unit)


# A variable's own numbers, by how many of its rows hold a code for a missing value.
OWN: dict[str, Callable[[np.random.Generator], np.ndarray]] = {
    "a dummy": lambda rng: rng.integers(0, 2, 300) * 1.0,
    "answers from 1 to 5": lambda rng: rng.integers(1, 6, 300) * 1.0,
    "its own numbers": lambda rng: rng.normal(size=300),
    "dollars": lambda rng: rng.normal(500, 90, 300).round(),
}


def coded(columns: dict[str, np.ndarray], code: float, rows: int) -> pd.DataFrame:
    frame = pd.DataFrame(columns)
    frame.iloc[:rows] = code
    rng = np.random.default_rng(51)
    return frame.assign(**{name: rng.normal(size=len(frame)) for name in ("y", "x", "w") if name not in frame})


@pytest.mark.parametrize("own", OWN)
@pytest.mark.parametrize("code", [9999, 99999, -99999, 9999.99, 999999999])
@pytest.mark.parametrize("rows", [1, 20])
def test_a_code_for_a_missing_value_that_two_variables_share_makes_neither_a_form_of_the_other(own, code, rows):
    for seed in range(5):
        rng = np.random.default_rng([52, seed])
        for other in ("y", "x"):
            frame = coded({other: OWN[own](rng), "z": OWN[own](rng)}, code, rows)
            assert verdict(frame) is None, (seed, other)


def test_two_codes_for_a_missing_value_that_two_variables_share_make_neither_a_form_of_the_other():
    x, z = np.random.default_rng(53).integers(0, 2, (2, 300)) * 1.0
    x[:20] = z[:20] = 99999
    x[20:30] = z[20:30] = -999
    rest = np.random.default_rng(54).normal(size=(300, 2))
    assert verdict(pd.DataFrame({"y": rest[:, 0], "x": x, "w": rest[:, 1], "z": z})) is None


COPIES: dict[str, Callable[[np.ndarray], np.ndarray]] = {
    "the same": lambda x: x,
    "in other units, to the cent": lambda x: (0.79 * x).round(2),
    "backwards": lambda x: 3 - 2 * x,
    "its square": lambda x: x**2,
}


@pytest.mark.parametrize("copy", COPIES)
@pytest.mark.parametrize("rows", [1, 20])
def test_a_copy_that_shares_a_code_for_a_missing_value_is_refused(copy, rows):
    for seed in range(5):
        source = np.random.default_rng([55, seed]).normal(20, 4, 300).round(2)
        for other, reason in (("y", OUTCOME), ("x", ENDOGENOUS)):
            for code in (99999, 999999999):
                assert reason in (verdict(coded({other: source, "z": COPIES[copy](source)}, code, rows)) or "")


def test_a_band_of_the_outcome_that_shares_a_code_for_a_missing_value_is_refused():
    y = np.random.default_rng(56).normal(20, 4, 300)
    for band in ((y > 22) * 1.0, (np.abs(y - 20) < 3) * 1.0, np.digitize(y, [15, 19, 22]) * 1.0, np.exp(-y / 9)):
        assert OUTCOME in (verdict(coded({"y": y, "z": band}, 99999, 20)) or "")


def test_a_variable_that_falls_as_the_outcome_rises_is_refused_where_both_share_a_code():
    y = np.random.default_rng(59).permutation(np.arange(16.0) ** 2)
    band = np.digitize(y, [2, 5, 30, 60, 150])
    assert OUTCOME in (verdict(coded({"y": y, "z": np.array([40.0, 31, 24, 11, 5, 3])[band]}, -999, 1)) or "")


def test_a_variable_that_lies_inside_the_outcomes_groups_by_chance_is_allowed_where_both_share_a_code():
    y = np.where(np.arange(40) < 37, 1.0, 2.0)
    z = np.where(y == 1, np.array([1.0, 3, 4])[np.arange(40) % 3], np.array([2.0, 5])[np.arange(40) % 2])
    assert verdict(coded({"y": y, "z": z}, 99999, 10)) is None


def test_a_band_that_is_known_on_some_of_the_rows_where_the_outcome_holds_the_code_is_refused():
    frame = coded({"y": np.random.default_rng(58).normal(20, 4, 300)}, 99999, 20)
    band = np.where(frame.y == 99999, np.arange(300) % 3, np.digitize(frame.y, [15, 19, 22]))
    frame["z"] = np.where((frame.y == 99999) & (np.arange(300) % 2 == 0), 99999, band)
    assert OUTCOME in (verdict(frame) or "")


def test_a_shared_far_value_that_is_no_code_and_a_code_with_few_rows_beside_it_still_count():
    rng = np.random.default_rng(57)
    x = rng.uniform(0, 5, 300)
    assert ENDOGENOUS in (verdict(coded({"x": x, "z": x.round()}, 1000, 1)) or "")
    x = rng.normal(60, 20, 12)
    assert ENDOGENOUS in (verdict(coded({"x": x, "z": x}, 999, 1)) or "")


def test_a_copy_beside_one_value_far_from_the_rest_is_refused_and_an_unrelated_variable_isnt():
    for seed in range(8):
        rng = np.random.default_rng([41, seed])
        own = pd.DataFrame(rng.normal(size=(30, 4)), columns=["y", "x", "w", "z"])
        for far, level in ((999999999, 0), (99, 1e8), (1e4, -1e10)):
            x = own.x.where(own.index > 0, far) + level
            assert ENDOGENOUS in (verdict(own.assign(x=x, z=x)) or ""), (seed, far)
            assert verdict(own.assign(x=x)) is None, (seed, far)
            assert verdict(own.assign(y=x, x=own.y)) is None, (seed, far)


def test_a_copy_among_cents_in_single_precision_that_lie_away_from_0_is_refused():
    for seed in range(40):
        rng = np.random.default_rng([42, seed])
        x = rng.normal(6000, 250, 150)
        frame = pd.DataFrame({"y": rng.normal(size=150), "x": x.round(2), "w": 0.0, "z": (0.79 * x).round(2)})
        frame = frame.astype(np.float32).assign(w=rng.normal(size=150))
        for unit in (1, 0.45359237):
            assert ENDOGENOUS in (verdict(frame.assign(x=frame.x * unit)) or ""), (seed, unit)


@pytest.mark.parametrize(
    "clusters",
    [((500, 25, 149), (7000, 0, 1)), ((3000, 60, 75), (6500, 130, 75)), ((98, 1, 149), (999, 0, 1))],
    ids=["one far value", "two clusters", "one missing code"],
)
def test_a_copy_among_cents_in_single_precision_with_a_gap_between_them_is_refused(clusters):
    for seed in range(20):
        rng = np.random.default_rng([43, seed])
        x = np.concatenate([rng.normal(middle, spread, size) for middle, spread, size in clusters])
        cents = pd.DataFrame({"x": x.round(2), "z": (0.79 * x).round(2)}).astype(np.float32)
        frame = cents.assign(y=rng.normal(size=150), w=rng.normal(size=150))
        for unit in (1, 0.45359237):
            assert ENDOGENOUS in (verdict(frame.assign(x=frame.x * unit)) or ""), (seed, unit)


@pytest.mark.parametrize(("middle", "spread"), [(20, 4), (500, 50), (6000, 600)])
def test_a_copy_among_cents_in_single_precision_is_refused_once_centred_or_raised(middle, spread):
    for seed in range(10):
        rng = np.random.default_rng([47, seed])
        x = rng.normal(middle, spread, 150)
        cents = pd.DataFrame({"x": x.round(2), "z": (0.79 * x).round(2)}).astype(np.float32).astype(float)
        frame = cents.assign(y=rng.normal(size=150), w=rng.normal(size=150))
        centred, raised = frame.x - frame.x.mean(), frame.x + 10 * spread
        for there in (frame.assign(x=centred), frame.assign(x=raised), frame.assign(x=raised, z=frame.z + 10 * spread)):
            assert ENDOGENOUS in (verdict(there) or ""), seed


def test_a_copy_among_cents_in_single_precision_is_refused_at_either_end_of_what_a_level_hides():
    """Loaded at 200 times the spread, where the step is under single precision's own share of the number, and centred
    from under 3 times, where the least error is the one that shows it."""
    for seed in range(10):
        rng = np.random.default_rng([49, seed])
        for middle, spread, centred in ((6000, 30, False), (5000, 1800, True)):
            x = rng.normal(middle, spread, 150)
            cents = pd.DataFrame({"x": x.round(2), "z": (0.79 * x).round(2)}).astype(np.float32).astype(float)
            there = (cents - cents.mean() if centred else cents).assign(y=rng.normal(size=150), w=rng.normal(size=150))
            assert ENDOGENOUS in (verdict(there) or ""), (seed, middle)


def test_a_copy_of_ten_different_prices_in_single_precision_is_refused():
    for seed in range(10):
        rng = np.random.default_rng([48, seed])
        x = np.tile(rng.permutation(np.arange(100, 6000, 600)) / 100 + rng.uniform(0, 5, 10), 12)
        cents = pd.DataFrame({"x": x.round(2), "z": (0.79 * x).round(2)}).astype(np.float32)
        assert ENDOGENOUS in (verdict(cents.assign(y=rng.normal(size=120), w=rng.normal(size=120))) or ""), seed


def test_a_copy_of_a_few_prices_that_span_many_steps_is_refused_at_any_level():
    for seed in range(5):
        rng = np.random.default_rng([44, seed])
        x = rng.choice(rng.uniform(1, 60, 7), 120)
        frame = pd.DataFrame({"y": rng.normal(size=120), "x": x.round(2), "w": rng.normal(size=120)})
        frame["z"] = (0.79 * x).round(2)
        for level in (0, 1e5):
            there = frame.assign(x=frame.x + level, z=frame.z + level)
            assert ENDOGENOUS in (verdict(there) or ""), (seed, level)


def test_a_variable_near_the_endogenous_regressor_by_more_than_its_rounding_is_allowed_in_any_units():
    for seed in range(5):
        rng = np.random.default_rng([45, seed])
        x = rng.uniform(0, 60, 120)
        z = (x + rng.uniform(-0.45, 0.45, 120)).round()
        frame = pd.DataFrame({"y": rng.normal(size=120), "x": x, "w": rng.normal(size=120), "z": z})
        assert [verdict(frame.assign(z=z * unit)) for unit in (1, *UNITS)] == [None] * (1 + len(UNITS)), seed


def test_a_rounded_product_seldom_past_1_is_refused_in_any_units_in_a_large_file():
    for seed in range(4):
        rng = np.random.default_rng([46, seed])
        x, w = rng.uniform(-0.9, 0.9, 20_000), rng.integers(0, 2, 20_000) * 1.0
        x[rng.choice(20_000, 40, replace=False)] = rng.uniform(5, 90, 40)
        z = (x * w).round()
        assert np.unique(z).size >= 10
        frame = pd.DataFrame({"y": rng.normal(size=20_000), "x": x, "w": w, "z": z})
        for unit in (1, 0.45359237):
            assert ENDOGENOUS in (verdict(frame.assign(z=z * unit)) or ""), (seed, unit)


def test_a_rounded_product_of_the_endogenous_regressor_and_a_dummy_is_refused_in_any_units():
    rng = np.random.default_rng(40)
    x, w = rng.uniform(1, 9, 40) * rng.choice([-1, 1], 40), np.arange(40) % 2 * 1.0
    # Every 16th row where the product isn't 0 is read first, and these are 1 step from 0, which rounding could make 0.
    x[[1, 33]] = 1.2, -0.8
    frame = pd.DataFrame({"y": rng.normal(size=40), "x": x, "w": w, "z": (x * w).round()})
    assert frame.z.nunique() >= 10
    for unit in (1, *UNITS):
        found = verdict(frame.assign(x=x * unit)), verdict(frame.assign(z=frame.z * unit))
        assert all(ENDOGENOUS in (each or "") for each in found), (unit, found)
