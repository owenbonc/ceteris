"""The Stata do-file (P2-24). CI has no Stata, so each line is checked against the command the manual gives for it, and
the whole file runs in a small Stata (stata.py), which must give the engine's numbers for every run."""

import re
import zipfile
from io import BytesIO

import numpy as np
import pandas as pd
import pytest
from regression.reference import EXAMPLE_76
from stata import Stata, StataError
from test_export import CLEAN, DIAGNOSTICS, MARRIAGE, MODEL, TERMS, Fixture, synthetic
from test_io import XLS, xlsx

from ceteris_engine import EngineError
from ceteris_engine.clean import apply_pipeline
from ceteris_engine.export_stata import _TERMS, _as_stored, _Data, _letters, _text, export_stata
from ceteris_engine.io import read_file
from ceteris_engine.terms import build_terms

ALL_SE = ("classical", "HC0", "HC1", "HC2", "HC3", "cluster")
OPTION = {
    "classical": "",
    "HC0": ", vce(robust)",
    "HC1": ", vce(robust)",
    "HC2": ", vce(hc2)",
    "HC3": ", vce(hc3)",
    "cluster": ", vce(cluster firm)",
}
# Every command the do-file may use. Each is in Stata 17's base installation ([D], [R], [P]).
STATA_17 = {
    "assert", "bysort", "capture", "char", "clear", "confirm", "count", "decode", "display", "drop", "duplicates",
    "else", "end", "ereturn", "estat", "estimates", "exit", "foreach", "frame", "frlink", "generate", "if", "import",
    "keep", "lincom", "local", "matrix", "predict", "program", "quietly", "recast", "regress", "rename", "replace",
    "scalar", "set", "sort", "syntax", "tempname", "test", "use", "version",
}  # fmt: skip
FUNCTIONS = {
    "missing", "inlist", "cond", "real", "ln", "abs", "ttail", "t", "strtrim", "strlower", "strpos", "strofreal",
    "ustrregexm", "ustrinvalidcnt", "fileread", "frval", "char", "uchar", "substr", "ustrfrom", "float", "r", "e",
    "c",
}  # fmt: skip


def block(kind: str, **params) -> dict:
    return {"id": kind, "enabled": True, "kind": kind, "params": params}


def dummies(inputs: list[str], base: list, **groups: list) -> dict:
    made = [{"id": name, "name": name, "values": values} for name, values in groups.items()]
    return {"id": "d", "name": "set", "kind": "dummies", "inputs": inputs, "params": {"dummies": made, "base": base}}


def commands(script: str) -> list[str]:
    """The script's lines without comments and indents, a continued line as one."""
    joined = re.sub(r"///\n\s*", "", script).splitlines()
    return [line.strip() for line in joined if line.strip() and not line.startswith("*")]


def body(script: str, run: int) -> list[str]:
    """One run's commands: from its heading to the next run's or dataset's."""
    part = script.split(f"\n* Run {run}: ")[1]
    return commands("*" + re.split(r"\n\* (?:Run|Dataset) \d+: ", part)[0])


def only_stata_17(script: str) -> None:
    programs = set(re.findall(r"^program (\w+)", script, re.M))
    assert programs == {"ceteris_numbers", "ceteris_booleans", "ceteris_complete", "ceteris_hc0"}
    for line in commands(script):
        words = line.removeprefix("quietly ").removeprefix("capture ")
        if line != "}":
            assert words.split()[0].rstrip(":") in STATA_17 | programs, line
        code = re.sub(r'"[^"]*"', '""', line)
        called = set(re.findall(r"([a-z_0-9]+)\(", re.sub(r", (vce|delimiters|frame|cellrange).*", "", code)))
        assert called <= FUNCTIONS | {"iid", "generate"}, line


def one_run(tmp_path, frame: pd.DataFrame, spec: dict, *, clean=(), terms=(), tests=(), small=False, name="x.csv"):
    f = Fixture(tmp_path)
    data = f.dataset(name, "csv", frame.to_csv(index=False).encode())
    focus = spec["regressors"][0]
    f.run(f.thread(data, {"column": focus}, small_sample=small), focus, spec, clean=clean, terms=terms, tests=tests)
    return f


def check(f: Fixture) -> tuple[str, Stata]:
    """Runs the do-file and holds each number it prints to the engine's, to a relative 1e-6 (P2-25)."""
    script = export_stata(f.project)
    only_stata_17(script)
    stata = Stata(f.folder).run(script)
    assert list(stata.runs) == list(range(1, len(f.project["runs"]) + 1))
    for number, run in enumerate(f.project["runs"], 1):
        expected, printed = f.expected[run["id"]], stata.runs[number]
        result, names = expected["result"], [run["spec"]["outcome"], *run["spec"]["regressors"]]
        # The classical refits behind Breusch-Pagan and White are the ones on e(sample).
        tables = [e for e in printed if "coefs" in e and not e.get("regress", "").endswith("if e(sample)")]
        if run["spec"]["se"] == "HC0":
            tables = tables[1:]
        columns = ["hc3"] if "hc3" in result["coefs"][0] and run["spec"]["se"] != "HC3" else []
        assert len(tables) == 1 + len(columns), run["id"]
        for table, column in zip(tables, [None, *columns], strict=True):
            assert table["n"] == result["n"]
            assert len(table["coefs"]) == len(names)
            # Stata puts the intercept last and the app first.
            found = [*list(table["coefs"].values())[-1:], *list(table["coefs"].values())[:-1]]
            for coef, (b, se, t, p, low, high) in zip(result["coefs"], found, strict=True):
                there = coef if column is None else coef[column]
                want = [coef["estimate"], there["se"], there["t"], there["p"], *there["ci"]]
                assert [b, se, t, p, low, high] == pytest.approx(want, rel=1e-6, abs=1e-12), coef["term"]
        hypotheses = [t for t in expected["tests"] if t["test"] in {"joint", "linear", "restrictions", "nested"}]
        for column in [None, *columns]:
            for test in hypotheses:
                there = test if column is None else test[column]
                entry = next(e for e in printed if "test" in e or "display" in e)
                printed = printed[printed.index(entry) + 1 :]
                if test["test"] == "linear":
                    assert entry["display"] == pytest.approx([there["statistic"], there["p"]], rel=1e-6)
                    if "oneSidedP" in there:
                        assert printed.pop(0)["display"] == pytest.approx([there["oneSidedP"]], rel=1e-6)
                else:
                    assert entry["df"] == test["df"][0]
                    assert [entry["test"], entry["p"]] == pytest.approx([there["statistic"], there["p"]], rel=1e-6)
        scores = [e for e in stata.runs[number] if "hettest" in e]
        wanted = [t for t in expected["tests"] if t["test"] in {"breuschPagan", "white"}]
        for entry, test in zip(scores, wanted, strict=True):
            assert [entry["hettest"], entry["df"]] == pytest.approx([test["statistic"], *test["df"]], rel=1e-6)
            assert entry["p"] == pytest.approx(test["p"], rel=1e-6)
    return script, stata


@pytest.fixture
def everything(tmp_path) -> Fixture:
    """Every Clean block, recipe, SE type and test on one dataset, under 250 rows so HC3 stands beside each run."""
    f = Fixture(tmp_path)
    data = f.dataset("synthetic.csv", "csv", synthetic().to_csv(index=False).encode())
    thread = f.thread(data, {"column": "tenure"}, small_sample=True)
    model = {"outcome": "lwage", "regressors": MODEL}
    smaller = f.run(thread, "years", model | {"regressors": MODEL[:6], "se": "HC1"}, clean=CLEAN, terms=TERMS)
    against = {key: smaller[key] for key in ("spec", "pipelineHash", "recipeHash")} | {"runId": smaller["id"]}
    tests = [
        *DIAGNOSTICS,
        {"kind": "joint", "terms": ["age2", "age3"]},
        {"kind": "linear", "combination": [{"term": "years", "weight": 1}], "value": 0, "direction": "+"},
        {
            "kind": "linear",
            "combination": [{"term": "south", "weight": 2}, {"term": "west", "weight": -0.5}],
            "value": 0.05,
            "direction": "-",
        },
        {
            "kind": "restrictions",
            "restrictions": [
                {"combination": [{"term": "south", "weight": 1}, {"term": "west", "weight": -1}], "value": 0},
                {"combination": [{"term": "years", "weight": 1}], "value": -0.1},
            ],
        },
        {"kind": "nested", "against": against},
    ]
    for se in ALL_SE:
        spec = model | {"se": se} | ({"clusterBy": "firm"} if se == "cluster" else {})
        f.run(thread, "years", spec, clean=CLEAN, terms=TERMS, tests=tests, note="all\nterms")
    f.run(thread, "years", model | {"se": "HC1", "excludeRows": [3, 10, 50]}, clean=CLEAN, terms=TERMS, tests=tests)
    # A run on the dataset's earlier pipeline: its own snapshot, not the latest one.
    earlier = {"outcome": "lwage", "regressors": ["tenure", "age"], "se": "HC1"}
    f.run(thread, "tenure", earlier, clean=CLEAN[:4], terms=TERMS[:1])
    return f


def test_every_block_recipe_se_type_and_test_gives_the_engines_numbers(everything):
    check(everything)


def test_wage1_gives_the_engines_numbers_with_dummies_for_combinations(tmp_path):
    f = Fixture(tmp_path)
    thread = f.thread(f.sample("wage1"), {"term": "marriage", "dummy": "mf"}, small_sample=False)
    for se in ALL_SE[:-1]:
        spec = {"outcome": "lwage", "regressors": EXAMPLE_76, "se": se}
        f.run(thread, "marrfem", spec, terms=[MARRIAGE], tests=DIAGNOSTICS)
    script, _ = check(f)
    assert 'local file = "data/" + "' + f.project["datasets"][0]["meta"]["hash"] + '" + "/" + "wage1.csv"' in script
    assert commands(script).count("frame copy dataset_1 work, replace") == 1  # one frame for the five runs
    assert "* Dummies from female, married; the base group, left out, is 0, 0." in script
    for name, female, married in (("marrmale", 0, 1), ("marrfem", 1, 1), ("singfem", 1, 0)):
        line = f"generate double {name} = (female == {female} & married == {married}) if !missing(female, married)"
        assert line in commands(script)


def test_a_csv_loads_as_text_by_position_and_stops_on_another_shape(everything):
    lines = commands(export_stata(everything.project))
    start = lines.index("frame create dataset_1")
    assert lines[start + 1] == "frame change dataset_1"
    assert lines[start + 3 : start + 11] == [
        'local encoding = cond(ustrinvalidcnt(fileread(`"`macval(file)\'"\')) == 0, "UTF-8", "windows-1252")',
        'import delimited using `"`macval(file)\'"\', delimiters(",") varnames(nonames) stringcols(_all) '
        'bindquotes(strict) maxquotedrows(unlimited) encoding("`encoding\'") clear',
        "drop in 1",
        "assert _N == 236 & c(k) == 9",
        "rename (v1 v2 v3 v4 v5 v6 v7 v8 v9) (wage age tenure hours score sales region union firm)",
        "ceteris_booleans _all",
        "ceteris_numbers _all",
        "generate long ceteris_row = _n",
    ]
    assert lines[:3] == ["version 17", "clear all", "set varabbrev off"]


def test_each_clean_block_and_recipe_is_its_stata_command_in_order(everything):
    lines = body(export_stata(everything.project), 1)
    assert lines[: lines.index("ceteris_complete") + 1] == [
        "frame change dataset_1",
        "frame copy dataset_1 work, replace",
        "frame change work",
        "replace score = . if score == -99 & !missing(score)",
        "capture confirm string variable sales",
        "if _rc == 0 {",
        'replace sales = "" if sales == "n" + char(47) + "a" & !missing(sales)',
        "ceteris_numbers sales",
        "}",
        "drop if missing(score)",
        "keep if age >= 18 & !missing(age)",
        'keep if region != "east" & !missing(region)',
        "duplicates drop wage age tenure hours score sales region union firm, force",
        "sort ceteris_row",
        "rename tenure years",
        "generate double lwage = ln(wage) if wage > 0 & !missing(wage)",
        "generate double lhours = ln(hours) if hours > 0 & !missing(hours)",
        "generate double age2 = age^2",
        "generate double age3 = age^3",
        "generate double union_years = union * years",
        "generate double sales_k = sales * 0.001",
        'generate double south = (region == "south") if !missing(region)',
        'generate double west = (region == "west") if !missing(region)',
        "regress lwage years union union_years age age2 age3, vce(robust)",
        "ceteris_complete",
    ]


def test_each_se_type_is_its_stata_option_and_hc3_follows_in_a_small_sample(everything):
    script, model = export_stata(everything.project), f"lwage {' '.join(MODEL)}"
    for number, se in enumerate(ALL_SE, 2):
        lines = body(script, number)
        fits = [line for line in lines if "regress " in line and "e(sample)" not in line]
        beside = [f"regress {model}, vce(hc3)"] if se not in {"HC3", "cluster"} else []
        assert fits == [f"{'quietly ' if se == 'HC0' else ''}regress {model}{OPTION[se]}", *beside]
        assert lines.count("ceteris_hc0") == (se == "HC0")
        tests = [line for line in lines if line.startswith(("test ", "lincom "))]
        assert tests == [
            "test age2 age3",
            "lincom 1*_b[years]",
            "lincom 2*_b[south] - 0.5*_b[west]",
            "test (1*_b[south] - 1*_b[west] = 0) (1*_b[years] = -0.1)",
            "test lhours score sales_k south west",
        ] * (1 + len(beside))
        assert [line for line in lines if line.startswith("estat")] == [
            "estat hettest, rhs iid",
            "estat hettest ceteris_fitted ceteris_fitted2, iid",
        ]
    assert script.count("* RESET isn't here") == script.count("* Jarque-Bera isn't here") == 7
    assert "ovtest\n" not in script and "sktest\n" not in script


def test_a_test_after_breusch_pagan_uses_the_runs_own_covariance_and_const_is_statas_cons(tmp_path):
    tests = [
        {"kind": "breuschPagan"},
        {"kind": "joint", "terms": ["age", "const"]},
        {"kind": "linear", "combination": [{"term": "const", "weight": 1}, {"term": "age", "weight": 40}], "value": 10},
    ]
    f = one_run(tmp_path, synthetic(), {"outcome": "wage", "regressors": ["age"], "se": "HC1"}, tests=tests)
    lines = commands(check(f)[0])
    assert "test age _cons" in lines and "lincom 1*_b[_cons] + 40*_b[age]" in lines


def test_a_test_with_more_restrictions_than_clusters_allow_is_said_to_have_no_f(tmp_path):
    frame = synthetic()
    frame["town"] = np.arange(len(frame)) % 4
    terms = ["age", "tenure", "firm"]
    spec = {"outcome": "wage", "regressors": terms, "se": "cluster", "clusterBy": "town"}
    f = one_run(tmp_path, frame, spec, tests=[{"kind": "joint", "terms": [*terms, "const"]}])
    assert "unavailable" in f.expected[f.project["runs"][0]["id"]]["tests"][0]
    printed = Stata(f.folder).run(export_stata(f.project)).runs[1]
    assert "Stata dropped a restriction" in printed[-1]["error"]


def test_a_large_sample_run_has_no_hc3_beside_it(tmp_path):
    f = one_run(tmp_path, synthetic(), {"outcome": "wage", "regressors": ["age"], "se": "HC1"})
    assert "vce(hc3)" not in check(f)[0]


def test_rows_left_out_are_the_apps_rows_counted_from_one(everything):
    script, stata = check(everything)
    lines = body(script, 8)
    start = lines.index("generate byte ceteris_kept = 1")
    assert lines[start + 1] == "replace ceteris_kept = 0 if inlist(ceteris_row, 4, 11, 51)"
    assert lines[start + 2] == f"regress lwage {' '.join(MODEL)} if ceteris_kept == 1, vce(robust)"
    assert lines[-1] == "drop ceteris_kept"
    assert set(stata.used[3].ceteris_row) - set(stata.used[8].ceteris_row) == {4, 11, 51} & set(
        stata.used[3].ceteris_row
    )


def test_many_rows_left_out_stay_within_statas_limit_on_numbers(tmp_path):
    spec = {"outcome": "wage", "regressors": ["age"], "se": "HC1", "excludeRows": list(range(450))}
    f = one_run(tmp_path, pd.concat([synthetic()] * 3), spec)
    script, stata = check(f)
    lists = re.findall(r"inlist\(ceteris_row, (.*)\)", script)
    assert [len(rows.split(", ")) for rows in lists] == [200, 200, 50]
    assert stata.used[1].ceteris_row.min() == 451


def test_every_variable_a_command_names_was_made_earlier(everything):
    """The small Stata refuses a name no earlier line made, as this shows by leaving out each line that makes one."""
    script = export_stata(everything.project)
    made = [line for line in body(script, 1) if line.startswith(("generate", "rename"))]
    assert len(made) == 9
    for line in made:
        with pytest.raises((AssertionError, KeyError)):
            Stata(everything.folder).run(script.replace(f"\n{line}\n", "\n"))


def test_the_frame_and_sample_are_the_engines_row_by_row(everything):
    """Not only the estimates: every column of the frame a run uses, on the same rows."""
    _, stata = check(everything)
    loaded = read_file(synthetic().to_csv(index=False).encode(), "csv").frame
    built, _ = build_terms(apply_pipeline(loaded, CLEAN)[0], TERMS)
    used = stata.used[2].set_index("ceteris_row")
    sample = built.dropna(subset=["lwage", *MODEL])
    assert [row - 1 for row in used.index] == sample.index.tolist()
    for name in built.columns:
        mine, theirs = used[name], sample[name]
        if pd.api.types.is_numeric_dtype(theirs):
            assert mine.to_numpy() == pytest.approx(theirs.to_numpy(dtype=float), rel=1e-15, nan_ok=True), name
        else:
            assert mine.tolist() == theirs.fillna("").tolist(), name


# Each recipe on a small table with a missing value, against numbers worked out by hand.
X, G, TWO = [4.0, 0.0, np.nan, -2.0], ["a", "b", "", "c"], [1.0, 1.0, 0.0, np.nan]
NO = np.nan
ARITHMETIC = [
    ({"kind": "log", "inputs": ["x"], "params": {"dropNonPositive": True}}, [np.log(4), NO, NO, NO]),
    ({"kind": "power", "inputs": ["x"], "params": {"power": 2}}, [16, 0, NO, 4]),
    ({"kind": "power", "inputs": ["x"], "params": {"power": 3}}, [64, 0, NO, -8]),
    ({"kind": "interaction", "inputs": ["x", "two"], "params": {}}, [4, 0, NO, NO]),
    ({"kind": "rescale", "inputs": ["x"], "params": {"factor": -0.25}}, [-1, 0, NO, 0.5]),
    (dummies(["g"], ["a"], made=["b"]), [0, 1, NO, 0]),
    (dummies(["g", "two"], ["a", 1], made=["b", 1]), [0, 1, NO, NO]),
    (dummies(["x"], [4], made=[-2]), [0, 0, NO, 1]),
]


@pytest.mark.parametrize(
    ("recipe", "by_hand"), ARITHMETIC, ids=lambda value: value["kind"] if isinstance(value, dict) else ""
)
def test_each_recipe_is_the_same_arithmetic_in_stata_and_in_the_app(recipe, by_hand):
    recipe = {"id": "r", "name": "made"} | recipe
    table = pd.DataFrame({"x": X, "g": pd.Series(G).replace("", None), "two": TWO})
    assert build_terms(table, [recipe])[0].made.tolist() == pytest.approx(by_hand, nan_ok=True)
    stata = Stata(None)
    stata.frame.data = pd.DataFrame({"x": X, "g": np.array(G, dtype=object), "two": TWO})
    names = {name: name for name in ("x", "g", "two", "made")}
    kinds = {"x": "numeric", "g": "categorical", "two": "binary"}
    stata.run("\n".join(_TERMS[recipe["kind"]](_Data("dataset_1", "csv", names, kinds), recipe)))
    assert stata.data.made.tolist() == pytest.approx(by_hand, nan_ok=True)


@pytest.mark.parametrize("op", ["==", "!=", "<", "<=", ">", ">="])
@pytest.mark.parametrize(("column", "value"), [("hours", 30), ("region", "north")])
def test_a_filter_never_keeps_a_missing_value(tmp_path, op, column, value):
    """Stata counts a missing number as larger than any, and a missing text as an empty one."""
    frame = synthetic()
    frame["hours"] = frame.hours.round(-1)
    frame.loc[::7, "hours"] = np.nan
    f = one_run(
        tmp_path,
        frame,
        {"outcome": "wage", "regressors": ["age"], "se": "classical"},
        clean=[block("filter", column=column, op=op, value=value)],
    )
    script, stata = check(f)
    literal = f'"{value}"' if isinstance(value, str) else value
    assert f"keep if {column} {op} {literal} & !missing({column})" in commands(script)
    assert not stata.data[column].isin(["", np.nan]).any()


def test_names_stata_refuses_get_a_valid_one_and_a_comment(tmp_path):
    frame = synthetic()[["wage", "age", "tenure", "hours", "firm"]]
    long = "a_name_of_more_than_thirty_two_characters"
    frame.columns = ["hourly wage", "if", "401k", "ceteris_row", "hourly_wage"]
    frame[long], frame[long + "s"], frame["prénom"], frame["Age"] = (np.arange(len(frame)) % n for n in (3, 5, 7, 11))
    frame["str8"] = np.arange(len(frame)) % 13
    spec = {"outcome": "hourly wage", "regressors": [n for n in frame.columns if n != "hourly wage"], "se": "HC1"}
    script, stata = check(one_run(tmp_path, frame, spec))
    given = "hourly_wage_2 _if _401k _ceteris_row hourly_wage a_name_of_more_than_thirty_two_c "
    given += "a_name_of_more_than_thirty_two_2 prénom Age _str8"
    assert f"rename ({' '.join(f'v{i}' for i in range(1, 11))}) ({given})" in script
    assert "* hourly wage is called hourly_wage_2 here." in script and "* if is called _if here." in script
    assert "Age is called" not in script and "prénom is called" not in script
    assert all(len(name) <= 32 for name in stata.data.columns)


def test_a_renamed_or_built_name_never_takes_another_columns(tmp_path):
    """A term called a_b and a column called "a b" both want a_b: the valid one keeps it."""
    frame = synthetic().rename(columns={"tenure": "a b"})[["wage", "age", "a b", "hours"]]
    terms = [{"id": "p", "name": "a_b", "kind": "power", "inputs": ["age"], "params": {"power": 2}}]
    spec = {"outcome": "wage", "regressors": ["a b", "a_b", "h h"], "se": "HC1"}
    clean = [block("rename", **{"from": "hours", "to": "h h"})]
    lines = commands(check(one_run(tmp_path, frame, spec, clean=clean, terms=terms))[0])
    assert "rename hours h_h" in lines and "generate double a_b = age^2" in lines
    assert "regress wage a_b_2 a_b h_h, vce(robust)" in lines


def test_text_from_the_project_never_runs_as_code(tmp_path):
    """Quotes, macros, comment marks and new lines in every name, value, note and title, and in the file's name."""
    bad = "`x' $S_DATE \"q\"' /* */ // ///\n! erase \\"
    frame = synthetic()[["wage", "age", "tenure", "region"]].rename(columns={"age": f"age{bad}", "region": f"r{bad}"})
    frame[f"r{bad}"] = frame[f"r{bad}"].map(lambda value: value and value + bad)
    f = Fixture(tmp_path, tag=bad)
    f.project["name"] = bad
    data = f.dataset('it`s $HOME "q" \'.csv', "csv", frame.to_csv(index=False).encode())
    clean = [block("filter", column=f"r{bad}", op="!=", value=f"east{bad}")]
    terms = [dummies([f"r{bad}"], [f"north{bad}"], **{f"south{bad}": [f"south{bad}"], f"west{bad}": [f"west{bad}"]})]
    spec = {"outcome": "wage", "regressors": [f"age{bad}", f"south{bad}", f"west{bad}"], "se": "HC1"}
    f.run(
        f.thread(data, {"column": f"age{bad}"}, small_sample=False),
        f"age{bad}",
        spec,
        clean=clean,
        terms=terms,
        note=bad,
    )
    script, _ = check(f)
    # A line starting with ! would run in the shell.
    assert not any(line.startswith("!") for line in commands(script))
    for line in script.splitlines():
        assert not line.startswith("*") or not re.search(r"/[/*]|\*/|`|\$\S", line), line
    assert _text("a\n\u202e$`") == '"a" + char(10) + uchar(8238) + char(36) + char(96)'


def test_a_column_keeps_the_type_the_file_gives_it_whatever_the_user_calls_it(tmp_path):
    """A user may retype a column of codes as categorical (5.1), which changes no data."""
    frame = synthetic()
    frame["answer"] = np.where(np.arange(len(frame)) % 3, "None", ".")
    frame["code"] = [f"0{i % 4}" for i in range(len(frame))]
    f = one_run(
        tmp_path,
        frame,
        {"outcome": "wage", "regressors": ["two", "none"], "se": "cluster", "clusterBy": "firm"},
        terms=[dummies(["code"], [0], two=[2]), dummies(["answer"], ["."], none=["None"]) | {"id": "e"}],
    )
    for column in f.project["datasets"][0]["meta"]["columns"]:
        if column["name"] in {"code", "firm", "union"}:
            column["kind"] = "categorical"
    _, stata = check(f)
    loaded = stata.frames["dataset_1"].data
    assert {name for name in loaded if loaded[name].dtype == object} == {"sales", "region", "answer"}
    assert set(loaded.union) == {0, 1}


def test_marking_text_missing_turns_the_rest_into_numbers_only_when_all_are(tmp_path):
    frame = synthetic()
    frame.loc[::20, "sales"] = "."
    first = block("markMissing", columns=["sales"], values=["n/a"])
    spec = {"outcome": "wage", "regressors": ["age"], "se": "classical"}
    _, stata = check(one_run(tmp_path / "one", frame, spec, clean=[first]))
    assert stata.data.sales.dtype == object
    both = [first, block("markMissing", columns=["sales"], values=[".", -1]), block("dropMissing", columns=["sales"])]
    script, stata = check(one_run(tmp_path / "two", frame, spec | {"regressors": ["age", "sales"]}, clean=both))
    assert stata.data.sales.dtype == float
    assert "replace sales = . if sales == -1 & !missing(sales)" in commands(script)


def test_a_windows_code_page_and_a_quoted_new_line_load(tmp_path):
    frame = synthetic()[["wage", "age", "region"]].replace({"region": {"south": "sør", "west": "we\nst"}})
    f = Fixture(tmp_path)
    data = f.dataset("w.csv", "csv", frame.to_csv(index=False).encode("cp1252"))
    spec = {"outcome": "wage", "regressors": ["age", "s", "w"], "se": "HC2"}
    f.run(
        f.thread(data, {"column": "age"}, small_sample=False),
        "age",
        spec,
        terms=[dummies(["region"], ["north"], s=["sør"], w=["we\nst"])],
    )
    check(f)


def test_an_excel_file_keeps_a_number_among_text_whole_and_apart_from_the_same_text(tmp_path):
    rng = np.random.default_rng(2)
    rows = [["wage", "code", "sales", "union"]]
    for i in range(80):
        code, sales = [5, "5", "none", "x"][i % 4], "n/a" if i % 9 == 0 else 100 + i / 7 + 1e-9
        rows.append([float(rng.normal(10, 2)), code, sales, i % 2])
    f = Fixture(tmp_path)
    data = f.dataset("mixed.xlsx", "xlsx", xlsx(rows))
    terms = [dummies(["code"], ["none"], number=[5], text=["5"])]
    clean = [block("markMissing", columns=["sales"], values=["n/a"])]
    spec = {"outcome": "wage", "regressors": ["number", "text", "sales"], "se": "HC1"}
    f.run(
        f.thread(data, {"term": "d", "dummy": "number"}, small_sample=False), "number", spec, clean=clean, terms=terms
    )
    script, stata = check(f)
    lines = commands(script)
    assert 'generate double number = (code == "5.0000000000000000e+00") if !missing(code)' in lines
    assert 'generate double text = (code == "5") if !missing(code)' in lines
    assert 'import excel using `"`macval(file)\'"\', cellrange(A2) allstring("%24.16e") clear' in lines
    assert "rename (A B C D) (wage code sales union)" in lines
    assert stata.data.sales[1] == 100 + 1 / 7 + 1e-9


def special(cells: dict[str, tuple[str, str]], data: bytes) -> bytes:
    """The workbook with some of its number cells turned into another type: b for true or false, e for an error."""
    buffer = BytesIO()
    with zipfile.ZipFile(BytesIO(data)) as old, zipfile.ZipFile(buffer, "w") as new:
        for name in old.namelist():
            text = old.read(name).decode()
            if name.endswith("sheet1.xml"):
                for ref, (kind, value) in cells.items():
                    text, count = re.subn(
                        rf'<c r="{ref}"><v>[^<]*</v>', f'<c r="{ref}" t="{kind}"><v>{value}</v>', text
                    )
                    assert count == 1
            new.writestr(name, text)
    return buffer.getvalue()


def test_excels_true_false_and_error_cells(tmp_path):
    """An error among numbers is missing; among text Stata can't tell it from the same text, so the file stops."""
    rng = np.random.default_rng(6)
    rows = [[float(x), i % 7, i % 2, ["a", "b"][i % 2]] for i, x in enumerate(rng.normal(10, 2, 60))]
    cells = {f"C{i + 2}": ("b", str(i % 2)) for i in range(60)} | {"B4": ("e", "#N/A"), "B9": ("e", "#DIV/0!")}
    f = Fixture(tmp_path)
    data = f.dataset("cells.xlsx", "xlsx", special(cells, xlsx([["wage", "age", "union", "side"], *rows])))
    spec = {"outcome": "wage", "regressors": ["age", "union"], "se": "HC1"}
    f.run(f.thread(data, {"column": "age"}, small_sample=False), "age", spec)
    _, stata = check(f)
    assert stata.runs[1][0]["n"] == 58
    rows[5][3] = "#N/A"
    f = Fixture(tmp_path / "text")
    data = f.dataset("cells.xlsx", "xlsx", xlsx([["wage", "age", "union", "side"], *rows]))
    f.run(f.thread(data, {"column": "age"}, small_sample=False), "age", spec)
    with pytest.raises(StataError, match="assertion is false"):
        Stata(f.folder).run(export_stata(f.project))


def test_an_xls_loads(tmp_path):
    f = Fixture(tmp_path)
    data = f.dataset("synthetic.xls", "xls", XLS.read_bytes())
    f.run(
        f.thread(data, {"column": "educ"}, small_sample=True),
        "educ",
        {"outcome": "wage", "regressors": ["educ"], "se": "HC1"},
    )
    check(f)


def test_excel_columns_are_lettered_as_excel_does():
    assert [_letters(i) for i in (0, 25, 26, 51, 52, 701, 702)] == ["A", "Z", "AA", "AZ", "BA", "ZZ", "AAA"]


def stored(frame: pd.DataFrame, **options) -> bytes:
    buffer = BytesIO()
    frame.to_stata(buffer, write_index=False, **options)
    return buffer.getvalue()


def test_a_dta_file_keeps_its_labels_and_its_single_precision(tmp_path):
    """0.1 in a float column is the app's 0.1 and not Stata's, so the filter compares it as a float."""
    rng = np.random.default_rng(4)
    frame = pd.DataFrame(
        {
            "wage": rng.normal(10, 2, 200),
            "share": rng.choice(np.array([0.1, 0.2, 0.3], dtype="float32"), 200),
            "exact": rng.choice([0.1, 0.2, 0.3], 200),
            "region": rng.choice(np.array([1, 2, 3], dtype="int8"), 200),
            "partly": rng.choice(np.array([1, 2, 7], dtype="int8"), 200),
            "grade": rng.choice(["a", "b", ""], 200),
            "hired": pd.to_datetime("2020-01-01") + pd.to_timedelta(rng.integers(0, 20, 200), "D"),
        }
    )
    labels = {"region": {1: "north", 2: "south", 3: "west"}, "partly": {1: "no", 2: "yes"}}
    f = Fixture(tmp_path)
    data = f.dataset("d.dta", "dta", stored(frame, value_labels=labels))
    clean = [
        block("filter", column="share", op="!=", value=0.1),
        block("filter", column="exact", op="<=", value=0.2),
        block("dropMissing", columns=["grade"]),
        block("dropDuplicates"),
    ]
    terms = [dummies(["region"], ["north"], south=["south"]), dummies(["partly"], ["no"], seven=[7]) | {"id": "p"}]
    spec = {"outcome": "wage", "regressors": ["share", "south", "seven"], "se": "cluster", "clusterBy": "hired"}
    thread = f.thread(data, {"column": "share"}, small_sample=False)
    f.run(thread, "share", spec, clean=clean, terms=terms)
    # The dates of a .dta file are numbers in Stata, so this run can't be written, and the next one still is.
    f.run(
        thread, "share", spec, clean=[*clean, block("filter", column="hired", op=">", value="2020-01-05")], terms=terms
    )
    robust = {"outcome": "wage", "regressors": spec["regressors"], "se": "HC1"}
    f.run(thread, "share", robust, clean=clean, terms=terms)
    script = export_stata(f.project)
    reason = "one of its steps compares the dates in hired, which this kind of file doesn't keep as text."
    assert f"* This run isn't in the do-file: {reason}" in script
    assert body(script, 2) == []
    for line in ("char `column'[ceteris_stored] `: type `column''", "recast double `column'"):
        assert line in commands(script)
    # Stata's .a to .z are missing values that differ, so two rows would not be duplicates.
    assert "replace `column' = . if missing(`column')" in commands(script)
    share = '(`"`: char share[ceteris_stored]\'" == "float", float(0.1), 0.1)'.replace('(`"', '("')
    assert f"keep if share != cond{share} & !missing(share)" in commands(script)
    skipped = f.project["runs"].pop(1)
    del f.expected[skipped["id"]]
    _, stata = check(f)
    # Single precision holds every whole number up to 2^24, and not the next one.
    app = pd.Series([2.0**24], dtype="float32")
    assert (app == 2**24 + 1).all()
    dta = _Data("dataset_1", "dta", {}, {})
    assert _as_stored(dta, "x", 2**24) == "16777216" and "float(16777217)" in _as_stored(dta, "x", 2**24 + 1)
    assert set(stata.frames["dataset_1"].data.partly) == {"no", "yes", "7.0000000000000000e+00"}


@pytest.mark.parametrize("version", [114, 118])
def test_text_in_a_dta_file_reads_as_the_app_reads_it_in_old_and_new_files(tmp_path, version):
    """Before Stata 14 a file's text is Latin-1; Stata takes its bytes as they are, and no comparison would match."""
    rng = np.random.default_rng(5)
    frame = pd.DataFrame({"wage": rng.normal(10, 2, 90), "age": rng.normal(40, 9, 90)})
    frame["town"], frame["side"] = rng.choice(["Malmö", "Århus", "Oslo"], 90), rng.choice(np.array([1, 2], "int8"), 90)
    f = Fixture(tmp_path)
    labels = {"side": {1: "øst", 2: "vest"}}
    data = f.dataset("d.dta", "dta", stored(frame, value_labels=labels, version=version))
    clean = [block("filter", column="town", op="!=", value="Malmö")]
    terms = [dummies(["side"], ["vest"], east=["øst"])]
    spec = {"outcome": "wage", "regressors": ["age", "east"], "se": "HC1"}
    f.run(f.thread(data, {"column": "age"}, small_sample=False), "age", spec, clean=clean, terms=terms)
    _, stata = check(f)
    assert set(stata.data.town) == {"Århus", "Oslo"}


def test_a_run_after_one_left_out_on_another_dataset_rebuilds_its_data(tmp_path):
    """Loading the second dataset leaves its frame in memory, so the first one's must be copied again."""
    f = Fixture(tmp_path)
    csv = f.dataset("synthetic.csv", "csv", synthetic().to_csv(index=False).encode())
    dated = pd.DataFrame(
        {"wage": np.random.default_rng(1).normal(size=60), "hired": pd.date_range("2020-01-01", periods=60)}
    )
    dated["age"] = np.arange(60) % 7
    dta = f.dataset("d.dta", "dta", stored(dated))
    spec = {"outcome": "wage", "regressors": ["age"], "se": "HC1"}
    first, second = (f.thread(data, {"column": "age"}, small_sample=False) for data in (csv, dta))
    f.run(first, "age", spec)
    f.run(second, "age", spec, clean=[block("filter", column="hired", op=">", value="2020-01-05")])
    f.run(first, "age", spec | {"se": "HC3"})
    stata = Stata(tmp_path).run(export_stata(f.project))
    assert (stata.runs[2], stata.runs[3][0]["n"]) == ([], 236)


def test_the_do_file_stops_when_stata_reads_another_shape_or_leaves_a_regressor_out(everything):
    script = export_stata(everything.project)
    with pytest.raises(StataError, match="assertion is false"):
        Stata(everything.folder).run(script.replace("assert _N == 236", "assert _N == 235"))
    with pytest.raises(StataError, match="exit 459"):
        Stata(everything.folder).run(script.replace("generate double age2 = age^2", "generate double age2 = age * 2"))


def test_the_runs_come_in_the_order_they_were_made_with_their_estimand_and_look(tmp_path):
    f = Fixture(tmp_path)
    data = f.dataset("synthetic.csv", "csv", synthetic().to_csv(index=False).encode())
    threads = [f.thread(data, {"column": name}, small_sample=False) for name in ("age", "tenure")]
    for thread, name in zip([*threads, threads[0]], ("age", "tenure", "firm"), strict=True):
        f.run(thread, name, {"outcome": "wage", "regressors": [name], "se": "HC1"})
    f.project["runs"][1]["lookedAt"] = "2026-12-25T01:02:03Z"
    script = check(f)[0]
    headings = re.findall(r"^\* (?:Run|Estimand|Looked|Not looked).*", script, re.M)
    question = "Does it matter? Really?"
    assert headings == [
        *("* Run 1: wage on age, HC1 SEs", f"* Estimand 1: {question}", "* Not looked at."),
        *("* Run 2: wage on tenure, HC1 SEs", f"* Estimand 2: {question}", "* Looked at 2026-12-25T01:02:03Z."),
        *("* Run 3: wage on firm, HC1 SEs", f"* Estimand 1: {question}", "* Not looked at."),
    ]


def test_a_bad_path_comparison_or_number_never_reaches_the_do_file(tmp_path):
    clean = [block("filter", column="age", op=">=", value=18)]
    f = one_run(tmp_path, synthetic(), {"outcome": "wage", "regressors": ["age"], "se": "HC1"}, clean=clean)
    meta = f.project["datasets"][0]["meta"]
    for name in ("../x.csv", "/etc/passwd", "a\\b.csv", ".."):
        meta["name"] = name
        with pytest.raises(EngineError, match="can't be a path"):
            export_stata(f.project)
    meta["name"], params = "x.csv", clean[0]["params"]
    params["op"] = ">= 0 | 1 =="
    with pytest.raises(EngineError, match="can't compare"):
        export_stata(f.project)
    params |= {"op": ">=", "value": float("nan")}
    with pytest.raises(EngineError, match="isn't a number"):
        export_stata(f.project)


def test_a_project_without_runs_is_only_the_opening(tmp_path):
    assert "frame create" not in export_stata(Fixture(tmp_path).project)
