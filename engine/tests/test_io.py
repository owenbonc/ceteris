import base64
import hashlib
import json
import re
import tracemalloc
import zipfile
from datetime import date, time, timedelta
from io import BytesIO
from pathlib import Path
from time import perf_counter

import numpy as np
import pandas as pd
import pytest
import python_calamine
import wooldridge
from conftest import COMMAS

from ceteris_engine import EngineError, column_recipes, io, protocol
from ceteris_engine.column_recipes import _blurred_step, _step, column_meta
from ceteris_engine.contracts import Table


def ask(type_: str, payload: dict, data: bytes | None = None) -> dict:
    return json.loads(protocol.respond(json.dumps({"id": "r1", "type": type_, "payload": payload}), data))


def xlsx(rows: list[list]) -> bytes:
    """A minimal one-sheet workbook: numbers as values, dates, times (h:mm) and lengths of time ([h]:mm) as days styled
    as such, text as inline strings, None as an empty cell."""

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
        if isinstance(value, time):
            return f'<c r="{ref(row, col)}" s="2"><v>{(value.hour * 60 + value.minute) / 1440}</v></c>'
        if isinstance(value, timedelta):
            return f'<c r="{ref(row, col)}" s="3"><v>{value / timedelta(days=1)}</v></c>'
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
        "xl/styles.xml": f'<styleSheet xmlns="{main}"><cellXfs count="4"><xf numFmtId="0"/>'
        '<xf numFmtId="14" applyNumberFormat="1"/><xf numFmtId="20" applyNumberFormat="1"/>'
        '<xf numFmtId="46" applyNumberFormat="1"/></cellXfs></styleSheet>',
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
    return {column["name"]: column["kind"] for column in column_meta(table)}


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


def test_a_column_s_kind_and_recipe_come_from_every_row_not_the_first_ones():
    late = np.r_[np.zeros(2_000), np.arange(1, 1_001)]
    frame = pd.DataFrame({"late": late, "nearly": late >= 999, "flag": late > 0, "code": np.minimum(late, 60)})
    frame = frame.astype(float).assign(nearly=lambda d: d.nearly * 2, is_ten=lambda d: (d.code == 10).astype(float))
    meta = {column["name"]: column for column in column_meta(Table(frame, {}, {}))}
    assert [meta[name]["kind"] for name in frame] == ["numeric", "numeric", "binary", "numeric", "binary"]
    # A code of more than 50 values is no category, so none of its values makes a dummy.
    assert "recipe" not in meta["is_ten"]
    few = frame.assign(code=np.minimum(late, 40))
    meta = {column["name"]: column for column in column_meta(Table(few, {}, {}))}
    assert meta["is_ten"]["recipe"] == {"kind": "dummies", "inputs": ["code"], "params": {"values": [10.0]}}


def test_a_dummy_is_named_for_a_code_of_up_to_50_values_on_every_row_and_never_for_a_date():
    def recipe(source: list) -> dict | None:
        frame = pd.DataFrame({"code": source, "hit": [float(value == source[0]) for value in source]})
        return column_meta(Table(frame, {}, {}))[1].get("recipe")

    assert recipe([float(i % 50) for i in range(2_000)])["inputs"] == ["code"]
    # The first 1,000 rows hold 50 values and those below one more.
    assert recipe([*(float(i % 50) for i in range(1_000)), *[60.0] * 1_000]) is None
    assert recipe([pd.Timestamp(2020, 1, 1 + i % 5) for i in range(100)]) is None


def test_a_column_with_no_values_is_no_binary_one():
    assert kinds(read("a,b\n1,\n2,\n"))["b"] == "numeric"


def test_true_and_false_read_as_a_binary_zero_one_column():
    frame = io.read_file(b"union,wage\nTRUE,1\nFALSE,2\n,3\n", "csv").frame
    assert frame["union"].tolist()[:2] == [1.0, 0.0]
    assert np.isnan(frame["union"].iloc[2])
    assert kinds(Table(frame, {}, {}))["union"] == "binary"


def test_a_csv_saved_in_a_windows_code_page_still_reads():
    frame = io.read_file("city,n\nMünchen,1\n".encode("cp1252"), "csv").frame
    assert frame["city"].tolist() == ["München"]


@pytest.mark.parametrize(
    "text",
    [
        "wage,educ\n3.5,12\n4,13\n",
        "wage;educ\n3.5;12\n4;13\n",
        "wage\teduc\n3.5\t12\n4\t13\n",
        "wage|educ\n3.5|12\n4|13\n",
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


@pytest.mark.parametrize("separator", [",", ";", "\t", "|"])
@pytest.mark.parametrize("encoding", ["utf-8", "utf-8-sig", "utf-16", "cp1252"])
def test_a_csv_s_separator_and_encoding_are_kept_with_its_reading(separator, encoding):
    text = "name,Löhne\nJürgen,1\nAnn,2\n".replace(",", separator)
    read = {"separator": separator, "encoding": "utf-8-sig" if encoding == "utf-8" else encoding}
    assert io.read_file(text.encode(encoding), "csv").reading["csv"] == read


def test_only_a_csv_has_a_separator_and_an_encoding():
    frame = pd.DataFrame({"a": [1.0, 2.0]})
    assert io.read_file(xlsx([["a"], [1]]), "xlsx").reading["csv"] is None
    assert io.read_file(XLS.read_bytes(), "xls").reading["csv"] is None
    assert io.read_file(dta(frame, {}), "dta").reading["csv"] is None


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
        "name. Give every column a name, or delete the lines above the names if the file starts with a title, and "
        "load it again."
    )


def test_a_semicolon_file_whose_names_hold_commas_keeps_its_columns():
    frame = io.read_file(b"Income, EUR;Age, years\n1.5;2.5\n3;4\n5;6\n", "csv").frame
    assert frame.to_dict("list") == {"Income, EUR": [1.5, 3, 5], "Age, years": [2.5, 4, 6]}


@pytest.mark.parametrize("first_row", [None, 2])
@pytest.mark.parametrize(("pay", "ann"), [("pay (EUR; gross)", "Ann"), ("pay", "Ann; Bob")])
def test_a_separator_that_only_the_names_or_only_the_rows_hold_does_not_split_a_file_another_fits(pay, ann, first_row):
    data = f"name,{pay},educ\n{ann},12.5,16\nCy,9.5,12\nDi,8,11\n".encode()
    frame = io.read_file(data, "csv", first_row=first_row).frame
    assert list(frame) == ["name", pay, "educ"]
    assert frame.to_numpy().tolist() == [[ann, 12.5, 16], ["Cy", 9.5, 12], ["Di", 8, 11]]


@pytest.mark.parametrize(
    ("text", "values"),
    [
        # Quotation marks show what they stand beside, and nothing inside them separates.
        ('name,"pay; gross"\nAnn,"1; 2"\nBob,"3; 4"\n', {"name": ["Ann", "Bob"], "pay; gross": ["1; 2", "3; 4"]}),
        ('"a,b";c\n"1,2";3\n', {"a,b": ["1,2"], "c": [3]}),
        ('"a\nb;c",d;e\n1,2;\n', {"a\nb;c": [1], "d;e": ["2;"]}),
        # A row shorter than the names fits no separator, and only one splits any.
        ("a,b,note\n1,2,x;y\n3,4\n", {"a": [1, 3], "b": [2, 4], "note": ["x;y", None]}),
        # Rows of separators above the names count.
        (",,\nname,pay,educ\nAnn; Bob,1,2\n", {"name": ["Ann; Bob"], "pay": [1], "educ": [2]}),
        ('"","  "\n"a;b","c;d"\n"1;2","3;4"\n', {"a;b": ["1;2"], "c;d": ["3;4"]}),
        (';;\n"a","b"\n"1","2;"\n', {"a": [1], "b": ["2;"]}),
        ('"\nid";b\n1;2\n3;4\n', {"\nid": [1, 3], "b": [2, 4]}),
        ("a|b\n1|2,5\n", {"a": [1], "b": ["2,5"]}),
        # Quotation marks that stand inside a value quote nothing.
        ('id\tj\tn\n1\t{"a":1,"b":2}\t3\n2\t{}\t4\n', {"id": [1, 2], "j": ['{"a":1,"b":2}', "{}"], "n": [3, 4]}),
        ('id\tt\tn\n1\tHe said;"hi"\t3\n2\tx\t4\n', {"id": [1, 2], "t": ['He said;"hi"', "x"], "n": [3, 4]}),
        # They show the separator where rows are short too, whichever side of a cell the other one is on.
        ('name,"pay; gross"\nAnn,"1; 2"\nBob\n', {"name": ["Ann", "Bob"], "pay; gross": ["1; 2", None]}),
        ('n,"a;b",c\nAnn,"1;2"\nBob,"3;4"\n', {"n": ["Ann", "Bob"], "a;b": ["1;2", "3;4"], "c": [None, None]}),
        # A blank line is no row, and a separator left at the end of a row adds no value.
        ("name;pay\nAnn;1,5\n\nBob;2,5\n", {"name": ["Ann", "Bob"], "pay": ["1,5", "2,5"]}),
        ("a;b;c\n1,5;2;\n3,5;4;5\n", {"a": ["1,5", "3,5"], "b": [2, 4], "c": [None, 5]}),
        ("name;pay\nAnn;1,5;\nBob;2,5;\n", {"name": ["Ann", "Bob"], "pay": ["1,5", "2,5"]}),
        # One that opens inside a value and never closes settles nothing either.
        ('a;b\n1;x,"y\n2;z\n3;w\n', {"a": [1, 2, 3], "b": ['x,"y', "z", "w"]}),
        ('"Name, first";pay, EUR\n"Smith, J";12,5\n', {"Name, first": ["Smith, J"], "pay, EUR": ["12,5"]}),
        ("a\n1,\n2,\n", {"a": [1, 2]}),
        ("a\n1;\n2;\n", {"a": ["1;", "2;"]}),
        # A blank line that holds a tab shows nothing.
        ("\t\na;b\n1;2\n3\n", {"a": [1, 3], "b": [2, None]}),
        # Only the names hold the other one, or a quoted value and the names do.
        ("id;n;pay, EUR\n1;2;3\n4;5\n", {"id": [1, 4], "n": [2, 5], "pay, EUR": [3, None]}),
        ('a,"l\nm"\n1;\n', {"a": ["1;"], "l\nm": [None]}),
        ('n,b;c\n1,"2;3"', {"n": [1], "b;c": ["2;3"]}),
        ('n;size 5,"\nAnn;1\nBob;2\n', {"n": ["Ann", "Bob"], 'size 5,"': [1, 2]}),
        # Each stands in a quoted cell beside the other, so the marks settle nothing and only semicolons fit.
        ('"1,2";\n"a;",;\n', {"1,2": ["a;,"], "Unnamed: 1": [None]}),
        # A quotation mark that closes one value before another opens quotes nothing between them.
        (
            'id,tags,more\n1,"|a|b|","|c|"\n2,"|x|y|","|z|"\n',
            {"id": [1, 2], "tags": ["|a|b|", "|x|y|"], "more": ["|c|", "|z|"]},
        ),
        (
            'id;first;last\n1;"x,";",y"\n2;"z,";",w"\n',
            {"id": [1, 2], "first": ["x,", "z,"], "last": [",y", ",w"]},
        ),
        # One that stands only in values the other quotes is text, though text between two of those looks quoted by it.
        ('a,"b|q"\nx,"|cd|"\nab,"|ab|"\n', {"a": ["x", "ab"], "b|q": ["|cd|", "|ab|"]}),
        ('id,"b|q",c\n1,"|a|","|b|"\n2,"|c|"\n', {"id": [1, 2], "b|q": ["|a|", "|c|"], "c": ["|b|", None]}),
        ('n\t";"\n1\t";"\nd\t";"\n', {"n": ["1", "d"], ";": [";", ";"]}),
        (
            ',\tyear\t,year\n","\ta,\t,a\n","\tc,\t,c\n',
            {",": [",", ","], "year": ["a,", "c,"], ",year": [",a", ",c"]},
        ),
        ("note\nx; y\nz\n", {"note": ["x; y", "z"]}),
        # A separator that only the names hold stays text, whatever stands beside a quoted value.
        ('pay, EUR;place\n5;"Paris; France"\t\n6;Rome\n', {"pay, EUR": [5, 6], "place": ["Paris; France\t", "Rome"]}),
        ("\na;b\n1,5;2\n2,5;3\n", {"a": ["1,5", "2,5"], "b": [2, 3]}),
        ('a;b\n1,5;"x;y"\n2,5;z\n', {"a": ["1,5", "2,5"], "b": ["x;y", "z"]}),
        # Commas alone in the names split them, whatever the rows hold.
        ("city, state\nBoston\nParis; TX\n", {"city": ["Boston", "Paris; TX"], " state": [None, None]}),
    ],
)
def test_quotes_and_each_row_s_count_show_the_separator(text, values):
    table = io.read_file(text.encode(), "csv")
    frame = table.frame
    assert frame.astype(object).where(frame.notna(), None).to_dict("list") == values
    again = io.read_file(text.encode(), "csv", first_row=table.reading["firstRow"])
    assert again.frame.equals(frame)
    assert again.reading == table.reading


@pytest.mark.parametrize(
    ("text", "separators"),
    [
        ("Income, EUR;Age, years\n1,5;2,5\n", "semicolons or at its commas"),
        ("a;x,b;y\n1;2,3;4\n", "semicolons or at its commas"),
        ("a;b|c\td,e\n1;2|3\t4,5\n", "tabs, at its semicolons, at its vertical bars or at its commas"),
        # One fits every row, and the other splits some: the rest may be cut short, long or a note.
        ("id;city, st;n\n1;A, B;9\n2;C, D\n3;E, F\n4;G, H\n", "semicolons or at its commas"),
        ("name,pay (EUR; gross),educ\nAnn; Bob,12.5,16\nCy,9.5,12\nDi,8,11\n", "semicolons or at its commas"),
        ("a, x;b\n1,5;2;9\n3,5;4;9\n", "semicolons or at its commas"),
        # A separator and a blank cell more at the end of every row.
        ('a, x;b\n1,5;2;""\n3,5;4;""\n', "semicolons or at its commas"),
        ("a, x;b\n1,5;2; \n3,5;4; \n", "semicolons or at its commas"),
        ("Income, EUR;Age, years\n1,5;2,5\n3;4,5\n", "semicolons or at its commas"),
        ("id;city, st;n\n1;Boston, MA;3\n2;Paris, TX\n", "semicolons or at its commas"),
        ("a;b, c\n1;2,5\n3;4,5\nSource: BLS, 2020\n", "semicolons or at its commas"),
        ("a, x;b\n1,5;2\n3,1;4;9\n", "semicolons or at its commas"),
        # Semicolons fit all rows but one, and commas split every row alike under a name they don't.
        ("a;b\n1;2,5\n3;4,5\nSource: BLS, 2020\n", "semicolons or at its commas"),
        # Quotation marks inside a value settle nothing.
        ('id\ta, b\n1\t{"a":1,"b":2}\n', "tabs or at its commas"),
        ('id\ta, b\n1\tTom,"x\n2\tAnn,"y\n', "tabs or at its commas"),
        # None fits every row, and two split the names and a row.
        ("a;x,b;y\n1;2,3;4\n5\n", "semicolons or at its commas"),
        # Both split the names, and neither any row.
        ("a, x;b\n1\n2\n", "semicolons or at its commas"),
        # One quoted value that one would cut doesn't settle it for another that fits no better.
        ('wage, hourly;educ\n5;12\n6;13\nSource,"BLS; 2020"\n', "semicolons or at its commas"),
        ('pay, EUR;place\n5;"Paris; France",\n6;Rome\n', "semicolons or at its commas"),
        ('wage, hourly;place\n5;"Paris; France"\t\n6,5;Rome\n', "semicolons or at its commas"),
        # Each fits every row and would cut a value the other quotes.
        ('p, q, r;s\n"a;b",x;"c,d"\n', "semicolons or at its commas"),
        # A quotation mark that closes one value before another opens quotes nothing between them.
        ('z,x;y,z\n"b;",";b"\n"a",";b",a\n', "semicolons or at its commas"),
        ('y,z,x|y\n"|a|",a|\n"|a|",a|,2\n', "vertical bars or at its commas"),
        ('educ|"\t"\ny\t5|"\t"|" "\nb\t5|"\t"|" "\nb\tc|"\t"|" "\n', "tabs or at its vertical bars"),
        ('|,b,",c",d\n|1,"22\n",1|,"|""22"\n|1,""\n', "vertical bars or at its commas"),
        # A row of semicolons above the names, over names and a quoted value that show no more.
        (';\n\ta\n";\n"\n', "semicolons or at its tabs"),
        # Semicolons fit every row but stand only in quoted values, which settles nothing between the other two.
        ('aab,";",";ab""","1a"\n1a|,";;a|"\n', "vertical bars or at its commas"),
        # One that would cut a value which another in the names quotes.
        ('id;"pay, x\n(EUR)"\n7\n8,5\n', "commas or at its semicolons"),
        ('a,b\nx;"1,2"\n', "semicolons or at its commas"),
        # A row of either above the names shows no more than the rows under them.
        (",,\nname,pay; gross,educ\nAnn; Bob,1,2\n", "semicolons or at its commas"),
        (",\na, x;b\n1,5;2\n2,5;3\n", "semicolons or at its commas"),
        # A title that one splits, over rows the other does.
        ("Wages; 2020\nname,pay (EUR; gross)\nAnn,12\nBob,13\n", "semicolons or at its commas"),
        # A row of commas over rows that only semicolons split.
        (",,,\npay; gross\n1; 2\n", "semicolons or at its commas"),
    ],
)
@pytest.mark.parametrize("encoding", ["utf-8", "utf-8-sig", "utf-16", "cp1252"])
def test_a_file_that_two_separators_could_split_is_refused_naming_them(text, separators, encoding):
    with pytest.raises(EngineError) as raised:
        io.read_file(text.encode(encoding), "csv", "wages.csv")
    assert raised.value.kind == "unreadable-file"
    assert str(raised.value) == (
        f"wages.csv could be split at its {separators}, and nothing shows which one separates its columns. Put "
        "quotation marks around each name and value that holds one of them, or save the file as an Excel workbook, "
        "and load it again."
    )


@pytest.mark.parametrize(("mark", "called"), [("\t", "tabs"), (";", "semicolons"), ("|", "vertical bars")])
@pytest.mark.parametrize("pay", ["pay", '"pay\n(EUR)"'])
@pytest.mark.parametrize("rows", ["1\n2\n", "1\n2,5\n"])
def test_a_file_split_nowhere_but_in_its_names_is_refused_unless_only_commas_split_them(mark, called, pay, rows):
    with pytest.raises(EngineError) as raised:
        io.read_file(f"id{mark}{pay}\n{rows}".encode(), "csv", "wages.csv")
    assert raised.value.kind == "unreadable-file"
    assert str(raised.value) == (
        f"wages.csv could be split at its {called} or hold a single column, and nothing shows which. Put quotation "
        "marks around each name and value that holds one of them, or save the file as an Excel workbook, and load it "
        "again."
    )


@pytest.mark.parametrize("data", [b";;\n;;\n", b'"";\n'])
def test_a_file_of_nothing_but_separators_is_empty(data):
    with pytest.raises(EngineError, match=r"^The CSV file is empty\.$"):
        io.read_file(data, "csv")


def test_names_with_a_line_break_and_no_rows_under_them_are_refused():
    with pytest.raises(EngineError, match="has column names but no rows"):
        io.read_file(b'id;"pay\n(EUR)"\n', "csv")


def test_a_first_data_row_with_nothing_above_it_is_refused_whatever_the_rows_hold():
    with pytest.raises(EngineError, match="has no column names above row 2"):
        io.read_file(b"\na;b,c\n1;2,3\n", "csv", first_row=2)


@pytest.mark.parametrize("title", ["Survey, 2020", '"Survey, 2020",', 'Bonn,"Koeln; Trier"'])
def test_a_title_above_the_first_data_row_the_user_sets_never_decides_the_separator(title):
    frame = io.read_file(f"{title}\nwage;educ\n3.5;12\n4;13\n".encode(), "csv", first_row=3).frame
    assert frame.to_dict("list") == {"wage": [3.5, 4.0], "educ": [12, 13]}


@pytest.mark.parametrize(
    "titles", [["T"], ["T, x"], ["T, x", "y, z"], ["T; x; y", "z, z"], ['"Pay; gross",2020'], ['"T\nx, y"']]
)
@pytest.mark.parametrize(("pay", "values"), [("pay", ["1,5", "3,5"]), ("pay, EUR", [1, 3])])
def test_titles_count_neither_as_names_nor_as_rows(titles, pay, values):
    lines = [*titles, f"{pay};n", f"{values[0]};2", f"{values[1]};4"]
    frame = io.read_file("\n".join(lines).encode(), "csv", first_row=len(titles) + 2).frame
    assert frame.to_dict("list") == {pay: values, "n": [2, 4]}


def test_a_quoted_title_settles_nothing_between_the_separators_of_the_rows_under_it():
    data = b'"Pay; gross",2020\nid;city, st;n\n1;A, B;3\n2;C;4\n3;D\n'
    with pytest.raises(EngineError, match="could be split at its semicolons or at its commas"):
        io.read_file(data, "csv", first_row=3)


@pytest.mark.parametrize(
    ("data", "separators"),
    [
        (b'"T,u","\n;","\n;"\na,b\n""""\n"""",""","""\n', "semicolons or at its commas"),
        (b'1\t"\n,bb"\nb\t;\n', "tabs or at its commas"),
    ],
)
def test_a_quoted_title_that_ends_on_another_line_for_each_separator_settles_nothing(data, separators):
    with pytest.raises(EngineError, match=f"could be split at its {separators}, and nothing"):
        io.read_file(data, "csv", first_row=3)


def test_a_separator_that_only_a_quoted_title_holds_settles_nothing_and_refuses_nothing():
    frame = io.read_file(b'x,"T;\ny"\na,b\n1,2\n', "csv", first_row=3).frame
    assert frame.to_dict("list") == {"a": [1], "b": [2]}


@pytest.mark.parametrize("separator", [",", ";", "\t", "|"])
def test_a_title_over_the_names_is_refused_whatever_separates_the_rows(separator):
    text = "Table 1\nname,pay\nAnn,1\n\nBob,2\n".replace(",", separator)
    with pytest.raises(EngineError, match="delete the lines above the names if the file starts with a title"):
        io.read_file(text.encode(), "csv")
    frame = io.read_file(text.encode(), "csv", first_row=3).frame
    assert frame.to_dict("list") == {"name": ["Ann", "Bob"], "pay": [1, 2]}


def test_a_note_in_the_first_row_that_holds_semicolons_does_not_split_a_comma_file():
    frame = io.read_file(b"wage,note\n3.5,a;b;c\n", "csv").frame
    assert frame.to_dict("list") == {"wage": [3.5], "note": ["a;b;c"]}


@pytest.mark.parametrize("first_row", [None, 3])
def test_a_row_of_commas_over_a_file_of_semicolons_is_refused_whatever_first_data_row_is_kept(first_row):
    with pytest.raises(EngineError, match="could be split at its semicolons or at its commas"):
        io.read_file(b",,,\na;b\n1;2\n", "csv", first_row=first_row)


# Rows can have a comma to spare at their end.
@pytest.mark.parametrize("end", [b"", b","])
def test_a_comma_file_under_an_empty_row_keeps_its_commas_whatever_its_values_hold(end):
    data = b"\n".join((b",,", b"name,pay,educ", b"Ann; Bob,12.5,16" + end, b"Cy; Di,9.5,12" + end))
    for first_row in (None, 3):
        frame = io.read_file(data, "csv", first_row=first_row).frame
        assert list(frame) == ["name", "pay", "educ"]
        assert frame["educ"].tolist() == [16, 12]


def test_a_first_data_row_the_user_sets_decides_the_separator_whatever_a_title_holds():
    frame = io.read_file(b"Survey, 2020\nBonn, Koeln\nwage;educ\n3.5;12\n4;13\n", "csv", first_row=4).frame
    assert frame.to_dict("list") == {"wage": [3.5, 4.0], "educ": [12, 13]}


def test_a_cell_too_long_for_the_separator_check_still_loads():
    frame = io.read_file(b"wage,note\n3.5," + b"a" * 200_000 + b"\n", "csv").frame
    assert frame["note"].str.len().tolist() == [200_000]


@pytest.mark.parametrize("second", ["2020-07-31T10:00:00+02:00", "2020-07-31T10:00:00"])
def test_times_from_different_zones_load_as_dates(second):
    table = io.read_file(f"at\n2020-01-31T10:00:00+01:00\n{second}\n".encode(), "csv")
    assert [c["kind"] for c in column_meta(table)] == ["date"]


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
        (column_recipes, "column_meta", MemoryError()),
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
    held = ask(
        "compareRows",
        {side: {"dataset": hashlib.sha256(data).hexdigest(), "firstRow": 2, "csv": COMMAS} for side in "ab"},
    )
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
    held = ask(
        "compareRows",
        {side: {"dataset": hashlib.sha256(empty).hexdigest(), "firstRow": 2, "csv": None} for side in "ab"},
    )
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


def read(text: str, first_row: int | None = None) -> Table:
    return io.read_file(text.encode(), "csv", first_row=first_row)


def both(rows: list[list]) -> list[Table]:
    """The rows as a CSV and as a workbook that holds each number the CSV has as text."""
    text = "".join(",".join("" if c is None else str(c) for c in row) + "\n" for row in rows)
    return [read(text), io.read_file(xlsx(rows), "xlsx")]


@pytest.mark.parametrize("code", ["007", "00", "01.5", "-01", "+00", "0123456789012345678"])
def test_a_column_with_a_leading_zero_in_any_value_stays_text(code):
    for table in both([["zip", "n"], ["12", "1"], [code, "2"], [None, "3"]]):
        assert table.frame["zip"].tolist()[:2] == ["12", code]
        assert table.frame["zip"].isna().tolist() == [False, False, True]
        assert table.frame["n"].tolist() == [1, 2, 3]
        assert table.reading["keptText"] == [{"column": "zip", "why": "leadingZero"}]


def test_a_zero_and_a_decimal_below_one_are_no_leading_zero():
    for table in both([["x"], ["0"], ["0.5"], ["-0.5"], ["10.05"], ["-0"]]):
        assert table.frame["x"].tolist() == [0, 0.5, -0.5, 10.05, 0]
        assert table.reading["keptText"] == []


def test_a_leading_zero_far_down_a_file_in_any_encoding_keeps_the_column_as_the_file_has_it():
    rows = "\n".join(["zip;pay", *(f"{i};{i}" for i in range(1, 60_000)), " 007;0.5", '"01";2'])
    for data in (rows.encode(), rows.encode("utf-16"), rows.encode("cp1252") + b"\n5;\x80\n"):
        frame = io.read_file(data, "csv").frame
        assert frame["zip"].tolist()[59_998:60_001] == ["59999", " 007", "01"]
        assert frame["zip"][0] == "1"


def test_a_workbook_s_numbers_stored_as_text_are_numbers_when_every_filled_cell_is_a_plain_one():
    rows = [["wage", "id", "mixed"], ["3.5", "12", 1], [4, 13, "2"], [None, "+7", "-.5"], [2.25, "-1", "3."]]
    table = io.read_file(xlsx(rows), "xlsx")
    assert table.reading["textNumbers"] == ["wage", "id", "mixed"]
    pd.testing.assert_frame_equal(
        table.frame, pd.DataFrame({"wage": [3.5, 4, None, 2.25], "id": [12, 13, 7, -1], "mixed": [1, 2, -0.5, 3]})
    )


@pytest.mark.parametrize("word", ["n/a", "1,5", "$5", "5%", "1e5", " 5", "(5)", "\u0665", "inf", "TRUE"])
def test_one_text_cell_that_is_no_plain_number_keeps_a_workbook_s_column_text(word):
    table = io.read_file(xlsx([["wage"], ["3.5"], [4], [word]]), "xlsx")
    assert table.frame["wage"].tolist() == ["3.5", "4", word]
    assert table.reading["textNumbers"] == []


@pytest.mark.parametrize("cells", [[5, 6], [1.5, None], [1e20, 3], [1e17, None], [True, False]])
def test_a_workbook_s_own_numbers_are_numbers_and_none_was_text(cells):
    table = io.read_file(xlsx([["x"], *([c] for c in cells), [2]]), "xlsx")
    assert table.reading["textNumbers"] == table.reading["keptText"] == []
    assert table.frame["x"].astype(float).tolist()[0] == float(cells[0])


LONG = ["1234567890123456789", "1234567890123456788", "9007199254740992"]


def test_long_whole_numbers_beside_an_empty_cell_are_text_to_the_last_digit():
    for table in both([["id", "n"], *([i, "1"] for i in LONG), [None, "2"]]):
        assert table.frame["id"].tolist()[:3] == LONG
        assert table.reading["keptText"] == [{"column": "id", "why": "longWhole"}]


@pytest.mark.parametrize("id_", ["1234567890123456789", "9007199254740992", "-9007199254740993"])
def test_one_whole_number_from_two_to_the_53_beside_an_empty_cell_keeps_the_column_text(id_):
    for table in both([["id", "n"], [id_, "1"], ["5", "1"], [None, "2"]]):
        assert table.frame["id"].tolist()[:2] == [id_, "5"]
        assert table.reading["keptText"] == [{"column": "id", "why": "longWhole"}]


@pytest.mark.parametrize("cells", [["9" * 30, "5"], ["18446744073709551615", "-5"], ["12345678901234567", "NA"]])
def test_whole_numbers_no_number_column_holds_stay_text_and_are_said_to(cells):
    for table in both([["id"], *([cell] for cell in cells)]):
        assert table.frame["id"].tolist() == cells
        assert table.reading["keptText"] == [{"column": "id", "why": "longWhole"}]
        assert table.reading["textNumbers"] == table.reading["suggested"] == []


@pytest.mark.parametrize("long", ["18446744073709551616", "9" * 30, "-9223372036854775809"])
def test_beside_a_whole_number_no_number_column_holds_every_value_stays_as_the_file_writes_it(long):
    for table in both([["id"], ["007"], [long], ["12"]]):
        assert table.frame["id"].tolist() == ["007", long, "12"]
        assert table.reading["keptText"] == [{"column": "id", "why": "leadingZero"}]
    for table in both([["id", "n"], ["+5", "1"], [long, "2"], ["-0", "3"]]):
        assert table.frame["id"].tolist() == ["+5", long, "-0"]
        assert table.reading["keptText"] == [{"column": "id", "why": "longWhole"}]
        assert "id" not in table.reading["textNumbers"]
    spaced = read(f"id,n\n 7,1\n{long},2\n")
    assert spaced.frame["id"].tolist() == [" 7", long]
    assert (spaced.reading["keptText"], spaced.reading["suggested"]) == ([{"column": "id", "why": "longWhole"}], [])


@pytest.mark.parametrize("least", ["-9223372036854775808", '"-9223372036854775808"', '"-92"23372036854775808'])
@pytest.mark.parametrize("encoding", ["utf-8", "utf-16"])
def test_the_least_whole_number_a_column_holds_never_becomes_missing_beside_an_empty_cell(least, encoding):
    table = io.read_file(f"id,n\n{least},1\n,2\n5,\n".encode(encoding), "csv")
    assert table.frame["id"].isna().tolist() == [False, True, False]
    assert table.frame["id"].str.replace('"', "").str.strip().tolist()[::2] == ["-9223372036854775808", "5"]
    assert table.frame["n"].tolist()[:2] == [1, 2]
    alone = io.read_file(f"id\n{least}\n5\n".encode(encoding), "csv").frame["id"]
    assert alone.notna().all()


@pytest.mark.parametrize("id_", ["7e400ab", "-12E4567z", "1" * 400 + "x"])
@pytest.mark.parametrize(
    ("cells", "values"),
    [
        (["", "3", "4"], [None, 3, 4]),
        (["-5", "", "4"], [-5, None, 4]),
        (["-5", "3", "4"], [-5, 3, 4]),
        (["", "07", "4"], [None, "07", "4"]),
        (["", "9007199254740993", "4"], [None, "9007199254740993", "4"]),
    ],
)
def test_text_that_starts_as_a_number_past_every_double_never_changes_the_column_after_it(id_, cells, values):
    for last in ("", ",x"):
        header = "id,wage" + (",y" if last else "")
        rows = "".join(f"{i},{cell}{last}\n" for i, cell in zip([id_, "ab12", "cd34"], cells, strict=True))
        table = read(f"{header}\n{rows}")
        assert table.frame["id"].tolist() == [id_, "ab12", "cd34"]
        pd.testing.assert_series_equal(table.frame["wage"], pd.Series(values, name="wage"), check_exact=True)
    # The last column, which most rows don't reach, is read again in pieces with none that does.
    table = read(f"zip,id,wage\n07,{id_},5\n08,a,6\n" + "09,b\n" * 100_000)
    assert table.frame["zip"].tolist()[:3] == ["07", "08", "09"]
    assert table.frame["wage"].tolist()[:2] == [5, 6]
    assert table.frame["wage"].isna().sum() == 100_000


def test_a_cell_of_thousands_of_digits_is_text_kept_whole():
    for table in both([["id"], ["1" * 5_000], ["5"]]):
        assert table.frame["id"].tolist() == ["1" * 5_000, "5"]
        assert table.reading["keptText"] == [{"column": "id", "why": "longWhole"}]
    signed = io.read_file(xlsx([["id"], ["+18446744073709551615"], ["5"]]), "xlsx").frame
    assert signed["id"].tolist() == [2**64 - 1, 5]


def test_a_number_past_2_to_the_64_that_keeps_a_csv_s_column_text_is_said_to_beside_a_fraction_too():
    table = read("a,b\n18446744073709551616,1\n1.5,2\n")
    assert table.frame["a"].tolist() == ["18446744073709551616", "1.5"]
    assert table.reading["keptText"] == [{"column": "a", "why": "longWhole"}]


def test_a_stata_text_column_of_short_whole_numbers_is_not_said_to_hold_long_ones():
    file = BytesIO()
    pd.DataFrame({"code": ["1", "2"]}).to_stata(file, write_index=False, version=118)
    table = io.read_file(file.getvalue(), "dta")
    assert table.frame["code"].tolist() == ["1", "2"]
    assert table.reading["keptText"] == []


def test_a_space_after_a_long_whole_number_never_rounds_it():
    ids = ["18446744073709551616", "18446744073709551617"]
    table = read(f"id,n\n{ids[0]} ,1\n{ids[1]} ,2\n")
    assert table.frame["id"].tolist() == [f"{i} " for i in ids]
    assert table.reading["keptText"] == [{"column": "id", "why": "longWhole"}]
    assert read("id,n\n18446744073709551615 ,1\n+5,2\n").frame["id"].tolist() == [2**64 - 1, 5]
    assert read("id,n\n9223372036854775809 ,1\n0.5,2\n").frame["id"].tolist() == [2.0**63, 0.5]


def test_the_least_whole_number_past_the_last_name_is_refused_as_any_other_value_is():
    for value in ("5", "-9223372036854775808"):
        with pytest.raises(EngineError, match="hold more values than its first line has names"):
            read(f"a\n1,{value}\n2\n")


def test_the_least_whole_number_with_a_leading_zero_beside_an_empty_cell_stays_text():
    table = read("id,n\n-09223372036854775808,1\n,2\n")
    assert table.frame["id"][0] == "-09223372036854775808"
    assert table.reading["keptText"] == [{"column": "id", "why": "leadingZero"}]


@pytest.mark.parametrize(
    ("text", "kept"),
    [
        ("a,b,c\n1,07\n3,4\n", ["07", "4"]),
        ("a,b,\n1,07\n3,4\n", ["07", "4"]),
        ("a,b,c\n1,9007199254740993\n2,\n3,5\n", ["9007199254740993", None, "5"]),
        # The last column has a value, but not in the first 50,000 rows, which are read again on their own.
        ("a,b,c\n" + "1,07\n" * 50_000 + "1,2,3\n", ["07"] * 50_000 + ["2"]),
    ],
)
def test_a_last_column_no_row_reaches_is_empty_and_the_file_loads(text, kept):
    frame = read(text).frame
    assert frame["b"].astype(object).where(frame["b"].notna(), None).tolist() == kept
    assert frame.iloc[:2, 2].isna().all()


@pytest.mark.parametrize(
    ("cell", "code"), [("07.", "07."), ('"0"7', "07"), ('"0"1.5', "01.5"), ('"-0"7', "-07"), ('""07', "07")]
)
def test_a_quote_inside_a_number_never_hides_its_leading_zero(cell, code):
    assert read(f"x\n{cell}\n1\n").frame["x"].tolist() == [code, "1"]


def test_a_workbook_s_times_and_lengths_of_time_are_text_with_the_hours_first():
    lengths = [timedelta(hours=26, minutes=30), timedelta(minutes=5), timedelta(0), None, timedelta(days=500)]
    said = ["26:30:00", "00:05:00", "00:00:00", None, "12000:00:00"]
    table = io.read_file(xlsx([["worked"], *([cell] for cell in lengths)]), "xlsx")
    assert table.frame["worked"].isna().tolist() == [cell is None for cell in said]
    assert table.frame["worked"].dropna().tolist() == [cell for cell in said if cell]
    assert table.reading["keptText"] == table.reading["suggested"] == table.reading["textAbove"] == []
    mixed = [timedelta(hours=26), time(8, 30), 5, "late", timedelta(hours=-1), timedelta(milliseconds=500)]
    frame = io.read_file(xlsx([["at"], *([cell] for cell in mixed)]), "xlsx").frame
    assert frame["at"].tolist() == ["26:00:00", "08:30:00", "5", "late", "-01:00:00", "00:00:00.500000"]
    assert io.read_file(xlsx([[timedelta(hours=26)], [1]]), "xlsx").frame.columns.tolist() == ["26:00:00"]


@pytest.mark.parametrize("cell", [" " * 400 + "x", "5" + " " * 1500 + "x", "1" + " 200" * 1500 + " " * 1500 + "x"])
def test_a_long_cell_that_is_no_number_is_told_from_one_at_once(cell):
    started = perf_counter()
    assert read(f"x\n{cell}\n1\n").reading["suggested"] == []
    assert perf_counter() - started < 1


@pytest.mark.parametrize("beside", ["NA", "$5"])
def test_leading_zeros_beside_other_text_are_said_to_keep_it_text_and_never_offered_read_as_number(beside):
    for table in both([["zip"], ["007"], [beside]]):
        assert table.frame["zip"].tolist() == ["007", beside]
        assert table.reading["keptText"] == [{"column": "zip", "why": "leadingZero"}]
        assert table.reading["suggested"] == []


@pytest.mark.parametrize("text", ["a;b\n1;007\n2;5\n", 'a,b\n1,"007"\n2,5\n', "a\tb\n1\t007\n2\t5\n"])
def test_a_leading_zero_is_found_after_any_separator_and_in_quotes(text):
    assert read(text).frame["b"].tolist() == ["007", "5"]


def test_long_whole_numbers_without_an_empty_cell_are_exact_numbers_and_shorter_ones_take_a_gap():
    for table in both([["id", "short"], *([i, "9007199254740991"] for i in LONG), ["5", None]]):
        assert table.frame["id"].tolist() == [int(i) for i in LONG] + [5]
        assert table.frame["short"].tolist()[:3] == [9007199254740991] * 3
        assert table.reading["keptText"] == []


def test_a_large_amount_with_decimals_beside_an_empty_cell_stays_a_number():
    for table in both([["x", "n"], ["12345678901234567", "1"], ["1.5", "1"], [None, "2"]]):
        assert table.frame["x"].tolist()[:2] == [12345678901234567.0, 1.5]


def test_every_name_the_app_changes_is_listed_with_the_name_the_file_gives():
    for table in both([["wage", None, "wage", "wage.1", "  ", "Unnamed: 1"], ["1", "2", "3", "4", "5", "6"]]):
        assert list(table.frame.columns) == ["wage", "Unnamed: 1.1", "wage.2", "wage.1", "Unnamed: 4", "Unnamed: 1"]
        assert table.frame.iloc[0].tolist() == [1, 2, 3, 4, 5, 6]
        assert table.reading["renamed"] == [
            {"column": "Unnamed: 1.1", "was": ""},
            {"column": "wage.2", "was": "wage"},
            {"column": "Unnamed: 4", "was": ""},
        ]


TITLED = [["Table 1", None, None], ["wage", "educ", None], ["3.1", "12", "1"], ["4", "13", "2"]]
TWO_NAMES = [["Wages", None, "Educ"], ["2019", "2020", None], ["3.1", "4", "12"], ["5", "6", "13"]]


@pytest.mark.parametrize(
    ("rows", "names", "values"),
    [
        (TITLED, ["wage", "educ", "Unnamed: 2"], [[3.1, 12, 1], [4, 13, 2]]),
        (TWO_NAMES, ["2019", "2020", "Educ"], [[3.1, 4, 12], [5, 6, 13]]),
    ],
)
def test_a_first_data_row_takes_each_name_from_the_nearest_filled_cell_above_it(rows, names, values):
    text = "".join(",".join(cell or "" for cell in row) + "\n" for row in rows)
    for table in (read(text, 3), io.read_file(xlsx(rows), "xlsx", first_row=3)):
        assert list(table.frame.columns) == names
        assert table.frame.to_numpy().tolist() == values
        assert table.reading["firstRow"] == 3


@pytest.mark.parametrize("end", ["\n", "\r\n", "\r"])
def test_rows_count_as_a_spreadsheet_counts_them_empty_ones_and_line_breaks_in_a_cell_included(end):
    lines = ['"A title, on', 'two lines";', "", "", "wage;educ", ";12", "5;13", ""]
    by_default = read(end.join(lines[2:]))
    assert (by_default.reading["firstRow"], list(by_default.frame.columns)) == (4, ["wage", "educ"])
    for table in (by_default, read(end.join(lines), 5)):
        assert table.frame["educ"].tolist() == [12, 13]
        assert table.frame["wage"].isna().tolist() == [True, False]


def test_text_above_numbers_is_flagged_as_a_second_row_of_names_would_be_and_nothing_is_guessed():
    for table in both([["wage", "sex", "year"], ["dollars", "f", None], ["3.1", "m", "1976"], ["4", "f", "1977"]]):
        assert table.reading["textAbove"] == ["wage"]
        assert table.frame["wage"].tolist() == ["dollars", "3.1", "4"]
    for table in both([["Table 1", None], ["wage", "educ"], ["3.1", "12"], ["4", "13"]]):
        assert table.reading["textAbove"] == ["Table 1", "Unnamed: 1"]
    assert list(read(" , \nwage,educ\n3.1,12\n").frame.columns) == ["wage", "educ"]
    title = io.read_file(xlsx([["Table 1", None], [None, None], ["wage", "educ"], [3.1, 12]]), "xlsx")
    assert title.reading["textAbove"] == ["Table 1", "Unnamed: 1"]
    for table in both([["wage", "id", "pay"], ["NA", "1", "$5"], ["3.1", "x", "6"], ["4", "2", "7"]]):
        assert table.reading["textAbove"] == []
    # One more word, wherever it is, is not a second row of names.
    for word in (2, 150):
        cells = ["dollars", *("word" if i == word else str(i) for i in range(1, 200))]
        for table in both([["wage"], *([cell] for cell in cells)]):
            assert table.reading["textAbove"] == []


@pytest.mark.parametrize(
    ("values", "suggested"),
    [
        (["1.234,56", "3"], True),
        (["1 234,56", "1\u00a0234"], True),
        (["-$1,200", "$5"], True),
        (["45%", "NA", "3%"], True),
        (["(1,200)", "5,5"], False),
        (["1,5", "word"], False),
        (["5", "NA"], False),
        (["2020-01-05", "2021-01-05"], False),
        (["01.02.2020", "03.02.2020"], False),
        (["north", "south"], False),
        ([*(f"{i},5" for i in range(150)), "word"], False),
        (["1e5", "$5"], False),
    ],
)
def test_only_text_that_looks_like_numbers_is_offered_read_as_number(values, suggested):
    table = io.read_file(xlsx([["x"], *([v] for v in values)]), "xlsx")
    assert table.reading["suggested"] == (["x"] if suggested else [])
    assert table.frame["x"].tolist() == values


# What the exported script must read exactly as the app does: every file above whose reading takes a rule.
READINGS = [
    (b"zip,n\n007,1\n12,2\n", "csv", None),
    ("zip;pay\n007;1,5\n;2\n".encode("utf-16"), "csv", None),
    (("id,n\n" + "".join(f"{i},1\n" for i in LONG) + ",2\n").encode(), "csv", 2),
    (("id\n" + "".join(f"{i}\n" for i in LONG)).encode(), "csv", 2),
    (b"wage,,wage,wage.1\r1,2,3,4\r,0,00,x\r", "csv", None),
    (b"\n\nwage;educ\n;0.5\n", "csv", None),
    (b"name,pay (EUR; gross),educ\nAnn,12.5,16\nCy,007,1\nDi,8,2\n", "csv", None),
    (b'"","  "\n"a;b",c|d\n"1;2",34\n5,6\n', "csv", 3),
    (b"a|b\n007|2,5\n5|6,5\n", "csv", None),
    ("".join(",".join(c or "" for c in row) + "\n" for row in TITLED).encode(), "csv", 3),
    ("".join(",".join(c or "" for c in row) + "\n" for row in TWO_NAMES).encode(), "csv", 3),
    (xlsx(TITLED), "xlsx", 3),
    (xlsx(TWO_NAMES), "xlsx", 3),
    (
        xlsx([["a", "b", "c", "d", "e"], ["007", "5", LONG[0], date(2020, 1, 5), True], [1, 2.5, None, None, "TRUE"]]),
        "xlsx",
        None,
    ),
    (b"a,b\n" + b"9" * 30 + b",\n5,007\n", "csv", None),
    (xlsx([["a", "b"], ["9" * 30, "NA"], [5, "007"]]), "xlsx", None),
    (xlsx([["a", None, "a"], [1e20, "n/a", "1,5"], [3, 5, None]]), "xlsx", 2),
    (XLS.read_bytes(), "xls", 2),
    (b"id,n\n007,1\n18446744073709551616,2\n+5, 7\n", "csv", None),
    (b"id,n\n-9223372036854775808,1\n,2\n5,3\n", "csv", None),
    (b"id,n\n18446744073709551615 ,1\n5,2\n", "csv", None),
    (b"a,b,c\n1,07\n3,4\n", "csv", None),
    (b'x\n"0"7\n1\n', "csv", None),
    (xlsx([["a", "b"], [timedelta(hours=26), "+5"], [timedelta(0), "9" * 30]]), "xlsx", None),
]


def test_a_file_kept_from_one_first_row_never_answers_for_another():
    data = "".join(",".join(c or "" for c in row) + "\n" for row in TITLED).encode()

    def load(first_row: int | None) -> dict:
        return ask("loadDataset", {"name": "t.csv", "format": "csv", "firstRow": first_row}, data)["result"]

    def built(first_row: int) -> dict:
        payload = {"dataset": titled["hash"], "firstRow": first_row, "csv": COMMAS, "clean": [], "terms": []}
        return ask("applyPipeline", payload)

    titled = load(3)
    assert [c["name"] for c in titled["columns"]] == ["wage", "educ", "Unnamed: 2"]
    kept = built(3)["result"]
    assert load(None)["reading"]["firstRow"] == 2
    lost = built(3)
    assert not lost["ok"]
    assert lost["error"]["kind"] == "missing-dataset"
    fresh = built(2)["result"]
    assert fresh["pipelineHash"] != kept["pipelineHash"]
    key = {"dataset": titled["hash"], "pipeline": kept["pipelineHash"], "recipes": kept["recipeHash"]}
    gone = ask("rows", {"key": key, "offset": 0, "limit": 5})
    assert not gone["ok"]
    assert gone["error"]["kind"] == "missing-pipeline"
    for rows in ([2, 3], [3, 2]):
        compared = ask(
            "compareRows",
            {
                side: {"dataset": titled["hash"], "firstRow": row, "csv": COMMAS}
                for side, row in zip("ab", rows, strict=True)
            },
        )
        assert not compared["ok"]
        assert compared["error"]["kind"] == "missing-dataset"


# Commas split every row and semicolons one, so a new load refuses the file.
UNDECIDED = b"name,pay (EUR; gross),educ\nAnn; Bob,12.5,16\nCy,9.5,12\nDi,8,11\nEve,7,10\nFay,11,15\n"
SAVED = {"csv": COMMAS, "rows": 5, "columns": ["name", "pay (EUR; gross)", "educ"]}


def done(type_: str, payload: dict, data: bytes = b"") -> dict | None:
    answer = ask(type_, payload, data)
    assert answer["ok"], answer
    return answer["result"]


def refusal(type_: str, payload: dict, data: bytes = b"") -> dict:
    answer = ask(type_, payload, data)
    assert not answer["ok"], answer
    return answer["error"]


def test_a_file_a_project_holds_is_read_as_it_was_when_loaded_though_a_new_load_refuses_it():
    def payload(saved: dict | None) -> dict:
        return {"name": "pay.csv", "format": "csv", "firstRow": saved and 2, "saved": saved}

    def slope(meta: dict) -> dict:
        reading = {"dataset": meta["hash"], "firstRow": 2, "csv": meta["reading"]["csv"]}
        built = done("applyPipeline", reading | {"clean": [], "terms": []})
        key = {"dataset": meta["hash"], "pipeline": built["pipelineHash"], "recipes": built["recipeHash"]}
        spec = {"outcome": "pay (EUR; gross)", "regressors": ["educ"], "estimator": {"kind": "ols"}, "se": "HC1"}
        asked = {"key": key, "spec": spec, "focus": "educ", "recipes": {}, "smallSample": False}
        return done("estimate", asked)["coefs"]

    refused = refusal("loadDataset", payload(None), UNDECIDED)
    assert "could be split at its semicolons or at its commas" in refused["message"]
    meta = done("loadDataset", payload(SAVED), UNDECIDED)
    assert (meta["rows"], [c["name"] for c in meta["columns"]]) == (5, SAVED["columns"])
    assert meta["reading"]["csv"] == COMMAS
    # The same numbers, quoted so that nothing is in doubt.
    quoted = UNDECIDED.replace(b"pay (EUR; gross)", b'"pay (EUR; gross)"').replace(b"Ann; Bob", b'"Ann; Bob"')
    assert slope(meta) == slope(done("loadDataset", payload(None), quoted))


@pytest.mark.parametrize(
    "changed",
    [
        {"rows": 4},
        {"columns": ["name", "pay", "educ"]},
        {"csv": COMMAS | {"separator": ";"}},
        {"csv": COMMAS | {"encoding": "utf-16"}},
        {"csv": None},
    ],
)
def test_a_file_that_no_longer_reads_as_it_was_loaded_is_refused_and_not_kept(changed):
    payload = {"name": "pay.csv", "format": "csv", "firstRow": 2, "saved": SAVED | changed}
    error = refusal("loadDataset", payload, UNDECIDED)
    if changed == {"csv": None}:
        assert error["kind"] == "bad-request"
        return
    shape = SAVED | changed
    assert {field: error[field] for field in ("kind", "message")} == {
        "kind": "unreadable-file",
        "message": f"pay.csv no longer gives the {shape['rows']} rows and 3 columns it had when it was loaded. Every "
        "run on it would rest on other data, so Ceteris won't use it.",
    }
    digest = hashlib.sha256(UNDECIDED).hexdigest()
    lost = refusal("suggestPanel", {"dataset": digest, "firstRow": 2, "csv": shape["csv"]})
    assert lost["kind"] == "missing-dataset"


def test_a_file_kept_with_one_separator_never_answers_for_another():
    data = b"a;b,c\n1;2,3\n4;5,6\n5;7,6\n"
    names = {";": ["a", "b,c"], ",": ["a;b", "c"]}

    def load(separator: str) -> dict:
        saved = {"csv": COMMAS | {"separator": separator}, "rows": 3, "columns": names[separator]}
        return done("loadDataset", {"name": "t.csv", "format": "csv", "firstRow": 2, "saved": saved}, data)

    def pipeline(separator: str) -> dict:
        reading = {"dataset": meta["hash"], "firstRow": 2, "csv": COMMAS | {"separator": separator}}
        return reading | {"clean": [], "terms": []}

    meta = load(";")
    kept = done("applyPipeline", pipeline(";"))
    assert [c["name"] for c in kept["meta"]["columns"]] == names[";"]
    assert refusal("applyPipeline", pipeline(","))["kind"] == "missing-dataset"
    key = {"dataset": meta["hash"], "pipeline": kept["pipelineHash"], "recipes": kept["recipeHash"]}
    rows = {"key": key, "offset": 0, "limit": 5}
    load(",")
    assert refusal("rows", rows)["kind"] == "missing-pipeline"
    a, b = ({"dataset": meta["hash"], "firstRow": 2, "csv": COMMAS | {"separator": mark}} for mark in ";,")
    for pair in ({"a": a, "b": b}, {"a": b, "b": a}):
        assert refusal("compareRows", pair)["kind"] == "missing-dataset"
    # Opening a project forgets the frames another left, whose keys don't say which separator they were read with.
    done("applyPipeline", pipeline(","))
    done("rows", rows)
    assert done("forgetFrames", {}) is None
    assert refusal("rows", rows)["kind"] == "missing-pipeline"


def test_a_load_that_runs_out_of_memory_takes_the_file_s_frames_away(monkeypatch):
    data = "name\npé\nq\n".encode()
    readings = [{"separator": ",", "encoding": encoding} for encoding in ("utf-8-sig", "cp1252")]
    first, second = (
        {"name": "t.csv", "format": "csv", "firstRow": 2, "saved": {"csv": csv, "rows": 2, "columns": ["name"]}}
        for csv in readings
    )
    meta = done("loadDataset", first, data)
    built = done(
        "applyPipeline", {"dataset": meta["hash"], "firstRow": 2, "csv": readings[0], "clean": [], "terms": []}
    )

    def out_of_memory(*_):
        raise MemoryError

    with monkeypatch.context() as patched:
        patched.setattr(io, "read_file", out_of_memory)
        assert "too large" in refusal("loadDataset", second, data)["message"]
    done("loadDataset", second, data)
    key = {"dataset": meta["hash"], "pipeline": built["pipelineHash"], "recipes": built["recipeHash"]}
    assert refusal("rows", {"key": key, "offset": 0, "limit": 5})["kind"] == "missing-pipeline"


def test_a_file_loaded_anew_has_its_separator_chosen_though_a_project_s_reading_of_it_is_kept():
    ask("loadDataset", {"name": "pay.csv", "format": "csv", "firstRow": 2, "saved": SAVED}, UNDECIDED)
    for first_row in (None, 2):
        payload = {"name": "pay.csv", "format": "csv", "firstRow": first_row, "saved": None}
        assert "could be split" in refusal("loadDataset", payload, UNDECIDED)["message"]


def test_a_sample_opened_over_its_own_file_read_from_another_row_takes_that_reading_s_frames_away():
    data = (io.SAMPLES / "wage1.csv").read_bytes()
    held = ask("loadDataset", {"name": "wage1.csv", "format": "csv", "firstRow": 3}, data)["result"]["hash"]
    built = ask("applyPipeline", {"dataset": held, "firstRow": 3, "csv": COMMAS, "clean": [], "terms": []})["result"]
    ask("loadSample", {"name": "wage1"})
    key = {"dataset": held, "pipeline": built["pipelineHash"], "recipes": built["recipeHash"]}
    lost = ask("healthCheck", {"key": key, "panel": None})
    assert not lost["ok"]
    assert lost["error"]["kind"] == "missing-pipeline"


@pytest.mark.parametrize("row", [1, 0, 2.5, "3", True])
def test_a_first_row_that_leaves_no_row_for_names_is_refused(row):
    error = ask("loadDataset", {"name": "t.csv", "format": "csv", "firstRow": row}, b"a\n1\n")["error"]
    assert error["kind"] == "bad-request"


def test_a_first_row_past_the_end_or_under_empty_rows_says_so():
    with pytest.raises(EngineError, match="The CSV file has nothing on row 9 or below"):
        read("a,b\n1,2\n", 9)
    with pytest.raises(EngineError, match="The CSV file has no column names above row 2"):
        read("\na,b\n1,2\n", 2)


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
    assert column_meta(table) == [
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
    return {c["name"]: c["recipe"]["inputs"][0] for c in column_meta(Table(frame, {}, {})) if c["kind"] == "log"}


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
    meta = column_meta(table)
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
    meta = column_meta(Table(frame, {}, {}))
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
    only_where = column_recipes._only_where

    def counted(*args):
        nonlocal passes
        passes += 1
        return only_where(*args)

    monkeypatch.setattr(column_recipes, "_only_where", counted)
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


@pytest.mark.parametrize("level", [1e7, 1e10, 1e13])
def test_unrelated_columns_far_from_zero_carry_no_recipe(level):
    draws = np.random.default_rng(16).normal(size=(200, 4))
    assert recipes(pd.DataFrame(draws + level * np.array([1, -0.7, 1.3, 0.2]), columns=list("abcd"))) == {}


@pytest.mark.parametrize("rows", [12, 200, 5000])
def test_the_step_between_a_columns_values_is_found_in_any_units_and_at_any_level(rows):
    for seed in range(20):
        draws = np.random.default_rng([19, seed]).uniform(0, 400, rows)
        for unit in (1, 0.45359237, 1e-300, 1e290):
            for step, level in ((0.01, 0), (0.01, 1e5), (1, 1e7), (1 / 3, 0)):
                found = _step((step * np.round(draws / step) + level) * unit)
                assert found == pytest.approx(step * unit, rel=1e-6)
            assert _step(draws * unit) == 0


@pytest.mark.parametrize("unit", [0.01, 1.0837])
def test_a_million_steps_a_billion_from_zero_are_found_and_numbers_without_steps_have_none(unit):
    for seed in range(10):
        draws = np.random.default_rng([20, seed])
        assert _step((draws.uniform(0, 1e6, 200).round() + 1e9) * unit) == pytest.approx(unit, rel=1e-6)
        assert _step(draws.normal(size=1000) + 1e9) == 0


@pytest.mark.parametrize("rows", [30, 200, 5000])
def test_the_step_that_single_precision_blurred_is_found_in_any_units_and_at_any_level(rows):
    for seed in range(20):
        draws = np.random.default_rng([21, seed]).lognormal(0, 1, rows)
        for top in (3, 100, 2000):
            stored = (top / 4 * draws).round(2).astype(np.float32)
            assert _blurred_step(stored.astype(float) * 1e-300)[0] == pytest.approx(1e-302, rel=1e-4), (seed, top)
            assert _blurred_step((stored * np.float32(0.4536)).astype(float))[0] == pytest.approx(0.004536, rel=1e-4)
        assert _blurred_step(draws.round(2).astype(np.float32).astype(float) + 1e7)[0] == pytest.approx(0.01, rel=1e-4)


@pytest.mark.parametrize("rows", [15, 30, 60])
@pytest.mark.parametrize("middle", [400, 6000, 12_000])
def test_cents_that_single_precision_blurred_are_found_on_few_rows_and_up_to_16000(rows, middle):
    for seed in range(30):
        cents = np.random.default_rng([23, seed]).normal(middle, middle / 20, rows).round(2)
        assert _blurred_step(cents.astype(np.float32).astype(float))[0] == pytest.approx(0.01, rel=1e-4), seed


def test_most_cents_that_single_precision_blurred_are_found_on_12_rows():
    found = 0
    for seed in range(40):
        cents = np.random.default_rng([24, seed]).uniform(0, 6000, 12).round(2)
        found += abs(_blurred_step(cents.astype(np.float32).astype(float))[0] - 0.01) < 1e-6
    assert found >= 36, found


def test_numbers_without_steps_show_none_past_what_single_precision_loses():
    for seed in range(50):
        draws = np.random.default_rng([22, seed]).normal(size=30)
        assert _blurred_step(draws)[0] < 1e-5
        assert _blurred_step(draws.astype(np.float32).astype(float))[0] < 1e-5


def test_numbers_stored_in_single_precision_carry_their_recipes_past_a_power_of_two():
    """And written with the nine digits that tell two of them apart, of which the largest lose more than the least."""
    x, z = 128 + np.random.default_rng(17).normal(0, 3, 200), 64 + np.random.default_rng(18).normal(0, 1.5, 200)
    single = {"x": x, "z": z, "xz": x * z, "xsq": x**2}
    stored = pd.DataFrame({name: values.astype(np.float32) for name, values in single.items()})
    for frame in (stored.astype(float), stored.map(lambda value: float(f"{value:.9g}"))):
        assert {name: kind for name, (kind, *_) in recipes(frame).items()} == {"xz": "interaction", "xsq": "power"}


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


def test_a_product_or_a_power_held_in_two_units_reads_as_that_and_the_other_unit_as_its_multiple(wage1):
    pay, power = wage1.wage * wage1.exper, wage1.exper**2
    frame = pd.DataFrame({"cents": 100 * pay, "k": power / 1000, "wage": wage1.wage, "exper": wage1.exper})
    assert recipes(frame.assign(pay=pay, square=power)) == {
        "cents": ("rescale", ["pay"], {"factor": 100.0}),
        "k": ("rescale", ["square"], {"factor": 0.001}),
        "pay": ("interaction", ["wage", "exper"], {}),
        "square": ("power", ["exper"], {"power": 2}),
    }


@pytest.mark.parametrize("last", ["doubled", "x"])
def test_a_column_of_two_values_and_its_multiple_read_as_multiples_and_not_as_a_square(last):
    x = np.tile([0.0, 2.0, 2.0], 20)
    frame = pd.DataFrame({"x": x, "doubled": 2 * x})
    assert recipes(frame[["doubled", "x"] if last == "x" else ["x", "doubled"]]) == {
        "x": ("rescale", ["doubled"], {"factor": 0.5}),
        "doubled": ("rescale", ["x"], {"factor": 2.0}),
    }


def test_a_column_is_never_read_as_made_of_its_own_square():
    x, k = np.random.default_rng(2).uniform(1, 5, (2, 60))
    square = {"square": ("power", ["x"], {"power": 2}), "thousandths": ("rescale", ["square"], {"factor": 0.001})}
    forms = {"x": x, "square": x**2, "inverse": 1 / x, "thousandths": x**2 / 1000}
    assert recipes(pd.DataFrame(forms)) == square
    # The column's other unit is still read.
    units = {"x": ("rescale", ["cents"], {"factor": 0.01}), "cents": ("rescale", ["x"], {"factor": 100.0})}
    assert recipes(pd.DataFrame({**forms, "cents": 100 * x})) == square | units
    # x is also the square of its product with k, times v.
    forms = {"xk": x * k, "x": x, "k": k, "square": (x * k) ** 2, "v": x / (x * k) ** 2}
    assert recipes(pd.DataFrame(forms)) == {
        "xk": ("interaction", ["x", "k"], {}),
        "square": ("power", ["xk"], {"power": 2}),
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
    assert recipes(pd.DataFrame({"exper": wage1.exper, "late": late})).get("late") == ("power", ["exper"], {"power": 2})


def test_a_clean_filter_that_keeps_no_row_answers_zero_rows():
    meta = ask("loadDataset", {"name": "t.csv", "format": "csv"}, b"x,xsq\n1,1\n2,4\n3,9\n")["result"]
    nothing = {"id": "b1", "enabled": True, "kind": "filter", "params": {"column": "x", "op": ">", "value": 10}}
    built = ask(
        "applyPipeline", {"dataset": meta["hash"], "firstRow": 2, "csv": COMMAS, "clean": [nothing], "terms": []}
    )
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
    described = [column for column in column_meta(table) if "description" in column]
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
