import time
from collections import Counter
from collections.abc import Callable
from itertools import permutations

import numpy as np
import pandas as pd
import pytest

import ceteris_engine.built_from as check
from ceteris_engine.built_from import built_from, relations

ROWS = 2000
# A row the first pass on a few rows doesn't read, so only the check on every row sees it.
OFF = ROWS - 2


def built(frame: pd.DataFrame, focus: list[str]) -> list[str]:
    return built_from(frame, focus)["built"]


def rng(seed: int) -> np.random.Generator:
    return np.random.default_rng(seed)


def one_row_off(column: pd.Series, by: float = 1) -> pd.Series:
    off = column.astype(float).copy()
    off[OFF] += by
    return off


type Build = Callable[[Callable[[str], pd.DataFrame]], pd.DataFrame]


MAIN = ["wage", "educ", "exper", "tenure", "female", "married", "nonwhite", "south", "west", "northcen"]


def base(data: Callable[[str], pd.DataFrame]) -> pd.DataFrame:
    return data("wage1")[MAIN]


def regions(frame: pd.DataFrame) -> np.ndarray:
    return np.select([frame.south == 1, frame.west == 1, frame.northcen == 1], ["S", "W", "NC"], "NE")


def wage1_with(**made: Callable[[pd.DataFrame], object]) -> Build:
    """WAGE1's main columns with each new column made from them, in order."""

    def build(data: Callable[[str], pd.DataFrame]) -> pd.DataFrame:
        frame = base(data).copy()
        for name, make in made.items():
            frame[name] = make(frame)
        return frame

    return build


def present_on(count: int, column: pd.Series) -> pd.Series:
    return column.astype(float).where(column.index < count)


def synthetic(**made: Callable[[pd.DataFrame], object]) -> Build:
    """2,000 rows: x to 2 decimals, z, a 0/1 d and a three-category text g; then each new column made from them."""

    def build(_: Callable[[str], pd.DataFrame]) -> pd.DataFrame:
        frame = pd.DataFrame(
            {
                "x": rng(30).uniform(1, 30, ROWS).round(2),
                "z": rng(31).normal(size=ROWS).round(2),
                "d": rng(32).integers(0, 2, ROWS),
                "g": np.array(["a", "b", "c"])[np.arange(ROWS) % 3],
            }
        )
        for name, make in made.items():
            frame[name] = make(frame)
        return frame

    return build


def occupations3(text: bool) -> Build:
    """Nurse women only, clerk both sexes, miner men only."""

    def build(data: Callable[[str], pd.DataFrame]) -> pd.DataFrame:
        frame = base(data).copy()
        draw = rng(33).random(len(frame))
        occ = np.where(
            frame.female == 1, np.where(draw < 0.4, "nurse", "clerk"), np.where(draw < 0.5, "clerk", "miner")
        )
        if text:
            frame["occ"] = occ
        for name in ("nurse", "clerk", "miner"):
            frame[name] = (occ == name).astype(int)
        return frame

    return build


def regions3(text: bool) -> Build:
    """South, west and north (WAGE1's northcen and east together), as text and as dummies."""

    def build(data: Callable[[str], pd.DataFrame]) -> pd.DataFrame:
        frame = base(data).drop(columns="northcen")
        region = np.select([frame.south == 1, frame.west == 1], ["S", "W"], "N")
        if text:
            frame["region"] = region
        return frame.assign(reg_W=(region == "W").astype(int), reg_N=(region == "N").astype(int))

    return build


def statuses(text: bool, dummies: bool) -> Build:
    """Sex by marital status, which splits sex, instead of married."""

    def build(data: Callable[[str], pd.DataFrame]) -> pd.DataFrame:
        frame = base(data)
        status = np.where(frame.female == 1, "F", "M") + np.where(frame.married == 1, "m", "s")
        frame = frame.drop(columns="married")
        if text:
            frame["status"] = status
        if dummies:
            frame = frame.assign(**{f"st_{s}": (status == s).astype(int) for s in ("Mm", "Fm", "Fs")})
        return frame

    return build


def with_rows(rows: list[int], **values: list[float]) -> Build:
    """WAGE1's main columns and numeric columns present only on the given rows."""

    def build(data: Callable[[str], pd.DataFrame]) -> pd.DataFrame:
        frame = base(data).copy()
        for name, on in values.items():
            frame[name] = np.nan
            frame.loc[frame.index[rows], name] = on
        return frame

    return build


def as_shipped(data: Callable[[str], pd.DataFrame]) -> pd.DataFrame:
    return data("wage1")


def ceosal1(data: Callable[[str], pd.DataFrame]) -> pd.DataFrame:
    return data("ceosal1")


def first_rows_copy(count: int) -> Build:
    return wage1_with(first=lambda f: f.educ.where(f.index < count, rng(34).integers(0, 20, len(f))))


def rounded(top: int, missing_tenth: bool = False) -> Build:
    """y, a number to 2 decimals, and yr, y rounded to whole numbers: top values; or top where y is present and one
    more only where it isn't."""

    def build(data: Callable[[str], pd.DataFrame]) -> pd.DataFrame:
        y = pd.Series(rng(41).uniform(0.51, top + 0.49, ROWS)).round(2)
        frame = synthetic(y=lambda _: y, yr=lambda _: y.round())(data)
        if missing_tenth:
            frame["y"] = y.where(y.index % 10 != 0)
            frame["yr"] = frame.yr.where(y.index % 10 != 0, top + 1)
        return frame

    return build


SIX_OCCUPATIONS = ["occ", "occ_clerk", "occ_labor", "occ_manager", "occ_nurse", "occ_sales", "occ_teacher"]


def six_occupations(data: Callable[[str], pd.DataFrame]) -> pd.DataFrame:
    frame = base(data).copy()
    occ = rng(35).choice(["clerk", "sales", "manager", "teacher", "labor"], size=len(frame))
    frame["occ"] = np.where((frame.female == 1) & (rng(36).random(len(frame)) < 0.1), "nurse", occ)
    return frame.assign(**{f"occ_{k}": (frame.occ == k).astype(int) for k in sorted(set(frame.occ))})


def retired_men(data: Callable[[str], pd.DataFrame]) -> pd.DataFrame:
    frame = base(data).copy()
    status = rng(37).choice(["employed", "unemployed", "retired"], size=len(frame))
    women = frame.female.to_numpy() == 1
    status[women] = np.where(rng(38).random(women.sum()) < 0.5, "employed", "unemployed")
    return frame.assign(status=status, **{f"st_{k}": (status == k).astype(int) for k in ("employed", "retired")})


def regions4(data: Callable[[str], pd.DataFrame]) -> pd.DataFrame:
    frame = base(data)
    region = regions(frame)
    return frame.assign(region=region, **{f"reg_{k}": (region == k).astype(int) for k in ("S", "W", "NC", "NE")})


def one_sided_occupations(data: Callable[[str], pd.DataFrame]) -> pd.DataFrame:
    """Four occupations each held by one sex only, two for each: a category column that splits sex."""
    frame = base(data).copy()
    draw = rng(39).random(len(frame)) < 0.5
    occ = np.where(frame.female == 1, np.where(draw, "nurse", "teacher"), np.where(draw, "miner", "driver"))
    return frame.assign(**{name: (occ == name).astype(int) for name in ("nurse", "teacher", "miner", "driver")})


def textbook(data: Callable[[str], pd.DataFrame]) -> pd.DataFrame:
    f = base(data)
    return f.assign(
        marrmale=(1 - f.female) * f.married, marrfem=f.female * f.married, singfem=f.female * (1 - f.married)
    )


def three_marital_statuses(data: Callable[[str], pd.DataFrame]) -> pd.DataFrame:
    """married coded 0 single, 1 married, 2 divorced; single women narrow female by married's 0."""
    f = base(data).copy()
    f["married"] = np.where((f.married == 0) & (rng(40).random(len(f)) < 0.3), 2, f.married)
    return f.assign(singfem=((f.female == 1) & (f.married == 0)).astype(int))


def coded_sex(data: Callable[[str], pd.DataFrame]) -> pd.DataFrame:
    sex, married = rng(5).integers(1, 3, ROWS), rng(6).integers(0, 2, ROWS)
    return pd.DataFrame({"sex": sex, "married": married, "marrfem": ((sex == 2) & (married == 1)).astype(int)})


def status_codes(data: Callable[[str], pd.DataFrame]) -> pd.DataFrame:
    f = base(data)
    return f.assign(status=1 + f.female * 2 + f.married)


def text_id(data: Callable[[str], pd.DataFrame]) -> pd.DataFrame:
    f = base(data)
    return f.assign(person=[f"p{i:04d}" for i in range(len(f))], const=1, id=np.arange(len(f)))


def controls(data: Callable[[str], pd.DataFrame]) -> pd.DataFrame:
    w = data("wage1")
    return w.assign(
        femeduc=w.female * w.educ,
        id=np.arange(len(w)),
        count=rng(24).poisson(12, len(w)),
        tsq10=(w.tenure**2 / 10).round(),
        tenure_exper=w.tenure * w.exper,
        educ_like=w.educ + pd.Series(rng(12).normal(scale=0.5, size=len(w))).round(3),
        ones=1.0,
        lwage_copy=w.lwage,
    )


def flag(rows: list[int]) -> Build:
    def build(data: Callable[[str], pd.DataFrame]) -> pd.DataFrame:
        frame = base(data).copy()
        frame["flag"] = 0
        frame.loc[frame.index[rows], "flag"] = 1
        return frame

    return build


def multiples(**scales: float) -> Build:
    """y, a number to 2 decimals from 1 to 1,000, and z; then each new column round(scale * y)."""
    y = pd.Series(rng(43).uniform(1, 1000, ROWS)).round(2)
    made = {name: (lambda f, k=k: (k * f.y).round()) for name, k in scales.items()}
    return synthetic(y=lambda _: y, **made)


def twelve_just_beyond_half(data: Callable[[str], pd.DataFrame]) -> pd.DataFrame:
    """round(12 * y), one more on a row where 12y is 0.3 past a whole number, so 0.7 from it."""
    frame = multiples(y12=12)(data)
    row = frame.index[(frame.y < 100) & ((12 * frame.y % 1).between(0.28, 0.3))][0]
    frame.loc[row, "y12"] += 1
    return frame


def status_rows(count: int) -> Build:
    """count rows of sex and its three status dummies beside single men, cycling through the four statuses."""

    def build(_: Callable[[str], pd.DataFrame]) -> pd.DataFrame:
        status = np.array(["Mm", "Ms", "Fm", "Fs"])[np.arange(count) % 4]
        frame = pd.DataFrame({"female": (np.char.startswith(status, "F")).astype(int)})
        return frame.assign(**{f"st_{s}": (status == s).astype(int) for s in ("Mm", "Fm", "Fs")})

    return build


def nurses_and_status(data: Callable[[str], pd.DataFrame]) -> pd.DataFrame:
    frame = statuses(text=False, dummies=True)(data)
    return frame.assign(nurse=((frame.female == 1) & (rng(48).random(len(frame)) < 0.3)).astype(int))


SEX_MISSING_FIFTH = wage1_with(
    sex=lambda f: f.female.astype(float).where(f.index % 5 != 0),
    tag=lambda f: np.where(f.index % 5 == 0, "u", np.where(f.female == 1, "w", None)),
)


def split_into(count: int, text: bool) -> Build:
    """20,000 rows: a 0/1 sex and a column of count categories, each held by one sex only."""

    def build(_: Callable[[str], pd.DataFrame]) -> pd.DataFrame:
        cell = rng(44).integers(0, count, 20_000)
        return pd.DataFrame(
            {"female": cell % 2, "cell": [f"c{i}" for i in cell] if text else cell, "x": rng(45).normal(size=cell.size)}
        )

    return build


def with_smsa(**made: Callable[[pd.DataFrame], object]) -> Build:
    def build(data: Callable[[str], pd.DataFrame]) -> pd.DataFrame:
        frame = data("wage1")[[*MAIN, "smsa"]].copy()
        for name, make in made.items():
            frame[name] = make(frame)
        return frame

    return build


WOMEN_WAGE = wage1_with(
    fw=lambda f: f.female * f.wage, lfw=lambda f: np.log(f.fw.where(f.fw > 0)), lwage=lambda f: np.log(f.wage)
)


def four_educ_values(_: Callable[[str], pd.DataFrame]) -> pd.DataFrame:
    """educ in {8, 12, 16, 20} and in {10, 12, 16}, with round(educ / 4) and round(1.3 * educ) one value per educ."""
    educ = np.array([8, 12, 16, 20])[np.arange(ROWS) % 4]
    other = np.array([10, 12, 16])[np.arange(ROWS) % 3]
    return pd.DataFrame(
        {
            "educ": educ,
            "e4": np.round(educ / 4),
            "x": rng(50).normal(size=ROWS),
            "e3": other,
            "e13": np.round(1.3 * other),
        }
    )


def narrowed_by_text(data: Callable[[str], pd.DataFrame]) -> pd.DataFrame:
    """Married women, with married as text, so only the narrowing builds them."""
    frame = base(data).copy()
    frame["mar"] = np.where(frame.married == 1, "yes", "no")
    frame["fm"] = frame.female * frame.married
    return frame.drop(columns="married")


def group_missing_on_a_one(data: Callable[[str], pd.DataFrame]) -> pd.DataFrame:
    """Married women, with married as text and missing on one of them, so not all their 1s lie where it is yes."""
    frame = narrowed_by_text(data)
    frame.loc[frame.index[(frame.fm == 1).to_numpy()][0], "mar"] = None
    return frame


def single_precision_multiple(_: Callable[[str], pd.DataFrame]) -> pd.DataFrame:
    """c = round(1e8 * log h) stored as float32, each row off by more than 28: only 2^-22 of c covers it. Too few rows
    for a line."""
    h = np.array([303, 4045, 7737, 11033, 14550, 18142, 21671, 25515, 29347, 33040, 36611])
    return pd.DataFrame({"h": h, "c": np.round(1e8 * np.log(h)).astype(np.float32)})


def others(focus: str, *more: str) -> list[str]:
    return [c for c in MAIN if c != focus] + list(more)


# One row per case: the frame and how its columns are made, the focus, the columns, and whether rule 5 must hide them.
# Hide rows are built columns that must not leak; show rows are controls that must not be hidden by coincidence.
CASES: list[tuple[str, Build, str | list[str], list[str], bool]] = [
    # Through Pyodide and the Bridge too (host.test.ts), first three of each direction.
    (
        "product with a dummy rare on most rows",
        wage1_with(educ_nonwhite=lambda f: f.educ * f.nonwhite),
        "educ",
        ["educ_nonwhite"],
        True,
    ),
    (
        "a mutual pair and what either builds",
        wage1_with(male=lambda f: 1 - f.female, femeduc=lambda f: f.female * f.educ),
        "male",
        ["female", "femeduc"],
        True,
    ),
    (
        "a copy placed first and the square",
        lambda d: d("wage1").assign(years=lambda w: w.exper)[["years", *d("wage1").columns]],
        "exper",
        ["years", "expersq"],
        True,
    ),
    ("a column present on 2 rows", with_rows([3, 100], sparse=[7.5, 1.25]), "educ", others("educ", "sparse"), False),
    (
        "west, a region, under south with 3 regions",
        regions3(text=True),
        "south",
        ["west", "region", "reg_W", "reg_N"],
        False,
    ),
    (
        "3 occupations, one women only, one men only",
        occupations3(text=True),
        "female",
        ["occ", "nurse", "clerk", "miner"],
        False,
    ),
    # Products, powers, logs and constant multiples.
    ("female times educ", wage1_with(fe=lambda f: f.female * f.educ), "female", ["fe"], True),
    ("educ times exper", wage1_with(ee=lambda f: f.educ * f.exper), "educ", ["ee"], True),
    (
        "educ squared, educ times 10",
        wage1_with(sq=lambda f: f.educ**2, e10=lambda f: f.educ * 10),
        "educ",
        ["sq", "e10"],
        True,
    ),
    (
        "log wage to 6 decimals, twice log wage",
        wage1_with(l6=lambda f: np.log(f.wage).round(6), l2=lambda f: 2 * np.log(f.wage)),
        "wage",
        ["l6", "l2"],
        True,
    ),
    ("WAGE1's float32 lwage", as_shipped, "wage", ["lwage"], True),
    (
        "wage over 1000, float32 1.07 wage",
        wage1_with(k=lambda f: f.wage / 1000, f32=lambda f: (f.wage * 1.07).astype(np.float32).astype(float)),
        "wage",
        ["k", "f32"],
        True,
    ),
    ("square root of wage (the focus is its square)", wage1_with(r=lambda f: np.sqrt(f.wage)), "wage", ["r"], True),
    ("exp(educ/10)", wage1_with(e=lambda f: np.exp(f.educ / 10)), "educ", ["e"], True),
    ("round(wage), 22 values", wage1_with(r=lambda f: f.wage.round()), "wage", ["r"], True),
    ("round(exper squared / 10)", wage1_with(e=lambda f: (f.exper**2 / 10).round()), "exper", ["e"], True),
    (
        "fixpoint: educ squared times exper, its log",
        wage1_with(
            sq=lambda f: f.educ**2, sqx=lambda f: f.sq * f.exper, lsq=lambda f: np.log(f.sq.where(f.sq > 0)).round(6)
        ),
        "educ",
        ["sq", "sqx", "lsq"],
        True,
    ),
    (
        "female times educ missing on every 7th row",
        wage1_with(fe=lambda f: (f.female * f.educ).where(f.index % 7 != 0)),
        "female",
        ["fe"],
        True,
    ),
    (
        "a copy of educ present on the first 20 rows only",
        wage1_with(c=lambda f: present_on(20, f.educ)),
        "educ",
        ["c"],
        True,
    ),
    ("the focus a one-to-one form of exper", as_shipped, "expersq", ["exper"], True),
    ("the focus the log of sales", ceosal1, "lsales", ["sales"], True),
    ("the focus sales, its log", ceosal1, "sales", ["lsales"], True),
    (
        "female times wage and its log, on women only",
        WOMEN_WAGE,
        "female",
        ["fw", "lfw"],
        True,
    ),
    (
        "wage and its log beside the log of female times wage",
        WOMEN_WAGE,
        "female",
        ["wage", "lwage"],
        False,
    ),
    ("educ for women only", wage1_with(c=lambda f: f.educ.where(f.female == 1)), "female", ["c"], False),
    (
        "married beside married for women only, named as built from female",
        wage1_with(mw=lambda f: f.married.where(f.female == 1)),
        ["female", "mw"],
        ["married"],
        False,
    ),
    (
        "educ for the married only",
        wage1_with(c=lambda f: f.educ.where(f.married == 1)),
        "married",
        ["c", "educ"],
        False,
    ),
    # Dummies, combinations and category columns.
    (
        "1 + female, 1 - female",
        wage1_with(sex=lambda f: 1 + f.female, male=lambda f: 1 - f.female),
        "female",
        ["sex", "male"],
        True,
    ),
    ("sex as text", wage1_with(sex=lambda f: np.where(f.female == 1, "F", "M")), "female", ["sex"], True),
    (
        "a region's dummy, 0 where the text region focus is missing, and the loaded regions",
        wage1_with(region=lambda f: pd.Series(regions(f)).where(f.index % 9 != 0), r_south=lambda f: f.south),
        "region",
        ["r_south", "south", "west", "northcen"],
        True,
    ),
    (
        "a region's dummy and the loaded regions under a text region",
        wage1_with(region=regions, r_south=lambda f: (f.region == "S").astype(int)),
        "region",
        ["r_south", "south", "west", "northcen"],
        True,
    ),
    (
        "married women, married men",
        wage1_with(mf=lambda f: f.married * f.female, mm=lambda f: f.married * (1 - f.female)),
        "female",
        ["mf", "mm"],
        True,
    ),
    ("single women beside married women and men", textbook, "female", ["marrmale", "marrfem", "singfem"], True),
    ("the same under married", textbook, "married", ["marrmale", "marrfem", "singfem"], True),
    ("single women when married has three codes", three_marital_statuses, "female", ["singfem"], True),
    ("married women by a 1/2 sex code, under married", coded_sex, "married", ["marrfem"], True),
    ("married women by a 1/2 sex code, under sex", coded_sex, "sex", ["marrfem"], True),
    (
        "a text status that splits sex",
        statuses(text=True, dummies=True),
        "female",
        ["status", "st_Mm", "st_Fm", "st_Fs"],
        True,
    ),
    (
        "status dummies without the text",
        statuses(text=False, dummies=True),
        "female",
        ["st_Mm", "st_Fm", "st_Fs"],
        True,
    ),
    ("a status coded 1 to 4", status_codes, "female", ["status"], True),
    (
        "four occupations each held by one sex",
        one_sided_occupations,
        "female",
        ["nurse", "teacher", "miner", "driver"],
        True,
    ),
    ("6 occupations, nurse women only", six_occupations, "female", SIX_OCCUPATIONS, False),
    ("retired men only", retired_men, "female", ["status", "st_employed", "st_retired"], False),
    ("4 regions under south: south's copy", regions4, "south", ["reg_S"], True),
    (
        "4 regions under south: the others",
        regions4,
        "south",
        ["region", "reg_W", "reg_NC", "reg_NE", "west", "northcen"],
        False,
    ),
    ("3 regions as dummies only", regions3(text=False), "south", ["west", "reg_W", "reg_N"], False),
    ("3 occupations as dummies only", occupations3(text=False), "female", ["nurse", "clerk", "miner"], False),
    (
        "west beside a south-or-west dummy",
        wage1_with(sunbelt=lambda f: f.south | f.west),
        "south",
        ["west", "sunbelt"],
        False,
    ),
    ("a 0/1 present on 2 rows", with_rows([3, 100], note=[0, 1]), "female", others("female", "note"), False),
    ("a one-row flag", flag([5]), "female", ["flag"], False),
    ("a two-row flag", flag([5, 9]), "educ", ["flag"], False),
    # Controls.
    (
        "WAGE1 as shipped under female",
        as_shipped,
        "female",
        others("female", "lwage", "expersq", "tenursq", "numdep", "smsa", "profocc"),
        False,
    ),
    (
        "WAGE1 as shipped under educ",
        as_shipped,
        "educ",
        others("educ", "lwage", "expersq", "tenursq", "numdep", "smsa", "profocc"),
        False,
    ),
    ("WAGE1 as shipped under exper: the square", as_shipped, "exper", ["expersq"], True),
    (
        "WAGE1 as shipped under exper: the rest",
        as_shipped,
        "exper",
        others("exper", "lwage", "tenursq", "numdep"),
        False,
    ),
    ("a constant, a number id and a text id", text_id, "female", ["const", "id", "person"], False),
    ("equal to educ on the first 20 rows, random after", first_rows_copy(20), "educ", ["first"], False),
    ("equal to educ on the first 400 rows, random after", first_rows_copy(400), "educ", ["first"], False),
    (
        "controls, an id, a count, a control's rounded square, a correlate",
        controls,
        "educ",
        ["id", "count", "tsq10", "tenure_exper", "educ_like", "ones", "lwage_copy"],
        False,
    ),
    ("the same under educ: the interaction", controls, "educ", ["femeduc"], True),
    ("the same under female: the interaction", controls, "female", ["femeduc"], True),
    (
        "the same under female: the rest",
        controls,
        "female",
        ["id", "count", "tsq10", "tenure_exper", "educ_like"],
        False,
    ),
    # One row either side of every threshold.
    ("a line on 12 rows", synthetic(c=lambda f: present_on(12, 3 * f.x + 1)), "x", ["c"], True),
    ("a line on 11 rows", synthetic(c=lambda f: present_on(11, 3 * f.x + 1)), "x", ["c"], False),
    ("a product on 10 rows", synthetic(c=lambda f: present_on(10, f.x * f.z)), "x", ["c"], True),
    ("a product on 9 rows", synthetic(c=lambda f: present_on(9, f.x * f.z)), "x", ["c"], False),
    (
        "x times a column present on even rows, something else on odd ones",
        synthetic(
            zh=lambda f: f.z.where(f.index % 2 == 0),
            c=lambda f: (f.x * f.z).where(f.index % 2 == 0, rng(42).normal(size=ROWS)),
        ),
        "x",
        ["c"],
        False,
    ),
    (
        "a category's dummy on 13 rows (3 categories)",
        synthetic(c=lambda f: present_on(13, (f.g == "a").astype(int))),
        "g",
        ["c"],
        True,
    ),
    (
        "a category's dummy on 12 rows (3 categories)",
        synthetic(c=lambda f: present_on(12, (f.g == "a").astype(int))),
        "g",
        ["c"],
        False,
    ),
    ("y rounded, 10 values", rounded(10), "y", ["yr"], True),
    ("y rounded, 9 values", rounded(9), "y", ["yr"], False),
    (
        "y rounded, 9 values where y is present, a tenth where it isn't",
        rounded(9, missing_tenth=True),
        "y",
        ["yr"],
        True,
    ),
    # A rounded multiple by any constant, the constant found from the data.
    (
        "round(k * y) for k = 12, 7, 2.5, 0.3",
        multiples(y12=12, y7=7, y25=2.5, y03=0.3),
        "y",
        ["y12", "y7", "y25", "y03"],
        True,
    ),
    (
        "round(y / k) for k = 12, 7, 2.5, 0.3",
        multiples(d12=1 / 12, d7=1 / 7, d25=1 / 2.5, d03=1 / 0.3),
        "y",
        ["d12", "d7", "d25", "d03"],
        True,
    ),
    (
        "round(7 * log y), round(y squared / 7)",
        lambda d: multiples()(d).assign(l7=lambda f: (7 * np.log(f.y)).round(), q7=lambda f: (f.y**2 / 7).round()),
        "y",
        ["l7", "q7"],
        True,
    ),
    ("round(-12 * y)", multiples(ym12=-12), "y", ["ym12"], True),
    ("a rounded line: round(2 * wage) + 5", wage1_with(r=lambda f: (2 * f.wage).round() + 5), "wage", ["r"], True),
    ("round(12 * wage)", wage1_with(w12=lambda f: (12 * f.wage).round()), "wage", ["w12"], True),
    (
        "round(12 * y) off by 1 on one row",
        lambda d: multiples(y12=12)(d).assign(y12=lambda f: one_row_off(f.y12)),
        "y",
        ["y12"],
        False,
    ),
    ("round(12 * y) 0.7 off on one row, beyond a half and y's rounding", twelve_just_beyond_half, "y", ["y12"], False),
    # Category columns of any size that split the focus.
    ("51 text categories, each held by one sex", split_into(51, text=True), "female", ["cell"], True),
    ("51 whole-number codes, each held by one sex", split_into(51, text=False), "female", ["cell"], True),
    ("200 text categories, each held by one sex", split_into(200, text=True), "female", ["cell"], True),
    ("2000 text categories, each held by one sex", split_into(2000, text=True), "female", ["cell"], True),
    ("educ as text", wage1_with(educ_text=lambda f: [f"y{e}" for e in f.educ]), "educ", ["educ_text"], True),
    # Narrowing: some row of the group where the dummy is 0 must have the narrowing column present.
    (
        "married women, with married missing on single women",
        wage1_with(
            mf=lambda f: f.married * f.female, married=lambda f: f.married.where((f.female == 0) | (f.married == 1))
        ),
        "female",
        ["mf"],
        False,
    ),
    ("a one-row flag under educ, narrowed by a value only it has in its group", flag([5]), "educ", ["flag"], True),
    (
        "the log of x taking three values with decimals",
        synthetic(x3=lambda f: 0.5 + f.index % 3, lx=lambda f: np.log(f.x3)),
        "x3",
        ["lx", "g"],
        True,
    ),
    (
        "a column of 1s present on women only",
        wage1_with(w1=lambda f: f.female.where(f.female == 1)),
        "female",
        ["w1"],
        False,
    ),
    (
        "a line in x on its rows, something else on a second name's rows where x is missing",
        synthetic(
            xh=lambda f: f.x.where(f.index % 2 == 1),
            w=lambda f: f.z.where(f.index % 2 == 0),
            c=lambda f: (3 * f.x + 1).where(f.index % 2 == 1, rng(47).normal(size=ROWS).round(2)),
        ),
        ["xh", "w"],
        ["c"],
        False,
    ),
    ("women in the south or west", wage1_with(sw=lambda f: f.female * (f.south | f.west)), "female", ["sw"], False),
    ("female under sex, missing on every fifth row", SEX_MISSING_FIFTH, "sex", ["female"], True),
    ("one text value on women, another only where sex is missing", SEX_MISSING_FIFTH, "sex", ["tag"], False),
    (
        "status dummies beside a women-only occupation: the dummies",
        nurses_and_status,
        "female",
        ["st_Mm", "st_Fm", "st_Fs"],
        True,
    ),
    ("status dummies beside a women-only occupation: the occupation", nurses_and_status, "female", ["nurse"], False),
    (
        "status dummies, one infinite on every tenth row",
        lambda d: statuses(text=False, dummies=True)(d).assign(
            st_Fs=lambda f: f.st_Fs.where(f.index % 10 != 0, np.inf)
        ),
        "female",
        ["st_Mm", "st_Fm", "st_Fs"],
        True,
    ),
    (
        "status dummies, one missing on every tenth row",
        lambda d: statuses(text=False, dummies=True)(d).assign(st_Fs=lambda f: f.st_Fs.where(f.index % 10 != 0)),
        "female",
        ["st_Mm", "st_Fm", "st_Fs"],
        True,
    ),
    (
        "status dummies on 13 rows, one too few for their 4 patterns",
        status_rows(13),
        "female",
        ["st_Mm", "st_Fm", "st_Fs"],
        False,
    ),
    ("status dummies on 14 rows", status_rows(14), "female", ["st_Mm", "st_Fm", "st_Fs"], True),
    (
        "the log of female times wage, minus infinity for men",
        wage1_with(fw=lambda f: f.female * f.wage, lfw=lambda f: np.log(f.fw.where(f.fw > 0)).fillna(-np.inf)),
        "female",
        ["fw", "lfw"],
        True,
    ),
    # A one-to-one recode of a whole-number column is a rename, whatever its form or count (5.1).
    ("a fourth power of a whole-number educ", wage1_with(e4p=lambda f: f.educ**4), "educ", ["e4p"], True),
    (
        "round(educ / 4) and round(1.3 * educ) giving each educ value its own",
        four_educ_values,
        ["educ", "e3"],
        ["e4", "e13"],
        True,
    ),
    ("a narrowed dummy whose group is missing on one of its 1s", group_missing_on_a_one, "female", ["fm"], False),
    ("a rounded multiple stored in single precision, on 11 rows", single_precision_multiple, "h", ["c"], True),
    # Not inferred (SPEC 5.1): each shows until its recipe is named.
    (
        "single women with only married loaded",
        wage1_with(sf=lambda f: f.female * (1 - f.married)),
        "female",
        ["sf"],
        False,
    ),
    ("a bin: round(educ / 4)", wage1_with(e4=lambda f: (f.educ / 4).round()), "educ", ["e4"], False),
    ("a centred interaction", wage1_with(ce=lambda f: (f.educ - 12) * f.exper), "educ", ["ce"], False),
    ("a threshold dummy", wage1_with(hs=lambda f: (f.educ >= 12).astype(int)), "educ", ["hs"], False),
    (
        "a product with a factor that isn't loaded",
        wage1_with(
            ez=lambda f: f.educ * pd.Series(rng(46).normal(size=len(f))).round(2), e2t=lambda f: f.educ**2 * f.tenure
        ),
        "educ",
        ["ez", "e2t"],
        False,
    ),
    ("a triple product", wage1_with(eet=lambda f: f.educ * f.exper * f.tenure), "educ", ["eet"], False),
    (
        "a combination across two other columns",
        with_smsa(fms=lambda f: f.female * f.married * f.smsa),
        "female",
        ["fms"],
        False,
    ),
    (
        "a reciprocal and a fourth power of a number with decimals",
        wage1_with(inv=lambda f: 1 / f.wage, w4=lambda f: f.wage**4),
        "wage",
        ["inv", "w4"],
        False,
    ),
    ("a status coded with fractions", wage1_with(st=lambda f: 1.5 + f.female * 2 + f.married), "female", ["st"], False),
]


# Per frame and focus, every column a hide row lists: anything else hidden in that frame is a false hide.
HIDDEN = {
    (id(build), str(focus)): {
        c for b, f, columns, hide in (row[1:] for row in CASES) if hide and (b, f) == (build, focus) for c in columns
    }
    for _, build, focus, _, _ in CASES
}


@pytest.mark.parametrize(("build", "focus", "columns", "hide"), [pytest.param(*c[1:], id=c[0]) for c in CASES])
def test_battery(build: Build, focus: str | list[str], columns: list[str], hide: bool, wooldridge_data):
    frame = build(wooldridge_data)
    assert set(columns) <= set(frame.columns)
    hidden = set(built(frame, focus if isinstance(focus, list) else [focus]))
    assert {c: c in hidden for c in columns} == dict.fromkeys(columns, hide)
    assert hidden <= HIDDEN[id(build), str(focus)]


def test_the_hidden_set_is_the_same_whatever_the_order_of_the_columns():
    """Three women narrowed by a yes/no column, beside a near-unique text column narrowing them on too few rows."""
    female = np.r_[np.ones(30), np.zeros(30)].astype(int)
    g2 = np.zeros(60, dtype=int)
    g2[[0, 1, 2, *range(30, 45)]] = 1
    g1 = np.arange(60) + 1
    g1[[0, 1, 2, 30]] = 0
    frame = pd.DataFrame(
        {
            "female": female,
            "g1": [f"v{v}" for v in g1],
            "g2": np.where(g2 == 1, "yes", "no"),
            "c": female * g2,
            "x": rng(6).normal(size=60),
        }
    )
    assert {tuple(built(frame[list(order)], ["female"])) for order in permutations(frame.columns)} == {("c",)}
    assert built(frame.drop(columns="g2"), ["female"]) == []


def test_a_combination_dummy_is_built_from_the_focus_whatever_categorical_could_also_name_it(wage1):
    status = np.where(wage1.female == 1, "fem", "male") + np.where(wage1.married == 1, "-married", "-single")
    frame = wage1.assign(status=status, marrfem=wage1.female * wage1.married)
    assert built(frame, ["female"]) == ["status", "marrfem"]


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
    assert built(frame, ["female"]) == ["status", "st_Mm", "st_Fm", "st_Fs", "Fs_educ"]


def occupations(female: pd.Series, count: int, seed: int) -> pd.Series:
    """An occupation for each row, every one held by both sexes except the last, which only men hold."""
    drawn = rng(seed).integers(0, count - 1, len(female))
    men = np.flatnonzero(female.to_numpy() == 0)
    drawn[men[::5]] = count - 1
    return pd.Series([f"occ{i}" for i in drawn], index=female.index)


def test_an_occupation_only_men_hold_and_its_siblings_are_controls(wage1):
    occ = occupations(wage1.female, 4, 20)
    frame = wage1.assign(occ=occ, **{name: (occ == name).astype(int) for name in sorted(occ.unique())})
    assert built(frame, ["female"]) == []


def test_forty_five_occupations_one_held_only_by_men_on_a_hundred_thousand_rows_are_controls():
    female = pd.Series(rng(21).integers(0, 2, 100_000))
    occ = occupations(female, 45, 22)
    frame = pd.DataFrame({"female": female, "occ": occ, **{name: (occ == name).astype(int) for name in occ.unique()}})
    assert built(frame, ["female"]) == []


def test_a_product_with_any_column_of_a_wide_frame_is_built_from_the_focus():
    frame = pd.DataFrame({f"x{i}": rng(i).normal(size=ROWS).round(3) for i in range(70)})
    frame["x0_x64"] = frame.x0 * frame.x64
    assert built(frame, ["x0"]) == ["x0_x64"]


def test_a_square_filled_only_in_the_last_rows_is_built_from_the_focus():
    x = pd.Series(rng(1).uniform(1, 30, ROWS).round(2))
    square = (x**2).where(x.index >= ROWS * 0.95)
    assert built(pd.DataFrame({"x": x, "z": rng(2).normal(size=ROWS), "xsq": square}), ["x"]) == ["xsq"]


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
    assert built(frame, ["educ"]) == ["months", "shifted", "short", "educsq_100", "educcu", "leduc10"]


def test_the_focus_its_log_square_or_cube_times_a_constant_rounded_to_whole_numbers_are_built_from_it(wage1):
    frame = wage1.assign(
        esq10=(wage1.exper**2 / 10).round(),
        ecu1000=(wage1.exper**3 / 1000).round(),
        lw100=(100 * wage1.lwage).round(),
        wage10=(10 * wage1.wage).round(),
    )
    assert built(frame, ["exper"]) == ["expersq", "esq10", "ecu1000"]
    assert built(frame, ["wage"]) == ["lwage", "lw100", "wage10"]
    near = frame.esq10.copy()
    near[wage1.index[wage1.exper == 10][-1]] += 3
    # Without the rounded cube, which the near miss still splits.
    assert built(frame.assign(esq10=near).drop(columns="ecu1000"), ["exper"]) == ["expersq"]


def test_whole_number_controls_ids_counts_and_a_controls_rounded_square_are_not_rounded_forms_of_the_focus(wage1):
    frame = wage1.assign(
        femeduc=wage1.female * wage1.educ,
        id=np.arange(len(wage1)),
        count=rng(24).poisson(12, len(wage1)),
        tsq10=(wage1.tenure**2 / 10).round(),
    )
    assert built(frame, ["female"]) == ["femeduc"]
    assert built(frame, ["femeduc"]) == []
    assert built(frame, ["exper"]) == ["expersq"]
    assert built(frame, ["wage"]) == ["lwage"]


@pytest.mark.parametrize("level", [0, 1e7, 1e10, 1e13])
def test_a_line_of_the_focus_is_built_from_it_and_other_columns_arent_at_any_level(level):
    x, z = np.round(512 * rng(36).normal(size=(2, ROWS))) / 512
    frame = pd.DataFrame({"x": x + level, "line": 3 - 2 * x, "z": z + level, "near": x + z / 16 - level})
    assert built(frame, ["x"]) == ["line"]


@pytest.mark.parametrize("unit", [1e-300, 0.45359237, 1e300])
def test_a_rounded_form_of_the_focus_is_built_from_it_in_any_units(unit):
    x = pd.Series(rng(37).uniform(1, 40, ROWS)).round(3)
    frame = pd.DataFrame(
        {"x": x, "cents": (2 * x).round(2) * unit, "single": (3 * x).astype(np.float32).astype(float) * unit}
    )
    assert built(frame, ["x"]) == ["cents", "single"]


def test_numbers_worked_out_or_stored_in_single_precision_are_built_from_the_focus_at_any_level():
    x = rng(38).normal(0, 50, ROWS)
    for level in (0, 1e4, 5e6, 9e6, 1.5e7, 2e7):
        frame = pd.DataFrame({"x": x, "stored": (x + level).astype(np.float32).astype(float)})
        assert built(frame, ["x"]) == ["stored"], level
    x, z = rng(39).normal(size=(2, ROWS))
    frame = pd.DataFrame({"x": x, "z": z, "worked": (x * z + 6).astype(np.float32).astype(float) - 6})
    # On 60 rows no two of its values are one, as if it were only stored in single precision.
    assert built(frame, ["x"]) == built(frame[:60], ["x"]) == ["worked"]


def test_a_level_that_leaves_a_double_few_digits_hides_no_copy():
    x = rng(51).normal(size=ROWS)
    assert built(pd.DataFrame({"x": x, "far": x + 1e15}), ["x"]) == ["far"]


def test_a_near_copy_within_what_storage_in_single_precision_loses_is_not_built_from_a_focus_in_double():
    x, noise = rng(49).normal(size=(2, 60))
    assert built(pd.DataFrame({"x": x + 1000, "near": x + 3e-5 * noise}), ["x"]) == []


def test_a_log_is_built_from_a_focus_in_steps_wider_than_its_least_value():
    income = 100.0 * rng(40).integers(0, 300, ROWS) + 1
    frame = pd.DataFrame(
        {"income": income, "ln": np.log(income), "log10": np.log10(income), "cut": np.log(income).round(3)}
    )
    assert built(frame, ["income"]) == ["ln", "log10", "cut"]


def test_a_column_whose_only_finite_value_is_zero_is_built_from_nothing():
    d = rng(41).integers(0, 2, ROWS)
    with np.errstate(divide="ignore"):
        frame = pd.DataFrame({"x": rng(42).normal(size=ROWS), "d": d, "ld": np.log(d)})
    assert built(frame, ["x"]) == []


def test_a_rounded_copy_with_few_values_is_built_from_the_focus():
    x = rng(54).uniform(2.5, 3.3, ROWS)
    assert built(pd.DataFrame({"x": x, "tenths": x.round(1)}), ["x"]) == ["tenths"]


@pytest.mark.parametrize("unit", [1, 1e-3, 0.45359237, 1e300])
def test_a_rounded_copy_in_other_units_of_a_rounded_focus_is_built_from_it(unit):
    """What pay was in whole dollars, or in cents that single precision stored, beside the same in another currency."""
    for seed in range(5):
        pay, other = rng([60, seed]).uniform(0, 40, (2, ROWS))
        whole = pd.DataFrame({"x": pay.round(), "copy": (0.79 * pay).round() * unit, "other": other.round() * unit})
        single = pd.DataFrame({"x": pay.round(2), "copy": (0.79 * pay).round(2), "other": other.round(2)})
        single = single.astype(np.float32).astype(float) * [1, unit, unit]
        line = pd.DataFrame({"x": pay, "copy": ((2 * pay).round() + 5) * unit, "other": other})
        for frame in (whole, single, line):
            assert built(frame, ["x"]) == ["copy"], seed


@pytest.mark.parametrize("rows", [10, 11])
def test_a_rounded_multiple_on_ten_rows_is_built_from_the_focus(rows):
    x = rng(61).uniform(0, 3000, rows)
    assert built(pd.DataFrame({"x": x, "whole": (0.79 * x).round()}), ["x"]) == ["whole"]


def test_a_code_for_a_missing_value_that_two_columns_share_builds_neither_from_the_other():
    x, z = rng(62).integers(0, 2, (2, ROWS)) * 1.0
    x[:20] = z[:20] = 99999
    pay = rng(63).uniform(0, 40, ROWS).round(2)
    copy = (0.79 * pay).round(2)
    pay[:20] = copy[:20] = 99999
    frame = pd.DataFrame({"x": x, "z": z, "pay": pay, "copy": copy})
    assert built(frame, ["x"]) == []
    assert built(frame, ["pay"]) == ["copy"]


@pytest.mark.parametrize(("least", "most"), [(1950, 2000), (4100, 4200), (9000, 9200)])
def test_cents_in_single_precision_far_from_zero_beside_their_spread_are_built_from_the_unrounded_focus(least, most):
    for seed in range(5):
        price = rng([64, seed]).uniform(least, most, 5000)
        cents = price.round(2).astype(np.float32)
        for copy in (cents, cents * 0.45359237, cents * np.float32(0.45359237), cents.astype(float) * 0.45359237):
            assert built(pd.DataFrame({"x": price, "cents": copy}), ["x"]) == ["cents"], (seed, copy[0])


def test_a_rounded_multiple_on_ten_rows_is_built_from_the_focus_whatever_else_is_loaded():
    x = np.array([0, 130, 270, 410, 560, 700, 810, 930, 1050, 1200])
    frame = pd.DataFrame({"x": x, "tens": 10 * x})
    assert built(frame, ["x"]) == built(frame.assign(other=np.arange(10) ** 2), ["x"]) == ["tens"]


@pytest.mark.parametrize("kind", ["int64", "Int32", "Float64", "float32"])
def test_a_product_whose_other_column_holds_its_code_for_a_missing_value_is_built_from_the_focus(kind):
    educ, tenure, missing = rng(65).integers(6, 20, ROWS), rng(66).integers(1, 9, ROWS), np.arange(ROWS) % 20 == 0
    frame = pd.DataFrame({"educ": educ, "tenure": tenure, "both": educ * tenure}).astype(kind)
    frame.loc[missing, ["tenure", "both"]] = 99999
    assert built(frame, ["educ"]) == ["both"]


def test_a_product_in_other_units_whose_other_column_shares_its_code_counts_when_asked():
    educ, tenure, missing = rng(65).integers(6, 20, ROWS), rng(66).integers(1, 9, ROWS), np.arange(ROWS) % 20 == 0
    frame = pd.DataFrame({"educ": educ, "tenure": tenure, "both": educ * tenure / 7}).astype(float)
    frame.loc[missing, ["tenure", "both"]] = 99999
    assert relations(frame)(["educ"])["built"] == []
    assert relations(frame)(["educ"], any_units=True)["built"] == ["both"]


def test_a_copy_in_a_few_tenths_that_shares_a_code_is_built_from_the_focus():
    pay = rng(74).uniform(1, 1.8, ROWS)
    tenths = (0.7 * pay).round(1)
    pay[::20] = tenths[::20] = 99999
    assert built(pd.DataFrame({"pay": pay, "tenths": tenths}), ["pay"]) == ["tenths"]


def test_a_copy_known_on_some_of_the_rows_where_the_focus_holds_the_code_is_built_from_it():
    every, wage = np.arange(ROWS), rng(75).lognormal(2, 0.5, ROWS).round(2)
    logs = np.where(every % 30 == 0, 99999, np.log(wage).round(4))
    frame = pd.DataFrame({"wage": np.where(every % 15 == 0, 99999, wage), "lwage": logs})
    assert built(frame, ["wage"]) == ["lwage"]
    other = np.where(every % 15 == 0, 99999, rng(80).normal(size=ROWS))
    assert built(frame.assign(lwage=np.log(wage).round(4), other=other), ["wage"]) == ["lwage"]


@pytest.mark.parametrize("codes", [(99999, -999), (99999, 99999)])
def test_a_product_of_two_columns_with_their_own_codes_is_built_from_either(codes):
    every, educ, tenure = np.arange(ROWS), rng(76).integers(6, 20, ROWS), rng(77).integers(1, 9, ROWS)
    missing = [every % 20 == 0, every % 25 == 1]
    own = {"educ": np.where(missing[0], codes[0], educ), "tenure": np.where(missing[1], codes[1], tenure)}
    frame = pd.DataFrame(own).assign(both=np.select(missing, codes, educ * tenure))
    assert built(frame, ["educ"]) == built(frame, ["tenure"]) == ["both"]


def test_a_frame_is_read_without_its_codes_once_however_many_sets_of_them_its_columns_hold(monkeypatch):
    reads, codes, draw = [], [-9, -99, -999, 9999, 99999], rng(78)
    rows = [draw.random(ROWS) < 0.05 for _ in codes]
    frame = pd.DataFrame(draw.uniform(0, 3, (ROWS, 20)).round(2)).add_prefix("v")
    for name in frame:
        for code, held in zip(codes, rows, strict=True):
            frame.loc[held & (draw.random() < 0.6), name] = code
    read = check._Columns.__init__
    monkeypatch.setattr(check._Columns, "__init__", lambda self, frame: (reads.append(1), read(self, frame))[1])
    built(frame, ["v0"])
    assert len(reads) == 2


def test_a_code_is_one_in_double_and_in_single_precision_and_whatever_its_column_is_called():
    pay = rng(67).normal(10, 2, ROWS).round(2)
    missing = np.arange(ROWS) % 20 == 0
    frame = pd.DataFrame({"pay": np.where(missing, 99.9, pay), "self": np.where(missing, 99.9, (0.79 * pay).round(2))})
    assert built(frame.astype({"self": np.float32}), ["pay"]) == ["self"]


def test_nines_that_are_a_value_of_their_column_are_not_missing():
    flag = rng(70).integers(0, 2, ROWS)
    dummies = pd.DataFrame({"x": np.where(flag, 9, 1), "copy": np.where(flag, 9, 2)})
    assert relations(dummies)(["x"])["built"] == ["copy"]
    score = rng(71).integers(80, 100, ROWS)
    other = np.where(np.arange(ROWS) % 7 == 0, 99, score)
    assert built(pd.DataFrame({"x": score, "other": other}), ["x"]) == []


def test_a_year_of_99_that_no_other_column_shares_is_a_year():
    year = np.tile([92, 95, 99], ROWS // 3 + 1)[:ROWS]
    frame = pd.DataFrame({"y92": (year == 92) * 1, "year": year, "y99": (year == 99) * 1})
    assert built(frame, ["y92"]) == []
    answer = np.where((year == 95) & (np.arange(ROWS) % 2 == 0), 99, rng(79).integers(1, 6, ROWS))
    assert built(frame.assign(answer=answer), ["y92"]) == []
    blank = np.arange(ROWS) % 50 == 0
    unasked = np.where(blank, 9, np.where(year == 99, np.nan, rng(89).integers(1, 5, ROWS)))
    assert built(frame.assign(year=frame.year.mask(blank), unasked=unasked), ["y92"]) == []


@pytest.mark.parametrize("codes", [(99999, 9999), (99999, -999), (9999, 999), (99999, 99)])
def test_columns_with_codes_of_their_own_on_the_same_rows_are_read_without_them(codes):
    missing = np.arange(ROWS) % 15 == 0
    own = rng(83).integers(0, 2, (ROWS, 2))
    assert built(pd.DataFrame(np.where(missing[:, None], codes, own), columns=["x", "z"]), ["x"]) == []
    wage = rng(84).lognormal(2, 0.5, ROWS).round(2)
    columns = np.where(missing[:, None], codes, np.column_stack([wage, np.log(wage).round(4)]))
    frame = pd.DataFrame(columns, columns=["wage", "lwage"])
    assert built(frame, ["wage"]) == ["lwage"]
    assert len(check.both_present(frame, "wage", "lwage")) == (~missing).sum()


def test_codes_on_the_same_of_the_rows_where_both_columns_have_a_value_go_together():
    every, wage = np.arange(ROWS), rng(87).lognormal(2, 0.5, ROWS).round(2)
    missing = every % 15 == 0
    logs = np.where(missing | (every == 7), 99, np.log(wage).round(4))
    frame = pd.DataFrame({"wage": np.where(missing, 99999, np.where(every == 7, np.nan, wage)), "lwage": logs})
    assert built(frame, ["wage"]) == ["lwage"]
    x, z = np.where(missing, [[99999], [9999]], rng(88).integers(0, 2, (2, ROWS)))
    assert built(pd.DataFrame({"x": x, "z": np.where(missing & (every < 100), np.nan, z)}), ["x"]) == []


def test_a_product_that_is_blank_where_its_other_column_holds_a_long_code_is_built_from_the_focus():
    missing, educ = np.arange(ROWS) % 20 == 0, rng(85).integers(6, 20, ROWS)
    tenure, other = (np.where(missing, 999999999, draw) for draw in rng(86).integers(1, 9, (2, ROWS)))
    frame = pd.DataFrame(
        {"educ": educ, "tenure": tenure, "other": other, "both": np.where(missing, np.nan, educ * tenure)}
    )
    assert built(frame, ["educ"]) == ["both"]


def test_dummies_that_share_seven_nines_stay_hidden_with_each_other_and_are_no_form_by_their_steps():
    frame = pd.DataFrame(rng(81).integers(0, 2, (ROWS, 2)), columns=["x", "z"])
    frame.iloc[::15] = 9999999
    assert built(frame, ["x"]) == ["z"]
    assert relations(frame)(["x"])["built"] == []


def test_a_code_that_two_columns_hold_on_different_rows_is_a_category_of_each():
    status = np.tile([1, 2, 3, 4, 5, 99], ROWS // 6 + 1)[:ROWS]
    sex = pd.Series(status).map({1: 1, 2: 1, 99: 1, 3: 2, 4: 2, 5: 99}).to_numpy()
    frame = pd.DataFrame({"sex": sex, "status": status})
    assert relations(frame)(["sex"])["built"] == ["status"]
    assert len(check.both_present(frame, "sex", "status")) == ROWS


def test_a_code_with_too_few_known_rows_beside_it_is_a_category():
    sex = np.array([1, 2] * 5 + [1] + [99] * 2 + [np.nan] * 5)
    frame = pd.DataFrame({"sex": sex, "recode": np.where(sex < 99, 5 - sex, sex)})
    assert relations(frame)(["sex"])["built"] == ["recode"]


def test_a_line_that_shares_a_code_cannot_be_released_as_a_recode():
    grade = np.where(np.arange(ROWS) % 20 == 0, 99999, rng(73).integers(1, 5, ROWS) + 0.5)
    frame = pd.DataFrame({"grade": grade, "double": np.where(grade == 99999, grade, 2 * grade)})
    assert built_from(frame, ["grade"]) == {"built": ["double"], "releasable": []}


def test_a_status_that_splits_the_rows_whose_sex_is_a_code_stays_hidden_with_sex():
    status = np.tile([1, 2, 3, 4, 5, 99], ROWS // 6 + 1)[:ROWS]
    sex = np.select([status < 3, status < 5], [1, 2], 99)
    assert built(pd.DataFrame({"sex": sex, "status": status}), ["sex"]) == ["status"]


def test_a_code_counts_as_missing_beside_twelve_other_rows():
    pay = np.append(rng(72).normal(20, 4, 12).round(2), 99999)
    frame = pd.DataFrame({"pay": pay, "copy": np.where(pay == 99999, pay, (0.79 * pay).round(2))})
    assert built(frame, ["pay"]) == ["copy"]
    assert built(frame.drop(index=0), ["pay"]) == []
    assert len(check.both_present(frame, "pay", "copy")) == 12
    assert len(check.both_present(frame.drop(index=0), "pay", "copy")) == 12


def test_a_form_that_holds_a_code_where_the_focus_holds_its_own_multiple_of_it_is_built_from_it():
    """Thousands worked out before anyone read 99999 as missing, beside a third column that has the code too."""
    pay = np.where(np.arange(ROWS) % 20 == 0, 99999, rng(68).integers(200, 900, ROWS))
    other = np.where(np.arange(ROWS) % 20 == 0, 99999, rng(69).integers(200, 900, ROWS))
    assert built(pd.DataFrame({"pay": pay, "other": other, "k": pay / 1000}), ["pay"]) == ["k"]


def test_the_focus_unrounded_is_built_from_a_focus_of_three_tenths():
    for level in (0, 9):
        x = rng(57).uniform(0, 0.25, ROWS) + level
        assert built(pd.DataFrame({"tenths": x.round(1), "x": x}), ["tenths"]) == ["x"], level


def test_codes_near_a_line_of_the_focus_but_past_their_rounding_are_not_built_from_it():
    numbers = rng(58)
    codes = numbers.integers(0, 3, ROWS) / 10
    frame = pd.DataFrame({"x": codes + numbers.uniform(-0.06, 0.06, ROWS), "codes": codes})
    assert built(frame, ["x"]) == []


@pytest.mark.parametrize("codes", [3, 6])
def test_codes_in_tenths_are_not_built_from_an_unrelated_focus(codes):
    """Half a tenth reaches most of the way from one code to the next, so only a line near every row tells."""
    for seed in range(30):
        numbers = rng([55, seed])
        frame = pd.DataFrame({"x": numbers.normal(size=ROWS), "codes": numbers.integers(0, codes, ROWS) / 10})
        assert built(frame, ["x"]) == []


def test_small_numbers_are_not_a_product_that_rounding_hides():
    numbers = rng(56)
    frame = pd.DataFrame({"codes": numbers.integers(-1, 2, ROWS) / 10, "small": numbers.normal(size=ROWS) * 1e-6})
    assert built(frame, ["codes"]) == []


def test_a_column_that_is_0_wherever_the_focus_is_present_is_its_product_with_another_that_is():
    late = np.arange(ROWS) % 3 == 0
    frame = pd.DataFrame({"x": np.where(late, np.nan, rng(59).normal(size=ROWS)), "late": late * 1.0})
    frame["later"] = late * (np.arange(ROWS) % 2)
    assert built(frame, ["x"]) == ["late", "later"]


def test_a_dummy_of_the_first_period_is_not_built_from_a_change_that_is_missing_in_it():
    first = np.arange(ROWS) % 3 == 0
    change = np.where(first, np.nan, rng(52).normal(size=ROWS))
    assert (
        built(pd.DataFrame({"change": change, "first": first * 1, "d": rng(53).integers(0, 2, ROWS)}), ["change"]) == []
    )


def test_a_total_is_not_built_from_what_it_is_a_rate_of_unless_asked_in_any_units():
    """R&D beside sales, with R&D as a percentage of sales in the file."""
    sales, rate = np.exp(rng(44).normal(8, 1, ROWS)), rng(45).uniform(1, 9, ROWS)
    frame = pd.DataFrame({"sales": sales, "rate": rate, "rd": sales * rate / 100})
    assert built(frame, ["sales"]) == []
    assert relations(frame)(["sales"], any_units=True)["built"] == ["rd"]


def test_another_column_in_other_units_is_not_a_product_with_a_focus_that_is_constant_beside_it():
    z = np.where(rng(46).random(ROWS) < 0.5, 0, rng(47).uniform(1, 9, ROWS))
    focus = np.where(z > 0, 5, rng(48).normal(5, 2, ROWS))
    frame = pd.DataFrame({"focus": focus, "z": z, "tripled": 3 * z})
    assert relations(frame)(["focus"], any_units=True)["built"] == []


@pytest.mark.parametrize("unit", [1e-3, 0.45359237, 1e300])
def test_the_focus_times_a_dummy_is_built_from_it_in_any_units_and_with_a_dummy_of_any_two_numbers(wage1, unit):
    frame = wage1[["wage", "educ", "female"]].assign(
        hers=wage1.wage * wage1.female * unit, sex=1 + wage1.female, graduate=2.5 + (wage1.educ == 16)
    )
    assert built(frame, ["wage"]) == ["hers"]
    assert built(frame, ["educ"]) == ["graduate"]


def test_a_cube_of_a_loaded_square_is_found_through_the_square():
    x = pd.Series(rng(3).uniform(-3, 3, ROWS).round(2))
    frame = pd.DataFrame({"sqcube": (x**2) ** 3, "x": x, "sq": x**2})
    assert built(frame, ["x"]) == ["sqcube", "sq"]


def test_a_rounded_column_still_counts_and_rows_with_a_missing_input_dont():
    x = pd.Series(rng(7).uniform(1, 40, ROWS)).round(3)
    z = pd.Series(rng(8).uniform(-5, 5, ROWS)).round(2)
    gappy = x.where(x.index % 7 != 0)
    square = (x**2).round(2)
    square[x.index % 7 == 0] = -1.0
    frame = pd.DataFrame({"x": gappy, "z": z, "xsq": square, "xz": (x * z).round(1), "xk": (x / 1000).round(6)})
    assert built(frame, ["x"]) == ["xsq", "xz", "xk"]


def flipped(dummy: pd.Series) -> pd.Series:
    off = dummy.copy()
    off[OFF] = 1 - off[OFF]
    return off


NEAR_MISSES = {
    "square": lambda x, z, d: one_row_off(x**2, by=100),
    "cube": lambda x, z, d: one_row_off(x**3, by=1000),
    "affine": lambda x, z, d: one_row_off(3 * x + 2, by=5),
    "log": lambda x, z, d: one_row_off(np.log(x), by=0.2),
    "square root": lambda x, z, d: one_row_off(np.sqrt(x), by=0.5),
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
    assert built(frame, ["x"]) == []
    assert built(frame.assign(near=near.drop(OFF)), ["x"]) == ["near"]


def test_a_copy_of_a_control_that_is_zero_where_the_focus_is_is_not_built_from_the_focus():
    focus = pd.Series(rng(13).integers(0, 2, ROWS))
    leave = (focus * rng(14).uniform(1, 9, ROWS)).round(1)
    frame = pd.DataFrame({"focus": focus, "leave": leave, "leave_copy": leave})
    assert built(frame, ["focus"]) == []


def test_tiny_unrelated_columns_are_not_squares_or_products_of_each_other():
    frame = pd.DataFrame(
        {
            "x": rng(15).uniform(1e-5, 3e-4, ROWS),
            "y": rng(16).uniform(1e-9, 9e-8, ROWS),
            "z": rng(17).uniform(1e-9, 9e-8, ROWS),
        }
    )
    assert built(frame, ["x"]) == []


@pytest.mark.parametrize("size", [1e-8, 1e-11, 1e-13])
def test_a_column_of_tiny_numbers_is_no_whole_multiple_of_another(size):
    """Every one of them rounds to 0, as a whole multiple of any column small enough would."""
    frame = pd.DataFrame({"other": rng(3).normal(size=200), "tiny": size * rng(4).normal(size=200)})
    assert built(frame, ["other"]) == []
    frame.loc[0, "tiny"] = np.nan
    assert built(frame, ["other"]) == []
    # Rounding left in a column of whole numbers doesn't make them decimals.
    frame["whole"] = np.round(100 * frame.other)
    frame.loc[frame.whole == 0, "whole"] = 1e-17
    assert built(frame, ["other"]) == ["whole"]


def test_a_column_never_present_with_the_focus_and_an_empty_frame_have_nothing_built():
    x = pd.Series(rng(18).uniform(1, 9, ROWS)).round(1)
    frame = pd.DataFrame({"x": x.where(x.index < ROWS / 2), "xsq": (x**2).where(x.index >= ROWS / 2)})
    assert built(frame, ["x"]) == []
    assert built(frame.iloc[:0], ["x"]) == []
    assert built(frame, ["not a column"]) == []


def costs(monkeypatch: pytest.MonkeyPatch, rows: int) -> Counter[str]:
    """Counts the pairs of columns the check compares and the passes it makes over every row, which set its cost."""
    counts: Counter[str] = Counter()
    for name in ("_affine", "_matches"):
        original = getattr(check, name)

        def counted(y: np.ndarray, *args, original=original, **kwargs):
            counts["full passes"] += y.shape[0] == rows
            return original(y, *args, **kwargs)

        monkeypatch.setattr(check, name, counted)
    built = check._Columns.built

    def pair(self: check._Columns, c: str, h: str) -> bool:
        counts["pairs"] += 1
        return built(self, c, h)

    monkeypatch.setattr(check._Columns, "built", pair)
    return counts


def test_a_hundred_thousand_rows_by_fifty_columns_read_every_row_only_for_what_they_find(monkeypatch):
    generator = rng(19)
    frame = pd.DataFrame({f"x{i}": generator.normal(size=100_000).round(4) for i in range(30)})
    for i in range(18):
        frame[f"d{i}"] = generator.integers(0, 2, 100_000)
    frame["x0sq"] = frame.x0**2
    frame["x0d0"] = frame.x0 * frame.d0
    counts = costs(monkeypatch, len(frame))
    assert built(frame, ["x0"]) == ["x0sq", "x0d0"]
    # Each column against x0, then the rest against each of the two found; only the finds read every row.
    assert counts == {"pairs": 49 + 47 * 2, "full passes": 3}


def test_ten_hidden_dummies_beside_forty_eight_very_sparse_ones_read_every_row_at_most_twice_a_pair(monkeypatch):
    generator = rng(23)
    frame = pd.DataFrame({f"h{i}": generator.integers(0, 2, 100_000) for i in range(10)})
    for i in range(48):
        frame[f"s{i}"] = 0
        frame.loc[generator.choice(100_000, 3, replace=False), f"s{i}"] = 1
    counts = costs(monkeypatch, len(frame))
    assert built(frame, [f"h{i}" for i in range(10)]) == []
    assert counts["pairs"] == 48 * 10
    assert counts["full passes"] <= 2 * counts["pairs"]


def one_sided_dummies(both_sexes: bool) -> pd.DataFrame:
    """100,000 rows: female and 49 occupation dummies, each held by one sex, by women only unless both_sexes."""
    occupation = rng(25).integers(0, 49, 100_000)
    female = occupation % 2 if both_sexes else rng(26).integers(0, 2, occupation.size)
    held = occupation if both_sexes else np.where(female == 1, occupation, -1)
    return pd.DataFrame({"female": female, **{f"occ{i}": (held == i).astype(int) for i in range(49)}})


@pytest.mark.parametrize("both_sexes", [False, True])
def test_forty_nine_one_sided_dummies_cost_no_square_of_their_number(both_sexes):
    frame = one_sided_dummies(both_sexes)
    start = time.perf_counter()
    hidden = built(frame, ["female"])
    elapsed = time.perf_counter() - start
    assert hidden == ([f"occ{i}" for i in range(49)] if both_sexes else [])
    # Over ten times the 0.3 s this takes; reading every sibling once per dummy took 26 s.
    assert elapsed < 5.0


def test_seventy_one_sided_dummies_beyond_one_word_of_bits_code_a_category_that_splits_sex():
    occupation = rng(27).integers(0, 70, 20_000)
    frame = pd.DataFrame({"female": occupation % 2, **{f"occ{i}": (occupation == i).astype(int) for i in range(70)}})
    assert built(frame, ["female"]) == [f"occ{i}" for i in range(70)]


def schools(name: bool) -> pd.DataFrame:
    """Six schools of 100 pupils, three treated: each school's size, and its name when asked, nest in the treatment."""
    school = np.arange(600) // 100
    frame = pd.DataFrame({"treat": (school < 3).astype(int), "size": np.array([420, 515, 380, 610, 290, 455])[school]})
    if name:
        frame["name"] = [f"school{i}" for i in school]
    return frame.assign(score=rng(51).normal(size=600).round(2))


def states() -> pd.DataFrame:
    """Twenty states of 30 rows: a state minimum wage, a distinct decimal for each, and each state's population."""
    state = np.arange(600) // 30
    wage = (7.25 + 0.35 * np.arange(20))[state]
    population = rng(52).integers(500_000, 30_000_000, 20)[state]
    return pd.DataFrame({"minwage": wage, "pop": population, "hours": rng(53).normal(40, 5, 600).round(1)})


def status_with_dummies_and_occupation(data: Callable[[str], pd.DataFrame]) -> pd.DataFrame:
    """A status that splits sex, two of its dummies that alone code nothing about sex, and occupations one sex holds."""
    frame = statuses(text=True, dummies=False)(data)
    draw = rng(54).random(len(frame)) < 0.5
    occ = np.where(frame.female == 1, np.where(draw, "nurse", "teacher"), np.where(draw, "miner", "driver"))
    return frame.assign(st_Fm=(frame.status == "Fm").astype(int), st_Ms=(frame.status == "Ms").astype(int), occ=occ)


RELEASABLE: list[tuple[str, Callable[[Callable[[str], pd.DataFrame]], pd.DataFrame], str, str]] = [
    (
        "a nested whole-number control: school size under a school-level treatment",
        lambda _: schools(False),
        "treat",
        "size",
    ),
    ("a nested text control: a school's name under a school-level treatment", lambda _: schools(True), "treat", "name"),
    ("state population under a state minimum wage", lambda _: states(), "minwage", "pop"),
    ("a status that splits sex", statuses(text=True, dummies=False), "female", "status"),
    ("a dummy hidden only through a status", status_with_dummies_and_occupation, "female", "st_Fm"),
    ("status dummies that code a category splitting sex", statuses(text=False, dummies=True), "female", "st_Fm"),
]

NOT_RELEASABLE: list[tuple[str, Callable[[Callable[[str], pd.DataFrame]], pd.DataFrame], str, str]] = [
    ("a log", wage1_with(lw=lambda f: np.log(f.wage)), "wage", "lw"),
    ("a square", wage1_with(esq=lambda f: f.exper**2), "exper", "esq"),
    ("a product", wage1_with(femeduc=lambda f: f.female * f.educ), "female", "femeduc"),
    ("a group's dummy", wage1_with(e12=lambda f: (f.educ == 12).astype(int)), "educ", "e12"),
    ("a narrowed dummy: married women, married as text", narrowed_by_text, "female", "fm"),
    ("a rename", wage1_with(etext=lambda f: "e" + f.educ.astype(str)), "educ", "etext"),
    ("a rename by a fourth power", wage1_with(e4p=lambda f: f.educ**4), "educ", "e4p"),
]


@pytest.mark.parametrize(("build", "focus", "column"), [pytest.param(*c[1:], id=c[0]) for c in RELEASABLE])
def test_a_column_the_data_cant_tell_from_a_nested_control_is_releasable(build, focus, column, wooldridge_data):
    frame = build(wooldridge_data)
    found = built_from(frame, [focus])
    assert column in found["built"]
    assert column in found["releasable"]
    assert set(found["releasable"]) <= set(found["built"])


@pytest.mark.parametrize(("build", "focus", "column"), [pytest.param(*c[1:], id=c[0]) for c in NOT_RELEASABLE])
def test_an_exact_form_is_never_releasable_and_its_release_is_ignored(build, focus, column, wooldridge_data):
    frame = build(wooldridge_data)
    found = built_from(frame, [focus])
    assert column in found["built"]
    assert column not in found["releasable"]
    assert built_from(frame, [focus], [column]) == found


def test_a_column_recorded_as_built_from_the_focus_is_never_releasable(wooldridge_data):
    frame = status_with_dummies_and_occupation(wooldridge_data)
    found = built_from(frame, ["female", "status"])
    assert found == {"built": ["st_Fm", "st_Ms", "occ"], "releasable": ["occ"]}
    assert built_from(frame, ["female", "status"], ["status", "st_Fm"]) == found


def test_releasing_a_status_shows_the_dummies_hidden_only_through_it_and_nothing_else(wooldridge_data):
    frame = status_with_dummies_and_occupation(wooldridge_data)
    releasable = ["status", "st_Fm", "st_Ms", "occ"]
    assert built_from(frame, ["female"]) == {"built": releasable, "releasable": releasable}
    assert built_from(frame, ["female"], ["status"]) == {"built": ["occ"], "releasable": releasable}
    # A dummy of a status still hidden is a dummy of a hidden column, so its own release changes nothing.
    assert built_from(frame, ["female"], ["st_Fm"])["built"] == releasable
    assert built_from(frame, ["female"], releasable)["built"] == []


def test_two_nested_renames_of_each_other_show_only_when_both_are_released():
    frame = schools(True)
    assert built_from(frame, ["treat"]) == {"built": ["size", "name"], "releasable": ["size", "name"]}
    assert built_from(frame, ["treat"], ["size"])["built"] == ["size", "name"]
    assert built_from(frame, ["treat"], ["size", "name"])["built"] == []
    assert built_from(schools(False), ["treat"], ["size"]) == {"built": [], "releasable": ["size"]}


def test_a_release_of_what_isnt_releasable_changes_nothing(wooldridge_data):
    frame = status_with_dummies_and_occupation(wooldridge_data).assign(lw=lambda f: np.log(f.wage))
    found = built_from(frame, ["female"])
    for released in (["educ"], ["not a column"], ["female"], []):
        assert built_from(frame, ["female"], released) == found


def test_releases_give_the_same_sets_whatever_the_order_of_the_columns(wooldridge_data):
    frame = status_with_dummies_and_occupation(wooldridge_data)
    generator = rng(55)
    for released in ([], ["status"], ["occ", "st_Ms"]):
        expected = built_from(frame, ["female"], released)
        for _ in range(12):
            order = list(generator.permutation(frame.columns))
            found = built_from(frame[order], ["female"], released)
            assert {name: sorted(found[name]) for name in found} == {name: sorted(expected[name]) for name in expected}
