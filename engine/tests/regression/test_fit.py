"""The engine's least squares and the exported script's, judged against exact rational arithmetic on seeded designs
(exact.py). TOLERANCE and ENVELOPE, as test_wald.py states them for the F, state the fit's promise: every SE, t and p
given is this close to the exact one, and an SE is given whenever the exact one isn't zero and the design is inside the
envelope."""

import json
from collections.abc import Iterator
from fractions import Fraction
from typing import NamedTuple

import numpy as np
import pandas as pd
import pytest
from exact import SE_TYPES, Design, Exact, designs
from scipy import stats
from test_wald import EACH, ENVELOPE, TOLERANCE

from ceteris_engine import EngineError
from ceteris_engine.regression.diagnose import diagnose, diagnostic_test
from ceteris_engine.regression.estimate import estimate, fit, wald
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


def framed(design: Design) -> tuple[pd.DataFrame, list[str]]:
    regressors = [f"x{i}" for i in range(design.x.shape[1])]
    return pd.DataFrame(design.x, columns=regressors).assign(y=design.y, firm=design.groups), regressors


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
        linear = restriction_test(frame, model, test, small_sample=True)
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


def test_a_sound_se_inside_the_envelope_is_never_left_out(answers):
    sound = [c for c in columns(answers) if c.variance and c.case.design.difficulty < ENVELOPE]
    assert len(sound) > 10_000
    missing = [column.named() for column in sound if "unavailable" in column.found]
    assert not missing, (len(missing), len(sound), missing[:3])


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
    """Leverage, Cook's distance and the studentized residual per row, and each regressor's VIF."""
    wrong = []
    for case in judged:
        if case.design.difficulty >= ENVELOPE:
            continue
        frame, regressors = framed(case.design)
        result = diagnose(frame, spec(regressors, "classical"))
        cooks, studentized = case.exact.influence()
        # A residual studentized by rows the model fits exactly is infinite.
        some = np.isfinite(studentized)
        found = {
            "leverage": (np.array(result["leverage"]), case.exact.leverage().astype(float)),
            "cooks": (np.array(result["cooks"]), cooks),
            "studentized": (np.abs(result["studentized"])[some], studentized[some]),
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
