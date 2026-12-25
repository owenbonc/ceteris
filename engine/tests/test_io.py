import base64
import hashlib
import json
import re
import tracemalloc
import zipfile
from datetime import date, timedelta
from io import BytesIO
from pathlib import Path

import numpy as np
import pandas as pd
import pytest
import python_calamine
import wooldridge

from ceteris_engine import EngineError, io, protocol
from ceteris_engine.contracts import Table


def ask(type_: str, payload: dict, data: bytes | None = None) -> dict:
    return json.loads(protocol.respond(json.dumps({"id": "r1", "type": type_, "payload": payload}), data))


def xlsx(rows: list[list]) -> bytes:
    """A minimal one-sheet workbook: numbers as values, dates as day numbers styled as dates, text as inline strings,
    None as an empty cell."""

    def ref(row: int, col: int) -> str:
        letters, col = "", col + 1
        while col:
            col, rest = divmod(col - 1, 26)
            letters = chr(65 + rest) + letters
        return f"{letters}{row + 1}"

    def cell(row: int, col: int, value) -> str:
        if value is None:
            return ""
        if isinstance(value, str):
            return f'<c r="{ref(row, col)}" t="inlineStr"><is><t>{value}</t></is></c>'
        if isinstance(value, bool):
            return f'<c r="{ref(row, col)}" t="b"><v>{int(value)}</v></c>'
        if isinstance(value, date):
            return f'<c r="{ref(row, col)}" s="1"><v>{(value - date(1899, 12, 30)).days}</v></c>'
        return f'<c r="{ref(row, col)}"><v>{value}</v></c>'

    main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
    rels = "http://schemas.openxmlformats.org/package/2006/relationships"
    doc = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
    data = "".join(
        f'<row r="{r + 1}">' + "".join(cell(r, c, v) for c, v in enumerate(row)) + "</row>"
        for r, row in enumerate(rows)
    )
    parts = {
        "[Content_Types].xml": (
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
            '<Default Extension="xml" ContentType="application/xml"/>'
            '<Override PartName="/xl/workbook.xml" '
            'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
            '<Override PartName="/xl/styles.xml" '
            'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
            '<Override PartName="/xl/worksheets/sheet1.xml" '
            'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'
        ),
        "_rels/.rels": f'<Relationships xmlns="{rels}"><Relationship Id="rId1" Type="{doc}/officeDocument" '
        'Target="xl/workbook.xml"/></Relationships>',
        "xl/workbook.xml": f'<workbook xmlns="{main}" xmlns:r="{doc}"><sheets>'
        '<sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
        "xl/_rels/workbook.xml.rels": f'<Relationships xmlns="{rels}"><Relationship Id="rId1" '
        f'Type="{doc}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="{doc}/styles" '
        'Target="styles.xml"/></Relationships>',
        "xl/styles.xml": f'<styleSheet xmlns="{main}"><cellXfs count="2"><xf numFmtId="0"/>'
        '<xf numFmtId="14" applyNumberFormat="1"/></cellXfs></styleSheet>',
        "xl/worksheets/sheet1.xml": f'<worksheet xmlns="{main}"><sheetData>{data}</sheetData></worksheet>',
    }
    buffer = BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        for name, xml in parts.items():
            archive.writestr(name, '<?xml version="1.0" encoding="UTF-8"?>' + xml)
    return buffer.getvalue()


def dta(frame: pd.DataFrame, labels: dict[str, str], **options) -> bytes:
    buffer = BytesIO()
    frame.to_stata(buffer, write_index=False, variable_labels=labels, **options)
    return buffer.getvalue()


def kinds(table: Table) -> dict[str, str]:
    return {column["name"]: column["kind"] for column in io.column_meta(table)}


MISSING_LIKE = ["None", "NA", "N/A", "null", "."]


def test_only_empty_cells_are_missing_so_a_real_none_category_survives():
    text = "id,answer,income\n" + "".join(f"{i},{word},{i * 10}\n" for i, word in enumerate(MISSING_LIKE)) + "5,,\n"
    frame = io.read_file(text.encode(), "csv").frame
    assert frame["answer"].tolist()[:5] == MISSING_LIKE
    assert frame["answer"].isna().tolist() == [False] * 5 + [True]
    assert frame["income"].isna().sum() == 1


def test_column_kinds_are_inferred_from_the_values():
    rows = [f"{i},{i % 2},{'abc'[i % 3]},person {i},2020-01-{i % 28 + 1:02d},{i * 1.5}" for i in range(100)]
    table = io.read_file(("id,female,region,name,day,wage\n" + "\n".join(rows)).encode(), "csv")
    assert kinds(table) == {
        "id": "numeric",
        "female": "binary",
        "region": "categorical",
        "name": "text",
        "day": "date",
        "wage": "numeric",
    }


def test_true_and_false_read_as_a_binary_zero_one_column():
    frame = io.read_file(b"union,wage\nTRUE,1\nFALSE,2\n,3\n", "csv").frame
    assert frame["union"].tolist()[:2] == [1.0, 0.0]
    assert np.isnan(frame["union"].iloc[2])
    assert kinds(Table(frame, {}))["union"] == "binary"


def test_a_csv_saved_in_a_windows_code_page_still_reads():
    frame = io.read_file("city,n\nMünchen,1\n".encode("cp1252"), "csv").frame
    assert frame["city"].tolist() == ["München"]


@pytest.mark.parametrize(
    "text",
    [
        "wage,educ\n3.5,12\n4,13\n",
        "wage;educ\n3.5;12\n4;13\n",
        "wage\teduc\n3.5\t12\n4\t13\n",
        "\n\nwage;educ\r\n3.5;12\r\n4;13\r\n",
        "wage,educ\n3.5,12,\n4,13,\n",
        "wage;educ\n3.5;12;\n4;13;\n",
        "wage,educ\n3.5,12,\n4,13\n",
    ],
)
@pytest.mark.parametrize("encoding", ["utf-8", "utf-8-sig", "utf-16", "utf-16-be-bom"])
def test_each_value_is_read_under_its_own_column_whatever_separates_them(text, encoding):
    data = b"\xfe\xff" + text.encode("utf-16-be") if encoding == "utf-16-be-bom" else text.encode(encoding)
    frame = io.read_file(data, "csv").frame
    assert frame.to_dict("list") == {"wage": [3.5, 4.0], "educ": [12, 13]}
    assert frame.index.tolist() == [0, 1]


def test_a_comma_file_keeps_its_commas_whatever_else_its_names_and_values_hold():
    text = '"wage (gross; hourly; EUR)",note\n3.5,a;b\n4,"c\nd;e"\n'
    frame = io.read_file(text.encode(), "csv").frame
    assert frame.to_dict("list") == {"wage (gross; hourly; EUR)": [3.5, 4.0], "note": ["a;b", "c\nd;e"]}


def test_a_semicolon_file_s_decimal_commas_stay_text_rather_than_split_into_columns():
    frame = io.read_file(b"wage;educ\n1,5;12\n3,5;13\n", "csv").frame
    assert frame.to_dict("list") == {"wage": ["1,5", "3,5"], "educ": [12, 13]}


@pytest.mark.parametrize("text", ["wage,educ\n1,3.5,12\n2,4,13\n", "wage,educ\na,1,3.5,12\nb,2,4,13\n"])
def test_a_csv_whose_rows_hold_more_values_than_it_has_names_is_refused(text):
    with pytest.raises(EngineError) as raised:
        io.read_file(text.encode(), "csv")
    assert raised.value.kind == "unreadable-file"
    assert str(raised.value) == (
        "The CSV file's rows hold more values than its first line has names, so nothing shows which column has no "
        "name. Give every column a name and load it again."
    )


def test_a_semicolon_file_whose_names_and_numbers_hold_commas_keeps_its_columns():
    frame = io.read_file(b"Income, EUR;Age, years\n1,5;2,5\n", "csv").frame
    assert frame.to_dict("list") == {"Income, EUR": ["1,5"], "Age, years": ["2,5"]}


def test_a_note_in_the_first_row_that_holds_semicolons_does_not_split_a_comma_file():
    frame = io.read_file(b"wage,note;x\n3.5,a;b;c\n", "csv").frame
    assert frame.to_dict("list") == {"wage": [3.5], "note;x": ["a;b;c"]}


def test_a_cell_too_long_for_the_separator_check_still_loads():
    frame = io.read_file(b"wage,note\n3.5," + b"a" * 200_000 + b"\n", "csv").frame
    assert frame["note"].str.len().tolist() == [200_000]


@pytest.mark.parametrize("second", ["2020-07-31T10:00:00+02:00", "2020-07-31T10:00:00"])
def test_times_from_different_zones_load_as_dates(second):
    table = io.read_file(f"at\n2020-01-31T10:00:00+01:00\n{second}\n".encode(), "csv")
    assert [c["kind"] for c in io.column_meta(table)] == ["date"]


def test_a_long_csv_s_mixed_column_is_text_on_every_row():
    # pandas reads a long file in pieces unless told not to, and gives each piece a type of its own.
    rows = 300_000
    text = "income,id\n" + "".join(f"00{i % 7},{i}\n" for i in range(rows)) + f"NA,{rows}\n"
    income = io.read_file(text.encode(), "csv").frame["income"]
    assert set(income.map(type)) == {str}
    assert income.nunique() == 8


def test_an_excel_column_of_numbers_and_text_is_text_as_the_same_csv_is():
    column = [5, "NA", 7.5, "6", -99, True, date(2020, 1, 5), None]
    frame = io.read_file(xlsx([["income", "id"], *([value, i] for i, value in enumerate(column))]), "xlsx").frame
    assert frame["income"].tolist()[:-1] == ["5", "NA", "7.5", "6", "-99", "TRUE", "2020-01-05"]
    assert frame["income"].isna().tolist() == [False] * 7 + [True]


def test_a_whole_number_past_2_to_the_53_reaches_the_app_with_every_digit():
    # The app's own numbers are doubles, which hold no odd whole number past 2**53.
    ids = [9007199254740993, -9007199254740993, 9007199254740991, 7]
    frame = io.read_file(("id\n" + "".join(f"{i}\n" for i in ids)).encode(), "csv").frame
    assert [row[0] for row in io.rows(frame, 0, 4)["values"]] == [
        "9007199254740993",
        "-9007199254740993",
        9007199254740991,
        7,
    ]
    longer = io.read_file(b"id\n123456789012345678901234567890\n5\n", "csv").frame
    assert [row[0] for row in io.rows(longer, 0, 2)["values"]] == ["123456789012345678901234567890", "5"]


@pytest.mark.parametrize(
    ("data", "fmt", "label"),
    [
        (b'wage,educ\n"3.1,Ana Secret\n', "csv", "a CSV file"),
        (b"not a workbook", "xlsx", "an Excel workbook"),
        (b"not a workbook", "xls", "an .xls workbook"),
        (b"not stata", "dta", "a Stata .dta file"),
    ],
)
def test_a_file_that_is_not_that_format_is_refused_by_name_with_the_parsers_detail_apart(data, fmt, label):
    error = ask("loadDataset", {"name": f"wages.{fmt}", "format": fmt}, data)["error"]
    fault = error.pop("fault")
    assert error == {
        "kind": "unreadable-file",
        "message": f"wages.{fmt} can't be read as {label}. It may be damaged, or not {label} at all.",
    }
    assert re.match(r"\w+\n  File ", fault)
    assert "in read_file" in fault
    with pytest.raises(EngineError) as raised:
        io.read_file(data, fmt)
    assert str(raised.value.__cause__) not in fault
    assert "Ana Secret" not in fault


@pytest.mark.parametrize(
    ("module", "step", "error"),
    [
        (io.pd, "read_csv", MemoryError("Unable to allocate 288. MiB")),
        # How pandas' C tokenizer reports it.
        (io.pd, "read_csv", pd.errors.ParserError("Error tokenizing data. C error: out of memory")),
        (io, "column_meta", MemoryError()),
    ],
)
def test_a_file_too_large_for_the_engines_memory_is_refused_by_name_as_too_large(monkeypatch, module, step, error):
    def out_of_memory(*_, **__):
        raise error

    monkeypatch.setattr(module, step, out_of_memory)
    data = f"wage\n{step} {error}\n".encode()
    assert ask("loadDataset", {"name": "wages.csv", "format": "csv"}, data)["error"] == {
        "kind": "unreadable-file",
        "message": "wages.csv is too large for the engine's memory. Try a file with fewer rows or columns.",
    }
    held = ask("compareRows", {"a": hashlib.sha256(data).hexdigest(), "b": "x"})
    assert held["error"]["kind"] == "missing-dataset"


def test_bytes_the_engine_has_no_memory_to_copy_are_refused_as_too_large():
    class Large(bytearray):
        def __bytes__(self):
            raise MemoryError

    try:
        answer = ask("loadDataset", {"name": "wages.csv", "format": "csv"}, Large(b"wage\n1\n"))
    except MemoryError:
        pytest.fail("the error left the engine, which ends its worker")
    assert answer["error"]["message"].startswith("wages.csv is too large for the engine's memory.")


@pytest.mark.parametrize(
    ("data", "fmt", "message"),
    [
        (xlsx([]), "xlsx", "The workbook's first sheet is empty."),
        (xlsx([["wage", "educ"]]), "xlsx", "The workbook's first sheet has column names but no rows."),
        (b"", "csv", "The CSV file is empty."),
        (b"\n\n", "csv", "The CSV file is empty."),
        (b"wage,educ\n", "csv", "The CSV file has column names but no rows."),
        (dta(pd.DataFrame({"wage": [0.0]}).iloc[:0], {}), "dta", "The .dta file has variables but no rows."),
    ],
)
def test_a_file_with_nothing_to_load_is_refused_naming_what_is_empty(data, fmt, message):
    with pytest.raises(EngineError) as raised:
        io.read_file(data, fmt)
    assert (raised.value.kind, str(raised.value)) == ("unreadable-file", message)


@pytest.mark.parametrize(
    ("data", "fmt"),
    [
        (b"wage,educ\n3.1,12\n", "csv"),
        (xlsx([["wage", "educ"], [3.1, 12]]), "xlsx"),
        (dta(pd.DataFrame({"wage": [3.1], "educ": [12.0]}), {}), "dta"),
    ],
)
def test_a_file_with_column_names_and_one_row_loads_that_row(data, fmt):
    frame = io.read_file(data, fmt).frame
    assert (list(frame.columns), frame.to_numpy().tolist()) == (["wage", "educ"], [[3.1, 12.0]])


def test_an_empty_workbook_adds_nothing_to_the_engine():
    empty = xlsx([])
    refused = {"kind": "unreadable-file", "message": "The workbook's first sheet is empty."}
    answer = ask("loadDataset", {"name": "empty.xlsx", "format": "xlsx"}, empty)
    assert answer == {"id": "r1", "ok": False, "error": refused}
    held = ask("compareRows", {"a": hashlib.sha256(empty).hexdigest(), "b": "x"})
    assert held["error"]["kind"] == "missing-dataset"


def test_an_xlsx_reads_its_first_sheet_with_only_empty_cells_missing():
    workbook = xlsx([["wage", "answer", 1999], [3.1, "NA", 1], [None, "None", 2], [4, None, 3]])
    frame = io.read_file(workbook, "xlsx").frame
    assert list(frame.columns) == ["wage", "answer", "1999"]
    assert frame["wage"].tolist()[::2] == [3.1, 4.0]
    assert frame["answer"].tolist()[:2] == ["NA", "None"]
    assert frame[["wage", "answer"]].isna().sum().tolist() == [1, 1]


XLS = Path(__file__).parent / "fixtures" / "synthetic.xls"
# The first sheet of synthetic.xls (written by xlwt); None is an empty cell, or in ratio an error cell (#N/A, #DIV/0!).
XLS_ROWS = [
    ["id", "wage", "educ", "region", "note", "ratio"],
    [1, 12.5, 12, "north", "None", 0.25],
    [2, 9.75, 10, "south", None, 1.5],
    [3, 20.0, 16, "north", "x", None],
    [4, 7.25, 8, "west", "None", None],
    [5, 15.0, 14, "south", "y", 2.0],
    [6, 11.0, None, "west", "z", 0.5],
]


def test_python_calamine_reads_the_xls_fixture_natively_with_error_cells_as_empty_strings():
    workbook = python_calamine.CalamineWorkbook.from_path(XLS)
    assert workbook.sheet_names == ["data", "second"]
    rows = workbook.get_sheet_by_index(0).to_python()
    assert [row[5] for row in rows[3:5]] == ["", ""]
    assert rows[1] == [1, 12.5, 12, "north", "None", 0.25]


def test_an_xls_reads_its_first_sheet_as_its_xlsx_and_csv_copies_do():
    frame = io.read_file(XLS.read_bytes(), "xls").frame
    csv = "\n".join(",".join("" if value is None else str(value) for value in row) for row in XLS_ROWS).encode()
    for fmt, data in [("xlsx", xlsx(XLS_ROWS)), ("csv", csv)]:
        pd.testing.assert_frame_equal(frame, io.read_file(data, fmt).frame)
    assert frame["note"].tolist()[::3] == ["None", "None"]
    assert frame.isna().sum().to_dict() == {"id": 0, "wage": 0, "educ": 1, "region": 0, "note": 1, "ratio": 2}


def test_an_xls_loads_through_the_protocol_as_its_own_format():
    meta = ask("loadDataset", {"name": "synthetic.xls", "format": "xls"}, XLS.read_bytes())["result"]
    assert (meta["format"], meta["rows"], len(meta["columns"])) == ("xls", 6, 6)


def test_a_dta_file_gives_its_variable_labels_as_descriptions_and_its_value_labels_as_text():
    source = pd.DataFrame(
        {
            "wage": [3.1, np.nan, 4.0],
            "region": pd.Categorical(["north", "south", "north"]),
            "name": ["a", "", "None"],
            "hired": pd.to_datetime(["2020-01-01", "2020-02-01", None]),
        }
    )
    table = io.read_file(dta(source, {"wage": "hourly wage", "region": ""}), "dta")
    assert table.descriptions == {"wage": "hourly wage"}
    assert table.frame["region"].tolist() == ["north", "south", "north"]
    # Stata keeps a missing string as an empty one; it loads as missing, like an empty CSV cell.
    assert table.frame["name"].isna().tolist() == [False, True, False]
    assert io.column_meta(table) == [
        {"name": "wage", "kind": "numeric", "description": "hourly wage"},
        {"name": "region", "kind": "categorical"},
        {"name": "name", "kind": "categorical"},
        {"name": "hired", "kind": "date"},
    ]


def test_a_dta_whose_value_labels_repeat_loads_its_codes_as_numbers():
    source = pd.DataFrame({"answer": [1, 2, 1, 3], "wage": [3.0, 4.0, 5.0, 6.0]})
    data = dta(source, {"answer": "the answer"}, value_labels={"answer": {1: "agree", 2: "agree", 3: "disagree"}})
    table = io.read_file(data, "dta")
    assert table.frame["answer"].tolist() == [1, 2, 1, 3]
    assert table.descriptions == {"answer": "the answer"}


def logs(frame: pd.DataFrame) -> dict[str, str]:
    return {c["name"]: c["recipe"]["inputs"][0] for c in io.column_meta(Table(frame, {})) if c["kind"] == "log"}


CRIME_LOGGED = (
    "crmrte prbarr prbconv prbpris avgsen polpc density taxpc wcon wtuc wtrd wfir wser wmfg wfed wsta wloc mix pctymle"
)
CRIME_LOGS = {f"l{name}": name for name in CRIME_LOGGED.split()} | {"lpctmin": "pctmin80"}
SAMPLE_LOGS = {
    "wage1": {"lwage": "wage"},
    "wage2": {"lwage": "wage"},
    "gpa1": {},
    "hprice1": {"lprice": "price", "lassess": "assess", "llotsize": "lotsize", "lsqrft": "sqrft"},
    "ceosal1": {"lsalary": "salary", "lsales": "sales"},
    "401ksubs": {},
    "wagepan": {},
    "crime4": CRIME_LOGS,
    "mroz": {"lwage": "wage"},
    "card": {"lwage": "wage"},
}


@pytest.mark.parametrize("name", protocol.SAMPLES)
def test_a_column_equal_to_the_log_of_another_row_by_row_is_a_log_of_it(name):
    _, table = io.read_sample(name)
    meta = io.column_meta(table)
    assert {c["name"]: c["recipe"]["inputs"][0] for c in meta if c["kind"] == "log"} == SAMPLE_LOGS[name]
    assert all((c.get("recipe", {}).get("kind") == "log") == (c["kind"] == "log") for c in meta)


def test_a_log_rounded_as_a_spreadsheet_saves_it_is_still_a_log(wage1):
    saved = pd.DataFrame({"wage": wage1.wage.round(2), "y": wage1.lwage.round(3)})
    assert logs(saved) == {"y": "wage"}


def test_a_log_of_income_rounded_to_whole_numbers_after_the_log_was_taken_is_still_a_log():
    income = np.random.default_rng(7).lognormal(7, 1, 5000)
    assert logs(pd.DataFrame({"inc": income.round(0), "linc": np.log(income).round(6)})) == {"linc": "inc"}


def test_rows_where_the_other_column_is_missing_or_not_positive_dont_count():
    x = pd.Series([0.0, np.nan, -2.0, 1.5, 2.5, 7.25, 12.0])
    y = np.log(x.where(x > 0)).round(6)
    y[0], y[2] = 4.2, -1.0
    assert logs(pd.DataFrame({"x": x, "y": y})) == {"y": "x"}


def test_a_near_miss_is_not_a_log(wage1):
    one_row_off = wage1.lwage.copy()
    one_row_off[100] += 0.01
    near = pd.DataFrame(
        {"wage": wage1.wage, "lwage": one_row_off, "plus_one": np.log(wage1.wage + 1), "log10": np.log10(wage1.wage)}
    )
    assert logs(near) == {}


def test_a_log_rounded_to_whole_numbers_is_not_a_log():
    famsize = pd.Series([1, 2, 3, 4] * 20)
    assert logs(pd.DataFrame({"famsize": famsize, "whole": np.round(np.log(famsize))})) == {}


def test_a_column_whose_only_positive_value_is_one_proves_no_log_of_it():
    flag = pd.Series([1.0, 0.0, -3.0] * 20)
    zero_there = pd.Series([0.0, 0.25, 0.5] * 20)
    assert logs(pd.DataFrame({"flag": flag, "zero_there": zero_there})) == {}


def test_a_thousand_columns_infer_their_log_within_bounded_memory():
    rng = np.random.default_rng(3)
    wide = pd.DataFrame(rng.lognormal(size=(300, 1000)).round(3)).add_prefix("c")
    wide["c999"] = np.log(wide["c0"]).round(6)
    tracemalloc.start()
    try:
        assert logs(wide) == {"c999": "c0"}
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert peak < 64 * 2**20


def recipes(frame: pd.DataFrame) -> dict[str, tuple]:
    meta = io.column_meta(Table(frame, {}))
    return {
        c["name"]: (c["recipe"]["kind"], c["recipe"]["inputs"], c["recipe"]["params"]) for c in meta if "recipe" in c
    }


def with_marital(wage1: pd.DataFrame) -> pd.DataFrame:
    """Example 7.6's dummies, built from female and married as the textbook does."""
    female, married = wage1.female, wage1.married
    return wage1.assign(marrmale=(1 - female) * married, marrfem=female * married, singfem=female * (1 - married))


def test_wage1s_loaded_log_squares_and_marital_dummies_carry_the_recipes_they_equal_row_by_row(wage1):
    assert recipes(with_marital(wage1)) == {
        "lwage": ("log", ["wage"], {}),
        "expersq": ("power", ["exper"], {"power": 2}),
        "tenursq": ("power", ["tenure"], {"power": 2}),
        "marrmale": ("dummies", ["female", "married"], {"values": [0, 1]}),
        "marrfem": ("dummies", ["female", "married"], {"values": [1, 1]}),
        "singfem": ("dummies", ["female", "married"], {"values": [1, 0]}),
    }


def test_forty_nine_mutually_exclusive_dummies_read_every_row_for_no_pair_of_them(monkeypatch):
    """Every other occupation is 0 on each one's 1s, so each is a candidate single and pair: a few of the target's 0s
    rule them all out, where reading every row for each took 57,624 passes and 25 s in Pyodide on 100,000 rows."""
    generator = np.random.default_rng(56)
    occupation = generator.integers(0, 49, 2000)
    frame = pd.DataFrame(
        {"female": generator.integers(0, 2, 2000), **{f"occ{i}": (occupation == i).astype(int) for i in range(49)}}
    )
    passes = 0
    only_where = io._only_where

    def counted(*args):
        nonlocal passes
        passes += 1
        return only_where(*args)

    monkeypatch.setattr(io, "_only_where", counted)
    assert recipes(frame) == {}
    assert passes < 49


def test_each_kind_is_found_from_the_data_alone_whatever_the_columns_are_called(wage1):
    frame = pd.DataFrame(
        {
            "a": wage1.exper,
            "b": wage1.educ,
            "c": wage1.female,
            "d": wage1.exper**3,
            "e": wage1.educ * wage1.exper,
            "f": wage1.educ * 12,
            "g": 1 - wage1.female,
            "h": (wage1.educ == 12).astype(int),
        }
    )
    assert recipes(frame) == {
        "b": ("rescale", ["f"], {"factor": 0.0833333}),
        "c": ("dummies", ["g"], {"values": [0]}),
        "d": ("power", ["a"], {"power": 3}),
        "e": ("interaction", ["a", "b"], {}),
        "f": ("rescale", ["b"], {"factor": 12.0}),
        "g": ("dummies", ["c"], {"values": [0]}),
        "h": ("dummies", ["b"], {"values": [12]}),
    }


def test_a_near_miss_of_each_kind_carries_no_recipe(wage1):
    def one_row_off(column: pd.Series, by: float = 1) -> pd.Series:
        off = column.astype(float).copy()
        off[100] += by
        return off

    def flipped(dummy: pd.Series, row: int) -> pd.Series:
        off = dummy.copy()
        off[row] = 1 - off[row]
        return off

    single_woman = int(wage1.index[wage1.female.eq(1) & wage1.married.eq(0)][0])
    near = pd.DataFrame(
        {
            "exper": wage1.exper,
            "educ": wage1.educ,
            "female": wage1.female,
            "married": wage1.married,
            "expersq": one_row_off(wage1.exper**2),
            "expercu": one_row_off(wage1.exper**3),
            "educexper": one_row_off(wage1.educ * wage1.exper),
            "educ12": one_row_off(wage1.educ * 12, by=0.5),
            "affine": wage1.educ * 12 + 1,
            "male": flipped(1 - wage1.female, 100),
            "marrfem": flipped(with_marital(wage1).marrfem, single_woman),
        }
    )
    assert recipes(near) == {}


def test_a_rounded_column_still_carries_its_recipe():
    x = pd.Series(np.random.default_rng(5).uniform(1, 40, 2000)).round(3)
    z = pd.Series(np.random.default_rng(6).uniform(-5, 5, 2000)).round(2)
    frame = pd.DataFrame({"x": x, "z": z, "xsq": (x**2).round(2), "xz": (x * z).round(1), "xk": (x / 1000).round(6)})
    assert recipes(frame) == {
        "x": ("rescale", ["xk"], {"factor": 1000.0}),
        "xsq": ("power", ["x"], {"power": 2}),
        "xz": ("interaction", ["x", "z"], {}),
        "xk": ("rescale", ["x"], {"factor": 0.001}),
    }


def test_rows_where_an_input_is_missing_dont_count(wage1):
    exper = wage1.exper.astype(float).where(wage1.index % 7 != 0)
    squared = (wage1.exper**2).where(wage1.index % 11 != 0)
    squared[wage1.index % 7 == 0] = -1.0
    assert recipes(pd.DataFrame({"exper": exper, "expersq": squared})) == {
        "expersq": ("power", ["exper"], {"power": 2})
    }


def test_tiny_unrelated_columns_carry_no_recipe():
    generator = np.random.default_rng(15)
    tiny = {"x": generator.uniform(1e-5, 3e-4, 2000), "y": generator.uniform(1e-9, 9e-8, 2000)}
    assert recipes(pd.DataFrame(tiny | {"z": generator.uniform(1e-9, 9e-8, 2000)})) == {}


def test_a_constant_column_or_one_equal_to_another_carries_no_recipe(wage1):
    frame = pd.DataFrame(
        {"female": wage1.female, "female_sq": wage1.female**2, "copy": wage1.educ, "educ": wage1.educ, "ones": 1.0}
    )
    assert recipes(frame) == {}


def test_two_columns_each_built_from_the_other_both_carry_their_recipe(wage1):
    frame = pd.DataFrame(
        {"female": wage1.female, "male": 1 - wage1.female, "exper": wage1.exper, "months": wage1.exper * 12}
    )
    assert recipes(frame) == {
        "female": ("dummies", ["male"], {"values": [0]}),
        "male": ("dummies", ["female"], {"values": [0]}),
        "exper": ("rescale", ["months"], {"factor": pytest.approx(1 / 12, rel=1e-6)}),
        "months": ("rescale", ["exper"], {"factor": 12.0}),
    }


def test_a_file_with_no_number_columns_but_dummies_still_loads(wage1):
    frame = pd.DataFrame(
        {"female": wage1.female, "male": 1 - wage1.female, "town": np.where(wage1.smsa, "city", "rural")}
    )
    assert recipes(frame) == {
        "female": ("dummies", ["male"], {"values": [0]}),
        "male": ("dummies", ["female"], {"values": [0]}),
    }


def test_a_product_with_a_dummy_rare_on_most_rows_is_an_interaction(wage1):
    found = recipes(wage1.assign(educ_nonwhite=wage1.educ * wage1.nonwhite))
    assert found["educ_nonwhite"] == ("interaction", ["educ", "nonwhite"], {})


def test_a_square_filled_only_in_the_last_rows_is_a_square(wage1):
    late = (wage1.exper**2).where(wage1.index >= len(wage1) * 0.95)
    assert recipes(pd.DataFrame({"exper": wage1.exper, "late": late}))["late"] == ("power", ["exper"], {"power": 2})


def test_a_clean_filter_that_keeps_no_row_answers_zero_rows():
    meta = ask("loadDataset", {"name": "t.csv", "format": "csv"}, b"x,xsq\n1,1\n2,4\n3,9\n")["result"]
    nothing = {"id": "b1", "enabled": True, "kind": "filter", "params": {"column": "x", "op": ">", "value": 10}}
    built = ask("applyPipeline", {"dataset": meta["hash"], "clean": [nothing], "terms": []})
    assert built["result"]["meta"]["rows"] == 0
    key = {
        "dataset": meta["hash"],
        "pipeline": built["result"]["pipelineHash"],
        "recipes": built["result"]["recipeHash"],
    }
    expected = {"id": "r1", "ok": True, "result": {"built": [], "releasable": []}}
    assert ask("builtFromFocus", {"key": key, "focus": ["x"], "released": []}) == expected


@pytest.mark.parametrize("name", protocol.SAMPLES)
def test_each_sample_is_the_wooldridge_dataset_as_bundled_bytes(name):
    data, table = io.read_sample(name)
    package = Path(wooldridge.__file__).parent / "datasets" / f"{name}.csv.bz2"
    # wooldridge.data parses with pandas' default float parser, whose last bits vary by CPU.
    expected = pd.read_csv(package, float_precision="round_trip")
    pd.testing.assert_frame_equal(table.frame, expected, check_dtype=False, check_exact=True)
    described = [column for column in io.column_meta(table) if "description" in column]
    # The package labels only 19 of WAGEPAN's 44 columns.
    assert len(described) >= (19 if name == "wagepan" else len(table.frame.columns) - 2)
    assert data == (io.SAMPLES / f"{name}.csv").read_bytes()


def test_the_samples_stay_under_three_megabytes_and_carry_the_package_licence_and_citation():
    assert sum(path.stat().st_size for path in io.SAMPLES.glob("*.csv")) < 3_000_000
    licence = (io.SAMPLES / "LICENSE.md").read_text()
    assert "MIT License" in licence
    assert "Introductory Econometrics: A Modern Approach" in licence


def test_a_sample_loads_as_the_same_dataset_as_its_file_bytes():
    sample = ask("loadSample", {"name": "wage1"})["result"]
    data = base64.b64decode(sample["bytes"])
    assert sample["meta"]["hash"] == hashlib.sha256(data).hexdigest()
    assert sample["meta"]["name"] == "WAGE1"
    assert {"name": "female", "kind": "binary", "description": "=1 if female"} in sample["meta"]["columns"]
    loaded = ask("loadDataset", {"name": "wage1.csv", "format": "csv"}, data)["result"]
    assert loaded["hash"] == sample["meta"]["hash"]
    assert loaded["rows"] == sample["meta"]["rows"] == 526


def frame(**columns) -> pd.DataFrame:
    return pd.DataFrame(columns)


def test_a_copy_resaved_with_less_precision_counts_as_the_same_rows(wage1):
    as_stata_floats = wage1.astype({name: np.float32 for name in ["wage", "lwage"]}).astype(float)
    assert io.compare_rows(wage1, as_stata_floats) == 1.0
    resaved = pd.read_csv(BytesIO(wage1.to_csv(index=False, float_format="%.8g").encode()))
    assert io.compare_rows(resaved, wage1) == 1.0


def test_a_copy_resaved_with_na_for_missing_counts_as_the_same_rows():
    _, wage2 = io.read_sample("wage2")
    as_r_writes_it = io.read_file(wage2.frame.to_csv(index=False, na_rep="NA").encode(), "csv").frame
    assert not pd.api.types.is_numeric_dtype(as_r_writes_it["feduc"])
    assert io.compare_rows(as_r_writes_it, wage2.frame) == 1.0


def test_an_xlsx_date_column_matches_its_csv_copy():
    days = [[date(2020, 1, 1) + timedelta(days=i), 3 + i / 10] for i in range(30)]
    workbook = io.read_file(xlsx([["hired", "wage"], *days]), "xlsx").frame
    copy = io.read_file(workbook.to_csv(index=False).encode(), "csv").frame
    assert pd.api.types.is_datetime64_any_dtype(workbook["hired"])
    assert io.compare_rows(copy, workbook) == 1.0


def test_whole_numbers_keep_every_digit_so_long_ids_tell_rows_apart():
    ids = frame(id=range(1_000_000, 1_000_500))
    assert io.compare_rows(ids, ids) == 1.0


def test_the_share_counts_the_first_datasets_rows_found_in_the_second():
    first = frame(id=range(100), educ=[12] * 100)
    second = frame(id=range(25, 225), educ=[12] * 200, exper=range(200))
    assert io.compare_rows(first, second) == 0.75
    assert io.compare_rows(second, first) == 75 / 200


def test_columns_that_cant_tell_rows_apart_give_no_share():
    assert io.compare_rows(frame(educ=[12, 16] * 50, wage=range(100)), frame(educ=[12, 16] * 50)) is None
    assert io.compare_rows(frame(a=[1, 2]), frame(b=[1, 2])) is None


def test_ninety_percent_unique_rows_is_enough_to_compare():
    ninety = frame(id=list(range(90)) + [90] * 10)
    eighty_nine = frame(id=list(range(89)) + [89] * 11)
    assert io.compare_rows(ninety, ninety) == 1.0
    assert io.compare_rows(eighty_nine, ninety) is None


def test_a_page_of_rows_keeps_each_rows_place_in_the_original_file():
    data = frame(
        wage=[3.1, np.nan, 4.0, np.inf],
        name=["a", None, "c", "d"],
        hired=pd.to_datetime(["2020-01-01", None, "2020-03-01", "2020-04-01"]),
    )
    page = io.rows(data.drop(index=0), offset=1, limit=2)
    assert page == {
        "total": 3,
        "positions": [2, 3],
        "values": [[4.0, "c", "2020-03-01"], ["inf", "d", "2020-04-01"]],
    }
    assert io.rows(data, offset=1, limit=1)["values"] == [[None, None, None]]


def test_the_grid_shows_a_date_without_a_time_as_the_date_and_keeps_a_time_it_has():
    source = pd.DataFrame({"day": pd.to_datetime(["2020-01-05T00:00:00", "2020-01-05T09:30:00"])})
    timed = [["2020-01-05"], ["2020-01-05T09:30:00"]]
    for data, fmt, values in [
        (xlsx([["day"], [date(2020, 1, 5)]]), "xlsx", timed[:1]),
        (dta(source, {}, convert_dates={"day": "tc"}), "dta", timed),
    ]:
        assert io.rows(io.read_file(data, fmt).frame, 0, 2)["values"] == values


@pytest.mark.parametrize(
    ("data", "row", "values"),
    [
        (b"wage,educ\n3.1,12\n4,13\n5,Ana Secret,14\n6,1,2,3\n", "4", 3),
        (b"wage\n3.1\nAna Secret,4,5\n", "3", 3),
        # Blank lines and line breaks inside quotes count as a spreadsheet counts them.
        (b"\n\nwage,educ\n3.1,12\n4,13,14\n", "5", 3),
        (b'wage,note\n\n3.1,"two\nlines"\n4,a,b\n', "4", 3),
        ("wage;note\n3,1;a\n4;b;c\n".encode("utf-16"), "3", 3),
        (b"wage,educ\n" + b"1,2\n" * 1500 + b"1,2,3\n", "1,502", 3),
        # A comma left at the end of the first rows is a value more than the names.
        (b"wage,educ\n1,2,\n3,4,\n5,6,,7\n", "4", 4),
    ],
)
def test_a_later_row_longer_than_the_column_names_is_refused_naming_the_row(data, row, values):
    error = ask("loadDataset", {"name": "wages.csv", "format": "csv"}, data)["error"]
    assert "Ana Secret" not in error.pop("fault")
    assert error == {
        "kind": "unreadable-file",
        "message": f"Row {row} of wages.csv splits into {values} values, more than any row above it, so nothing shows "
        "which column each belongs to. Look there for an extra separator, or one inside a value that has no quotes "
        "around it, and load the file again. Rows count as in a spreadsheet, the column names included.",
    }
