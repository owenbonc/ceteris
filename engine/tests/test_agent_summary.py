"""What an ask may carry about the data (P3.2): each number against pandas, and each withheld item absent."""

import json
from io import BytesIO

import numpy as np
import pandas as pd
import pytest

from ceteris_engine import protocol

KINDS = {
    "id": "numeric",
    "region": "categorical",
    "member": "numeric",
    "income": "numeric",
    "person": "text",
    "blank": "numeric",
}


def survey(copies: int = 0) -> pd.DataFrame:
    """240 rows, copies of them entered twice: Lundy is held by 9 rows and Skye by 10, member takes two values, and
    income has a code held by 12 rows and one held by 9."""
    rows = pd.DataFrame({"id": [70001 + 13 * i for i in range(240)]})
    rows["region"] = ["Lundy"] * 9 + ["Skye"] * 10 + ["south"] * 90 + ["north"] * 131
    rows["member"] = [3.25 if i % 3 else 7.75 for i in range(240)]
    rows["income"] = [-99] * 12 + [-999] * 9 + [41017 + 37 * i for i in range(219)]
    rows["person"] = [f"Person-{i:03}" for i in range(240)]
    rows["blank"] = np.nan
    return pd.concat([rows, rows.tail(copies)], ignore_index=True)


def ask(type_: str, payload: dict, data: bytes | None = None) -> dict:
    response = json.loads(protocol.respond(json.dumps({"id": "r1", "type": type_, "payload": payload}), data))
    return response["result"] if response["ok"] else response["error"]


def load(frame: pd.DataFrame | str) -> str:
    text = frame if isinstance(frame, str) else frame.to_csv(index=False)
    return ask("loadDataset", {"name": "survey.csv", "format": "csv"}, text.encode())["hash"]


def summary(dataset: str, kinds: dict[str, str], level: str = "summaries", clean: list[dict] | None = None) -> dict:
    built = ask("applyPipeline", {"dataset": dataset, "clean": clean or [], "terms": []})
    key = {"dataset": dataset, "pipeline": built["pipelineHash"], "recipes": built["recipeHash"]}
    columns = [{"column": name, "kind": kind} for name, kind in kinds.items()]
    return ask("agentSummary", {"key": key, "columns": columns, "level": level})


def one(values: list, kind: str) -> dict:
    """The summary of one column, named x."""
    return summary(load(pd.DataFrame({"x": values, "row": range(len(values))})), {"x": kind})["columns"][0]


def block(kind: str, params: dict) -> dict:
    return {"id": "b1", "enabled": True, "kind": kind, "params": params}


def sent(result: dict) -> str:
    """The summary's text without each column's name in the loaded file, which only the app reads."""

    def without(value):
        if isinstance(value, dict):
            return {key: without(item) for key, item in value.items() if key != "column"}
        return [without(item) for item in value] if isinstance(value, list) else value

    return json.dumps(without(result))


def native(frame: pd.DataFrame, kinds: dict[str, str]) -> list[dict]:
    """P3.2's summary of each column, by pandas and NumPy alone."""
    expected = []
    for name, kind in kinds.items():
        present = frame[name].dropna()
        gone = len(frame) - len(present)
        share = "none" if gone == 0 else "fewer than 10 rows" if gone < 10 else round(gone / len(frame) * 100)
        column = {"column": name, "name": name, "missing": share if len(present) else "all"}
        column["distinct"] = len(set(present))
        if kind in ("categorical", "text", "binary"):
            sizes = present.groupby(present).size()
            column["labels"] = sorted(sizes[sizes > 9].index, key=lambda label: (-sizes[label], label))[:50]
        elif len(set(present)) > 2 and len(present) > 9:
            for statistic, value in (("mean", np.mean(present)), ("sd", np.std(present, ddof=1))):
                column[statistic] = float(np.format_float_positional(value, precision=3, fractional=False))
        expected.append(column)
    return expected


@pytest.mark.parametrize("sample", ["wage1", "wagepan"])
def test_a_textbook_dataset_s_summary_is_pandas_s(wooldridge_data, sample):
    meta = ask("loadSample", {"name": sample})["meta"]
    kinds = {column["name"]: column["kind"] for column in meta["columns"]}
    frame = wooldridge_data(sample)
    assert summary(meta["hash"], kinds) == {
        "level": "summaries",
        "columns": native(frame, kinds),
        "codes": [],
        "duplicates": None,
    }


def test_a_survey_s_summary_is_pandas_s_and_leaves_out_what_stands_for_fewer_than_10_rows():
    frame = survey()
    result = summary(load(frame), KINDS)
    assert result == {
        "level": "summaries",
        "columns": native(frame, KINDS),
        "codes": [{"column": "income", "value": -99, "share": 5}],
        "duplicates": None,
    }
    columns = {column["column"]: column for column in result["columns"]}
    assert columns["region"]["labels"] == ["north", "south", "Skye"]
    assert columns["person"]["labels"] == []
    assert not {"mean", "sd"} & (columns["member"].keys() | columns["blank"].keys())

    text = sent(result)
    withheld = ["Lundy", "-999", "Person-", f"{frame['member'].mean():.3g}"]
    numbers = frame[["id", "member", "income"]]
    withheld += [f"{bound:g}" for bound in [*numbers.min(), *numbers.max()]]
    assert [item for item in withheld if item in text] == []


def test_meaning_carries_names_and_labels_and_no_number_from_the_data():
    result = summary(load(survey(copies=10)), KINDS, level="meaning")
    assert result == {
        "level": "meaning",
        "columns": [
            {"column": "id", "name": "id"},
            {"column": "region", "name": "region", "labels": ["north", "south", "Skye"]},
            {"column": "member", "name": "member"},
            {"column": "income", "name": "income"},
            {"column": "person", "name": "person", "labels": []},
            {"column": "blank", "name": "blank"},
        ],
    }


@pytest.mark.parametrize(("copies", "found"), [(9, None), (10, {"rows": 10, "identifier": True})])
def test_duplicate_rows_are_told_from_10_on(copies, found):
    frame = survey(copies)
    assert summary(load(frame), KINDS)["duplicates"] == found
    if found:
        assert found["rows"] == frame.duplicated().sum()


@pytest.mark.parametrize(
    ("columns", "identifier"),
    [
        ({"id": [*range(30)], "sex": ["f", "m"] * 15}, True),
        # Every record differs from the rest, but no one column tells them apart.
        ({"firm": [i // 5 for i in range(30)], "year": [*range(5)] * 6}, False),
        # A missing value names no row, so an id with one is no identifier.
        ({"id": [None, *range(29)], "sex": ["f", "m"] * 15}, False),
    ],
)
def test_the_data_has_an_identifier_when_a_column_tells_the_rows_left_without_duplicates_apart(columns, identifier):
    records = pd.DataFrame(columns)
    entered_twice = pd.concat([records, records.head(12)], ignore_index=True)
    left = entered_twice.drop_duplicates()
    assert identifier == any(left[name].dropna().nunique() == len(left) for name in left)
    found = summary(load(entered_twice), dict.fromkeys(columns, "text"))["duplicates"]
    assert found == {"rows": entered_twice.duplicated().sum(), "identifier": identifier}


def test_a_file_with_no_header_row_sends_none_of_its_first_row_as_names():
    first = ["3.1", "2019-04-05", "Ines Duarte", "", "3.1", "05jan2021", "-7", "NA"]
    lines = [
        first,
        *([f"{10 + i}.5", f"2020-02-{1 + i % 28:02}", f"Person-{i}", i, i, "06feb2021", i, i] for i in range(40)),
    ]
    dataset = load("".join(",".join(map(str, line)) + "\n" for line in lines))
    kinds = {
        "3.1": "numeric",
        "2019-04-05": "date",
        "Ines Duarte": "text",
        "Unnamed: 3": "numeric",
        "3.1.1": "numeric",
        "05jan2021": "text",
        "-7": "numeric",
        "NA": "numeric",
    }
    for level in ("meaning", "summaries"):
        result = summary(dataset, kinds, level)
        assert [column["column"] for column in result["columns"]] == [*kinds]
        assert [column["name"] for column in result["columns"]] == [f"column {n}" for n in range(1, 9)]
        assert [value for value in first if value and value in sent(result)] == []


def test_a_file_has_no_header_row_when_every_number_column_is_named_by_a_value():
    def names(columns: dict[str, list], clean: list[dict] | None = None) -> list[str]:
        kinds = dict.fromkeys(columns, "text")
        result = summary(load(pd.DataFrame(columns)), kinds, "meaning", clean)
        return [column["name"] for column in result["columns"]]

    people, numbers = [f"Person-{i}" for i in range(20)], [*range(20)]
    # A number column with a name of its own shows a header, with years among its names.
    assert names({"id": numbers, "country": people, "1990": numbers}) == ["id", "country", "column 3"]
    assert names({"country": people, "city": people}) == ["country", "city"]
    headerless = {"Ines": people, "34": numbers, "left early": [None] * 20}
    assert names(headerless) == ["column 1", "column 2", "column 3"]
    rename = block("rename", {"from": "Ines", "to": "person"})
    assert names(headerless, [rename]) == ["person", "column 2", "column 3"]


def test_a_withheld_name_counts_its_place_in_the_loaded_file_and_a_rename_is_the_user_s_own():
    dataset = load(pd.DataFrame({"wage": range(20), "1.5": range(20), "2.5": range(20)}))
    rename = block("rename", {"from": "2.5", "to": "tenure"})
    columns = summary(dataset, {"2.5": "numeric", "1.5": "numeric"}, clean=[rename])["columns"]
    assert [(column["column"], column["name"]) for column in columns] == [("2.5", "tenure"), ("1.5", "column 2")]
    rename = block("rename", {"from": "wage", "to": "1976"})
    assert summary(dataset, {"wage": "numeric"}, clean=[rename])["columns"][0]["name"] == "column 1"


@pytest.mark.parametrize(
    "name",
    [
        "12",
        "-0.5",
        ".5",
        "1e5",
        "1.5E-03",
        "1,250",
        "3,10",
        "$12.50",
        "45%",
        "(5)",
        "1976",
        "3.1.1",
        "18-24",
        "2020-01-05",
        "2020-01-05T10:00:00Z",
        "12/31/2020",
        "31.12.2020",
        "2020-01-05.1",
        "1/5/2020 3:04:00 PM",
        "05jan2020",
        "5 January 2020",
        "Jan-20",
        "March 5, 1976",
        "1990q1",
        "1990m12",
        "1990q1.1",
    ],
)
def test_a_name_that_reads_as_a_number_or_a_date_is_withheld(name):
    dataset = load(pd.DataFrame({"wage": range(20), name: range(20)}))
    assert summary(dataset, {name: "numeric"}, "meaning")["columns"] == [{"column": name, "name": "column 2"}]


@pytest.mark.parametrize(
    "name",
    [
        "educ",
        "exper2",
        "401k",
        "pm10",
        "q1",
        "t1",
        "sat1",
        "may",
        "march",
        "decile",
        "inf",
        "nan",
        "e401k",
        "y1990",
        "wage.1",
        "1st_child",
        "%",
        "log(wage)",
        "marr1",
        "Unnamed: 1",
    ],
)
def test_a_name_that_only_holds_a_number_or_a_month_goes_as_it_is(name):
    dataset = load(pd.DataFrame({"wage": range(20), name: range(20)}))
    assert summary(dataset, {name: "numeric"}, "meaning")["columns"] == [{"column": name, "name": name}]


def test_missing_values_go_as_none_as_fewer_than_10_rows_or_as_a_whole_percent():
    def missing(gone: int, rows: int) -> str | int:
        return one([None] * gone + [*range(rows - gone)], "numeric")["missing"]

    assert missing(0, 300) == "none"
    assert missing(1, 300) == missing(9, 300) == "fewer than 10 rows"
    assert missing(10, 300) == 3
    # Rounded like any other share: "none" and "all" already tell 0 and 100 from no row and every row.
    assert missing(10, 3000) == 0
    assert missing(2990, 3000) == 100


def test_a_column_fewer_than_10_rows_hold_a_value_of_has_no_count_and_no_statistics():
    few = {"column": "x", "name": "x", "missing": "all but fewer than 10 rows"}
    assert one([None] * 291 + [*range(9)], "numeric") == few
    assert one([None] * 299 + [1], "numeric") == few
    assert one([None] * 291 + ["a"] * 9, "text") == few | {"labels": []}
    # Even when the missing rows are few or none too: the count would still describe fewer than 10 rows.
    assert one([None] * 3 + [*range(9)], "numeric") == one([*range(9)], "numeric") == few
    assert one([None] * 290 + [*range(10)], "numeric") == {
        "column": "x",
        "name": "x",
        "missing": 97,
        "distinct": 10,
        "mean": 4.5,
        "sd": 3.03,
    }


def test_a_column_with_nothing_in_it_and_a_frame_with_no_rows_have_no_statistics():
    assert one([None] * 30, "numeric") == {"column": "x", "name": "x", "missing": "all", "distinct": 0}
    assert one([None] * 5, "text") == {"column": "x", "name": "x", "labels": [], "missing": "all", "distinct": 0}
    nobody = block("filter", {"column": "id", "op": "<", "value": 0})
    result = summary(load(survey(copies=10)), {"region": "categorical", "income": "numeric"}, clean=[nobody])
    assert result["columns"] == [
        {"column": "region", "name": "region", "labels": [], "missing": "all", "distinct": 0},
        {"column": "income", "name": "income", "missing": "all", "distinct": 0},
    ]
    # The findings are the loaded data's, whatever Clean leaves.
    assert result["codes"] == [{"column": "income", "value": -99, "share": 5}]
    assert result["duplicates"] == {"rows": 10, "identifier": True}


def test_a_mean_needs_a_number_column_with_3_values_and_10_rows():
    def has_mean(values: list, kind: str) -> bool:
        found = one(values, kind)
        assert ("mean" in found) == ("sd" in found)
        return "mean" in found

    assert has_mean([1, 2, 3] * 3 + [1], "numeric")
    assert has_mean([1, 2, 3] * 3 + [1], "log")
    assert not has_mean([1, 2, 3] * 3 + [None] * 5, "numeric")
    assert not has_mean([1, 2] * 20, "numeric")
    assert not has_mean([1, 2, 3] * 10, "binary")
    assert not has_mean([1, 2, 3] * 10, "categorical")
    assert not has_mean([1976, 1977, 1978] * 10, "date")
    # Typed numeric for a Mark as missing block that is off, so the column holds text.
    assert not has_mean(["1", "2", "3", "NA"] * 10, "numeric")


def test_an_infinity_leaves_no_mean_and_is_a_code_and_a_label_as_text():
    values = ["inf"] * 10 + [*range(30)]
    dataset = load(pd.DataFrame({"x": values}))
    result = summary(dataset, {"x": "numeric"})
    assert result["columns"] == [{"column": "x", "name": "x", "missing": "none", "distinct": 31}]
    assert result["codes"] == [{"column": "x", "value": "inf", "share": 25}]
    assert summary(dataset, {"x": "categorical"})["columns"][0]["labels"] == ["inf"]


def test_labels_are_the_50_most_common_and_a_number_stays_a_number():
    # Code n is held by 9 + n rows, so 0 is too rare and the 50 most common are 60 down to 11.
    values = [n for n in range(61) for _ in range(9 + n)]
    assert one(values, "categorical")["labels"] == [*range(60, 10, -1)]
    assert one([0.5] * 10 + [1] * 12 + [2] * 9, "binary")["labels"] == [1, 0.5]
    # 10 rows each, so never more labels than a tenth of the rows.
    tenths = one([n for n in range(7) for _ in range(10)] + [*range(100, 109)], "categorical")["labels"]
    assert tenths == [*range(7)]
    # In the order of their names when equally common, never the rows'.
    assert one(["b", "c", "a"] * 10, "text")["labels"] == ["a", "b", "c"]


def test_a_number_and_the_same_text_are_one_category():
    # Stata's value labels can name one code "1" and leave another as the number 1.
    file = BytesIO()
    pd.DataFrame({"x": [1] * 6 + [2] * 6 + [3] * 9}).to_stata(file, write_index=False, value_labels={"x": {2: "1"}})
    dataset = ask("loadDataset", {"name": "survey.dta", "format": "dta"}, file.getvalue())["hash"]
    assert summary(dataset, {"x": "categorical"})["columns"] == [
        {"column": "x", "name": "x", "labels": ["1"], "missing": "none", "distinct": 2}
    ]


def test_labels_count_the_cleaned_rows_and_codes_the_loaded_ones():
    frame = survey()
    # Leaves 9 of Skye's 10 rows.
    without_one = block("filter", {"column": "id", "op": "!=", "value": int(frame["id"][18])})
    rename = block("rename", {"from": "region", "to": "area"})
    area = summary(load(frame), KINDS, clean=[without_one, rename])["columns"][1]
    assert (area["column"], area["name"], area["labels"]) == ("region", "area", ["north", "south"])
    marked = summary(load(frame), KINDS, clean=[block("markMissing", {"columns": ["income"], "values": [-99, -999]})])
    assert marked["columns"][3]["missing"] == 9
    assert marked["codes"] == [{"column": "income", "value": -99, "share": 5}]


def test_a_code_goes_only_with_its_column():
    assert summary(load(survey()), {"id": "numeric"})["codes"] == []


def test_the_summary_leaves_the_engine_s_frames_as_they_were():
    dataset = load(survey(copies=10))
    first = summary(dataset, KINDS)
    before = protocol._datasets[dataset].table.frame.copy()
    assert summary(dataset, KINDS) == first
    pd.testing.assert_frame_equal(protocol._datasets[dataset].table.frame, before)


def test_a_request_it_cannot_take_is_refused():
    dataset = load(survey())
    refused = summary(dataset, KINDS, level="everything")
    assert refused["kind"] == "bad-request"
    assert "one of meaning, summaries" in refused["message"]
    assert summary(dataset, {"wage": "numeric"}) == {
        "kind": "bad-request",
        "message": "The data has no column called wage.",
    }
    renamed = summary(dataset, {"area": "categorical"}, clean=[block("rename", {"from": "region", "to": "area"})])
    assert renamed["kind"] == "bad-request"
    assert summary(dataset, {"id": "number"})["kind"] == "bad-request"
    assert summary(dataset, {})["kind"] == "bad-request"
