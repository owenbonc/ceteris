import time

import numpy as np
import pandas as pd
import pytest

from ceteris_engine.built_from import built_from

ROWS = 2000
# A row the first pass on a few rows doesn't read, so only the check on every row sees it.
OFF = ROWS - 2


def rng(seed: int) -> np.random.Generator:
    return np.random.default_rng(seed)


def one_row_off(column: pd.Series, by: float = 1) -> pd.Series:
    off = column.astype(float).copy()
    off[OFF] += by
    return off


def test_a_loaded_interaction_with_a_dummy_rare_on_a_few_rows_is_built_from_the_focus(wage1):
    frame = wage1.assign(educ_nonwhite=wage1.educ * wage1.nonwhite)
    assert built_from(frame, ["educ"]) == ["educ_nonwhite"]


def test_both_of_a_mutual_pair_carry_what_is_built_from_either(wage1):
    frame = wage1.assign(male=1 - wage1.female, femeduc=wage1.female * wage1.educ)
    assert built_from(frame, ["male"]) == ["female", "femeduc"]


def test_a_copy_of_the_focus_placed_first_and_the_square_of_either_are_built_from_it(wage1):
    frame = wage1.assign(years=wage1.exper)[["years", *wage1.columns]]
    assert built_from(frame, ["exper"]) == ["years", "expersq"]


def test_a_combination_dummy_is_built_from_the_focus_whatever_categorical_could_also_name_it(wage1):
    status = np.where(wage1.female == 1, "fem", "male") + np.where(wage1.married == 1, "-married", "-single")
    frame = wage1.assign(status=status, marrfem=wage1.female * wage1.married)
    assert built_from(frame, ["female"]) == ["marrfem"]


def test_a_category_that_splits_the_focus_has_its_dummies_and_their_products_built_from_it(wage1):
    female, married = wage1.female, wage1.married
    status = np.where(female == 1, "F", "M") + np.where(married == 1, "m", "s")
    frame = wage1.drop(columns="married").assign(
        status=status,
        st_Mm=(status == "Mm").astype(int),
        st_Fm=(status == "Fm").astype(int),
        st_Fs=(status == "Fs").astype(int),
    )
    frame["Fs_educ"] = frame.st_Fs * frame.educ
    assert built_from(frame, ["female"]) == ["st_Mm", "st_Fm", "st_Fs", "Fs_educ"]


def occupations(female: pd.Series, count: int, seed: int) -> pd.Series:
    """An occupation for each row, every one held by both sexes except the last, which only men hold."""
    drawn = rng(seed).integers(0, count - 1, len(female))
    men = np.flatnonzero(female.to_numpy() == 0)
    drawn[men[::5]] = count - 1
    return pd.Series([f"occ{i}" for i in drawn], index=female.index)


def test_an_occupation_only_men_hold_and_its_siblings_are_controls(wage1):
    occ = occupations(wage1.female, 4, 20)
    frame = wage1.assign(occ=occ, **{name: (occ == name).astype(int) for name in sorted(occ.unique())})
    assert built_from(frame, ["female"]) == []


def test_the_other_regions_beside_a_region_column_are_controls_when_one_region_is_the_focus(wage1):
    region = np.select([wage1.south == 1, wage1.west == 1, wage1.northcen == 1], ["south", "west", "northcen"], "east")
    assert built_from(wage1.assign(region=region), ["south"]) == []


def test_forty_five_occupations_one_held_only_by_men_on_a_hundred_thousand_rows_are_controls():
    female = pd.Series(rng(21).integers(0, 2, 100_000))
    occ = occupations(female, 45, 22)
    frame = pd.DataFrame({"female": female, "occ": occ, **{name: (occ == name).astype(int) for name in occ.unique()}})
    assert built_from(frame, ["female"]) == []


def test_textbook_dummies_and_squares_are_built_from_what_they_are_built_from(wage1):
    female, married = wage1.female, wage1.married
    frame = wage1.assign(marrmale=(1 - female) * married, marrfem=female * married, singfem=female * (1 - married))
    assert built_from(frame, ["female"]) == ["marrmale", "marrfem", "singfem"]
    assert built_from(frame, ["exper"]) == ["expersq"]
    assert built_from(frame, ["educ"]) == []


def test_a_product_with_any_column_of_a_wide_frame_is_built_from_the_focus():
    frame = pd.DataFrame({f"x{i}": rng(i).normal(size=ROWS).round(3) for i in range(70)})
    frame["x0_x64"] = frame.x0 * frame.x64
    assert built_from(frame, ["x0"]) == ["x0_x64"]


def test_a_square_filled_only_in_the_last_rows_is_built_from_the_focus():
    x = pd.Series(rng(1).uniform(1, 30, ROWS).round(2))
    square = (x**2).where(x.index >= ROWS * 0.95)
    assert built_from(pd.DataFrame({"x": x, "z": rng(2).normal(size=ROWS), "xsq": square}), ["x"]) == ["xsq"]


def test_what_a_one_to_one_form_of_the_focus_is_built_from_is_hidden_too(wage1, wooldridge_data):
    assert built_from(wage1, ["expersq"]) == ["exper"]
    ceosal1 = wooldridge_data("ceosal1")
    assert built_from(ceosal1, ["sales"]) == ["lsales"]
    assert built_from(ceosal1, ["lsales"]) == ["sales"]


def test_affine_forms_of_the_focus_and_of_its_log_square_or_cube_are_built_from_it(wage1):
    educ = wage1.educ
    frame = pd.DataFrame(
        {
            "educ": educ,
            "months": educ * 12,
            "shifted": educ * 12 + 1,
            "short": 18 - educ,
            "educsq_100": educ**2 / 100,
            "educcu": educ**3,
            "leduc10": np.log10(educ.where(educ > 0)),
            "exper": wage1.exper,
        }
    )
    assert built_from(frame, ["educ"]) == ["months", "shifted", "short", "educsq_100", "educcu", "leduc10"]


def test_the_focus_its_log_square_or_cube_at_a_power_of_ten_rounded_to_whole_numbers_are_built_from_it(wage1):
    frame = wage1.assign(
        esq10=(wage1.exper**2 / 10).round(),
        ecu1000=(wage1.exper**3 / 1000).round(),
        lw100=(100 * wage1.lwage).round(),
        wage10=(10 * wage1.wage).round(),
    )
    assert built_from(frame, ["exper"]) == ["expersq", "esq10", "ecu1000"]
    assert built_from(frame, ["wage"]) == ["lwage", "lw100", "wage10"]
    near = frame.esq10.copy()
    near[wage1.index[wage1.exper == 10][-1]] += 1
    assert built_from(frame.assign(esq10=near), ["exper"]) == ["expersq", "ecu1000"]


def test_whole_number_controls_ids_counts_and_a_controls_rounded_square_are_not_rounded_forms_of_the_focus(wage1):
    frame = wage1.assign(
        femeduc=wage1.female * wage1.educ,
        id=np.arange(len(wage1)),
        count=rng(24).poisson(12, len(wage1)),
        tsq10=(wage1.tenure**2 / 10).round(),
    )
    assert built_from(frame, ["female"]) == ["femeduc"]
    assert built_from(frame, ["femeduc"]) == []
    assert built_from(frame, ["exper"]) == ["expersq"]
    assert built_from(frame, ["wage"]) == ["lwage"]


def test_a_cube_of_a_loaded_square_is_found_through_the_square():
    x = pd.Series(rng(3).uniform(-3, 3, ROWS).round(2))
    frame = pd.DataFrame({"sqcube": (x**2) ** 3, "x": x, "sq": x**2})
    assert built_from(frame, ["x"]) == ["sqcube", "sq"]


def test_numeric_codes_form_combination_dummies_with_the_focus():
    sex, married = rng(5).integers(1, 3, ROWS), rng(6).integers(0, 2, ROWS)
    frame = pd.DataFrame({"sex": sex, "married": married, "marrfem": ((sex == 2) & (married == 1)).astype(int)})
    assert built_from(frame, ["married"]) == ["marrfem"]
    assert built_from(frame, ["sex"]) == ["marrfem"]


def test_a_rounded_column_still_counts_and_rows_with_a_missing_input_dont():
    x = pd.Series(rng(7).uniform(1, 40, ROWS)).round(3)
    z = pd.Series(rng(8).uniform(-5, 5, ROWS)).round(2)
    gappy = x.where(x.index % 7 != 0)
    square = (x**2).round(2)
    square[x.index % 7 == 0] = -1.0
    frame = pd.DataFrame({"x": gappy, "z": z, "xsq": square, "xz": (x * z).round(1), "xk": (x / 1000).round(6)})
    assert built_from(frame, ["x"]) == ["xsq", "xz", "xk"]


def flipped(dummy: pd.Series) -> pd.Series:
    off = dummy.copy()
    off[OFF] = 1 - off[OFF]
    return off


NEAR_MISSES = {
    "square": lambda x, z, d: one_row_off(x**2),
    "cube": lambda x, z, d: one_row_off(x**3),
    "affine": lambda x, z, d: one_row_off(3 * x + 2, by=0.5),
    "log": lambda x, z, d: one_row_off(np.log(x), by=0.2),
    "square root": lambda x, z, d: one_row_off(np.sqrt(x), by=0.1),
    "product": lambda x, z, d: one_row_off(x * z),
    "dummy": lambda x, z, d: flipped((x == 10).astype(int)),
    "combination": lambda x, z, d: flipped(((x == 10) & (d == 1)).astype(int)),
}


@pytest.mark.parametrize("kind", NEAR_MISSES)
def test_a_near_miss_of_each_kind_off_on_one_row_only_is_not_built_from_the_focus(kind):
    x = pd.Series(rng(9).integers(5, 16, ROWS))
    z = pd.Series(rng(10).normal(size=ROWS)).round(2)
    d = pd.Series(rng(11).integers(0, 2, ROWS))
    x[OFF], d[OFF] = 10, 1
    near = NEAR_MISSES[kind](x, z, d)
    frame = pd.DataFrame({"x": x, "z": z, "d": d, "near": near})
    assert built_from(frame, ["x"]) == []
    assert built_from(frame.assign(near=near.drop(OFF)), ["x"]) == ["near"]


def test_controls_their_squares_products_copies_and_correlates_are_not_built_from_the_focus(wage1):
    noise = pd.Series(rng(12).normal(scale=0.5, size=len(wage1))).round(3)
    frame = wage1.assign(
        tenure_exper=wage1.tenure * wage1.exper,
        educ_like=wage1.educ + noise,
        ones=1.0,
        lwage_copy=wage1.lwage,
    )
    assert built_from(frame, ["educ"]) == []


def test_a_copy_of_a_control_that_is_zero_where_the_focus_is_is_not_built_from_the_focus():
    focus = pd.Series(rng(13).integers(0, 2, ROWS))
    leave = (focus * rng(14).uniform(1, 9, ROWS)).round(1)
    frame = pd.DataFrame({"focus": focus, "leave": leave, "leave_copy": leave})
    assert built_from(frame, ["focus"]) == []


def test_tiny_unrelated_columns_are_not_squares_or_products_of_each_other():
    frame = pd.DataFrame(
        {
            "x": rng(15).uniform(1e-5, 3e-4, ROWS),
            "y": rng(16).uniform(1e-9, 9e-8, ROWS),
            "z": rng(17).uniform(1e-9, 9e-8, ROWS),
        }
    )
    assert built_from(frame, ["x"]) == []


def test_a_column_never_present_with_the_focus_and_an_empty_frame_have_nothing_built():
    x = pd.Series(rng(18).uniform(1, 9, ROWS)).round(1)
    frame = pd.DataFrame({"x": x.where(x.index < ROWS / 2), "xsq": (x**2).where(x.index >= ROWS / 2)})
    assert built_from(frame, ["x"]) == []
    assert built_from(frame.iloc[:0], ["x"]) == []
    assert built_from(frame, ["not a column"]) == []


def test_a_hundred_thousand_rows_by_fifty_columns_are_checked_in_seconds():
    generator = rng(19)
    frame = pd.DataFrame({f"x{i}": generator.normal(size=100_000).round(4) for i in range(30)})
    for i in range(18):
        frame[f"d{i}"] = generator.integers(0, 2, 100_000)
    frame["x0sq"] = frame.x0**2
    frame["x0d0"] = frame.x0 * frame.d0
    started = time.perf_counter()
    assert built_from(frame, ["x0"]) == ["x0sq", "x0d0"]
    assert time.perf_counter() - started < 2


def test_ten_hidden_dummies_beside_forty_eight_very_sparse_ones_on_a_hundred_thousand_rows_are_checked_in_seconds():
    generator = rng(23)
    frame = pd.DataFrame({f"h{i}": generator.integers(0, 2, 100_000) for i in range(10)})
    for i in range(48):
        frame[f"s{i}"] = 0
        frame.loc[generator.choice(100_000, 3, replace=False), f"s{i}"] = 1
    started = time.perf_counter()
    assert built_from(frame, [f"h{i}" for i in range(10)]) == []
    assert time.perf_counter() - started < 2
