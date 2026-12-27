"""When regressors are collinear: the one decision estimate and diagnose share, judged against exact rational
arithmetic. A design whose columns are exactly dependent is always refused, naming the terms of the exact relation; any
other is estimated up to SOUND; and every VIF given is within vif_tolerance of the exact one."""

from collections.abc import Iterator
from fractions import Fraction

import numpy as np
import pandas as pd
import pytest
from exact import _exactly, _integers, _solve, designs

from ceteris_engine import EngineError
from ceteris_engine.regression.diagnose import diagnose
from ceteris_engine.regression.estimate import collinear_error, estimate
from ceteris_engine.regression.least_squares import orthonormal

# The condition number of the regressors, centered and scaled, below which a design of full rank always estimates.
SOUND = 1e11


def condition(x: np.ndarray) -> float:
    """Of the regressors once centered and scaled."""
    return orthonormal(np.column_stack([np.ones(len(x)), x]))[2]


def vif_tolerance(condition: float) -> float:
    """Relative: 1e-5 up to a condition number of 2.8e9, and beyond it 16 times a double's precision times that
    number, which is 1.6 percent where the regressors count as collinear."""
    return max(1e-5, 16 * np.finfo(float).eps * condition)


def cross_products(x: np.ndarray) -> np.ndarray:
    """Of the constant and each column times a power of two, in whole numbers, counting repeated rows once."""
    rows, counts = np.unique(x, axis=0, return_counts=True)
    whole, _ = _integers(_exactly(np.column_stack([np.ones(len(rows)), rows])))
    return whole.T @ (whole * np.array([int(c) for c in counts], dtype=object)[:, None])


def exact_vifs(x: np.ndarray) -> np.ndarray | None:
    """None when the columns are exactly dependent."""
    products = cross_products(x)
    _, inverse = _solve(products, np.eye(len(products), dtype=object))
    if inverse is None:
        return None
    squares = np.array(
        [Fraction(int(products[j, j])) - Fraction(int(products[0, j]) ** 2, len(x)) for j in range(len(products))]
    )
    return (squares * inverse.diagonal())[1:].astype(float)


def exact_relations(x: np.ndarray) -> list[list[str]]:
    """The terms of each independent set in an exact linear relation, by exact elimination."""
    m = [[Fraction(int(v)) for v in row] for row in cross_products(x)]
    names, pivots, sets = ["const", *_named(x)], [], []
    for j in range(len(m)):
        rank = len(pivots)
        pivot = next((i for i in range(rank, len(m)) if m[i][j]), None)
        if pivot is None:
            found = {j, *(pivots[i] for i in range(rank) if m[i][j])}
            apart = [s for s in sets if not s & found]
            sets = [*apart, found.union(*(s for s in sets if s & found))]
            continue
        m[rank], m[pivot] = m[pivot], m[rank]
        m[rank] = [v / m[rank][j] for v in m[rank]]
        for i in range(len(m)):
            if i != rank and m[i][j]:
                m[i] = [v - m[i][j] * w for v, w in zip(m[i], m[rank], strict=True)]
        pivots.append(j)
    return [[names[i] for i in sorted(s)] for s in sorted(sets, key=min)]


def _named(x: np.ndarray) -> list[str]:
    return [f"x{i}" for i in range(x.shape[1])]


def refusal(x: np.ndarray, *, check: bool = False) -> EngineError | None:
    """Why estimate, or Check's diagnose, refuses a model of noise on x as collinear, or None when it answers."""
    frame = pd.DataFrame(x, columns=_named(x)).assign(y=np.random.default_rng(0).normal(size=len(x)))
    model = {"outcome": "y", "regressors": _named(x), "se": "classical"}
    try:
        if check:
            diagnose(frame, model)
        else:
            estimate(frame, model, focus="x0", small_sample=False, recipes=[], columns={})
    except EngineError as error:
        assert error.kind == "collinear", error.message
        return error
    return None


def vifs(x: np.ndarray) -> np.ndarray:
    frame = pd.DataFrame(x, columns=_named(x)).assign(y=np.random.default_rng(0).normal(size=len(x)))
    result = diagnose(frame, {"outcome": "y", "regressors": _named(x), "se": "classical"})
    return np.array([v["value"] for v in result["vif"]])


def powers(year: np.ndarray, highest: int) -> np.ndarray:
    return np.column_stack([year**p for p in range(1, highest + 1)])


def raw_years(sizes: list[int]) -> Iterator[np.ndarray]:
    """4 to 8 distinct years, as many rows of each, or nearly every row in the first and the last."""
    for first in (1980, 2010):
        for distinct in range(4, 9):
            for n in sizes:
                yield first + np.arange(n) % distinct * 1.0
                between = np.repeat(np.arange(1, distinct - 1), 2)
                ends = np.arange(n - len(between)) % 2 * (distinct - 1)
                yield first + np.concatenate([between, ends]) * 1.0


@pytest.mark.parametrize("n", [200, 5_000, 60_000, 100_000])
def test_a_raw_year_beside_its_square_and_cube_is_never_refused_and_has_its_vifs(n):
    for year in raw_years([n]):
        x = powers(year, 3)
        assert refusal(x) is None, (year.min(), len(np.unique(year)))
        assert vifs(x) == pytest.approx(exact_vifs(x), rel=vif_tolerance(condition(x)))


def test_a_design_of_full_rank_is_never_refused_as_collinear_and_every_vif_given_is_the_exact_one():
    wrong, refused, seen = [], 0, 0
    for design in designs(60):
        difficulty = condition(design.x)
        frame = pd.DataFrame(design.x, columns=_named(design.x)).assign(y=design.y)
        try:
            result = diagnose(frame, {"outcome": "y", "regressors": _named(design.x), "se": "classical"})
        except EngineError as error:
            if error.kind == "collinear" and difficulty < SOUND:
                wrong.append((design.family, difficulty, error.message))
            refused += 1
            continue
        exact, found = exact_vifs(design.x), np.array([v["value"] for v in result["vif"]])
        seen += 1
        if not (np.abs(found - exact) <= vif_tolerance(difficulty) * exact).all():
            wrong.append((design.family, difficulty, found, exact))
    assert seen > 400 > refused
    assert not wrong, (len(wrong), wrong[:3])


def copies(apart: float, n: int = 200) -> np.ndarray:
    """An unrelated regressor, one, and a copy of it moved by noise of SD apart."""
    rng = np.random.default_rng(5)
    unrelated, a, noise = rng.normal(size=(3, n))
    return np.column_stack([unrelated, a, a + apart * noise])


@pytest.mark.parametrize("apart", [1e-2, 1e-5, 1e-7, 1e-9, 1e-10, 1e-11])
def test_near_copies_that_estimate_have_their_vifs(apart):
    x = copies(apart)
    assert refusal(x) is None
    assert vifs(x) == pytest.approx(exact_vifs(x), rel=vif_tolerance(condition(x)))


@pytest.mark.parametrize("apart", [1e-13, 1e-14, 1e-15])
def test_near_copies_alike_to_12_digits_or_more_are_refused_and_named(apart):
    for check in (False, True):
        error = refusal(copies(apart), check=check)
        assert error is not None
        assert error.fields["terms"] == ["x1", "x2"]
        assert error.message.startswith("Perfectly collinear: x1 and x2.")


@pytest.mark.parametrize("apart", 10.0 ** -np.arange(6, 17))
def test_estimate_and_check_agree_on_which_near_copies_are_collinear(apart):
    x = copies(apart)
    assert (refusal(x) is None) == (refusal(x, check=True) is None)


@pytest.mark.parametrize(("apart", "refused"), [(1e-11, False), (1e-13, True)])
def test_repeating_every_row_never_changes_whether_a_model_is_collinear(apart, refused):
    x = copies(apart)
    assert [refusal(np.tile(x, (times, 1))) is not None for times in (1, 25, 500)] == [refused] * 3


def dependent(rng: np.random.Generator) -> Iterator[np.ndarray]:
    """Designs with one or two exact linear relations, beside a sound regressor or a raw year's powers."""
    n = int(rng.choice([20, 200, 3_000]))
    sound = rng.normal(size=n)
    whole = rng.integers(-500, 500, (n, 3)) / 64 + 2.0 ** rng.integers(0, 16) * rng.integers(0, 2, 3)
    yield np.column_stack([whole, whole @ rng.integers(1, 4, 3) + rng.integers(-3, 4), sound])
    yield np.column_stack(
        [sound, sound * 2.0 ** rng.integers(-30, 30), whole[:, 0], np.full(n, rng.choice([0, 0.1, 7]))]
    )
    yield np.column_stack([whole[:, 0], whole[:, 0] + 1])
    region, sex = rng.permutation(np.arange(n) % 4), rng.permutation(np.arange(n) % 2)
    dummies = [(region == r) * 1.0 for r in range(4)] + [(sex == s) * 1.0 for s in range(2)]
    yield np.column_stack([sound, *dummies])
    yield np.column_stack([sound, *dummies[:4], 2 * sound])
    year = rng.integers(1960, 2020) + rng.permutation(np.arange(n) % rng.integers(5, 12)) * 1.0
    since = year.min() + rng.integers(0, 5)
    yield np.column_stack([powers(year, 2), (year - since) ** 2])
    yield np.column_stack([powers(year, 3), (year - since) ** 3])
    yield np.column_stack([powers(year, 3), sound, 2 * sound])
    yield np.column_stack([year, year * (year - 2000), year**2, sound])
    age = rng.integers(20, 60, n) * 1.0
    yield np.column_stack([year, age, year - age, sound])
    yield powers(year.min() + np.arange(n) % 4, 4)


def test_exactly_dependent_columns_are_always_refused_and_named_as_the_exact_relation_has_them():
    rng, wrong, seen = np.random.default_rng(1), [], 0
    for _ in range(40):
        for x in dependent(rng):
            relations = exact_relations(x)
            assert relations
            expected = collinear_error([r if len(r) > 1 else ["const", *r] for r in relations])
            seen += 1
            for check in (False, True):
                error = refusal(x, check=check)
                if (error and (error.message, error.fields)) != (expected.message, expected.fields):
                    wrong.append((expected.fields["terms"], error and error.fields["terms"], x.shape))
    assert seen > 400
    assert not wrong, (len(wrong), seen, wrong[:5])


@pytest.mark.parametrize(("moved", "named"), [(2.0**-36, True), (2.0**-46, False)])
def test_a_term_or_intercept_goes_unnamed_only_where_rounding_could_give_it_its_share_of_the_relation(moved, named):
    """The columns are whole numbers over a power of two, so the relation is exact, and the model is always refused."""
    a, b, c = np.random.default_rng(1).integers(-4, 5, (3, 200)) * 1.0
    for x, small, others in (
        (np.column_stack([a, b, c, a + b + moved * c]), "x2", ["x0", "x1", "x3"]),
        (np.column_stack([a, a + moved]), "const", ["x0", "x1"]),
    ):
        assert exact_relations(x) == [sorted([small, *others])]
        for check in (False, True):
            terms = refusal(x, check=check).fields["terms"]
            assert sorted(terms) == (sorted([small, *others]) if named else others)


@pytest.mark.parametrize("level", [1, 1e2, 1e4, 1e6, 1e9])
def test_a_combination_stored_to_its_last_digits_is_collinear_at_any_level(level):
    """Decimals round when a combination of them is stored, so it is no longer an exact one."""
    rng = np.random.default_rng(3)
    for _ in range(50):
        parts = np.round(level * rng.uniform(0.5, 1.5, 3) + rng.normal(size=(200, 3)), 2)
        x = np.column_stack([parts, parts @ rng.uniform(0.5, 2, 3) + level / 3])
        assert refusal(x) is not None
        assert refusal(np.column_stack([parts[:, 0], parts[:, 0] * 0.1])) is not None


@pytest.mark.parametrize("n", [200, 1_000_000])
def test_a_year_beside_a_rescale_of_it_is_collinear_at_any_number_of_rows(n):
    """Nearly every row in the first year or the last, in order, is where rounding adds up most over the rows."""
    year = np.repeat([2010.0, 2011, 2012, 2013], [n // 2, 2, 2, n // 2 - 4])
    assert refusal(np.column_stack([year, year * 0.1])).fields["terms"] == ["x0", "x1"]


def test_shares_that_add_up_to_a_total_but_for_their_last_digits_make_it_a_constant():
    rng = np.random.default_rng(4)
    shares = np.round(rng.dirichlet(np.ones(12), 300), 3)
    shares[:, -1] = 1 - shares[:, :-1].sum(axis=1)
    total = sum(shares.T)
    assert np.ptp(total) > 0
    assert refusal(np.column_stack([shares[:, 0], total])).fields["terms"] == ["const", "x1"]


@pytest.mark.parametrize("level", [1e6, 1e9, 1e12])
def test_a_regressor_that_varies_in_its_stored_digits_is_never_refused_for_its_level(level):
    x = np.column_stack([level + np.arange(200) % 7, np.arange(200) % 5])
    assert refusal(x) is None
    assert vifs(x) == pytest.approx(exact_vifs(x), rel=1e-5)
