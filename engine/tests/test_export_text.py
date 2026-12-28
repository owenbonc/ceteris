"""Text from the project and its files is never code in an exported script (SPEC P2.4, Text from the project is never
code): both scripts parse to the same code whatever the project's text says."""

import ast
import contextlib
import random
import re
import struct
from collections.abc import Callable

import numpy as np
import pandas as pd
import pytest
from stata import Stata, StataError
from test_export import Fixture
from test_export_stata import block, check, commands, dummies, stored

from ceteris_engine import EngineError
from ceteris_engine.described import runs
from ceteris_engine.export import export_python
from ceteris_engine.export_stata import export_stata
from ceteris_engine.export_stata.load import stata_names
from ceteris_engine.export_stata.syntax import literal

AGE = {"outcome": "wage", "estimator": {"kind": "ols"}, "regressors": ["age"], "se": "HC1"}
MARK = 'display "X"'


def two_columns(age: str = "age") -> pd.DataFrame:
    rng = np.random.default_rng(1)
    return pd.DataFrame({"wage": rng.normal(10, 2, 300), age: rng.normal(40, 9, 300)})


def called(name: str) -> bytes:
    """A .dta file with a column of this name, which pandas would write as another."""
    held = "q" * len(name.encode())
    return stored(two_columns(held), version=118).replace(held.encode(), name.encode())


@pytest.mark.parametrize(
    "name",
    ["a) (b)\n" + MARK + "\n*", "a\r" + MARK, "a`x'", "a$S_DATE", "a b", 'a"', "a/*", "a) (b)", "a//", "a*", "a;b"],
)
def test_a_dta_column_name_stata_cant_have_leaves_its_files_runs_out_and_no_other(tmp_path, name):
    f = Fixture(tmp_path)
    hostile, plain = f.dataset("h.dta", "dta", called(name)), f.dataset("p.dta", "dta", stored(two_columns()))
    for data, focus in ((hostile, name), (plain, "age"), (hostile, name)):
        thread = f.thread(data, {"column": focus}, small_sample=False)
        f.run(thread, focus, AGE | {"regressors": [focus]})
    script = export_stata(f.project)
    assert MARK not in commands(script)
    assert not [line for line in commands(script) if line.startswith("rename (")]
    assert script.count("* This run isn't in the do-file: its file has a column called a") == 2
    assert script.count("\nuse ") == 1
    assert next(e for e in Stata(tmp_path).run(script).runs[2] if "coefs" in e)["n"] == 300


@pytest.mark.parametrize("name", ["if", "ceteris_age", "str5", "का", "e\u0301"])
def test_a_dta_column_name_that_is_letters_and_accents_is_renamed(tmp_path, name):
    f = Fixture(tmp_path)
    data = f.dataset("d.dta", "dta", called(name))
    f.run(f.thread(data, {"column": name}, small_sample=False), name, AGE | {"regressors": [name]})
    assert f"rename ({name}) (" in export_stata(f.project)


@pytest.mark.parametrize("name", ['a"b.csv', "a`b.csv", "a\n" + MARK + ".csv", "a\rb.csv"])
def test_a_file_name_that_would_end_or_start_a_string_in_stata_leaves_its_runs_out(tmp_path, name):
    f = Fixture(tmp_path)
    data = f.dataset(name, "csv", two_columns().to_csv(index=False).encode())
    f.run(f.thread(data, {"column": "age"}, small_sample=False), "age", AGE)
    script = export_stata(f.project)
    assert "import delimited" not in script and "local file" not in script
    assert "* This run isn't in the do-file: its file is called a" in script


def test_a_file_name_with_every_other_mark_loads(tmp_path):
    f = Fixture(tmp_path)
    name = "it's $S_DATE ' {*} (x), clear; display 1.csv"
    data = f.dataset(name, "csv", two_columns().to_csv(index=False).encode())
    f.run(f.thread(data, {"column": "age"}, small_sample=False), "age", AGE)
    check(f)


def test_a_mark_stata_could_read_in_a_string_is_written_by_its_code():
    assert literal("a\n\u202e$`") == '"a" + char(10) + uchar(8238) + char(36) + char(96)'
    assert literal("é\x85'\\/\"") == '"é" + uchar(133) + char(39) + char(92) + char(47) + char(34)'


class Watched(Stata):
    """Keeps each line as its macros leave it, which is what Stata reads as code."""

    def __init__(self, folder) -> None:
        super().__init__(folder)
        self.read: list[str] = []

    def expand(self, text: str, local: dict[str, str]) -> str:
        self.read.append(super().expand(text, local))
        return self.read[-1]


def carrying(data: bytes, column: str, place: int, form: str, characteristics: dict[str, str]) -> bytes:
    """A .dta file (118) whose column, at this place, has this display format and these characteristics."""
    written = b""
    for name, text in characteristics.items():
        held = column.encode().ljust(129, b"\0") + name.encode().ljust(129, b"\0") + text.encode() + b"\0"
        written += b"<ch>" + struct.pack("<I", len(held)) + held + b"</ch>"
    at = data.index(b"<map>") + len(b"<map>")
    # What follows the characteristics starts that much later.
    places = [start + len(written) * (i > 8) for i, start in enumerate(struct.unpack_from("<14q", data, at))]
    data = data[:at] + struct.pack("<14q", *places) + data[at + 14 * 8 :]
    at = data.index(b"<formats>") + len(b"<formats>") + 57 * place
    data = data[:at] + form.encode().ljust(57, b"\0") + data[at + 57 :]
    return data.replace(b"<characteristics>", b"<characteristics>" + written)


@pytest.mark.parametrize(("groups", "missing"), [([0, 1, 2], [7, "inf"]), (["a", "b", "c"], ["7"])])
def test_the_formats_labels_and_characteristics_a_dta_file_carries_never_reach_a_line(tmp_path, groups, missing):
    """Stata puts their text in the line that asks for them, where a quotation mark ends the string around it."""
    hostile = f'any" | "{MARK}'
    data = stored(two_columns().assign(group=np.resize(groups, 300)), version=118, variable_labels={"group": hostile})
    carried = {"ceteris_unsure": hostile, "ceteris_stored": hostile}
    f = Fixture(tmp_path)
    kept = f.dataset("d.dta", "dta", carrying(data, "group", 2, hostile, carried))
    clean = [
        block("filter", column="group", op="!=", value=groups[2]),
        block("filter", column="group", op="!=", value=missing[0]),
        block("markMissing", columns=["group"], values=missing),
        block("dropMissing", columns=["group"]),
    ]
    terms = [dummies(["group"], groups[:1], one=groups[1:2])]
    f.run(f.thread(kept, {"column": "age"}, small_sample=False), "age", AGE, clean=clean, terms=terms)
    stata = Watched(tmp_path)
    # The small Stata can't read a line the text has reached.
    with contextlib.suppress(AssertionError):
        stata.run(export_stata(f.project))
    assert not [line for line in stata.read if MARK in line]
    assert not any(stata.frames["dataset_1"].titles.values())
    assert next(e for e in stata.runs[1] if "coefs" in e)["n"] == 200


def test_text_that_pandas_reads_a_number_at_the_start_of_never_reaches_a_line(tmp_path):
    """pandas reads such text to its first NUL, which a long string in a .dta file can hold."""
    hostile = f'1e5\0" | "{MARK}" == "{MARK}'
    frame = two_columns().assign(group=np.resize([hostile, "b", "c"], 300))
    f = Fixture(tmp_path)
    data = f.dataset("d.dta", "dta", stored(frame, version=118, convert_strl=["group"]))
    clean = [block("filter", column="group", op="!=", value="c")]
    terms = [dummies(["group"], ["b"], one=[hostile])]
    model = AGE | {"regressors": ["age", "one"]}
    f.run(f.thread(data, {"column": "age"}, small_sample=False), "age", model, clean=clean, terms=terms)
    stata = Watched(tmp_path)
    # The small Stata can't read a line the text has reached.
    with contextlib.suppress(AssertionError):
        stata.run(export_stata(f.project))
    assert not [line for line in stata.read if MARK in line]
    check(f)


@pytest.mark.parametrize("form", ["%td", "%-td", "%d", "%-d", "%tcHH:MM"])
def test_a_dta_files_dates_still_stop_a_step_that_marks_a_number_in_them(tmp_path, form):
    f = Fixture(tmp_path)
    data = stored(two_columns().assign(day=np.resize([1.0, 2.0, 3.0], 300)), version=118)
    kept = f.dataset("d.dta", "dta", carrying(data, "day", 2, "%9.0g", {}))
    clean = [block("markMissing", columns=["day"], values=[7])]
    f.run(f.thread(kept, {"column": "age"}, small_sample=False), "age", AGE, clean=clean)
    script = export_stata(f.project)
    Stata(tmp_path).run(script)
    path = next((tmp_path / "data").glob("*/d.dta"))
    path.write_bytes(carrying(data, "day", 2, form, {}))
    with pytest.raises(StataError, match="assertion is false"):
        Stata(tmp_path).run(script)


def refusal(export: Callable[[dict], str], project: dict) -> str | None:
    try:
        export(project)
    except EngineError as error:
        return str(error)
    return None


@pytest.mark.parametrize("export", [export_python, export_stata])
def test_a_recipe_that_names_a_column_the_file_lacks_is_refused_in_words(tmp_path, export):
    """Only a project file edited by hand holds one: Data offers a power or a product the file's own columns alone."""
    f = Fixture(tmp_path)
    data = f.dataset("x.csv", "csv", two_columns().assign(both=1.5).to_csv(index=False).encode())
    model = AGE | {"regressors": ["age", "both"]}
    f.run(f.thread(data, {"column": "age"}, small_sample=False), "age", model | {"regressors": ["age"]})
    run = f.project["runs"][0]
    run["spec"] = model
    run["columnRecipes"] = {"both": {"kind": "interaction", "inputs": ["age", "gone"], "params": {}}}
    assert refusal(export, f.project) == "The recipe of both names gone, which the data has no variable called."


@pytest.mark.parametrize("export", [export_python, export_stata])
def test_an_effect_read_at_the_mean_of_a_dummy_or_a_renamed_column_exports(tmp_path, export):
    f = Fixture(tmp_path)
    frame = two_columns().assign(side=np.resize(["east", "west"], 300), size=np.arange(300) % 7)
    data = f.dataset("x.csv", "csv", frame.to_csv(index=False).encode())
    clean = [block("rename", **{"from": "size", "to": "scale"})]
    terms = [dummies(["side"], ["west"], east=["east"])]
    for other in ("east", "scale"):
        name = f"age {other}"
        terms.append({"id": name, "name": name, "kind": "interaction", "inputs": ["age", other], "params": {}})
    model = AGE | {"regressors": ["age", "age east", "age scale"]}
    f.run(f.thread(data, {"column": "age"}, small_sample=False), "age", model, clean=clean, terms=terms)
    assert refusal(export, f.project) is None


@pytest.mark.parametrize("export", [export_python, export_stata])
def test_a_log_of_a_variable_the_file_doesnt_hold_exports(tmp_path, export):
    """Data takes any name for what a column is the log of (5.1)."""
    f = Fixture(tmp_path)
    data = f.dataset("x.csv", "csv", two_columns("lage").to_csv(index=False).encode())
    column = f.project["datasets"][0]["meta"]["columns"][1]
    column |= {"kind": "log", "recipe": {"kind": "log", "inputs": ["age"], "params": {}}}
    f.run(f.thread(data, {"column": "lage"}, small_sample=False), "lage", AGE | {"regressors": ["lage"]})
    assert "lage" in export(f.project)


# What could end a comment, a string or a line in either script, name a macro or a placeholder, or hide code.
PIECES = [
    "\n", "\r", "\v", "\f", "\0", "\x85", "\u2028", "\u202e", "\ud800", "\t", " ",
    '"', "'", "`", "$", "\\", '`"', "\"'", "'''", '"""', "/*", "*/", "//", "///", "*", "#", ";",
    "{", "}", "(", ")", "[", ",", "=", "@", "@end", "$title", "%", f"\n{MARK}\n", "`=1'", "`x'", "$S_DATE", "${x}",
    "é", "\u0301", "x", "1", 'print("X")', "coding: utf-7", "+AAo-",
]  # fmt: skip
# Another end of a line, an order of reading that shows code as text, or half a character, which no file can hold.
NEVER_RAW = re.compile("[\x00-\x09\x0b-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069\ud800-\udfff]")
ATOM = r'(?:"[^"\n]*"|u?char\(\d+\))'


def every_text(text: Callable[[str], str], fmt: str) -> dict:
    """A project with every kind of step, term, model and test, whose every text is what text makes of its label."""
    names = ["y", "x", "z", "w", "unit", "year", "firm", "kind", "copy", "level"]
    # A .dta file's own names are tested above, and a file's name never holds a path.
    column = (lambda name: name) if fmt == "dta" else text
    y, x, z, w, unit, year, firm, kind, copy, level = map(column, names)
    file = re.sub(r'["`\r\n/\\]', "-", text("file")) + f".{fmt}"
    csv = {"separator": ",", "encoding": "utf-8-sig"} if fmt == "csv" else None
    meta = {"name": file, "format": fmt, "hash": "0" * 64, "rows": 90, "columns": []}
    meta["columns"] = [{"name": column(name), "kind": "text" if name == "kind" else "numeric"} for name in names]
    renamed = [{"column": x, "was": text("was")}]
    meta["reading"] = {"csv": csv, "firstRow": None if fmt == "dta" else 4, "renamed": renamed}
    marks = {"decimal": ",", "thousands": ".", "currency": True, "percent": True}
    clean = [
        block("readNumber", columns=[w], **marks),
        block("markMissing", columns=[kind, z], values=[text("none"), -9]),
        block("filter", column=kind, op="!=", value=text("other")),
        block("filter", column=year, op=">=", value=1980),
        block("dropMissing", columns=[kind]),
        block("dropDuplicates"),
        block("rename", **{"from": z, "to": text("zed")}),
    ]
    z = text("zed")
    terms = [
        {"name": text("logged"), "kind": "log", "inputs": [y], "params": {"dropNonPositive": True}},
        {"name": text("square"), "kind": "power", "inputs": [x], "params": {"power": 2}},
        {"name": text("product"), "kind": "interaction", "inputs": [x, w], "params": {}},
        {"name": text("scaled"), "kind": "rescale", "inputs": [z], "params": {"factor": 0.5}},
        dummies([kind], [text("base")], **{text("dummy"): [text("one")]}),
    ]
    terms = [{**term, "id": text(f"term {i}")} for i, term in enumerate(terms)]
    logged, square, product, scaled = (term["name"] for term in terms[:4])
    model = {"outcome": logged, "regressors": [x, square, product, scaled, text("dummy")], "excludeRows": [3]}
    recipes = {level: {"kind": "log", "inputs": [text("absent")], "params": {}}}
    recipes[copy] = {"kind": "rescale", "inputs": [w], "params": {"factor": 2}}

    def sum_of(*of: str) -> dict:
        return {"combination": [{"term": term, "weight": 0.5} for term in of], "value": 1}

    smaller = {"runId": text("run 0"), "spec": model | {"regressors": [x]}}
    tests = [{"kind": "reset"}, {"kind": "breuschPagan"}, {"kind": "white"}, {"kind": "jarqueBera"}]
    tests += [{"kind": "joint", "terms": [x, square]}, {"kind": "linear", **sum_of(x, scaled), "direction": "+"}]
    tests += [{"kind": "restrictions", "restrictions": [sum_of(x), sum_of(scaled, "const")]}]
    tests += [{"kind": "nested", "against": smaller}]
    ols, iv = {"kind": "ols"}, {"kind": "2sls", "endogenous": x, "instruments": [w, copy]}
    asked = [
        (model | {"estimator": ols, "se": "HC1"}, tests),
        (model | {"estimator": ols, "se": "cluster", "clusterBy": firm}, tests),
        (model | {"estimator": ols, "se": "classical", "regressors": [x, copy, level]}, []),
        (model | {"estimator": iv, "se": "cluster", "clusterBy": firm}, [{"kind": "overid"}, {"kind": "endogeneity"}]),
    ]
    for estimator, se in (("fe", {"se": "classical"}), ("re", {"se": "cluster", "clusterBy": firm})):
        panel = model | {"estimator": {"kind": estimator, "unit": unit}, **se}
        asked.append((panel, [*tests, {"kind": "hausman", "time": year}]))
    made = [
        {
            "id": text(f"run {i}"),
            "threadId": "t",
            "spec": spec,
            "pipelineHash": "p",
            "recipeHash": "r",
            "panel": {"unit": unit, "time": year},
            "columnRecipes": recipes,
            "tests": tests,
            "note": text("note"),
            "lookedAt": "2026-01-01T00:00:00Z",
        }
        for i, (spec, tests) in enumerate(asked)
    ]
    estimand = {"text": text("question"), "focus": {"column": column("x")}}
    return {
        "name": text("project"),
        "datasets": [{"meta": meta}],
        "threads": [{"id": "t", "dataset": meta["hash"], "smallSample": True, "estimand": estimand}],
        "pipelines": {"p": clean},
        "recipes": {"r": terms},
        "runs": made,
    }


def plain(label: str) -> str:
    """A text that no name in Stata can be, as a hostile one never is, and that holds nothing else."""
    return f"{label} é"


def hostile(seed: int) -> Callable[[str], str]:
    def text(label: str) -> str:
        # The same label is the same text, whatever was asked before it.
        chosen = random.Random(f"{seed} {label}")
        return f"{label} " + "".join(PIECES if seed == 0 else chosen.choices(PIECES, k=chosen.randint(1, 9)))

    return text


def python_code(project: dict) -> tuple[str, set[str]]:
    """The code of analysis.py with each string in it blank, and those strings."""
    script, strings = export_python(project), set()
    assert not NEVER_RAW.search(script)
    tree = ast.parse(script.encode())
    for node in ast.walk(tree):
        if isinstance(node, ast.Constant) and isinstance(node.value, str):
            strings.add(node.value)
            node.value = ""
    return ast.dump(tree), strings


def stata_code(project: dict) -> tuple[list[str], set[str]]:
    """The lines of analysis.do that aren't comments, with each string in them blank and each column by its place, and
    those strings."""
    script, strings = export_stata(project), set()
    assert not NEVER_RAW.search(script)

    def blank(found: re.Match) -> str:
        atoms = re.findall(ATOM, found[0])
        strings.add("".join(a[1:-1] if a[0] == '"' else chr(int(re.search(r"\d+", a)[0])) for a in atoms))
        return '""'

    names = stata_names(runs(project), project["datasets"][0]["meta"])
    places = {name: f"column{i}" for i, name in enumerate(names.values())}
    own = script.index("\n* Dataset 1: ")
    for line in script.splitlines():
        # What Stata reads in a comment: a macro, and what starts or ends another or carries it on.
        assert not line.startswith("* ") or not re.search(r"`|\$\S|/[/*]|\*/", line) or line in script[:own], line
    code = [line for line in script.splitlines() if not line.lstrip().startswith("*")]
    code = [re.sub(rf"{ATOM}(?: \+ {ATOM})*", blank, line) for line in code]
    return [re.sub(r"[^\W\d]\w*", lambda found: places.get(found[0], found[0]), line) for line in code], strings


@pytest.mark.parametrize("fmt", ["csv", "xlsx", "dta"])
@pytest.mark.parametrize(("export", "code"), [(export_python, python_code), (export_stata, stata_code)])
def test_both_scripts_are_the_same_code_whatever_the_projects_text_says(export, code, fmt):
    wanted, _ = code(every_text(plain, fmt))
    for seed in range(25):
        text = hostile(seed)
        found, strings = code(every_text(text, fmt))
        assert found == wanted, seed
        assert {text("other"), text("one")} <= strings, seed
