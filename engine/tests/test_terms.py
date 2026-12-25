import json

import numpy as np
import pandas as pd
import pytest
import statsmodels.api as sm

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
    assert warnings == ["1 rows match no group of region, so they count with the base group."]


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
        "lwage leaves out the 1 rows where wage is zero or negative. "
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
    error = ask("applyPipeline", {"dataset": dataset, "clean": [], "terms": [log]})["error"]
    assert (error["kind"], error["column"], error["rows"]) == ("log-nonpositive", "wage", 1)


def test_a_dummy_s_group_is_matched_as_the_column_holds_it_not_as_the_app_writes_it():
    ids = pd.Series([9007199254740993, 9007199254740992, 9007199254740993])
    params = {"dummies": [{"id": "d", "name": "big", "values": ["9007199254740993"]}], "base": [9007199254740992]}
    built, warnings = terms.build_terms(pd.DataFrame({"id": ids}), [recipe("dummies", "ids", ["id"], params)])
    assert (built["big"].tolist(), warnings) == ([1, 0, 1], [])


def test_a_dummy_built_on_text_holds_once_clean_leaves_the_column_numbers():
    params = {"dummies": [{"id": "d", "name": "member", "values": ["TRUE"]}], "base": ["FALSE"]}
    frame = pd.DataFrame({"union": [1.0, 0.0, np.nan, 1.0]})
    built, warnings = terms.build_terms(frame, [recipe("dummies", "u", ["union"], params)])
    assert built["member"].isna().tolist() == [False, False, True, False]
    assert (built["member"].dropna().tolist(), warnings) == ([1, 0, 1], [])


def test_a_term_may_be_called_self():
    built, _ = terms.build_terms(pd.DataFrame({"x": [1.0, 2.0]}), [recipe("power", "self", ["x"], {"power": 2})])
    assert built["self"].tolist() == [1, 4]
