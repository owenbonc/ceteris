"""The Stata do-file (P2-24). CI has no Stata, so each line is checked against the command the manual gives for it, and
the whole file runs in a small Stata (stata.py), which must give the engine's numbers for every run."""

import csv
import re
import zipfile
from datetime import date
from io import BytesIO
from itertools import pairwise
from pathlib import Path

import numpy as np
import pandas as pd
import pytest
from regression.reference import (
    EXAMPLE_76,
    EXAMPLE_144,
    YEARS,
    lone_row,
    panel_spec,
    regions,
    unbalanced,
)
from stata import Stata, StataError
from test_export import (
    CLEAN,
    DIAGNOSTICS,
    MARRIAGE,
    MODEL,
    TERMS,
    TITLES,
    Fixture,
    asked_under,
    few_identify,
    grouped,
    identified_by_few,
    named_again,
    other_bases,
    printed,
    readings,
    same,
    synthetic,
)
from test_io import XLS, xlsx

from ceteris_engine import EngineError
from ceteris_engine.clean import apply_pipeline
from ceteris_engine.described import runs
from ceteris_engine.export_stata import _LIKE_A_DATE, export_stata
from ceteris_engine.export_stata.frame import _TERMS, _as_stored, _dummies, _filter, _mark_missing
from ceteris_engine.export_stata.load import Data, _letters, _valid, load_lines, stata_names
from ceteris_engine.io import iso_dates, read_file
from ceteris_engine.regression import inference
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
    "args", "assert", "bysort", "capture", "char", "clear", "confirm", "count", "decode", "display", "drop",
    "duplicates", "egen", "else", "end", "ereturn", "estat", "estimates", "exit", "foreach", "format", "forvalues",
    "frame", "frlink", "generate", "gettoken", "hausman", "if", "import", "ivregress", "keep", "label", "levelsof",
    "lincom", "local",
    "matrix", "predict", "preserve", "program", "quietly", "recast", "regress", "rename", "replace", "scalar", "set",
    "sort", "summarize", "syntax", "tempname", "tempvar", "test", "use", "version", "while", "xtreg", "xtset",
}  # fmt: skip
PROGRAMS = ["numbers", "booleans", "written", "known", "finite", "dates", "complete", "doubles", "posted"]
PROGRAMS += ["transformed", "factor", "changes", "hausman", "textbook", "second", "lone", "marked", "rests", "shown"]
PROGRAMS += [
    "clustered",
    "basis",
    "grouped",
    "few_clusters",
    "few_identify",
    "add_set",
    "identified",
    "level",
    "effect",
]
PROGRAMS += [
    "effect_clustered",
    "percent",
    "detectable",
    "extra",
    "sized",
    "above",
    "counts",
    "spare",
    "random",
    "slight",
    "rounded",
    "beyond",
    "independent",
]
FUNCTIONS = {
    "missing",
    "inlist",
    "cond",
    "real",
    "ln",
    "abs",
    "max",
    "min",
    "exp",
    "expm1",
    "invttail",
    "ustrtrim",
    "floor",
    "ttail",
    "t",
    "strtrim",
    "strlower",
    "strpos",
    "strofreal",
    "ustrregexm",
    "fileread",
    "frval",
    "char",
    "uchar",
    "substr",
    "ustrfrom",
    "ustrregexra",
    "maxdouble",
    "mindouble",
    "subinstr",
    "float",
    "r",
    "e",
    "c",
    "date",
    "sqrt",
    "chi2tail",
    "wordcount",
    "word",
    "colnumb",
    "rownumb",
    "rowsof",
    "colsof",
    "trace",
    "rnormal",
    "J",
    "inv",
}
# egen's own.
EGEN = {"group", "mean", "total", "min", "max", "tag"}  # fmt: skip


def block(kind: str, **params) -> dict:
    return {"id": kind, "enabled": True, "kind": kind, "params": params}


def dummies(inputs: list[str], base: list, **groups: list) -> dict:
    made = [{"id": name, "name": name, "values": values} for name, values in groups.items()]
    return {"id": "d", "name": "set", "kind": "dummies", "inputs": inputs, "params": {"dummies": made, "base": base}}


def commands(script: str) -> list[str]:
    """The script's lines without comments and indents, a continued line as one."""
    joined = re.sub(r"///\n\s*", "", script).splitlines()
    return [line.strip() for line in joined if line.strip() and not line.lstrip().startswith("*")]


def body(script: str, run: int) -> list[str]:
    """One run's commands: from its heading to the next run's or dataset's."""
    part = script.split(f"\n* Run {run}: ")[1]
    return commands("*" + re.split(r"\n\* (?:Run|Dataset) \d+: ", part)[0])


def only_stata_17(script: str) -> None:
    programs = set(re.findall(r"^program (\w+)", script, re.M))
    assert programs == {f"ceteris_{name}" for name in PROGRAMS}
    for line in commands(script):
        words = line.removeprefix("quietly ").removeprefix("capture ")
        if line != "}":
            assert words.split()[0].rstrip(":") in STATA_17 | programs, line
            # Without define, a column called list, rename or define may be taken for char's own subcommand.
            assert not words.startswith("char ") or words.startswith("char define "), line
        code = re.sub(r'"[^"]*"', '""', line)
        called = set(
            re.findall(
                r"\b([a-z_][a-z_0-9]*)\(",
                re.sub(
                    r", (vce|rowrange|delimiters|frame|cellrange|esample|local|by|time|fe|re|noconstant|small|cluster"
                    r"|endogenous|obs|of|stored|stub|unheld).*",
                    "",
                    code,
                ),
            )
        )
        allowed = {
            "syntax": {
                "time",
                "tested",
                "endogenous",
                "instruments",
                "cluster",
                "basis",
                "of",
                "stored",
                "stub",
                "unheld",
            },
            "egen": EGEN | {"missing"},
            "local": FUNCTIONS | {"count"},
        }.get(words.split()[0], FUNCTIONS)
        assert called <= allowed | {"iid", "generate"}, line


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
        result = expected["result"]
        few = f"Only {result.get('clusters')} {grouped(run)}: clustered SEs tend to be too small with under 40."
        warned = [entry["says"] for entry in printed if entry.get("says", "").startswith("Only ")]
        assert warned == [*([few] if result.get("clusters", 40) < 40 else []), *few_identify(run, expected["tests"])]
        panel = run["spec"]["estimator"]["kind"]
        same_effects(printed, run, expected["result"], expected.get("effects", [f.coefficient(run["id"])]))
        printed = [e for e in printed if not {"effect", "exact", "detectable"} & e.keys()]
        if panel == "2sls":
            same_2sls(printed, run, expected)
            continue
        # The classical refits behind Breusch-Pagan and White are the ones on e(sample).
        tables = [e for e in printed if "coefs" in e and not e.get("regress", "").endswith("if e(sample)")]
        # So are those behind a Hausman test, which come after the run's own.
        own = [table for table in tables if table.get("ereturn")] if panel == "re" else tables
        tables = own[:1] if panel != "ols" else tables
        columns = ["hc3"] if "hc3" in result["coefs"][0] and run["spec"]["se"] != "HC3" else []
        assert len(tables) == 1 + len(columns), run["id"]
        for table, column in zip(tables, [None, *columns], strict=True):
            assert table["n"] == result["n"]
            # Stata puts the intercept last and the app first, and fixed effects' only Stata shows.
            named, coefs = table["coefs"], result["coefs"]
            if panel == "fe":
                shown = [own for name, own in named.items() if name != "_cons"]
            else:
                shown, coefs = list(named.values()), [*coefs[1:], coefs[0]]
            alone = [coef for coef in coefs if one_alone(coef)]
            for own, coef in zip(shown, [coef for coef in coefs if coef not in alone], strict=True):
                same_coefficient(own, coef, column)
            same_alone(printed, alone)
        hypotheses = [t for t in expected["tests"] if t["test"] in {"joint", "linear", "restrictions", "nested"}]
        for column in [None, *columns]:
            for test in hypotheses:
                there = test if column is None else test[column]
                entry = next(e for e in printed if "test" in e or "display" in e or NO_TEST in e.get("says", ""))
                printed = printed[printed.index(entry) + 1 :]
                if "unavailable" in there:
                    assert "cluster" in there["unavailable"] and "says" in entry
                elif test["test"] == "linear":
                    assert entry["display"] == pytest.approx([there["statistic"], there["p"]], rel=1e-6)
                    if "oneSidedP" in there:
                        assert printed.pop(0)["display"] == pytest.approx([there["oneSidedP"]], rel=1e-6)
                else:
                    assert entry["df"] == test["df"][0]
                    assert [entry["test"], entry["p"]] == pytest.approx([there["statistic"], there["p"]], rel=1e-6)
        for test in (t for t in expected["tests"] if t["test"] == "hausman"):
            same_hausman(stata.runs[number], test)
        scores = [e for e in stata.runs[number] if "hettest" in e]
        wanted = [t for t in expected["tests"] if t["test"] in {"breuschPagan", "white"}]
        for entry, test in zip(scores, wanted, strict=True):
            assert [entry["hettest"], entry["df"]] == pytest.approx([test["statistic"], *test["df"]], rel=1e-6)
            assert entry["p"] == pytest.approx(test["p"], rel=1e-6)
    return script, stata


NO_TEST = "Ceteris gives no test here"


def same_effects(printed: list[dict], run: dict, result: dict, effects: list[dict]) -> None:
    """The effects the reading gives, under the model's SEs and then under HC3 where that has a table of its own, each
    with its exact percentage change where it has one, and the smallest detectable effect last and once."""
    beside = run["spec"]["se"] != "HC3"
    wanted = [*effects, *(e | e["hc3"] for e in effects if beside and "hc3" in e)]
    places = [i for i, e in enumerate(printed) if "effect" in e]
    assert len(places) == len(wanted)
    for place, effect in zip(places, wanted, strict=True):
        found = printed[place]["effect"]
        # Stata's SE may be only rounding where the engine gives none, but not where one cluster alone identifies it.
        close(found if "se" in effect or one_alone(effect) else found[:1], effect, ("estimate", "se", "t", "p"))
        after = printed[place + 1 + one_alone(effect)] if printed[place + 1 + one_alone(effect) :] else {}
        assert ("exact" in after) == ("exact" in effect)
        assert (after.get("says") == NO_PERCENT) == ("percentTooLarge" in effect)
        if "exact" in effect:
            under = effect["exact"].get("hc3", {}) if effect not in effects else {}
            close(after["exact"], effect["exact"] | under, ("estimate", "se"))
    found = [e for e in printed if "detectable" in e]
    none = [e for e in printed if "no smallest detectable" in e.get("says", "")]
    detectable = result["mde"]
    if "unavailable" in detectable:
        assert len(found) + len(none) == 1 and (none or "alone identify" not in detectable["unavailable"])
        return
    assert (len(found), len(none)) == (1, 0)
    for entry in found:
        assert entry["detectable"] == pytest.approx([detectable["value"]], rel=1e-8, abs=0)
        measure = "percent" if detectable["unit"] == "percent" else "in the effect's own units"
        assert entry["measure"].startswith("in log points" if "percentTooLarge" in detectable else measure)
        # Under the SE the conclusion follows, whose table is the last.
        assert printed.index(entry) > max(i for i in places)


def close(found: list[float], want: dict, keys: tuple[str, ...]) -> None:
    """The numbers under one heading are the engine's, however small, or the estimate alone without an SE."""
    numbers = [want[key] for key in keys if key in want]
    assert found == pytest.approx([*numbers, *want.get("ci", [])] if "se" in want else numbers, rel=1e-8, abs=0)


def one_alone(coef: dict) -> bool:
    return "the rows of one cluster alone identify" in coef.get("unavailable", "")


def same_alone(printed: list[dict], coefs: list[dict]) -> None:
    """The first estimates printed under a table without their SEs are those of coefs, the last model's own."""
    first = next((i for i, e in enumerate(printed) if "alone" in e), len(printed))
    found = [value for e in printed[first : first + len(coefs)] for value in e["alone"].values()]
    assert found == pytest.approx([coef["estimate"] for coef in coefs], rel=1e-6)


def same_coefficient(printed: list[float], coef: dict, column: str | None = None) -> None:
    """Its estimate, SE, t, p and interval, or its estimate alone where the engine gives no SE."""
    there = coef if column is None else coef[column]
    want = [coef["estimate"], *([there["se"], there["t"], there["p"], *there["ci"]] if there.get("se") else [])]
    assert printed[: len(want)] == pytest.approx(want, rel=1e-6, abs=1e-12), coef["term"]


def same_test(entry: dict, statistic: float, p: float) -> None:
    assert [entry["test"], entry["p"]] == pytest.approx([statistic, p], rel=1e-6)


def same_2sls(printed: list[dict], run: dict, expected: dict) -> None:
    """The table, then the first stage and the reduced form with their F tests, then each test the engine gives."""
    spec, result, printed = run["spec"], expected["result"], list(printed)
    robust, clustered = spec["se"] != "classical", spec["se"] == "cluster"

    def following(key: str) -> dict:
        entry = next(e for e in printed if key in e)
        del printed[: printed.index(entry) + 1]
        return entry

    def same_table(table: dict, coefs: list[dict], names: dict) -> None:
        given = [coef for coef in coefs if not one_alone(coef)]
        assert table["n"] == result["n"] and len(table["coefs"]) == len(given)
        for coef in given:
            same_coefficient(table["coefs"][names.get(coef["term"], coef["term"])], coef)
        after = printed[printed.index(table) + 1 :] if table in printed else printed
        after = after[: next((i for i, e in enumerate(after) if "coefs" in e), len(after))]
        without = {name: value for e in after for name, value in e.get("alone", {}).items()}
        assert len(without) == len(coefs) - len(given)
        for coef in (coef for coef in coefs if one_alone(coef)):
            assert without[names.get(coef["term"], coef["term"])] == pytest.approx(coef["estimate"], rel=1e-6)

    names = {"const": "_cons"}
    same_table(following("ereturn" if clustered else "ivregress"), result["coefs"], names)
    if clustered:
        # As [R] ivregress has it.
        root = np.sqrt(result["n"] / (result["n"] - 1))
        assert following("display")["display"] == pytest.approx([root, root], rel=1e-9)
    others = [name for name in spec["regressors"] if name != spec["estimator"]["endogenous"]]
    for part, outcome in (("firstStage", spec["estimator"]["endogenous"]), ("reducedForm", spec["outcome"])):
        table = next(e for e in printed if "coefs" in e)
        start = printed.index(table)
        # Stata's own header has an overall F, which too few clusters leave out.
        if "regress" in table:
            assert table["regress"].split(" if ")[0].split() == [outcome, *others, *spec["estimator"]["instruments"]]
        same_table(table, result[part]["coefs"], names)
        f = result[part]["f"]
        # Without the model's own F the app shows no classical one.
        count = 1 + (robust and "stat" in f)
        tests = [e for e in printed[start:] if "test" in e or NO_TEST in e.get("says", "")][:count]
        if "stat" in f:
            same_test(tests[0], f["stat"], f["p"])
            assert [tests[0]["df"], tests[0]["df_r"]] == f["df"]
        else:
            assert "cluster" in f["unavailable"] and "says" in tests[0]
        if robust and "stat" in f:
            same_test(tests[1], f["classical"]["statistic"], f["classical"]["p"])
        if part == "firstStage":
            share = next(e["display"] for e in printed[start:] if len(e.get("display", [])) == 1)
            assert share == pytest.approx([result[part]["partialR2"]], rel=1e-6)
            stage = [e for e in printed if "firststage" in e]
            assert len(stage) == (not robust)
            for e in stage:
                want = [f["stat"], result[part]["partialR2"]]
                assert [e["firststage"], e["partial"]] == pytest.approx(want, rel=1e-6)
        del printed[: printed.index(tests[-1]) + 1]
    for test in expected["tests"]:
        if test["test"] == "overid":
            assert ("unavailable" in test) == (clustered or len(spec["estimator"]["instruments"]) == 1)
            if "unavailable" not in test:
                entry = following("overid")
                assert entry["df"] == test["df"][0]
                assert [entry["overid"], entry["p"]] == pytest.approx([test["statistic"], test["p"]], rel=1e-6)
        elif "unavailable" in test:
            assert "cluster" in test["unavailable"] and NO_TEST in following("says")["says"]
        elif test["test"] == "endogeneity":
            entry = following("test")
            assert [entry["df"], entry["df_r"]] == test["df"]
            same_test(entry, test["statistic"], test["p"])
            if robust:
                same_test(following("test"), test["classical"]["statistic"], test["classical"]["p"])
            if not clustered:
                assert following("endogenous")["endogenous"] == pytest.approx(test["statistic"], rel=1e-6)
        elif test["test"] == "linear":
            assert following("display")["display"] == pytest.approx([test["statistic"], test["p"]], rel=1e-6)
            if "oneSidedP" in test:
                assert following("display")["display"] == pytest.approx([test["oneSidedP"]], rel=1e-6)
        else:
            entry = following("test")
            assert entry["df"] == test["df"][0]
            same_test(entry, test["statistic"], test["p"])
    assert not any("test" in e or "display" in e for e in printed), "a test the engine doesn't give"


# Why the engine gives no Hausman test, and how the do-file says it.
NO_HAUSMAN = {
    "nothing to compare": "nothing to compare",
    "need more units than that": "they need more units",
    "need more groups than that": "they need more clusters",
    "Random effects needs more units than coefficients": "they need more units",
    "vary in too few of the clusters": "alone identify",
    "vary too little for clustered SEs": "vary too little for clustered SEs",
    "Without row 121 random effects can't identify": "without row 121 random effects can't identify",
    "Without rows 121 and 1,122 random effects can't": "without rows 121 and 1,122 random effects can't identify",
}


def same_hausman(printed: list[dict], test: dict) -> None:
    """What a do-file's one Hausman test printed is what the engine gives, the reason why there is none included."""
    start = next(i for i, e in enumerate(printed) if "Hausman tests" in e.get("says", ""))
    said, after = printed[start]["says"], printed[start + 1 :]
    if "terms" not in test:
        reason = next(said for why, said in NO_HAUSMAN.items() if why in test["unavailable"])
        assert reason in said and not any("test" in e or "hausman" in e or "display" in e for e in after)
        return
    assert said == f"The Hausman tests compare {' '.join(test['terms'])}."
    robust = next(e for e in after if "test" in e)
    assert robust["df"] == test["df"][0]
    assert [robust["test"], robust["p"]] == pytest.approx([test["statistic"], test["p"]], rel=1e-6)
    book, stata = test["textbook"], [e["hausman"] for e in after if "hausman" in e]
    if "unavailable" in book:
        assert any("isn't positive" in e.get("says", "") for e in after) and not stata
        return
    shown = [e["display"] for e in after if len(e.get("display", [])) == 3]
    assert shown == [pytest.approx([book["df"], book["statistic"], book["p"]], rel=1e-6)]
    assert not stata or stata == [pytest.approx(book["statistic"], rel=1e-6)]


@pytest.fixture
def everything(tmp_path) -> Fixture:
    """Every Clean block, recipe, SE type and test on one dataset, under 250 rows so HC3 stands beside each run."""
    f = Fixture(tmp_path)
    data = f.dataset("synthetic.csv", "csv", synthetic().to_csv(index=False).encode())
    thread = f.thread(data, {"column": "tenure"}, small_sample=True)
    model = {"outcome": "lwage", "estimator": {"kind": "ols"}, "regressors": MODEL}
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
    earlier = {"outcome": "lwage", "estimator": {"kind": "ols"}, "regressors": ["tenure", "age"], "se": "HC1"}
    f.run(thread, "tenure", earlier, clean=CLEAN[:4], terms=TERMS[:1])
    return f


def test_every_block_recipe_se_type_and_test_gives_the_engines_numbers(everything):
    check(everything)


def test_wage1_gives_the_engines_numbers_with_dummies_for_combinations(tmp_path):
    f = Fixture(tmp_path)
    thread = f.thread(f.sample("wage1"), {"term": "marriage", "dummy": "mf"}, small_sample=False)
    for se in ALL_SE[:-1]:
        spec = {"outcome": "lwage", "estimator": {"kind": "ols"}, "regressors": EXAMPLE_76, "se": se}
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
    options = "varnames(nonames) stringcols(_all) bindquotes(strict) maxquotedrows(unlimited)"
    load = f"""import delimited using `"`macval(file)'"', delimiters(",") {options} encoding("UTF-8") clear"""
    assert lines[start + 3 : lines.index("generate long ceteris_row = _n") + 1] == [
        load,
        "drop in 1",
        "ceteris_spare 10",
        "ceteris_counts 236 9",
        """scalar ceteris_rest = ustrregexra(fileread(`"`macval(file)'"'), """
        r"""`"(?<![^,\r\n\uFEFF])"[^"]*+(?:""[^"]*+)*+"(?![^,\r\n])"', "")""",
        'assert ceteris_rest != "" & strpos(ceteris_rest, char(34)) == 0',
        "scalar drop ceteris_rest",
        "rename (v1 v2 v3 v4 v5 v6 v7 v8 v9) (wage age tenure hours score sales region union firm)",
        "ceteris_booleans _all, csv",
        "ceteris_numbers _all, csv",
        "generate long ceteris_row = _n",
    ]
    assert lines[:3] == ["version 17", "clear all", "set varabbrev off"]


def test_each_clean_block_and_recipe_is_its_stata_command_in_order(everything):
    lines = body(export_stata(everything.project), 1)
    assert lines[: lines.index("ceteris_complete") + 1] == [
        "frame change dataset_1",
        "frame copy dataset_1 work, replace",
        "frame change work",
        "ceteris_known score, compared",
        "capture confirm string variable score",
        "if _rc == 0 {",
        "ceteris_booleans score",
        "ceteris_numbers score, marked",
        "}",
        "else {",
        "replace score = . if score == -99 & !missing(score)",
        "}",
        "ceteris_known sales, compared",
        "capture confirm string variable sales",
        "if _rc == 0 {",
        'replace sales = "" if sales == "n" + char(47) + "a" & !missing(sales)',
        "ceteris_booleans sales",
        "ceteris_numbers sales, marked",
        "}",
        "ceteris_known score",
        "drop if missing(score)",
        "ceteris_known age, compared",
        "keep if age >= 18 & !missing(age)",
        "ceteris_known region, compared",
        'keep if region != "east" & !missing(region)',
        "ceteris_known wage age tenure hours score sales region union firm",
        "duplicates drop wage age tenure hours score sales region union firm, force",
        "sort ceteris_row",
        "rename tenure years",
        "ceteris_finite wage",
        "generate double lwage = ln(wage) if wage > 0 & !missing(wage)",
        "ceteris_finite hours",
        "generate double lhours = ln(hours) if hours > 0 & !missing(hours)",
        "ceteris_finite age",
        "generate double age2 = age^2",
        "ceteris_finite age",
        "generate double age3 = age^3",
        "ceteris_finite union years",
        "generate double union_years = union * years",
        "ceteris_finite sales",
        "generate double sales_k = sales * 0.001",
        "ceteris_known region, compared",
        'generate double south = (region == "south") if !missing(region)',
        'generate double west = (region == "west") if !missing(region)',
        "ceteris_known lwage years union union_years age age2 age3",
        "ceteris_doubles years union age",
        "ceteris_sized lwage years union union_years age age2 age3",
        "quietly regress lwage years union union_years age age2 age3, vce(hc3)",
        "matrix ceteris_beside = e(V)",
        "regress lwage years union union_years age age2 age3, vce(robust)",
        "ceteris_complete",
    ]


def test_each_se_type_is_its_stata_option_and_hc3_follows_in_a_small_sample(everything):
    script, model = export_stata(everything.project), f"lwage {' '.join(MODEL)}"
    for number, se in enumerate(ALL_SE, 2):
        lines = body(script, number)
        fits = [line for line in lines if "regress " in line and "e(sample)" not in line]
        assert f"ceteris_known {model}{' firm' if se == 'cluster' else ''}" in lines
        beside = [f"regress {model}, vce(hc3)"] if se not in {"HC3", "cluster"} else []
        own = f"{'quietly ' if se in {'HC0', 'cluster'} else ''}regress {model}{OPTION[se]}"
        # HC3's come first too, since the percentage rests on both.
        assert fits == [*(f"quietly {line}" for line in beside), own, *beside]
        assert lines.count("ceteris_posted e(df_r)/e(N) e(df_r)") == (se == "HC0")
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
    f = one_run(
        tmp_path,
        synthetic(),
        {"outcome": "wage", "estimator": {"kind": "ols"}, "regressors": ["age"], "se": "HC1"},
        tests=tests,
    )
    lines = commands(check(f)[0])
    assert "test age _cons" in lines and "lincom 1*_b[_cons] + 40*_b[age]" in lines


def test_a_test_with_more_restrictions_than_clusters_allow_is_said_to_have_no_f(tmp_path):
    frame = synthetic()
    frame["town"] = np.arange(len(frame)) % 4
    terms = ["age", "tenure", "firm"]
    spec = {"outcome": "wage", "estimator": {"kind": "ols"}, "regressors": terms, "se": "cluster", "clusterBy": "town"}
    f = one_run(tmp_path, frame, spec, tests=[{"kind": "joint", "terms": [*terms, "const"]}])
    assert "unavailable" in f.expected[f.project["runs"][0]["id"]]["tests"][0]
    _, stata = check(f)
    assert any(NO_TEST in e.get("says", "") for e in stata.runs[1])


def test_a_large_sample_run_has_no_hc3_beside_it(tmp_path):
    f = one_run(
        tmp_path, synthetic(), {"outcome": "wage", "estimator": {"kind": "ols"}, "regressors": ["age"], "se": "HC1"}
    )
    assert "vce(hc3)" not in check(f)[0]


def test_rows_left_out_are_the_apps_rows_counted_from_one(everything):
    script, stata = check(everything)
    lines = body(script, 8)
    start = lines.index("generate byte ceteris_kept = 1")
    assert lines[start + 1] == "replace ceteris_kept = 0 if inlist(ceteris_row, 4, 11, 51)"
    assert lines[start + 2] == f"ceteris_known lwage {' '.join(MODEL)}"
    assert lines[start + 5] == f"quietly regress lwage {' '.join(MODEL)} if ceteris_kept == 1, vce(hc3)"
    assert lines[start + 7] == f"regress lwage {' '.join(MODEL)} if ceteris_kept == 1, vce(robust)"
    assert lines[-1] == "drop ceteris_kept"
    assert set(stata.used[3].ceteris_row) - set(stata.used[8].ceteris_row) == {4, 11, 51} & set(
        stata.used[3].ceteris_row
    )


def test_many_rows_left_out_stay_within_statas_limit_on_numbers(tmp_path):
    spec = {
        "outcome": "wage",
        "estimator": {"kind": "ols"},
        "regressors": ["age"],
        "se": "HC1",
        "excludeRows": list(range(450)),
    }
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
    stata = Stata(None).run(export_stata({"name": "", "threads": [], "runs": []}))
    stata.frame.data = pd.DataFrame({"x": X, "g": np.array(G, dtype=object), "two": TWO})
    names = {name: name for name in ("x", "g", "two", "made")}
    kinds = {"x": "numeric", "g": "categorical", "two": "binary"}
    stata.run("\n".join(_TERMS[recipe["kind"]](Data("dataset_1", "csv", names, kinds), recipe)))
    assert stata.data.made.tolist() == pytest.approx(by_hand, nan_ok=True)


@pytest.mark.parametrize(
    ("column", "op", "value"),
    [
        *(("hours", op, 30) for op in ["==", "!=", "<", "<=", ">", ">="]),
        *(("region", op, "north") for op in ["==", "!="]),
        *(("hired", op, "2020-01-15") for op in ["==", "!=", "<", "<=", ">", ">="]),
    ],
)
def test_a_filter_never_keeps_a_missing_value(tmp_path, op, column, value):
    """Stata counts a missing number as larger than any, and a missing text as an empty one."""
    frame = synthetic()
    frame["hours"] = frame.hours.round(-1)
    frame.loc[::7, "hours"] = np.nan
    frame["hired"] = [f"2020-01-{1 + i % 28:02}" if i % 9 else "" for i in range(len(frame))]
    f = one_run(
        tmp_path,
        frame,
        {"outcome": "wage", "estimator": {"kind": "ols"}, "regressors": ["age"], "se": "classical"},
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
    spec = {
        "outcome": "hourly wage",
        "estimator": {"kind": "ols"},
        "regressors": [n for n in frame.columns if n != "hourly wage"],
        "se": "HC1",
    }
    script, stata = check(one_run(tmp_path, frame, spec))
    given = "hourly_wage_2 _if _401k _ceteris_row hourly_wage a_name_of_more_than_thirty_two_c "
    given += "a_name_of_more_than_thirty_two_2 prénom Age _str8"
    assert f"rename ({' '.join(f'v{i}' for i in range(1, 11))}) ({given})" in script
    assert "* hourly wage is called hourly_wage_2 here." in script and "* if is called _if here." in script
    assert "Age is called" not in script and "prénom is called" not in script
    assert all(len(name) <= 32 for name in stata.data.columns)


@pytest.mark.parametrize("fmt", ["csv", "dta", "xlsx"])
@pytest.mark.parametrize("name", ["list", "rename", "define"])
def test_a_column_with_the_name_of_a_char_subcommand_loads_and_keeps_its_marks(tmp_path, name, fmt):
    """Each format marks this column: long whole numbers in a CSV file, every number of a .dta file, and in a workbook
    true among text."""
    held = {"csv": ["10000000000000007", "3"], "dta": [0.5, 3], "xlsx": ["TRUE", "x"]}[fmt]
    frame = synthetic()[["wage", "age"]].assign(**{name: np.resize(np.array(held, dtype=object), 236)})
    if fmt == "dta":
        frame[name] = frame[name].astype("float32")
    data = {
        "csv": lambda: frame.to_csv(index=False).encode(),
        "dta": lambda: stored(frame),
        "xlsx": lambda: xlsx([list(frame), *frame.to_numpy().tolist()]),
    }[fmt]()
    f = Fixture(tmp_path)
    f.run(f.thread(f.dataset(f"d.{fmt}", fmt, data), {"column": "age"}, small_sample=False), "age", AGE)
    _, stata = check(f)
    mark, kept = {"csv": ("unsure", "compared"), "dta": ("stored", "float"), "xlsx": ("unsure", "any")}[fmt]
    assert stata.frames["dataset_1"].chars[name, f"ceteris_{mark}"] == kept


def test_a_renamed_or_built_name_never_takes_another_columns(tmp_path):
    """A term called a_b and a column called "a b" both want a_b: the valid one keeps it."""
    frame = synthetic().rename(columns={"tenure": "a b"})[["wage", "age", "a b", "hours"]]
    terms = [{"id": "p", "name": "a_b", "kind": "power", "inputs": ["age"], "params": {"power": 2}}]
    spec = {"outcome": "wage", "estimator": {"kind": "ols"}, "regressors": ["a b", "a_b", "h h"], "se": "HC1"}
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
    data = f.dataset("it's $HOME * '.csv", "csv", frame.to_csv(index=False).encode())
    clean = [block("filter", column=f"r{bad}", op="!=", value=f"east{bad}")]
    terms = [dummies([f"r{bad}"], [f"north{bad}"], **{f"south{bad}": [f"south{bad}"], f"west{bad}": [f"west{bad}"]})]
    spec = {
        "outcome": "wage",
        "estimator": {"kind": "ols"},
        "regressors": [f"age{bad}", f"south{bad}", f"west{bad}"],
        "se": "HC1",
    }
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


def test_the_reason_a_run_is_left_out_never_runs_as_code(tmp_path):
    bad = "day `x' $S_DATE */ ///\n! erase"
    frame = synthetic()[["wage", "age"]]
    frame[bad] = [f"2020-01-{1 + i % 28:02}" for i in range(len(frame))]
    f = one_run(tmp_path, frame, AGE, clean=[block("filter", column=bad, op="<", value="2020-01-15T10:00")])
    lines = export_stata(f.project).splitlines()
    reason = next(line for line in lines if "isn't in the do-file" in line)
    assert reason.startswith("* This run") and "`" not in reason and "$S" not in reason and "*/" not in reason
    assert not any(line.startswith("!") for line in lines)


@pytest.mark.parametrize(
    ("fmt", "kind", "numbers", "lacks"),
    [
        ("xlsx", "text", set(), ["In a column of numbers", "No run uses these", "doubted"]),
        ("xlsx", "numeric", {"x"}, ["In any other column", "No run uses these", "doubted"]),
        ("xlsx", "numeric", set(), ["In any other column"]),
        ("dta", "numeric", {"x"}, ["rename ("]),
    ],
)
def test_a_load_has_no_lines_for_a_kind_of_column_the_file_lacks(fmt, kind, numbers, lacks):
    meta = {"name": f"d.{fmt}", "format": fmt, "hash": "h", "rows": 3, "columns": [{"name": "x", "kind": kind}]}
    meta["reading"] = {"firstRow": 2}
    script = "\n".join(load_lines(meta, Data("dataset_1", fmt, {"x": "x"}, {"x": kind}), numbers))
    assert not [part for part in lacks if part in script]
    assert "@" not in script and "foreach column in x {" in script


def test_a_placeholder_in_the_projects_text_stays_text():
    text = "@title @file @if names @end @@ @"
    script = export_stata({"name": text, "threads": [], "runs": []})
    assert script.startswith(f"* Ceteris do-file for the project {text}.\n*\n")


def test_a_column_keeps_the_type_the_file_gives_it_whatever_the_user_calls_it(tmp_path):
    """A user may retype a column of codes as categorical (5.1), which changes no data."""
    frame = synthetic()
    frame["answer"] = np.where(np.arange(len(frame)) % 3, "None", ".")
    frame["code"] = [f"0{i % 4}" for i in range(len(frame))]
    f = one_run(
        tmp_path,
        frame,
        {
            "outcome": "wage",
            "estimator": {"kind": "ols"},
            "regressors": ["two", "none"],
            "se": "cluster",
            "clusterBy": "firm",
        },
        terms=[dummies(["code"], ["00"], two=["02"]), dummies(["answer"], ["."], none=["None"]) | {"id": "e"}],
    )
    for column in f.project["datasets"][0]["meta"]["columns"]:
        if column["name"] in {"code", "firm", "union"}:
            column["kind"] = "categorical"
    _, stata = check(f)
    loaded = stata.frames["dataset_1"].data
    assert {name for name in loaded if loaded[name].dtype == object} == {"sales", "region", "answer", "code"}
    assert set(loaded.union) == {0, 1}


def test_marking_text_missing_turns_the_rest_into_numbers_only_when_all_are(tmp_path):
    frame = synthetic()
    frame.loc[::20, "sales"] = "."
    first = block("markMissing", columns=["sales"], values=["n/a"])
    spec = {"outcome": "wage", "estimator": {"kind": "ols"}, "regressors": ["age"], "se": "classical"}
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
    spec = {"outcome": "wage", "estimator": {"kind": "ols"}, "regressors": ["age", "s", "w"], "se": "HC2"}
    f.run(
        f.thread(data, {"column": "age"}, small_sample=False),
        "age",
        spec,
        terms=[dummies(["region"], ["north"], s=["sør"], w=["we\nst"])],
    )
    check(f)


AMONG_TEXT = [5, "5", -7.25, 1 / 3, 0.1 + 0.2, 123456.789, 1e15, 3e17, 0.00012345678901234567, "x", None]


def test_an_excel_files_numbers_among_text_are_the_texts_the_app_makes_of_them(tmp_path):
    rng = np.random.default_rng(2)
    rows = [["wage", "code", "sales", "town"]]
    rows += [
        [float(rng.normal(10, 2)), AMONG_TEXT[i % 11], "n/a" if i % 9 == 0 else 100 + i / 7 + 1e-9, AMONG_TEXT[i // 11]]
        for i in range(110)
    ]
    f = Fixture(tmp_path)
    data = f.dataset("mixed.xlsx", "xlsx", xlsx(rows))
    terms = [dummies(["code"], ["x"], five=["5"], third=[repr(1 / 3)], long=[repr(0.1 + 0.2)])]
    clean = [
        block("markMissing", columns=["sales"], values=["n/a"]),
        block("filter", column="code", op="!=", value="-7.25"),
    ]
    spec = {
        "outcome": "wage",
        "estimator": {"kind": "ols"},
        "regressors": ["five", "third", "long", "sales"],
        "se": "cluster",
        "clusterBy": "town",
    }
    thread = f.thread(data, {"term": "d", "dummy": "five"}, small_sample=False)
    f.run(thread, "five", spec, clean=clean, terms=terms)
    script, stata = check(f)
    lines = commands(script)
    assert 'import excel using `"`macval(file)\'"\', cellrange(A2) allstring("%24.16e") clear' in lines
    assert "rename (A B C D) (wage code sales town)" in lines
    assert stata.data.sales[1] == 100 + 1 / 7 + 1e-9
    app = read_file(xlsx(rows), "xlsx").frame.code
    assert stata.frames["dataset_1"].data.code.tolist() == app.fillna("").tolist()
    assert app[8] == "0.00012345678901234567" and app[7] == "3" + "0" * 17


@pytest.mark.parametrize("cell", [1e-5, date(2020, 1, 5)], ids=str)
def test_a_number_the_app_writes_with_an_exponent_and_a_date_among_text_stop_a_step_that_uses_them(tmp_path, cell):
    """Stata gives the date as its number, or in the words of its own format."""
    rows = [[float(x), i % 7, [cell, "x", 5][i % 3]] for i, x in enumerate(np.random.default_rng(3).normal(10, 2, 60))]
    f = Fixture(tmp_path)
    data = f.dataset("d.xlsx", "xlsx", xlsx([["wage", "age", "code"], *rows]))
    thread, spec = (
        f.thread(data, {"column": "age"}, small_sample=False),
        {"outcome": "wage", "estimator": {"kind": "ols"}, "regressors": ["age"], "se": "HC1"},
    )
    f.run(thread, "age", spec)
    check(f)
    f.run(thread, "age", spec, clean=[block("dropDuplicates")])
    stops(f, UNSURE)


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
    """An error among numbers is missing; among text Stata can't tell it from the same text, so using it stops."""
    rng = np.random.default_rng(6)
    rows = [[float(x), i % 7, i % 2, ["a", "b"][i % 2]] for i, x in enumerate(rng.normal(10, 2, 60))]
    cells = {f"C{i + 2}": ("b", str(i % 2)) for i in range(60)} | {"B4": ("e", "#N/A"), "B9": ("e", "#DIV/0!")}
    f = Fixture(tmp_path)
    data = f.dataset("cells.xlsx", "xlsx", special(cells, xlsx([["wage", "age", "union", "side"], *rows])))
    spec = {"outcome": "wage", "estimator": {"kind": "ols"}, "regressors": ["age", "union"], "se": "HC1"}
    f.run(f.thread(data, {"column": "age"}, small_sample=False), "age", spec)
    _, stata = check(f)
    assert stata.runs[1][0]["n"] == 58
    # A true cell among numbers or text can't be told from the text.
    for name, cell in (("C", "union"), ("D", "side")):
        f = Fixture(tmp_path / cell)
        some = {f"{name}{i + 2}": ("b", "1") for i in range(0, 60, 3)}
        numbers = [[*row[:3], row[1] if name == "C" else row[3]] for row in rows]
        for i in range(0, 60, 3):
            numbers[i][3] = 1
            numbers[i][2] = 1
        data = f.dataset(f"{cell}.xlsx", "xlsx", special(some, xlsx([["wage", "age", "union", "side"], *numbers])))
        thread = f.thread(data, {"column": "age"}, small_sample=False)
        f.run(thread, "age", spec | {"regressors": ["age"]})
        check(f)
        f.run(thread, "age", spec | {"regressors": ["age"]}, clean=[block("dropMissing", columns=[cell])])
        stops(f, UNSURE)
    rows[5][3] = "#N/A"
    f = Fixture(tmp_path / "text")
    data = f.dataset("cells.xlsx", "xlsx", xlsx([["wage", "age", "union", "side"], *rows]))
    thread = f.thread(data, {"column": "age"}, small_sample=False)
    f.run(thread, "age", spec)
    check(f)
    f.run(thread, "age", spec, clean=[block("dropDuplicates")])
    stops(f, UNSURE)


def excel_run(folder, cells: list, spec: dict, clean: list, *, kind: str | None = None) -> Fixture:
    """A run on a workbook whose column x holds the cells: a Python bool is a true or false cell, a str is text."""
    wage = np.random.default_rng(4).normal(10, 2, len(cells))
    rows = [
        [float(w), i % 7, int(c) if isinstance(c, bool) else c]
        for i, (w, c) in enumerate(zip(wage, cells, strict=True))
    ]
    truth = {f"C{i + 2}": ("b", str(int(c))) for i, c in enumerate(cells) if isinstance(c, bool)}
    f = Fixture(folder)
    data = f.dataset("d.xlsx", "xlsx", special(truth, xlsx([["wage", "age", "x"], *rows])))
    f.run(f.thread(data, {"column": "age"}, small_sample=False), "age", spec, clean=clean)
    if kind:
        retype(f, x=kind)
    return f


@pytest.mark.parametrize("kind", ["categorical", "numeric"])
def test_an_excel_column_that_clean_made_numbers_loaded_as_text_whatever_type_it_was_given_since(tmp_path, kind):
    def mark(*values: str) -> dict:
        return block("markMissing", columns=["x"], values=list(values))

    with_x = AGE | {"regressors": ["age", "x"]}
    truth = [[True, "n/a", 2, 3, 4][i % 5] for i in range(60)]
    stops(excel_run(tmp_path / "truth", truth, with_x, [mark("n/a", "TRUE")], kind=kind), UNSURE)
    error = [["#N/A", "n/a", 2, 3, 4][i % 5] for i in range(60)]
    clean = [
        block("rename", **{"from": "x", "to": "z"}),
        block("filter", column="z", op="!=", value="n/a"),
        block("markMissing", columns=["z"], values=["#N/A"]),
    ]
    stops(excel_run(tmp_path / "error", error, AGE, clean, kind=kind), UNSURE)
    # Nothing in it is in doubt here, so it loads as text, is marked and is numbers.
    check(excel_run(tmp_path / "plain", [["n/a", 2, 3][i % 3] for i in range(60)], with_x, [mark("n/a")], kind=kind))
    # The step that made it numbers is gone, and the type stayed.
    by_x = AGE | {"se": "cluster", "clusterBy": "x"}
    f = excel_run(tmp_path / "gone", truth, by_x, [], kind=kind)
    stops(f, UNSURE)
    f.project["runs"][0]["spec"] = AGE
    Stata(f.folder).run(export_stata(f.project))


def test_a_step_that_is_off_or_marks_a_number_doesnt_change_how_an_excel_column_loads(tmp_path):
    cells = [i % 3 == 0 for i in range(60)]
    off = block("markMissing", columns=["x"], values=["n/a"]) | {"enabled": False}
    number = block("markMissing", columns=["x"], values=[4, "inf"])
    check(excel_run(tmp_path, cells, AGE | {"regressors": ["age", "x"]}, [off, number], kind="numeric"))


@pytest.mark.parametrize(
    ("cells", "marked"),
    [
        ([True, "False", "True"], "False"),
        ([False, "true"], "true"),
        ([date(2020, 1, 2), 1, 2, 3], "2020-01-02"),
        ([date(2020, 1, 2), 1, 2, "03"], "2020-01-02"),
    ],
    ids=["true cells and text", "a false cell and text", "a date among numbers", "and among their text"],
)
def test_excel_cells_the_app_reads_as_text_and_stata_as_numbers_stop_a_comparison(tmp_path, cells, marked):
    clean = [block("markMissing", columns=["x"], values=[marked]), block("dropMissing", columns=["x"])]
    f = excel_run(tmp_path, (cells * 60)[:60], AGE, clean)
    assert next(iter(f.expected.values()))["result"]["n"] < 60
    stops(f, f"{UNSURE}|%td")


@pytest.mark.parametrize("cell", ["#N/A", "TRUE", "FALSE", 5e-5, date(2020, 1, 5)], ids=str)
def test_one_cell_in_doubt_is_enough_to_stop_a_step_that_uses_its_excel_column(tmp_path, cell):
    stops(excel_run(tmp_path, [cell, *["a", "b"] * 30], AGE, [block("dropMissing", columns=["x"])]), UNSURE)


def test_one_date_cell_among_numbers_and_text_that_reads_as_one_is_enough_to_stop_a_cluster(tmp_path):
    cells = [date(2020, 1, 5), *[1, 2, "03"] * 20]
    f = excel_run(tmp_path, cells, AGE | {"se": "cluster", "clusterBy": "x"}, [])
    stops(f, UNSURE)
    f.project["runs"][0]["spec"] = AGE
    Stata(f.folder).run(export_stata(f.project))


@pytest.mark.parametrize("cells", [[False, *[1, 2, 3] * 20], [2, *[True, False] * 30]], ids=["false", "a number"])
@pytest.mark.parametrize("kind", ["categorical", "numeric"])
def test_one_true_or_false_among_numbers_or_one_number_among_them_stops_a_run_that_uses_it(tmp_path, cells, kind):
    """Under a number type too, which stays when the step that took them out is gone."""
    stops(excel_run(tmp_path, cells, AGE | {"se": "cluster", "clusterBy": "x"}, [], kind=kind), UNSURE)


def test_a_ten_thousandth_among_text_is_its_text(tmp_path):
    clean = [block("filter", column="x", op="!=", value="0.0001")]
    _, stata = check(excel_run(tmp_path / "small", [1e-4, *["a", "b"] * 30], AGE, clean))
    assert stata.runs[1][0]["n"] == 60


CELLS = [
    ["01", "1", None],
    [" 5", "6\t", 7.5],
    ["5", 5, "x"],
    ["1e3", "+2", ".5"],
    ["TRUE", "FALSE", None],
    ["true", "False", "TRUE"],
    ["10000000000000007", "10000000000000008", "3"],
    ["10000000000000007", "10000000000000008", None],
    ["10000000000000007", "10000000000000008", "2.5"],
    ["100000000000000000000007", "100000000000000000000008", "3"],
    ["100000000000000000000007", "100000000000000000000008", None],
    [1e17, 3e15, 12.0],
    [-5, 0.1, "x"],
    ["n/a", ".", "-"],
    ["1,5", "2", "3"],
    ["\u00a05", "6", "7"],
]


# Long whole numbers beside something else, which an Excel file's load can't be sure to read as the app does.
UNLIKE = [cells for cells in CELLS if str(cells[0]).endswith("0007") and cells[2] != "3"]
# And two ways of writing true, which are one value or two.
UNLIKE.append(["true", "False", "TRUE"])


@pytest.mark.parametrize("fmt", ["csv", "xlsx"])
@pytest.mark.parametrize("cells", CELLS, ids=repr)
def test_a_column_loads_with_the_type_and_the_different_values_it_has_in_the_app(tmp_path, cells, fmt):
    rows = [[float(i % 7), i % 4, cells[i % 3]] for i in range(30)]
    text = pd.DataFrame(rows, columns=["y", "x", "z"]).to_csv(index=False).encode()
    data = text if fmt == "csv" else xlsx([["y", "x", "z"], *rows])
    f = Fixture(tmp_path)
    thread = f.thread(f.dataset(f"d.{fmt}", fmt, data), {"column": "x"}, small_sample=False)
    f.run(thread, "x", {"outcome": "y", "estimator": {"kind": "ols"}, "regressors": ["x"], "se": "classical"})
    _, stata = check(f)
    app, there = read_file(data, fmt).frame.z, stata.frames["dataset_1"].data.z.replace("", None)
    unsure = stata.frames["dataset_1"].chars.get(("z", "ceteris_unsure"))
    assert (unsure == "any") == (fmt == "xlsx" and cells in UNLIKE)
    if unsure != "any":
        assert there.isna().tolist() == app.isna().tolist()
        assert pd.factorize(there)[0].tolist() == pd.factorize(app)[0].tolist()
    if not unsure:
        assert (
            there.tolist() == pytest.approx(app.tolist(), nan_ok=True)
            if there.dtype == float
            else (there == app)[app.notna()].all()
        )


def test_an_xls_loads(tmp_path):
    f = Fixture(tmp_path)
    data = f.dataset("synthetic.xls", "xls", XLS.read_bytes())
    f.run(
        f.thread(data, {"column": "educ"}, small_sample=True),
        "educ",
        {"outcome": "wage", "estimator": {"kind": "ols"}, "regressors": ["educ"], "se": "HC1"},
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
    terms = [dummies(["region"], ["north"], south=["south"]), dummies(["partly"], ["no"], seven=["7"]) | {"id": "p"}]
    spec = {
        "outcome": "wage",
        "estimator": {"kind": "ols"},
        "regressors": ["share", "south", "seven"],
        "se": "cluster",
        "clusterBy": "hired",
    }
    thread = f.thread(data, {"column": "share"}, small_sample=False)
    f.run(thread, "share", spec, clean=clean, terms=terms)
    # The dates of a .dta file are numbers in Stata, so this run can't be written, and the next one still is.
    f.run(
        thread, "share", spec, clean=[*clean, block("filter", column="hired", op=">", value="2020-01-05")], terms=terms
    )
    robust = {"outcome": "wage", "estimator": {"kind": "ols"}, "regressors": spec["regressors"], "se": "HC1"}
    f.run(thread, "share", robust, clean=clean, terms=terms)
    script = export_stata(f.project)
    reason = "one of its steps compares hired with a date, and Stata may hold its dates as numbers."
    assert f"* This run isn't in the do-file: {reason}" in script
    assert body(script, 2) == []
    for line in ("char define `column'[ceteris_stored] `: type `column''", "recast double `column'"):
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
    dta = Data("dataset_1", "dta", {}, {})
    assert "float(-16777217)" in _as_stored(dta, "x", -(2**24) - 1)
    assert _as_stored(dta, "x", 2**24) == "16777216" and "float(16777217)" in _as_stored(dta, "x", 2**24 + 1)
    assert set(stata.frames["dataset_1"].data.partly) == {"no", "yes", "7"}


@pytest.mark.parametrize("version", [114, 118, 119])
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
    spec = {"outcome": "wage", "estimator": {"kind": "ols"}, "regressors": ["age", "east"], "se": "HC1"}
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
    spec = {"outcome": "wage", "estimator": {"kind": "ols"}, "regressors": ["age"], "se": "HC1"}
    first, second = (f.thread(data, {"column": "age"}, small_sample=False) for data in (csv, dta))
    f.run(first, "age", spec)
    f.run(second, "age", spec, clean=[block("filter", column="hired", op=">", value="2020-01-05")])
    f.run(second, "age", spec | {"se": "HC2"}, clean=[block("filter", column="hired", op=">", value="2020-01-05")])
    f.run(first, "age", spec | {"se": "HC3"})
    stata = Stata(tmp_path).run(export_stata(f.project))
    assert (stata.runs[2], stata.runs[3], stata.runs[4][0]["n"]) == ([], [], 236)


def test_the_do_file_stops_when_stata_reads_another_shape_or_leaves_a_regressor_out(everything):
    script = export_stata(everything.project)
    with pytest.raises(StataError, match="exit 459"):
        Stata(everything.folder).run(script.replace("ceteris_counts 236", "ceteris_counts 235"))
    with pytest.raises(StataError, match="exit 459"):
        Stata(everything.folder).run(script.replace("generate double age2 = age^2", "generate double age2 = age * 2"))


@pytest.mark.parametrize("kind", ["ols", "fe", "2sls"])
def test_a_smaller_model_stata_would_fit_to_the_end_stops_at_the_regressor_it_leaves_out(tmp_path, kind):
    """Nothing after these models needs the regressor back, so the stop alone keeps Stata's other model out."""
    more = {"fe": {"unit": "nr"}, "2sls": {"endogenous": "x", "instruments": ["trend"]}}.get(kind, {})
    spec = {"outcome": "y", "regressors": ["x", "z"], "estimator": {"kind": kind} | more, "se": "classical"}
    f = one_run(tmp_path, small_panel(5), spec)
    script, _ = check(f)
    spoiled = re.sub(r"^((?:regress|xtreg|ivregress 2sls) y )", r"replace z = 2 * x\n\1", script, count=1, flags=re.M)
    assert spoiled != script
    stata = Stata(f.folder)
    with pytest.raises(StataError, match="exit 459"):
        stata.run(spoiled)
    assert "Stata left out a regressor as collinear" in stata.runs[1][-1]["error"]


@pytest.mark.parametrize("se", ["classical", "cluster"])
@pytest.mark.parametrize("stage", ["x", "y"])
def test_a_smaller_first_stage_or_reduced_form_stops_at_the_regressor_stata_leaves_out(tmp_path, stage, se):
    """Stata would leave out w, which neither the instrument's test nor anything after it needs back."""
    frame = small_panel(5)
    frame["w"] = np.random.default_rng(6).normal(size=len(frame))
    estimator = {"kind": "2sls", "endogenous": "x", "instruments": ["trend"]}
    spec = {"outcome": "y", "regressors": ["x", "z", "w"], "estimator": estimator, "se": se}
    spec |= {"clusterBy": "nr"} if se == "cluster" else {}
    f = one_run(tmp_path, frame, spec)
    script, _ = check(f)
    quietly, options = ("quietly ", ", vce(cluster nr)") if se == "cluster" else ("", "")
    model = f"\n{quietly}regress {stage} z w trend if e(sample){options}\n"
    restored = "quietly estimates restore ceteris_model\n"
    before, found, after = script.partition(model)
    assert found
    # Collinear in this one regression alone, so the other's own stop can't be the one that ends the file.
    before += "\ngenerate double held = w\nreplace w = 2 * z"
    stata = Stata(f.folder)
    # Past a stop that is gone, clustered SEs meet a matrix with no inverse.
    with pytest.raises((StataError, np.linalg.LinAlgError)):
        stata.run(before + model + after.replace(restored, restored + "replace w = held\n", 1))
    assert "Stata left out a regressor as collinear" in stata.runs[1][-1].get("error", "")


def test_a_hausman_test_asked_of_a_model_with_no_units_is_refused(tmp_path):
    f = hausman_run(tmp_path, small_panel(4), ["x", "z"], kind="fe")
    f.project["runs"][0]["spec"]["estimator"] = {"kind": "ols"}
    with pytest.raises(EngineError, match="Hausman"):
        export_stata(f.project)


def retype(f: Fixture, **kinds: str) -> None:
    """The types the user gave the columns: any may become categorical, text or a date, and no data changes (5.1)."""
    for data in f.project["datasets"]:
        for column in data["meta"]["columns"]:
            column["kind"] = kinds.get(column["name"], column["kind"])


UNSURE = "exit 459"


def stops(f: Fixture, why: str = "assertion is false") -> None:
    with pytest.raises(StataError, match=why):
        Stata(f.folder).run(export_stata(f.project))


def test_runs_that_take_turns_each_use_their_own_dataset_steps_terms_and_estimand(tmp_path):
    f = Fixture(tmp_path)
    first, second = synthetic(), synthetic().assign(wage=lambda x: x.wage**2)
    csvs = [f.dataset(name, "csv", x.to_csv(index=False).encode()) for name, x in (("a.csv", first), ("b.csv", second))]
    a, b = f.thread(csvs[0], {"column": "x"}, small_sample=False), f.thread(csvs[1], {"column": "x"}, small_sample=True)
    square, cube = (
        [{"id": "p", "name": "x", "kind": "power", "inputs": ["age"], "params": {"power": n}}] for n in (2, 3)
    )
    clean = [block("dropMissing", columns=["score", "region"]), block("filter", column="age", op="<", value=60)]
    spec = {"outcome": "wage", "estimator": {"kind": "ols"}, "regressors": ["x", "tenure"], "se": "HC1"}
    for thread, terms, steps in [
        (a, square, clean),
        (a, cube, clean),
        (b, square, clean),
        (a, square, clean),
        (b, cube, ()),
    ]:
        f.run(thread, "x", spec, terms=terms, clean=steps)
    check(f)


def test_a_rename_in_one_run_leaves_the_next_runs_columns_alone(tmp_path):
    f = Fixture(tmp_path)
    data = f.dataset("x.csv", "csv", synthetic().to_csv(index=False).encode())
    thread = f.thread(data, {"column": "tenure"}, small_sample=False)
    renamed = [block("rename", **{"from": "tenure", "to": "years"}), block("dropDuplicates")]
    f.run(thread, "years", AGE | {"regressors": ["years"]}, clean=renamed)
    f.run(thread, "tenure", AGE | {"regressors": ["tenure"]}, clean=[block("dropDuplicates")])
    check(f)


def test_a_labelled_file_keeps_its_first_duplicate_and_so_its_row_numbers(tmp_path):
    rng = np.random.default_rng(11)
    frame = pd.DataFrame({"wage": rng.normal(10, 2, 30), "side": rng.choice(np.array([1, 2], "int8"), 30)})
    frame = pd.concat([frame, frame], ignore_index=True)
    f = Fixture(tmp_path)
    data = f.dataset("d.dta", "dta", stored(frame, value_labels={"side": {1: "east", 2: "west"}}))
    spec = {
        "outcome": "wage",
        "estimator": {"kind": "ols"},
        "regressors": ["west"],
        "se": "HC1",
        "excludeRows": [0, 4, 31],
    }
    terms = [dummies(["side"], ["east"], west=["west"])]
    f.run(
        f.thread(data, {"column": "west"}, small_sample=False),
        "west",
        spec,
        clean=[block("dropDuplicates")],
        terms=terms,
    )
    _, stata = check(f)
    assert stata.runs[1][0]["n"] == 28


def test_both_scripts_number_the_rows_a_run_leaves_out_from_1_as_the_app_does(tmp_path):
    frame = synthetic()[["wage", "age"]]
    spec = {"outcome": "wage", "regressors": ["age"], "se": "classical", "excludeRows": [0, 4, 31]}
    fixtures = []
    for kind in ("ols", "fe", "2sls"):
        estimator = {"kind": kind}
        if kind == "fe":
            estimator["unit"] = "unit"
        if kind == "2sls":
            estimator |= {"endogenous": "age", "instruments": ["z"]}
        own = frame.assign(unit=np.arange(len(frame)) // 5, z=frame.age + np.arange(len(frame)) % 7)
        fixtures.append(one_run(tmp_path / kind, own, spec | {"estimator": estimator}))
    for f in fixtures:
        do_file, _ = check(f)
        script, rerun = f.rerun()
        assert "replace ceteris_kept = 0 if inlist(ceteris_row, 1, 5, 32)" in do_file
        assert ", without rows 1, 5, 32\n" in script and "exclude=[1, 5, 32]" in script
        assert ", without rows 1, 5, 32\n" in printed(f)
        same(rerun["run-0"], f.expected["run-0"])


def test_steps_on_several_columns_and_values_reach_each(tmp_path):
    frame = synthetic()[["wage", "age", "tenure"]].round(0)
    frame["one"], frame["two"] = (np.where(np.arange(len(frame)) % n, frame.age % 9, -n) for n in (7, 5))
    frame["one"] = frame.one.where(np.arange(len(frame)) % 11 > 0, -8)
    clean = [
        block("markMissing", columns=["one", "two"], values=[-7, -5, -8]),
        block("rename", **{"from": "tenure", "to": "years"}),
        block("dropDuplicates"),
        block("dropMissing", columns=["one", "two"]),
    ]
    spec = {"outcome": "wage", "estimator": {"kind": "ols"}, "regressors": ["age", "years"], "se": "HC1"}
    check(one_run(tmp_path, frame, spec, clean=clean))


def test_numbers_and_truth_written_in_other_ways_load_as_the_app_loads_them(tmp_path):
    frame = synthetic()[["wage", "age"]]
    ways = [" 5", "+5", ".5", "5.", "1e1", "-2E-1", "\t7 ", "8\t", "-.25"]
    frame["x"] = [ways[i % len(ways)] for i in range(len(frame))]
    frame["lower"] = [["true", "false", ""][i % 3] for i in range(len(frame))]
    frame["upper"] = [["TRUE", "FALSE", "True", "False"][i % 4] for i in range(len(frame))]
    spec = {
        "outcome": "wage",
        "estimator": {"kind": "ols"},
        "regressors": ["age", "x", "lower", "upper"],
        "se": "classical",
    }
    _, stata = check(one_run(tmp_path, frame, spec))
    assert stata.runs[1][0]["n"] < len(frame)
    # A column of commas and not only numbers stays text, whatever its other values are.
    frame["x"] = ["1,5", *frame.x[1:]]
    _, stata = check(one_run(tmp_path / "text", frame, spec | {"regressors": ["age"]}))
    assert stata.data.x.dtype == object


@pytest.mark.parametrize("digits", [15, 16, 17, 18, 19, 20, 24])
def test_long_whole_numbers_stay_as_many_different_ones_as_in_the_app(tmp_path, digits):
    """Past 2^53 a double would make one cluster, and one row, of several."""
    frame = synthetic()[["wage", "age", "tenure"]]
    start = 10 ** (digits - 1) + 7
    frame["home"] = [str(start + i % 40) for i in range(len(frame))]
    clean = [block("dropDuplicates")]
    spec = {
        "outcome": "wage",
        "estimator": {"kind": "ols"},
        "regressors": ["age"],
        "se": "cluster",
        "clusterBy": "home",
    }
    _, stata = check(one_run(tmp_path, frame, spec, clean=clean))
    assert stata.data.home.nunique() == 40
    assert (stata.data.home.dtype == object) == (digits > 16)


# The app's own load warns of the square of such a number.
@pytest.mark.filterwarnings("ignore::RuntimeWarning")
def test_a_number_too_large_for_stata_stops_the_file(tmp_path):
    frame = synthetic()[["wage", "age"]]
    frame["x"] = ["1e308", *["1"] * (len(frame) - 1)]
    stops(
        one_run(tmp_path, frame, {"outcome": "wage", "estimator": {"kind": "ols"}, "regressors": ["age"], "se": "HC1"})
    )


def test_infinity_among_an_excel_file_s_text_numbers_keeps_them_text_as_in_the_app(tmp_path):
    f = excel_run(tmp_path, ["inf", "5", 7] * 20, AGE, [])
    _, stata = check(f)
    assert stata.frames["dataset_1"].data.x.tolist() == ["inf", "5", "7"] * 20


STYLE = {"decimal": ".", "thousands": None, "currency": False, "percent": False}
# How a column of text is written and what Read as number was told of it. Among the values are some that a rule taking
# characters out wherever they stand would read as other numbers.
WRITTEN = {
    "dollars": (STYLE | {"thousands": ",", "currency": True}, lambda i: ["$", "-$", "$ -", "+$"][i % 4] + f"{i},234.5"),
    "euros": (STYLE | {"decimal": ",", "thousands": ".", "currency": True}, lambda i: f" {i}.050,{i % 7} \u20ac"),
    "francs": (STYLE | {"thousands": "'"}, lambda i: f"{i}{chr(39) if i % 2 else chr(0x2019)}100.25"),
    "spaces": (STYLE | {"decimal": ",", "thousands": " "}, lambda i: f"{i}{[' ', chr(0xA0), chr(0x202F)][i % 3]}100,5"),
    "shares": (STYLE | {"percent": True}, lambda i: f"{i}.5 %"),
    "codes": (STYLE, lambda i: f"{i * 37 % 100:03}"),
    "minus": (STYLE, lambda i: ["\u2212", "-", "+", ""][i % 4] + ["00.5", ".25", f"{i}.", "0"][i // 4 % 4]),
    "decimals": (STYLE | {"decimal": ","}, lambda i: f"0{i},{i % 9}"),
}


@pytest.mark.parametrize("written", WRITTEN)
@pytest.mark.parametrize("fmt", ["csv", "xlsx", "dta"])
def test_text_read_as_numbers_is_the_numbers_the_app_reads(tmp_path, written, fmt):
    style, text = WRITTEN[written]
    frame = synthetic()[["wage", "age"]].head(60)
    frame["paid"] = [text(i) if i % 11 else "" for i in range(60)]
    f = Fixture(tmp_path)
    if fmt == "dta":
        data = stored(frame, version=118)
    else:
        rows = [["wage", "age", "paid"], *([w, a, p or None] for w, a, p in frame.itertuples(index=False))]
        data = xlsx(rows) if fmt == "xlsx" else frame.to_csv(index=False).encode()
    thread = f.thread(f.dataset(f"d.{fmt}", fmt, data), {"column": "paid"}, small_sample=False)
    clean = [
        block("readNumber", columns=["paid"], **style),
        block("filter", column="paid", op="!=", value=0),
    ]
    f.run(thread, "paid", AGE | {"regressors": ["paid"]}, clean=clean)
    _, stata = check(f)
    frame["paid"] = frame.paid.replace("", None)
    kept = apply_pipeline(read_file(data, fmt).frame, clean)[0]
    assert stata.data.paid.tolist() == kept.paid.tolist()


@pytest.mark.parametrize("value", ["1.5,0", "1.00,5", "$5", "5%", "5 000", "x"])
def test_a_value_that_isnt_written_as_the_step_says_stops_the_do_file(tmp_path, value):
    """The app read another file than this one, or read it otherwise."""
    frame = synthetic()[["wage", "age"]].head(60)
    frame["paid"] = [f"{i}.000,5" for i in range(60)]
    style = STYLE | {"decimal": ",", "thousands": "."}
    f = one_run(tmp_path, frame, AGE | {"regressors": ["paid"]}, clean=[block("readNumber", columns=["paid"], **style)])
    check(f)
    path = next(tmp_path.rglob("x.csv"))
    path.write_text(path.read_text().replace(',"7.000,5"\n', f',"{value}"\n'))
    stops(f, r"assertion is false: paid == .* \| ustrregexm")


def test_a_column_a_step_reads_as_numbers_stays_as_it_is_when_it_holds_numbers(tmp_path):
    frame = synthetic()[["wage", "age"]]
    f = one_run(tmp_path, frame, AGE, clean=[block("readNumber", columns=["age"], **STYLE | {"decimal": ","})])
    check(f)


def test_an_excel_column_read_as_numbers_loads_as_text_whatever_type_it_was_given_since(tmp_path):
    """An error cell among text is a value there, and none in a column of numbers."""
    rows = [["wage", "age", "paid"], *([float(10 + i % 7), i % 5, f"{i}%"] for i in range(60))]
    f = Fixture(tmp_path)
    data = f.dataset("e.xlsx", "xlsx", xlsx(rows))
    retype(f, paid="numeric")
    clean = [block("readNumber", columns=["paid"], **STYLE | {"percent": True})]
    f.run(f.thread(data, {"column": "paid"}, small_sample=False), "paid", AGE | {"regressors": ["paid"]}, clean=clean)
    assert "ceteris_paid" not in check(f)[0]
    path = next(tmp_path.rglob("e.xlsx"))
    rows[3][2] = 1
    path.write_bytes(special({"C4": ("e", "#N/A")}, xlsx(rows)))
    stops(f, UNSURE)


@pytest.mark.parametrize(("key", "value"), [("decimal", '"'), ("thousands", "`"), ("thousands", ".")])
def test_a_way_of_writing_numbers_that_isnt_one_never_reaches_the_do_file(tmp_path, key, value):
    frame = synthetic()[["wage", "age"]].assign(paid="$5")
    clean = [block("readNumber", columns=["paid"], **STYLE | {"currency": True})]
    f = one_run(tmp_path, frame, AGE, clean=clean)
    clean[0]["params"][key] = value
    with pytest.raises(EngineError, match="can't be written with"):
        export_stata(f.project)


def titled(separator: str = ",", above: str = "Table 1. Wages; by age, 2020") -> bytes:
    """A title, a blank line, two rows of names, the second filling what the first leaves out, and the data."""
    frame = synthetic()[["wage", "age", "tenure", "region"]]
    rows = [["pay", "", "pay", "", ""], ["", "age", "", "", " in  town "]]
    lines = [separator.join(row) for row in rows]
    lines += [separator.join(map(str, row)) for row in frame.assign(town=1).itertuples(index=False)]
    return (f'"{above}"\n\n' + "\n".join(lines) + "\n").encode()


@pytest.mark.parametrize("separator", [",", ";", "\t", "|"])
@pytest.mark.parametrize("encoding", ["utf-8", "utf-8-sig", "utf-16", "cp1252"])
@pytest.mark.parametrize("blank_lines", [False, True])
def test_a_csv_with_a_title_or_two_rows_of_names_loads_from_its_first_data_row(
    tmp_path, separator, encoding, blank_lines
):
    f = Fixture(tmp_path)
    data = f.dataset("t.csv", "csv", titled(separator, "Löhne").decode().encode(encoding), first_row=5)
    names = [column["name"] for column in f.project["datasets"][0]["meta"]["columns"]]
    assert names == ["pay", "age", "pay.1", "Unnamed: 3", " in  town "]
    f.run(f.thread(data, {"column": "age"}, small_sample=False), "age", AGE | {"outcome": "pay"})
    script, _ = check(f)
    stata = Stata(tmp_path)
    stata.blank_lines = blank_lines
    stata.run(script)
    assert len(stata.runs) == 1 and stata.frames["dataset_1"].data.pay.tolist() == synthetic().wage.tolist()


def test_names_on_two_rows_after_a_byte_order_mark_load(tmp_path):
    f = Fixture(tmp_path)
    rows = synthetic()[["wage", "age"]].to_csv(index=False, header=False)
    data = f.dataset("t.csv", "csv", ('\ufeff"wage",\n,"age"\n' + rows).encode(), first_row=3)
    f.run(f.thread(data, {"column": "age"}, small_sample=False), "age", AGE)
    check(f)


def test_a_csv_that_starts_with_blank_lines_loads(tmp_path):
    f = csv_run(tmp_path, b"\n\n" + synthetic().to_csv(index=False).encode())
    assert f.project["datasets"][0]["meta"]["reading"]["firstRow"] == 4
    check(f)


def test_a_title_with_more_cells_than_columns_loads(tmp_path):
    f = Fixture(tmp_path)
    csv_data = b"Table 1,2020,by age\n" + synthetic()[["wage", "age"]].to_csv(index=False).encode()
    f.run(f.thread(f.dataset("t.csv", "csv", csv_data, 3), {"column": "age"}, small_sample=False), "age", AGE)
    check(f)


@pytest.mark.parametrize("blank_lines", [False, True])
def test_a_titled_csv_whose_names_or_rows_arent_the_apps_stops(tmp_path, blank_lines):
    f = Fixture(tmp_path)
    data = f.dataset("t.csv", "csv", titled(), first_row=5)
    f.run(f.thread(data, {"column": "age"}, small_sample=False), "age", AGE | {"outcome": "pay"})
    script = export_stata(f.project)
    path = next(tmp_path.rglob("t.csv"))
    whole = path.read_text()
    names, counts = "The rows above the data don't give column", "Ceteris read 236 rows and 5 columns"
    changed = {
        "a name": (whole.replace(",age,", ",years,"), names),
        "a column with no name": (whole.replace("pay,,pay,,", "pay,,pay,more,"), names),
        "one row fewer": (whole.rstrip("\n").rpartition("\n")[0], names),
        "one row more": (whole + "1,2,3,west,1\n", names),
        "nothing above the data": ("\n".join(whole.splitlines()[4:]), names),
        "too few rows": ("\n".join(whole.splitlines()[5:]), counts),
        "a value past the names": (whole.rstrip("\n") + ",7\n", counts),
    }
    for what, (text, why) in changed.items():
        path.write_text(text)
        stata = Stata(tmp_path)
        stata.blank_lines = blank_lines
        with pytest.raises(StataError, match="exit 459"):
            stata.run(script)
        assert not stata.runs.get(1), what
        assert why in stata.runs[0][0]["error"], what


def test_a_blank_line_stata_counts_among_a_titled_files_rows_stops_it_though_the_names_still_match(tmp_path):
    f = Fixture(tmp_path)
    rows = synthetic()[["wage", "age"]].to_csv(index=False, header=False).splitlines()
    text = "\n".join(["Table 1", "wage,age", ",", *rows[:9], "", *rows[9:]]) + "\n"
    f.run(f.thread(f.dataset("t.csv", "csv", text.encode(), 3), {"column": "age"}, small_sample=False), "age", AGE)
    check(f)
    stata = Stata(tmp_path)
    stata.blank_lines = True
    with pytest.raises(StataError, match="assertion is false: _N < 3"):
        stata.run(export_stata(f.project))


def test_an_excel_file_loads_from_its_first_data_row(tmp_path):
    rng = np.random.default_rng(6)
    rows = [["Table 1", None, None], [None] * 3, ["pay", None, "x"], [None, "age", "in 2020"]]
    rows += [[float(w), i % 7, "n/a" if i == 5 else i % 5] for i, w in enumerate(rng.normal(10, 2, 60))]
    f = Fixture(tmp_path)
    data = f.dataset("t.xlsx", "xlsx", xlsx(rows), first_row=5)
    names = [column["name"] for column in f.project["datasets"][0]["meta"]["columns"]]
    assert names == ["pay", "age", "in 2020"]
    clean = [block("markMissing", columns=["in 2020"], values=["n/a"])]
    spec = AGE | {"outcome": "pay", "regressors": ["age", "in 2020"]}
    f.run(f.thread(data, {"column": "age"}, small_sample=False), "age", spec, clean=clean)
    script, stata = check(f)
    assert script.count("cellrange(A5)") == 2 and stata.runs[1][0]["n"] == 59


@pytest.mark.parametrize("size", [1e-69, 1e-30, 1e30, 1e69])
@pytest.mark.parametrize("kind", ["ols", "fe", "re"])
def test_an_effect_of_any_size_stata_can_hold_is_printed_in_full(tmp_path, kind, size):
    """Coefficients of 1e-138 to 1e138, of a small sample and beside a square."""
    frame = small_panel(3)
    frame["y"], frame["x"] = frame.y / 10 * size, frame.x / 10 / size
    square = {"id": "p", "name": "x2", "kind": "power", "inputs": ["x"], "params": {"power": 2}}
    spec = panel_spec(kind, ["x"], "classical", "y")
    spec |= {"estimator": {"kind": "ols"}, "se": "HC1"} if kind == "ols" else {}
    f = one_run(tmp_path, frame, spec, terms=[square], small=True)
    check(f)
    if 1e-40 < size < 1e40:
        f.run(f.project["threads"][0]["id"], "x", spec | {"regressors": ["x", "x2"]}, terms=[square])
        check(f)


@pytest.mark.parametrize("column", ["y", "x"])
@pytest.mark.parametrize("size", [1e-80, 1e80])
def test_a_variable_whose_square_statas_variances_cant_hold_stops_the_do_file(tmp_path, column, size):
    f = one_run(tmp_path, small_panel(3).assign(**{column: lambda d: d[column] * size}), AGE | MODEL_XY)
    stops(f, UNSURE)


MODEL_XY = {"outcome": "y", "regressors": ["x"]}


def test_a_variable_that_is_0_or_missing_everywhere_isnt_too_small(tmp_path):
    script = export_stata({"name": "", "threads": [], "runs": []})
    stata = Stata(tmp_path).run(script)
    stata.frame.data = pd.DataFrame({"zero": [0.0, 0.0], "none": [np.nan, np.nan]})
    stata.run("ceteris_sized zero none")
    assert not stata.runs
    stata.frame.data = pd.DataFrame({"below": [-1e80, 1.0]})
    with pytest.raises(StataError):
        stata.run("ceteris_sized below")


def test_no_scalar_of_the_do_files_has_a_matrixs_name():
    """Stata keeps them in one place, so making one would end the other, in whichever order runs come."""
    script = export_stata({"name": "", "threads": [], "runs": []})
    scalars = set(re.findall(r"\bscalar (ceteris_\w+)", script))
    made = re.findall(r"\bmatrix (?:accum )?(ceteris_\w+)|\bmatrix (?:symeigen|svd) (.*) = ", script)
    matrices = {name for own, several in made for name in (own or several).split()}
    assert {"ceteris_effect", "ceteris_rest"} <= scalars and {"ceteris_gap", "ceteris_vectors"} <= matrices
    assert not scalars & matrices


def test_the_do_file_warns_under_a_test_that_few_clusters_identify(tmp_path):
    _, stata = check(identified_by_few(tmp_path))
    said = {entry.get("says", "") for printed in stata.runs.values() for entry in printed}
    assert {f"{n} {word}" for n in ("4", "9") for word in ("clusters", "units")} <= {
        line[5:].partition(" identify")[0] for line in said if line.startswith("Only ")
    }


def test_the_do_file_counts_the_same_clusters_whichever_group_of_a_category_is_the_base(tmp_path):
    _, stata = check(other_bases(tmp_path))
    said = [
        entry["says"] for printed in stata.runs.values() for entry in printed if "identify" in entry.get("says", "")
    ]
    assert [line.partition(" identify")[0] for line in said] == ["Only 3 clusters"] * 3 + ["Only 3 units"] * 4 + [
        "Only 8 clusters"
    ] * 2


def test_the_search_for_the_scarcest_group_ends_with_the_300th_beyond_the_terms_own(tmp_path):
    """15 dummies are 1 only among the first 30 firms and 21 among the next 30, so each two across them leave out a
    group: the firms neither is 1 for, and one more that no dummy is. The search meets the 15 groups of the first of the
    21, then those of the next. 7 firms make up the 300th, of the 15th dummy and the 20th; 8 the scarcest before it; and
    6 the 301st."""
    zeros = {(0, 0): 3, (0, 14): 2, (1, 19): 4, (1, 20): 2}
    firm = np.repeat(np.arange(61), 3)
    dummies = {}
    for half, count in enumerate((15, 21)):
        for i in range(count):
            # Evenly apart, or 11 in a row: none of a half's sets holds another, which would make further groups.
            few = zeros.get((half, i))
            steps = [30 * k // few for k in range(few)] if few else range(11)
            out = [(i + step) % 30 for step in steps]
            dummies[f"d{half}_{i}"] = ((firm // 30 == half) & ~np.isin(firm % 30, out)) * 1
    x, y = np.random.default_rng(1).normal(size=(2, len(firm)))
    spec = {"outcome": "y", "regressors": ["x", *dummies], "estimator": {"kind": "ols"}, "se": "cluster"}
    frame = pd.DataFrame({"firm": firm, "x": x, "y": y, **dummies})
    f = one_run(tmp_path, frame, spec | {"clusterBy": "firm"}, tests=[{"kind": "joint", "terms": [*dummies]}])
    _, stata = check(f)
    said = [entry["says"] for entry in stata.runs[1] if "identify these terms" in entry.get("says", "")]
    assert [line.partition(" identify")[0] for line in said] == ["Only 7 clusters"]


@pytest.mark.parametrize("small", [False, True])
def test_a_percentage_too_large_for_a_number_is_left_in_log_points(tmp_path, small):
    f = beyond_percent(tmp_path, small=small)
    _, stata = check(f)
    assert f.expected["run-0"]["result"]["mde"]["percentTooLarge"]
    assert "percentTooLarge" in f.expected["run-1"]["effects"][0]
    for number in (1, 2):
        assert any(e.get("says") == NO_PERCENT for e in stata.runs[number])
    f.rerun()
    (size,) = [e["detectable"][0] for e in stata.runs[1] if "detectable" in e]
    why = "in log points, since the percentage is too large for a number"
    assert f"\nSmallest detectable effect of rate: {size:.4g} {why}\n" in printed(f)


def test_a_percentage_one_of_the_two_ses_takes_too_far_is_under_neither(tmp_path):
    """The engine's rule on each side of its threshold: what the app leaves out, neither script gives, and both say
    why in the same words."""
    f = near_percent(tmp_path)
    largest, beyond = np.log(np.finfo(float).max / 100), []
    for run in f.expected:
        (effect,) = f.expected[run]["effects"]
        tops = [column["ci"][1] > largest for column in (effect, effect["hc3"])]
        tiny = [100 * np.exp(effect["estimate"]) * c["se"] < np.finfo(float).tiny for c in (effect, effect["hc3"])]
        beyond.append((tops, tiny))
        assert ("percentTooLarge" in effect) == any(tops + tiny)
    neither = [False, False]
    assert beyond == [
        (neither, neither),
        ([False, True], neither),
        ([True, False], neither),
        (neither, [True, False]),
        (neither, [False, True]),
    ]
    _, stata = check(f)
    for number, given in enumerate([2, 0, 0, 0, 0], 1):
        assert sum("exact" in e for e in stata.runs[number]) == given
        assert sum(e.get("says") == NO_PERCENT for e in stata.runs[number]) == 2 - given
    _, rerun = f.rerun()
    assert [list(rerun[run]["effects"][0])[-1] for run in rerun] == ["exact", *["percentTooLarge"] * 4]
    for number, shown in enumerate(re.split(r"\nRun \d: ", printed(f))[1:]):
        assert ("    exactly " in shown, f"    {NO_PERCENT}\n" in shown) == (number == 0, number > 0)


def test_a_percentage_too_large_is_left_out_of_an_effect_without_an_se_too(tmp_path):
    frame = pd.DataFrame({"home": np.arange(200) // 10, "pay": np.exp(np.random.default_rng(3).normal(size=200))})
    frame["first"] = (frame.home == 0) * 1
    frame["pay"] *= np.where(frame.home == 0, 1e300, 1e-10)
    log = {"id": "l", "name": "lpay", "kind": "log", "inputs": ["pay"], "params": {"dropNonPositive": False}}
    spec = {"outcome": "lpay", "regressors": ["first"], "estimator": {"kind": "ols"}, "se": "cluster"}
    f = one_run(tmp_path, frame, spec | {"clusterBy": "home"}, terms=[log])
    (effect,) = f.expected["run-0"]["effects"]
    assert one_alone(effect) and effect["percentTooLarge"]
    check(f)
    f.rerun()
    assert f"    {NO_PERCENT}\n" in printed(f)


NO_PERCENT = "No exact percentage change: it is too large for a number, or its SE too close to zero."


def near_percent(folder: Path) -> Fixture:
    """Effects whose percentage is just within what a number holds, then beyond it under HC3 alone and under the
    model's own SEs alone, and two whose SE is too close to zero under its own alone and under HC3 alone."""
    rng = np.random.default_rng(7)
    pay = np.exp(rng.normal(size=120))
    wild = np.log(pay) / 700 + rng.normal(size=120) / 1e4
    wild[0] += 0.004
    calm = np.log(pay) / 700 + rng.normal(size=120) / 5e3 * (abs(np.log(pay)) < 1)
    frame = pd.DataFrame({"pay": pay, "within": wild * 1.07, "hc3": wild * 1.06, "own": calm})
    frame["own_tiny"], frame["hc3_tiny"] = -wild * 0.88715, -calm * 0.96705
    log = {"id": "l", "name": "lpay", "kind": "log", "inputs": ["pay"], "params": {"dropNonPositive": False}}
    f = Fixture(folder)
    data = f.dataset("d.csv", "csv", frame.to_csv(index=False).encode())
    for name in ("within", "hc3", "own", "own_tiny", "hc3_tiny"):
        se = "classical" if name in ("own", "hc3_tiny") else "HC1"
        spec = {"outcome": "lpay", "regressors": [name], "estimator": {"kind": "ols"}, "se": se}
        f.run(f.thread(data, {"column": name}, small_sample=True), name, spec, terms=[log])
    return f


def beyond_percent(folder: Path, *, small: bool = False) -> Fixture:
    rng = np.random.default_rng(7)
    frame = pd.DataFrame({"pay": np.exp(rng.normal(size=400)), "rate": rng.uniform(1e-6, 5e-6, 400)})
    # A rate that moves log pay by hundreds of log points, up or down, or is only known to that.
    frame["up"] = np.log(frame.pay) / 800 + rng.normal(size=400) / 1e4
    frame["down"] = -frame.up
    # Only the end of its interval is too large for a percentage, and one whose percentage is all but its log points.
    frame["edge"], frame["tiny"] = frame.up * 1.1368, frame.rate * 1e18
    log = {"id": "l", "name": "lpay", "kind": "log", "inputs": ["pay"], "params": {"dropNonPositive": False}}
    f = Fixture(folder)
    data = f.dataset("d.csv", "csv", frame.to_csv(index=False).encode())
    for name in ("rate", "up", "down", "edge", "tiny"):
        spec = {"outcome": "lpay", "regressors": [name], "estimator": {"kind": "ols"}, "se": "HC1"}
        f.run(f.thread(data, {"column": name}, small_sample=small), name, spec, terms=[log])
    return f


def test_a_product_that_isnt_an_extra_gap_keeps_its_percentage(tmp_path):
    """Its variables aren't both in the model, or one isn't 0/1 there. Fixed effects hold one that never changes within
    a unit, as they do f."""
    rng = np.random.default_rng(5)
    frame = pd.DataFrame(
        {"pay": np.exp(rng.normal(size=300)), "a": rng.integers(0, 2, 300), "b": rng.integers(0, 2, 300)}
    )
    frame["c"], frame["unit"] = rng.integers(0, 3, 300), np.arange(300) // 6
    frame["f"] = frame.unit % 2
    # No model uses this row, with a value that is neither 0 nor 1.
    frame = pd.concat([frame, frame[:1].assign(pay=np.nan, a=2, b=2)])
    log = {"id": "l", "name": "lpay", "kind": "log", "inputs": ["pay"], "params": {"dropNonPositive": False}}
    made = [
        {"id": name, "name": name, "kind": "interaction", "inputs": list(name), "params": {}}
        for name in ("ab", "ac", "af")
    ]
    f = Fixture(tmp_path)
    data = f.dataset("d.csv", "csv", frame.to_csv(index=False).encode())
    for own in (["ab", "a", "b"], ["ab", "a"], ["ac", "a", "c"], ["ab", "a"], ["af", "a"]):
        spec = {"outcome": "lpay", "regressors": own, "estimator": {"kind": "ols"}, "se": "HC1"}
        if len(f.project["runs"]) > 2:
            spec |= {"estimator": {"kind": "fe", "unit": "unit"}, "se": "classical"}
        f.run(f.thread(data, {"term": own[0]}, small_sample=False), own[0], spec, terms=[log, *made])
    _, stata = check(f)
    assert ["gap" in f.expected[run]["result"] for run in f.expected] == [True, False, False, False, True]
    assert [sum("exact" in e for e in stata.runs[number]) for number in (1, 2, 3, 4, 5)] == [0, 1, 1, 1, 0]


def test_a_long_whole_number_beside_a_missing_one_is_text_as_in_the_app(tmp_path):
    frame = synthetic()[["wage", "age"]]
    frame["home"] = [str(10**16 + 7 + i % 40) if i % 9 else "" for i in range(len(frame))]
    spec = {
        "outcome": "wage",
        "estimator": {"kind": "ols"},
        "regressors": ["age"],
        "se": "cluster",
        "clusterBy": "home",
    }
    _, stata = check(one_run(tmp_path, frame, spec))
    assert stata.data.home.dtype == object and stata.data.home.nunique() == 41


START = 10**17
WAYS = {
    "signs": lambda i: ("+" if i % 2 else "") + str(START + i % 40),
    "numbers and text": lambda i: 7 if i % 2 else str(START + i % 40),
    "blanks": lambda i: str(START + i % 40) if i % 9 else None,
}


@pytest.mark.parametrize(("way", "fmt"), [("signs", "csv"), *((way, "xlsx") for way in WAYS)])
def test_long_whole_numbers_that_may_not_be_the_apps_stop_only_the_step_or_run_that_uses_them(tmp_path, way, fmt):
    """The app may make one identifier of two, or two of one, where the text here doesn't."""
    frame = synthetic()[["wage", "age"]]
    rows = [[*row, WAYS[way](i)] for i, row in enumerate(frame.to_numpy().tolist())]
    f = Fixture(tmp_path)
    text = pd.DataFrame(rows, columns=["wage", "age", "home"]).to_csv(index=False).encode()
    data = f.dataset(f"d.{fmt}", fmt, text if fmt == "csv" else xlsx([["wage", "age", "home"], *rows]))
    thread, spec = (
        f.thread(data, {"column": "age"}, small_sample=False),
        {"outcome": "wage", "estimator": {"kind": "ols"}, "regressors": ["age"]},
    )
    f.run(thread, "age", spec | {"se": "HC1"})
    check(f)
    uses = [
        (spec | {"se": "cluster", "clusterBy": "home"}, []),
        (spec | {"se": "HC1"}, [block("dropDuplicates")]),
        (spec | {"se": "HC1"}, [block("dropMissing", columns=["age", "home"])]),
    ]
    for use, clean in uses:
        f.run(thread, "age", use, clean=clean)
        stops(f, UNSURE)
        f.project["runs"].pop()


@pytest.mark.parametrize("digits", [18, 24])
@pytest.mark.parametrize("fmt", ["csv", "xlsx"])
def test_a_comparison_with_long_whole_numbers_stops(tmp_path, digits, fmt):
    """They are text here and numbers in the app, or the other way round, so a comparison could keep other rows."""
    rows = [[*row, str(10 ** (digits - 1) + i % 40)] for i, row in enumerate(synthetic()[["wage", "age"]].to_numpy())]
    header = ["wage", "age", "home"]
    first = str(10 ** (digits - 1))
    f = Fixture(tmp_path)
    text = pd.DataFrame(rows, columns=header).to_csv(index=False).encode()
    data = f.dataset(f"d.{fmt}", fmt, text if fmt == "csv" else xlsx([header, *rows]))
    thread, spec = (
        f.thread(data, {"column": "age"}, small_sample=False),
        {"outcome": "wage", "estimator": {"kind": "ols"}, "regressors": ["age"]},
    )
    f.run(thread, "age", spec | {"se": "cluster", "clusterBy": "home"}, clean=[block("dropDuplicates")])
    check(f)
    loaded, copied, _ = export_stata(f.project).partition("frame copy dataset_1 work, replace")
    assert copied
    names = {name: name for name in [*header, "other"]}
    held = Data("dataset_1", fmt, names, dict.fromkeys(header, "text"))
    base = dummies(["home"], [first], other=[str(10 ** (digits - 1) + 1)])
    for step in [
        _filter(held, {"column": "home", "op": "!=", "value": first}),
        _filter(held, {"column": "home", "op": ">", "value": 5}),
        _mark_missing(held, {"columns": ["home"], "values": [first]}),
        _mark_missing(held, {"columns": ["age", "home"], "values": [-99]}),
        _dummies(held, base),
    ]:
        with pytest.raises(StataError, match=UNSURE):
            Stata(tmp_path).run(loaded + "\n".join(step))


def test_long_whole_numbers_left_by_marking_the_text_among_them_are_text_as_in_the_app(tmp_path):
    frame = synthetic()[["wage", "age"]]
    frame["home"] = [str(START + i % 40) if i % 5 else "unknown" for i in range(len(frame))]
    clean = [block("markMissing", columns=["home"], values=["unknown"])]
    spec = {
        "outcome": "wage",
        "estimator": {"kind": "ols"},
        "regressors": ["age"],
        "se": "cluster",
        "clusterBy": "home",
    }
    _, stata = check(one_run(tmp_path, frame, spec, clean=clean))
    assert stata.data.home.dtype == object and stata.data.home.nunique() == 33


def test_one_long_whole_number_in_doubt_is_enough_to_stop(tmp_path):
    frame = synthetic()[["wage", "age"]]
    frame["home"] = [str(2**63), *(str(3 + i % 40) for i in range(1, len(frame)))]
    clean = [block("filter", column="home", op="!=", value=5)]
    stops(one_run(tmp_path / "compared", frame, AGE, clean=clean), UNSURE)
    frame.loc[1, "home"] = "2.5"
    stops(one_run(tmp_path / "decimal", frame, AGE, clean=clean), UNSURE)


def test_numbers_past_2_64_are_numbers_as_in_the_app(tmp_path):
    by_x = AGE | {"se": "cluster", "clusterBy": "x"}
    one = [20000000000000000000, *(i % 9 for i in range(59))]
    check(excel_run(tmp_path / "one", one, by_x, []))
    text = [["unknown", "20000000000000000000", "3", "4"][i % 4] for i in range(60)]
    check(excel_run(tmp_path / "marked", text, by_x, [block("markMissing", columns=["x"], values=["unknown"])]))
    frame = synthetic()[["wage", "age"]]
    frame["x"] = [["1e20", "2.0", "3", "4"][i % 4] for i in range(len(frame))]
    check(one_run(tmp_path / "csv", frame, by_x, clean=[block("filter", column="x", op="!=", value=3)]))


def test_a_quotation_mark_inside_a_plain_value_stops_a_csv(tmp_path):
    frame = synthetic()[["wage", "age"]]
    spec = {"outcome": "wage", "estimator": {"kind": "ols"}, "regressors": ["age"], "se": "HC1"}
    f = Fixture(tmp_path)
    rows = "wage,age,size\n" + "".join(f'{w},{a},{i % 9}" pipe\n' for i, (w, a) in enumerate(frame.to_numpy()))
    f.run(f.thread(f.dataset("p.csv", "csv", rows.encode()), {"column": "age"}, small_sample=False), "age", spec)
    stops(f)
    frame["size"] = '5" pipe, ""long"",\n"'
    frame["empty"] = ""
    f = Fixture(tmp_path / "quoted")
    data = "\ufeff" + frame.to_csv(index=False, quoting=csv.QUOTE_ALL)
    f.run(f.thread(f.dataset("p.csv", "csv", data.encode()), {"column": "age"}, small_sample=False), "age", spec)
    check(f)


@pytest.mark.parametrize("kind", ["numeric", "categorical", "text", "date"])
def test_marking_a_csv_column_goes_by_its_values_and_not_its_recorded_type(tmp_path, kind):
    clean = [
        block("markMissing", columns=["sales", "score"], values=["n/a", -99]),
        block("dropMissing", columns=["sales", "score"]),
    ]
    f = one_run(
        tmp_path,
        synthetic(),
        {"outcome": "wage", "estimator": {"kind": "ols"}, "regressors": ["age"], "se": "HC1"},
        clean=clean,
    )
    retype(f, sales=kind, score=kind)
    check(f)


@pytest.mark.parametrize("every_row", [True, False])
@pytest.mark.parametrize("repeated", [True, False])
def test_a_label_two_codes_share_makes_the_whole_dta_file_codes(tmp_path, repeated, every_row):
    rng = np.random.default_rng(7)
    frame = pd.DataFrame({"wage": rng.normal(10, 2, 200), "age": rng.normal(40, 9, 200)})
    frame["region"] = rng.choice(np.array([1, 2, 9], "int8"), 200)
    frame["job"] = rng.choice(np.array([1, 2, 3, 5], "int8"), 200)
    frame["ceteris_city"] = np.where(np.arange(200) % 9, frame.region.astype(float), np.nan)
    region = {1: "north", 2: "south", 9: "refused"}
    labels = {"region": region, "ceteris_city": region, "job": {1: "clerk", 2: "cook"}}
    # A label that repeats only in a code no row uses changes nothing.
    labels["job"] |= (
        {4: "clerk"}
        | ({5: "guard"} if every_row else {})
        | ({3: "clerk" if repeated else "driver"} if every_row else {})
    )
    if repeated and not every_row:
        labels["job"][2] = "clerk"
    f = Fixture(tmp_path)
    data = f.dataset("d.dta", "dta", stored(frame, value_labels=labels))
    clean = [
        block("markMissing", columns=["region"], values=[9] if repeated else ["refused"]),
        block("dropMissing", columns=["region"]),
    ]
    south = {"values": [2], "base": [1]} if repeated else {"values": ["south"], "base": ["north"]}
    spec = {"outcome": "wage", "estimator": {"kind": "ols"}, "regressors": ["age", "south"], "se": "HC1"}
    terms = [dummies(["region"], south["base"], south=south["values"])]
    f.run(f.thread(data, {"column": "age"}, small_sample=False), "age", spec, clean=clean, terms=terms)
    for kind in ("categorical", "binary", "text"):
        retype(f, region=kind)
        _, stata = check(f)
        loaded = stata.frames["dataset_1"].data
        assert (loaded.region.dtype == float) == repeated
        # A name Stata's own do-file needs is changed, and a missing code gets no label.
        assert set(loaded._ceteris_city.replace("", np.nan).dropna()) == set(loaded.region)


@pytest.mark.parametrize("labels", [{1: "west", 2: "east", 3: "west"}, {3: "north"}], ids=["shared", "the only one"])
def test_a_label_on_one_row_of_a_dta_file_counts(tmp_path, labels):
    rng = np.random.default_rng(13)
    frame = pd.DataFrame({"wage": rng.normal(10, 2, 60), "age": rng.normal(40, 9, 60)})
    frame["side"] = np.array([3, *[1, 2] * 29, 1], "int8")
    f = Fixture(tmp_path)
    data = f.dataset("d.dta", "dta", stored(frame, value_labels={"side": labels}))
    clean = [block("filter", column="side", op="!=", value="north")] if len(labels) == 1 else []
    f.run(
        f.thread(data, {"column": "age"}, small_sample=False),
        "age",
        AGE | {"se": "cluster", "clusterBy": "side"},
        clean=clean,
    )
    _, stata = check(f)
    assert stata.data.side.nunique() == (3 if len(labels) == 3 else 2)


def test_an_empty_label_stops_a_dta_file_and_a_code_without_one_does_not(tmp_path):
    """The app reads a code whose label is empty as missing, and one without a label as its number."""
    rng = np.random.default_rng(12)
    frame = pd.DataFrame({"wage": rng.normal(10, 2, 90), "age": rng.normal(40, 9, 90)})
    frame["side"] = np.where(np.arange(90) % 7, rng.choice([-1.0, 2.0, 3.0, 4.5], 90), np.nan)
    spec = {
        "outcome": "wage",
        "estimator": {"kind": "ols"},
        "regressors": ["age"],
        "se": "cluster",
        "clusterBy": "side",
    }
    # 40000 is too large for Stata's two smaller types of whole number.
    frame.loc[0, "side"] = 40000
    for empty, code in ((False, 3), (False, 9), (True, 3), (True, -1), (True, 40000)):
        labels = {"side": {-1: "west", 2: 'the "east"'} | ({code: ""} if empty or code == 9 else {})}
        f = Fixture(tmp_path / f"{empty}{code}")
        data = f.dataset("d.dta", "dta", stored(frame, value_labels=labels))
        f.run(f.thread(data, {"column": "age"}, small_sample=False), "age", spec)
        stops(f) if empty else check(f)


def test_a_dummy_from_a_single_precision_column_compares_in_single_precision(tmp_path):
    rng = np.random.default_rng(8)
    frame = pd.DataFrame({"wage": rng.normal(10, 2, 90), "age": rng.normal(40, 9, 90)})
    frame["share"] = rng.choice(np.array([0.1, 0.2, 0.3], "float32"), 90)
    f = Fixture(tmp_path)
    data = f.dataset("d.dta", "dta", stored(frame))
    spec = {"outcome": "wage", "estimator": {"kind": "ols"}, "regressors": ["age", "low"], "se": "HC1"}
    f.run(
        f.thread(data, {"column": "age"}, small_sample=False), "age", spec, terms=[dummies(["share"], [0.3], low=[0.1])]
    )
    check(f)


def test_dates_as_text_or_numbers_are_told_from_the_dates_stata_holds_as_numbers(tmp_path):
    rng = np.random.default_rng(9)
    frame = pd.DataFrame({"wage": rng.normal(10, 2, 60), "year": 2000 + np.arange(60) % 9})
    frame["hired"] = pd.date_range("2020-01-01", periods=60)
    f = Fixture(tmp_path)
    data = f.dataset("d.dta", "dta", stored(frame))
    thread = f.thread(data, {"column": "year"}, small_sample=False)
    spec = {"outcome": "wage", "estimator": {"kind": "ols"}, "regressors": ["year"], "se": "HC1"}
    f.run(thread, "year", spec, clean=[block("filter", column="year", op=">=", value=2002)])
    f.run(thread, "year", spec, clean=[block("markMissing", columns=["hired"], values=["2020-01-05"])])
    retype(f, year="date", hired="categorical")
    assert "isn't in the do-file" not in export_stata(f.project)
    stops(f)
    f.project["runs"].pop()
    check(f)


@pytest.mark.parametrize("error", ["#N/A", "#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NUM!", "#NULL!"])
def test_every_excel_error_among_numbers_is_missing(tmp_path, error):
    rows = [["wage", "age"], *([float(x), i % 7] for i, x in enumerate(np.random.default_rng(3).normal(10, 2, 40)))]
    f = Fixture(tmp_path)
    data = f.dataset("e.xlsx", "xlsx", special({"B4": ("e", error)}, xlsx(rows)))
    f.run(
        f.thread(data, {"column": "age"}, small_sample=False),
        "age",
        {"outcome": "wage", "estimator": {"kind": "ols"}, "regressors": ["age"], "se": "HC1"},
    )
    for kind in ("log", "binary", "numeric"):
        retype(f, age=kind)
        _, stata = check(f)
        assert stata.runs[1][0]["n"] == 39
    # Set to categorical, the column can't be told from one of text that says so.
    retype(f, age="categorical")
    stops(f, UNSURE)


def test_excel_text_with_leading_zeros_stays_text_and_a_retyped_number_stays_one(tmp_path):
    rng = np.random.default_rng(10)
    rows = [["wage", "age", "firm", "score", "hired"]]
    for i in range(80):
        firm = f"0{i % 8}" if i % 16 < 8 else str(i % 8)
        rows.append([float(rng.normal(10, 2)), i % 13, firm, [1, 2, 9][i % 3], date(2020, 1, 1 + i % 20)])
    f = Fixture(tmp_path)
    data = f.dataset("e.xlsx", "xlsx", xlsx(rows))
    thread = f.thread(data, {"column": "age"}, small_sample=False)
    clean = [block("markMissing", columns=["score"], values=[9]), block("dropMissing", columns=["score"])]
    for by in ("firm", "hired"):
        spec = {
            "outcome": "wage",
            "estimator": {"kind": "ols"},
            "regressors": ["age"],
            "se": "cluster",
            "clusterBy": by,
        }
        f.run(thread, "age", spec, clean=clean)
    retype(f, score="categorical")
    _, stata = check(f)
    assert stata.data.firm.nunique() == 16
    assert stata.frame.formats["hired"] == "%td" and "ceteris_typed" not in stata.frames
    f.run(
        thread,
        "age",
        spec | {"clusterBy": "firm"},
        clean=[block("markMissing", columns=["hired"], values=["2020-01-05"])],
    )
    assert "compares hired with a date" in export_stata(f.project)
    retype(f, hired="text")
    stops(f)


@pytest.mark.parametrize("name", ["e.xlsx", "d.dta"])
def test_every_read_of_a_file_is_checked_for_its_rows_and_columns(tmp_path, name):
    frame = synthetic()[["wage", "age"]]
    data = stored(frame) if name == "d.dta" else xlsx([["wage", "age"], *frame.to_numpy().tolist()])
    f = Fixture(tmp_path)
    data = f.dataset(name, name.split(".")[1], data)
    f.run(
        f.thread(data, {"column": "age"}, small_sample=False),
        "age",
        {"outcome": "wage", "estimator": {"kind": "ols"}, "regressors": ["age"], "se": "HC1"},
    )
    script = export_stata(f.project)
    parts = script.split("ceteris_counts 236 2")
    assert len(parts) == (2 if name == "d.dta" else 3)
    for wrong in range(1, len(parts)):
        broken = parts[0]
        for i, part in enumerate(parts[1:], 1):
            broken += ("ceteris_counts 235 2" if i == wrong else "ceteris_counts 236 2") + part
        with pytest.raises(StataError, match="exit 459"):
            Stata(f.folder).run(broken)


def test_white_without_breusch_pagan_gives_the_run_its_covariance_back(tmp_path):
    tests = [{"kind": "white"}, {"kind": "joint", "terms": ["age", "tenure"]}]
    spec = {"outcome": "wage", "estimator": {"kind": "ols"}, "regressors": ["age", "tenure"], "se": "HC3"}
    check(one_run(tmp_path, synthetic(), spec, tests=tests))


def test_a_first_regressor_stata_leaves_out_stops_the_file_and_says_why(tmp_path):
    f = one_run(
        tmp_path,
        synthetic(),
        {"outcome": "wage", "estimator": {"kind": "ols"}, "regressors": ["age", "tenure"], "se": "HC1"},
    )
    script = export_stata(f.project).replace("regress wage age", "replace age = 1\nregress wage age")
    stata = Stata(f.folder)
    with pytest.raises(StataError, match="exit 459"):
        stata.run(script)
    assert "Stata left out a regressor as collinear" in stata.runs[1][-1]["error"]
    # Only an estimation-class program may post results.
    assert "program ceteris_posted, eclass" in script


def test_a_filter_on_an_empty_text_keeps_what_the_app_keeps(tmp_path):
    clean = [block("filter", column="region", op="!=", value="")]
    f = one_run(
        tmp_path,
        synthetic(),
        {"outcome": "wage", "estimator": {"kind": "ols"}, "regressors": ["age"], "se": "HC1"},
        clean=clean,
    )
    assert 'keep if region != "" & !missing(region)' in commands(check(f)[0])


# [U] 11.3 and 13.4, and what the do-file itself makes: names no column can have.
REFUSED = """_all _b byte _coef _cons double float if in int long _n _N _pi _pred _rc _se _skip str1 str2045 strL using
with _r_b _r_ci _r_cri _r_crlb _r_crub _r_df _r_lb _r_p _r_se _r_ub _r_z _est_ceteris_model ceteris_row"""


@pytest.mark.parametrize("name", [*REFUSED.split(), "x²", "x\u0301"])
def test_a_name_stata_keeps_for_itself_is_never_a_variables(name):
    given = stata_names([], {"hash": "h", "columns": [{"name": name}]})[name]
    assert given != name and _valid(given)


def test_a_refused_name_keeps_its_letters_and_stays_within_32():
    names = ["été 1", f"4{'x' * 31}"]
    given = stata_names([], {"hash": "h", "columns": [{"name": name} for name in names]})
    assert list(given.values()) == ["été_1", f"_4{'x' * 30}"]


def test_only_names_the_dataset_has_in_a_run_are_given(tmp_path):
    clean = [block("rename", **{"from": "age", "to": "my age"}) | {"enabled": False}]
    f = one_run(
        tmp_path,
        synthetic(),
        {"outcome": "wage", "estimator": {"kind": "ols"}, "regressors": ["age"], "se": "HC1"},
        clean=clean,
    )
    other = f.dataset("b.csv", "csv", b"wage,age\n1,2\n2,4\n3,5\n5,1\n")
    power = [{"id": "p", "name": "age 2", "kind": "power", "inputs": ["age"], "params": {"power": 2}}]
    spec = {"outcome": "wage", "estimator": {"kind": "ols"}, "regressors": ["age 2"], "se": "classical"}
    f.run(f.thread(other, {"column": "age 2"}, small_sample=False), "age 2", spec, terms=power)
    first, second = check(f)[0].split("* Dataset 2: ")
    assert " is called " not in first and "* age 2 is called age_2 here." in second


def test_a_runs_heading_names_its_cluster_its_note_and_the_rows_left_out(everything):
    script = export_stata(everything.project)
    model = f"lwage on {', '.join(MODEL)}"
    assert f"* Run 7: {model}, OLS, cluster SEs by firm (all terms)" in script
    assert "* Without some rows, by their number in the loaded file." in script
    assert script.count('expecting +: " %21.0g (ttail(') == script.count('expecting -: " %21.0g (t(') > 0


def test_a_run_is_read_by_the_recipes_its_columns_had_once_one_is_named_again(tmp_path):
    script = check(named_again(tmp_path))[0]
    assert "The effect of years, as Ceteris reads it, at the averages" in script


def test_a_runs_heading_names_its_estimator_and_the_panel_it_was_asked_for_under(tmp_path):
    script = export_stata(asked_under(tmp_path).project)
    assert re.findall(r"^\* Run \d: lwage on union, married, (.*)", script, re.M) == TITLES


def test_the_runs_come_in_the_order_they_were_made_with_their_estimand_and_look(tmp_path):
    f = Fixture(tmp_path)
    data = f.dataset("synthetic.csv", "csv", synthetic().to_csv(index=False).encode())
    threads = [f.thread(data, {"column": name}, small_sample=False) for name in ("age", "tenure")]
    models = [["age"], ["tenure"], ["age", "firm"]]
    for thread, regressors in zip([*threads, threads[0]], models, strict=True):
        spec = {"outcome": "wage", "estimator": {"kind": "ols"}, "regressors": regressors, "se": "HC1"}
        f.run(thread, regressors[0], spec)
    f.project["runs"][1]["lookedAt"] = "2026-12-25T01:02:03Z"
    script = check(f)[0]
    headings = re.findall(r"^\* (?:Run|Estimand|Looked|Not looked).*", script, re.M)
    question = "Does it matter? Really?"
    assert headings == [
        *("* Run 1: wage on age, OLS, HC1 SEs", f"* Estimand 1: {question}", "* Not looked at."),
        *("* Run 2: wage on tenure, OLS, HC1 SEs", f"* Estimand 2: {question}", "* Looked at 2026-12-25T01:02:03Z."),
        *("* Run 3: wage on age, firm, OLS, HC1 SEs", f"* Estimand 1: {question}", "* Not looked at."),
    ]


def test_a_bad_path_comparison_or_number_never_reaches_the_do_file(tmp_path):
    clean = [block("filter", column="age", op=">=", value=18)]
    f = one_run(
        tmp_path,
        synthetic(),
        {"outcome": "wage", "estimator": {"kind": "ols"}, "regressors": ["age"], "se": "HC1"},
        clean=clean,
    )
    meta = f.project["datasets"][0]["meta"]
    for name in ("../x.csv", "/etc/passwd", "a\\b.csv", ".."):
        meta["name"] = name
        with pytest.raises(EngineError, match="can't be a path"):
            export_stata(f.project)
    meta["name"], params = "x.csv", clean[0]["params"]
    params["op"] = ">= 0 | 1 =="
    with pytest.raises(EngineError, match="can't compare"):
        export_stata(f.project)
    params["op"] = ">="
    for value in (float("nan"), float("inf"), True, None):
        params["value"] = value
        with pytest.raises(EngineError, match="isn't a number"):
            export_stata(f.project)


def test_a_project_without_runs_is_only_the_opening(tmp_path):
    assert "frame create" not in export_stata(Fixture(tmp_path).project)


AGE = {"outcome": "wage", "estimator": {"kind": "ols"}, "regressors": ["age"], "se": "HC1"}


def csv_run(folder, data: bytes, spec: dict = AGE, **steps) -> Fixture:
    f = Fixture(folder)
    thread = f.thread(f.dataset("d.csv", "csv", data), {"column": spec["regressors"][0]}, small_sample=False)
    f.run(thread, spec["regressors"][0], spec, **steps)
    return f


@pytest.mark.parametrize("encoding", ["utf-8", "utf-8-sig", "utf-16", "cp1252"])
@pytest.mark.parametrize("separator", [",", ";", "\t", "|"])
@pytest.mark.parametrize("ending", [False, True])
@pytest.mark.parametrize("quoting", [csv.QUOTE_MINIMAL, csv.QUOTE_ALL])
def test_a_csv_loads_whatever_separates_its_values_and_however_it_is_saved(
    tmp_path, encoding, separator, ending, quoting
):
    frame = synthetic()[["age", "wage", "region"]]
    frame["note or not"] = [["ø, å", "b; €", "d"][i % 3] for i in range(len(frame))]
    text = frame.to_csv(index=False, sep=separator, quoting=quoting)
    if ending:
        header, *rows = text.splitlines()
        text = "\n".join([header, *(row + separator for row in rows)]) + "\n"
    terms = [dummies(["note or not"], ["d"], first=["ø, å"], second=["b; €"])]
    spec = AGE | {"regressors": ["age", "first"]}
    script, stata = check(csv_run(tmp_path, text.encode(encoding), spec, terms=terms))
    # The imitation knows encodings by Python's names, and Stata only by these.
    known = {"utf-16": "UTF-16", "cp1252": "windows-1252"}.get(encoding, "UTF-8")
    assert set(re.findall(r'encoding\("(.*?)"\)|ustrfrom\(fileread\(.*?\), "(.*?)"', script)) <= {
        (known, ""),
        ("", known),
    }
    assert len(stata.frames["dataset_1"].data.columns) == 5


def test_a_utf_16_file_with_its_bytes_the_other_way_round_loads(tmp_path):
    check(csv_run(tmp_path, b"\xfe\xff" + synthetic().to_csv(index=False, sep=";").encode("utf-16-be")))


@pytest.mark.parametrize("header", ["", "Unnamed: 0"])
def test_a_csv_whose_first_column_has_no_name_or_the_one_pandas_gives_it_loads(tmp_path, header):
    text = synthetic().to_csv(sep=";", index_label=header)
    assert text.startswith(header + ";")
    check(csv_run(tmp_path, text.encode()))


@pytest.mark.parametrize("first", ['the "real" id', " id ", "a;b", "a,b"])
def test_a_csv_whose_first_name_holds_quotes_blanks_or_a_separator_loads(tmp_path, first):
    frame = synthetic()[["tenure", "wage", "age"]].rename(columns={"tenure": first})
    check(csv_run(tmp_path, frame.to_csv(index=False).encode()))


@pytest.mark.parametrize(("separator", "other"), [(",", "; "), (";", ","), ("\t", "|"), ("|", "\t")])
@pytest.mark.parametrize(("name", "cell"), [("pay (EUR{}gross)", "ab"), ("pay", "a{}b")])
def test_the_do_file_splits_a_file_where_the_app_does_though_another_separator_stands_in_its_cells(
    tmp_path, name, cell, separator, other
):
    frame = synthetic()[["region", "wage", "age"]]
    frame.insert(1, name.format(other), ["c" if i % 3 else cell.format(other) for i in range(len(frame))])
    _, stata = check(csv_run(tmp_path, frame.to_csv(index=False, sep=separator).encode()))
    assert len(stata.frames["dataset_1"].data.columns) == 5


# Files with the first data row the user set and the separator each was split at when it was loaded, some of which
# a new load refuses.
SPLIT = [
    (b"wage,educ\n3.5,12,\n4,13\n", None, ","),
    (b"wage;educ\n1,5;12\n3,5;13\n", None, ";"),
    (b"wage\teduc\n3.5\t12\n4\t13\n", None, "\t"),
    (b"wage|educ\n3.5|12\n4|13\n", None, "|"),
    (b"Income, EUR;Age, years\n1,5;2,5\n3;4\n5;6\n", None, ";"),
    (b"name,pay (EUR; gross),educ\nAnn; Bob,12.5,16\nCy,9.5,12\nDi,8,11\n", None, ","),
    (b"a,b,note\n1,2,x;y\n3,4\n", None, ","),
    (b"a;b;c, d\n1;2;\n3;4;5,6\n5;6;\n", None, ";"),
    (b'"a,b";c\n"1,2";3\n', None, ";"),
    (b"wage,note;x\n3.5,a;b;c\n", None, ","),
    (b",,\nname,pay; gross,educ\nAnn; Bob,1,2\n", None, ","),
    (b';;\n"a","b"\n"1","2;"\n', 3, ","),
    (b"Survey, 2020\nwage;educ\n3.5;12\n4;13\n", 3, ";"),
    (b"T, x, y\nz, z\npay, EUR;n\n1,5;2\n3;4\n5;6\n7;8\n", 4, ";"),
    # The first column's name tells nothing where the app changed it, or where the names are in one column.
    (b",Unnamed: 0,x\n0,0,3\n1,1,4\n", None, ","),
    (b"a;b\n1\n2\n4\n", None, ","),
    (b"note\nx; y\nz\n", None, ","),
    (b";;\nid\n1;\n2;\n", None, ";"),
    (b"||\nid\n1,5\n2\n", None, "|"),
]


@pytest.mark.parametrize(("data", "first_row", "separator"), SPLIT)
@pytest.mark.parametrize("encoding", ["utf-8", "utf-16"])
def test_the_do_file_holds_the_table_the_app_read_whatever_else_could_split_it(
    tmp_path, data, first_row, separator, encoding
):
    f = Fixture(tmp_path)
    data = data.decode().encode(encoding)
    chosen = {"separator": separator, "encoding": "utf-16" if encoding == "utf-16" else "utf-8-sig"}
    app = read_file(data, "csv", first_row=first_row, chosen=chosen).frame
    f.dataset("d.csv", "csv", data, first_row, {"csv": chosen, "rows": len(app), "columns": list(app)})
    script, stata = loaded(f)
    names = stata_names(runs(f.project), f.project["datasets"][0]["meta"])
    held = stata.data[[names[name] for name in app]].astype(object)
    assert held.where(held.notna() & (held != ""), None).to_numpy().tolist() == (
        app.astype(object).where(app.notna(), None).to_numpy().tolist()
    )
    options = [line.partition("delimiters(")[2].partition(")")[0] for line in script if line.startswith("import ")]
    assert set(options) == {'"' + separator.replace("\t", "\\t") + '"'}


def loaded(f: Fixture) -> tuple[list[str], Stata]:
    """The commands that load a project's one dataset, and Stata once it has run them."""
    meta = f.project["datasets"][0]["meta"]
    kinds = {column["name"]: column["kind"] for column in meta["columns"]}
    lines = load_lines(meta, Data("dataset_1", meta["format"], stata_names(runs(f.project), meta), kinds), set())
    opening = export_stata({"name": "", "threads": [], "runs": []})
    return commands("\n".join(lines)), Stata(f.folder).run(opening + "\n".join(lines))


def test_a_csv_stata_reads_with_other_rows_or_columns_stops_with_both_counts(tmp_path):
    f = csv_run(tmp_path, synthetic()[["wage", "age", "region"]].to_csv(index=False).encode())
    script = export_stata(f.project)
    path = next(tmp_path.rglob("d.csv"))
    header, first, *rest = path.read_text().splitlines()
    changed = {
        "one row fewer": [header, *rest],
        "one row more": [header, first, first, *rest],
        "an empty line": [header, first, "", *rest],
        "one column fewer": [line.rpartition(",")[0] for line in (header, first, *rest)],
        "a value past the names": [header, first + ",7", *(row + "," for row in rest)],
        "a value past an empty column": [header, first + ",,7", *rest],
    }
    for what, lines in changed.items():
        path.write_text("\n".join(lines) + "\n")
        stata = Stata(tmp_path)
        stata.blank_lines = True
        with pytest.raises(StataError, match="exit 459"):
            stata.run(script)
        assert not stata.runs.get(1), what
        assert stata.runs[0][0]["error"] == (
            'as error "Ceteris read 236 rows and 3 columns from this file, and Stata " _N " and " c(k) "."'
        )


@pytest.mark.filterwarnings("ignore:invalid value:RuntimeWarning")
@pytest.mark.parametrize("words", [("inf", "-inf"), ("Infinity", "-INF"), ("+inf", "-infinity")])
def test_infinite_values_are_marked_missing_or_filtered_out_and_never_reach_a_term(tmp_path, words):
    frame = synthetic()[["wage", "age", "tenure"]].astype(object)
    frame.loc[::9, "age"], frame.loc[4::9, "age"], frame.loc[2::9, "age"] = *words, -99
    f = Fixture(tmp_path)
    thread = f.thread(
        f.dataset("d.csv", "csv", frame.to_csv(index=False).encode()), {"column": "age"}, small_sample=False
    )
    both = block("markMissing", columns=["age"], values=["inf", -99, "-inf"])
    square = [{"id": "p", "name": "age2", "kind": "power", "inputs": ["age"], "params": {"power": 2}}]
    f.run(thread, "age", AGE | {"regressors": ["age", "age2"]}, clean=[both], terms=square)
    one = block("markMissing", columns=["age"], values=["inf"])
    kept = [one, block("filter", column="age", op=">", value=-50), block("dropDuplicates")]
    f.run(thread, "age", AGE, clean=kept)
    old = [block("filter", column="age", op=">=", value=30)]
    tenure = f.thread(f.project["datasets"][0]["meta"]["hash"], {"column": "tenure"}, small_sample=False)
    f.run(tenure, "tenure", AGE | {"regressors": ["tenure"]}, clean=old)
    neither = [block("filter", column="age", op="!=", value=word) for word in ("inf", "-Infinity")]
    f.run(thread, "age", AGE, clean=neither)
    script, _ = check(f)
    assert "replace age = . if age == maxdouble() & !missing(age)" in commands(script)
    assert 'local value1 = cond(_rc == 0, char(34) + "inf" + char(34), "maxdouble()")' in commands(script)
    # Ceteris drops a row whose term is infinity times 0, and Stata's number times 0 is 0.
    for recipe in (
        square[0],
        {"id": "l", "name": "t", "kind": "log", "inputs": ["age"], "params": {"dropNonPositive": True}},
        {"id": "i", "name": "t", "kind": "interaction", "inputs": ["tenure", "age"], "params": {}},
        {"id": "r", "name": "t", "kind": "rescale", "inputs": ["age"], "params": {"factor": 2}},
    ):
        for sign in ("<", ">"):
            clean = [block("filter", column="age", op=sign, value=0)]
            f.run(tenure, "tenure", AGE | {"regressors": ["tenure"]}, clean=clean, terms=[recipe])
            stops(f, UNSURE)
            f.project["runs"].pop()


@pytest.mark.filterwarnings("ignore:invalid value:RuntimeWarning")
@pytest.mark.parametrize("fmt", ["csv", "dta"])
@pytest.mark.parametrize("text", ["infinity\n", " inf", "-inf\t"])
def test_an_infinity_with_a_blank_beside_it_is_text_as_in_the_app(tmp_path, fmt, text):
    """The app reads a number with blanks around it, and an infinity only without, so its column stays text."""
    frame = synthetic()[["wage", "age"]].head(180).assign(code=np.resize([text, "1", "b"], 180))
    data = frame.to_csv(index=False).encode() if fmt == "csv" else stored(frame, version=118)
    f = Fixture(tmp_path)
    thread = f.thread(f.dataset(f"x.{fmt}", fmt, data), {"column": "age"}, small_sample=False)
    marked, dropped = block("markMissing", columns=["code"], values=["b"]), block("dropMissing", columns=["code"])
    for value, rows in ((text, 60), ("-inf" if "-" in text else "inf", 120)):
        run = f.run(thread, "age", AGE, clean=[marked, block("markMissing", columns=["code"], values=[value]), dropped])
        assert f.expected[run["id"]]["result"]["n"] == rows
    check(f)


def test_one_infinite_value_is_enough_to_stop_a_term(tmp_path):
    frame = synthetic()[["wage", "age", "tenure"]].astype(object)
    frame.loc[3, "age"] = "inf"
    terms = [{"id": "p", "name": "age2", "kind": "power", "inputs": ["age"], "params": {"power": 2}}]
    stops(one_run(tmp_path, frame, AGE | {"regressors": ["tenure"]}, terms=terms), UNSURE)


def test_true_and_false_in_any_case_are_numbers_in_a_csv_as_loaded_and_text_after_clean(tmp_path):
    frame = pd.DataFrame({"age": np.arange(40) % 7, "y": np.random.default_rng(5).normal(size=40)})
    frame["on"] = np.where(frame.index % 3 == 0, "tRUE", "False")
    check(one_run(tmp_path / "loaded", frame, AGE | {"outcome": "y", "regressors": ["on", "age"]}))
    frame.loc[4, "on"] = "x"
    marked = [block("markMissing", columns=["on"], values=["x"])]
    f = one_run(tmp_path / "marked", frame, AGE | {"outcome": "y", "regressors": ["age"]}, clean=marked)
    f.project["runs"][0]["spec"] = AGE | {"outcome": "y", "regressors": ["on", "age"]}
    with pytest.raises(StataError, match="assertion is false"):
        Stata(f.folder).run(export_stata(f.project))


def test_text_left_as_numbers_by_marking_still_picks_the_same_rows(tmp_path):
    n = 120
    frame = synthetic()[["wage", "age"]].head(n)
    frame["union"] = [["TRUE", "FALSE", "NA"][i // 6 % 3] for i in range(n)]
    frame["grade"] = [["9", "10", "0.1", "NA", "+7", "5e0"][i % 6] for i in range(n)]
    frame["year"] = [["2019", "2020", "2021", "NA"][i % 4] for i in range(n)]
    mark = block("markMissing", columns=["union", "grade"], values=["NA"])
    terms = [
        dummies(["union"], ["FALSE"], member=["TRUE"]),
        dummies(["grade", "union"], ["9", "TRUE"], low=["0.1", "TRUE"], five=["5e0", "FALSE"]) | {"id": "g"},
    ]
    spec = AGE | {"regressors": ["age", "member", "low"]}
    f = one_run(tmp_path, frame, spec, clean=[mark], terms=terms)
    thread = f.project["threads"][0]["id"]
    # Without the block both columns are text, and the same steps compare text.
    f.run(thread, "age", spec, terms=terms)
    f.run(thread, "age", AGE, clean=[mark, block("filter", column="union", op="==", value="TRUE")])
    f.run(thread, "age", AGE, clean=[mark, block("filter", column="grade", op=">=", value="9")])
    f.run(thread, "age", AGE, clean=[mark, block("filter", column="grade", op="!=", value="+7")])
    f.run(thread, "age", AGE, clean=[block("filter", column="grade", op="!=", value="10")])
    marked = block("markMissing", columns=["year"], values=["NA"])
    f.run(thread, "age", AGE, clean=[marked, block("filter", column="year", op=">=", value="2020")])
    script, stata = check(f)
    assert [stata.runs[i][0]["n"] for i in (3, 4, 5, 6, 7)] == [42, 40, 80, 100, 60]
    assert 'local value1 = cond(_rc == 0, char(34) + "TRUE" + char(34), "1.0")' in commands(script)
    assert "keep if union == `value1' & !missing(union)" in commands(script)


@pytest.mark.parametrize("fmt", ["xlsx", "dta"])
def test_text_that_reads_as_a_number_is_never_compared_with_a_date_or_a_single_precision_number(tmp_path, fmt):
    rng = np.random.default_rng(5)
    frame = pd.DataFrame({"wage": rng.normal(10, 2, 60), "age": np.arange(60) % 7})
    frame["hired"] = [date(2020, 1, 1 + i % 28) for i in range(60)]
    if fmt == "dta":
        frame["hired"] = pd.to_datetime(frame.hired)
    rows = [list(frame), *frame.to_numpy().tolist()]
    f = Fixture(tmp_path)
    data = f.dataset(f"d.{fmt}", fmt, stored(frame) if fmt == "dta" else xlsx(rows))
    f.run(
        f.thread(data, {"column": "age"}, small_sample=False),
        "age",
        AGE,
        clean=[block("filter", column="hired", op="!=", value="2020")],
    )
    retype(f, hired="categorical")
    stops(f, "ceteris_stored|%td|%tc|_rc")


def test_a_single_precision_column_is_never_compared_with_a_number_written_as_text(tmp_path):
    names = {"share": "share"}
    lines = _filter(
        Data("dataset_1", "dta", names, {"share": "numeric"}), {"column": "share", "op": "==", "value": "0.1"}
    )
    stata = Stata(tmp_path).run(export_stata({"name": "", "threads": [], "runs": []}))
    stata.frame.data = pd.DataFrame({"share": np.array([0.1, 0.2], "float32").astype(float)})
    stata.frame.chars["share", "ceteris_stored"] = "double"
    stata.run("\n".join(lines))
    stata.frame.chars["share", "ceteris_stored"] = "float"
    with pytest.raises(StataError, match="float"):
        stata.run("\n".join(lines))


def test_a_code_marked_missing_in_a_single_precision_column_is_compared_in_single_precision(tmp_path):
    frame = synthetic()[["wage", "age"]]
    frame["share"] = np.array([0.1, 0.2, 0.3], "float32")[np.arange(len(frame)) % 3]
    f = Fixture(tmp_path)
    data = f.dataset("d.dta", "dta", stored(frame))
    clean = [block("markMissing", columns=["share"], values=[0.1]), block("dropMissing", columns=["share"])]
    f.run(f.thread(data, {"column": "age"}, small_sample=False), "age", AGE, clean=clean)
    _, stata = check(f)
    assert stata.runs[1][0]["n"] < len(frame)


def test_a_long_whole_number_is_marked_missing_in_a_column_of_doubles(tmp_path):
    frame = synthetic()[["wage", "age"]]
    frame["home"] = [["", "9007199254740994", "9007199254741000", "3"][i % 4] for i in range(len(frame))]
    clean = [
        block("markMissing", columns=["home"], values=["9007199254740994", "1234567890123456"]),
        block("dropMissing", columns=["home"]),
    ]
    script, stata = check(one_run(tmp_path, frame, AGE, clean=clean))
    assert stata.runs[1][0]["n"] == len(frame) / 2
    assert "== 1234567890123456" not in script


# Each a text that pandas reads as a date with the year first, and some that it doesn't.
DATE_FORMS = ["2020", "2020-01", "2020/01/05", "20200105", "2020-01-05T10:00", "2020-01-05 10:00:00", " 2020-01-05"]
DATE_FORMS += ["2020-1-5", "20200105T10", "20200105 10:00", "2020-01-05T10:00:00+02:00", "2020 01 05", "2020.01.05"]
DATE_FORMS += ["\t2020-01-05", "\n20200105", "2020-01-05 10+01"]


@pytest.mark.parametrize("form", [*DATE_FORMS, "12345", "202001", "5678A", "north", "05/01/2020", "Jan 2020"])
def test_what_pandas_takes_for_a_date_looks_like_one_to_the_do_file(form):
    assert pd.isna(iso_dates(form)) or re.search(_LIKE_A_DATE, form)


def test_dates_as_text_are_filtered_as_dates_or_the_do_file_stops(tmp_path):
    frame = synthetic()[["wage", "age"]]
    days = [f"2020-{1 + i % 12:02}-{1 + i % 28:02}" for i in range(len(frame))]
    frame["day"] = days
    frame["mixed"] = [["2020", "2020-01-01", "unknown"][i % 3] for i in range(len(frame))]
    f = one_run(tmp_path / "one", frame, AGE, clean=[block("filter", column="day", op=">", value="2020-03")])
    thread = f.project["threads"][0]["id"]
    for value in ("2020", "2020-01-01", "unknown"):
        f.run(thread, "age", AGE, clean=[block("filter", column="mixed", op="==", value=value)])
    f.run(thread, "age", AGE, clean=[block("filter", column="day", op="<=", value="2020/6/1")])
    script, _ = check(f)
    assert 'keep if day > cond(ceteris_form == 1, "2020-03-01", "2020-03") & !missing(day)' in commands(script)
    f.run(thread, "age", AGE, clean=[block("filter", column="day", op="<", value="2020-06-01T10:00")])
    assert "isn't in the do-file: one of its steps puts day in order around a time of day." in export_stata(f.project)
    frame["day"] = [f"{day}T10:00" for day in days]
    stops(
        one_run(tmp_path / "times", frame, AGE, clean=[block("filter", column="day", op="<", value="2020-06-01")]),
        UNSURE,
    )
    frame["day"] = [day if i % 5 else day.replace("-", "") for i, day in enumerate(days)]
    for op in ("!=", "<"):
        clean = [block("filter", column="day", op=op, value="2020-11-05")]
        stops(one_run(tmp_path / str(ord(op[0])), frame, AGE, clean=clean), UNSURE)
    frame["day"] = [day[:4] for day in days]
    frame.loc[0, "day"] = "2020-05"
    stops(one_run(tmp_path / "years", frame, AGE, clean=[block("filter", column="day", op=">=", value="2020")]), UNSURE)
    frame["day"] = days
    stops(one_run(tmp_path / "year", frame, AGE, clean=[block("filter", column="day", op=">", value="2020")]), UNSURE)
    frame.loc[0, "day"] = "2020/01/01"
    stops(
        one_run(tmp_path / "single", frame, AGE, clean=[block("filter", column="day", op=">", value="2020-03-01")]),
        UNSURE,
    )


def test_a_code_without_a_label_is_the_text_the_app_makes_of_its_number(tmp_path):
    """As pandas holds it: a whole number in a column of whole numbers, and else with its decimals."""
    n, spec = 90, AGE | {"se": "cluster", "clusterBy": "side"}
    base = pd.DataFrame({"wage": np.random.default_rng(12).normal(10, 2, n), "age": np.arange(n) % 11})
    cases = {
        "whole": (pd.array([1, 2, 7, 8] * 23, dtype="Int8")[:n], ["7", "8"]),
        "missing": (pd.array([1, 2, 7, None] * 23, dtype="Int8")[:n], ["7.0"]),
        "double": (np.array([1, 2, 7.5, 8] * 23)[:n], ["7.5", "8.0"]),
        "single": (np.array([1, 2, 7.1, 8] * 23, "float32")[:n], ["7.099999904632568", "8.0"]),
        "large": (np.array([1, 2, 7, 1e15] * 23)[:n], ["7.0", "1000000000000000.0"]),
        "exponent": (np.array([1, 2, 7, 1e16] * 23)[:n], None),
        "tiny": (np.array([1, 2, 7, 1e-5] * 23)[:n], None),
    }
    for name, (codes, texts) in cases.items():
        f = Fixture(tmp_path / name)
        frame = base.assign(side=codes)
        data = f.dataset("d.dta", "dta", stored(frame, value_labels={"side": {1: "west", 2: "east"}}))
        f.run(f.thread(data, {"column": "age"}, small_sample=False), "age", spec)
        if texts is None:
            stops(f, UNSURE)
        else:
            _, stata = check(f)
            assert set(stata.data.side) - {"west", "east", ""} == set(texts)


@pytest.mark.parametrize("op", ["==", "!=", "<", "<=", ">", ">="])
def test_months_as_text_are_filtered_as_the_first_of_each(tmp_path, op):
    """Every way the app takes the date: a month as the column has it, its first day, a day in it and another form."""
    frame = synthetic()[["wage", "age"]]
    frame["month"] = [f"{2020 + i % 2}-{1 + i % 12:02}" if i % 11 else "" for i in range(len(frame))]
    frame["day"] = [f"{month}-{1 + i // 12 % 3:02}" if month else "" for i, month in enumerate(frame.month)]
    f = one_run(tmp_path, frame, AGE)
    thread = f.project["threads"][0]["id"]
    values = ["2020-03", "2020-03-01", "2020/03/01", "2021-08"]
    # No row of a month column is a day in the month, or in a month before them all.
    values += ["2020-03-15", "2019-12"] if op in {"!=", ">", ">="} else ["2020-03-15"] if op != "==" else []
    for value in values:
        for name in ("month", "day"):
            f.run(thread, "age", AGE, clean=[block("filter", column=name, op=op, value=value)])
    _, stata = check(f)
    assert all(run for run in stata.runs.values())


def test_dummies_of_dates_as_text_mark_the_dates_however_they_are_written_or_the_do_file_stops(tmp_path):
    frame = synthetic()[["wage", "age"]]
    frame["month"] = [f"2020-{1 + i % 3:02}" for i in range(len(frame))]
    frame["day"] = [f"2021-{1 + i % 4:02}-01" for i in range(len(frame))]
    frame["word"] = [["2020", "2020-01", "unknown"][i % 5 % 3] for i in range(len(frame))]
    terms = [
        dummies(["month"], ["2020-01"], feb=["2020-02-01"], mar=["2020-03"]),
        dummies(["month", "day"], ["2020-01", "2021-01"], both=["2020/02/01", "2021-02"]) | {"id": "e"},
        dummies(["word"], ["2020"], known=["2020-01"]) | {"id": "w"},
    ]
    spec = AGE | {"regressors": ["age", "feb", "mar", "both", "known"]}
    _, stata = check(one_run(tmp_path / "one", frame, spec, terms=terms))
    assert stata.used[1][["feb", "both", "known"]].sum().min() > 0
    spec = AGE | {"regressors": ["age", "feb"]}
    terms = [dummies(["day"], ["2021-01-01"], feb=["2021-02-01"])]
    frame.loc[5, "day"] += " 00:00"
    stops(one_run(tmp_path / "two ways", frame, spec, terms=terms), UNSURE)
    # A time of day is no day of the column's, whatever stands beside it in the set.
    frame["day"] = [f"2021-{1 + i % 4:02}-01" for i in range(len(frame))]
    terms = [dummies(["day"], ["2021-01-01"], feb=["2021-02-01"], ten=["2021-03-01T10:00"])]
    stops(one_run(tmp_path / "one time", frame, spec, terms=terms), UNSURE)
    frame["day"] = [f"2021.0{1 + i % 4}.01" for i in range(len(frame))]
    terms = [dummies(["day"], ["2021-01-01"], feb=["2021-02-01"])]
    stops(one_run(tmp_path / "points", frame, spec, terms=terms), UNSURE)
    frame["day"] = [f"2021-{1 + i % 4:02}-01T10:00" for i in range(len(frame))]
    terms = [dummies(["day"], ["2021-01-01T10:00"], feb=["2021-02-01T10:00"])]
    stops(one_run(tmp_path / "times", frame, spec, terms=terms), UNSURE)


def no_hausman_tests(f: Fixture) -> None:
    """The do-file gives every run's numbers but the Hausman tests, which it says aren't here."""
    script = export_stata(f.project)
    only_stata_17(script)
    stata = Stata(f.folder).run(script)
    assert list(stata.runs) == list(range(1, len(f.project["runs"]) + 1))
    for number, run in enumerate(f.project["runs"], 1):
        expected, printed = f.expected[run["id"]], stata.runs[number]
        same_effects(printed, run, expected["result"], expected.get("effects", [f.coefficient(run["id"])]))
        assert sum("Stata can't be sure which rows of" in entry.get("says", "") for entry in printed) == 1
        assert not any("Textbook" in entry.get("says", "") or "test" in entry for entry in printed)


@pytest.mark.parametrize("role", ["unit", "clusterBy", "time"])
def test_dates_as_text_that_rows_are_grouped_by_are_all_written_one_way(tmp_path, role):
    """A unit's or a cluster's stop the do-file otherwise, and the periods of a Hausman test leave out only that."""
    frame = pd.DataFrame({"nr": np.arange(240) // 6, "year": np.arange(240) % 6, "group": np.arange(240) // 12})
    frame["wage"], frame["age"] = np.random.default_rng(3).normal(size=(2, 240))
    column = {"unit": "nr", "clusterBy": "group", "time": "year"}[role]
    day = (pd.Timestamp("2020-01-01") + pd.to_timedelta(frame[column], "D")).dt.strftime("%Y-%m-%d")
    spec = AGE | {
        "regressors": ["age"],
        "estimator": {"kind": "re", "unit": "nr"},
        "se": "cluster",
        "clusterBy": "group",
    }
    tests = [{"kind": "hausman", "time": "year"}]
    one_way = {"days": day, "slashes": day.str.replace("-", "/"), "times": day + "T10:00"}
    # Codes that aren't dates, and may be of any length.
    one_way["codes"] = "20-" + frame[column].astype(str)
    # Every other row's midnight, a day as a slash writes it, and one moment in two zones.
    odd = np.arange(240) % 2 == 1
    two_ways = {"midnight": day + np.where(odd, " 00:00", ""), "slash": day.where(odd, one_way["slashes"])}
    zones = {
        "T": ("T10:00+00:00", "T12:00+02:00"),
        "west": ("T10:00-02:00", "T09:00-03:00"),
        "hour": (" 10+01", " 09+00"),
    }
    two_ways |= {name: day + np.where(odd, *texts) for name, texts in zones.items()}
    two_ways["tab"] = np.where(odd, "\t", "") + day
    # A row with none is no second way.
    one_way["blank"] = day.where(np.arange(240) % 7 > 0)
    for name, texts in one_way.items():
        check(one_run(tmp_path / name, frame.assign(**{column: texts}), spec, tests=tests))
    for name, texts in two_ways.items():
        f = one_run(tmp_path / name, frame.assign(**{column: texts}), spec, tests=tests)
        if role == "time":
            f.run(f.project["threads"][0]["id"], "age", spec | {"clusterBy": "nr"}, tests=tests)
            no_hausman_tests(f)
        else:
            stops(f, UNSURE)


def test_a_date_no_calendar_has_makes_its_column_text_as_in_the_app(tmp_path):
    """Ceteris then compares the text as it is, so another way of writing a date there is another text."""
    frame = synthetic()[["wage", "age"]]
    for name, fine, wrong in (("month", "2020-0{}", "2020-13"), ("day", "2020-02-0{}", "2020-02-30")):
        frame[name] = [fine.format(1 + i % 5) if i else wrong for i in range(len(frame))]
        f = one_run(tmp_path / name, frame, AGE)
        thread = f.project["threads"][0]["id"]
        for value in ("2020-03", "2020-03-01", "2020-02-03", "2020/02/03"):
            f.run(thread, "age", AGE, clean=[block("filter", column=name, op="!=", value=value)])
        _, stata = check(f)
        written = "2020-03" if name == "month" else "2020-02-03"
        assert [stata.runs[i][0]["n"] < len(frame) for i in (2, 3, 4, 5)] == [
            value == written for value in ("2020-03", "2020-03-01", "2020-02-03", "2020/02/03")
        ]


def test_days_beside_months_and_years_before_100_stop_a_filter_on_dates(tmp_path):
    frame = synthetic()[["wage", "age"]]
    for name, day, odd in (("mixed", "", "2020-02-01"), ("early", "", "0050-02"), ("early day", "-01", "0050-02-03")):
        frame["month"] = [f"2020-{1 + i % 12:02}{day}" if i else odd for i in range(len(frame))]
        clean = [block("filter", column="month", op=">", value="2020-03")]
        stops(one_run(tmp_path / name, frame, AGE, clean=clean), UNSURE)


def test_long_whole_numbers_in_a_model_are_doubles_there_and_text_where_a_model_groups_by_them(tmp_path):
    rng = np.random.default_rng(8)
    frame = synthetic()[["wage", "age"]].dropna()
    frame["amount"] = [str(2**53 + int(x)) for x in rng.integers(1, 2**52, len(frame))]
    frame["paid"] = [str(3 * 10**18 + int(x)) for x in rng.integers(1, 10**18, len(frame))]
    frame["home"] = [str(2**60 + 1000 * (i % 30)) for i in range(len(frame))]
    spec = AGE | {"outcome": "paid", "regressors": ["amount", "age"]}
    f = one_run(tmp_path / "one", frame, spec)
    thread = f.project["threads"][0]["id"]
    f.run(thread, "amount", spec | {"se": "cluster", "clusterBy": "home"}, clean=[block("dropDuplicates")])
    f.run(thread, "amount", AGE | {"regressors": ["amount"]})
    script, stata = check(f)
    assert body(script, 1).index("ceteris_doubles paid amount age") < body(script, 1).index("ceteris_complete")
    assert stata.used[2].home.nunique() == 30 and stata.used[2].home.dtype == object
    # Grouped by in one model, it stays text for all on the same data, and Stata refuses to put it in another.
    rows = np.arange(len(frame))
    panel = panel_spec("re", ["age"], "classical", "wage")
    grouping = {
        "cluster": (AGE | {"se": "cluster", "clusterBy": "home"}, []),
        "unit": (panel | {"estimator": {"kind": "re", "unit": "home"}}, []),
        "time": (panel, [{"kind": "hausman", "time": "home"}]),
    }
    for name, (spec, tests) in grouping.items():
        f = one_run(tmp_path / name, frame.assign(nr=rows // 5), spec, tests=tests)
        f.run(f.project["threads"][0]["id"], "age", AGE | {"outcome": "home", "regressors": ["age"]})
        stops(f, "no observations")


def test_only_a_csv_column_is_made_doubles_for_a_model(tmp_path):
    """Any other file's long whole numbers are text only where Stata can't be sure of them."""
    f = excel_run(tmp_path, [1 + i % 9 for i in range(60)], AGE | {"regressors": ["age", "x"]}, [])
    script, _ = check(f)
    assert not any("ceteris_doubles" in line for line in body(script, 1))


@pytest.mark.parametrize("kind", ["numeric", "binary", "log"])
def test_an_error_in_an_excel_column_that_only_its_type_calls_numbers_stops_a_run_that_uses_it(tmp_path, kind):
    """The app may hold the text #N/A there, a cluster of its own, where Stata has a missing value."""
    cells = [["#N/A", 2, 3, 4][i % 4] for i in range(60)]
    by_x = AGE | {"se": "cluster", "clusterBy": "x"}
    f = excel_run(tmp_path / "text", cells, by_x, [], kind=kind)
    assert f.expected[f.project["runs"][0]["id"]]["result"]["n"] == 60
    stops(f, UNSURE)
    # Nor does a step that is off, one on text or a dummy show that it holds numbers.
    for name, other in {
        "a step that is off": {"clean": [block("filter", column="x", op=">", value=1) | {"enabled": False}]},
        "a step on text": {"clean": [block("filter", column="x", op="!=", value="2")]},
        "a dummy": {"terms": [dummies(["x"], [2], three=[3])]},
    }.items():
        f = excel_run(tmp_path / name, cells, AGE, [], kind=kind)
        f.run(f.project["threads"][0]["id"], "age", AGE, **other)
        assert 'local doubted ""\nforeach column in x {' in export_stata(f.project), name
    # With no error in it, or once a run has used it as numbers, nothing is in doubt.
    check(excel_run(tmp_path / "plain", [1 + i % 9 for i in range(60)], by_x, [], kind=kind))


def test_an_error_cell_in_an_excel_column_that_a_run_uses_as_numbers_is_missing_everywhere(tmp_path):
    rng = np.random.default_rng(6)
    rows = [["wage", "age", "x"], *([float(w), i % 7, 1 + i % 5] for i, w in enumerate(rng.normal(10, 2, 60)))]
    square = {"id": "p", "name": "x2", "kind": "power", "inputs": ["x"], "params": {"power": 2}}
    uses = {
        "regressor": {"spec": AGE | {"regressors": ["age", "x"]}},
        "outcome": {"spec": AGE | {"outcome": "x"}},
        "term": {"spec": AGE | {"regressors": ["age", "x2"]}, "terms": [square]},
        "filter": {"spec": AGE, "clean": [block("filter", column="x", op=">", value=1)]},
        "renamed": {
            "spec": AGE | {"regressors": ["age", "z"]},
            "clean": [block("rename", **{"from": "x", "to": "z"}), block("filter", column="z", op=">", value=1)],
        },
    }
    for name, use in uses.items():
        f = Fixture(tmp_path / name)
        data = f.dataset("e.xlsx", "xlsx", special({"C4": ("e", "#N/A")}, xlsx(rows)))
        thread = f.thread(data, {"column": "age"}, small_sample=False)
        f.run(thread, use["spec"]["regressors"][0], **use)
        f.run(thread, "age", AGE | {"se": "cluster", "clusterBy": "x"}, clean=[block("dropMissing", columns=["x"])])
        _, stata = check(f)
        assert next(entry["n"] for entry in stata.runs[2] if "n" in entry) == 59, name


TIME = {"kind": "hausman", "time": "year"}
SLOPES = [
    {"kind": "joint", "terms": ["married", "union"]},
    {"kind": "linear", "combination": [{"term": "union", "weight": 1}], "value": 0, "direction": "+"},
    {
        "kind": "restrictions",
        "restrictions": [
            {"combination": [{"term": "union", "weight": 1}, {"term": "married", "weight": -1}], "value": 0.01},
            {"combination": [{"term": "expersq", "weight": 100}], "value": -0.5},
        ],
    },
]
WITHIN = ["expersq", "married", "union"]


def panel_runs(f: Fixture, data: str, specs: list[dict], tests=(), **steps) -> Fixture:
    thread = f.thread(data, {"column": "union"}, small_sample=True)
    for spec in specs:
        f.run(thread, "union", spec, tests=tests, **steps)
    return f


def test_wagepan_gives_the_engines_fixed_and_random_effects_and_both_hausman_tests(tmp_path):
    """Wooldridge Example 14.4: a balanced panel, where experience moves with the period dummies within a worker."""
    f = Fixture(tmp_path)
    data = f.sample("wagepan")
    both = ("cluster", "classical")
    panel_runs(f, data, [panel_spec("fe", [*WITHIN, *YEARS], se) for se in both], [*SLOPES, TIME])
    panel_runs(f, data, [panel_spec("re", EXAMPLE_144, se) for se in both], [*SLOPES, TIME])
    panel_runs(f, data, [{"outcome": "lwage", "regressors": EXAMPLE_144, "estimator": {"kind": "ols"}, "se": "HC1"}])
    script, stata = check(f)
    model = f"lwage {' '.join(EXAMPLE_144)}"
    assert body(script, 3)[:18] == [
        "ceteris_known lwage educ black hisp exper expersq married union d81 d82 d83 d84 d85 d86 d87 nr",
        "ceteris_grouped nr",
        "ceteris_doubles lwage educ black hisp exper expersq married union d81 d82 d83 d84 d85 d86 d87",
        "ceteris_sized lwage educ black hisp exper expersq married union d81 d82 d83 d84 d85 d86 d87",
        "egen long ceteris_unit = group(nr)",
        "quietly xtset ceteris_unit",
        f"quietly xtreg {model} if !missing(ceteris_unit), re vce(cluster ceteris_unit)",
        f"ceteris_level {model}",
        "ceteris_complete",
        "ceteris_few_clusters units",
        f"ceteris_factor {model}, cluster(ceteris_unit)",
        "quietly ceteris_posted 1 e(N_clust)-1",
        "ceteris_shown",
        "ceteris_effect_clustered union 1",
        "ceteris_detectable",
        "estimates store ceteris_model",
        "ceteris_rests married 1 , union 1",
        "if ceteris_rest == 0 {",
    ]
    slopes = f"lwage {' '.join([*WITHIN, *YEARS])}"
    clustered, classical = body(script, 1), body(script, 2)
    assert f"quietly xtreg {slopes} if !missing(ceteris_unit), fe vce(cluster ceteris_unit)" in clustered
    assert f"ceteris_factor {slopes}, cluster(ceteris_unit)" in clustered
    assert f"xtreg {slopes} if !missing(ceteris_unit), fe" in classical
    assert not any(line.startswith("ceteris_factor") for line in classical)
    assert f"ceteris_hausman {slopes}, cluster(ceteris_unit) time(year)" in clustered
    assert [line for line in clustered if "ceteris_model" in line] == [
        "estimates store ceteris_model",
        "quietly estimates restore ceteris_model",
    ]
    assert clustered[-1] == "drop ceteris_unit"
    assert "* Run 3: lwage on educ, black, hisp, exper, expersq, married, union, d81" in script
    assert ", random effects by nr, cluster SEs by nr\n" in script
    # Only pooled OLS has an HC3 column.
    assert script.count("vce(hc3)") == 1
    # hausman compares every regressor both share, the period dummies too, so it isn't the card's test here.
    assert not any("hausman" in entry for run in stata.runs.values() for entry in run)


@pytest.mark.parametrize("se", ["cluster", "classical"])
@pytest.mark.parametrize("kind", ["fe", "re"])
def test_an_unbalanced_panel_with_missing_values_units_known_by_text_and_rows_left_out(
    tmp_path, wooldridge_data, kind, se
):
    frame = unbalanced(wooldridge_data("wagepan"))[["nr", "year", "lwage", "educ", *WITHIN]].reset_index(drop=True)
    frame["nr"] = [f"worker {nr}" for nr in frame.nr]
    frame.loc[::17, "nr"] = ""
    frame.loc[::23, "married"] = np.nan
    f = Fixture(tmp_path)
    data = f.dataset("p.csv", "csv", frame.to_csv(index=False).encode())
    regressors = WITHIN if kind == "fe" else ["educ", *WITHIN]
    left_out = panel_spec(kind, regressors, se) | {"excludeRows": [4, 40, 41, 200]}
    clean = [block("filter", column="year", op="!=", value=1983)]
    panel_runs(f, data, [panel_spec(kind, regressors, se), left_out], [*SLOPES, TIME])
    panel_runs(f, data, [left_out], [{"kind": "hausman"}], clean=clean)
    script, stata = check(f)
    condition = " if ceteris_kept == 1 & !missing(ceteris_unit)"
    assert any(
        line.endswith(f"{condition}, {kind}{' vce(cluster ceteris_unit)' * (se == 'cluster')}")
        for line in body(script, 2)
    )
    assert body(script, 2)[-2:] == ["drop ceteris_kept", "drop ceteris_unit"]
    # Every regressor both models share is compared, so Stata's own command gives the textbook test too.
    assert all(sum("hausman" in entry for entry in stata.runs[i]) == 1 for i in stata.runs)


def test_every_reading_under_every_estimator_is_in_the_do_file(tmp_path):
    f = readings(tmp_path)
    script, stata = check(f)
    runs = {
        name: next(i for i, run in enumerate(f.project["runs"], 1) if name in run["spec"]["regressors"])
        for name in ("xsq", "x_d", "own", "luv", "x_w", "lx_d")
    }
    first = body(script, runs["xsq"])
    at = first.index("summarize x if e(sample)")
    effect = "ceteris_effect x 1 xsq ceteris_weight1"
    assert first[at : at + 4] == [
        "summarize x if e(sample)",
        "scalar ceteris_average1 = r(mean)",
        "scalar ceteris_weight1 = (2) * ceteris_average1",
        effect,
    ]
    assert first[-2:] == [effect, "ceteris_detectable"] and first.count(effect) == 2
    assert first.count("summarize x if e(sample)") == 1

    # An average may be of a column that no other line of the run uses.
    assert "ceteris_known w" in body(script, runs["x_w"])
    assert "ceteris_effect lx 0.01 lx_d 0.01" in body(script, runs["lx_d"])

    def said(run: int) -> list[str]:
        return [e.get("says", "effect") for e in stata.runs[run] if "effect" in e or "says" in e]

    assert said(runs["x_d"]) == ["At d = 0:", "effect", "At d = 1:", "effect"] * 2
    alone = said(runs["own"] + 2)
    refused = "Ceteris gives it no standard error: the rows of one cluster alone identify it."
    assert alone == [*alone[:-6], "At own = 0:", "effect", "At own = 1:", "effect", refused, alone[-1]]
    assert said(runs["luv"]) == [
        *["Ceteris gives no effect at these averages: it would divide by one that is 0."] * 2,
        "Ceteris gives no smallest detectable effect: the effect has no standard error.",
    ]


def small_panel(seed: int, units: int = 40, periods: int = 5) -> pd.DataFrame:
    rng = np.random.default_rng(seed)
    unit, year = np.repeat(np.arange(units), periods), np.tile(np.arange(periods), units)
    effect = rng.normal(size=units)[unit]
    x, z = rng.normal(size=(2, len(unit))) + 0.5 * effect
    frame = pd.DataFrame({"nr": unit, "year": 2000 + year, "x": x, "z": z, "fixed": effect.round(2), "trend": year**2})
    return frame.assign(y=x - z + effect + rng.normal(size=len(unit)))


@pytest.mark.parametrize(("units", "warns"), [(39, True), (40, False)])
@pytest.mark.parametrize("kind", ["ols", "fe", "re", "2sls"])
def test_a_clustered_model_with_under_40_clusters_carries_the_warning(tmp_path, kind, units, warns):
    frame = small_panel(3, units=units)
    if kind in ("fe", "re"):
        spec = panel_spec(kind, ["x"], "cluster", "y")
    else:
        more = {"endogenous": "x", "instruments": ["z"]} if kind == "2sls" else {}
        spec = {"outcome": "y", "regressors": ["x"], "estimator": {"kind": kind} | more}
        spec |= {"se": "cluster", "clusterBy": "nr"}
    _, stata = check(one_run(tmp_path, frame, spec))
    assert any("too small with under 40" in entry.get("says", "") for entry in stata.runs[1]) is warns


def hausman_run(folder, frame: pd.DataFrame, regressors: list[str], *, kind="re", se="cluster", time="year"):
    test = {"kind": "hausman"} | ({"time": time} if time else {})
    return one_run(folder, frame, panel_spec(kind, regressors, se, "y"), tests=[test])


@pytest.mark.parametrize("seed", range(6))
def test_the_hausman_tests_compare_what_the_card_compares(tmp_path, seed):
    """Regressors that never change within a unit, are the same for all in a period or make a collinear set within units
    are left out, wherever they stand."""
    frame = small_panel(seed)
    frame["twice"] = frame.x + frame.fixed
    frame["fixed2"] = np.round(np.random.default_rng(seed + 100).normal(size=40), 2)[frame.nr]
    frame = frame.sample(frac=0.9, random_state=seed).sort_index()
    cases = {
        "plain": (["x", "z"], "year", ["x", "z"]),
        "period": (["trend", "x", "z"], "year", ["x", "z"]),
        "no time": (["trend", "x", "z"], None, ["trend", "x", "z"]),
        "never changes": (["fixed", "x"], "year", ["x"]),
        "collinear": (["x", "fixed2", "twice", "z"], "year", ["z"]),
    }
    for name, (regressors, time, compared) in cases.items():
        f = hausman_run(tmp_path / name, frame, regressors, time=time)
        assert f.expected[f.project["runs"][0]["id"]]["tests"][0]["terms"] == compared, name
        check(f)


def test_a_regressor_whose_averages_the_model_holds_is_left_out_of_the_hausman_tests(tmp_path):
    frame = small_panel(3)
    # Its average is fixed.
    frame["split"] = np.where(frame.year == 2000, 5 * frame.fixed, 0)
    f = hausman_run(tmp_path, frame, ["fixed", "split", "x"])
    assert f.expected[f.project["runs"][0]["id"]]["tests"][0]["terms"] == ["x"]
    _, stata = check(f)
    assert not any("hausman" in entry for entry in stata.runs[1])


def test_a_column_of_a_regressors_own_averages_leaves_it_out_though_rounded(tmp_path):
    """As a file holds them, to 13 decimals. The tests of z are given."""
    frame = small_panel(3)
    frame["average"] = frame.groupby("nr").x.transform("mean").round(13)
    f = hausman_run(tmp_path, frame, ["average", "x", "z"])
    assert f.expected["run-0"]["tests"][0]["terms"] == ["z"]
    check(f)


def test_a_hausman_test_with_nothing_to_compare_says_so(tmp_path):
    for name, regressors in (("fixed", ["fixed"]), ("period", ["fixed", "trend"])):
        f = hausman_run(tmp_path / name, small_panel(1), regressors)
        assert f.expected[f.project["runs"][0]["id"]]["tests"][0].keys() == {"test", "unavailable"}
        check(f)


def test_a_hausman_test_a_lone_row_stops_random_effects_from_giving_is_refused_as_in_the_app(tmp_path):
    f = hausman_run(tmp_path, lone_row(3e5).rename(columns={"lwage": "y"}), ["x"], kind="fe", time=None)
    (test,) = f.expected["run-0"]["tests"]
    assert test["unavailable"].startswith("Without row 121 random effects can't identify x, so")
    check(f)
    # The next run finds nothing left over from this one.
    runs = f.project["runs"]
    runs.append(runs[0] | {"id": "run-1"})
    stata = Stata(f.folder)
    stata.run(export_stata(f.project))
    same_hausman(stata.runs[2], test)
    assert sum("Hausman tests aren't here" in e.get("says", "") for e in stata.runs[2]) == 1


def test_a_hausman_test_names_every_lone_row_as_the_app_does(tmp_path):
    frame = small_panel(3, units=230)[["nr", "x", "z", "y"]]
    frame.loc[[120, 1121], ["nr", "x", "z"]] = [[901, 1e6, 0], [902, 0, 1e6]]
    f = hausman_run(tmp_path, frame, ["x", "z"], kind="fe", time=None)
    (test,) = f.expected["run-0"]["tests"]
    assert test["unavailable"].startswith("Without rows 121 and 1,122 random effects can't identify x, so no SE")
    check(f)


def test_a_lone_row_random_effects_can_do_without_is_never_the_reason(tmp_path):
    """Pooled, the row alone identifies x. With units this far apart random effects goes by the changes within them."""
    frame = lone_row(1.5e5).rename(columns={"lwage": "y"})
    f = hausman_run(tmp_path, frame.assign(y=frame.y + 1e3 * (frame.nr % 5)), ["x"], kind="fe", time=None)
    assert "vary in too few of the clusters" in f.expected["run-0"]["tests"][0]["unavailable"]
    check(f)


@pytest.mark.parametrize("kind", ["fe", "re"])
@pytest.mark.parametrize("time", ["year", None])
def test_two_years_in_a_row_leave_the_hausman_tests_in(tmp_path, kind, time):
    """The year lies 2,000 of its changes from zero. The next run finds the data as they were."""
    frame = small_panel(3, periods=2)
    f = hausman_run(tmp_path, frame.sample(frac=0.9, random_state=1).sort_index(), ["year", "x"], kind=kind, time=time)
    assert f.expected["run-0"]["tests"][0]["terms"] == (["x"] if time else ["year", "x"])
    check(f)
    f.project["runs"].append(f.project["runs"][0] | {"id": "run-1"})
    stata = Stata(f.folder)
    stata.run(export_stata(f.project))
    assert stata.runs[2] == stata.runs[1]


# Where small_panel's 40 units lie, from 0 to 1, for a test to put them far from one another.
PLACES = np.random.default_rng(1).permutation(40) / 39


@pytest.mark.parametrize("name", ["x", "y"])
@pytest.mark.parametrize("kind", ["fe", "re"])
@pytest.mark.parametrize(("apart", "given"), [(1e5, True), (1.25e6, False)])
def test_a_hausman_test_is_left_out_where_a_column_hardly_changes_within_a_unit(tmp_path, kind, name, apart, given):
    """apart: how far the units lie from one another, in times the most the column changes within one. The app gives all
    of these, and the do-file goes on to the next run."""
    frame = small_panel(3)
    widest = frame.groupby("nr")[name].agg(np.ptp).max()
    far = frame.assign(**{name: frame[name] + apart * widest * PLACES[frame.nr]})
    f = hausman_run(tmp_path, far, ["x"], kind=kind, time=None)
    assert f.expected["run-0"]["tests"][0]["terms"] == ["x"]
    runs = f.project["runs"]
    runs.append(runs[0] | {"id": "run-1"})
    stata = Stata(f.folder)
    stata.run(export_stata(f.project))
    for run in (1, 2):
        if given:
            same_hausman(stata.runs[run], f.expected["run-0"]["tests"][0])
            continue
        assert any(f"{name} changes so little within a unit" in e.get("says", "") for e in stata.runs[run])
        assert not any("test" in e or "hausman" in e for e in stata.runs[run])


@pytest.mark.parametrize("name", ["x", "y"])
@pytest.mark.parametrize("level", [3e6, -3e6])
def test_a_level_all_units_share_leaves_the_hausman_tests_in(tmp_path, name, level):
    frame = small_panel(3).round(4)
    f = hausman_run(tmp_path, frame.assign(**{name: frame[name] + level * np.ptp(frame[name])}), ["x"], kind="fe")
    assert f.expected["run-0"]["tests"][0]["terms"] == ["x"]
    check(f)


def shares(decimals: int) -> pd.DataFrame:
    """share adds to 1 in every unit, but for what rounding it to so many decimals leaves."""
    frame = small_panel(0)
    share = np.random.default_rng(11).dirichlet(np.ones(5), 40).ravel().round(decimals)
    return frame.assign(share=share, y=frame.y + 3 * share, x=frame.x.round(4))


@pytest.mark.parametrize(("decimals", "terms"), [(5, ["share", "x"]), (15, ["x"])])
def test_the_hausman_tests_judge_by_ceteris_rule_whether_units_averages_differ(tmp_path, decimals, terms):
    f = hausman_run(tmp_path, shares(decimals), ["share", "x"], time=None)
    assert f.expected["run-0"]["tests"][0]["terms"] == terms
    check(f)


def test_an_average_every_unit_shares_is_left_out_of_the_hausman_tests_however_large(tmp_path):
    frame = small_panel(5).round(4)
    f = hausman_run(tmp_path, frame.assign(trend=frame.trend + 1), ["x", "trend"], kind="fe", time=None)
    assert f.expected["run-0"]["tests"][0]["terms"] == ["x"]
    check(f)


def test_an_average_another_regressors_average_gives_is_left_out_of_the_hausman_tests(tmp_path):
    frame = small_panel(3)
    # x of the unit's next year, and of its first in its last, so the two average alike.
    later = frame.x.to_numpy().reshape(40, 5)[:, [1, 2, 3, 4, 0]].ravel()
    f = hausman_run(tmp_path, frame.assign(later=later), ["x", "later", "z"], time=None)
    assert f.expected["run-0"]["tests"][0]["terms"] == ["x", "z"]
    check(f)


def test_a_hausman_test_is_left_out_where_units_averages_differ_by_little_more_than_rounding(tmp_path):
    """The app compares both. The do-file goes on to the next run."""
    f = hausman_run(tmp_path, shares(8), ["share", "x"], time=None)
    assert f.expected["run-0"]["tests"][0]["terms"] == ["share", "x"]
    runs = f.project["runs"]
    runs.append(runs[0] | {"id": "run-1"})
    stata = Stata(f.folder)
    stata.run(export_stata(f.project))
    for run in (1, 2):
        assert any("averages of share differ so little" in e.get("says", "") for e in stata.runs[run])
        assert not any("test" in e or "hausman" in e or "display" in e for e in stata.runs[run])


@pytest.mark.parametrize(("apart", "given"), [(5e-4, True), (5e-5, False)])
def test_the_textbook_test_alone_is_left_out_of_regressors_that_are_nearly_copies(tmp_path, apart, given):
    frame = small_panel(4)
    copy = frame.x + apart * np.random.default_rng(1).normal(size=len(frame))
    f = hausman_run(tmp_path, frame.assign(copy=copy), ["x", "copy"], kind="fe", time=None)
    (test,) = f.expected["run-0"]["tests"]
    assert "statistic" in test["textbook"]
    stata = Stata(f.folder)
    stata.run(export_stata(f.project))
    if given:
        same_hausman(stata.runs[1], test)
        return
    robust = next(e for e in stata.runs[1] if "test" in e)
    assert [robust["test"], robust["p"]] == pytest.approx([test["statistic"], test["p"]], rel=1e-6)
    assert any("The textbook test isn't here" in e.get("says", "") for e in stata.runs[1])
    assert not any("hausman" in e or "display" in e for e in stata.runs[1])


def test_the_textbook_test_counts_an_average_every_unit_shares_as_the_constant(tmp_path):
    """Its variance components have one regressor fewer between units than within them."""
    frame = small_panel(3, units=22, periods=4)
    far = frame.assign(y=frame.y + 1e3 * np.random.default_rng(1).normal(size=22)[frame.nr])
    # Out of order, scaling rounds the average differently in some units.
    f = hausman_run(tmp_path, far.sample(frac=1, random_state=1), ["x", "trend"], kind="fe", time=None)
    assert "statistic" in f.expected["run-0"]["tests"][0]["textbook"]
    check(f)


@pytest.mark.parametrize(("apart", "given"), [(1e5, True), (1.2e5, False)])
@pytest.mark.parametrize("regressors", [["x"], ["x", "z"]])
def test_no_hausman_test_where_the_outcome_and_a_regressor_are_too_far_apart_together(
    tmp_path, regressors, apart, given
):
    frame = small_panel(3)
    far = apart * PLACES[frame.nr]
    f = hausman_run(tmp_path, frame.assign(x=frame.x + far, y=frame.y + far), regressors, time=None)
    (test,) = f.expected["run-0"]["tests"]
    assert "terms" in test if given else "vary too little" in test["unavailable"]
    check(f)


def test_the_hausman_tests_hold_beside_a_near_copy_and_a_far_apart_outcome(tmp_path):
    frame = small_panel(18)
    copy = frame.x + 2e-5 * np.random.default_rng(2).normal(size=len(frame))
    frame = frame.assign(copy=copy, y=frame.y + 5e5 * PLACES[frame.nr])
    f = hausman_run(tmp_path, frame, ["x", "copy"], time=None)
    assert f.expected["run-0"]["tests"][0]["terms"] == ["x", "copy"]
    stata = Stata(f.folder)
    stata.run(export_stata(f.project))
    same_hausman(stata.runs[1], f.expected["run-0"]["tests"][0])


def test_statas_own_hausman_is_shown_only_where_it_gives_the_textbook_statistic(tmp_path):
    frame = small_panel(3)
    for apart, shown in ((1e3, True), (1e5, False)):
        far = frame.assign(y=frame.y + apart * PLACES[frame.nr])
        f = hausman_run(tmp_path / str(shown), far, ["x", "z"], time=None)
        _, stata = check(f)
        assert "statistic" in f.expected["run-0"]["tests"][0]["textbook"]
        assert any("hausman" in e for e in stata.runs[1]) == shown
        assert any("Stata's own hausman isn't here" in e.get("says", "") for e in stata.runs[1]) != shown


def test_a_regressor_stata_leaves_out_of_random_effects_leaves_the_hausman_tests_out(tmp_path):
    """Once a column's smallest value is off, xtreg can judge it collinear where it didn't in the model itself."""
    frame = small_panel(3)
    copy = frame.z + 3e-9 * np.random.default_rng(1).normal(size=40)[frame.nr]
    f = hausman_run(tmp_path, frame.assign(copy=copy), ["x", "z", "copy"], se="classical", time=None)
    stata = Stata(f.folder)
    stata.run(export_stata(f.project))
    assert any("leaves a regressor out of random effects" in e.get("says", "") for e in stata.runs[1])
    assert not any("test" in e or "hausman" in e for e in stata.runs[1])


@pytest.mark.parametrize("regressors", [["x", "copy", "z"], ["x", "copy"]])
def test_no_hausman_test_where_stata_takes_a_near_copy_within_units_for_a_copy(tmp_path, regressors):
    """The app keeps the copy, and compares it."""
    frame, rng = small_panel(3), np.random.default_rng(1)
    copy = frame.x + rng.normal(size=40)[frame.nr] + 1e-8 * rng.normal(size=len(frame))
    f = hausman_run(tmp_path, frame.assign(copy=copy), regressors, se="classical", time=None)
    assert f.expected["run-0"]["tests"][0]["terms"] == regressors
    stata = Stata(f.folder)
    stata.run(export_stata(f.project))
    assert any("Stata leaves out of fixed effects" in e.get("says", "") for e in stata.runs[1])
    assert not any("test" in e or "hausman" in e for e in stata.runs[1])


@pytest.mark.parametrize("apart", [1e2, 1e5])
def test_a_balance_sheet_that_adds_up_within_units_leaves_the_hausman_tests_in(tmp_path, apart):
    """What rounding to the cent leaves of the relation isn't a regressor of its own, however long its columns are."""
    rng, frame = np.random.default_rng(1), small_panel(3)
    assets = (apart * PLACES[frame.nr] + 10 * rng.normal(size=len(frame))).round(2)
    equity = (rng.normal(size=len(frame)) + PLACES[frame.nr]).round(2)
    debts = (assets - equity + rng.normal(size=40).round(2)[frame.nr]).round(2)
    f = hausman_run(
        tmp_path,
        frame.assign(assets=assets, equity=equity, debts=debts),
        ["assets", "debts", "equity", "z"],
        se="classical",
        time=None,
    )
    assert f.expected["run-0"]["tests"][0]["terms"] == ["z"]
    stata = Stata(f.folder)
    stata.run(export_stata(f.project))
    same_hausman(stata.runs[1], f.expected["run-0"]["tests"][0])


def test_a_sum_to_the_cent_far_from_zero_leaves_the_hausman_tests_in(tmp_path):
    """Such a column's last digits are rounded at its level, which taking its smallest value off doesn't undo."""
    rng, frame = np.random.default_rng(1), small_panel(3)
    a, b = (50_000 + frame.x).round(2), frame.z.round(2)
    both = (a + b + rng.normal(size=40).round(2)[frame.nr]).round(2)
    frame = frame.assign(a=a, b=b, both=both, w=rng.normal(size=len(frame)))
    f = hausman_run(tmp_path, frame, ["a", "b", "both", "w"], se="classical", time=None)
    assert f.expected["run-0"]["tests"][0]["terms"] == ["w"]
    stata = Stata(f.folder)
    stata.run(export_stata(f.project))
    same_hausman(stata.runs[1], f.expected["run-0"]["tests"][0])


def test_a_near_copy_beside_another_is_never_taken_for_a_copy(tmp_path):
    """The first near copy is mostly rounding beside x, which must not hide what the second holds of its own."""
    rng, frame = np.random.default_rng(704), small_panel(3)

    def per_unit():
        return rng.normal(size=40)[frame.nr]

    x = frame.x + 1e4 * PLACES[frame.nr]
    near = x + per_unit() + 1e-4 * rng.normal(size=len(frame))
    f = hausman_run(
        tmp_path,
        frame.assign(
            x=x,
            near=near,
            both=x + near + per_unit(),
            nearer=frame.z + per_unit() + 3e-9 * rng.normal(size=len(frame)),
            w=rng.normal(size=len(frame)),
        ),
        ["x", "near", "both", "z", "nearer", "w"],
        se="classical",
        time=None,
    )
    stata = Stata(f.folder)
    stata.run(export_stata(f.project))
    assert any("that is only nearly so within a unit" in e.get("says", "") for e in stata.runs[1])


def test_a_regressor_in_a_relation_stata_takes_for_two_isnt_compared(tmp_path):
    """Without x, Stata takes both for the sum of near and z, so by its count x would be a regressor of its own."""
    rng, frame = np.random.default_rng(0), small_panel(3)

    def per_unit():
        return rng.normal(size=40)[frame.nr]

    z = 1e4 * frame.z
    f = hausman_run(
        tmp_path,
        frame.assign(
            near=frame.x + per_unit() + 1e-5 * rng.normal(size=len(frame)),
            z=z,
            both=frame.x + z + per_unit(),
            w=rng.normal(size=len(frame)),
        ),
        ["x", "near", "z", "both", "w"],
        se="classical",
        time=None,
    )
    assert f.expected["run-0"]["tests"][0]["terms"] == ["near", "w"]
    stata = Stata(f.folder)
    stata.run(export_stata(f.project))
    same_hausman(stata.runs[1], f.expected["run-0"]["tests"][0])


def test_no_hausman_test_where_stata_estimates_other_variance_components(tmp_path):
    """Two averages this alike are one to Stata once the smallest values are off, but not in the model itself."""
    frame = small_panel(13)
    near = frame.x + 1e-8 * np.random.default_rng(10).normal(size=40)[frame.nr]
    spec = panel_spec("re", ["x", "near", "z"], "classical", "y")
    f = one_run(
        tmp_path, frame.assign(near=near), spec, tests=[{"kind": "hausman"}, {"kind": "hausman", "time": "year"}]
    )
    stata = Stata(f.folder)
    stata.run(export_stata(f.project))
    said = [e.get("says", "") for e in stata.runs[1]]
    assert len([line for line in said if "another sigma_u" in line]) == 2
    assert not any("compare" in line for line in said)


@pytest.mark.parametrize(("noise", "decimals"), [(1e-4, 15), (1e-2, 10)])
def test_the_difference_of_near_copies_leaves_the_hausman_tests_in(tmp_path, noise, decimals):
    """Taking near copies from each other multiplies their rounding, which isn't a regressor of its own."""
    rng, frame = np.random.default_rng(1), small_panel(3)
    near = frame.x + noise * rng.normal(size=len(frame))
    gap = ((near - frame.x) / noise).round(decimals) + rng.normal(size=40)[frame.nr]
    f = hausman_run(
        tmp_path,
        frame.assign(near=near, gap=gap),
        ["x", "near", "gap", "z"],
        se="classical",
        time=None,
    )
    assert f.expected["run-0"]["tests"][0]["terms"] == ["z"]
    stata = Stata(f.folder)
    stata.run(export_stata(f.project))
    same_hausman(stata.runs[1], f.expected["run-0"]["tests"][0])


@pytest.mark.parametrize(("quieter", "given"), [(1e-3, True), (1e-5, False)])
def test_no_hausman_test_where_the_ses_of_what_it_compares_are_far_apart(tmp_path, quieter, given):
    """Half the units have so little noise that Stata's test loses their variance beside the others'."""
    rng, frame = np.random.default_rng(3), small_panel(3)
    quiet = frame.nr >= 20
    noise = np.where(quiet, quieter, 1) * (rng.normal(size=len(frame)) + rng.normal(size=40)[frame.nr])
    turned = np.where(quiet, -frame.x, frame.x)
    frame = frame.assign(turned=turned, quiet=quiet * 1, y=frame.x + turned + noise)
    f = hausman_run(tmp_path, frame, ["x", "turned", "quiet"], time=None)
    assert f.expected["run-0"]["tests"][0]["terms"] == ["x", "turned"]
    stata = Stata(f.folder)
    stata.run(export_stata(f.project))
    if given:
        same_hausman(stata.runs[1], f.expected["run-0"]["tests"][0])
        return
    assert any("so unlike one another" in e.get("says", "") for e in stata.runs[1])
    assert not any("test" in e or "hausman" in e for e in stata.runs[1])


def test_the_do_file_measures_the_rounding_of_a_clustered_test_as_the_app_does(tmp_path, monkeypatch):
    seen, sound = [], inference.sound

    def measured(fit, turned, smallest):
        seen.append(fit.rounding / np.sqrt(len(fit.x)) / smallest)
        return sound(fit, turned, smallest)

    monkeypatch.setattr(inference, "sound", measured)
    f = hausman_run(tmp_path, small_panel(3, units=8), ["x", "z"], time=None)
    assert "terms" in f.expected["run-0"]["tests"][0]
    _, stata = check(f)
    assert stata.scalars["ceteris_rounding"] / seen[-1] == pytest.approx(1, rel=1e-6)


def test_a_hausman_test_left_out_of_far_apart_units_never_stops_the_do_file(tmp_path):
    """Stata's random effects of such an outcome are other numbers than the app's, which stops the do-file elsewhere."""
    frame = small_panel(3)
    far = frame.assign(y=frame.y + np.round(1e12 * np.random.default_rng(1).normal(size=40))[frame.nr])
    f = hausman_run(tmp_path, far, ["x", "z"], kind="fe", time=None)
    stata = Stata(f.folder)
    stata.run(export_stata(f.project))
    assert any("y changes so little within a unit" in e.get("says", "") for e in stata.runs[1])


def test_a_time_column_with_a_period_per_row_leaves_nothing_out(tmp_path):
    frame = small_panel(2)
    frame["year"] = np.arange(len(frame))
    check(hausman_run(tmp_path, frame, ["x", "z"]))


def test_a_row_without_a_period_shares_none(tmp_path):
    frame = small_panel(2)
    frame["year"] = np.where(np.arange(len(frame)) % 9 == 0, np.nan, np.arange(len(frame)))
    f = hausman_run(tmp_path, frame, ["x", "z"])
    assert f.expected["run-0"]["tests"][0]["terms"] == ["x", "z"]
    check(f)


def test_a_factor_that_only_one_coefficient_has_stops_the_do_file(tmp_path):
    f = one_run(tmp_path, small_panel(4), panel_spec("fe", ["x", "z"], "cluster", "y"))
    stata = Stata(f.folder)
    stata.xtreg_factor["cluster"] = np.array([[1, 1, 1], [1, 1.01, 1], [1, 1, 1]])
    with pytest.raises(StataError, match=UNSURE):
        stata.run(export_stata(f.project))


def test_no_textbook_statistic_where_the_variances_difference_isnt_positive_definite(tmp_path):
    seen = set()
    for seed in range(12):
        frame = small_panel(seed, units=12, periods=3)
        f = hausman_run(tmp_path / str(seed), frame.assign(y=frame.y - 3 * frame.fixed), ["x", "z"])
        seen.add("unavailable" in f.expected[f.project["runs"][0]["id"]]["tests"][0]["textbook"])
        check(f)
    assert seen == {True, False}


@pytest.mark.parametrize(
    ("smallest", "said"),
    [
        (2e-8, None),
        (5e-9, "isn't here"),
        (2e-10, "isn't here"),
        (5e-11, "can't be computed"),
        (-0.1, "can't be computed"),
    ],
)
def test_the_textbook_statistic_goes_by_how_far_the_variances_difference_is_from_singular(tmp_path, smallest, said):
    """What only rounding makes positive gives no statistic, as in regression/panel.py, and what rounding could move by
    1e-6 is left out."""
    f = hausman_run(tmp_path, small_panel(3), ["x", "z"])
    _, stata = check(f)
    stata.matrices["ceteris_V_fixed"], stata.matrices["ceteris_V_random"] = np.eye(2), np.diag([0.5, 1 - smallest])
    for which in ("b_fixed", "V_fixed", "b_random", "V_random"):
        stata.columns[f"ceteris_{which}"] = ["x", "z"]
    stata.scalars["ceteris_freedom"] = 1.0
    stata.line("ceteris_textbook x z", {})
    assert stata.scalars["ceteris_definite"] == (said is None)
    assert (
        "display" in stata.runs[1][-1] if said is None else any(said in e.get("says", "") for e in stata.runs[1][-2:])
    )


@pytest.mark.parametrize("which", ["first stage", "endogeneity", "hausman"])
def test_a_test_stata_drops_a_restriction_from_is_said_to_be_none_of_ceteris(tmp_path, which):
    """Another data file, or Stata's own tolerance, can make it drop one that the app kept."""
    if which == "hausman":
        f = hausman_run(tmp_path, small_panel(3), ["x", "z"])
    else:
        tests = [{"kind": "endogeneity"}] if which == "endogeneity" else []
        f = one_run(tmp_path, iv_frame(7), iv_spec(["exper"], ["z", "w"], "cluster", "g"), tests=tests)
    script, stata = check(f)
    assert not any("dropped a restriction" in e.get("error", "") for e in stata.runs[1])
    stata = Stata(f.folder)
    stata.drops = True
    printed = stata.run(script).runs[1]
    if which == "hausman":
        assert "Stata dropped a restriction" in printed[-1]["error"] and not any("test" in e for e in printed)
        return
    after = [printed[i + 1].get("error", "") for i, e in enumerate(printed) if e.get("df_r", 86) < 86]
    assert after and all("Stata dropped a restriction" in said for said in after)
    assert len(after) == {"first stage": 2, "endogeneity": 3}[which]
    assert not any("hausman" in e or "Textbook" in e.get("says", "") or len(e.get("display", [])) == 3 for e in printed)


def test_no_warning_follows_a_test_stata_drops_a_restriction_from(tmp_path):
    f = identified_by_few(tmp_path)
    stata = Stata(f.folder)
    stata.drops = True
    script = export_stata(f.project)
    printed = [entry for run in stata.run(script).runs.values() for entry in run]
    after = [then.get("says", "") for e, then in pairwise(printed) if "dropped" in e.get("error", "")]
    assert after and not any("reject too often" in said for said in after)


@pytest.mark.parametrize("own", [1e-30, 1e30])
def test_an_se_that_is_only_rounding_in_one_of_the_two_stops_the_do_file(tmp_path, own):
    """xtreg's and regress's SEs must both be rounding for the difference between them to mean nothing."""
    frame = small_panel(9, units=30, periods=4)
    late = np.where(frame.year == 2003, 1.0, 0.0)
    swing = np.random.default_rng(1).normal(size=30)[frame.nr] * np.select(
        [frame.year == 2000, frame.year == 2001], [1, -1]
    )
    noise = 0 if own > 1 else np.random.default_rng(2).normal(size=len(frame))
    f = one_run(
        tmp_path, frame.assign(late=late, y=2 * late + swing + noise), panel_spec("fe", ["late"], "cluster", "y")
    )
    script, _ = check(f)
    stata = Stata(f.folder)
    stata.xtreg_factor["cluster"] = own
    with pytest.raises(StataError, match=UNSURE):
        stata.run(script)


@pytest.mark.parametrize(("kind", "se"), [("fe", "cluster"), ("re", "cluster"), ("re", "classical")])
def test_a_small_sample_factor_of_statas_own_stops_the_do_file(tmp_path, kind, se):
    """Stata's manual doesn't give xtreg's factors, so one without (n - 1) / (n - k), here, must never pass."""
    f = one_run(tmp_path, small_panel(4), panel_spec(kind, ["x", "z"], se, "y"))
    script, _ = check(f)
    stata = Stata(f.folder)
    stata.xtreg_factor["cluster" if se == "cluster" else "conventional"] = 1 + 1e-5
    with pytest.raises(StataError, match=UNSURE):
        stata.run(script)
    assert "Stata's standard errors for this model aren't Ceteris's" in stata.runs[1][-1]["error"]
    if kind == "fe":
        # The classical ones are s2 over n - units - slopes, which the manual does give.
        assert "ceteris_factor y" not in export_stata(
            one_run(tmp_path / "c", small_panel(4), panel_spec("fe", ["x"], "classical", "y")).project
        )


def test_fixed_effects_after_another_clustered_model_are_held_to_ceteris_factor_too(tmp_path):
    """The model before leaves behind all that this one's table needs, so only the factor's check stops it."""
    f = Fixture(tmp_path)
    data = f.dataset("x.csv", "csv", small_panel(4).to_csv(index=False).encode())
    thread = f.thread(data, {"column": "x"}, small_sample=False)
    pooled = {"outcome": "y", "regressors": ["x", "z"], "estimator": {"kind": "ols"}, "se": "cluster"}
    f.run(thread, "x", pooled | {"clusterBy": "nr"})
    f.run(thread, "x", panel_spec("fe", ["x", "z"], "cluster", "y"))
    script, _ = check(f)
    stata = Stata(f.folder)
    stata.xtreg_factor["cluster"] = 1 + 1e-5
    with pytest.raises(StataError, match=UNSURE):
        stata.run(script)
    assert ["Stata's standard errors for this model" in entry.get("error", "") for entry in stata.runs[2]] == [True]


def test_statas_own_factor_for_classical_random_effects_stops_a_hausman_test_on_any_run(tmp_path):
    for kind in ("fe", "re"):
        f = hausman_run(tmp_path / kind, small_panel(4), ["x", "z"], kind=kind)
        script, _ = check(f)
        stata = Stata(f.folder)
        stata.xtreg_factor["conventional"] = 1 - 1 / 200
        with pytest.raises(StataError, match=UNSURE):
            stata.run(script)
        assert "Stata's standard errors for this model aren't Ceteris's" in stata.runs[1][-1]["error"]


def test_a_clustered_se_that_is_only_rounding_is_named_and_stops_nothing(tmp_path):
    """The model fits one unit's dummy so that every unit's scores cancel, in the app and in Stata alike."""
    frame = small_panel(9, units=30, periods=4)
    # x moves in the first two periods only, the other way round in the second, so that the outcome's change is all it
    # and the dummy of the last period give.
    base = np.where(frame.year == 2003, 1.0, 0.0)
    frame["late"] = base
    noise = np.random.default_rng(1).normal(size=30)[frame.nr] * np.select(
        [frame.year == 2000, frame.year == 2001, frame.year == 2002], [1, -1, 0], 0
    )
    frame["y"] = 2 * base + noise
    f = one_run(tmp_path, frame, panel_spec("fe", ["late"], "cluster", "y"))
    other = f.thread(f.project["datasets"][0]["meta"]["hash"], {"column": "x"}, small_sample=False)
    f.run(other, "x", panel_spec("fe", ["x", "z"], "cluster", "y"))
    assert not f.expected["run-0"]["result"]["coefs"][0].get("se")
    _, stata = check(f)
    assert any("may give no standard error for late" in e.get("says", "") for e in stata.runs[1])


@pytest.mark.parametrize("kind", ["fe", "re"])
@pytest.mark.parametrize("se", ["cluster", "classical"])
@pytest.mark.parametrize(("name", "level"), [("y", -2e7), ("z", 2e7)])
def test_a_panel_column_ten_million_ranges_from_zero_stops_the_do_file(tmp_path, kind, se, name, level):
    frame = small_panel(5)
    far = frame.assign(**{name: frame[name] + level * np.ptp(frame[name])})
    f = one_run(tmp_path, far, panel_spec(kind, ["x", "z"], se, "y"))
    stata = Stata(f.folder)
    with pytest.raises(StataError) as stopped:
        stata.run(export_stata(f.project))
    assert stopped.value.code == 459
    said = [entry["error"] for run in stata.runs.values() for entry in run if "error" in entry]
    assert any(f"{name} lies so far from zero" in line for line in said)


@pytest.mark.parametrize("kind", ["fe", "re"])
def test_a_panel_columns_range_is_that_of_the_rows_the_model_uses(tmp_path, kind):
    """z is far from zero for its range only in the rows the model uses, then only in the one it leaves out."""
    frame = small_panel(5)
    at, spec = frame.index == 7, panel_spec(kind, ["x", "z"], "cluster", "y")
    far = frame.assign(z=np.where(at, 0, frame.z + 2e7 * np.ptp(frame.z)), x=frame.x.mask(at))
    stops(one_run(tmp_path / "far", far, spec), "459")
    stata = Stata((f := one_run(tmp_path / "near", frame.assign(z=frame.z.mask(at, 1e12), x=far.x), spec)).folder)
    stata.run(export_stata(f.project))


def test_a_small_clustered_se_that_isnt_rounding_is_still_held_to_ceteris_factor(tmp_path):
    frame = small_panel(9, units=30, periods=4)
    late = np.where(frame.year == 2003, 1.0, 0.0)
    swing = np.random.default_rng(1).normal(size=30)[frame.nr] * np.select(
        [frame.year == 2000, frame.year == 2001], [1, -1]
    )
    small = 1e-3 * np.random.default_rng(2).normal(size=len(frame))
    f = one_run(
        tmp_path, frame.assign(late=late, y=2 * late + swing + small), panel_spec("fe", ["late"], "cluster", "y")
    )
    script, _ = check(f)
    stata = Stata(f.folder)
    stata.xtreg_factor["cluster"] = 1.01
    with pytest.raises(StataError, match=UNSURE):
        stata.run(script)


def test_the_hausman_tests_go_by_the_models_own_rows_and_the_rows_with_a_period(tmp_path):
    """A row that another regressor's missing value leaves out can't make a regressor change, or two of them differ."""
    frame = small_panel(13)
    frame["gone"] = np.where(np.arange(len(frame)) % 7 == 3, np.nan, frame.z)
    out = frame.gone.isna()
    cases = {
        "a unit's own": (frame.assign(a=np.where(out, 9.0, frame.fixed)), ["a", "x", "gone"], ["x", "gone"]),
        "the same but there": (frame.assign(a=np.where(out, 9.0, frame.x + frame.fixed)), ["x", "a", "gone"], ["gone"]),
        "a period's own but there": (
            frame.assign(a=np.where(out, 9.0, frame.trend)),
            ["a", "x", "gone"],
            ["x", "gone"],
        ),
        "a period's own": (
            frame.assign(a=np.where(frame.nr % 4 == 1, frame.x, frame.trend), year=frame.year.where(frame.nr % 4 != 1)),
            ["a", "x", "gone"],
            ["x", "gone"],
        ),
    }
    for name, (data, regressors, compared) in cases.items():
        f = hausman_run(tmp_path / name, data, regressors)
        assert f.expected["run-0"]["tests"][0]["terms"] == compared, name
        check(f)


def test_no_hausman_test_where_the_app_gives_none(tmp_path):
    few = small_panel(10, units=6, periods=8)
    rng = np.random.default_rng(10)
    names = ["x", "z", "a"]
    few["a"] = rng.normal(size=len(few))
    lone = small_panel(11)
    lone["once"] = np.where(lone.nr == 7, lone.x.round(1) + lone.year, 0)
    for name, frame, regressors, why in (
        ("few", few, names, "need more units than that"),
        ("fewer", few[few.nr < 4], names, "Random effects needs more units than coefficients"),
        ("lone", lone, ["x", "once"], "vary in too few of the clusters"),
    ):
        # The app has no random effects run where it needs more units.
        for kind in ("fe",) if name == "fewer" else ("fe", "re"):
            f = hausman_run(tmp_path / (name + kind), frame, regressors, kind=kind, se="classical")
            assert why in f.expected["run-0"]["tests"][0]["unavailable"], name
            check(f)


@pytest.mark.parametrize("kind", ["fe", "re"])
def test_a_panel_model_clustered_above_its_unit_gives_the_engines_numbers(tmp_path, wooldridge_data, kind):
    """By a column known by text, with rows that have none of it, and with too few of its groups for a Hausman test."""
    frame = regions(unbalanced(wooldridge_data("wagepan")))[["nr", "year", "lwage", "educ", "region", *WITHIN]]
    frame = frame.assign(region=[f"region {r}" for r in frame.region], few=frame.nr % 5)
    frame.loc[frame.index[::17], "region"] = ""
    f = Fixture(tmp_path)
    data = f.dataset("regions.csv", "csv", frame.to_csv(index=False).encode())
    spec = panel_spec(kind, WITHIN if kind == "fe" else ["educ", *WITHIN])
    by = [spec | {"clusterBy": "region"}, spec, spec | {"clusterBy": "few"}, spec | {"clusterBy": "region"}]
    panel_runs(f, data, by, [*SLOPES, TIME])
    script, stata = check(f)
    assert "isn't in the do-file" not in script
    above = body(script, 1)
    condition = "!missing(ceteris_unit) & !missing(ceteris_cluster)"
    assert "egen long ceteris_cluster = group(region)" in above
    assert any(line.endswith(f" if {condition}, {kind} vce(cluster ceteris_cluster)") for line in above)
    assert above[-1] == "drop ceteris_unit ceteris_cluster"
    assert not any("ceteris_cluster" in line for line in body(script, 2))
    assert next(e for e in stata.runs[1] if "test" in e)["df_r"] == 39
    assert any("they need more clusters than" in e.get("says", "") for e in stata.runs[3])


def test_a_units_rows_in_two_clusters_stop_a_model_clustered_above_it(tmp_path):
    """The app refuses such a column, so only a file changed since can hold one."""
    frame = small_panel(4)
    f = one_run(
        tmp_path, frame.assign(g=frame.nr % 9), panel_spec("fe", ["x", "z"], "cluster", "y") | {"clusterBy": "g"}
    )
    script = export_stata(f.project)
    path = next(tmp_path.rglob("x.csv"))
    path.write_text(frame.assign(g=np.arange(len(frame)) % 9).to_csv(index=False))
    with pytest.raises(StataError, match="not nested"):
        Stata(tmp_path).run(script)


def lone_tests(*terms: str) -> list[dict]:
    """On the term one cluster identifies, on it beside another, and on the other alone."""
    lone, other = terms
    return [
        {"kind": "joint", "terms": [lone]},
        {"kind": "joint", "terms": [other, lone]},
        {"kind": "joint", "terms": [lone, other]},
        {"kind": "linear", "combination": [{"term": other, "weight": 1}, {"term": lone, "weight": 1e-3}], "value": 0},
        {"kind": "joint", "terms": [other]},
        {"kind": "linear", "combination": [{"term": lone, "weight": 2}, {"term": other, "weight": -1}], "value": 0},
        {"kind": "linear", "combination": [{"term": other, "weight": 1}], "value": 0, "direction": "+"},
        {
            "kind": "restrictions",
            "restrictions": [
                {"combination": [{"term": other, "weight": 1}], "value": 0},
                {"combination": [{"term": lone, "weight": 1}], "value": 1},
            ],
        },
    ]


@pytest.mark.parametrize("kind", ["ols", "fe", "re"])
@pytest.mark.parametrize("above", [False, True])
def test_a_coefficient_one_cluster_alone_identifies_has_no_se_or_test_in_the_do_file(tmp_path, kind, above):
    frame = small_panel(21)
    frame["group"] = [f"g{nr % 13}" for nr in frame.nr]
    frame["lone"] = ((frame.nr % 13 == 7 if above else frame.nr == 7) & (frame.year >= 2002)) * 1
    spec = panel_spec(kind, ["x", "lone", "z"], "cluster", "y") if kind != "ols" else AGE | {
        "outcome": "y", "regressors": ["x", "lone", "z"], "se": "cluster"
    }  # fmt: skip
    f = one_run(tmp_path, frame, spec | {"clusterBy": "group" if above else "nr"}, tests=lone_tests("lone", "x"))
    script, stata = check(f)
    assert [one_alone(coef) for coef in f.expected["run-0"]["result"]["coefs"]][-3:] == [False, True, False]
    printed = stata.runs[1]
    assert [e["alone"].keys() for e in printed if "alone" in e] == [{"lone"}]
    assert all("lone" not in e.get("coefs", {}) for e in printed)
    assert sum(NO_TEST in e.get("says", "") for e in printed) == 6
    assert "* but not for a coefficient that one cluster's rows alone identify" in script


def test_a_base_group_of_one_cluster_takes_the_ses_of_what_is_measured_from_it_and_no_others(tmp_path):
    """Each group's gap from the base rests on the base's one cluster, and the gap between two groups doesn't."""
    frame = small_panel(22)
    frame["part"] = np.where(frame.nr == 0, "base", np.where(frame.nr % 2 == 0, "even", "odd"))
    gap = [{"term": "even", "weight": 1}, {"term": "odd", "weight": -1}]
    tests = [
        {"kind": "linear", "combination": gap, "value": 0},
        {"kind": "restrictions", "restrictions": [{"combination": gap, "value": 0.1}]},
        {"kind": "joint", "terms": ["even"]},
        {"kind": "joint", "terms": ["const"]},
    ]
    spec = AGE | {"outcome": "y", "regressors": ["even", "odd", "x"], "se": "cluster", "clusterBy": "nr"}
    terms = [dummies(["part"], ["base"], even=["even"], odd=["odd"])]
    f = one_run(tmp_path, frame, spec, terms=terms, tests=tests)
    _, stata = check(f)
    assert ["unavailable" in test for test in f.expected["run-0"]["tests"]] == [False, False, True, True]
    assert [name for e in stata.runs[1] if "alone" in e for name in e["alone"]] == ["even", "odd", "_cons"]


def test_a_model_whose_every_coefficient_rests_on_one_cluster_shows_no_table(tmp_path):
    frame = small_panel(23, units=2, periods=12).assign(first=lambda x: 1.0 * (x.nr == 0))
    spec = AGE | {"outcome": "y", "regressors": ["first"], "se": "cluster", "clusterBy": "nr"}
    f = one_run(tmp_path, frame, spec)
    printed = Stata(tmp_path).run(export_stata(f.project)).runs[1]
    assert all(one_alone(coef) for coef in f.expected["run-0"]["result"]["coefs"])
    assert not any("coefs" in e for e in printed) and sum("alone" in e for e in printed) == 2
    assert any(e.get("says") == "Number of obs = 24" for e in printed)


@pytest.mark.parametrize("seed", range(40))
def test_the_do_file_and_the_app_agree_on_what_one_cluster_alone_identifies(tmp_path, seed):
    """Sparse regressors of any scale on few clusters, some that other clusters barely move."""
    rng = np.random.default_rng(seed)
    frame = small_panel(seed, units=9, periods=8)
    count = 3
    for i in range(count):
        some = np.isin(frame.nr, rng.choice(9, rng.integers(1, 3), replace=False))
        hint = 10.0 ** rng.integers(-7, -1) * (rng.random() < 0.5)
        value = np.where(some, rng.normal(size=len(frame)) + rng.integers(0, 2), hint * rng.normal(size=len(frame)))
        frame[f"s{i}"] = value * 10.0 ** rng.integers(-6, 7) + rng.integers(0, 2) * 0.0
    regressors = [f"s{i}" for i in range(count)] + ["x"]
    spec = AGE | {"outcome": "y", "regressors": regressors, "se": "cluster", "clusterBy": "nr"}
    tests = [
        {"kind": "joint", "terms": terms}
        for terms in (["s0", "s1", "s2"], ["s0", "s1"], ["s1", "s2"], ["x", "s0"], [*regressors])
    ]
    f = one_run(tmp_path, frame, spec, tests=tests)
    for kind in ("fe", "re"):
        f.run(f.project["threads"][0]["id"], "s0", panel_spec(kind, regressors, "cluster", "y"), tests=tests)
    script = export_stata(f.project)
    stata = Stata(tmp_path).run(script)
    for number, run in enumerate(f.project["runs"], 1):
        coefs = f.expected[run["id"]]["result"]["coefs"]
        alone = {name.replace("_cons", "const") for e in stata.runs[number] for name in e.get("alone", {})}
        assert alone == {coef["term"] for coef in coefs if one_alone(coef)}, number
        ran = ["test" in e for e in stata.runs[number] if e.get("df_r") == 8 or NO_TEST in e.get("says", "")]
        assert ran == ["unavailable" not in test for test in f.expected[run["id"]]["tests"]], number


def on_a_few(frame: pd.DataFrame, by: str, few: list, count: int = 3) -> pd.DataFrame:
    """The frame with regressors s0, s1, ... that vary in these clusters only."""
    rng = np.random.default_rng(5)
    on = frame[by].isin(few)
    return frame.assign(**{f"s{i}": np.where(on, rng.normal(size=len(frame)), 0) for i in range(count)})


@pytest.mark.parametrize("kind", ["ols", "fe", "re"])
@pytest.mark.parametrize("above", [False, True])
def test_a_test_a_few_clusters_cant_tell_apart_isnt_run_and_neither_is_the_hausman_test(tmp_path, kind, above):
    """Three regressors that vary in two clusters have an SE each and no F, whatever Stata's covariance looks like."""
    frame = small_panel(31, units=60)
    frame["group"] = frame.nr % 12
    by = "group" if above else "nr"
    frame = on_a_few(frame, by, [3, 5])
    own = ["s0", "s1", "s2"]
    tests = [
        {"kind": "joint", "terms": own},
        {"kind": "joint", "terms": ["s0", "s1"]},
        {"kind": "joint", "terms": ["x", "s1"]},
        {
            "kind": "restrictions",
            "restrictions": [
                {"combination": [{"term": "s0", "weight": 1}, {"term": "s1", "weight": -1}], "value": 0},
                {"combination": [{"term": "s2", "weight": 1}], "value": 0.5},
            ],
        },
        *([] if kind == "ols" else [{"kind": "hausman"}]),
    ]
    spec = panel_spec("re" if kind == "ols" else kind, ["x", *own], "cluster", "y") | {"clusterBy": by}
    spec |= {"estimator": {"kind": "ols"}} if kind == "ols" else {}
    f = one_run(tmp_path, frame, spec, tests=tests)
    result = f.expected["run-0"]
    assert ["unavailable" in test for test in result["tests"]][:4] == [True, True, False, True]
    assert kind == "ols" or "unavailable" in result["tests"][4]
    assert all("se" in coef for coef in result["result"]["coefs"])
    _, stata = check(f)
    printed = stata.runs[1]
    assert sum("a few clusters" in e.get("says", "") for e in printed if NO_TEST in e.get("says", "")) == 3
    # Nor Stata's own F of all the slopes, in the header of its table.
    assert not any("regress" in e or "xtreg" in e for e in printed)


def test_a_first_stage_and_a_reduced_form_whose_instruments_vary_in_too_few_clusters_have_no_f(tmp_path):
    frame = on_a_few(iv_frame(7), "g", [2, 6])
    frame["educ"] += frame.s0 - frame.s1 + frame.s2
    f = one_run(tmp_path, frame, iv_spec(["exper"], ["s0", "s1", "s2"], "cluster", "g"))
    result = f.expected["run-0"]["result"]
    assert "unavailable" in result["firstStage"]["f"] and "unavailable" in result["reducedForm"]["f"]
    check(f)


def test_a_first_stage_with_as_many_instruments_as_clusters_has_no_f(tmp_path):
    frame = iv_frame(8)
    frame["g"] = np.arange(len(frame)) % 4
    rng = np.random.default_rng(3)
    names = [f"z{i}" for i in range(5)]
    frame = frame.assign(**{name: rng.normal(size=len(frame)) for name in names})
    frame["educ"] += frame[names].sum(axis=1)
    f = one_run(tmp_path, frame, iv_spec(["exper"], names, "cluster", "g"))
    assert (
        "fewer terms together than there are clusters"
        in f.expected["run-0"]["result"]["firstStage"]["f"]["unavailable"]
    )
    check(f)


def test_a_model_with_no_standard_error_at_all_has_no_table(tmp_path):
    """An instrument that is 1 in one cluster only identifies every 2SLS coefficient."""
    frame = iv_frame(2)
    frame["only"] = (frame.g == 3) * np.random.default_rng(2).normal(size=len(frame))
    frame["educ"] += frame.only
    f = one_run(tmp_path, frame, iv_spec(["exper"], ["only"], "cluster", "g"))
    coefs = f.expected["run-0"]["result"]["coefs"]
    assert all(one_alone(coef) for coef in coefs)
    printed = Stata(f.folder).run(export_stata(f.project)).runs[1]
    first = next(i for i, e in enumerate(printed) if "alone" in e)
    assert not any("coefs" in e for e in printed[:first])
    shown = {name: value for e in printed[first : first + 3] for name, value in e["alone"].items()}
    names = {"const": "_cons"}
    assert shown == pytest.approx({names.get(c["term"], c["term"]): c["estimate"] for c in coefs}, rel=1e-9)


def test_no_endogeneity_test_where_one_cluster_alone_tells_the_first_stages_residual_from_educ(tmp_path):
    """The instrument and the control give educ exactly in every other cluster, so its residual there is theirs."""
    frame = iv_frame(9)
    own = frame.g == 4
    noise = np.random.default_rng(1).normal(size=len(frame))
    frame["educ"] = frame.z + frame.exper + np.where(own, frame.z + noise, 0)
    f = one_run(tmp_path, frame, iv_spec(["exper"], ["z"], "cluster", "g"), tests=[{"kind": "endogeneity"}])
    assert "cluster" in f.expected["run-0"]["tests"][0]["unavailable"]
    check(f)


def test_the_basis_is_orthonormal_beside_regressors_that_nearly_move_together(tmp_path):
    f = one_run(tmp_path, small_panel(4), panel_spec("fe", ["x", "z"], "cluster", "y"))
    stata = Stata(f.folder).run(export_stata(f.project))
    rng = np.random.default_rng(2)
    x, near, far = rng.normal(size=(3, len(stata.data)))
    for name, column in {"a": x, "b": x + 1e-9 * near, "c": x + 1e-9 * far, "d": x - 0 * x}.items():
        stata.data[name] = column
    stata.line("ceteris_basis a b c d, stub(q)", {})
    q = stata.data[["q1", "q2", "q3"]].to_numpy()
    assert q.T @ q == pytest.approx(np.eye(3), abs=1e-14)
    assert (stata.data["q4"] == 0).all()
    assert q @ stata.matrices["ceteris_triangle"][:, :3].T == pytest.approx(stata.data[["a", "b", "c", "d"]].to_numpy())


def test_random_effects_constant_is_held_to_ceteris_factor_too(tmp_path):
    f = one_run(tmp_path, small_panel(4), panel_spec("re", ["x", "z"], "cluster", "y"))
    stata = Stata(f.folder)
    stata.xtreg_factor["cluster"] = np.array([[1, 1, 1], [1, 1, 1], [1, 1, 1.01]])
    with pytest.raises(StataError, match=UNSURE):
        stata.run(export_stata(f.project))


@pytest.mark.parametrize("above", [False, True])
def test_no_hausman_test_where_one_cluster_alone_identifies_an_average(tmp_path, above):
    """A regressor that moves in one unit only, and so in one cluster of units only."""
    frame = small_panel(6)
    frame["group"], frame["only"] = frame.nr % 13, np.where(frame.nr == 7, frame.x, 0)
    spec = panel_spec("re", ["only", "z"], "cluster", "y") | {"clusterBy": "group" if above else "nr"}
    f = one_run(tmp_path, frame, spec, tests=[{"kind": "hausman"}])
    assert "vary in too few of the clusters" in f.expected["run-0"]["tests"][0]["unavailable"]
    _, stata = check(f)
    kind = "cluster" if above else "unit"
    assert any(f"the rows of one {kind} alone" in e.get("says", "") for e in stata.runs[1])


@pytest.mark.parametrize("lone", ["exper", "z", "both"])
def test_a_2sls_model_and_its_stages_leave_out_what_one_cluster_alone_identifies(tmp_path, lone):
    frame = iv_frame(7)
    own = frame.g == 4
    controls = ["exper", "d"] if lone != "z" else ["exper"]
    frame["d"], frame["dz"] = 1.0 * own, np.where(own, frame.z, 0)
    instruments = ["z", "w"] if lone == "exper" else ["z", "w", "dz"]
    tests = [
        {"kind": "endogeneity"},
        {"kind": "joint", "terms": controls},
        {"kind": "joint", "terms": ["exper"]},
        {"kind": "linear", "combination": [{"term": "educ", "weight": 1}], "value": 0},
    ]
    f = one_run(tmp_path, frame, iv_spec(controls, instruments, "cluster", "g"), tests=tests)
    result = f.expected["run-0"]["result"]
    assert any(one_alone(coef) for coef in result["firstStage"]["coefs"])
    assert ("stat" in result["firstStage"]["f"]) == (lone == "exper")
    _, stata = check(f)
    assert all(not {"d", "dz"} & set(e.get("coefs", {})) for e in stata.runs[1])
    # The app shows no classical F in place of a clustered one it refuses: those left are of the first stage, the
    # reduced form and endogeneity.
    assert sum(e.get("df_r", 0) > 10 for e in stata.runs[1]) == (3 if lone == "exper" else 1)


def test_a_column_with_the_first_stages_residuals_name_changes_no_endogeneity_test(tmp_path):
    frame = iv_frame(7)
    frame["ceteris_stage"] = 1.0 * (frame.g == 4)
    f = one_run(tmp_path, frame, iv_spec(["exper"], ["z", "w"], "cluster", "g"), tests=[{"kind": "endogeneity"}])
    check(f)


def test_a_regressor_xtreg_leaves_out_stops_the_file(tmp_path):
    for kind in ("fe", "re"):
        f = one_run(tmp_path / kind, small_panel(5), panel_spec(kind, ["x", "z"], outcome="y"))
        script = export_stata(f.project)
        spoiled = re.sub(r"^((?:quietly )?xtreg y x z if !)", r"replace z = 2 * x\n\1", script, flags=re.M)
        assert spoiled != script
        with pytest.raises(StataError, match=UNSURE):
            Stata(f.folder).run(spoiled)


def test_a_unit_stata_cant_be_sure_of_stops_a_panel_model_and_a_time_column_leaves_out_its_hausman_tests(tmp_path):
    frame = small_panel(6)
    for name in ("nr", "year"):
        odd = [f"{'+' * (i == 0)}{10**18 + value}" for i, value in enumerate(frame[name])]
        f = hausman_run(tmp_path / name, frame.assign(**{name: odd}), ["x", "z"])
        if name == "nr":
            stops(f, UNSURE)
        else:
            no_hausman_tests(f)


def test_a_units_long_numbers_stay_apart_in_every_model_on_the_same_data(tmp_path):
    frame = small_panel(7)
    frame["nr"] = 2**60 + frame.nr
    f = one_run(tmp_path, frame, AGE | {"outcome": "y", "regressors": ["x"]})
    f.run(f.project["threads"][0]["id"], "x", panel_spec("fe", ["x", "z"], outcome="y"))
    _, stata = check(f)
    assert stata.used[2].nr.nunique() == 40


def test_a_panel_model_has_no_test_it_isnt_established_for(tmp_path):
    f = one_run(tmp_path, small_panel(8), panel_spec("fe", ["x", "z"], outcome="y"), tests=DIAGNOSTICS)
    script, stata = check_reasons(f)
    lines = script.split("\n* Run 1: ")[1]
    assert lines.count("* Breusch-Pagan and White aren't here") == 2
    assert lines.count("* Jarque-Bera isn't here") == lines.count("* RESET isn't here") == 1
    assert not any("hettest" in entry for entry in stata.runs[1])


def check_reasons(f: Fixture) -> tuple[str, Stata]:
    """check, for tests that the engine refuses."""
    kept, f.project["runs"][0]["tests"] = f.project["runs"][0]["tests"], []
    tests = f.expected[f.project["runs"][0]["id"]].pop("tests")
    assert all("unavailable" in test for test in tests if test["test"] != "jarqueBera")
    f.expected[f.project["runs"][0]["id"]]["tests"] = []
    f.project["runs"][0]["tests"] = kept
    return check(f)


IV = [("mroz", ["exper", "expersq"], ["motheduc", "fatheduc"], "age"), ("card", ["exper", "smsa"], ["nearc4"], "KWW")]
IV_SE = ("classical", "HC1", "cluster")


def iv_spec(controls: list[str], instruments: list[str], se: str, cluster: str = "") -> dict:
    """The endogenous regressor stands among the others, where Stata's tables put it first."""
    estimator = {"kind": "2sls", "endogenous": "educ", "instruments": instruments}
    spec = {"outcome": "lwage", "regressors": [controls[0], "educ", *controls[1:]], "estimator": estimator, "se": se}
    return spec | ({"clusterBy": cluster} if se == "cluster" else {})


@pytest.mark.parametrize(("sample", "controls", "instruments", "cluster"), IV)
def test_every_2sls_run_gives_the_engines_numbers_with_its_first_stage_and_tests(
    tmp_path, sample, controls, instruments, cluster
):
    """Wooldridge Examples 15.5, 15.7 and 15.8 and CARD, whose rows include some without an instrument or a cluster."""
    f = Fixture(tmp_path)
    thread = f.thread(f.sample(sample), {"column": "educ"}, small_sample=True)
    for se in IV_SE:
        spec = iv_spec(controls, instruments, se, cluster)
        smaller = f.run(thread, "educ", spec | {"regressors": ["educ"]})
        against = {key: smaller[key] for key in ("spec", "pipelineHash", "recipeHash")} | {"runId": smaller["id"]}
        tests = [
            {"kind": "overid"},
            {"kind": "joint", "terms": controls},
            {"kind": "endogeneity"},
            {"kind": "linear", "combination": [{"term": "educ", "weight": 1}], "value": 0.1, "direction": "+"},
            {"kind": "nested", "against": against},
        ]
        f.run(thread, "educ", spec, tests=tests)
    f.run(thread, "educ", spec | {"excludeRows": [3, 10, 50]}, tests=tests[:3])
    script, _ = check(f)
    model = f"lwage {' '.join(controls)} (educ = {' '.join(instruments)})"
    assert f"ivregress 2sls {model}, small" in body(script, 2)
    assert f"ivregress 2sls {model}, small vce(robust)" in body(script, 4)
    clustered = f"small vce(cluster {cluster})"
    assert f"quietly ivregress 2sls {model} if !missing({cluster}), {clustered}" in body(script, 6)
    assert f"quietly ivregress 2sls {model} if ceteris_kept == 1 & !missing({cluster}), {clustered}" in body(script, 7)
    assert f"2SLS with instruments for educ: {', '.join(instruments)}, cluster SEs by {cluster}" in script
    # 2SLS has no HC3 column.
    assert "vce(hc3)" not in script
    if len(instruments) > 1:
        assert "Ceteris gives Sargan's test.\nestat overid" in script.split("* Run 3: ")[0]
        assert "Ceteris gives Wooldridge's robust score test.\nestat overid" in script.split("* Run 3: ")[1]
    one = len(instruments) == 1
    assert script.count("One instrument: nothing in the data can test it") == (4 if one else 0)
    assert script.count("No overidentification test is defined here for clustered SEs") == (0 if one else 2)


def iv_frame(seed: int, n: int = 90) -> pd.DataFrame:
    rng = np.random.default_rng(seed)
    z, w, exper, ability = rng.normal(size=(4, n))
    educ = z + 0.5 * w + 0.4 * exper + ability + rng.normal(size=n)
    lwage = 0.3 * educ + 0.2 * exper + ability + rng.normal(size=n)
    return pd.DataFrame({"lwage": lwage, "educ": educ, "exper": exper, "z": z, "w": w, "g": np.arange(n) % 11})


@pytest.mark.parametrize("se", IV_SE)
def test_a_2sls_run_uses_the_rows_that_have_every_instrument_and_cluster(tmp_path, se):
    frame = iv_frame(1)
    frame.loc[::9, "w"], frame.loc[4::13, "g"] = np.nan, np.nan
    f = one_run(tmp_path, frame, iv_spec(["exper"], ["z", "w"], se, "g"), tests=[{"kind": "overid"}])
    _, stata = check(f)
    assert len(stata.used[1]) == f.expected["run-0"]["result"]["n"] < 81


@pytest.mark.parametrize("se", IV_SE)
def test_long_whole_numbers_as_an_instrument_are_doubles(tmp_path, se):
    frame = iv_frame(2)
    frame["z"] = [2**60 + int(value * 1e17) for value in frame.z]
    f = one_run(tmp_path, frame, iv_spec(["exper"], ["z", "w"], se, "g"))
    f.project["datasets"][0]["meta"]["columns"][3]["kind"] = "id"
    check(f)


def test_an_instrument_shows_that_an_excel_column_with_an_error_holds_numbers(tmp_path):
    frame = iv_frame(3, 40).round(3)
    rows = [list(frame), *([float(value) for value in row] for row in frame.to_numpy())]
    f = Fixture(tmp_path)
    data = f.dataset("e.xlsx", "xlsx", special({"D4": ("e", "#N/A")}, xlsx(rows)))
    f.run(f.thread(data, {"column": "educ"}, small_sample=False), "educ", iv_spec(["exper"], ["z", "w"], "HC1"))
    _, stata = check(f)
    assert len(stata.used[1]) == 39


@pytest.mark.parametrize("name", ["z", "w"])
def test_an_instrument_stata_leaves_out_stops_the_file(tmp_path, name):
    for se in IV_SE:
        f = one_run(tmp_path / se, iv_frame(4), iv_spec(["exper"], ["z", "w"], se, "g"))
        script = export_stata(f.project)
        spoiled = re.sub(r"^((?:quietly )?ivregress )", rf"replace {name} = 2 * exper\n\1", script, flags=re.M)
        assert spoiled != script
        with pytest.raises(StataError, match=UNSURE):
            Stata(f.folder).run(spoiled)


@pytest.mark.parametrize("own", [1, 89 / 90])
def test_clustered_2sls_says_how_ivregress_own_ses_differ_whichever_factor_it_has(tmp_path, own):
    """[R] ivregress gives n / (n - k), and the app (n - 1) / (n - k): own makes Stata's the app's."""
    f = one_run(tmp_path, iv_frame(5), iv_spec(["exper"], ["z", "w"], "cluster", "g"))
    script, _ = check(f)
    assert (
        "* ivregress's manual gives it n for n - 1, which makes its standard errors sqrt(n / (n - 1)) times" in script
    )
    stata = Stata(f.folder)
    stata.ivregress_factor = own
    printed = stata.run(script).runs[1]
    table = next(e for e in printed if "ereturn" in e)["coefs"]["educ"]
    assert table[1] == pytest.approx(f.expected["run-0"]["result"]["coefs"][2]["se"], rel=1e-9)
    times, manual = next(e["display"] for e in printed if "display" in e)
    assert [times, manual] == pytest.approx([np.sqrt(own * 90 / 89), np.sqrt(90 / 89)], rel=1e-9)


def test_a_2sls_model_has_no_test_it_isnt_established_for(tmp_path):
    f = one_run(tmp_path, iv_frame(6), iv_spec(["exper"], ["z", "w"], "HC1"), tests=DIAGNOSTICS)
    kept = f.project["runs"][0]["tests"]
    f.expected["run-0"]["tests"] = []
    script, stata = check(f)
    assert kept and script.count("aren't here: they aren't established for") == 2
    assert not any("hettest" in entry for entry in stata.runs[1])
