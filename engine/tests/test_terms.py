import json
from fractions import Fraction

import numpy as np
import pandas as pd
import pytest
import statsmodels.api as sm
from conftest import COMMAS

from ceteris_engine import EngineError, protocol, terms


def recipe(kind: str, name: str, inputs: list[str], params: dict, id_: str = "") -> dict:
    return {"id": id_ or name, "name": name, "kind": kind, "inputs": inputs, "params": params}


MARITAL = recipe(
    "dummies",
    "marital status",
    ["female", "married"],
    {
        "dummies": [
            {"id": "d1", "name": "marrmale", "values": [0, 1]},
            {"id": "d2", "name": "marrfem", "values": [1, 1]},
            {"id": "d3", "name": "singfem", "values": [1, 0]},
        ],
        "base": [0, 0],
    },
)


def test_combination_dummies_and_squares_reproduce_wooldridge_example_7_6(wage1):
    raw = wage1.drop(columns=["expersq", "tenursq"])
    recipes = [
        MARITAL,
        recipe("power", "expersq", ["exper"], {"power": 2}),
        recipe("power", "tenursq", ["tenure"], {"power": 2}),
    ]
    built, warnings = terms.build_terms(raw, recipes)
    assert warnings == []
    assert built["marrmale"].tolist() == ((1 - wage1["female"]) * wage1["married"]).tolist()
    assert built["singfem"].tolist() == (wage1["female"] * (1 - wage1["married"])).tolist()
    regressors = ["marrmale", "marrfem", "singfem", "educ", "exper", "expersq", "tenure", "tenursq"]
    fit = sm.OLS(built["lwage"], sm.add_constant(built[regressors])).fit()
    # Equation (7.11), as the book prints it.
    printed = {"const": 0.321, "marrmale": 0.213, "marrfem": -0.198, "singfem": -0.110, "educ": 0.079}
    assert fit.params[list(printed)].round(3).to_dict() == printed
    assert fit.params[["expersq", "tenursq"]].round(5).tolist() == [-0.00054, -0.00053]


def test_dummies_from_one_column_leave_out_the_base_and_missing_stays_missing():
    frame = pd.DataFrame({"region": ["north", "south", "west", None, "east"]})
    regions = recipe(
        "dummies",
        "region",
        ["region"],
        {
            "dummies": [
                {"id": "s", "name": "south", "values": ["south"]},
                {"id": "w", "name": "west", "values": ["west"]},
            ],
            "base": ["north"],
        },
    )
    built, warnings = terms.build_terms(frame, [regions])
    assert built["south"].tolist()[:3] == [0, 1, 0]
    assert built["west"].tolist()[:3] == [0, 0, 1]
    assert built[["south", "west"]].iloc[3].isna().all()
    assert warnings == ["1 row matches no group of region, so it counts with the base group."]


def test_dummies_made_beside_the_ones_the_data_holds_name_those_and_count_only_the_rest_with_the_base():
    """d81 and d82 mark all of their years. half marks one of 1985's two rows, two a row of each of two years, more a
    year the set has too, and score is 1 in 1985 but 2 elsewhere, so none stands for a group. again is d81 once more."""
    frame = pd.DataFrame({"year": np.repeat([1980, 1981, 1982, 1983, 1984, 1985], 2)})
    frame = frame.assign(
        half=[0] * 10 + [1, 0],
        two=[0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0],
        more=(frame.year >= 1984) * 1,
        score=np.where(frame.year == 1985, 1, 2),
        d81=frame.year == 1981,
        d82=(frame.year == 1982) * 1.0,
        again=frame.year == 1981,
    )
    groups = [{"id": f"y{year}", "name": f"year_{year}", "values": [year]} for year in (1983, 1984)]
    years = recipe("dummies", "year_set", ["year"], {"dummies": groups, "base": [1980]})
    assert terms.build_terms(frame, [years])[1] == [
        "4 rows match no group of year_set: d81 and d82 mark them. Without those in the model they count with the base "
        "group.",
        "2 rows match no group of year_set, so they count with the base group.",
    ]
    one = frame[(frame.year < 1985) & (frame.year != 1982)].drop(index=3, columns="two")
    assert terms.build_terms(one, [years])[1] == [
        "1 row matches no group of year_set: d81 marks it. Without that in the model it counts with the base group.",
    ]


def test_a_dummy_for_a_group_the_data_doesnt_have_is_flagged():
    frame = pd.DataFrame({"female": [0, 1, 1]})
    groups = {"dummies": [{"id": "x", "name": "other", "values": [2]}], "base": [0]}
    _, warnings = terms.build_terms(frame, [recipe("dummies", "sex", ["female"], groups)])
    assert warnings[0] == "other matches no rows."


def test_a_log_of_zero_or_negative_values_is_refused_with_no_shift():
    frame = pd.DataFrame({"wage": [3.0, 0.0, -1.0, 5.0]})
    with pytest.raises(EngineError) as raised:
        terms.build_terms(frame, [recipe("log", "lwage", ["wage"], {"dropNonPositive": False})])
    assert (raised.value.kind, raised.value.fields) == ("log-nonpositive", {"column": "wage", "rows": 2})


def test_a_log_that_leaves_rows_out_says_so_and_flags_selection_on_the_outcome():
    frame = pd.DataFrame({"wage": [3.0, 0.0, np.nan, 5.0]})
    built, warnings = terms.build_terms(frame, [recipe("log", "lwage", ["wage"], {"dropNonPositive": True})])
    assert built["lwage"].tolist()[::3] == [np.log(3.0), np.log(5.0)]
    assert built["lwage"].iloc[1:3].isna().all()
    assert len(built) == 4
    assert warnings == [
        "lwage leaves out the 1 row where wage is zero or negative. "
        "If it is the outcome, that selects the sample on the outcome."
    ]


def test_powers_interactions_and_rescales_build_on_earlier_recipes():
    frame = pd.DataFrame({"educ": [10, 12], "exper": [2, 3], "female": [1, 0], "inc": [40.0, 55.5]})
    recipes = [
        recipe("power", "educ_cube", ["educ"], {"power": 3}),
        recipe("interaction", "educ_female", ["educ", "female"], {}),
        recipe("interaction", "educ_female_exper", ["educ_female", "exper"], {}),
        recipe("rescale", "inc_dollars", ["inc"], {"factor": 1000}),
    ]
    built, warnings = terms.build_terms(frame, recipes)
    assert built["educ_cube"].tolist() == [1000, 1728]
    assert built["educ_female"].tolist() == [10, 0]
    assert built["educ_female_exper"].tolist() == [20, 0]
    assert built["inc_dollars"].tolist() == [40000, 55500]
    assert warnings == [
        "inc_dollars is inc times 1000: its coefficient is the coefficient on inc divided by 1000, "
        "and as the outcome it multiplies every coefficient by 1000."
    ]
    assert frame.columns.tolist() == ["educ", "exper", "female", "inc"]


@pytest.mark.parametrize(
    "bad",
    [
        recipe("power", "educ", ["educ"], {"power": 2}),
        recipe("power", "namesq", ["name"], {"power": 2}),
        recipe("interaction", "x", ["educ", "salary"], {}),
        recipe("dummies", "d", ["name"], {"dummies": [{"id": "a", "name": "a", "values": ["a"]}], "base": ["a"]}),
        recipe("dummies", "d", ["name"], {"dummies": [{"id": "a", "name": "a", "values": ["a", 1]}], "base": ["b"]}),
    ],
)
def test_a_recipe_the_data_cant_take_is_refused_in_plain_english(bad):
    with pytest.raises(EngineError) as raised:
        terms.build_terms(pd.DataFrame({"educ": [12, 16], "name": ["a", "b"]}), [bad])
    assert raised.value.kind == "bad-request"


def test_a_refused_log_reaches_the_app_as_a_typed_error_naming_the_column_and_rows():
    def ask(type_: str, payload: dict, data: bytes | None = None) -> dict:
        return json.loads(protocol.respond(json.dumps({"id": "r", "type": type_, "payload": payload}), data))

    dataset = ask("loadDataset", {"name": "w.csv", "format": "csv"}, b"wage\n3.1\n0\n")["result"]["hash"]
    log = recipe("log", "lwage", ["wage"], {"dropNonPositive": False})
    error = ask("applyPipeline", {"dataset": dataset, "firstRow": 2, "csv": COMMAS, "clean": [], "terms": [log]})[
        "error"
    ]
    assert (error["kind"], error["column"], error["rows"]) == ("log-nonpositive", "wage", 1)


def test_a_dummy_s_group_is_matched_as_the_column_holds_it_not_as_the_app_writes_it():
    ids = pd.Series([9007199254740993, 9007199254740992, 9007199254740993])
    params = {"dummies": [{"id": "d", "name": "big", "values": ["9007199254740993"]}], "base": [9007199254740992]}
    built, warnings = terms.build_terms(pd.DataFrame({"id": ids}), [recipe("dummies", "ids", ["id"], params)])
    assert (built["big"].tolist(), warnings) == ([1, 0, 1], [])


def dated(values: list[str], base: str) -> dict:
    dummies = [{"id": value, "name": f"on {value}", "values": [value]} for value in values]
    return recipe("dummies", "date", ["date"], {"dummies": dummies, "base": [base]})


def test_a_date_written_two_ways_is_one_group_with_one_dummy():
    dates = ["2020-01-31", "2020-01-31 00:00", "2020-02-29", "2020-02-29T00:00:00Z", None, "2020-03-31"]
    frame = pd.DataFrame({"date": dates})
    for written in dates[2:4]:
        built, warnings = terms.build_terms(frame, [dated([written, "2020-03-31"], "2020-01-31")])
        own = built[f"on {written}"]
        assert (own.dropna().tolist(), own.isna().tolist(), warnings) == (
            [0, 0, 1, 1, 0],
            [False] * 4 + [True, False],
            [],
        )


def test_a_files_own_dummy_of_a_date_written_two_ways_marks_the_rows_the_new_ones_leave_out():
    dates = ["2020-01-31", "2020-02-29", "2020-02-29 00:00", "2020-03-31"]
    frame = pd.DataFrame({"date": dates, "feb": [0, 1, 1, 0]})
    _, warnings = terms.build_terms(frame, [dated(["2020-03-31"], "2020-01-31")])
    assert warnings == [
        "2 rows match no group of date: feb marks them. Without that in the model they count with the base group."
    ]


def test_two_groups_of_one_date_are_refused_and_two_that_are_no_dates_are_not():
    frame = pd.DataFrame({"date": ["2020-01-31", "2020-02-29"]})
    for values, base in ((["2020-01-31", "2020-01-31 00:00"], "2020-02-29"), (["2020-02-29 00:00"], "2020-02-29")):
        with pytest.raises(EngineError, match="have the same values"):
            terms.build_terms(frame, [dated(values, base)])
    built, warnings = terms.build_terms(frame, [dated(["none", "2020-02-29"], "\0")])
    assert (built["on none"].tolist(), built["on 2020-02-29"].tolist()) == ([0, 0], [0, 1])
    assert warnings[0] == "on none matches no rows."


def test_a_dummy_built_on_text_holds_once_clean_leaves_the_column_numbers():
    params = {"dummies": [{"id": "d", "name": "member", "values": ["TRUE"]}], "base": ["FALSE"]}
    frame = pd.DataFrame({"union": [1.0, 0.0, np.nan, 1.0]})
    built, warnings = terms.build_terms(frame, [recipe("dummies", "u", ["union"], params)])
    assert built["member"].isna().tolist() == [False, False, True, False]
    assert (built["member"].dropna().tolist(), warnings) == ([1, 0, 1], [])


def test_a_term_may_be_called_self():
    built, _ = terms.build_terms(pd.DataFrame({"x": [1.0, 2.0]}), [recipe("power", "self", ["x"], {"power": 2})])
    assert built["self"].tolist() == [1, 4]


def test_a_term_s_words_count_several_rows_as_several():
    frame = pd.DataFrame({"wage": [3.0, 0.0, -1.0], "region": ["north", "south", "west"]})
    groups = {"dummies": [{"id": "n", "name": "north", "values": ["north"]}], "base": ["east"]}
    recipes = [recipe("log", "lwage", ["wage"], {"dropNonPositive": True}), recipe("dummies", "r", ["region"], groups)]
    _, warnings = terms.build_terms(frame, recipes)
    assert warnings[0].startswith("lwage leaves out the 2 rows where wage is zero or negative.")
    assert warnings[1] == "2 rows match no group of r, so they count with the base group."


@pytest.mark.parametrize(
    ("wage", "rows", "those"), [([3.0, 0.0], "1 row", "that row"), ([0.0, -1.0], "2 rows", "those rows")]
)
def test_a_refused_log_counts_its_rows(wage, rows, those):
    with pytest.raises(EngineError) as raised:
        terms.build_terms(pd.DataFrame({"wage": wage}), [recipe("log", "lwage", ["wage"], {"dropNonPositive": False})])
    assert f"zero or negative ({rows}). Leave {those} out, or" in raised.value.message


CUBE = recipe("power", "big_cube", ["big"], {"power": 3})


@pytest.mark.parametrize(
    ("term", "values", "message"),
    [
        (CUBE, [2.0, 1e103], "big_cube is too large for a number to hold in row 2. Rescale big first"),
        (
            CUBE,
            [-1e200, 1.0, 1e200],
            "big_cube is too large for a number to hold in 2 rows, row 1 the first. Rescale big",
        ),
        (
            recipe("interaction", "both", ["big", "other"], {}),
            [1.0, 1e300],
            "both is too large for a number to hold in row 2. Rescale big and other first",
        ),
        (CUBE, [1e200] * 1500, "big_cube is too large for a number to hold in 1,500 rows, row 1 the first. Rescale"),
        (recipe("rescale", "times", ["big"], {"factor": 1e10}), [1e300], "times is too large for a number to hold in"),
    ],
)
def test_a_term_too_large_for_a_number_is_refused_naming_it_and_its_rows(term, values, message):
    frame = pd.DataFrame({"big": values, "other": 1e10})
    with pytest.raises(EngineError) as raised:
        terms.build_terms(frame, [term])
    assert raised.value.kind == "bad-request"
    assert raised.value.message.startswith(message)
    those = "those rows" if " rows, " in message else "that row"
    assert raised.value.message.endswith(f"nearer 1, or filter {those} out in Clean.")


def test_a_term_is_refused_exactly_where_its_exact_value_passes_the_largest_number():
    # A value rounds to infinity from half a last digit past the largest double.
    limit = Fraction(2) ** 1024 - Fraction(2) ** 970
    root = float(np.sqrt(np.finfo(float).max))
    around = [root]
    for _ in range(4):
        around = [np.nextafter(around[0], 0), *around, np.nextafter(around[-1], np.inf)]
    refused = []
    for x in around:
        frame = pd.DataFrame({"x": [x]})
        for term in [recipe("power", "sq", ["x"], {"power": 2}), recipe("rescale", "sq", ["x"], {"factor": x})]:
            try:
                built = terms.build_terms(frame, [term])[0]["sq"].iloc[0]
            except EngineError:
                built = None
            exact = Fraction(x) ** 2
            refused.append(built is None)
            assert refused[-1] == (exact >= limit)
            assert built is None or built == float(exact)
    assert set(refused) == {True, False}


PRODUCT = recipe("interaction", "both", ["x", "other"], {})


@pytest.mark.parametrize(
    ("term", "x", "message"),
    [
        (recipe("power", "sq", ["x"], {"power": 2}), [2.0, -1e-170], "sq is too close to zero for a number to hold in"),
        (recipe("power", "cube", ["x"], {"power": 3}), [1e-104], "cube is too close to zero for a number to hold in"),
        (PRODUCT, [1e-300, 1.0, -1e-320], "both is too close to zero for a number to hold in 2 rows, row 1 the first."),
        (recipe("rescale", "less", ["x"], {"factor": 1e-300}), [1.0, 1e-9], "less is too close to zero for a number"),
    ],
)
def test_a_term_too_close_to_zero_for_a_number_is_refused_never_given_as_zero(term, x, message):
    with pytest.raises(EngineError) as raised:
        terms.build_terms(pd.DataFrame({"x": x, "other": 1e-10}), [term])
    assert raised.value.kind == "bad-request"
    assert raised.value.message.startswith(message)
    those = "those rows" if " rows, " in message else "that row"
    ending = f"Rescale {' and '.join(term['inputs'])} first so the values lie nearer 1, or filter {those} out in Clean."
    assert raised.value.message.endswith(ending)


def test_a_term_is_refused_exactly_where_its_exact_value_is_nearer_zero_than_a_number_holds_in_full():
    tiny = float(np.finfo(float).tiny)
    for x in (2.0**-511, np.nextafter(2.0**-511, 0), np.nextafter(2.0**-511, 1), 0.0, -0.0):
        try:
            built = terms.build_terms(pd.DataFrame({"x": [x]}), [recipe("power", "sq", ["x"], {"power": 2})])[0]["sq"]
        except EngineError:
            built = None
        assert (built is None) == (0 < Fraction(x) ** 2 < Fraction(tiny))
        assert built is None or built.iloc[0] == float(Fraction(x) ** 2)


@pytest.mark.parametrize(
    ("x", "other", "where", "those"),
    [
        ([1.0, 0.0], [2.0, np.inf], "row 2", "that row"),
        ([-np.inf, 1.0, 0.0], [0.0, np.nan, np.inf], "2 rows, row 1 the first", "those rows"),
    ],
)
def test_a_product_of_zero_and_an_infinite_value_is_refused_never_left_missing(x, other, where, those):
    with pytest.raises(EngineError) as raised:
        terms.build_terms(pd.DataFrame({"x": x, "other": other}), [PRODUCT])
    assert raised.value.kind == "bad-request"
    assert raised.value.message == (
        f"both is zero times infinity, which isn't a number, in {where}. Mark the infinite value as missing, or filter "
        f"{those} out in Clean."
    )


def test_a_product_with_a_zero_or_a_missing_value_is_built():
    frame = pd.DataFrame({"x": [0.0, 1e-300, np.nan, np.nan, np.inf], "other": [1e-300, 0.0, np.inf, 0.0, 2.0]})
    built = terms.build_terms(frame, [PRODUCT])[0]["both"]
    assert built.iloc[[0, 1, 4]].tolist() == [0, 0, np.inf]
    assert built.iloc[[2, 3]].isna().all()


def test_a_term_built_on_an_infinity_already_in_the_data_or_on_a_missing_value_is_built():
    frame = pd.DataFrame({"x": [np.inf, np.nan, 3.0]})
    built, warnings = terms.build_terms(frame, [recipe("power", "sq", ["x"], {"power": 2})])
    assert (built["sq"].iloc[[0, 2]].tolist(), warnings) == ([np.inf, 9], [])
    assert np.isnan(built["sq"].iloc[1])
