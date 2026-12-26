"""What Read values may show and send (P3.8, rule 1): each list against pandas value_counts, and each count under 10
absent."""

import json
from datetime import date
from io import BytesIO

import numpy as np
import pandas as pd
import pytest
from test_io import xlsx

from ceteris_engine import protocol


def ask(type_: str, payload: dict, data: bytes | None = None) -> dict:
    response = json.loads(protocol.respond(json.dumps({"id": "r1", "type": type_, "payload": payload}), data))
    return response["result"] if response["ok"] else response["error"]


def load(data: pd.DataFrame | bytes, fmt: str = "csv") -> str:
    data = data if isinstance(data, bytes) else data.to_csv(index=False).encode()
    return ask("loadDataset", {"name": f"survey.{fmt}", "format": fmt}, data)["hash"]


def key_of(dataset: str, clean: list[dict]) -> dict:
    built = ask("applyPipeline", {"dataset": dataset, "clean": clean, "terms": []})
    return {"dataset": dataset, "pipeline": built["pipelineHash"], "recipes": built["recipeHash"]}


def values(dataset: str, *columns: str, clean: list[dict] = ()) -> dict:
    return ask("columnValues", {"key": key_of(dataset, list(clean)), "columns": list(columns)})


def block(kind: str, **params) -> dict:
    return {"id": kind, "enabled": True, "kind": kind, "params": params}


def native(column: pd.Series) -> list[dict]:
    """P3.8's list by pandas value_counts alone: the counts of 10 and more from the largest, then the values fewer rows
    hold, which show no count, so by value; equally common ones by value too."""
    counts = column.value_counts()
    ordered = sorted(counts.items(), key=lambda item: (-item[1] if item[1] >= 10 else 0, item[0]))
    return [{"value": value, "count": int(n) if n >= 10 else "fewer than 10"} for value, n in ordered]


def under_ten(result: dict) -> list:
    """Every number under 10 in the answer but the values themselves."""

    def numbers(item) -> list:
        if isinstance(item, dict):
            return [n for name, inner in item.items() if name != "value" for n in numbers(inner)]
        if isinstance(item, list):
            return [n for inner in item for n in numbers(inner)]
        return [item] if isinstance(item, int | float) else []

    return [n for n in numbers(result) if n < 10]


def survey() -> pd.DataFrame:
    """240 rows: Skye is held by 10 and Lundy by 9, income has a few codes, note is mostly missing and empty wholly."""
    region = ["Lundy"] * 9 + ["south"] * 90 + ["Skye"] * 10 + ["north"] * 90 + ["Sark"] * 1 + ["skye"] * 2
    income = [-99] * 12 + [-999] * 9 + [1000 + 50 * (i % 30) for i in range(219)]
    frame = pd.DataFrame({"region": [*region, *[None] * 38], "income": income})
    frame["share"] = [0.1 + 0.2 if i % 3 else 7.0 for i in range(240)]
    frame["note"] = ["see file" if i in (3, 200) else None for i in range(240)]
    frame["empty"] = np.nan
    return frame


def test_each_column_s_values_are_value_counts_with_no_count_under_10():
    frame = survey()
    result = values(load(frame), *frame)
    assert result == {"columns": [{"column": name, "values": native(frame[name].dropna())} for name in frame]}
    region = {row["value"]: row["count"] for row in result["columns"][0]["values"]}
    assert (region["Skye"], region["Lundy"], region["Sark"]) == (10, "fewer than 10", "fewer than 10")
    assert result["columns"][3]["values"] == [{"value": "see file", "count": "fewer than 10"}]
    assert result["columns"][4]["values"] == []
    assert under_ten(result) == []


def test_wage1_s_values_are_value_counts(wooldridge_data):
    frame = wooldridge_data("wage1")
    dataset = ask("loadSample", {"name": "wage1"})["meta"]["hash"]
    result = values(dataset, *frame.columns)
    assert result == {"columns": [{"column": name, "values": native(frame[name])} for name in frame]}
    assert under_ten(result) == []


@pytest.mark.parametrize("make", [str, float], ids=["text", "numbers"])
def test_a_column_of_500_values_is_listed_and_one_of_501_sends_none(make):
    code = (lambda i: f"code-{i}") if make is str else float
    frame = pd.DataFrame({"kept": [code(7000 + i % 500) for i in range(1002)]})
    frame["left"] = [code(3000 + i % 501) for i in range(1002)]
    result = values(load(frame), "left", "kept")
    assert result["columns"][0] == {"column": "left", "leftOut": "more than 500 different values"}
    assert result["columns"][1] == {"column": "kept", "values": native(frame["kept"])}
    assert len(result["columns"][1]["values"]) == 500
    assert not any(str(code(3000 + i)) in json.dumps(result) for i in range(501))
    # A missing cell is no value of its own.
    frame.loc[0, "kept"] = None
    assert len(values(load(frame), "kept")["columns"][0]["values"]) == 500


def test_shuffling_the_rows_changes_nothing_so_no_two_columns_can_be_paired():
    frame = survey()
    as_filed = values(load(frame), *frame)
    assert len(as_filed["columns"]) == len(frame.columns)
    for seed in range(5):
        shuffled = frame.sample(frac=1, random_state=seed)
        assert load(shuffled) != load(frame)
        assert values(load(shuffled), *frame) == as_filed


def test_the_order_of_the_values_under_10_says_nothing_of_their_counts():
    held = {"b": 1, "d": 9, "a": 5, "c": 8}
    frame = pd.DataFrame({"x": [value for value, n in held.items() for _ in range(n)]})
    assert [row["value"] for row in values(load(frame), "x")["columns"][0]["values"]] == ["a", "b", "c", "d"]


def test_the_values_are_the_cleaned_data_s_under_the_column_s_loaded_name():
    frame = survey()
    clean = [
        block("rename", **{"from": "region", "to": "island"}),
        block("recode", column="island", map=[{"from": "skye", "to": "Skye"}]),
        block("filter", column="island", op="!=", value="north"),
        block("markMissing", columns=["island"], values=["Sark"]),
    ]
    kept = frame["region"].replace({"skye": "Skye"})
    kept = kept[~kept.isin(["north", "Sark"])].dropna()
    result = values(load(frame), "region", clean=clean)
    assert result == {"columns": [{"column": "region", "values": native(kept)}]}
    assert {"value": "Skye", "count": 12} in result["columns"][0]["values"]
    assert values(load(frame), "island", clean=clean)["kind"] == "bad-request"


def test_values_of_mixed_types_dates_infinities_and_long_whole_numbers_come_as_json_carries_them():
    cells = [5, "5", "x", 7.5]
    rows = [[cells[i % 4], date(2020, 1, 1 + i % 2), i % 3] for i in range(48)]
    result = values(load(xlsx([["code", "day", "n"], *rows]), "xlsx"), "code", "day", "n")
    assert result["columns"] == [
        {"column": "code", "values": [{"value": v, "count": n} for v, n in [("5", 24), ("7.5", 12), ("x", 12)]]},
        {"column": "day", "values": [{"value": v, "count": 24} for v in ("2020-01-01", "2020-01-02")]},
        {"column": "n", "values": [{"value": v, "count": 16} for v in (0, 1, 2)]},
    ]
    long = "id,ratio\n" + "9007199254740993,inf\n9007199254740992,1\n" * 10
    assert values(load(long.encode()), "id", "ratio")["columns"] == [
        {"column": "id", "values": [{"value": f"900719925474099{i}", "count": 10} for i in (2, 3)]},
        {"column": "ratio", "values": [{"value": 1, "count": 10}, {"value": "inf", "count": 10}]},
    ]


def test_a_recode_finds_every_row_of_each_value_the_list_gives():
    """Read values builds its blocks from these values, as JSON carries them."""
    typed = pd.DataFrame({"share": np.array([0.1, 0.7, np.nan], "float32")[np.arange(60) % 3]})
    typed["town"] = [["Malmö", " x ", "NA", ""][i % 4] for i in range(60)]
    typed["day"] = [[pd.Timestamp(2020, 1, 5), pd.Timestamp(2020, 1, 5, 10, 30)][i % 2] for i in range(60)]
    stored = BytesIO()
    typed.to_stata(stored, write_index=False, version=118)
    long = "id,ratio\n" + "9007199254740993,inf\n9007199254740992,1.1\n5,-inf\n" * 20
    new = {"share": 3, "town": "new", "day": "1999-01-01", "id": 3, "ratio": 3}
    for dataset, columns in ((load(stored.getvalue(), "dta"), list(typed)), (load(long.encode()), ["id", "ratio"])):
        for listed in values(dataset, *columns)["columns"]:
            assert len(listed["values"]) >= 2
            for row in listed["values"]:
                step = block(
                    "recode", column=listed["column"], map=[{"from": row["value"], "to": new[listed["column"]]}]
                )
                built = ask("applyPipeline", {"dataset": dataset, "clean": [step], "terms": []})
                assert built["effects"][0]["changed"] == row["count"], (listed["column"], row)


@pytest.mark.parametrize("columns", [None, "region", [], [7], [""], ["nothing"]])
def test_a_request_for_no_column_or_one_the_data_lacks_is_refused(columns):
    dataset = load(survey())
    assert ask("columnValues", {"key": key_of(dataset, []), "columns": columns})["kind"] == "bad-request"


def test_the_engine_asks_for_a_dataset_it_no_longer_holds():
    key = key_of(load(survey()), [])
    protocol._datasets.clear()
    assert ask("columnValues", {"key": key, "columns": ["region"]})["kind"] == "missing-dataset"
