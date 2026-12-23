"""The engine's least squares and the exported script's, judged against exact rational arithmetic on seeded designs
(exact.py). TOLERANCE and ENVELOPE, as test_wald.py states them for the F, state the fit's promise."""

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
from ceteris_engine.regression.estimate import estimate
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
    every row but one exactly has none, since that row's studentized residual is infinite."""
    wrong = []
    for case in judged:
        if case.design.difficulty >= ENVELOPE:
            continue
        frame, regressors = framed(case.design)
        cooks, studentized = case.exact.influence()
        if np.isinf(studentized).any():
            with pytest.raises(EngineError, match="the model fits every other row exactly"):
                diagnose(frame, spec(regressors, "classical"))
            continue
        result = diagnose(frame, spec(regressors, "classical"))
        found = {
            "leverage": (np.array(result["leverage"]), case.exact.leverage().astype(float)),
            "cooks": (np.array(result["cooks"]), cooks),
            "studentized": (np.abs(result["studentized"]), studentized),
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
