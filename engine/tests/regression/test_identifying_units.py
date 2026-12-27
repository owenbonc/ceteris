"""How many units a model has under clustered SEs, and how many identify a test's 0/1 terms (P2.2), on seeded designs
whose counts are known by construction."""

from itertools import combinations, product
from time import perf_counter

import numpy as np
import pandas as pd
import pytest
from regression.reference import PLAIN

from ceteris_engine.regression import diagnose, estimate, iv, panel, refine
from ceteris_engine.regression.identifying_units import identifying_units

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


def dummies(**categories: np.ndarray) -> dict[str, np.ndarray]:
    """A dummy for every group of each category, the bases' included."""
    return {f"{name}{group}": (of == group) * 1.0 for name, of in categories.items() for group in np.unique(of)}


def by_base(columns: dict[str, np.ndarray]) -> list[list[str]]:
    """The columns' names without a base group of each category, for every choice of them."""
    names = list(columns)
    return [[x for x in names if x not in bases] for bases in product(*[[x for x in names if x[0] == c] for c in "ab"])]


@pytest.mark.parametrize("kind", ["ols", "re", "2sls"])
def test_two_categories_in_one_test_have_one_count_whichever_group_of_each_is_the_base(kind):
    # a0 is firms 0 to 2. b1 never occurs in a1 nor b2 in a2, and each is commoner than the group it does occur in. A
    # row of nine firms of that group has neither, so 12 firms are in neither a1 nor b1 on some row.
    firm, row = np.repeat(np.arange(UNITS), ROWS), np.tile(np.arange(ROWS), UNITS)
    a = np.where(firm < 3, 0, 1 + firm % 2)
    most = (row > 0) | (firm > 20)
    b1, b2 = ((a == 0) & (row < 4)) | ((a == 2) & most), ((a == 0) & (row > 1)) | ((a == 1) & most)
    columns = dummies(a=a)
    frame = design(**columns, b1=b1 * 1.0, b2=b2 * 1.0)
    for base in columns:
        assert joint(frame, kind, *[x for x in columns if x != base], "b1", "b2") == 3, base


@pytest.mark.parametrize("kind", ["ols", "re", "2sls"])
def test_a_group_of_one_dummy_beyond_another_counts_as_the_group_two_leave_out_does(kind):
    # Of 60 firms, a0 is 20 and b1 is 37 of the others, so three are neither.
    frame = design(**dummies(a=np.repeat(np.arange(UNITS), ROWS) >= 20), b1=firms(*range(20, 57)))
    frame = frame.rename(columns={"aFalse": "a0", "aTrue": "a1"})
    assert joint(frame, kind, "a0", "b1") == joint(frame, kind, "a1", "b1") == 3


def test_under_fixed_effects_two_groups_together_count_where_fewer_units_move_between_them():
    # Firms 0 to 29 move between groups 0 and 1, 30 to 56 between 2 and 3, and three from group 1 to group 2.
    firm, late = np.repeat(np.arange(UNITS), ROWS), np.tile(np.arange(ROWS), UNITS) >= ROWS // 2
    columns = dummies(a=np.select([firm < 30, firm < 57], [late, 2 + late], 1 + late))
    for base in columns:
        assert joint(design(**columns), "fe", *[x for x in columns if x != base]) == 3, base


def fewest(tested: np.ndarray, clusters: np.ndarray, units: np.ndarray | None) -> int:
    """The fewest clusters behind any 0/1 column that is a sum of the constant and tested, each of them tried."""
    rows, at = np.unique(np.c_[np.ones(len(tested)), tested], axis=0, return_inverse=True)
    basis = []
    for i in range(len(rows)):
        if np.linalg.matrix_rank(rows[[*basis, i]]) > len(basis):
            basis.append(i)
    sums = rows @ np.linalg.solve(rows[basis], np.array(list(product([0, 1], repeat=len(basis)))).T)
    counts = []
    for column in sums.T[(np.isclose(sums, 0) | np.isclose(sums, 1)).all(axis=0)]:
        ones = pd.Series(column.round()[at.ravel()] == 1)
        if ones.nunique() == 2:
            counted = ones if units is None else ones.groupby(units).transform("nunique") > 1
            counts.append(len(np.unique(clusters[counted])))
    return min(counts)


@pytest.mark.parametrize("within", [False, True])
@pytest.mark.parametrize("products", [False, True])
def test_no_choice_of_bases_changes_the_count_which_is_the_fewest_there_are(within, products):
    rng, tried = np.random.default_rng(8), 0
    while tried < 150:
        firm = np.repeat(np.arange(rng.integers(12, 40)), rng.integers(2, 7))
        # Most firms keep one group of each category, some of which few or no rows share.
        a, b = (
            np.where(
                rng.random(len(firm)) < rng.choice([0.05, 0.3]),
                rng.integers(0, groups, len(firm)),
                rng.choice(groups, len(firm), p=rng.dirichlet(np.full(groups, 0.5)))[firm],
            )
            for groups in ((3, 2) if products else rng.integers(2, 5, 2))
        )
        b = np.where((a == 0) & (b == 0), 1, b)
        columns, regions = dummies(a=a, b=b), firm // rng.integers(1, 3)
        models = []
        for held in by_base(columns):
            crossed = [columns[x] * columns[z] for x in held for z in held if x[0] < z[0]] if products else []
            models.append(np.array([*(columns[x] for x in held), *crossed]).T)
        # A dummy that repeats others, as a product of two groups that never meet does, is in no model.
        whole = [np.c_[np.ones(len(firm)), x] for x in models if x.size]
        if len(whole) < 2 or any(np.linalg.matrix_rank(x) < x.shape[1] for x in whole):
            continue
        units = firm if within else None
        least = fewest(models[0], regions, units)
        # Fixed effects estimate no term that never changes within a firm.
        if least == 0:
            continue
        tried += 1
        counts = {identifying_units(pd.DataFrame(x), np.eye(x.shape[1]), regions, units) for x in models}
        assert counts == {least}, (tried, counts)


def crossed(sizes: list[int], traits: int, base: tuple[int, ...]) -> np.ndarray:
    """Each 0/1 trait and each product of two, for clusters of one row, sizes of them in each cell of the traits."""
    cells = np.repeat(np.arange(len(sizes)), sizes)
    own = [(cells >> (traits - 1 - i) & 1) != of for i, of in enumerate(base)]
    return np.array([*own, *(a & b for a, b in combinations(own, 2))]).T * 1.0


@pytest.mark.parametrize(
    ("traits", "sizes", "count"),
    # The pairs can't set one cell apart, only groups of them: with three traits, the two scarce cells together.
    [(3, {2: 4, 5: 4}, 8), (4, {7: 4, 8: 4}, 32)],
)
def test_traits_crossed_in_pairs_have_one_count_whichever_way_each_is_coded(traits, sizes, count):
    sizes = [sizes.get(cell, 12) for cell in range(2**traits)]
    for base in product([0, 1], repeat=traits):
        for order in (1, -1):
            tested = crossed(sizes, traits, base)[:, ::order]
            rows, weights = np.arange(len(tested)), np.eye(tested.shape[1])
            assert identifying_units(pd.DataFrame(tested), weights, rows) == count, (base, order)
    assert fewest(tested, rows, None) == count


def test_the_count_ends_in_time_with_dozens_of_dummies_that_hardly_overlap():
    # A search without a bound takes minutes here.
    flags = np.random.default_rng(0).random((150, 60)) < 0.03
    started = perf_counter()
    count = identifying_units(pd.DataFrame(flags * 1.0), np.eye(60), np.arange(150))
    assert count == flags.sum(axis=0).min()
    assert perf_counter() - started < 10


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
