"""The engine reads every file as reading_reference.py does: each value, type, note and refusal."""

import csv
import io
import json
import random
import subprocess
import sys
from datetime import date, timedelta

import numpy as np
import pandas as pd
import pytest
import reading_reference
from test_io import LONG, READINGS, TITLED, TWO_NAMES, XLS, dta, xlsx

from ceteris_engine import EngineError
from ceteris_engine import io as engine_io
from ceteris_engine.contracts import Table

# Cells for each rule: leading zeros, whole numbers around 2^53 and 2^64, decimals, words, blanks and what stands for
# missing, with the spaces, signs and quotes that hide them.
SMALL = ["0", "1", "2", "7", "12", "-0", "+3", " 5", "6 ", "-4"]
PADDED = ["007", "00", "01", "-012", "+00", " 07", "\t02", "0012 ", "01.5", "00.50", "08e2", "-00.0", "0" * 30 + "7"]
EDGES = ["9007199254740991", "9007199254740992", "-9007199254740993", "18446744073709551615", "9223372036854775807"]
EDGES += ["9223372036854775808", "18446744073709551616", "9" * 30, "-5"]
EDGES += ["-9223372036854775808", "-9223372036854775809", " 18446744073709551616"]
EDGES += ["18446744073709551617 ", "18446744073709551615 "]
HEX = ["7e400ab", "12e4567ab", "ab12", "7e3", "1" * 400 + "x", "-8E999z"]
DECIMALS = ["0.5", "-0.25", ".75", "5.", "1e5", "1E-3", "1e400", "0.1", "3.14159265358979", "-0.0", "0e0"]
WORDS = ["north", "unit 07", "070 x", "0x10", "08:30", "01/02/2020", "01-02-2020", "2020-01-05", "a,b", "a;07", "x\n07"]
WORDS += ['say "07"', "é 01", "1,200", "$5", "45%", "(5)", "inf", "nan", "0_1", "\u00a007", "TRUE", "\u0660\u0667"]
BLANKS = ["", "", " ", "NA", "None", ".", "-"]
TRUTHS = ["TRUE", "FALSE", "true", "False"]
KINDS = [SMALL, SMALL, PADDED, EDGES, HEX, DECIMALS, WORDS, BLANKS, TRUTHS]


def column(draw: random.Random, rows: int) -> list[str]:
    """Mostly one kind of cell, sometimes with another kind's among them, since one cell decides a column's type."""
    kind, other = draw.choice(KINDS), draw.choice(KINDS)
    values = [draw.choice(kind) for _ in range(rows)]
    for share, cells in ((0.15, [""]), (0.1, other)):
        if draw.random() < 0.4:
            values = [draw.choice(cells) if draw.random() < share else value for value in values]
    if draw.random() < 0.3:
        values[draw.randrange(rows)] = draw.choice(PADDED)
    return values


def worst_csv(seed: int) -> tuple[bytes, int | None, bytes]:
    """A file, its first data row, and the file for the plain rules: pandas refuses some whose lines end in a lone
    carriage return, so there they end in a line feed."""
    draw = random.Random(seed)
    rows, width = draw.choice([1, 2, 5, 40]), draw.randint(1, 7)
    columns = [column(draw, rows) for _ in range(width)]
    names = [draw.choice(["wage", "wage", "", "07", "x 01", f"c{i}"]) for i in range(width)]
    table = [names, *map(list, zip(*columns, strict=True))]
    first_row = draw.choice([None, None, 2, 3])
    if draw.random() < 0.3:
        table.insert(0, ["Table 01"] + [""] * (width - 1))
    if draw.random() < 0.2:
        table.insert(draw.randrange(len(table)), [""] * width)
    separator, end = draw.choice(",;\t|"), draw.choice(["\n", "\r\n", "\r"])
    quoting = draw.choice([csv.QUOTE_MINIMAL, csv.QUOTE_MINIMAL, csv.QUOTE_ALL])
    encoding = draw.choice(["utf-8", "utf-8", "utf-8-sig", "utf-16", "cp1252"])

    def written(end: str) -> bytes:
        text = io.StringIO(newline="")
        csv.writer(text, delimiter=separator, lineterminator=end, quoting=quoting).writerows(table)
        return text.getvalue().encode(encoding, "replace")

    return written(end), first_row, written("\n" if end == "\r" else end)


def worst_workbook(seed: int) -> tuple[bytes, int | None]:
    draw = random.Random(seed)
    rows = draw.choice([1, 2, 5, 40])
    kinds = [
        [1, 2, 0, -3, 10**15],
        [1.5, -0.0, 2.0, 1e20, 0.1],
        [2.0**63, -(2.0**63), 5],
        [True, False],
        [date(2020, 1, 5), date(2021, 2, 3)],
        [timedelta(hours=26, minutes=30), timedelta(minutes=5), timedelta(0)],
        ["5", "2.50", "-7", ".5", "3."],
        ["007", "01.5", "00"],
        ["TRUE", "false"],
        [*LONG, "9" * 30],
        ["north", "n/a", "1,5", " 5", "1e5"],
        [None],
    ]
    columns = []
    for _ in range(draw.randint(1, 7)):
        kind, other = draw.choice(kinds), draw.choice(kinds)
        mixed = draw.choice([0, 0, 0.1, 0.5])
        columns.append([draw.choice(other if draw.random() < mixed else kind) for _ in range(rows)])
    names = [draw.choice(["wage", None, 2019, 2.5, date(2020, 1, 5), f"c{i}"]) for i in range(len(columns))]
    return xlsx([names, *map(list, zip(*columns, strict=True))]), draw.choice([None, None, 2, 3])


def reading(reader, data: bytes, fmt: str, first_row: int | None):
    try:
        return reader.read_file(data, fmt, "f", first_row)
    except EngineError as error:
        return error.args


def assert_read_alike(data: bytes, fmt: str, first_row: int | None = None, plain_data: bytes | None = None) -> None:
    quick = reading(engine_io, data, fmt, first_row)
    plain = reading(reading_reference, plain_data or data, fmt, first_row)
    if not isinstance(plain, Table):
        assert not isinstance(quick, Table)
        assert quick == plain
        return
    # After text that starts as a number past every double, pandas gives short whole numbers with a space after one as
    # doubles, which hold them exactly.
    types = {
        name: "int64" for name in plain.frame if (plain.frame[name].dtype, quick.frame[name].dtype) == ("int64", "f8")
    }
    pd.testing.assert_frame_equal(quick.frame.astype(types), plain.frame, check_exact=True, check_freq=True)
    for name in plain.frame.select_dtypes("float"):
        assert (np.signbit(quick.frame[name]) == np.signbit(plain.frame[name])).all()
    assert (quick.reading, quick.descriptions) == (plain.reading, plain.descriptions)


SAMPLES = sorted(engine_io.SAMPLES.glob("*.csv"))
RAGGED = [
    b"a,b\r\n1,2\r3,4\r\n5,6\r\n7,8,9\r\n",
    b"a,b\n1,07\n2,3,4\n",
    b"a,b\n1,2,3\n",
    b"a,b\n07,2,\n1,3,\n",
    b"a,b\n07\n1,2\n",
    b"a,b\n07\n1\n",
    b"",
    b"a,b\n",
    b"\n \n",
]
# Quotes that open or close inside a cell, breaks and blank rows inside and beside one, and a NUL, which ends a cell.
QUOTED = [b'a,b\n"0"07,1\n2,3\n', b'a,b\n"\n07",1\n2,3\n', b'a,b\n"  007 " ,1\n2,3\n', b"a\n07\x00z\n5\n"]
QUOTED += [b'a,b\n"+"07,1\n2,3\n', b'a,b\n"0""7",1\n2,3\n', b'a,b\n1,"x\ny,07"\n2,z\n', b"a,b\n\n\n1,07\n\n\n2,3\n\n"]
# A leading zero each part of a number's writing can hide: blanks before it, quotes inside it, and an exponent.
QUOTED += [b'a\n"0"7\n5\n', b'a\n"-0"7\n5\n']
QUOTED += [
    b"a\n" + cell + b"\n5\n" for cell in (b"\x0c07", b"\x0b07", b'"01"2', b"08E2", b"08e+2", b'"08e"+2', b'"08e+"2')
]
# What stands for missing above numbers, and text above numbers that start past the first rows looked at.
QUOTED += [b"a\n NA \n1\n2\n", b"a,b\nusd,1\n" + b",1\n" * 150 + b"5,1\n"]
# The end of a file, and a leading zero 50,000 rows down, past the first piece the rules may read.
QUOTED += [b"a,b\n1,2\n3,07", b"a,b\n" + b"1,2\n" * 60_000 + b"3,07\n4,\n", b"a,b\nx 07,7\ny,8\n", b"a,b\n07,7\nx,8\n"]


@pytest.mark.parametrize(
    ("data", "fmt", "first_row"),
    [*READINGS, *((path.read_bytes(), "csv", None) for path in SAMPLES), (XLS.read_bytes(), "xls", None)]
    + [("\n".join(",".join(c or "" for c in row) for row in t).encode(), "csv", None) for t in (TITLED, TWO_NAMES)]
    + [(data, "csv", None) for data in (*RAGGED, *QUOTED)],
)
def test_every_fixture_is_read_by_the_plain_rules(data, fmt, first_row):
    assert_read_alike(data, fmt, first_row)


@pytest.mark.parametrize("seed", range(300))
def test_a_csv_of_every_rule_s_worst_cells_is_read_by_the_plain_rules(seed):
    data, first_row, plain_data = worst_csv(seed)
    assert_read_alike(data, "csv", first_row, plain_data)


@pytest.mark.parametrize("seed", range(150))
def test_a_workbook_of_every_rule_s_worst_cells_is_read_by_the_plain_rules(seed):
    data, first_row = worst_workbook(seed)
    assert_read_alike(data, "xlsx", first_row)


def test_a_dta_file_is_read_by_the_plain_rules():
    frame = pd.DataFrame(
        {"code": ["007", "1", ""], "pay": ["1,5", "NA", "2"], "n": [1.0, None, 2.0], "s": ["x", "", "y"]}
    )
    assert_read_alike(dta(frame, {"n": "A number"}), "dta")


# pandas' own parser takes memory without end on some of these, so a process apart reads them and ends itself if one
# takes 3 seconds.
BLANK_LINES = {
    "a,b\r1,2\r\r 5,6\r": [[1, 2], [5, 6]],
    "a,b\n1,2\n\r 5,6\n": [[1, 2], [5, 6]],
    "a,b\r1,2\r  \r 5,6\r": [[1, 2], [5, 6]],
    "a;b\r1;2\r\r\t5;6\r": [[1, 2], [5, 6]],
    "a|b\r1|2\r\r 5|6\r": [[1, 2], [5, 6]],
    "a,b\r\r 1,2\r5,6\r": [[1, 2], [5, 6]],
    'a,b\r"x\r\r y, z",2\r\r 5,6\r': [["x\r\r y, z", 2], [" 5", 6]],
    'a,b\r5" x,1\r\r 6",2\r': [['5" x', 1], [' 6"', 2]],
    'a,b\r1,"p\rq"\r"x\ry",2\n"z\rw",3\r': [["1", "p\rq"], ["x\ry", "2"], ["z\rw", "3"]],
    'a;b\r1;"p\rq"\r2;3\r': [[1, "p\rq"], [2, "3"]],
    'a,b\r"say ""x\r"" y",2\r\r 5"\r': [['say "x\r" y', 2], [' 5"', None]],
}
READ_EACH = """
import faulthandler, json, sys
from ceteris_engine import io
for text in json.loads(sys.argv[1]):
    for encoding in ("utf-8", "utf-16"):
        faulthandler.dump_traceback_later(3, exit=True)
        frame = io.read_file(text.encode(encoding), "csv").frame
        print(json.dumps([[None if cell != cell else cell for cell in row] for row in frame.to_numpy().tolist()]))
"""


def test_a_blank_line_above_a_row_that_starts_with_a_space_is_passed_over_whatever_ends_the_lines():
    child = subprocess.run(
        [sys.executable, "-c", READ_EACH, json.dumps(list(BLANK_LINES))], capture_output=True, text=True
    )
    read = [json.loads(line) for line in child.stdout.splitlines()]
    assert read == [rows for rows in BLANK_LINES.values() for _ in range(2)], child.stderr[:500]


# Tables written with each separator, the other three standing in names and values with quotes around them and without,
# and most of them then damaged: rows cut short, separators and blanks left at their ends, a line break in a name, and a
# short row of separators above the names.
# A generated file can make pandas take memory without end, so a process apart reads them and ends itself past 1.5 GB.
TABLES = r"""
import json, os, random, resource, sys, threading, time

from ceteris_engine import EngineError, io

PARTS = ["a", "wage", "Ann", "12", "3.5", "x y", "EUR", "\u00e9"]


def watch():
    while True:
        if resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * (1 if sys.platform == "darwin" else 1024) > 1.5e9:
            os._exit(9)
        time.sleep(0.02)


def cell(draw, separator, share, edges=True):
    others = [other for other in ",;\t|" if other != separator]
    text = draw.choice(PARTS)
    for _ in range(draw.choice([1, 1, 2]) if draw.random() < share else 0):
        text += draw.choice(["", "", " "]) + draw.choice(others) + draw.choice(PARTS)
    if edges and draw.random() < share / 5:
        text = draw.choice([draw.choice(others) + text, text + draw.choice(others)])
    if draw.random() < 0.08:
        text += draw.choice([separator, "\n", '"', separator + '"', '"' + draw.choice(others)]) + "z"
    return text


def written(draw, value, separator, quoted):
    if draw.random() < quoted or any(mark in value for mark in (separator, '"', "\n")):
        return '"' + value.replace('"', '""') + '"'
    return value


def damaged(draw, table, lines, separator, quoted):
    width, some, ends = len(table[0]), draw.choice([0.2, 0.6, 1]), draw.choice([0, 0, 0.3, 1])
    for i in range(1, len(table)):
        if draw.random() < some:
            table[i] = table[i][: draw.randint(1, width)]
            lines[i] = separator.join(written(draw, value, separator, quoted) for value in table[i])
        if draw.random() < ends:
            lines[i] += draw.choice([separator, separator + " ", separator + '""', separator * 2])
        elif draw.random() < ends:
            end = draw.choice(",;\t|".replace(separator, ""))
            table[i][-1] += end
            lines[i] += end
    # Where every row is cut before its first separator, nothing shows it.
    if all(len(row) == 1 for row in table[1:]):
        table[1].append("Ann")
        lines[1] = separator.join(written(draw, value, separator, quoted) for value in table[1])


def plain(value):
    return "" if value != value else str(value).strip().removesuffix(".0")


threading.Thread(target=watch, daemon=True).start()
counts = {"exact": 0, "refused": 0, "damaged": 0}
for seed in range(int(sys.argv[1])):
    draw = random.Random(seed)
    separator, width, rows = draw.choice(",;\t|"), draw.randint(1, 5), draw.randint(1, 6)
    share, quoted = draw.choice([0.1, 0.4, 1]), draw.choice([0, 0, 0.3, 1])
    names = []
    while len(names) < width:
        # A name of one column that holds another separator, over values that do, is that separator's table.
        name = cell(draw, separator, share) if width > 1 else "note"
        name = name.replace("a", "a\n", draw.random() < 0.1)
        names += [name] if name not in names else []
    table = [names, *([cell(draw, separator, share, width > 1) for _ in names] for _ in range(rows))]
    lines = [separator.join(written(draw, value, separator, quoted) for value in row) for row in table]
    if draw.random() < 0.2 and width > 1:
        lines = [lines[0], *(line + separator for line in lines[1:])]
    damage = width > 1 and draw.random() < 0.6
    if damage:
        damaged(draw, table, lines, separator, quoted)
    if draw.random() < 0.2:
        lines.insert(0, separator * draw.randint(1, max(width - 1, 1)) if damage else separator * (width - 1))
    text = draw.choice(["\n", "\r\n"]).join([*lines, ""])
    data = text.encode(draw.choice(["utf-8", "utf-8-sig", "utf-16", "cp1252"]))
    try:
        read = io.read_file(data, "csv")
    except EngineError:
        counts["refused"] += 1
        continue
    again = io.read_file(data, "csv", first_row=read.reading["firstRow"])
    found = [list(read.frame), *read.frame.to_numpy().tolist()]
    whole = [row + [""] * (width - len(row)) for row in table]
    exact = [[plain(value) for value in row] for row in found] == [[plain(value) for value in row] for row in whole]
    if not exact or not again.frame.equals(read.frame) or again.reading != read.reading:
        sys.exit(f"{seed}: {text!r} written as {table} is read as {found}")
    counts["exact"] += 1
    counts["damaged"] += damage
print(json.dumps(counts))
"""


def test_a_table_is_read_exactly_or_refused_whatever_separates_it_and_whatever_its_cells_hold():
    child = subprocess.run([sys.executable, "-c", TABLES, "2000"], capture_output=True, text=True, timeout=300)
    assert child.returncode == 0, (child.stderr or f"ended by itself with {child.returncode}")[-2000:]
    counts = json.loads(child.stdout)
    assert counts["exact"] > 1000
    assert counts["refused"] > 100
    assert counts["damaged"] > 200
