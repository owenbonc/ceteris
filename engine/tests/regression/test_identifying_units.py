"""How many units a model has under clustered SEs, and how many identify a test's 0/1 terms (P2.2), on seeded designs
whose counts are known by construction."""

import numpy as np
import pandas as pd
import pytest
from regression.reference import PLAIN

from ceteris_engine.regression import diagnose, estimate, iv, panel, refine

UNITS, ROWS = 60, 6
ESTIMATORS = ["ols", "fe", "re", "2sls"]


def design(**dummies: np.ndarray) -> pd.DataFrame:
    """60 firms of 6 rows, each firm in one of 30 regions of two, with an endogenous s, its instrument z and w."""
    rng = np.random.default_rng(1)
    firm = np.repeat(np.arange(UNITS), ROWS)
    z, w, u = rng.normal(size=(3, UNITS * ROWS))
    s = z + u + rng.normal(size=UNITS * ROWS)
    y = s + w + u + rng.normal(size=UNITS)[firm] + rng.normal(size=UNITS * ROWS)
    return pd.DataFrame({"y": y, "s": s, "z": z, "w": w, "firm": firm, "region": firm // 2, **dummies})


def firms(*those: int) -> np.ndarray:
    """1 on every row of these firms."""
    return np.isin(np.repeat(np.arange(UNITS), ROWS), those).astype(float)


def switching(*those: int) -> np.ndarray:
    """1 on the last half of the rows of these firms, so it changes within them and no others."""
    return firms(*those) * (np.tile(np.arange(ROWS), UNITS) >= ROWS // 2)


def spec(kind: str, regressors: list[str], se: str = "cluster", by: str = "firm") -> dict:
    estimator = {"kind": kind}
    if kind in ("fe", "re"):
        estimator["unit"] = "firm"
    if kind == "2sls":
        estimator |= {"endogenous": "s", "instruments": ["z"]}
    clustered = {"clusterBy": by} if se == "cluster" else {}
    return {"outcome": "y", "regressors": ["s", "w", *regressors], "estimator": estimator, "se": se, **clustered}


def ran(frame: pd.DataFrame, model: dict, **test) -> dict:
    kind = model["estimator"]["kind"]
    if kind in ("fe", "re"):
        return panel.run_test(frame, model, test, smaller=frame, **PLAIN)
    if kind == "2sls":
        return iv.run_test(frame, model, test, smaller=frame, **PLAIN)
    if test["kind"] == "nested":
        smaller = test["against"]["spec"]
        return refine.nested_test(frame, model, frame, smaller, against="run", small_sample=False, **PLAIN)
    return refine.restriction_test(frame, model, test, small_sample=False, **PLAIN)


def joint(frame: pd.DataFrame, kind: str, *terms: str, **more) -> int | None:
    model = spec(kind, [term for term in terms if term not in ("s", "w")], **more)
    return ran(frame, model, kind="joint", terms=list(terms))["identifyingUnits"]


@pytest.mark.parametrize("kind", ["ols", "re", "2sls"])
@pytest.mark.parametrize("ones", [4, 9, 10, 51])
def test_a_dummys_count_is_the_units_on_its_scarcer_side_whichever_group_is_the_base(kind, ones):
    d = firms(*range(ones))
    frame = design(d=d, rest=1 - d)
    assert joint(frame, kind, "d") == joint(frame, kind, "rest") == min(ones, UNITS - ones)


@pytest.mark.parametrize("kind", ["ols", "re", "2sls"])
def test_a_unit_on_both_sides_counts_on_each(kind):
    # Five firms are always 1 and three switch, so 8 are ever 1 and 55 ever 0.
    assert joint(design(d=np.maximum(firms(*range(5)), switching(5, 6, 7))), kind, "d") == 8
    # Every firm is ever 1, and seven are ever 0.
    assert joint(design(d=1 - switching(*range(7))), kind, "d") == 7


@pytest.mark.parametrize("moving", [4, 10, 60])
def test_under_fixed_effects_the_units_within_which_a_dummy_changes_count(moving):
    # Twenty firms are 1 throughout, which identify nothing beside the unit effects.
    d = np.maximum(switching(*range(moving)), firms(*range(moving, min(moving + 20, UNITS))))
    frame = design(d=d, rest=1 - d)
    assert joint(frame, "fe", "d") == joint(frame, "fe", "rest") == moving


@pytest.mark.parametrize("kind", ESTIMATORS)
def test_ses_clustered_above_the_unit_count_the_clusters(kind):
    # Firms 0 to 8 lie in regions 0 to 4.
    assert joint(design(d=switching(*range(9))), kind, "d", by="region") == 5


@pytest.mark.parametrize("kind", ESTIMATORS)
def test_several_dummies_take_the_smallest_count(kind):
    frame = design(a=switching(*range(20)), b=switching(*range(15, 22)), c=switching(*range(12, 40)))
    assert joint(frame, kind, "a", "b", "c") == 7
    assert joint(frame, kind, "a", "c") == 20
    assert joint(frame, kind, "w", "b", "s") == 7


@pytest.mark.parametrize("kind", ESTIMATORS)
def test_a_product_of_dummies_is_a_dummy_and_one_with_a_continuous_term_is_not(kind):
    a, b = switching(*range(30)), switching(*range(24, 60))
    b = np.maximum(b, firms(*range(6)) * (np.tile(np.arange(ROWS), UNITS) == 0))
    frame = design(a=a, b=b)
    frame = frame.assign(ab=frame.a * frame.b, aw=frame.a * frame.w)
    assert joint(frame, kind, "ab") == 6
    assert joint(frame, kind, "aw") is None


@pytest.mark.parametrize("kind", ["ols", "re", "2sls"])
def test_a_test_of_all_of_a_categorys_dummies_has_one_count_whichever_group_is_the_base(kind):
    frame = design(a=firms(*range(4)), b=firms(*range(4, 30)), c=firms(*range(30, 60)))
    assert joint(frame, kind, "b", "c") == joint(frame, kind, "a", "c") == joint(frame, kind, "a", "b") == 4
    # Beside a dummy that crosses the category too, whose own scarcer side is 30 firms.
    frame["odd"] = frame.firm % 2.0
    assert joint(frame, kind, "b", "c", "odd") == joint(frame, kind, "odd", "a", "b") == 4
    # And beside products with it, each of which overlaps one of the category's dummies.
    frame = frame.assign(b_odd=frame.b * frame.odd, c_odd=frame.c * frame.odd)
    assert joint(frame, kind, "b", "c", "b_odd", "c_odd") == 4


@pytest.mark.parametrize("kind", ["ols", "re", "2sls"])
def test_a_test_that_two_dummies_are_equal_does_not_count_the_group_they_leave_out(kind):
    frame = design(a=firms(*range(4)), b=firms(*range(4, 24)), c=firms(*range(24, 60)))
    model = spec(kind, ["b", "c"])
    apart = [{"term": "b", "weight": 0.3}, {"term": "c", "weight": -0.3}]
    assert ran(frame, model, kind="linear", combination=apart, value=0)["identifyingUnits"] == 20
    # A term that is no dummy doesn't change that, and one restriction that rests on the group does.
    mixed = [*apart, {"term": "w", "weight": 1}]
    assert ran(frame, model, kind="linear", combination=mixed, value=0)["identifyingUnits"] == 20
    split = frame.assign(c=firms(*range(24, 42)), d=firms(*range(42, 60)))
    rows = [{"combination": each, "value": 0} for each in (apart, [{"term": "d", "weight": 1}])]
    assert ran(split, spec(kind, ["b", "c", "d"]), kind="restrictions", restrictions=rows)["identifyingUnits"] == 4
    both = [{"term": "b", "weight": 1}, {"term": "c", "weight": 1}]
    assert ran(frame, model, kind="linear", combination=both, value=0)["identifyingUnits"] == 4


def test_dummies_that_overlap_have_no_group_they_leave_out():
    # Only 3 firms are 0 on both, but each is tested against rows the other's 0s hold too.
    frame = design(a=firms(*range(35)), b=firms(*range(25, 57)))
    assert joint(frame, "ols", "a", "b") == 25


@pytest.mark.parametrize("kind", ESTIMATORS)
def test_every_kind_of_test_of_terms_has_the_count_and_a_weight_of_0_tests_nothing(kind):
    frame = design(a=switching(*range(4)), b=switching(*range(20, 40)))
    model = spec(kind, ["a", "b"])
    one, other = [{"term": "a", "weight": 1}], [{"term": "b", "weight": 2}, {"term": "a", "weight": 0}]
    restrictions = [{"combination": one, "value": 0}, {"combination": other, "value": 1}]
    assert ran(frame, model, kind="restrictions", restrictions=restrictions)["identifyingUnits"] == 4
    assert ran(frame, model, kind="linear", combination=other, value=0)["identifyingUnits"] == 20
    against = {"runId": "run", "spec": spec(kind, ["b"])}
    assert ran(frame, model, kind="nested", against=against)["identifyingUnits"] == 4


@pytest.mark.parametrize("kind", ESTIMATORS)
def test_only_the_rows_the_model_uses_count(kind):
    frame = design(d=switching(*range(12)))
    frame.loc[frame.firm < 5, "w"] = np.nan
    assert joint(frame, kind, "d") == 7


@pytest.mark.parametrize("kind", ESTIMATORS)
def test_a_test_with_no_dummy_has_no_count_and_one_under_other_ses_says_nothing(kind):
    frame = design(d=switching(*range(4)), rating=1 + switching(*range(4)))
    assert joint(frame, kind, "w") is None
    assert joint(frame, kind, "rating") is None
    model = spec(kind, ["d"], "classical")
    assert "identifyingUnits" not in ran(frame, model, kind="joint", terms=["d"])


def test_the_other_tests_under_clustered_ses_have_no_dummy_to_count():
    frame = design(d=switching(*range(4)))
    reset = diagnose.diagnostic_test(frame, spec("ols", ["d"]), "reset", small_sample=False)
    assert reset["identifyingUnits"] is None
    assert "identifyingUnits" not in diagnose.diagnostic_test(
        frame, spec("ols", ["d"], "HC1"), "reset", small_sample=False
    )
    assert "identifyingUnits" not in diagnose.diagnostic_test(frame, spec("ols", ["d"]), "white", small_sample=False)
    assert ran(frame, spec("2sls", ["d"]), kind="endogeneity")["identifyingUnits"] is None
    assert "identifyingUnits" not in ran(frame, spec("2sls", ["d"], "HC1"), kind="endogeneity")
    # The robust Hausman test clusters under classical SEs too.
    for se in ("cluster", "classical"):
        assert panel.hausman(frame, spec("re", ["d"], se), time=None)["identifyingUnits"] is None


def estimated(frame: pd.DataFrame, model: dict) -> dict:
    kind = model["estimator"]["kind"]
    if kind == "2sls":
        return iv.estimate(frame, model, focus="s", recorded=[], **PLAIN)
    if kind in ("fe", "re"):
        return panel.estimate(frame, model, focus="s", **PLAIN)
    return estimate.estimate(frame, model, focus="s", small_sample=False, **PLAIN)


@pytest.mark.parametrize("kind", ESTIMATORS)
def test_a_result_counts_the_clusters_its_own_rows_fall_in_under_clustered_ses_alone(kind):
    frame = design()
    # 21 firms lose every row: regions 0 to 9 and one firm of region 10, which keeps its other.
    frame.loc[frame.firm < 21, "w"] = np.nan
    # And one firm loses all but one of its rows.
    frame.loc[(frame.firm == 59) & (frame.index % ROWS > 0), "w"] = np.nan
    assert estimated(frame, spec(kind, []))["clusters"] == 39
    assert estimated(frame, spec(kind, [], by="region"))["clusters"] == 20
    assert "clusters" not in estimated(frame, spec(kind, [], "classical"))
