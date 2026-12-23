"""When a Wald F can be computed: the engine's rule and the exported script's, judged against exact rational arithmetic
on seeded designs (exact.py), of OLS, fixed effects and random effects. TOLERANCE and the envelope state the rule's
promise."""

from collections.abc import Callable
from typing import NamedTuple

import numpy as np
import pandas as pd
import pytest
from exact import SE_TYPES, Design, Exact, designs, transformed

from ceteris_engine import EngineError
from ceteris_engine.export import export_python
from ceteris_engine.regression.estimate import Sample, estimate, ols, wald
from ceteris_engine.regression.panel import _results

# Every F given is this close to the exact one: relative, or absolute for an F below 1.
TOLERANCE = 1e-5
# The F is given whenever the exact one exists and the condition number of the regressors (centered and scaled) times
# the ratio of the outcome's SD to the smallest residual SD is below this.
ENVELOPE = 1e7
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
    left: int  # the error variance's degrees of freedom

    @property
    def few(self) -> bool:
        """Whether the tested effects only some clusters' rows identify are as many as those clusters, or more."""
        d = self.design
        lone = d.family == "leverage" and self.spare < 1e-8 and d.restrictions[:, 1].any() and len(d.restrictions) > 1
        return self.se == "cluster" and (d.few or bool(lone))

    @property
    def inside(self) -> bool:
        """Whether the rule promises to give the F when there is one."""
        keep = self.design.keep
        if self.se == "cluster" and keep is not None and keep.any():
            return self.difficulty < CLUSTERED_RE_ENVELOPE and keep.min() >= CLUSTERED_RE_KEEP
        return self.difficulty < ENVELOPE


type Answer = float | str  # the F, or the reason there is none


def _condition(design: Design) -> float:
    """Of what the model fits, its columns net of the constant and scaled."""
    x = design.x - design.x.mean(axis=0)
    if design.keep is not None:
        x, constant = transformed(x, design.groups, design.keep), design.keep
        if constant.any():
            x = x - np.outer(constant, constant @ x / (constant @ constant))
    return np.linalg.cond(x / np.linalg.norm(x, axis=0))


@pytest.fixture(scope="module")
def judged() -> list[Judged]:
    cases = []
    for design in designs(EACH):
        exact = Exact(design)
        difficulty = _condition(design) * design.spread
        spare = min(int(v) / exact.det for v in exact.spare)
        types = SE_TYPES if design.keep is None else ["classical", "cluster"]
        cases += [Judged(design, se, exact.f(se), difficulty, spare, exact.left) for se in types]
    return cases


def engine_f(case: Judged) -> Answer:
    d = case.design
    try:
        if d.keep is None:
            results, restrictions = ols(d.y, _exog(d), case.se, d.groups), d.restrictions
        else:
            y, x, restrictions = _panel_data(d)
            results = _results(Sample(y, x, d.groups, {}), d.keep, case.se, left=case.left, df=d.groups.max())
        return wald(results, restrictions, d.values)["statistic"]
    except EngineError as refused:
        assert refused.kind == "no-test"
        return refused.message
    except np.linalg.LinAlgError:
        return np.nan  # a rule that breaks on infinite scores gave an undefined F


def _panel_data(design: Design) -> tuple[pd.Series, pd.DataFrame, np.ndarray]:
    """The outcome, the regressors and the restrictions on them, without the constant fixed effects doesn't have."""
    x = pd.DataFrame(_exog(design), columns=["const", *map(str, range(design.x.shape[1]))])
    if design.keep.any():
        return pd.Series(design.y), x, design.restrictions
    return pd.Series(design.y), x.drop(columns="const"), design.restrictions[:, 1:]


def _exog(design: Design) -> np.ndarray:
    return np.column_stack([np.ones(len(design.y)), design.x])


@pytest.fixture(scope="module")
def script() -> dict:
    """The names an exported script defines before its first run."""
    empty = {"name": "p", "datasets": [], "threads": [], "runs": [], "pipelines": {}, "recipes": {}}
    names = {"__file__": __file__, "__name__": "analysis"}
    exec(compile(export_python(empty), "analysis.py", "exec"), names)
    return names


@pytest.fixture(scope="module", params=["engine", "script"])
def f_of(request) -> Callable[[Judged], Answer]:
    if request.param == "engine":
        return engine_f
    script = request.getfixturevalue("script")

    def script_f(case: Judged) -> Answer:
        d = case.design
        try:
            if d.keep is None:
                results, restrictions = script["ols"](d.y, _exog(d), case.se, d.groups), d.restrictions
            else:
                y, x, restrictions = _panel_data(d)
                results = script["panel_ols"](y, x, d.groups, d.keep, case.se, case.left, d.groups.max())
            result = script["wald_or_why"](results, restrictions, d.values)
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


def test_no_f_is_ever_infinite_or_undefined(answers):
    assert not _named([(case, f) for case, f in answers if not isinstance(f, str) and not np.isfinite(f)])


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


@pytest.mark.parametrize(
    ("se", "name", "example"),
    [
        ("classical", "classical", ""),
        ("cluster", "clustered", "the outcome is the same for everyone in two of the groups dummies mark, or "),
        ("HC3", "HC3", "the outcome is the same for everyone in two of the groups dummies mark, or "),
    ],
)
def test_the_reason_names_the_ses_as_the_app_does_and_suggests_nothing(se, name, example):
    rng = np.random.default_rng(1)
    a = rng.normal(size=60)
    # Under every SE type an F of near copies this close is rounding.
    x = np.column_stack([np.ones(60), a, a + 1e-12 * rng.normal(size=60)])
    with pytest.raises(EngineError) as raised:
        wald(ols(a + rng.normal(size=60), x, se, np.arange(60) // 3), np.eye(3)[1:])
    assert raised.value.kind == "no-test"
    assert raised.value.message == (
        f"The outcome or these terms vary too little for {name} SEs to test them, as when {example}one term is almost "
        "an exact combination of others."
    )


def test_random_effects_that_keep_almost_nothing_give_the_exact_f_or_the_reason_beside_a_group_that_never_changes(f_of):
    """Outside their envelope: dummies for the last row of each of three groups' units, the third's outcome always 0."""
    units, last = np.repeat(np.arange(12), 3), np.tile([0, 0, 1], 12)
    x = np.column_stack([(units % 3 == group) * last * 1.0 for group in range(3)])
    rng, given, left_out = np.random.default_rng(0), 0, 0
    for keep in np.repeat(10.0 ** np.arange(-6, -2), 25):
        y = np.where(units % 3 < 2, rng.normal(size=36), 0)
        design = Design("fixed group", y, x, units, np.eye(4)[1:], np.zeros(3), 1.0, np.full(36, keep))
        exact = Exact(design)
        f = f_of(Judged(design, "cluster", exact.f("cluster"), 1.0, 1.0, exact.left))
        if isinstance(f, str):
            assert f.startswith("The outcome or these terms vary too little for clustered SEs to test them")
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
    f = f_of(Judged(design, se, exact.f(se), 1.0, 1.0, exact.left))
    assert f == pytest.approx(exact.f(se), rel=TOLERANCE)
