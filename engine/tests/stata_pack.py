"""The Stata check pack (SPEC P2.4, P2-25), written by
PYTHONPATH=. uv run --frozen python tests/stata_pack.py <new folder>

Each fixture is a folder laid out as an unzipped project, with analysis.do as the app exports it and checked.do, the
same file with a comparison with the engine's number after each command that prints one. In Stata, `do check.do` from
the pack runs them all."""

import re
import sys
from collections.abc import Callable, Iterator
from pathlib import Path

import numpy as np
import pandas as pd
import wooldridge
from regression.reference import EXAMPLE_76, EXAMPLE_144, YEARS, panel_spec, regions
from test_export import MARRIAGE, Fixture, identified_by_few, other_bases, readings
from test_export_stata import (
    ALL_SE,
    IV_SE,
    TIME,
    WITHIN,
    WRITTEN,
    beyond_percent,
    block,
    dummies,
    iv_frame,
    iv_spec,
    lone_tests,
    near_percent,
    on_a_few,
    one_alone,
    small_panel,
    special,
    stored,
    titled,
)
from test_io import xlsx

from ceteris_engine.export_stata import export_stata

ASSERTION, UNSURE = 9, 459

_CHECK = """
* Compares ceteris_got with Ceteris's number.
program ceteris_check
    args label want
    global ceteris_reached = $ceteris_reached + 1
    if abs(ceteris_got - (`want')) <= 1e-6 * abs(`want') {
        global ceteris_pass = $ceteris_pass + 1
        display "PASS  `label'"
    }
    else {
        global ceteris_fail = $ceteris_fail + 1
        display "FAIL  `label': Stata " %21.0g ceteris_got ", Ceteris " %21.0g (`want')
    }
end
"""
_TABLE_KEPT = {
    "matrix ceteris_table_b": "e(b)",
    "matrix ceteris_table_V": "e(V)",
    "scalar ceteris_table_n": "e(N)",
    "scalar ceteris_table_df": "e(df_r)",
}
# What is gone by the time the programs that show it end.
_KEPT = {
    "            test `averages'\n": {
        "scalar ceteris_f": "r(F)",
        "scalar ceteris_f_p": "r(p)",
        "scalar ceteris_f_df": "r(df)",
        "scalar ceteris_f_df_r": "r(df_r)",
    },
    "                        hausman ceteris_fixed ceteris_random\n": {"scalar ceteris_own_chi2": "r(chi2)"},
    "    matrix ceteris_named = e(ceteris_inverse)\n": _TABLE_KEPT,
}
_TABLE = re.compile(r"(regress|xtreg|ivregress|ceteris_posted|ceteris_shown|ceteris_clustered)\b")

type Check = tuple[str, str, float]


def _coefficients(coefs: list[dict], n: int, own: str | None = None, *, clustered: bool = False) -> Iterator[Check]:
    """own: the SEs beside the model's own that this table has. A clustered table is read as ceteris_shown gave it, with
    the coefficients that have no SE left out, not from the whole model it puts back."""
    yield "observations", "ceteris_table_n" if clustered else "e(N)", n
    df = "ceteris_table_df" if clustered else "e(df_r)"
    for coef in coefs:
        name = "_cons" if coef["term"] == "const" else coef["term"]
        place = f'colnumb(ceteris_table_b, "{name}")'
        if one_alone(coef):
            yield f"{name}, coefficient", f"_b[{name}]", coef["estimate"]
            yield f"{name}, no SE", f"missing({place})", 1
            continue
        b = f"ceteris_table_b[1, {place}]" if clustered else f"_b[{name}]"
        se = f"sqrt(ceteris_table_V[{place}, {place}])" if clustered else f"_se[{name}]"
        given, half = coef[own] if own else coef, f"invttail({df}, 0.025) * {se}"
        yield f"{name}, coefficient", b, coef["estimate"]
        yield f"{name}, SE", se, given["se"]
        yield f"{name}, t", f"{b} / {se}", given["t"]
        yield f"{name}, p", f"2 * ttail({df}, abs({b} / {se}))", given["p"]
        yield f"{name}, interval from", f"{b} - {half}", given["ci"][0]
        yield f"{name}, interval to", f"{b} + {half}", given["ci"][1]


def _f(name: str, test: dict, df: list[int]) -> tuple[str, list[Check]]:
    values = {"F": test["statistic"], "p": test["p"], "df": df[0], "df_r": df[1]}
    return "test", [(f"{name}, {key}", f"r({key})", value) for key, value in values.items()]


def _chi2(command: str, name: str, test: dict, statistic: str, p: str) -> tuple[str, list[Check]]:
    values = {f"r({statistic})": test["statistic"], f"r({p})": test["p"], "r(df)": test["df"][0]}
    return command, [(f"{name}, {key}", key, value) for key, value in values.items()]


def _refused(name: str, test: dict) -> tuple[str, list[Check]]:
    assert "cluster" in test["unavailable"], test["unavailable"]
    return "ceteris_rests", [(f"{name}, refused", "ceteris_rest > 0", 1)]


def _hausman(test: dict, runs: bool) -> tuple[str, list[Check]]:
    """runs: whether Stata's own hausman compares the same coefficients, so the do-file runs it too."""
    if "terms" not in test:
        return "ceteris_hausman", [("Hausman, refused", "missing(ceteris_f)", 1)]
    robust = zip(("f", "f_p", "f_df", "f_df_r"), (test["statistic"], test["p"], *test["df"]), strict=True)
    checks = [(f"robust Hausman, {key}", f"ceteris_{key}", value) for key, value in robust]
    book = test["textbook"]
    if "unavailable" in book:
        return "ceteris_hausman", [*checks, ("textbook Hausman, refused", "ceteris_definite", 0)]
    return "ceteris_hausman", [
        *checks,
        ("textbook Hausman, chi2", "ceteris_chi2[1, 1]", book["statistic"]),
        ("textbook Hausman, p", f"chi2tail({book['df']}, ceteris_chi2[1, 1])", book["p"]),
        ("hausman command, chi2", "ceteris_own_chi2", book["statistic"])
        if runs
        else ("hausman command, not run", "missing(ceteris_own_chi2)", 1),
    ]


def _displays(test: dict) -> Iterator[tuple[str, list[Check]]]:
    yield "display", [("sum, t", "", test["statistic"]), ("sum, p", "", test["p"])]
    if "oneSidedP" in test:
        yield "display", [("sum, one-sided p", "", test["oneSidedP"])]


def _expected(run: dict, expected: dict) -> tuple[list[list[Check]], list[tuple[str, list[Check]]]]:
    """What a run's tables show and then its other commands, each in the order the do-file has them. A display's checks
    have no expression: it is the one displayed."""
    spec, result, coefs = run["spec"], expected["result"], expected["result"]["coefs"]
    two_stage, classical = spec["estimator"]["kind"] == "2sls", spec["se"] == "classical"
    clustered = spec["se"] == "cluster"
    tables, others = [list(_coefficients(coefs, result["n"], clustered=clustered))], []
    if two_stage:
        if clustered:
            root = np.sqrt(result["n"] / (result["n"] - 1))
            others.append(("display", [("SEs of ivregress over these", "", root), ("by its manual", "", root)]))
        for part, name in (("firstStage", "first stage"), ("reducedForm", "reduced form")):
            stage = result[part]
            table = _coefficients(stage["coefs"], result["n"], clustered=clustered)
            tables.append([(f"{name}: {label}", got, want) for label, got, want in table])
            if "unavailable" in stage["f"]:
                others.append(_refused(f"{name}, instruments", stage["f"]))
            else:
                f = {"statistic": stage["f"]["stat"], "p": stage["f"]["p"]}
                others.append(_f(f"{name}, instruments", f, stage["f"]["df"]))
                if not classical:
                    df = [stage["f"]["df"][0], result["n"] - len(stage["coefs"])]
                    others.append(_f(f"{name}, instruments, classical", stage["f"]["classical"], df))
            if "partialR2" in stage:
                others.append(("display", [("partial R-squared", "", stage["partialR2"])]))
    hc3 = "hc3" in coefs[0] and spec["se"] != "HC3"
    if hc3:
        tables.append(list(_coefficients(coefs, result["n"], "hc3")))
    for column in (None, "hc3") if hc3 else (None,):
        for asked, test in zip(run["tests"], expected["tests"], strict=True):
            kind, there = test["test"], test if column is None else {**test, **test.get(column, {})}
            if kind == "hausman":
                # A time column of mixed dates: the do-file leaves the tests out, and the app has them.
                others.append(_hausman({} if asked.get("time") == "mixed" else test, "time" not in asked))
            elif kind in {"breuschPagan", "white"}:
                others += [] if column else [_chi2("estat", kind, test, "chi2", "p")]
            elif kind == "overid":
                name = "sargan" if classical else "score"
                others += [] if "unavailable" in test else [_chi2("estat", kind, test, name, f"p_{name}")]
            elif "unavailable" in there:
                others.append(_refused(kind, there))
            elif kind == "linear":
                others += _displays(there)
            else:
                others.append(_f(kind, there, test["df"]))
            if clustered and "statistic" in there and kind in {"joint", "linear", "restrictions", "nested"}:
                count = test["identifyingUnits"]
                own = ("ceteris_identify", count) if count is not None else ("missing(ceteris_identify)", 1)
                others.append(("ceteris_few_identify", [(f"{kind}, clusters that identify it", *own)]))
            if kind == "endogeneity" and "unavailable" not in there:
                if not classical:
                    df = [1, result["n"] - len(coefs) - 1]
                    others.append(_f("endogeneity, classical", test["classical"], df))
                if not clustered:
                    name = "wu" if classical else "regF"
                    checks = [("F", f"r({name})", test["statistic"]), ("p", f"r(p_{name})", test["p"])]
                    others.append(("estat", [(f"estat endogenous, {key}", got, want) for key, got, want in checks]))
    return tables, others


def _effect(effects: list[dict], shown: str) -> tuple[str, dict] | None:
    """The effect printed under the line shown, and its name: one of the two at 0 and at 1, the one at the averages, or
    the coefficient. A line in a branch that Stata doesn't take has none."""
    at = {"= 0": 0, "= 1": 1}.get(shown.removesuffix(':"')[-3:]) if shown.startswith('display "At ') else None
    if len(effects) != (1 if at is None else 2):
        return None
    effect = effects[at or 0]
    return (f"effect at {at}" if at is not None else "effect at the averages" if effect["at"] else "effect"), effect


def _sized(name: str, got: str, size: dict, column: str | None, keys: tuple[str, ...]) -> list[Check]:
    given = size.get(column, size) if column else size
    checks = [(f"{name}, estimate", got, size["estimate"])]
    if "se" not in given:
        return [*checks, (f"{name}, no SE", "missing(ceteris_effect_se)", 1)]
    low, high = given["ci"]
    checks += [(f"{name}, {key}", f"{got}_{key}", given[key]) for key in keys]
    return [*checks, (f"{name}, interval from", f"{got}_low", low), (f"{name}, interval to", f"{got}_high", high)]


def _exact(name: str, effect: dict, column: str | None) -> list[Check]:
    if "percentTooLarge" in effect:
        return [(f"{name}, no exact percentage", "ceteris_withheld", 1)]
    sizes = _sized(f"{name}, exact percentage", "ceteris_exact", effect["exact"], column, ("se",))
    return [(f"{name}, exact percentage, given", "ceteris_withheld", 0), *sizes]


def _detectable(mde: dict) -> list[Check]:
    if "unavailable" in mde:
        return [("no smallest detectable effect", "missing(ceteris_effect_se)", 1)]
    return [("smallest detectable effect", "ceteris_smallest", mde["value"])]


def checked(f: Fixture, script: str) -> tuple[str, int]:
    """The do-file with its comparisons, and how many there are."""
    for command, kept in _KEPT.items():
        assert script.count(command) == 1
        indent = command[: len(command) - len(command.lstrip())]
        saved = "".join(f"{indent}{name} = {value}\n" for name, value in kept.items())
        script = script.replace(command, command + saved)
    posted = "            ereturn display\n"
    saved = "".join(f"            {name} = {value}\n" for name, value in _TABLE_KEPT.items())
    assert script.count(posted) == 1
    script = script.replace(posted, posted + saved)
    prelude, *runs = re.split(r"(?=^\* Run \d+: )", script, flags=re.M)
    start = "set varabbrev off\n"
    assert prelude.count(start) == 1
    count, parts = 0, [prelude.replace(start, start + _CHECK)]
    for number, (run, text) in enumerate(zip(f.project["runs"], runs, strict=True), 1):
        expected = f.expected[run["id"]]
        tables, others = _expected(run, expected)
        effects, reading = expected.get("effects", [f.coefficient(run["id"])]), None
        hc3 = "hc3" in expected["result"]["coefs"][0] and run["spec"]["se"] != "HC3"
        lines, out, refused = text.split("\n"), [], False
        for i, line in enumerate(lines):
            command, indent = line.strip(), line[: len(line) - len(line.lstrip())]
            if command.startswith("ceteris_hausman "):
                out += [f"scalar ceteris_{name} = ." for name in ("f", "own_chi2")]
            out.append(line)
            refused = refused and line != "}"
            # The rest of a display that goes on here, or a test's own note, belongs to the line above.
            if line.endswith("///") or refused or command.startswith("*"):
                continue
            if lines[i - 1].endswith("///"):
                command, indent = lines[i - 1].removesuffix("///") + command, ""
            checks: list[Check] = []
            column = "hc3" if hc3 and not tables else None
            if _TABLE.match(command):
                checks = tables.pop(0)
            elif command.startswith("if r(drop) == 1") or (
                command.startswith("test ") and "if r(drop) == 1" not in lines[i + 1]
            ):
                checks = _next(others, "test")
            elif command.startswith("ceteris_rests ") and others[0][0] == "ceteris_rests":
                checks, refused = _next(others, "ceteris_rests"), True
            elif command.startswith("ceteris_hausman "):
                checks = _next(others, "ceteris_hausman")
            elif command.startswith("estat ") and command != "estat firststage":
                # The manual doesn't name the columns of what estat firststage stores; the test above has the same F.
                checks = _next(others, "estat")
            elif command.startswith("display "):
                shown = [
                    part.strip(" ,").removeprefix("%21.0g ")
                    for part in re.split(r'"[^"]*"', command.removeprefix("display "))
                ]
                if got := [part for part in shown if part]:
                    wanted = _next(others, "display")
                    checks = [(label, own, want) for (label, _, want), own in zip(wanted, got, strict=True)]
            elif command.startswith("if r(drop) != 1 ceteris_few_identify "):
                checks = _next(others, "ceteris_few_identify")
            elif command.startswith("ceteris_effect"):
                reading = _effect(effects, lines[i - 1].strip())
                checks = _sized(reading[0], "ceteris_effect", reading[1], column, ("se", "t", "p")) if reading else []
            elif command.startswith("ceteris_percent") and reading and reading[1].keys() & {"exact", "percentTooLarge"}:
                checks = _exact(*reading, column)
            elif command.startswith("ceteris_detectable") and (
                # One of two branches where the variable of interest could be an extra gap, which has no percentage.
                not indent or command.endswith("percent") != ("gap" in expected["result"])
            ):
                checks = _detectable(expected["result"]["mde"])
            for label, got, want in checks:
                out.append(f"{indent}scalar ceteris_got = {got}")
                out.append(f'{indent}ceteris_check "run {number}, {label}" {float(want)!r}')
            count += len(checks)
        assert not tables and not others, (number, tables, others)
        parts.append("\n".join(out))
    return "".join(parts), count


def _next(others: list[tuple[str, list[Check]]], command: str) -> list[Check]:
    found, checks = others.pop(0)
    assert found == command, (found, command)
    return checks


def _of(folder: Path, name: str, fmt: str, data: bytes, specs: list[dict], tests=(), **steps) -> Fixture:
    f = Fixture(folder)
    focus = specs[0]["regressors"][0]
    thread = f.thread(f.dataset(name, fmt, data), {"column": focus}, small_sample=False)
    for spec in specs:
        f.run(thread, focus, {"estimator": {"kind": "ols"}} | spec, tests=tests, **steps)
    return f


def _csv(frame: pd.DataFrame, **options) -> bytes:
    return frame.to_csv(index=False, **options).encode(options.get("encoding", "utf-8"))


def _wage1(folder: Path) -> Fixture:
    f = Fixture(folder)
    data = f.sample("wage1")
    everything = f.thread(data, {"term": "marriage", "dummy": "mf"}, small_sample=False)
    gap = [{"term": "marrfem", "weight": 1}, {"term": "singfem", "weight": -1}]
    tests = [
        {"kind": "breuschPagan"},
        {"kind": "white"},
        {"kind": "joint", "terms": ["marrmale", "marrfem", "singfem"]},
        {"kind": "linear", "combination": gap, "value": 0, "direction": "+"},
        {
            "kind": "restrictions",
            "restrictions": [
                {"combination": [{"term": "educ", "weight": 1}], "value": 0.08},
                {"combination": gap, "value": 0},
            ],
        },
    ]
    for se in ALL_SE:
        spec = {"outcome": "lwage", "estimator": {"kind": "ols"}, "regressors": EXAMPLE_76, "se": se}
        spec |= {"clusterBy": "educ"} if se == "cluster" else {}
        f.run(everything, "marrfem", spec, terms=[MARRIAGE], tests=tests)
    small = f.thread(data, {"column": "educ"}, small_sample=True)
    terms = [
        {"id": "l", "name": "log_wage", "kind": "log", "inputs": ["wage"], "params": {"dropNonPositive": False}},
        {"id": "p", "name": "exper2", "kind": "power", "inputs": ["exper"], "params": {"power": 2}},
        {"id": "i", "name": "educ_female", "kind": "interaction", "inputs": ["educ", "female"], "params": {}},
        {"id": "r", "name": "tenure10", "kind": "rescale", "inputs": ["tenure"], "params": {"factor": 0.1}},
    ]
    spec = {
        "outcome": "log_wage",
        "estimator": {"kind": "ols"},
        "regressors": ["educ", "female", "educ_female", "exper", "exper2", "tenure10"],
        "se": "HC1",
        "excludeRows": [2, 10, 100],
    }
    clean = [block("filter", column="educ", op=">=", value=13), block("dropDuplicates")]
    f.run(small, "educ", spec, clean=clean, terms=terms, tests=[{"kind": "joint", "terms": ["exper", "exper2"]}])
    return f


def _wagepan(folder: Path) -> Fixture:
    f = Fixture(folder)
    panel = regions(wooldridge.data("wagepan"))
    thread = f.thread(f.dataset("wagepan.csv", "csv", _csv(panel)), {"column": "union"}, small_sample=False)
    slopes = [
        {"kind": "joint", "terms": ["married", "union"]},
        {"kind": "linear", "combination": [{"term": "union", "weight": 1}], "value": 0, "direction": "+"},
    ]
    for kind, regressors in (("fe", [*WITHIN, *YEARS]), ("re", EXAMPLE_144)):
        for extra in ({"se": "classical"}, {"clusterBy": "nr"}, {"clusterBy": "region"}):
            spec = panel_spec(kind, regressors, extra.get("se", "cluster")) | extra
            f.run(thread, "union", spec, tests=[*slopes, TIME])
    return f


def _alone(folder: Path) -> Fixture:
    """One cluster's rows alone identify a coefficient, under every estimator, and by a base group of one cluster."""
    frame = small_panel(21).round(4)
    frame["group"] = [f"g{nr % 13}" for nr in frame.nr]
    frame["own"] = ((frame.nr == 7) & (frame.year >= 2002)) * 1
    frame["wide"] = ((frame.nr % 13 == 7) & (frame.year >= 2002)) * 1
    frame["part"] = np.where(frame.nr == 0, "base", np.where(frame.nr % 2 == 0, "even", "odd"))
    f = Fixture(folder)
    thread = f.thread(f.dataset("alone.csv", "csv", _csv(frame)), {"column": "x"}, small_sample=False)
    for kind in ("ols", "fe", "re"):
        for by, lone in (("nr", "own"), ("group", "wide")):
            spec = panel_spec(kind, ["x", lone, "z"], "cluster", "y") | {"clusterBy": by}
            spec |= {"estimator": {"kind": "ols"}} if kind == "ols" else {}
            tests = [*lone_tests(lone, "x"), *([] if kind == "ols" else [{"kind": "hausman"}])]
            f.run(thread, "x", spec, tests=tests)
    gap = [{"term": "even", "weight": 1}, {"term": "odd", "weight": -1}]
    f.run(
        thread,
        "x",
        {
            "outcome": "y",
            "estimator": {"kind": "ols"},
            "regressors": ["even", "odd", "x"],
            "se": "cluster",
            "clusterBy": "nr",
        },
        terms=[dummies(["part"], ["base"], even=["even"], odd=["odd"])],
        tests=[{"kind": "linear", "combination": gap, "value": 0}, {"kind": "joint", "terms": ["even"]}],
    )
    return f


def _few(folder: Path) -> Fixture:
    """Three regressors that vary in two clusters only, so each has an SE and they have no test together."""
    frame = small_panel(31, units=60)
    frame["group"] = [f"g{nr % 12}" for nr in frame.nr]
    frame = on_a_few(frame, "group", ["g3", "g5"]).round(4)
    f = Fixture(folder)
    thread = f.thread(f.dataset("few.csv", "csv", _csv(frame)), {"column": "x"}, small_sample=False)
    gap = [{"term": "s0", "weight": 1}, {"term": "s1", "weight": -1}]
    second = {"combination": [{"term": "s2", "weight": 1}], "value": 0.5}
    tests = [
        {"kind": "joint", "terms": ["s0", "s1", "s2"]},
        {"kind": "joint", "terms": ["x", "s1"]},
        {"kind": "linear", "combination": gap, "value": 0},
        {"kind": "restrictions", "restrictions": [{"combination": gap, "value": 0}, second]},
    ]
    for kind in ("ols", "fe", "re"):
        spec = panel_spec(kind, ["x", "s0", "s1", "s2"], "cluster", "y") | {"clusterBy": "group"}
        spec |= {"estimator": {"kind": "ols"}} if kind == "ols" else {}
        f.run(thread, "x", spec, tests=[*tests, *([] if kind == "ols" else [{"kind": "hausman"}])])
    return f


def _instruments(folder: Path) -> Fixture:
    """2SLS with rows left out, with a control and an instrument that one cluster alone identifies, and with three
    instruments that vary in two clusters only."""
    frame = on_a_few(iv_frame(1), "g", [2, 6]).round(4)
    frame["d"], frame["dz"] = 1.0 * (frame.g == 4), np.where(frame.g == 4, frame.z, 0)
    frame.loc[::9, "w"], frame.loc[4::13, "g"] = np.nan, np.nan
    specs = [iv_spec(["exper"], ["z", "w"], se, "g") for se in IV_SE]
    specs.append(iv_spec(["exper", "d"], ["z", "w", "dz"], "cluster", "g"))
    specs.append(iv_spec(["exper"], ["s0", "s1", "s2"], "cluster", "g"))
    return _of(folder, "iv.csv", "csv", _csv(frame), specs, [{"kind": "overid"}, {"kind": "endogeneity"}])


def _textbook_iv(folder: Path, name: str, controls: list[str], sets: list[list[str]], cluster: str) -> Fixture:
    f = Fixture(folder)
    thread = f.thread(f.sample(name), {"column": "educ"}, small_sample=False)
    tests = [{"kind": "overid"}, {"kind": "endogeneity"}, {"kind": "joint", "terms": controls}]
    for instruments in sets:
        for se in IV_SE:
            f.run(thread, "educ", iv_spec(controls, instruments, se, cluster), tests=tests)
    return f


def _panel(folder: Path) -> Fixture:
    """Units known by text, some rows with none, and rows and values missing. Its last run's Hausman tests rest on dates
    written in two ways."""
    frame = small_panel(4).sample(frac=0.85, random_state=4).sort_index().round(4)
    frame["nr"] = [f"worker {n}" for n in frame.nr]
    frame.loc[frame.index[::19], "nr"] = ""
    frame.loc[frame.index[::13], "z"] = np.nan
    kinds = (("fe", ["x", "z"]), ("re", ["x", "z", "fixed"]))
    specs = [panel_spec(kind, own, se, "y") for kind, own in kinds for se in ("classical", "cluster")]
    frame["mixed"] = [f"{year}{'-/'[i % 2]}01{'-/'[i % 2]}01" for i, year in enumerate(frame.year)]
    f = _of(folder, "panel.csv", "csv", _csv(frame), specs, [{"kind": "hausman"}])
    f.run(f.project["threads"][0]["id"], "x", specs[0], tests=[{"kind": "hausman", "time": "mixed"}])
    return f


def _averages(folder: Path) -> Fixture:
    """Hausman tests on unit averages that lose digits to rounding or are the same in every unit: two
    years in a row, a share and the rest of 1, units far apart and a trend."""
    two, five = small_panel(3, periods=2).round(4), small_panel(5).round(4)
    share = np.random.default_rng(3).random(40).round(3)[two.nr]
    two["share"] = np.where(two.year == 2000, share, 1 - share)
    apart = np.random.default_rng(4).normal(size=40)[five.nr]
    five["far"], five["y"] = (five.z + 1e5 * apart).round(3), (five.y + 30 * apart).round(4)
    f = Fixture(folder)
    for name, frame, models in (
        ("two.csv", two, (["year", "x"], ["share", "x"])),
        ("five.csv", five, (["x", "trend"], ["x", "far"])),
    ):
        thread = f.thread(f.dataset(name, "csv", _csv(frame)), {"column": "x"}, small_sample=False)
        for regressors in models:
            for kind in ("fe", "re"):
                tests = [{"kind": "hausman", "time": "year"}]
                f.run(thread, "x", panel_spec(kind, regressors, "cluster", "y"), tests=tests)
    return f


def _written(folder: Path) -> Fixture:
    """Text read as numbers, a column for each way of writing them."""
    rng = np.random.default_rng(9)
    frame = pd.DataFrame({"wage": rng.normal(10, 2, 60).round(3)})
    for name, (_, text) in WRITTEN.items():
        frame[name] = [text(i) for i in rng.permutation(60)]
    clean = [block("readNumber", columns=[name], **style) for name, (style, _) in WRITTEN.items()]
    spec = {"outcome": "wage", "regressors": list(WRITTEN), "se": "HC1"}
    return _of(folder, "written.csv", "csv", _csv(frame), [spec], clean=clean)


def _sizes(folder: Path) -> Fixture:
    """Coefficients of 1e-138 to 1e138, close to all that Stata's variances can hold."""
    f = Fixture(folder)
    for size in (1e-69, 1e-30, 1e30, 1e69):
        frame = small_panel(3).round(4).assign(y=lambda d, by=size: d.y / 10 * by, x=lambda d, by=size: d.x / 10 / by)
        thread = f.thread(f.dataset(f"size{size}.csv", "csv", _csv(frame)), {"column": "x"}, small_sample=False)
        for kind in ("fe", "re"):
            f.run(thread, "x", panel_spec(kind, ["x"], "classical", "y"))
        f.run(thread, "x", {"outcome": "y", "regressors": ["x"], "estimator": {"kind": "ols"}, "se": "HC1"})
    return f


def _titled(folder: Path) -> Fixture:
    """Files whose data don't start under one row of names: a title, blank lines and two rows of names."""
    f = Fixture(folder)
    spec = {"outcome": "pay", "regressors": ["age"], "estimator": {"kind": "ols"}, "se": "HC1"}
    rows = [["Table 1", None], [None, None], ["pay", None], [None, "age"]]
    rows += [[100 + i % 11, 20 + i % 7] for i in range(60)]
    files = [("title.csv", titled()), ("tabs.csv", titled("\t", "Löhne").decode().encode("utf-16"))]
    for name, data in [*files, ("title.xlsx", xlsx(rows))]:
        thread = f.thread(f.dataset(name, name.rpartition(".")[2], data, 5), {"column": "age"}, small_sample=False)
        f.run(thread, "age", spec)
    return f


def _separated(folder: Path) -> Fixture:
    """A file for each separator, whose cells hold the others and whose first column has no name."""
    f = Fixture(folder)
    i = np.arange(60)
    for name, separator in {"commas": ",", "semicolons": ";", "tabs": "\t", "bars": "|"}.items():
        note = np.array(["a;b", "c|d", "e,f", "g"])[i % 4]
        pay, age = 10 + i % 7, 20 + i * len(name) % 11
        frame = pd.DataFrame({"": i, "Unnamed: 0": i // 2, "pay": pay, "age": age, "note": note})
        data = f.dataset(f"{name}.csv", "csv", _csv(frame, sep=separator))
        thread = f.thread(data, {"column": "age"}, small_sample=False)
        spec = {"outcome": "pay", "regressors": ["age", "first"], "estimator": {"kind": "ols"}, "se": "HC1"}
        f.run(thread, "age", spec, terms=[dummies(["note"], ["g"], first=["a;b"], second=["c|d"], third=["e,f"])])
    return f


def _files() -> dict[str, tuple[Callable[[Path], Fixture], int]]:
    """What only a file of each kind has, and the code that a do-file made to stop there ends with."""
    rng = np.random.default_rng(8)
    wage, age, i = rng.normal(10, 2, 60).round(3), rng.integers(20, 60, 60), np.arange(60)
    base = pd.DataFrame({"wage": wage, "age": age})
    ages, robust = {"outcome": "wage", "regressors": ["age"], "se": "HC1"}, {"outcome": "wage", "se": "HC1"}

    def case(name: str, data: bytes, spec: dict, code: int = 0, **steps):
        return lambda folder: _of(folder, name, name.rpartition(".")[2], data, [spec], **steps), code

    quoted = base.assign(
        side=np.array([" north", "north", "south "])[i % 3],
        flag=np.array(["True", "False"])[i // 5 % 2],
        note='two\nlines, and a "quote"',
        home=[str(10**17 + n % 12) for n in i],
    )
    towns = base.assign(town=np.array(["Malmö", "Århus, by", "Oslo"])[i % 3])
    wide = base.assign(ratio=np.array(["0.5", "1.25", "inf", "NA"])[i % 4], day=[f"2020-{1 + n % 12:02}-05" for n in i])
    late = base.assign(
        month=[f"202{n % 2}-{1 + n % 12:02}" for n in i],
        amount=[str(2**53 + int(v)) for v in rng.integers(1, 2**52, 60)],
        huge=[str(10**19)] + [str(3 * 10**18 + int(v)) for v in rng.integers(1, 6 * 10**18, 59)],
    )
    inch = "wage,age,size\n" + "".join(f'{w},{a},{n % 9}" pipe\n' for n, w, a in zip(i, wage, age, strict=True))
    header = ["wage", "age", "code", "sales", "union", "firm", "post"]
    codes, firms, posts = [5, "5", "none", "x"], ["1", "2", "3"], ["1", "2", "01"]
    sales = ["n/a" if n % 9 == 0 else 100 + n / 7 for n in range(60)]
    typed = [[float(wage[n]), int(age[n]), codes[n % 4], sales[n], 0, firms[n % 3], posts[n % 3]] for n in range(60)]
    cells = {f"E{n + 2}": ("b", str(n // 3 % 2)) for n in range(60)} | {"B4": ("e", "#N/A"), "B9": ("e", "#DIV/0!")}
    homes = [["wage", "age", "home"], *([float(wage[n]), int(age[n]), 1 + n % 7] for n in range(60))]
    error = special({"C4": ("e", "#N/A")}, xlsx(homes))
    labelled = base.assign(
        age=age.astype("int8"),
        share=np.array([0.1, 0.2, 0.3, 0.4], "float32")[i % 4],
        town=np.array(["Malmö", "Århus", "Oslo"])[i % 3],
        side=np.array([1, 2], "int8")[i // 5 % 2],
    )
    unlabelled = stored(base.assign(side=i % 3 + 1), value_labels={"side": {1: "west", 2: ""}})
    by_home = ages | {"se": "cluster", "clusterBy": "home"}
    return {
        "edge-csv": case(
            "edge.csv",
            _csv(quoted),
            by_home | {"regressors": ["age", "padded", "after", "flag"]},
            terms=[dummies(["side"], ["north"], padded=[" north"], after=["south "])],
        ),
        "edge-windows": case(
            "old.csv",
            _csv(towns, encoding="windows-1252"),
            robust | {"regressors": ["age", "m", "aa"]},
            terms=[dummies(["town"], ["Oslo"], m=["Malmö"], aa=["Århus, by"])],
        ),
        "edge-utf16": case(
            "wide.csv",
            _csv(wide, sep=";", encoding="utf-16"),
            robust | {"regressors": ["age", "half"]},
            clean=[
                block("markMissing", columns=["ratio"], values=["NA", "inf"]),
                block("filter", column="day", op=">=", value="2020-03-01"),
            ],
            terms=[dummies(["ratio"], ["1.25"], half=["0.5"])],
        ),
        "edge-months": case(
            "late.csv",
            _csv(late),
            robust | {"regressors": ["age", "amount"]},
            clean=[block("filter", column="month", op=">=", value="2020-04")],
        ),
        "edge-xlsx": case(
            "edge.xlsx",
            special(cells, xlsx([header, *typed])),
            robust | {"regressors": ["age", "text", "sales", "union", "firm", "zero"]},
            clean=[block("markMissing", columns=["sales"], values=["n/a"])],
            terms=[dummies(["code"], ["none"], text=["5"]), dummies(["post"], ["1"], zero=["01"])],
        ),
        "edge-error": case("error.xlsx", error, robust | {"regressors": ["age", "home"]}),
        "edge-dta": case(
            "edge.dta",
            stored(labelled, value_labels={"side": {1: "øst", 2: "vest"}}, version=114),
            robust | {"regressors": ["age", "share", "east"]},
            clean=[
                block("filter", column="share", op="!=", value=0.1),
                block("filter", column="town", op="!=", value="Malmö"),
            ],
            terms=[dummies(["side"], ["vest"], east=["øst"])],
        ),
        "edge-stop": case("inch.csv", inch.encode(), ages, ASSERTION),
        "edge-stop-size": case("size.csv", _csv(base.assign(wage=wage * 1e80)), ages, UNSURE),
        "edge-stop-label": case("label.dta", unlabelled, by_home | {"clusterBy": "side"}, ASSERTION),
        "edge-stop-error": case("error.xlsx", error, by_home, UNSURE),
    }


def fixtures() -> dict[str, tuple[Callable[[Path], Fixture], int]]:
    mothers = ["motheduc", "fatheduc"]
    return {
        "wage1": (_wage1, 0),
        "wagepan": (_wagepan, 0),
        "mroz": (
            lambda folder: _textbook_iv(folder, "mroz", ["exper", "expersq"], [mothers, [*mothers, "huseduc"]], "age"),
            0,
        ),
        "card": (
            lambda folder: _textbook_iv(
                folder, "card", ["exper", "expersq", "black", "smsa", "south"], [["nearc4"]], "KWW"
            ),
            0,
        ),
        "edge-alone": (_alone, 0),
        "edge-few": (_few, 0),
        "edge-iv": (_instruments, 0),
        "edge-readings": (readings, 0),
        "edge-panel": (_panel, 0),
        "edge-averages": (_averages, 0),
        "edge-identified": (identified_by_few, 0),
        "edge-bases": (other_bases, 0),
        "edge-beyond-percent": (beyond_percent, 0),
        "edge-near-percent": (near_percent, 0),
        "edge-read-number": (_written, 0),
        "edge-titled": (_titled, 0),
        "edge-separators": (_separated, 0),
        "edge-sizes": (_sizes, 0),
        **_files(),
    }


_START = """* Runs every fixture's do-file and compares each number it prints with Ceteris's, to a relative 1e-6.
* In Stata 17 or later, from this folder: do check.do
* Everything goes to check.log, which ends with the count of each.
version 17
clear all
capture log close ceteris_check
log using check.log, text replace name(ceteris_check)
global ceteris_pass = 0
global ceteris_fail = 0
"""
_FOLDER = """
global ceteris_reached = 0
cd {name}
capture noisily do checked.do
local code = _rc
cd ..
if `code' == {code} & $ceteris_reached == {count} {{
    global ceteris_pass = $ceteris_pass + 1
    display "PASS  {name}: {what}"
}}
else {{
    global ceteris_fail = $ceteris_fail + 1
    display "FAIL  {name}: it ended with code `code', after $ceteris_reached of its {count} numbers"
}}
"""
_END = """
display "PASS: $ceteris_pass"
display "FAIL: $ceteris_fail"
log close ceteris_check
"""


def write(folder: Path) -> None:
    folder.mkdir(parents=True)
    parts = [_START]
    for name, (make, code) in fixtures().items():
        f = make(folder / name)
        for finder in f.folder.rglob(".DS_Store"):
            finder.unlink()
        script = export_stata(f.project)
        text, count = checked(f, script)
        (f.folder / "analysis.do").write_text(script, encoding="utf-8")
        (f.folder / "checked.do").write_text(text, encoding="utf-8")
        # One made to stop does so before its model.
        what = f"every one of its {count} numbers was reached" if code == 0 else "it stopped, as it should"
        parts.append(_FOLDER.format(name=name, code=code, count=0 if code else count, what=what))
    (folder / "check.do").write_text("".join([*parts, _END]), encoding="utf-8")


if __name__ == "__main__":
    write(Path(sys.argv[1]))
