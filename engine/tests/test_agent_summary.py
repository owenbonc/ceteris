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


def respond(type_: str, payload: dict, data: bytes | None = None) -> dict:
    return json.loads(protocol.respond(json.dumps({"id": "r1", "type": type_, "payload": payload}), data))


def ask(type_: str, payload: dict, data: bytes | None = None) -> dict:
    response = respond(type_, payload, data)
    assert response["ok"], response
    return response["result"]


def load(frame: pd.DataFrame | str) -> str:
    text = frame if isinstance(frame, str) else frame.to_csv(index=False)
    return ask("loadDataset", {"name": "survey.csv", "format": "csv"}, text.encode())["hash"]


def request(dataset: str, kinds: dict[str, str], level: str = "summaries", clean: list[dict] | None = None) -> dict:
    built = ask("applyPipeline", {"dataset": dataset, "clean": clean or [], "terms": []})
    key = {"dataset": dataset, "pipeline": built["pipelineHash"], "recipes": built["recipeHash"]}
    columns = [{"column": name, "kind": kind} for name, kind in kinds.items()]
    return {"key": key, "columns": columns, "level": level}


def summary(*args, **kwargs) -> dict:
    return ask("agentSummary", request(*args, **kwargs))


def refusal(payload: dict) -> dict:
    response = respond("agentSummary", payload)
    assert not response["ok"], response
    return response["error"]


def names(columns: dict[str, list], clean: list[dict] | None = None) -> list[str]:
    """The names sent for a file of these columns."""
    found = summary(load(pd.DataFrame(columns)), dict.fromkeys(columns, "text"), "meaning", clean)
    return [column["name"] for column in found["columns"]]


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


def nine_hold_most(amounts) -> bool:
    """Whether the 9 largest amounts add up to more than all the others."""
    amounts = np.asarray(amounts, dtype=np.float64)
    largest = np.partition(amounts, len(amounts) - 9)[-9:]
    return np.sum(largest) > np.sum(amounts) - np.sum(largest)


def carried_by_nine(values) -> bool:
    """Whether 9 rows hold more than half of the values' total by size."""
    return nine_hold_most(np.abs(np.asarray(values, dtype=np.float64)))


def spread_by_nine(values) -> bool:
    """Whether 9 rows hold more than half of the values' squared distances from their mean."""
    values = np.asarray(values, dtype=np.float64)
    return nine_hold_most((values - values.mean()) ** 2)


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
        elif len(set(present)) > 2 and len(present) > 9 and not carried_by_nine(present) and not spread_by_nine(present):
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


PEOPLE = [f"Person-{i}" for i in range(20)]
NUMBERS = [*range(20)]


def test_a_file_has_no_header_row_when_every_number_column_is_named_by_a_value():
    # A number column with a name of its own shows a header, with years among its names.
    assert names({"id": NUMBERS, "country": PEOPLE, "1990": NUMBERS}) == ["id", "country", "column 3"]
    assert names({"country": PEOPLE, "city": PEOPLE}) == ["country", "city"]
    headerless = {"Ines": PEOPLE, "34": NUMBERS, "left early": [None] * 20}
    assert names(headerless) == ["column 1", "column 2", "column 3"]
    rename = block("rename", {"from": "Ines", "to": "person"})
    assert names(headerless, [rename]) == ["person", "column 2", "column 3"]


@pytest.mark.parametrize(
    ("first", "below"),
    [
        ("34.5", NUMBERS),
        # Held as 1 and 0.
        ("1", [0] * 20),
        ("TRUE", ["FALSE"] * 20),
        ("TRUE", ["FALSE", "NA"] * 10),
        ("inf", NUMBERS),
        ("2020-01-05", [f"2020-02-{1 + i:02}" for i in range(20)]),
        # Held as text, each as the file writes it.
        ("34.5", ["NA", "-", *range(18)]),
        ("1,250", [f"{1 + i},300" for i in range(20)]),
        ("31/12/2020", [f"{1 + i}/11/2020" for i in range(20)]),
        ("2020-01-05", ["missing", *(f"2020-02-{1 + i:02}T10:00:00Z" for i in range(19))]),
        ("5th January 2020", [f"{4 + i}th March 2020" for i in range(15)]),
        ("1200 USD", [f"{1300 + i} USD" for i in range(20)]),
    ],
)
def test_a_file_whose_one_number_or_date_column_is_named_by_a_value_has_no_header_row(first, below):
    people = PEOPLE[: len(below)]
    assert names({"Ines Duarte": people, first: below}) == ["column 1", "column 2"]
    # The same column under a name of its own shows a header.
    assert names({"Ines Duarte": people, "score": below, first: below}) == ["Ines Duarte", "score", "column 3"]


def test_a_column_that_only_starts_with_numbers_or_dates_or_holds_nothing_shows_no_header_row_or_header():
    dates = [f"{1900 + i}-01-05" for i in range(120)]
    people = [f"Person-{i}" for i in range(121)]
    assert names({"Ines": people, "2020-02-07": [*dates, "unknown"]}) == ["Ines", "column 2"]
    # Missing words alone are no number, so the other column still settles it.
    assert names({"Ines": ["NA"] * 20, "34.5": NUMBERS}) == ["column 1", "column 2"]
    assert names({"Ines": ["NA"] * 20, "city": PEOPLE}) == ["Ines", "city"]


def test_a_name_that_is_one_of_its_column_s_values_shows_a_file_with_no_header_row():
    towns = ["Leeds", "York"] * 10
    assert names({"Ines Duarte": PEOPLE, "Leeds": towns}) == ["column 1", "column 2"]
    # Whatever a number column is called.
    assert names({"Ines Duarte": PEOPLE, "Leeds": towns, "score": NUMBERS}) == ["column 1", "column 2", "column 3"]
    assert names({"Ines Duarte": PEOPLE, "n.a.": ["n.a.", 1] * 10}) == ["column 1", "column 2"]
    # As the column holds it: 5.0 is one of its numbers, and TRUE one of its ones.
    assert names({"Ines Duarte": PEOPLE, "5.0": NUMBERS, "score": NUMBERS}) == ["column 1", "column 2", "column 3"]
    truths = ["TRUE", "FALSE"] * 10
    assert names({"Ines Duarte": PEOPLE, "TRUE": truths, "score": NUMBERS}) == ["column 1", "column 2", "column 3"]
    # The value of another column, or part of a value, is no such name.
    assert names({"Leeds": PEOPLE, "town": towns, "Yor": towns}) == ["Leeds", "town", "Yor"]
    # Nor is a name's whole part, which only looks like a name the file repeats.
    assert names({"Ines Duarte": PEOPLE, "3.5": ["refused", *range(19)]}) == ["Ines Duarte", "column 2"]
    # A renamed column's name is the user's, even one of its values.
    rename = block("rename", {"from": "Leeds", "to": "York"})
    assert names({"Ines Duarte": PEOPLE, "Leeds": towns}, [rename]) == ["column 1", "York"]


def test_a_name_pandas_numbered_because_the_file_repeats_it_is_still_one_of_its_column_s_values():
    lines = ["Ines,Leeds,Leeds", *(f"Person-{i},York,{'Leeds' if i % 2 else 'Hull'}" for i in range(20))]
    found = summary(load("\n".join(lines) + "\n"), dict.fromkeys(["Ines", "Leeds", "Leeds.1"], "text"), "meaning")
    assert [column["name"] for column in found["columns"]] == ["column 1", "column 2", "column 3"]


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
        "TRUE",
        "false",
        "True.1",
        " TRUE",
        "inf",
        "-Infinity",
        "nan",
        "Q1 1990",
        "q1_1990",
        "1Q1990",
        "H2 2020",
        "1990m12d3",
        "5th January 2020",
        "21st of March, 1976",
        "January 5th, 2020",
        "3rd Mar.1",
        "Mon 5 Jan 2020",
        "Monday, 05/01/2020",
        "Wednesday 5th February 2020 10:00",
        "Sun Jan 5 10:00:00 UTC 2020",
        "2020-01-05 10:00 UTC",
        "2020-01-05T10:00 UTC",
        "20200105T101500Z",
        "2020-01-05 10:00:00 GMT+1",
        "10:30 CEST",
        "3:04 p.m. EST",
        "1200 USD",
        "1,200.50eur",
        "GBP 1,200",
        "$1.2m",
        "£30k",
        "70 kg",
        "170cm",
        "-3.5 km",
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
        "e401k",
        "y1990",
        "wage.1",
        "1st_child",
        "%",
        "log(wage)",
        "marr1",
        "Unnamed: 1",
        "true_income",
        "info",
        "q1_2",
        "h1n1",
        "mon1",
        "sat_1_2",
        "sun5",
        "10yr",
        "5th",
        "4th_grade",
        "2nd child",
        "usd",
        "usd2010",
        "price_2010_usd",
        "2010_usd",
        "bmi 30 kg",
        "pm10_jan",
        "march5_income",
        "sat 5",
        "10:00 shift",
        "kg2",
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


def test_a_mean_needs_a_number_column_with_3_values():
    def has_mean(values: list, kind: str) -> bool:
        found = one(values, kind)
        assert ("mean" in found) == ("sd" in found)
        return "mean" in found

    assert has_mean([1, 2, 3] * 10, "numeric")
    assert has_mean([1, 2, 3] * 10, "log")
    assert not has_mean([1, 2] * 20, "numeric")
    assert not has_mean([1, 2, 3] * 10, "binary")
    assert not has_mean([1, 2, 3] * 10, "categorical")
    assert not has_mean([1976, 1977, 1978] * 10, "date")
    # Typed numeric for a Mark as missing block that is off, so the column holds text.
    assert not has_mean(["1", "2", "3", "NA"] * 10, "numeric")


@pytest.mark.parametrize(
    ("values", "by_size", "by_spread"),
    [
        # Times the rows, the mean would be the largest value.
        ([0] * 990 + [1] * 9 + [123456789], True, True),
        ([0] * 990 + [-1] * 9 + [-123456789], True, True),
        # By size: the two large ones add up to nothing.
        ([1, 2] * 100 + [5000, -5000], True, True),
        ([0] * 990 + [1, 2] * 5, True, True),
        # Times the root of the rows, the standard deviation would be how far the largest value is from the mean.
        ([1999, 2000, 2001] * 40 + [0] * 9 + [150000], False, True),
        ([1] * 90 + [10] * 8 + [9.5], False, True),
        ([1] * 90 + [10] * 9 + [0], False, True),
        ([1] * 90 + [10] * 8 + [11, 0], True, True),
        # Nine rows on one side hold most of the total and no more of the spread than nine on the other.
        ([10] * 9 + [-9.9] * 9 + [0.25, 0.25, -0.15, -0.15], True, False),
        # Exactly half of both.
        ([5] * 9 + [-5] * 9 + [0] * 2, False, False),
        # The tenth largest counts among the rest.
        ([1, 2] * 10 + [100] * 18, False, False),
        # From the mean: from the middle value, nine of the 17 would hold most of the spread.
        ([100] * 30 + [110] * 17 + [105], False, False),
        # A sum of nothing is no total of nothing.
        ([*range(-50, 51)], False, False),
        ([None] * 50 + [1999, 2000, 2001] * 40 + [0] * 9 + [150000], False, True),
        # 17 rows can't have half their total outside any 9 of them, nor 18 half their spread.
        ([*range(100, 117)], True, True),
        ([*range(100, 120)], False, True),
    ],
)
def test_a_mean_or_spread_carried_by_fewer_than_10_rows_leaves_out_the_mean_and_standard_deviation(
    values, by_size, by_spread
):
    found = one(values, "numeric")
    present = np.array([value for value in values if value is not None], dtype=float)
    assert (carried_by_nine(present), spread_by_nine(present)) == (by_size, by_spread)
    goes = not by_size and not by_spread
    assert found["distinct"] == len(np.unique(present)) >= 3
    assert {"mean", "sd"} & found.keys() == ({"mean", "sd"} if goes else set())
    if goes:
        assert (found["mean"], found["sd"]) == (float(f"{present.mean():.3g}"), float(f"{present.std(ddof=1):.3g}"))


def test_single_precision_values_add_up_in_double_precision():
    values = np.linspace(1e18, 2e20, 1000, dtype=np.float32)
    file = BytesIO()
    pd.DataFrame({"x": values}).to_stata(file, write_index=False)
    dataset = ask("loadDataset", {"name": "survey.dta", "format": "dta"}, file.getvalue())["hash"]
    assert protocol._datasets[dataset].table.frame["x"].dtype == np.float32
    found = summary(dataset, {"x": "numeric"})["columns"][0]
    exact = values.astype(np.float64)
    assert {"mean", "sd"} <= found.keys()
    assert (found["mean"], found["sd"]) == (float(f"{exact.mean():.3g}"), float(f"{exact.std(ddof=1):.3g}"))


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
    assert refusal(request(dataset, KINDS, level="everything")) == {
        "kind": "bad-request",
        "message": "The engine got a malformed request: level should be one of meaning, summaries.",
    }
    assert refusal(request(dataset, {"wage": "numeric"})) == {
        "kind": "bad-request",
        "message": "The data has no column called wage.",
    }
    rename = block("rename", {"from": "region", "to": "area"})
    assert refusal(request(dataset, {"area": "categorical"}, clean=[rename]))["kind"] == "bad-request"
    malformed = "The engine got a malformed request: columns"
    kind = refusal(request(dataset, {"id": "number"}))
    assert kind["message"] == f"{malformed}[0].kind should be one of numeric, log, binary, categorical, text, date."
    assert refusal(request(dataset, {}))["message"] == f"{malformed} should be a list of at least one item."
