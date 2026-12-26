import io
import json

import numpy as np
import pandas as pd
import pytest

from ceteris_engine import EngineError, clean, protocol
from ceteris_engine.io import read_file

# A survey with each problem the health check looks for: missing cells, a -99 code among incomes, "NA" text among
# numbers, a real category "None", two exact duplicate rows and a column that never varies.
SURVEY = (
    "id,income,hours,pets,country\n"
    + "".join(f"{i},{1000 + 37 * i},{20 + i % 30},{'None' if i % 3 else 'cat'},FR\n" for i in range(40))
    + "".join(f"{i},-99,{'NA' if i % 2 else 35},dog,FR\n" for i in range(40, 46))
    + "46,,12,,FR\n"
    + "47,1500,,dog,FR\n" * 2
)


def ask(type_: str, payload: dict, data: bytes | None = None) -> dict:
    response = json.loads(protocol.respond(json.dumps({"id": "r1", "type": type_, "payload": payload}), data))
    return response["result"] if response["ok"] else response["error"]


def load(text: str = SURVEY) -> str:
    return ask("loadDataset", {"name": "survey.csv", "format": "csv"}, text.encode())["hash"]


def built(dataset: str, blocks: list[dict]) -> dict:
    return ask("applyPipeline", {"dataset": dataset, "clean": blocks, "terms": []})


def key(dataset: str, result: dict) -> dict:
    return {"dataset": dataset, "pipeline": result["pipelineHash"], "recipes": result["recipeHash"]}


def block(kind: str, params: dict, id_: str = "b1", enabled: bool = True) -> dict:
    return {"id": id_, "enabled": enabled, "kind": kind, "params": params}


def as_loaded(text: str = SURVEY) -> pd.DataFrame:
    """The survey read by native pandas, with rows numbered by their place in the file as the engine numbers them."""
    return pd.read_csv(io.StringIO(text), keep_default_na=False, na_values=[""])


def positions(mask: pd.Series) -> list[int]:
    return [int(i) for i in mask[mask].index]


def test_the_health_check_lists_each_problem_with_its_rows_in_the_data_as_loaded():
    dataset = load()
    native = as_loaded()
    report = ask("healthCheck", {"panel": None, "key": key(dataset, built(dataset, []))})
    missing = [(name, native[name].isna()) for name in ["income", "hours", "pets"]]
    assert report["missing"] == [
        {"column": name, "count": int(mask.sum()), "rows": positions(mask), "handled": False} for name, mask in missing
    ]
    codes = [("income", -99, 1000), ("hours", "NA", None), ("pets", "None", None)]
    assert report["codes"] == [
        {
            "column": name,
            "value": value,
            "nearest": nearest,
            "count": int((native[name] == value).sum()),
            "rows": positions(native[name] == value),
            "handled": False,
        }
        for name, value, nearest in codes
    ]
    assert report["duplicates"] == {"count": 1, "rows": positions(native.duplicated()), "handled": False}
    assert report["constant"] == ["country"]
    assert report["created"] == []


def test_a_code_s_nearest_value_is_the_closest_other_value_in_its_column():
    native = as_loaded()
    incomes = native["income"][native["income"] != -99].dropna().astype(float)
    nearest = clean.health_check(pd.DataFrame({"income": native["income"]}), [])["codes"][0]["nearest"]
    assert nearest == incomes.iloc[(incomes + 99).abs().argmin()] == 1000


def test_a_code_s_nearest_value_skips_infinities_and_stays_a_number():
    incomes = pd.Series([-99.0] * 6 + [-np.inf], name="income")
    assert clean.health_check(pd.DataFrame({"income": incomes}), [])["codes"][0]["nearest"] is None
    beside = pd.concat([incomes, pd.Series([np.inf, 1000.0, 1037.0], name="income")], ignore_index=True)
    finite = beside[np.isfinite(beside) & (beside != -99)]
    nearest = clean.health_check(pd.DataFrame({"income": beside}), [])["codes"][0]["nearest"]
    assert nearest == finite.iloc[(finite + 99).abs().argmin()] == 1000


def test_a_finding_is_handled_only_by_an_enabled_block_that_does_it_under_a_renamed_name():
    dataset = load()
    blocks = [
        block("rename", {"from": "income", "to": "earnings"}, "name"),
        block("markMissing", {"columns": ["earnings"], "values": [-99]}, "codes"),
        block("dropMissing", {"columns": ["hours"]}, "drop"),
        block("dropDuplicates", {}, "dupes", enabled=False),
    ]
    report = ask("healthCheck", {"panel": None, "key": key(dataset, built(dataset, blocks))})
    assert [(f["column"], f["handled"]) for f in report["missing"]] == [
        ("income", False),
        ("hours", True),
        ("pets", False),
    ]
    assert [(f["column"], f["value"], f["handled"]) for f in report["codes"]] == [
        ("income", -99, True),
        ("hours", "NA", False),
        ("pets", "None", False),
    ]
    assert report["duplicates"]["handled"] is False
    switched_on = [*blocks[:3], {**blocks[3], "enabled": True}]
    assert (
        ask("healthCheck", {"panel": None, "key": key(dataset, built(dataset, switched_on))})["duplicates"]["handled"]
        is True
    )


def test_the_missing_values_a_block_creates_get_their_drop_missing_offer():
    dataset = load()
    mark = block("markMissing", {"columns": ["income"], "values": [-99]}, "codes")
    report = ask("healthCheck", {"panel": None, "key": key(dataset, built(dataset, [mark]))})
    native = as_loaded()
    marked = native["income"] == -99
    assert report["created"] == [{"column": "income", "count": 6, "rows": positions(marked), "handled": False}]
    drop = block("dropMissing", {"columns": ["income"]}, "drop")
    assert (
        ask("healthCheck", {"panel": None, "key": key(dataset, built(dataset, [mark, drop]))})["created"][0]["handled"]
        is True
    )
    assert (
        ask("healthCheck", {"panel": None, "key": key(dataset, built(dataset, [drop, mark]))})["created"][0]["handled"]
        is False
    )


def test_a_finding_sends_its_first_100_rows_and_the_rows_request_returns_them():
    many = "x\n" + "".join("-99\n" if i % 2 else f"{i}\n" for i in range(400))
    dataset = load(many)
    as_is = built(dataset, [])
    code = ask("healthCheck", {"panel": None, "key": key(dataset, as_is)})["codes"][0]
    assert (code["count"], len(code["rows"]), code["rows"][:3]) == (200, 100, [1, 3, 5])
    page = ask("rows", {"key": key(dataset, as_is), "offset": 0, "limit": 100, "positions": code["rows"]})
    assert page["positions"] == code["rows"]
    assert {value for (value,) in page["values"]} == {-99}


def test_a_textbook_sample_passes_the_health_check(wage1):
    assert clean.health_check(wage1, []) == {
        "missing": [],
        "codes": [],
        "duplicates": {"count": 0, "rows": [], "handled": False},
        "constant": [],
        "created": [],
    }


def test_question_marks_and_dashes_are_missing_like_text():
    report = clean.health_check(pd.DataFrame({"answer": ["yes", "?", "no", "-", "?"]}), [])
    assert [(code["value"], code["rows"]) for code in report["codes"]] == [("?", [1, 4]), ("-", [3])]


def recipe(kind: str, name: str, inputs: list[str], params: dict) -> dict:
    return {"id": name, "name": name, "kind": kind, "inputs": inputs, "params": params}


def test_the_health_check_leaves_out_built_terms_so_each_finding_runs_as_its_block():
    ltenure = recipe("log", "ltenure", ["tenure"], {"dropNonPositive": True})

    firstborn = {"dummies": [{"id": "f", "name": "firstborn", "values": [1]}], "base": [2]}
    recipes = [
        ltenure,
        recipe("power", "feducsq", ["feduc"], {"power": 2}),
        recipe("dummies", "birth", ["brthord"], firstborn),
    ]
    wage2 = ask("loadSample", {"name": "wage2"})["meta"]["hash"]
    report = ask(
        "healthCheck",
        {"panel": None, "key": key(wage2, ask("applyPipeline", {"dataset": wage2, "clean": [], "terms": recipes}))},
    )
    assert [(f["column"], f["count"]) for f in report["missing"]] == [("brthord", 83), ("meduc", 78), ("feduc", 194)]
    assert (report["codes"], report["constant"], report["duplicates"]["count"]) == ([], [], 0)
    for finding in report["missing"]:
        fix = block("dropMissing", {"columns": [finding["column"]]})
        assert "pipelineHash" in ask("applyPipeline", {"dataset": wage2, "clean": [fix], "terms": recipes})


def test_a_code_shows_only_when_it_is_far_more_common_than_the_whole_numbers_near_it():
    rng = np.random.default_rng(7)
    ages = pd.Series(np.r_[rng.integers(18, 90, 3000), [99] * 40], name="age")
    wages = pd.Series(np.r_[rng.uniform(3, 30, 500).round(2), [9.0] * 6, [8.0, 10.0, 11.0] * 6], name="wage")
    incomes = pd.Series(np.r_[np.zeros(300), rng.lognormal(10, 1, 3000).round(), [9999] * 8], name="income")
    report = clean.health_check(pd.concat([ages, wages, incomes], axis=1), [])
    assert [(code["column"], code["value"], code["count"]) for code in report["codes"]] == [("income", 9999, 8)]


# Each column holds a 99 and decoys near it: the digits in the other type, a leading zero, a decimal point, 9 and 990.
DECOYS = "score,label\n99,099\n99.0,99\n9,99.0\n990,x\n1,9\n2,990\n"


def marked(values: list) -> tuple[set[tuple[int, str]], int]:
    """The cells a Mark as missing block over both columns turns missing, and the count it reports."""
    dataset = load(DECOYS)
    result = built(dataset, [block("markMissing", {"columns": ["score", "label"], "values": values})])
    page = ask("rows", {"key": key(dataset, result), "offset": 0, "limit": 6})
    cells = {
        (row, name)
        for row, (score, label) in enumerate(page["values"])
        for name, cell in [("score", score), ("label", label)]
        if cell is None
    }
    return cells, result["effects"][0]["changed"]


@pytest.mark.parametrize(
    ("values", "cells"),
    [
        ([99], {(0, "score"), (1, "score")}),
        (["99"], {(1, "label")}),
        ([99, "99"], {(0, "score"), (1, "score"), (1, "label")}),
        ([99, 99, "99", "99"], {(0, "score"), (1, "score"), (1, "label")}),
    ],
)
def test_a_missing_code_matches_each_column_by_its_own_type_and_nothing_near_it(values: list, cells: set):
    assert marked(values) == (cells, len(cells))


def test_each_finding_is_fixed_by_its_block_and_the_effect_is_reported():
    dataset = load()
    blocks = [
        block("markMissing", {"columns": ["income"], "values": [-99]}, "codes"),
        block("markMissing", {"columns": ["hours"], "values": ["NA"]}, "text"),
        block("dropDuplicates", {}, "dupes"),
        block("dropMissing", {"columns": ["income", "hours"]}, "drop"),
    ]
    result = built(dataset, blocks)
    assert result["effects"] == [
        {"block": "codes", "dropped": 0, "changed": 6, "kept": 49},
        {"block": "text", "dropped": 0, "changed": 3, "kept": 49},
        {"block": "dupes", "dropped": 1, "changed": 0, "kept": 48},
        {"block": "drop", "dropped": 8, "changed": 0, "kept": 40},
    ]
    assert result["meta"]["rows"] == 49 - 1 - 8
    assert {"name": "hours", "kind": "numeric"} in result["meta"]["columns"]
    report = ask("healthCheck", {"panel": None, "key": key(dataset, result)})
    assert [(f["column"], f["handled"]) for f in report["missing"]] == [
        ("income", True),
        ("hours", True),
        ("pets", False),
    ]
    assert [(code["value"], code["handled"]) for code in report["codes"]] == [
        (-99, True),
        ("NA", True),
        ("None", False),
    ]
    assert report["duplicates"]["handled"] is True
    assert [(f["column"], f["count"], f["handled"]) for f in report["created"]] == [
        ("income", 6, True),
        ("hours", 3, True),
    ]


def test_the_original_data_never_changes_and_rows_keep_their_place_in_the_file():
    dataset = load()
    before = protocol._datasets[dataset].table.frame.copy()
    result = built(dataset, [block("filter", {"column": "income", "op": ">", "value": 2000})])
    pd.testing.assert_frame_equal(protocol._datasets[dataset].table.frame, before)
    assert load() == dataset
    page = ask("rows", {"key": key(dataset, result), "offset": 0, "limit": 2})
    assert page["positions"] == [28, 29]
    assert page["values"][0][:2] == [28, 2036]


def test_a_block_turned_off_does_nothing_and_blocks_apply_in_order():
    frame = pd.DataFrame({"educ": [12, 16, np.nan], "wage": [3.0, 5.0, 4.0]})
    blocks = [
        block("dropMissing", {"columns": ["educ"]}, "off", enabled=False),
        block("rename", {"from": "educ", "to": "schooling"}, "name"),
        block("filter", {"column": "schooling", "op": "!=", "value": 12}, "keep"),
    ]
    cleaned, effects = clean.apply_pipeline(frame, blocks)
    assert effects == [
        {"block": "name", "dropped": 0, "changed": 0, "kept": 3},
        {"block": "keep", "dropped": 2, "changed": 0, "kept": 1},
    ]
    assert cleaned.to_dict("list") == {"schooling": [16.0], "wage": [5.0]}
    assert frame.columns.tolist() == ["educ", "wage"]


def test_rename_changes_a_name_and_never_values():
    frame = pd.DataFrame({"educ": [12, 16], "wage": [3.0, 5.0]})
    renamed, _ = clean.apply_pipeline(frame, [block("rename", {"from": "wage", "to": "pay"})])
    assert renamed["pay"].tolist() == frame["wage"].tolist()
    assert renamed.columns.tolist() == ["educ", "pay"]


@pytest.mark.parametrize(
    "bad",
    [
        block("dropMissing", {"columns": ["salary"]}),
        block("rename", {"from": "wage", "to": "educ"}),
        block("filter", {"column": "wage", "op": ">", "value": "high"}),
        block("filter", {"column": "name", "op": "==", "value": 3}),
    ],
)
def test_a_block_the_data_cant_take_is_refused_in_plain_english(bad):
    frame = pd.DataFrame({"educ": [12, 16], "wage": [3.0, 5.0], "name": ["a", "b"]})
    with pytest.raises(EngineError) as raised:
        clean.apply_pipeline(frame, [bad])
    assert raised.value.kind == "bad-request"


def kept(text: str, column: str, op: str, value) -> list[int]:
    """The rows a filter keeps of a CSV, by their place in the file."""
    frame = io_read(text)
    return clean.apply_pipeline(frame, [block("filter", {"column": column, "op": op, "value": value})])[
        0
    ].index.tolist()


def io_read(text: str) -> pd.DataFrame:
    return read_file(text.encode(), "csv").frame


NUMBERS_AND_NA = "income\n10\n9\nNA\n100\n"


@pytest.mark.parametrize("op", ["<", "<=", ">", ">="])
def test_a_filter_never_puts_text_in_order_since_10_comes_before_9_there(op):
    with pytest.raises(EngineError) as raised:
        kept(NUMBERS_AND_NA, "income", op, "9")
    assert (raised.value.kind, str(raised.value)) == (
        "bad-request",
        "The filter puts income in order, but it holds text, where 10 comes before 9. Mark what isn't a number or a "
        "date in it as missing first, or compare with = or ≠.",
    )
    assert kept(NUMBERS_AND_NA, "income", "==", "9") == [1]
    assert kept(NUMBERS_AND_NA, "income", "!=", "NA") == [0, 1, 3]


DATES = 'day\n2020-01-05\n2020-02-01\n""\n2021-01-01\n'


@pytest.mark.parametrize("stored", ["text", "datetime"])
def test_a_filter_compares_dates_in_order_however_the_file_stores_them(stored):
    frame = io_read(DATES)
    if stored == "datetime":
        frame["day"] = pd.to_datetime(frame["day"])

    def rows(op: str, value) -> list[int]:
        return clean.apply_pipeline(frame, [block("filter", {"column": "day", "op": op, "value": value})])[
            0
        ].index.tolist()

    assert rows("<", "2020-02-01") == [0]
    assert rows(">=", "2020-02") == [1, 3]
    assert rows("==", "2020-01-05") == [0]
    assert rows("!=", "2020-01-05") == [1, 3]
    for value in ["1/2/2020", "soon", 2020]:
        with pytest.raises(EngineError) as raised:
            rows("<", value)
        assert raised.value.kind == "bad-request"
        assert "2020-01-31" in str(raised.value)


def test_a_column_that_is_not_all_dates_is_refused_as_text_however_far_down_the_other_value_is():
    text = "day\n" + "2020-01-05\n" * 150 + "NA\n"
    with pytest.raises(EngineError) as raised:
        kept(text, "day", ">", "2020-01-01")
    assert "Mark what isn't a number or a date in it as missing first" in str(raised.value)
    marked = [block("markMissing", {"columns": ["day"], "values": ["NA"]})]
    marked.append(block("filter", {"column": "day", "op": ">", "value": "2020-01-01"}, "b2"))
    assert len(clean.apply_pipeline(io_read(text), marked)[0]) == 150


def test_a_date_marked_missing_is_matched_in_a_column_stored_as_dates():
    frame = pd.DataFrame({"day": pd.to_datetime(["2020-01-05", "2020-02-01"])})
    marked, _ = clean.apply_pipeline(
        frame, [block("markMissing", {"columns": ["day"], "values": ["2020-02-01T00:00:00"]})]
    )
    assert marked["day"].isna().tolist() == [False, True]


def test_clean_compares_a_long_whole_number_by_every_digit():
    ids = "id\n9007199254740992\n9007199254740993\n5\n-9007199254740993\n-9007199254740992\n"
    assert kept(ids, "id", "==", "9007199254740993") == [1]
    assert kept(ids, "id", ">", "9007199254740992") == [1]
    assert kept(ids, "id", "==", "-9007199254740993") == [3]
    # Beside a fraction, which would turn the whole list into doubles.
    mark = block("markMissing", {"columns": ["id"], "values": ["9007199254740993", 0.5]})
    marked, effects = clean.apply_pipeline(io_read(ids), [mark])
    assert marked["id"].isna().tolist() == [False, True, False, False, False]
    assert effects[0]["changed"] == 1


def test_an_infinite_value_is_a_likely_missing_code_and_its_block_marks_it():
    frame = io_read("ratio,x\n1.5,1\ninf,2\n-inf,3\ninf,4\n2,5\n")
    found = [
        (c["column"], c["value"], c["count"], c["nearest"], c["handled"])
        for c in clean.health_check(frame, [])["codes"]
    ]
    assert found == [("ratio", "inf", 2, None, False), ("ratio", "-inf", 1, None, False)]
    mark = block("markMissing", {"columns": ["ratio"], "values": ["inf"]})
    marked, effects = clean.apply_pipeline(frame, [mark])
    assert effects[0]["changed"] == 2
    both = block("markMissing", {"columns": ["ratio"], "values": ["inf", "-inf"]})
    assert clean.apply_pipeline(frame, [both])[1][0]["changed"] == 3
    assert marked["ratio"].isna().tolist() == [False, True, False, True, False]
    assert [c["handled"] for c in clean.health_check(frame, [mark])["codes"]] == [True, False]


def test_numbers_left_once_a_text_code_is_marked_are_the_file_s_to_the_last_digit():
    rng = np.random.default_rng(1)
    values = [repr(float(v)) for v in rng.uniform(0, 1e6, 2000)]
    frame = io_read("x\n" + "\n".join([*values, "NA"]) + "\n")
    marked, _ = clean.apply_pipeline(frame, [block("markMissing", {"columns": ["x"], "values": ["NA"]})])
    assert marked["x"].tolist()[:-1] == [float(v) for v in values]


@pytest.mark.parametrize(("yes", "no"), [("TRUE", "FALSE"), ("True", "False"), ("true", "false")])
def test_true_and_false_left_once_a_text_code_is_marked_are_one_and_zero(yes, no):
    frame = io_read(f"union\n{yes}\n{no}\nNA\n{yes}\n")
    marked, _ = clean.apply_pipeline(frame, [block("markMissing", {"columns": ["union"], "values": ["NA"]})])
    assert marked["union"].dropna().tolist() == [1, 0, 1]


@pytest.mark.parametrize(
    ("values", "value"),
    [("TRUE FALSE NA TRUE", "TRUE"), ("true false NA true", "true"), ("2 1 NA 2", "2"), ("0.1 7 NA 0.1", "0.1")],
)
def test_a_text_value_still_filters_the_column_once_a_marked_code_leaves_it_numbers(values, value):
    frame = io_read("g\n" + "\n".join(values.split()) + "\n")
    mark = block("markMissing", {"columns": ["g"], "values": ["NA"]})
    keep = block("filter", {"column": "g", "op": "==", "value": value}, "b2")
    assert clean.apply_pipeline(frame, [mark, keep])[0].index.tolist() == [0, 3]


def test_true_is_no_number_in_a_column_that_holds_more_than_one_and_zero():
    with pytest.raises(EngineError) as raised:
        kept("educ\n0\n1\n12\n", "educ", "==", "TRUE")
    assert "which holds numbers" in str(raised.value)


def test_a_column_may_be_called_self():
    frame = io_read("self,x\n1,2\n-99,3\n")
    marked, _ = clean.apply_pipeline(frame, [block("markMissing", {"columns": ["self"], "values": [-99]})])
    assert marked["self"].isna().tolist() == [False, True]


def recode(column: str, pairs: dict | list[tuple], id_: str = "b1") -> dict:
    listed = pairs.items() if isinstance(pairs, dict) else pairs
    return block("recode", {"column": column, "map": [{"from": old, "to": new} for old, new in listed]}, id_)


# A survey whose sex and grade are written several ways, with a missing cell in each and text among the scores.
WRITTEN = "sex,grade,score,hours\n" + "".join(
    f"{['male', 'M', 'Female', 'female', ''][i % 5]},{[1, 2, 9, ''][i % 4]},{['one', '2', '3.5'][i % 3]},{20 + i % 7}\n"
    for i in range(60)
)


@pytest.mark.parametrize(
    ("column", "pairs"),
    [
        ("sex", {"male": "Male", "M": "Male", "female": "Female"}),
        ("sex", {"M": "male", "male": "M"}),
        ("sex", {"m": "Male"}),
        ("grade", {9: 3, 1: 1.5}),
        ("grade", {7: 3}),
        ("hours", {20: 21, 21: 20, 26: 0.5}),
        ("hours", {"20": 21}),
        ("score", {"one": "uno"}),
    ],
    ids=["text", "a swap", "text not there", "numbers", "a number not there", "whole", "text of a number", "some"],
)
def test_recode_values_is_pandas_replace_whatever_the_order_of_its_map(column, pairs):
    frame, native = io_read(WRITTEN), as_loaded(WRITTEN)
    if column == "hours" and "20" in pairs:
        pairs, expected = pairs, {20: 21}
    else:
        expected = pairs
    want = native[column].replace(expected)
    for listed in (list(pairs.items()), list(pairs.items())[::-1]):
        recoded, effects = clean.apply_pipeline(frame, [recode(column, listed)])
        pd.testing.assert_series_equal(recoded[column], want, check_dtype=False)
        pd.testing.assert_frame_equal(recoded.drop(columns=column), frame.drop(columns=column))
        changed = int((want.fillna("") != native[column].fillna("")).sum())
        assert effects == [{"block": "b1", "dropped": 0, "changed": changed, "kept": len(native)}]
    pd.testing.assert_frame_equal(frame, io_read(WRITTEN))


def test_recode_values_on_wage1_is_pandas_replace_and_gives_the_same_answer_again(wooldridge_data):
    native = wooldridge_data("wage1")
    dataset = ask("loadSample", {"name": "wage1"})["meta"]["hash"]
    blocks = [recode("educ", {0: 2, 18: 17}), recode("wage", {float(native["wage"][0]): 3.25}, "b2")]
    result = built(dataset, blocks)
    assert built(dataset, blocks) == result
    page = ask("rows", {"key": key(dataset, result), "offset": 0, "limit": 526})
    names = [column["name"] for column in result["meta"]["columns"]]
    frame = pd.DataFrame(page["values"], columns=names)
    want = native.assign(
        educ=native["educ"].replace({0: 2, 18: 17}), wage=native["wage"].replace({native["wage"][0]: 3.25})
    )
    pd.testing.assert_frame_equal(frame.astype(float), want[names].astype(float))
    assert [effect["changed"] for effect in result["effects"]] == [
        int((want[name] != native[name]).sum()) for name in ("educ", "wage")
    ]
    assert min(effect["changed"] for effect in result["effects"]) > 0
    assert [(effect["dropped"], effect["kept"]) for effect in result["effects"]] == [(0, 526)] * 2


@pytest.mark.parametrize("one", [1, "1", "1.0"])
def test_a_text_column_recode_values_leaves_only_numbers_becomes_a_number_column(one):
    dataset = load(WRITTEN)
    result = built(dataset, [recode("score", {"one": one})])
    assert {"name": "score", "kind": "numeric"} in result["meta"]["columns"]
    recoded, _ = clean.apply_pipeline(io_read(WRITTEN), [recode("score", {"one": one})])
    assert recoded["score"].tolist() == [1.0, 2.0, 3.5] * 20
    still_text, _ = clean.apply_pipeline(io_read(WRITTEN), [recode("score", {"2": 7})])
    assert still_text["score"].tolist() == ["one", "7", "3.5"] * 20
    yes = "union\nyes\nno\n\nyes\n"
    truth, _ = clean.apply_pipeline(io_read(yes + "no\n"), [recode("union", {"yes": "TRUE", "no": "FALSE"})])
    assert truth["union"].tolist() == [1, 0, 1, 0]


@pytest.mark.parametrize("word", ["nan", "NaN", "NA", "None", " ", "null", "NaT", "."])
def test_recode_values_never_makes_a_value_missing(word):
    """Text that often stands for missing stays text (5.1), and among numbers it is refused."""
    frame = io_read(WRITTEN)
    recoded, _ = clean.apply_pipeline(frame, [recode("score", {"one": word, "2": word, "3.5": word})])
    assert recoded["score"].tolist() == [word] * 60
    for column, old in (("sex", "male"), ("score", "one")):
        recoded, _ = clean.apply_pipeline(frame, [recode(column, {old: word})])
        assert recoded[column].isna().tolist() == frame[column].isna().tolist()
    with pytest.raises(EngineError):
        clean.apply_pipeline(frame, [recode("hours", {20: word})])


@pytest.mark.parametrize(
    ("column", "pairs", "words"),
    [
        ("hours", [(20, "young")], "holds numbers"),
        ("day", [("2020-01-05", "soon")], "Write the date as year-month-day"),
        ("day", [("2020-01-05", 7)], "holds dates"),
        ("sex", [("male", "Male"), ("male", "M")], "twice"),
        ("hours", [(20, 1), ("20", 2)], "twice"),
        ("hours", [("20.0", 1), ("20", 2)], "twice"),
        ("age", [(20, 1)], "no column called age"),
    ],
)
def test_a_recode_the_column_cant_take_is_refused_in_plain_english(column, pairs, words):
    frame = io_read(WRITTEN)
    frame["day"] = pd.to_datetime("2020-01-05")
    with pytest.raises(EngineError) as raised:
        clean.apply_pipeline(frame, [recode(column, pairs)])
    assert raised.value.kind == "bad-request"
    assert words in str(raised.value)


def test_a_recode_whose_value_is_gone_does_nothing_even_where_its_new_value_wouldnt_fit():
    frame = io_read("x\n1\n2\nunknown\n")
    mark = block("markMissing", {"columns": ["x"], "values": ["unknown"]})
    recoded, effects = clean.apply_pipeline(frame, [mark, recode("x", {"unknown": "other"}, "b2")])
    assert recoded["x"].tolist()[:2] == [1, 2] and effects[1]["changed"] == 0


@pytest.mark.parametrize(("old", "new", "left"), [("1", "5", [5, 2]), ("2", 7, [1, 7]), ("TRUE", "3", [1, 2])])
def test_a_recode_built_on_text_picks_the_same_values_once_a_marked_code_leaves_it_numbers(old, new, left):
    mark = block("markMissing", {"columns": ["x"], "values": ["NA"]})
    recoded, _ = clean.apply_pipeline(io_read("x\n1\n2\nNA\n"), [mark, recode("x", {old: new}, "b2")])
    assert recoded["x"].dropna().tolist() == left


def test_recode_values_keeps_a_date_column_dates_an_infinity_reachable_and_long_whole_numbers_apart():
    frame = pd.DataFrame({"day": pd.to_datetime(["2020-01-05", "2020-02-01", None])})
    recoded, effects = clean.apply_pipeline(frame, [recode("day", {"2020-02-01T00:00:00": "2021-03-04"})])
    assert recoded["day"].tolist()[:2] == [pd.Timestamp("2020-01-05"), pd.Timestamp("2021-03-04")]
    assert pd.isna(recoded["day"][2]) and effects[0]["changed"] == 1
    ratio, _ = clean.apply_pipeline(io_read("ratio\n1.5\ninf\n-inf\n"), [recode("ratio", {"inf": 9, "-inf": -9})])
    assert ratio["ratio"].tolist() == [1.5, 9, -9]
    ids = io_read("id\n9007199254740992\n9007199254740993\n5\n")
    for new, left in (("9007199254740995", 9007199254740995), ("7", 7), (7.0, 7)):
        kept_apart, _ = clean.apply_pipeline(ids, [recode("id", {5: new})])
        assert kept_apart["id"].tolist() == [9007199254740992, 9007199254740993, left]
    kept_apart, _ = clean.apply_pipeline(ids, [recode("id", {"9007199254740993": 7})])
    assert kept_apart["id"].tolist() == [9007199254740992, 7, 5]


def test_recode_values_takes_a_number_too_long_or_large_for_the_column_that_holds_it():
    whole, _ = clean.apply_pipeline(io_read("x\n1\n2\n"), [recode("x", {1: 1e25})])
    assert whole["x"].tolist() == [1e25, 2]
    long, _ = clean.apply_pipeline(io_read("x\n1\n2\n"), [recode("x", {1: "123456789012345678901234567890"})])
    assert long["x"].tolist() == [123456789012345678901234567890.0, 2]
    for new in (1000, 2**63, -(2**70), 1.5, 1e25, "inf"):
        for dtype in ("int8", "int64", "uint64", "float32", "float64"):
            frame = pd.DataFrame({"x": np.array([1, 2, 3], dtype)})
            recoded, effects = clean.apply_pipeline(frame, [recode("x", {1: new, 2: 2**65})])
            assert recoded["x"].tolist() == pytest.approx([float(new), 2**65, 3], rel=1e-7), (new, dtype)
            assert effects[0]["changed"] == 2
    past = io_read("id\n9223372036854775809\n9223372036854775810\n5\n")
    exact, _ = clean.apply_pipeline(past, [recode("id", {"9223372036854775809": 7})])
    assert exact["id"].tolist() == [7, 9223372036854775810, 5]


def test_recode_values_stores_a_single_precision_column_s_new_value_in_single_precision():
    frame = pd.DataFrame({"share": np.array([0.1, 0.2, 0.3], "float32")})
    alike = [recode("share", {0.1: 0.3}), block("filter", {"column": "share", "op": "==", "value": 0.3}, "b2")]
    assert clean.apply_pipeline(frame, alike)[0].index.tolist() == [0, 2]
    huge, _ = clean.apply_pipeline(frame, [recode("share", {0.1: 1e300})])
    assert huge["share"].tolist() == [1e300, float(np.float32(0.2)), float(np.float32(0.3))]


def test_the_health_check_reads_a_recoded_pipeline_and_a_recode_handles_no_finding():
    dataset = load()
    blocks = [recode("income", {-99: 0}), recode("hours", {"NA": 0}, "b2")]
    report = ask("healthCheck", {"panel": None, "key": key(dataset, built(dataset, blocks))})
    assert report["created"] == []
    assert not any(finding["handled"] for finding in [*report["codes"], *report["missing"], report["duplicates"]])


@pytest.mark.parametrize(
    "params",
    [
        {"column": "sex", "map": []},
        {"column": "sex"},
        {"map": [{"from": "a", "to": "b"}]},
        {"column": "sex", "map": [{"from": "a"}]},
        {"column": "sex", "map": [{"from": "", "to": "b"}]},
        {"column": "sex", "map": [{"from": "a", "to": ""}]},
        {"column": "sex", "map": [{"from": "a", "to": None}]},
        {"column": "sex", "map": [{"from": None, "to": "b"}]},
        {"column": "sex", "map": [{"from": "a", "to": True}]},
        {"column": "sex", "map": {"a": "b"}},
    ],
)
def test_a_malformed_recode_is_refused_at_the_engine_s_door(params):
    assert built(load(WRITTEN), [block("recode", params)])["kind"] == "bad-request"
