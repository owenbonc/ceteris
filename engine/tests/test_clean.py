import json

import numpy as np
import pandas as pd
import pytest

from ceteris_engine import EngineError, clean, protocol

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


def test_the_health_check_lists_each_problem_with_the_block_that_fixes_it():
    dataset = load()
    report = ask("healthCheck", {"key": key(dataset, built(dataset, []))})
    assert report == {
        "missing": [{"column": "income", "count": 1}, {"column": "hours", "count": 2}, {"column": "pets", "count": 1}],
        "codes": [
            {"column": "income", "value": -99, "count": 6},
            {"column": "hours", "value": "NA", "count": 3},
            {"column": "pets", "value": "None", "count": 26},
        ],
        "duplicates": 1,
        "constant": ["country"],
    }


def test_a_textbook_sample_passes_the_health_check(wage1):
    assert clean.health_check(wage1) == {"missing": [], "codes": [], "duplicates": 0, "constant": []}


def test_question_marks_and_dashes_are_missing_like_text():
    report = clean.health_check(pd.DataFrame({"answer": ["yes", "?", "no", "-", "?"]}))
    assert report["codes"] == [
        {"column": "answer", "value": "?", "count": 2},
        {"column": "answer", "value": "-", "count": 1},
    ]


def recipe(kind: str, name: str, inputs: list[str], params: dict) -> dict:
    return {"id": name, "name": name, "kind": kind, "inputs": inputs, "params": params}


def test_the_health_check_leaves_out_built_terms_so_each_finding_runs_as_its_block():
    ltenure = recipe("log", "ltenure", ["tenure"], {"dropNonPositive": True})
    wage1 = ask("loadSample", {"name": "wage1"})["meta"]["hash"]
    with_ltenure = ask("applyPipeline", {"dataset": wage1, "clean": [], "terms": [ltenure]})
    assert ask("healthCheck", {"key": key(wage1, with_ltenure)}) == {
        "missing": [],
        "codes": [],
        "duplicates": 0,
        "constant": [],
    }

    firstborn = {"dummies": [{"id": "f", "name": "firstborn", "values": [1]}], "base": [2]}
    recipes = [
        ltenure,
        recipe("power", "feducsq", ["feduc"], {"power": 2}),
        recipe("dummies", "birth", ["brthord"], firstborn),
    ]
    wage2 = ask("loadSample", {"name": "wage2"})["meta"]["hash"]
    report = ask(
        "healthCheck", {"key": key(wage2, ask("applyPipeline", {"dataset": wage2, "clean": [], "terms": recipes}))}
    )
    assert report == {
        "missing": [
            {"column": "brthord", "count": 83},
            {"column": "meduc", "count": 78},
            {"column": "feduc", "count": 194},
        ],
        "codes": [],
        "duplicates": 0,
        "constant": [],
    }
    for finding in report["missing"]:
        fix = block("dropMissing", {"columns": [finding["column"]]})
        assert "pipelineHash" in ask("applyPipeline", {"dataset": wage2, "clean": [fix], "terms": recipes})


def test_a_code_shows_only_when_it_is_far_more_common_than_the_whole_numbers_near_it():
    rng = np.random.default_rng(7)
    ages = pd.Series(np.r_[rng.integers(18, 90, 3000), [99] * 40], name="age")
    wages = pd.Series(np.r_[rng.uniform(3, 30, 500).round(2), [9.0] * 6, [8.0, 10.0, 11.0] * 6], name="wage")
    incomes = pd.Series(np.r_[np.zeros(300), rng.lognormal(10, 1, 3000).round(), [9999] * 8], name="income")
    report = clean.health_check(pd.concat([ages, wages, incomes], axis=1))
    assert report["codes"] == [{"column": "income", "value": 9999, "count": 8}]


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
        {"block": "codes", "dropped": 0, "changed": 6},
        {"block": "text", "dropped": 0, "changed": 3},
        {"block": "dupes", "dropped": 1, "changed": 0},
        {"block": "drop", "dropped": 8, "changed": 0},
    ]
    assert result["meta"]["rows"] == 49 - 1 - 8
    assert {"name": "hours", "kind": "numeric"} in result["meta"]["columns"]
    report = ask("healthCheck", {"key": key(dataset, result)})
    assert (report["missing"], report["duplicates"]) == ([], 0)
    assert [code["value"] for code in report["codes"]] == ["None"]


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
    assert effects == [{"block": "name", "dropped": 0, "changed": 0}, {"block": "keep", "dropped": 2, "changed": 0}]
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
