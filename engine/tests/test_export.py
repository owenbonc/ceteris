"""The exported analysis.py (criterion 16): run natively beside a project's data/, it reproduces every run the engine
estimated to a relative 1e-8, its text holds no fitted number (rule 5), and no text from the project runs as code."""

import ast
import base64
import contextlib
import csv
import io
import json
import os
import platform
import re
import runpy
import subprocess
import sys
import unicodedata
from functools import partial
from pathlib import Path

import numpy as np
import pandas as pd
import patsy
import pytest
import scipy
import statsmodels
from regression.reference import (
    CHANGING,
    EXAMPLE_76,
    EXAMPLE_144,
    YEARS,
    far_units,
    lone_row,
    panel_spec,
    regions,
    trended,
    two_units,
    unbalanced,
)
from test_io import READINGS, XLS, dta, xlsx

from ceteris_engine import EngineError, export, protocol
from ceteris_engine.clean import apply_pipeline
from ceteris_engine.export import CALAMINE, export_python, replication
from ceteris_engine.io import read_file
from ceteris_engine.regression.reading import built_by_name, interaction_by, mde_form

# Words that describe a result rather than measure it.
WORDS = {"estimator", "reading", "hypothesis", "terms"}
# Ends a comment (with a newline, or +AAo- if the file were read as UTF-7) or a string literal, and then, run as code,
# creates the sentinel file.
TOUCH = "__import__('pathlib').Path('pwned').touch()"
PAYLOAD = f"\\'\"#\n{TOUCH} #+AAo-{TOUCH} #'); {TOUCH}; ('\"); {TOUCH}; (\""
# The numbers analysis.py writes itself, beyond the project's, the pinned versions and its counters: UTF-8, 2SLS, HC3,
# the small-sample rule and a dummy's 0 and 1.
GENERATOR = {"0", "1", "2", "3", "8", "250"}
NUMBER = re.compile(r"\d+(?:\.\d+)?(?:e[+-]?\d+)?")
HASH = re.compile(r"[0-9a-f]{64}")
# A Python that reads nothing of the user's own, and still finds ctrs_func.py beside analysis.py, unlike -I.
APART = ("-E", "-s")


def respond(type_: str, payload: dict, data: bytes | None = None) -> str:
    return protocol.respond(json.dumps({"id": "r", "type": type_, "payload": payload}), data)


def ask(type_: str, payload: dict, data: bytes | None = None) -> dict:
    response = json.loads(respond(type_, payload, data))
    assert response["ok"], response
    return response["result"]


def answer(payload: dict) -> dict:
    """A listed test's result as the bridge holds it: the engine's answer, or its reason when it refuses one."""
    response = json.loads(respond("runTest", payload))
    if response["ok"]:
        return response["result"]
    assert response["error"]["kind"] in ("no-test", "nothing-to-compare", "bad-request"), response
    return {"test": payload["test"]["kind"], "unavailable": response["error"]["message"]}


class Fixture:
    """A project in a folder laid out as an unzipped .ctrs, with the engine's own results for every run."""

    def __init__(self, folder: Path, tag: str = "") -> None:
        self.folder = folder
        self.tag = tag
        self.project = {
            "name": "Fixture\nproject",
            "datasets": [],
            "threads": [],
            "runs": [],
            "pipelines": {},
            "recipes": {},
        }
        self.expected: dict[str, dict] = {}
        self.focus: dict[str, str] = {}

    def dataset(self, name: str, fmt: str, data: bytes, first_row: int | None = None, saved: dict | None = None) -> str:
        payload = {"name": name, "format": fmt, "firstRow": first_row, "saved": saved}
        return self.keep(name, data, ask("loadDataset", payload, data))

    def sample(self, name: str) -> str:
        loaded = ask("loadSample", {"name": name})
        return self.keep(f"{name}.csv", base64.b64decode(loaded["bytes"]), loaded["meta"])

    def keep(self, name: str, data: bytes, meta: dict) -> str:
        """Keeps the file as a saved project does, beside the .DS_Store that opening the folder in Finder adds."""
        folder = self.folder / "data" / meta["hash"]
        folder.mkdir(parents=True)
        (folder / name).write_bytes(data)
        (folder / ".DS_Store").write_bytes(b"\0\0\0\1Bud1")
        self.project["datasets"].append({"meta": meta})
        return meta["hash"]

    def thread(self, dataset: str, focus: dict, *, small_sample: bool) -> str:
        thread = {"id": f"t{len(self.project['threads'])}{self.tag}", "dataset": dataset, "smallSample": small_sample}
        text = f"Does it matter?\nReally?{self.tag}"
        self.project["threads"].append(thread | {"estimand": {"text": text, "focus": focus}})
        return thread["id"]

    def run(self, thread: str, focus: str, spec: dict, *, clean=(), terms=(), tests=(), note=None, panel=None) -> dict:
        dataset = next(t for t in self.project["threads"] if t["id"] == thread)
        small_sample = dataset["smallSample"]
        meta = next(d["meta"] for d in self.project["datasets"] if d["meta"]["hash"] == dataset["dataset"])
        built = ask(
            "applyPipeline",
            {
                "dataset": dataset["dataset"],
                "firstRow": meta["reading"]["firstRow"],
                "csv": meta["reading"]["csv"],
                "clean": list(clean),
                "terms": list(terms),
            },
        )
        self.project["pipelines"][built["pipelineHash"]] = list(clean)
        self.project["recipes"][built["recipeHash"]] = list(terms)
        run = {
            "id": f"run-{len(self.project['runs'])}{self.tag}",
            "threadId": thread,
            "spec": spec,
            "pipelineHash": built["pipelineHash"],
            "recipeHash": built["recipeHash"],
            "panel": panel,
            "columnRecipes": {c["name"]: c["recipe"] for c in meta["columns"] if "recipe" in c},
            "tests": list(tests),
            **({"note": note} if note else {}),
        }
        self.project["runs"].append(run)
        key = {"dataset": dataset["dataset"], "pipeline": built["pipelineHash"], "recipes": built["recipeHash"]}
        keyed = {"key": key, "spec": spec, "smallSample": small_sample}
        recipes = self.recipes(dataset["dataset"], clean)
        read = {"focus": focus, "recipes": recipes}
        if spec["estimator"]["kind"] == "2sls":
            read["recorded"] = [{"name": name, "inputs": recipe["inputs"]} for name, recipe in recipes.items()]
        self.focus[run["id"]] = focus
        self.expected[run["id"]] = {
            "result": ask("estimate", keyed | read),
            "tests": [answer(keyed | {"recipes": recipes, "test": test}) for test in tests],
        }
        unit, held = mde_form(spec, focus, built=built_by_name(list(terms), recipes))
        if held or unit == "perPercent":
            by = interaction_by(spec, focus, built=built_by_name(list(terms), recipes))
            request = {"kind": "average" if held else "logs", "term": focus}
            if by in self.expected[run["id"]]["result"]["binary"]:
                request = {"kind": "interaction", "term": focus, "by": by, "interaction": held[0].term, "at": [0, 1]}
            read = json.loads(respond("helper", keyed | {"recipes": recipes, "helper": request}))
            assert read["ok"] or "divides by it" in read["error"]["message"], read
            found = read.get("result", {"effects": []})
            effects = found.get("effects", [found.get("effect", {}) | {"at": found.get("at", {})}])
            if request["kind"] == "interaction":
                effects = [effect | {"at": {by: effect["at"]}} for effect in effects]
            self.expected[run["id"]]["effects"] = effects
        elif unit == "percent" and "gap" not in self.expected[run["id"]]["result"]:
            read = ask("helper", keyed | {"recipes": recipes, "helper": {"kind": "logs", "term": focus}})
            # The helper's own effect is 100 times the coefficient, whose exact percentage it gives.
            exact = {key: read[key] for key in ("exact", "percentTooLarge") if key in read}
            self.expected[run["id"]]["effects"] = [self.coefficient(run["id"]) | exact]
        return run

    def coefficient(self, run_id: str) -> dict:
        """The variable of interest's row of a run's table, as an effect that is its coefficient as it stands."""
        row = next(c for c in self.expected[run_id]["result"]["coefs"] if c["term"] == self.focus[run_id])
        return {key: value for key, value in row.items() if key not in ("term", "classicalSe")} | {"at": {}}

    def recipes(self, dataset: str, clean) -> dict:
        """The loaded columns' recipes the app sends: by their names after the Rename blocks, inputs renamed too."""
        renames = [b["params"] for b in clean if b["kind"] == "rename" and b["enabled"]]

        def renamed(name: str) -> str:
            for rename in renames:
                name = rename["to"] if rename["from"] == name else name
            return name

        meta = next(d["meta"] for d in self.project["datasets"] if d["meta"]["hash"] == dataset)
        recipes = [(c["name"], c["recipe"]) for c in meta["columns"] if "recipe" in c]
        return {renamed(name): r | {"inputs": [renamed(i) for i in r["inputs"]]} for name, r in recipes}

    def rerun(self) -> tuple[str, dict]:
        """Writes the script's two files beside data/ and runs analysis.py in a fresh Python, which reports its results
        as JSON."""
        script = export_python(self.project)
        (self.folder / "analysis.py").write_text(script, encoding="utf-8")
        (self.folder / "ctrs_func.py").write_text(replication(), encoding="utf-8")
        out = self.folder / "rerun.json"
        code = f"import json, runpy; json.dump(runpy.run_path('analysis.py')['results'], open({str(out)!r}, 'w'))"
        done = subprocess.run([sys.executable, *APART, "-W", "error", "-c", code], cwd=self.folder, capture_output=True)
        assert not (self.folder / "pwned").exists(), "text from the project ran as code"
        assert done.returncode == 0, done.stderr.decode()
        return script, json.loads(out.read_text())


def grouped(run: dict) -> str:
    """What the app calls the groups of this run's clustered SEs: units when they are the panel's (P2.2)."""
    unit = run["spec"]["estimator"].get("unit") or (run["panel"] or {}).get("unit")
    return "units" if run["spec"].get("clusterBy") == unit else "clusters"


def few_identify(run: dict, tests: list[dict]) -> list[str]:
    """The warnings under these results of tests that fewer than 10 groups decide, as both scripts print them."""
    few = [
        (test["identifyingUnits"], "this term" if len(test["terms"]) == 1 else "these terms")
        for test in tests
        if (test.get("identifyingUnits") or 10) < 10
    ]
    return [
        f"Only {count} {grouped(run)} identify {tested}, so this clustered test tends to reject too often."
        for count, tested in few
    ]


def identified_by_few(folder: Path) -> Fixture:
    """Tests of 0/1 terms that from 2 to 30 clusters identify, under every estimator: a category's dummies whichever is
    the base, weighed against each other, overlapping, a product, beside continuous terms and with a weight of 0."""
    rng = np.random.default_rng(1)
    firm = np.repeat(np.arange(60), 6)
    year, region = np.tile(np.arange(6), 60), firm // 2
    z, w, u = rng.normal(size=(3, 360))
    kind = np.select([region < 4, region < 13], [1, 2], 0)
    frame = pd.DataFrame({"z": z, "w": w, "firm": firm, "region": region, "town": [f"t{r}" for r in region]})
    frame["s"] = z + u + rng.normal(size=360)
    frame["y"] = frame.s + w + u + rng.normal(size=60)[firm] + rng.normal(size=360)
    frame["first"], frame["second"], frame["third"] = (kind == 1) * 1, (kind == 2) * 1, (kind == 0) * 1
    # Each changes within some firms: nine, ten, and those of six regions.
    frame["nine"] = ((firm % 6 == 0) & (firm < 54) & (year > 2)) * 1
    frame["ten"] = ((firm % 6 == 1) & (year > 1)) * 1
    frame["even"] = ((region % 5 == 3) & (year % 2 == 0)) * 1
    # Changes within four firms, and is 1 throughout 30.
    frame["mover"] = ((firm >= 30) | ((firm < 4) & (year > 2))) * 1
    # The larger of each two that overlap leave out three firms between them, and any other pair many more.
    sides = {"left": (0, 28), "left_part": (10, 21), "right": (28, 57), "right_part": (40, 51)}
    # These two leave out three firms as well, but overlap, so they are no category's.
    sides |= {"early": (0, 35), "late": (25, 57)}
    for name, (start, stop) in sides.items():
        frame[name] = ((firm >= start) & (firm < stop)) * 1
    # Three groups a base of three firms is left out of, whose weights below cancel only as they are written.
    for name, start, stop in (("north", 0, 18), ("south", 18, 38), ("east", 38, 57)):
        frame[name] = ((firm >= start) & (firm < stop)) * 1
    # No model uses these rows, which would give each firm another cluster and each dummy a change, or a third value.
    unused = frame[frame.index % 6 == 0].assign(y=np.nan, region=lambda d: 100 + d.firm, town="none")
    dummies = [name for name in frame if set(frame[name].unique()) == {0, 1}]
    unused[dummies] = 1 - unused[dummies]
    odd = frame[:1].assign(y=np.nan, **dict.fromkeys(dummies, 2))
    frame = pd.concat([frame, unused, odd])
    f = Fixture(folder)
    data = f.dataset("few.csv", "csv", frame.to_csv(index=False).encode())
    estimated = partial(f.run, panel={"unit": "firm", "time": None})
    product = {"id": "p", "name": "nine_even", "kind": "interaction", "inputs": ["nine", "even"], "params": {}}
    scaled = {"id": "r", "name": "w10", "kind": "rescale", "inputs": ["w"], "params": {"factor": 10}}

    def joint(*terms: str) -> dict:
        return {"kind": "joint", "terms": list(terms)}

    def linear(value: float = 0, **weights: float) -> dict:
        combination = [{"term": term, "weight": weight} for term, weight in weights.items()]
        return {"kind": "linear", "combination": combination, "value": value}

    moving = ["nine", "ten", "even"]
    tests = [joint(name) for name in moving] + [joint(*moving), joint("w10"), joint("w10", "ten")]
    tests += [linear(nine=1, ten=-1), linear(nine=0, ten=1), linear(0.5, w10=1, nine=0.5), linear(nine=1, even=1)]
    apart = [
        {"combination": [{"term": a, "weight": 1}, {"term": b, "weight": -1}], "value": 0} for a, b in [moving[:2]]
    ]
    apart.append({"combination": [{"term": "w10", "weight": 1}], "value": 0})
    tests.append({"kind": "restrictions", "restrictions": apart})
    # One term three times, with weights that come to nothing.
    thrice = [{"term": "nine", "weight": weight} for weight in (0.1, 0.2, -0.3)]
    tests.append({"kind": "linear", "combination": [*thrice, {"term": "w10", "weight": 1}], "value": 0})
    still = [joint("first"), joint("second"), joint("first", "second"), joint("third", "nine")]
    for estimator in ("ols", "fe", "re", "2sls"):
        panel = estimator in {"fe", "re"}
        spec = {
            "outcome": "y",
            "estimator": {"kind": estimator, **({"unit": "firm"} if panel else {})},
            "se": "cluster",
        }
        if estimator == "2sls":
            spec["estimator"] |= {"endogenous": "s", "instruments": ["z"]}
        thread = f.thread(data, {"column": "s"}, small_sample=False)
        for by in ("firm", "region") if panel else ("firm", "town"):
            own = spec | {"clusterBy": by, "regressors": ["s", "w10", *moving]}
            smaller = estimated(thread, "s", own | {"regressors": ["s", "w10"]}, terms=[scaled])
            against = {key: smaller[key] for key in ("spec", "pipelineHash", "recipeHash")} | {"runId": smaller["id"]}
            estimated(thread, "s", own, terms=[scaled], tests=[*tests, {"kind": "nested", "against": against}])
            crossed = own | {"regressors": ["s", "nine", "even", "nine_even", "mover"]}
            asked = [joint("nine_even"), joint("nine", "nine_even"), joint("mover")]
            estimated(thread, "s", crossed, terms=[product], tests=asked)
            if estimator == "fe":
                continue
            cancel = [linear(north=0.1, south=0.2, east=-0.3), linear(north=0.1, south=0.2, east=0.3)]
            estimated(thread, "s", own | {"regressors": ["s", "north", "south", "east"]}, tests=cancel)
            split = ["left_part", "right_part", "left", "right"]
            estimated(thread, "s", own | {"regressors": ["s", *split]}, tests=[joint(*split), joint(*split, "s")])
            estimated(thread, "s", own | {"regressors": ["s", "early", "late"]}, tests=[joint("early", "late")])
            for held in (["first", "second"], ["second", "third"], ["first", "third"]):
                asked = [test for test in still if {*test["terms"]} <= {*held, "nine"}]
                asked += [joint(*held), linear(**dict(zip(held, (1, -1), strict=True)))]
                estimated(thread, "s", own | {"regressors": ["s", *held, "nine"]}, tests=asked)
    return f


def other_bases(folder: Path) -> Fixture:
    """Two categories in one test, for each base of the first, whose group a0 is three firms, one category firms move
    between under fixed effects, three of them alone between its halves, and three crossed in pairs, in both orders."""
    rng = np.random.default_rng(3)
    firm, year = np.repeat(np.arange(60), 6), np.tile(np.arange(6), 60)
    a = np.where(firm < 3, 0, 1 + firm % 2)
    most, late = (year > 0) | (firm > 20), year > 2
    m = np.select([firm < 30, firm < 57], [late, 2 + late], 1 + late)
    frame = pd.DataFrame({f"a{i}": (a == i) * 1 for i in range(3)} | {f"m{i}": (m == i) * 1 for i in range(4)})
    # Never in a1 and never in a2, and each commoner than the group it does occur in.
    frame["b1"] = (((a == 0) & (year < 4)) | ((a == 2) & most)) * 1
    frame["b2"] = (((a == 0) & (year > 1)) | ((a == 1) & most)) * 1
    # Four firms in each of the cells 010 and 101, which the pairs set apart together, and 8 or 9 in each other.
    cell = np.repeat(np.arange(8), [9, 9, 4, 9, 9, 4, 8, 8])[firm]
    c = {f"c{i}": cell >> (2 - i) & 1 for i in range(3)}
    frame = frame.assign(**c, c01=c["c0"] * c["c1"], c02=c["c0"] * c["c2"], c12=c["c1"] * c["c2"])
    frame = frame.assign(firm=firm, x=rng.normal(size=360))
    frame["y"] = frame.x + rng.normal(size=60)[firm] + rng.normal(size=360)
    f = Fixture(folder)
    thread = f.thread(
        f.dataset("bases.csv", "csv", frame.to_csv(index=False).encode()), {"column": "x"}, small_sample=False
    )
    spec = {"outcome": "y", "se": "cluster", "clusterBy": "firm"}
    for held, estimator in (("a0 a1 a2", {"kind": "ols"}), ("m0 m1 m2 m3", {"kind": "fe", "unit": "firm"})):
        for base in held.split():
            terms = [name for name in held.split() if name != base] + ["b1", "b2"] * (estimator["kind"] == "ols")
            tests = [{"kind": "joint", "terms": terms}]
            f.run(thread, "x", spec | {"regressors": ["x", *terms], "estimator": estimator}, tests=tests)
    crossed = ["c0", "c1", "c2", "c01", "c02", "c12"]
    for terms in (crossed, crossed[::-1]):
        tests = [{"kind": "joint", "terms": terms}]
        f.run(thread, "x", spec | {"regressors": ["x", *terms], "estimator": {"kind": "ols"}}, tests=tests)
    return f


def printed(fixture: Fixture) -> str:
    """What the script check wrote last prints when it is run as a user runs it."""
    run = subprocess.run([sys.executable, *APART, "analysis.py"], cwd=fixture.folder, capture_output=True, text=True)
    return run.stdout


def same(rerun, engine, where: str = "") -> None:
    """Every value the engine gave, the script gives: numbers to a relative 1e-8, names and flags exactly."""
    if isinstance(engine, dict):
        assert set(engine) - WORDS <= set(rerun), where
        for key in set(engine) - WORDS:
            same(rerun[key], engine[key], f"{where}.{key}")
    elif isinstance(engine, list):
        assert len(rerun) == len(engine), where
        for i, (a, b) in enumerate(zip(rerun, engine, strict=True)):
            same(a, b, f"{where}[{i}]")
    elif isinstance(engine, float):
        assert rerun == pytest.approx(engine, rel=1e-8, abs=0), where
    else:
        assert rerun == engine, where


@pytest.mark.parametrize("name", ["../outside.csv", "/etc/passwd", "sub/data.csv", "sub\\data.csv", ".."])
def test_a_dataset_name_that_is_a_path_never_reaches_the_script(tmp_path, name):
    f = Fixture(tmp_path)
    data = f.dataset("synthetic.csv", "csv", synthetic().to_csv(index=False).encode())
    f.run(
        f.thread(data, {"column": "age"}, small_sample=False),
        "age",
        {"outcome": "wage", "regressors": ["age"], "estimator": {"kind": "ols"}, "se": "HC1"},
    )
    next(d for d in f.project["datasets"] if d["meta"]["hash"] == data)["meta"]["name"] = name
    with pytest.raises(EngineError, match="can't be a path"):
        export_python(f.project)


def check(fixture: Fixture) -> str:
    script, rerun = fixture.rerun()
    assert set(rerun) == set(fixture.expected)
    for run_id, expected in fixture.expected.items():
        same(rerun[run_id], expected, run_id)
    # However a fitted number were formatted, its digits would be in the text, so every number there must be one the
    # project holds, a pinned version, a counter or one of the generator's own.
    versions = [platform.python_version(), *(lib.__version__ for lib in (np, scipy, pd, statsmodels, patsy)), CALAMINE]
    counters = {str(i) for i in range(len(fixture.project["runs"]) + len(fixture.project["threads"]) + 1)}
    # Hashes go first: their digit runs would vouch for any short number.
    known = set(NUMBER.findall(HASH.sub("", json.dumps(fixture.project)) + " ".join(versions)))
    # The project holds left-out rows' positions, from 0, and the script their numbers, from 1.
    counters |= {str(row + 1) for run in fixture.project["runs"] for row in run["spec"].get("excludeRows", [])}
    stray = (
        set(NUMBER.findall(HASH.sub("", script).replace(export._replication_version(), "")))
        - known
        - counters
        - GENERATOR
    )
    assert not stray, stray
    nodes = list(ast.walk(ast.parse(script)))
    assert not [n for n in nodes if isinstance(n, ast.FunctionDef | ast.ClassDef | ast.Lambda)]
    imported = [a.asname or a.name for n in nodes if isinstance(n, ast.Import | ast.ImportFrom) for a in n.names]
    assert set(imported) <= {n.id for n in nodes if isinstance(n, ast.Name)}
    return script


DIAGNOSTICS = [{"kind": kind} for kind in ("reset", "breuschPagan", "white", "jarqueBera")]
MARRIAGE = {
    "id": "marriage",
    "name": "marital status by sex",
    "kind": "dummies",
    "inputs": ["female", "married"],
    "params": {
        "dummies": [
            {"id": "mm", "name": "marrmale", "values": [0, 1]},
            {"id": "mf", "name": "marrfem", "values": [1, 1]},
            {"id": "sf", "name": "singfem", "values": [1, 0]},
        ],
        "base": [0, 0],
    },
}


def test_wage1_example_76_reruns_under_every_se_type_with_every_test(tmp_path):
    """Wooldridge Examples 7.6 and 8.1 on the bundled WAGE1 sample, its three dummies built from female and married."""
    f = Fixture(tmp_path)
    wage1 = f.sample("wage1")
    thread = f.thread(wage1, {"term": "marriage", "dummy": "mf"}, small_sample=False)
    smaller = f.run(
        thread,
        "marrfem",
        {"outcome": "lwage", "regressors": EXAMPLE_76[:6], "estimator": {"kind": "ols"}, "se": "HC1"},
        terms=[MARRIAGE],
    )
    against = {key: smaller[key] for key in ("spec", "pipelineHash", "recipeHash")} | {"runId": smaller["id"]}
    tests = [
        *DIAGNOSTICS,
        {"kind": "joint", "terms": ["tenure", "tenursq"]},
        {
            "kind": "linear",
            "combination": [{"term": "marrfem", "weight": 1}, {"term": "singfem", "weight": -1}],
            "value": 0,
            "direction": "-",
        },
        {"kind": "linear", "combination": [{"term": "educ", "weight": 1}], "value": 0.05},
        {
            "kind": "restrictions",
            "restrictions": [
                {"combination": [{"term": "exper", "weight": 1}, {"term": "tenure", "weight": -1}], "value": 0},
                {"combination": [{"term": "educ", "weight": 2}], "value": 0.1},
            ],
        },
        {"kind": "nested", "against": against},
    ]
    for se in ("classical", "HC0", "HC1", "HC2", "HC3"):
        f.run(
            thread,
            "marrfem",
            {"outcome": "lwage", "regressors": EXAMPLE_76, "estimator": {"kind": "ols"}, "se": se},
            terms=[MARRIAGE],
            tests=tests,
        )
    script = check(f)
    assert "statsmodels==" in script and "pandas==" in script


@pytest.mark.parametrize("balanced", [True, False], ids=["balanced", "unbalanced"])
def test_every_panel_run_and_both_hausman_tests_rerun(tmp_path, wooldridge_data, balanced):
    """Wooldridge Example 14.4 (P2-12): pooled OLS, fixed and random effects under both SE types, with every test, on
    the bundled WAGEPAN sample and on an unbalanced cut of it whose unit column is renamed and misses values, clustered
    by each worker's region too, which some miss."""
    f = Fixture(tmp_path)
    if balanced:
        data, clean = f.sample("wagepan"), []
    else:
        frame = unbalanced(wooldridge_data("wagepan"))
        region = (frame.nr * 7919 % 40).where(frame.nr % 11 != 0)
        csv = frame.assign(nr=frame.nr.where(frame.nr != frame.nr.iloc[0]), region=region).to_csv(index=False)
        data = f.dataset("cut.csv", "csv", csv.encode())
        clean = [{"id": "c", "enabled": True, "kind": "rename", "params": {"from": "nr", "to": "person"}}]
    unit = "nr" if balanced else "person"
    thread = f.thread(data, {"column": "union"}, small_sample=not balanced)
    hausman = [{"kind": "hausman", "time": "year"}, {"kind": "hausman"}]
    for kind, regressors in [("ols", EXAMPLE_144), ("fe", [*CHANGING, *YEARS]), ("re", EXAMPLE_144)]:
        for se in ("cluster", "classical"):
            spec = panel_spec(kind, regressors, se) | ({"clusterBy": unit} if se == "cluster" else {})
            spec["estimator"] = {"kind": "ols"} if kind == "ols" else {"kind": kind, "unit": unit}
            smaller = f.run(thread, "union", spec | {"regressors": regressors[:-7]}, clean=clean)
            against = {key: smaller[key] for key in ("spec", "pipelineHash", "recipeHash")} | {"runId": smaller["id"]}
            tests = [
                {"kind": "joint", "terms": YEARS},
                {"kind": "linear", "combination": [{"term": "union", "weight": 1}], "value": 0, "direction": "+"},
                {"kind": "nested", "against": against},
                *([] if kind == "ols" else hausman),
                *([{"kind": "jarqueBera"}] if kind == "fe" else []),
            ]
            f.run(thread, "union", spec, clean=clean, tests=tests)
            if kind != "ols" and se == "cluster" and not balanced:
                f.run(thread, "union", spec | {"clusterBy": "region"}, clean=clean, tests=tests[:2] + hausman)
    f.run(thread, "union", spec | {"excludeRows": [3, 10, 50]}, clean=clean, tests=hausman)
    script = check(f)
    assert "fixed effects by" in script and "linearmodels" not in script


def test_a_dummy_of_a_date_written_two_ways_reruns(tmp_path, wooldridge_data):
    f = Fixture(tmp_path)
    frame = wooldridge_data("wagepan")
    frame["date"] = frame.year.astype(str) + "-12-31" + np.where(frame.nr % 2 == 1, " 00:00", "")
    data = f.dataset("w.csv", "csv", frame.to_csv(index=False).encode())
    dummies = [{"id": str(y), "name": f"y{y}", "values": [f"{y}-12-31"]} for y in range(1981, 1988)]
    params = {"dummies": dummies, "base": ["1980-12-31"]}
    terms = [{"id": "d", "name": "date", "kind": "dummies", "inputs": ["date"], "params": params}]
    made = [dummy["name"] for dummy in dummies]
    thread = f.thread(data, {"column": "union"}, small_sample=False)
    run = f.run(thread, "union", panel_spec("fe", ["union", *made]), terms=terms)
    own = f.run(thread, "union", panel_spec("fe", ["union", *YEARS]))
    numbers = [[coef["estimate"] for coef in f.expected[each["id"]]["result"]["coefs"]] for each in (run, own)]
    assert numbers[0] == numbers[1]
    check(f)


def test_a_date_written_two_ways_is_one_period_to_a_rerun_hausman_test(tmp_path, wooldridge_data):
    f = Fixture(tmp_path)
    frame = wooldridge_data("wagepan")
    odd = frame.nr % 2 == 1
    date = frame.year.astype(str) + "-12-31" + np.where(odd, " 00:00", "")
    frame = frame.assign(date=date, half=(odd & (frame.year >= 1984)) * 1)
    thread = f.thread(
        f.dataset("w.csv", "csv", frame.to_csv(index=False).encode()), {"column": "union"}, small_sample=False
    )
    run = f.run(
        thread, "union", panel_spec("re", ["half", "union", *YEARS]), tests=[{"kind": "hausman", "time": "date"}]
    )
    assert f.expected[run["id"]]["tests"][0]["terms"] == ["half", "union"]
    check(f)


def test_a_unit_that_is_no_date_in_a_row_left_out_keeps_the_others_as_written_in_a_rerun(tmp_path, wooldridge_data):
    """The column isn't dates alone, though the rows the model uses hold nothing else."""
    f = Fixture(tmp_path)
    frame = wooldridge_data("wagepan")
    day = (pd.Timestamp("2020-01-01") + pd.to_timedelta(pd.factorize(frame.nr)[0], "D")).strftime("%Y-%m-%d")
    frame = frame.assign(day=day + np.where(frame.year % 2 == 1, " 00:00", ""))
    frame.loc[0, ["day", "lwage"]] = ["n/a here", np.nan]
    thread = f.thread(
        f.dataset("w.csv", "csv", frame.to_csv(index=False).encode()), {"column": "union"}, small_sample=False
    )
    spec = panel_spec("re", CHANGING) | {"estimator": {"kind": "re", "unit": "day"}, "clusterBy": "day"}
    run = f.expected[f.run(thread, "union", spec, tests=[{"kind": "hausman", "time": "year"}])["id"]]
    assert run["result"]["panel"]["units"] == 1090
    assert "statistic" in run["tests"][0]["textbook"]
    check(f)


def test_a_date_written_two_ways_is_one_unit_and_one_cluster_to_a_rerun(tmp_path, wooldridge_data):
    """Workers known by a date, written with a midnight in every other year."""
    f = Fixture(tmp_path)
    frame = wooldridge_data("wagepan")
    day = (pd.Timestamp("2020-01-01") + pd.to_timedelta(pd.factorize(frame.nr)[0], "D")).strftime("%Y-%m-%d")
    frame = frame.assign(day=day + np.where(frame.year % 2 == 1, " 00:00", ""))
    data = f.dataset("w.csv", "csv", frame.to_csv(index=False).encode())
    thread = f.thread(data, {"column": "union"}, small_sample=False)
    clustered = {"se": "cluster", "clusterBy": "day"}
    for kind in ("fe", "re"):
        spec = panel_spec(kind, CHANGING) | {"estimator": {"kind": kind, "unit": "day"}} | clustered
        run = f.run(thread, "union", spec, tests=[{"kind": "hausman", "time": "year"}])
        assert f.expected[run["id"]]["result"]["panel"]["units"] == 545
    ols = {"outcome": "lwage", "regressors": CHANGING, "estimator": {"kind": "ols"}} | clustered
    f.run(thread, "union", ols)
    f.run(thread, "union", ols | {"estimator": {"kind": "2sls", "endogenous": "union", "instruments": ["educ"]}})
    check(f)


@pytest.mark.parametrize(
    ("sample", "controls", "instruments", "cluster"),
    [
        ("mroz", ["exper", "expersq"], [["motheduc", "fatheduc"], ["motheduc", "fatheduc", "huseduc"]], "age"),
        ("card", ["exper", "expersq", "black", "smsa", "south"], [["nearc4"], ["nearc2", "nearc4"]], "KWW"),
    ],
)
def test_every_2sls_run_reruns_with_its_first_stage_reduced_form_and_tests(
    tmp_path, sample, controls, instruments, cluster
):
    """Wooldridge Examples 15.5, 15.7 and 15.8 and CARD (P2-21), under every SE type 2SLS takes."""
    f = Fixture(tmp_path)
    thread = f.thread(f.sample(sample), {"column": "educ"}, small_sample=True)
    built = {"id": "l", "name": "decades", "kind": "rescale", "inputs": ["exper"], "params": {"factor": 0.1}}
    iv = {"outcome": "lwage", "regressors": [controls[0], "educ", *controls[1:]]}
    for se in ({"se": "HC1"}, {"se": "classical"}, {"se": "cluster", "clusterBy": cluster}):
        for own in instruments:
            spec = iv | se | {"estimator": {"kind": "2sls", "endogenous": "educ", "instruments": own}}
            smaller = f.run(thread, "educ", spec | {"regressors": ["educ"]}, terms=[built])
            against = {key: smaller[key] for key in ("spec", "pipelineHash", "recipeHash")} | {"runId": smaller["id"]}
            tests = [
                {"kind": "overid"},
                {"kind": "endogeneity"},
                {"kind": "joint", "terms": controls},
                {"kind": "linear", "combination": [{"term": "educ", "weight": 1}], "value": 0.1, "direction": "+"},
                {"kind": "nested", "against": against},
            ]
            f.run(thread, "educ", spec, terms=[built], tests=tests)
    f.run(thread, "educ", spec | {"excludeRows": [3, 10, 50]}, tests=tests[:2])
    script = check(f)
    assert "2SLS with instruments for educ: " in script and "linearmodels" not in script
    out = printed(f)
    assert "First stage: F of the instruments = " in out and "Reduced form: F of the instruments = " in out
    assert ("overid: One instrument: nothing in the data can test it." in out) == (sample == "card")
    assert "overid: No overidentification test is defined here for clustered SEs." in out
    assert "endogeneity: statistic " in out


def test_the_script_calls_an_f_of_exactly_the_rule_strong_as_the_engine_does(tmp_path, monkeypatch):
    """The rule moved to where the model's F is, since no data promise an F of exactly 10."""
    f = Fixture(tmp_path)
    thread = f.thread(f.sample("mroz"), {"column": "educ"}, small_sample=False)
    spec = {"outcome": "lwage", "regressors": ["educ"], "estimator": {"kind": "ols"}, "se": "HC1"}
    spec["estimator"] = {"kind": "2sls", "endogenous": "educ", "instruments": ["fatheduc"]}
    run = f.run(thread, "educ", spec)
    first = f.expected[run["id"]]["result"]["firstStage"]
    monkeypatch.setitem(export._CONSTANTS, "WEAK", first["f"]["stat"])
    rerun = f.rerun()[1][run["id"]]["result"]["firstStage"]
    assert (first["weak"], rerun["weak"]) == (False, False)


def test_the_script_says_why_a_2sls_f_or_test_is_missing_and_carries_on(tmp_path, wooldridge_data):
    """Three instruments that vary in the same two clusters only, four with four clusters, too few rows for the
    endogeneity test, an instrument beside a near copy of itself, and one that hardly moves the regressor."""
    f = Fixture(tmp_path)
    frame = wooldridge_data("mroz").dropna(subset=["lwage"]).reset_index(drop=True)
    noise = np.random.default_rng(8).normal(size=(2, len(frame)))
    here = frame.index % 40 < 2
    made = {"a": here * noise[0], "b": here * noise[1], "c": here * noise[0] * noise[1], "firm": frame.index % 40}
    left = noise[1] - np.polyval(np.polyfit(noise[0], noise[1], 1), noise[0])
    made |= {"four": frame.index % 4, "dead": noise[0], "still": left + 1e-11 * noise[0]}
    made["one"] = (frame.index % 40 == 3) * frame.motheduc
    whole = f.dataset("few.csv", "csv", frame.assign(**made).to_csv(index=False).encode())
    spec = {
        "outcome": "lwage",
        "regressors": ["educ"],
        "estimator": {"kind": "ols"},
        "se": "cluster",
        "clusterBy": "firm",
    }
    spec["estimator"] = {"kind": "2sls", "endogenous": "educ", "instruments": ["a", "b", "c"]}
    run = f.run(f.thread(whole, {"column": "educ"}, small_sample=False), "educ", spec)
    assert "weak" not in f.expected[run["id"]]["result"]["firstStage"]
    four = {"kind": "2sls", "endogenous": "educ", "instruments": ["motheduc", "fatheduc", "huseduc", "city"]}
    f.run(
        f.thread(whole, {"column": "educ"}, small_sample=False), "educ", spec | {"clusterBy": "four", "estimator": four}
    )
    dead = {"outcome": "lwage", "regressors": ["still"], "estimator": {"kind": "ols"}, "se": "HC1"}
    dead["estimator"] = {"kind": "2sls", "endogenous": "still", "instruments": ["dead"]}
    tested = {"kind": "linear", "combination": [{"term": "still", "weight": 1}], "value": 1}
    f.run(f.thread(whole, {"column": "still"}, small_sample=False), "still", dead, tests=[tested])
    alone = spec | {"estimator": spec["estimator"] | {"instruments": ["one"]}}
    run = f.run(f.thread(whole, {"column": "educ"}, small_sample=False), "educ", alone)
    assert "one cluster alone" in f.expected[run["id"]]["result"]["coefs"][1]["unavailable"]
    rows = f.dataset("rows.csv", "csv", wooldridge_data("mroz").iloc[20:24].to_csv(index=False).encode())
    spec = {"outcome": "lwage", "regressors": ["educ", "exper"], "estimator": {"kind": "ols"}, "se": "classical"}
    spec["estimator"] = {"kind": "2sls", "endogenous": "educ", "instruments": ["motheduc"]}
    f.run(f.thread(rows, {"column": "educ"}, small_sample=True), "educ", spec, tests=[{"kind": "endogeneity"}])
    twin = frame.assign(twin=frame.motheduc + 1e-9 * noise[0])
    twins = f.dataset("twins.csv", "csv", twin.to_csv(index=False).encode())
    spec = spec | {"estimator": {"kind": "2sls", "endogenous": "educ", "instruments": ["motheduc", "twin"]}}
    f.run(f.thread(twins, {"column": "educ"}, small_sample=True), "educ", spec, tests=[{"kind": "overid"}])
    check(f)
    out = printed(f)
    assert "overid: The outcome or the instruments vary too little to test whether the instruments agree" in out
    assert "as when one instrument is almost an exact combination of others, or the instruments hardly move" in out
    assert "First stage: Clustered SEs can only test fewer terms together than there are clusters. Here" in out
    assert "const, still: There is no HC1 SE, because " in out
    assert "or the instruments hardly move the regressor they are for." in out
    assert "linear: There is no HC1 SE, because " in out
    assert "First stage: These terms vary in too few of the clusters for clustered SEs to test them, as when" in out
    assert "endogeneity: This test adds the first stage's residual to the equation" in out


def test_units_the_file_writes_in_other_ways_stay_apart_and_rerun(tmp_path, wooldridge_data):
    """Workers known by whole numbers too long for a double, past an int64's too, by dates, and with one of them a code
    that Clean marks missing give the numbers of the same workers counted from 0."""
    frame = unbalanced(wooldridge_data("wagepan"))[["nr", "year", "lwage", *CHANGING]]
    frame = frame[frame.nr.isin(frame.nr.unique()[:80])]
    count = pd.Series(pd.factorize(frame.nr)[0], frame.index)
    days = pd.Timestamp("2020-01-01") + pd.to_timedelta(count, "D")
    written = {
        "long": 2**53 + count,
        "longer": (10**20 + count.astype(object)).astype(str),
        "date": days.dt.strftime("%Y-%m-%d"),
        "code": count.where(count > 0, -99),
    }
    f = Fixture(tmp_path)
    data = f.dataset("units.csv", "csv", frame.assign(count=count, **written).to_csv(index=False).encode())
    thread = f.thread(data, {"column": "union"}, small_sample=False)
    clean = [{"id": "c", "enabled": True, "kind": "markMissing", "params": {"columns": ["code"], "values": [-99]}}]
    clean += [{"id": "m", "enabled": True, "kind": "dropMissing", "params": {"columns": ["code"]}}]
    for kind in ("fe", "re"):
        tests = [{"kind": "hausman", "time": "year"}]
        for steps, units in (([], ["count", "long", "longer", "date"]), (clean, ["count", "code"])):
            runs = []
            for unit in units:
                spec = panel_spec(kind, CHANGING) | {"estimator": {"kind": kind, "unit": unit}, "clusterBy": unit}
                runs.append(f.expected[f.run(thread, "union", spec, clean=steps, tests=tests)["id"]])
            for run in runs[1:]:
                assert run["result"]["panel"]["units"] == 80 - len(steps) // 2
                same(run["result"]["coefs"], runs[0]["result"]["coefs"])
                assert run["tests"][0]["statistic"] == pytest.approx(runs[0]["tests"][0]["statistic"], rel=1e-8)
    check(f)


def test_a_textbook_hausman_statistic_that_cannot_be_computed_reruns_as_such(tmp_path, wooldridge_data):
    f = Fixture(tmp_path)
    frame = wooldridge_data("wagepan")
    data = f.dataset("few.csv", "csv", frame[frame.nr.isin(frame.nr.unique()[280:300])].to_csv(index=False).encode())
    thread = f.thread(data, {"column": "union"}, small_sample=True)
    run = f.run(thread, "union", panel_spec("re", CHANGING), tests=[{"kind": "hausman", "time": "year"}])
    assert set(f.expected[run["id"]]["tests"][0]["textbook"]) == {"unavailable"}
    check(f)
    assert "hausman, textbook: The textbook statistic can't be computed here" in printed(f)


def test_a_rerun_textbook_hausman_test_compares_the_two_on_the_same_rows(tmp_path, wooldridge_data):
    """Fixed effects leaves educ out, but not the rows that miss it."""
    f = Fixture(tmp_path)
    frame = wooldridge_data("wagepan")
    frame = frame.assign(educ=frame.educ.where(frame.nr % 3 != 0))
    data = f.dataset("w.csv", "csv", frame.to_csv(index=False).encode())
    thread = f.thread(data, {"column": "union"}, small_sample=False)
    f.run(thread, "union", panel_spec("re", ["educ", *CHANGING]), tests=[{"kind": "hausman", "time": "year"}])
    check(f)


@pytest.mark.parametrize("balanced", [True, False], ids=["balanced", "unbalanced"])
def test_panel_models_beside_a_calendar_years_powers_rerun(tmp_path, balanced):
    f = Fixture(tmp_path)
    data = f.dataset("years.csv", "csv", trended(balanced).to_csv(index=False).encode())
    thread = f.thread(data, {"column": "x"}, small_sample=False)
    for kind in ("fe", "re"):
        spec = panel_spec(kind, ["x", "year", "year2", "year3"]) | {"outcome": "y"}
        f.run(thread, "x", spec, tests=[{"kind": "hausman", "time": "year"}])
    check(f)


def test_the_script_keeps_a_calendar_years_fourth_power_over_any_number_of_rows(tmp_path):
    """The powers are near copies, so the two agree to less than check asks for."""
    f = Fixture(tmp_path)
    data = f.dataset("years.csv", "csv", trended(balanced=False).to_csv(index=False).encode())
    thread = f.thread(data, {"column": "x"}, small_sample=False)
    spec = panel_spec("re", ["x", "year", "year2", "year3", "year4"]) | {"outcome": "y4"}
    run = f.run(thread, "x", spec)["id"]
    script = f.rerun()[1][run]["result"]
    assert script["panel"]["unitShare"] == pytest.approx(f.expected[run]["result"]["panel"]["unitShare"], rel=1e-6)


def test_a_column_named_like_a_unit_average_reruns_its_hausman_test(tmp_path, wooldridge_data):
    f = Fixture(tmp_path)
    frame = wooldridge_data("wagepan").rename(columns={"hours": "union average"})
    data = f.dataset("w.csv", "csv", frame.to_csv(index=False).encode())
    thread = f.thread(data, {"column": "union"}, small_sample=False)
    run = f.run(thread, "union", panel_spec("re", ["union", "union average"]), tests=[{"kind": "hausman"}])
    assert f.rerun()[1][run["id"]]["tests"][0].get("terms") == ["union", "union average"]
    check(f)


def test_the_script_says_why_a_hausman_test_has_nothing_to_compare_and_carries_on(tmp_path):
    f = Fixture(tmp_path)
    thread = f.thread(f.sample("wagepan"), {"column": "educ"}, small_sample=False)
    tests = [{"kind": "hausman", "time": "year"}, {"kind": "joint", "terms": ["educ", "black"]}]
    f.run(thread, "educ", panel_spec("re", ["educ", "black", *YEARS]), tests=tests)
    check(f)
    out = printed(f)
    assert "hausman: The fixed and random effects estimates have nothing to compare: " in out
    assert "joint: statistic " in out


def test_the_script_says_why_the_units_cannot_give_a_hausman_test(tmp_path, wooldridge_data):
    """The engine's reason for three workers under three coefficients, for six under six slopes, for a dummy that only
    one worker's rows identify and for one that the others' rows hardly do; an answer for seven under six slopes, for
    nine and for a dummy that never changes. Six regions are called groups."""
    f = Fixture(tmp_path)
    frame = wooldridge_data("wagepan")
    first, treated = frame.nr.unique(), ((frame.nr == 45) & (frame.year >= 1984)) * 1
    hardly = treated + 1e-7 * np.random.default_rng(1).normal(size=len(frame)) * (frame.nr != 45)
    frame = frame.assign(treated=treated, hardly=hardly, worker=(frame.nr == 45) * 1, region=frame.nr * 7919 % 6)
    everyone, three, six, seven, nine = (
        f.dataset(f"{count}.csv", "csv", frame[frame.nr.isin(first[:count])].to_csv(index=False).encode())
        for count in (len(first), 3, 6, 7, 9)
    )
    few = "These terms vary in too few of the clusters for clustered SEs to test them, as when a dummy is 1 for one"
    cases = [
        ("fe", three, ["expersq", "hours"], "Random effects needs more units than coefficients to tell the units' own"),
        ("re", six, ["union", "hours", "expersq"], "The Hausman test adds 3 unit averages to the model, which makes 6"),
        ("re", everyone, ["treated", "union"], few),
        ("re", everyone, ["hardly", "union"], few),
        ("re", seven, ["union", "hours", "expersq"], "statistic "),
        ("re", nine, ["union", "hours", "expersq"], "statistic "),
        ("re", everyone, ["worker", "union"], "statistic "),
    ]
    for kind, data, regressors, _ in cases:
        thread = f.thread(data, {"column": regressors[0]}, small_sample=False)
        spec = panel_spec(kind, regressors, "classical")
        f.run(thread, regressors[0], spec, tests=[{"kind": "hausman", "time": "year"}])
    spec = panel_spec("re", ["union", "hours", "expersq"]) | {"clusterBy": "region"}
    thread = f.thread(everyone, {"column": "union"}, small_sample=False)
    f.run(thread, "union", spec, tests=[{"kind": "hausman", "time": "year"}])
    check(f)
    *said, above = [line for line in printed(f).splitlines() if line.startswith("hausman: ")]
    for line, (*_, start) in zip(said, cases, strict=True):
        assert line.startswith(f"hausman: {start}"), line
    assert above.endswith("SEs clustered by region need more groups than that: region has 6 here.")


def test_a_hausman_test_that_adds_one_average_says_so(tmp_path):
    f = Fixture(tmp_path)
    frame = far_units(1).assign(half=lambda rows: rows.nr % 2)
    thread = f.thread(
        f.dataset("x.csv", "csv", frame.to_csv(index=False).encode()), {"column": "x"}, small_sample=False
    )
    f.run(thread, "x", panel_spec("fe", ["x"], "cluster") | {"clusterBy": "half"}, tests=[{"kind": "hausman"}])
    (test,) = f.rerun()[1]["run-0"]["tests"]
    assert test == f.expected["run-0"]["tests"][0]
    assert test["unavailable"].startswith("The Hausman test adds 1 unit average to the model, which makes 2 slopes,")


def test_a_rerun_hausman_test_is_refused_where_the_app_cannot_estimate_random_effects(tmp_path):
    """The engine's own words, where fixed effects alone can be estimated: a lone row far out, two units,
    and regressors that only the changes within a unit tell apart."""
    for name, frame, start, end in (
        ("lone", lone_row(), "Without row 121 random effects can't identify x, so", "filter the row out."),
        ("two", two_units(), "Random effects needs more units than coefficients", "nr has 2 here."),
        ("collinear", far_units(1e15), "Perfectly collinear: x and z.", ""),
    ):
        f = Fixture(tmp_path / name)
        data = f.dataset("x.csv", "csv", frame.to_csv(index=False).encode())
        thread = f.thread(data, {"column": "x"}, small_sample=False)
        regressors = ["x", "z"] if "z" in frame else ["x"]
        f.run(thread, "x", panel_spec("fe", regressors, "classical"), tests=[{"kind": "hausman"}])
        (test,) = f.rerun()[1]["run-0"]["tests"]
        assert test == f.expected["run-0"]["tests"][0]
        assert test["unavailable"].startswith(start) and test["unavailable"].endswith(end)


def test_the_script_prints_the_textbook_hausman_test_beside_the_robust_one(tmp_path):
    f = Fixture(tmp_path)
    thread = f.thread(f.sample("wagepan"), {"column": "union"}, small_sample=False)
    f.run(thread, "union", panel_spec("re", EXAMPLE_144), tests=[{"kind": "hausman", "time": "year"}])
    check(f)
    out = printed(f)
    assert "hausman: statistic 9.955, p = " in out and "hausman, textbook: chi-squared 28.12, p = " in out


def test_the_script_says_why_a_clustered_f_the_units_cannot_give_is_missing_too(tmp_path, wooldridge_data):
    """Three dummies that are 1 for two workers only: every model runs without its overall F, and their joint test has
    the engine's reason in its place, on every estimator."""
    f = Fixture(tmp_path)
    frame = wooldridge_data("wagepan")
    treated = frame.nr.isin(frame.nr.unique()[:2])
    events = {f"event{y}": (treated & (frame[f"d{y}"] == 1)) * 1 for y in (83, 84, 85)}
    # The same three effects with the two workers as the base group: the year dummies beside everyone else's.
    others = {f"other{y}": (~treated & (frame[f"d{y}"] == 1)) * 1 for y in (83, 84, 85)}
    data = f.dataset("events.csv", "csv", frame.assign(**events, **others).to_csv(index=False).encode())
    thread = f.thread(data, {"column": "union"}, small_sample=False)
    dummies = ["d83", "d84", "d85"]
    for kind in ("ols", "fe", "re"):
        for effects, tested in (([*events], [*events]), ([*dummies, *others], dummies)):
            spec = panel_spec(kind, ["union", "expersq", *effects])
            spec["estimator"] = {"kind": "ols"} if kind == "ols" else spec["estimator"]
            tests = [{"kind": "joint", "terms": tested}, {"kind": "joint", "terms": ["union", tested[0]]}]
            run = f.run(thread, "union", spec, tests=tests)
            assert f.expected[run["id"]]["result"]["f"]["kind"] == "too-few-clusters"
    check(f)
    lines = printed(f).splitlines()
    few = "vary in too few of the clusters for"
    assert sum(line.startswith("There is no overall F under clustered SEs: some regressors") for line in lines) == 6
    assert sum(line.startswith(f"joint: These terms {few} clustered SEs to test them") for line in lines) == 6
    assert sum(line.startswith("joint: statistic ") for line in lines) == 6


def test_the_script_says_why_one_cluster_gives_a_term_no_se_and_carries_on(tmp_path, wooldridge_data):
    """A dummy that is 1 in some of one worker's years: every estimator keeps its estimate, and the reason stands for
    its SE and for the tests that rest on it."""
    f = Fixture(tmp_path)
    frame = wooldridge_data("wagepan")
    frame = frame.assign(treated=((frame.nr == 45) & (frame.year >= 1984)) * 1)
    data = f.dataset("treated.csv", "csv", frame.to_csv(index=False).encode())
    tests = [
        {"kind": "linear", "combination": [{"term": "treated", "weight": 1}], "value": 0},
        {"kind": "joint", "terms": ["treated", "union"]},
        {"kind": "joint", "terms": ["expersq", "union"]},
    ]
    for kind in ("ols", "fe", "re"):
        spec = panel_spec(kind, ["treated", "union", "expersq"])
        spec["estimator"] = {"kind": "ols"} if kind == "ols" else spec["estimator"]
        thread = f.thread(data, {"column": "treated"}, small_sample=False)
        run = f.run(thread, "treated", spec, tests=tests)
        result = f.expected[run["id"]]["result"]
        coefs = {coef["term"]: coef for coef in result["coefs"]}
        assert [term for term, coef in coefs.items() if "unavailable" in coef] == ["treated"]
    # hours' own SE can be given, and that of its effect at the average of treated can't.
    both = {"id": "th", "name": "both", "kind": "interaction", "inputs": ["treated", "hours"], "params": {}}
    thread = f.thread(data, {"column": "hours"}, small_sample=False)
    held = f.run(thread, "hours", panel_spec("re", ["hours", "both", "treated"]), terms=[both])
    coefs = {coef["term"]: coef for coef in f.expected[held["id"]]["result"]["coefs"]}
    assert "se" in coefs["hours"] and "unavailable" in f.expected[held["id"]]["result"]["mde"]
    check(f)
    lines, one = printed(f).splitlines(), "There is no clustered SE, because the rows of one cluster alone identify"
    assert sum(line.startswith(f"treated: {one}") for line in lines) == 3
    assert sum(line.startswith(f"linear: {one}") for line in lines) == 3
    assert sum(line.startswith("joint: These terms vary in too few of the clusters") for line in lines) == 3
    assert sum(line.startswith("joint: statistic ") for line in lines) == 3


def test_the_script_gives_the_joint_f_of_regressors_of_very_different_scale(tmp_path):
    f = Fixture(tmp_path)
    rng = np.random.default_rng(1)
    salary = rng.normal(60_000, 15_000, 500).round()
    frame = pd.DataFrame(
        {
            "salary": salary,
            "salarysq": salary**2,
            "manager": rng.integers(0, 2, 500),
            "score": (salary / 100_000 + rng.normal(size=500)).round(4),
            "firm": np.repeat(np.arange(50), 10),
        }
    )
    data = f.dataset("salaries.csv", "csv", frame.to_csv(index=False).encode())
    thread = f.thread(data, {"column": "manager"}, small_sample=False)
    joint = {"kind": "joint", "terms": ["salarysq", "manager"]}
    # A value that isn't zero, so the script moves it to the basis the test is made on too.
    valued = [([("salary", 1), ("manager", -1)], 0.1), ([("manager", 1)], 0.2)]
    restrictions = [
        {"combination": [{"term": term, "weight": weight} for term, weight in parts], "value": value}
        for parts, value in valued
    ]
    spec = {"outcome": "score", "regressors": ["salary", "salarysq", "manager"], "estimator": {"kind": "ols"}}
    for se in ({"se": "classical"}, {"se": "HC1"}, {"se": "cluster", "clusterBy": "firm"}):
        f.run(thread, "manager", spec | se, tests=[joint, {"kind": "restrictions", "restrictions": restrictions}])
    check(f)


@pytest.mark.parametrize("small_sample", [False, True])
def test_the_script_says_why_an_f_is_missing_and_carries_on(tmp_path, small_sample):
    """No one is a union member in two of four regions, so robust SEs can't test the regions together."""
    f = Fixture(tmp_path)
    rng = np.random.default_rng(3)
    region = np.repeat(np.arange(4), 75)
    frame = pd.DataFrame({name: (region == i) * 1 for i, name in enumerate(["base", "south", "east", "west"])})
    frame["member"] = np.where(region % 3 == 0, rng.random(300) < 0.4, False) * 1
    frame["firm"] = np.arange(300) // 5
    data = f.dataset("regions.csv", "csv", frame.to_csv(index=False).encode())
    thread = f.thread(data, {"column": "west"}, small_sample=small_sample)
    regions = ["south", "east", "west"]
    fine = {"kind": "joint", "terms": ["south", "west"]}
    # The data can't give the first two; the script prints why and carries on to the third.
    tests = [{"kind": "joint", "terms": regions}, {"kind": "reset"}, fine]
    for se in ({"se": "classical"}, {"se": "cluster", "clusterBy": "firm"}, {"se": "HC1"}):
        model = {"outcome": "member", "regressors": regions, "estimator": {"kind": "ols"}, **se}
        f.run(thread, "west", model, tests=tests)
    check(f)
    lines = printed(f).splitlines()
    for se in ("clustered", "HC1"):
        assert sum(line.startswith(f"There is no overall F under {se} SEs: ") for line in lines) == 1
    assert sum(line.startswith("There is no overall F under HC3 SEs: ") for line in lines) == small_sample
    assert sum(", F = " in line for line in lines) == 1
    missing = [line for line in lines if line.startswith("joint: These terms or the outcome vary too little for ")]
    assert len(missing) == 2 + small_sample
    assert sum(line.startswith("reset: RESET adds the square and cube of the fitted values") for line in lines) == 3
    assert sum(line.startswith("joint: statistic ") for line in lines) == 4 - small_sample


@pytest.mark.parametrize("small_sample", [False, True])
def test_the_script_says_why_a_coefficient_has_no_se_and_carries_on(tmp_path, small_sample):
    """No one is a union member in the base region and the south, so robust and clustered SEs of both are zero."""
    f = Fixture(tmp_path)
    region = np.repeat(np.arange(4), 75)
    frame = pd.DataFrame({name: (region == i) * 1 for i, name in enumerate(["base", "south", "east", "west"])})
    frame["member"] = np.where(region > 1, np.random.default_rng(3).random(300) < 0.4, False) * 1
    frame["firm"] = np.arange(300) // 5
    data = f.dataset("regions.csv", "csv", frame.to_csv(index=False).encode())
    thread = f.thread(data, {"column": "south"}, small_sample=small_sample)
    south, west = ({"kind": "linear", "combination": [{"term": t, "weight": 1}], "value": 0} for t in ("south", "west"))
    model = {"outcome": "member", "regressors": ["south", "east", "west"], "estimator": {"kind": "ols"}}
    for se in ({"se": "classical"}, {"se": "HC1"}, {"se": "cluster", "clusterBy": "firm"}):
        f.run(thread, "south", model | se, tests=[south, west])
    check(f)
    classical, robust, clustered = printed(f).split("\nRun ")[1:]
    # A classical model lacks only the HC3 column a small-sample estimand shows.
    assert ("const, south: There is no HC3 SE, because" in classical) == small_sample
    assert "const, south: There is no HC1 SE, because the outcome doesn't vary in the rows that decide" in robust
    assert ("const, south: There is no HC3 SE, because" in robust) == small_sample
    assert "const, south: There is no clustered SE, because the outcome doesn't vary between the clusters" in clustered
    for text, runs in ((robust, "HC1"), (clustered, "clustered")):
        assert f"linear: There is no {runs} SE, because" in text and "linear: statistic " in text
        assert "nan" not in text.lower().replace("unavailable", "")
        [row] = [line.split() for line in text.splitlines() if line.startswith("south ")]
        assert row == ["south", "0"]  # the SE, t and p left empty
    [row] = [line.split() for line in classical.splitlines() if line.startswith("south ")]
    assert (row[1], row[3], row[4]) == ("0", "0", "1")  # a sound SE's t of 0 and p of 1


def test_the_script_says_why_a_test_the_app_refuses_is_missing_and_carries_on(tmp_path):
    """Restrictions that repeat or cancel, a weight too close to zero, and a value whose F no number holds. Residuals
    whose fourth powers none does refuse nothing."""
    f = Fixture(tmp_path)
    a, b, errors = np.random.default_rng(1).normal(size=(3, 80))
    frame = pd.DataFrame({"a": a, "b": b, "y": a + b + errors, "huge": (a + errors) * 1e90})
    data = f.dataset("far.csv", "csv", frame.to_csv(index=False).encode())
    thread = f.thread(data, {"column": "a"}, small_sample=True)

    def equals(value: float, *weights: tuple[str, float]) -> dict:
        return {"combination": [{"term": term, "weight": weight} for term, weight in weights], "value": value}

    tests = [
        {"kind": "restrictions", "restrictions": [equals(0, ("a", 0.1)), equals(0, ("a", 0.3))]},
        # Seven times the first is the second as typed, but not in doubles.
        {
            "kind": "restrictions",
            "restrictions": [equals(0, ("a", 2.3), ("b", 2.7)), equals(0, ("a", 16.1), ("b", 18.9))],
        },
        {"kind": "restrictions", "restrictions": [equals(0, ("a", 1e-320))]},
        {"kind": "restrictions", "restrictions": [equals(1e200, ("a", 1e-200))]},
        {"kind": "joint", "terms": ["a", "a"]},
        {"kind": "linear", **equals(0, ("a", 1), ("a", -1))},
        {"kind": "restrictions", "restrictions": [equals(1e200, ("a", 1)), equals(0, ("b", 1))]},
        # Only the classical F beside it passes the largest number a double holds.
        {"kind": "restrictions", "restrictions": [equals(1.85e153, ("a", 1))]},
        {"kind": "joint", "terms": ["a", "b"]},
    ]
    f.run(
        thread, "a", {"outcome": "y", "regressors": ["a", "b"], "estimator": {"kind": "ols"}, "se": "HC1"}, tests=tests
    )
    f.run(
        thread,
        "a",
        {"outcome": "huge", "regressors": ["a", "b"], "estimator": {"kind": "ols"}, "se": "HC1"},
        tests=DIAGNOSTICS,
    )
    check(f)
    first, second = printed(f).split("\nRun ")[1:]
    assert first.count(": These restrictions can't be tested together: one repeats or contradicts another") == 4
    assert (
        first.count(
            "restrictions: The answer holds a number too large, too close to zero or undefined to state. Rescale"
        )
        == 3
    )
    assert (
        first.count("restrictions: A weight or value here has more than 15 significant digits, or lies too close") == 1
    )
    assert first.count("joint: statistic ") == 1
    assert "jarqueBera: statistic " in second
    assert not re.search(r"\b(nan|inf)\b", first + second)


def synthetic(rows: int = 230) -> pd.DataFrame:
    rng = np.random.default_rng(7)
    frame = pd.DataFrame(
        {
            "age": rng.integers(16, 66, rows),
            "tenure": rng.integers(0, 30, rows).astype(float),
            "hours": rng.normal(30, 15, rows).round(1),
            "score": np.where(rng.random(rows) < 0.08, -99, rng.normal(50, 10, rows).round(2)),
            "sales": np.where(rng.random(rows) < 0.05, "n/a", rng.normal(100, 20, rows).round(3).astype(str)),
            "region": rng.choice(["north", "south", "east", "west", ""], rows, p=[0.3, 0.25, 0.2, 0.2, 0.05]),
            "union": rng.random(rows) < 0.3,
            "firm": rng.integers(0, 15, rows),
        }
    )
    wage = np.exp(1 + 0.02 * frame.age + 0.03 * frame.tenure + 0.2 * frame.union + rng.normal(0, 0.4, rows))
    frame.insert(0, "wage", wage.round(4))
    return pd.concat([frame, frame.iloc[:6]], ignore_index=True)


CLEAN = [
    {"id": "c1", "enabled": True, "kind": "markMissing", "params": {"columns": ["score"], "values": [-99]}},
    {"id": "c2", "enabled": True, "kind": "markMissing", "params": {"columns": ["sales"], "values": ["n/a"]}},
    {"id": "c3", "enabled": True, "kind": "dropMissing", "params": {"columns": ["score"]}},
    {"id": "c4", "enabled": True, "kind": "filter", "params": {"column": "age", "op": ">=", "value": 18}},
    {"id": "c5", "enabled": False, "kind": "filter", "params": {"column": "age", "op": "<", "value": 30}},
    {"id": "c6", "enabled": True, "kind": "filter", "params": {"column": "region", "op": "!=", "value": "east"}},
    {"id": "c7", "enabled": True, "kind": "dropDuplicates", "params": {}},
    {"id": "c8", "enabled": True, "kind": "rename", "params": {"from": "tenure", "to": "years"}},
]
TERMS = [
    {"id": "lw", "name": "lwage", "kind": "log", "inputs": ["wage"], "params": {"dropNonPositive": False}},
    {"id": "lh", "name": "lhours", "kind": "log", "inputs": ["hours"], "params": {"dropNonPositive": True}},
    {"id": "a2", "name": "age2", "kind": "power", "inputs": ["age"], "params": {"power": 2}},
    {"id": "a3", "name": "age3", "kind": "power", "inputs": ["age"], "params": {"power": 3}},
    {"id": "ux", "name": "union_years", "kind": "interaction", "inputs": ["union", "years"], "params": {}},
    {"id": "sk", "name": "sales_k", "kind": "rescale", "inputs": ["sales"], "params": {"factor": 0.001}},
    {
        "id": "rg",
        "name": "region",
        "kind": "dummies",
        "inputs": ["region"],
        "params": {
            "dummies": [
                {"id": "s", "name": "south", "values": ["south"]},
                {"id": "w", "name": "west", "values": ["west"]},
            ],
            "base": ["north"],
        },
    },
]
MODEL = ["years", "union", "union_years", "age", "age2", "age3", "lhours", "score", "sales_k", "south", "west"]


def test_every_clean_block_recipe_se_type_and_test_reruns_in_a_small_sample_estimand(tmp_path):
    f = Fixture(tmp_path)
    csv = synthetic().to_csv(index=False).encode()
    data = f.dataset("synthetic.csv", "csv", csv)
    thread = f.thread(data, {"column": "tenure"}, small_sample=True)
    model = {"outcome": "lwage", "regressors": MODEL, "estimator": {"kind": "ols"}}
    smaller = f.run(
        thread,
        "years",
        model | {"regressors": MODEL[:6], "estimator": {"kind": "ols"}, "se": "HC1"},
        clean=CLEAN,
        terms=TERMS,
    )
    against = {key: smaller[key] for key in ("spec", "pipelineHash", "recipeHash")} | {"runId": smaller["id"]}
    tests = [
        *DIAGNOSTICS,
        {"kind": "joint", "terms": ["age2", "age3"]},
        {"kind": "linear", "combination": [{"term": "years", "weight": 1}], "value": 0, "direction": "+"},
        {
            "kind": "restrictions",
            "restrictions": [
                {"combination": [{"term": "south", "weight": 1}, {"term": "west", "weight": -1}], "value": 0}
            ],
        },
        {"kind": "nested", "against": against},
    ]
    for se in ("classical", "HC0", "HC1", "HC2", "HC3"):
        f.run(thread, "years", model | {"se": se}, clean=CLEAN, terms=TERMS, tests=tests, note="all\nterms")
    f.run(thread, "years", model | {"se": "cluster", "clusterBy": "firm"}, clean=CLEAN, terms=TERMS, tests=tests)
    f.run(thread, "years", model | {"se": "HC1", "excludeRows": [3, 10, 50]}, clean=CLEAN, terms=TERMS, tests=tests)
    # A run on the dataset's earlier pipeline: its own snapshot, not the latest one.
    f.run(
        thread,
        "tenure",
        {"outcome": "lwage", "regressors": ["tenure", "age"], "estimator": {"kind": "ols"}, "se": "HC1"},
        clean=CLEAN[:4],
        terms=TERMS[:1],
    )
    script = check(f)
    assert "Fixture project" in script and "Does it matter? Really?" in script


def evil(text: str) -> str:
    return text + PAYLOAD


def test_text_from_the_project_reaches_the_script_only_as_a_literal_or_a_comment(tmp_path):
    """Every name, value, label and note the project holds carries quotes, a backslash, a newline, a # and code."""
    f = Fixture(tmp_path, tag=PAYLOAD)
    f.project["name"] = f"coding: utf-7 x {PAYLOAD}"
    frame = synthetic().rename(columns=evil)
    frame[evil("region")] = frame[evil("region")].map(lambda value: value and evil(value))
    frame[evil("sales")] = frame[evil("sales")].replace("n/a", evil("n/a"))
    # The app stores no file name with a backslash (safeName in main), and the script refuses one.
    data = f.dataset(evil("synthetic").replace("\\", "") + ".csv", "csv", frame.to_csv(index=False).encode())
    clean = [
        {"id": f"c{i}", "enabled": True, "kind": kind, "params": params}
        for i, (kind, params) in enumerate(
            [
                ("markMissing", {"columns": [evil("score")], "values": [-99]}),
                ("markMissing", {"columns": [evil("sales")], "values": [evil("n/a")]}),
                ("dropMissing", {"columns": [evil("score")]}),
                ("filter", {"column": evil("region"), "op": "!=", "value": evil("east")}),
                ("rename", {"from": evil("tenure"), "to": evil("years")}),
            ]
        )
    ]
    terms = [
        {
            "id": "lw",
            "name": evil("lwage"),
            "kind": "log",
            "inputs": [evil("wage")],
            "params": {"dropNonPositive": True},
        },
        {"id": "a2", "name": evil("age2"), "kind": "power", "inputs": [evil("age")], "params": {"power": 2}},
        {"id": "ux", "name": evil("uy"), "kind": "interaction", "inputs": [evil("union"), evil("years")], "params": {}},
        {"id": "sk", "name": evil("sk"), "kind": "rescale", "inputs": [evil("sales")], "params": {"factor": 0.001}},
        {
            "id": "rg",
            "name": evil("region"),
            "kind": "dummies",
            "inputs": [evil("region")],
            "params": {
                "dummies": [{"id": "s", "name": evil("south"), "values": [evil("south")]}],
                "base": [evil("north")],
            },
        },
    ]
    model = [evil(name) for name in ("years", "union", "uy", "age", "age2", "score", "sk", "south")]
    thread = f.thread(data, {"column": evil("tenure")}, small_sample=False)
    spec = {"outcome": evil("lwage"), "regressors": model[:4], "estimator": {"kind": "ols"}, "se": "HC1"}
    smaller = f.run(thread, evil("years"), spec, clean=clean, terms=terms)
    against = {key: smaller[key] for key in ("spec", "pipelineHash", "recipeHash")} | {"runId": smaller["id"]}
    tests = [
        {"kind": "joint", "terms": model[4:6]},
        {"kind": "linear", "combination": [{"term": model[0], "weight": 1}], "value": 0, "direction": "+"},
        {"kind": "nested", "against": against},
    ]
    for se in ("classical", "cluster"):
        cluster = {"clusterBy": evil("firm")} if se == "cluster" else {}
        spec = {"outcome": evil("lwage"), "regressors": model, "estimator": {"kind": "ols"}, "se": se, **cluster}
        f.run(thread, evil("years"), spec, clean=clean, terms=terms, tests=tests, note=evil("note"))
    script = check(f)
    assert script.startswith("# -*- coding: utf-8 -*-\n")


def test_dta_and_xlsx_datasets_load_as_the_engine_reads_them(tmp_path):
    f = Fixture(tmp_path)
    frame = synthetic(120)[["wage", "age", "tenure", "union", "region"]].assign(union=lambda d: d.union.astype(int))
    for name, fmt, data in [
        ("synthetic.dta", "dta", dta(frame, {"age": "Age in years"})),
        ("synthetic.xlsx", "xlsx", xlsx([list(frame.columns), *frame.astype(object).values.tolist()])),
    ]:
        thread = f.thread(f.dataset(name, fmt, data), {"term": "rg", "dummy": "s"}, small_sample=False)
        f.run(
            thread,
            "south",
            {"outcome": "wage", "regressors": ["age", "union", "south"], "estimator": {"kind": "ols"}, "se": "HC1"},
            terms=TERMS[-1:],
        )
    assert re.search(r"^#     pip install .* python-calamine==\d", check(f), re.M)


def test_a_file_and_clean_blocks_that_need_care_rerun_as_the_engine_reads_them(tmp_path):
    f = Fixture(tmp_path)
    rows = ["id;day;wage;self;union;ratio"]
    for i in range(80):
        wage = "NA" if i % 9 == 0 else str(5 + (i * 7) % 11 + i / 10)
        union = "NA" if i % 11 == 0 else str(i % 2 == 0).upper()
        day = f"20{10 + i % 9}-0{1 + i % 8}-15"
        ratio = "inf" if i % 13 == 0 else i % 5
        rows.append(f"{9007199254740993 + i};{day};{wage};{(i * 3) % 7};{union};{ratio}")
    data = f.dataset("careful.csv", "csv", "\n".join(rows).encode("utf-16"))
    clean = [
        {"id": f"c{i}", "enabled": True, "kind": kind, "params": params}
        for i, (kind, params) in enumerate(
            [
                ("markMissing", {"columns": ["wage", "union"], "values": ["NA"]}),
                ("markMissing", {"columns": ["ratio"], "values": ["inf"]}),
                ("markMissing", {"columns": ["self"], "values": [6]}),
                ("filter", {"column": "day", "op": ">=", "value": "2011-01-01"}),
                ("filter", {"column": "id", "op": "!=", "value": "9007199254740996"}),
            ]
        )
    ]
    thread = f.thread(data, {"column": "union"}, small_sample=False)
    model = {"outcome": "wage", "regressors": ["union", "self", "ratio"], "estimator": {"kind": "ols"}, "se": "HC1"}
    f.run(thread, "union", model, clean=clean)
    member = {"dummies": [{"id": "m", "name": "member", "values": ["TRUE"]}], "base": ["FALSE"]}
    terms = [{"id": "u", "name": "member", "kind": "dummies", "inputs": ["union"], "params": member}]
    thread = f.thread(data, {"term": "u", "dummy": "m"}, small_sample=False)
    f.run(thread, "member", model | {"regressors": ["member", "self"]}, clean=clean, terms=terms)
    check(f)


WORST = [
    ["code", None, "pay", "long", "pay", "y"],
    ["Code", "Region", "Pay", "Long", "Share", "Outcome"],
    *(
        [
            f"{i % 7:03d}",
            "north" if i % 2 else "south",
            f"-${i},200" if i % 5 else "0",
            str(2**53 + i),
            f"{i}%",
            i * i % 11,
        ]
        for i in range(30)
    ),
    ["007", "north", "$1,234", None, "45%", 3],
]


@pytest.mark.parametrize("fmt", ["csv", "xlsx"])
def test_a_file_whose_reading_takes_every_rule_reruns_as_the_engine_reads_it(tmp_path, fmt):
    f = Fixture(tmp_path)
    if fmt == "csv":
        text = io.StringIO()
        csv.writer(text).writerows([["" if cell is None else cell for cell in row] for row in WORST])
        data = text.getvalue().encode()
    else:
        data = xlsx(WORST)
    dataset = f.dataset(f"worst.{fmt}", fmt, data, 3)
    meta = f.project["datasets"][0]["meta"]
    assert [c["name"] for c in meta["columns"]] == ["Code", "Region", "Pay", "Long", "Share", "Outcome"]
    styles = [
        (["Pay"], ".", ",", True, False),
        (["Share"], ".", None, False, True),
        (["Code"], ".", None, False, False),
    ]
    clean = [
        {
            "id": f"n{i}",
            "enabled": True,
            "kind": "readNumber",
            "params": dict(zip(("columns", "decimal", "thousands", "currency", "percent"), style, strict=True)),
        }
        for i, style in enumerate(styles)
    ]
    thread = f.thread(dataset, {"column": "Pay"}, small_sample=False)
    kept = {"id": "k", "enabled": True, "kind": "filter", "params": {"column": "Long", "op": "!=", "value": str(2**53)}}
    f.run(
        thread,
        "Pay",
        {"outcome": "Outcome", "regressors": ["Pay", "Share", "Code"], "estimator": {"kind": "ols"}, "se": "HC1"},
        clean=[*clean, kept],
    )
    check(f)


@pytest.mark.parametrize(("data", "fmt", "first_row"), [*READINGS, (b"a,b\r07,2\r\r 5,6\r", "csv", None)])
def test_the_script_reads_each_file_exactly_as_the_app_does(script, tmp_path, monkeypatch, data, fmt, first_row):
    monkeypatch.setitem(script, "DATA", tmp_path)
    (tmp_path / "h").mkdir()
    (tmp_path / "h" / "f").write_bytes(data)
    app = read_file(data, fmt, first_row=first_row)
    loaded = script["load"]("h", "f", fmt, app.reading["firstRow"], **(app.reading["csv"] or {}))
    pd.testing.assert_frame_equal(loaded, app.frame)


def test_the_script_splits_and_decodes_a_csv_as_the_project_says_and_never_chooses(script, tmp_path, monkeypatch):
    f = Fixture(tmp_path)
    frame = pd.DataFrame({"wage": [3, 1, 2, 5], "age": [1, 2, 3, 5]})
    data = f.dataset("w.csv", "csv", frame.to_csv(index=False, sep=";").encode("utf-16"))
    spec = {"outcome": "wage", "regressors": ["age"], "estimator": {"kind": "ols"}, "se": "classical"}
    f.run(f.thread(data, {"column": "age"}, small_sample=False), "age", spec)
    text = export_python(f.project)
    assert f"dataset_1 = load('{data}', 'w.csv', 'csv', 2, separator=';', encoding='utf-16')" in text
    assert "separator_of" not in text + replication()
    # The app refuses this file, since either could split it.
    monkeypatch.setitem(script, "DATA", tmp_path)
    (tmp_path / "h").mkdir()
    (tmp_path / "h" / "f").write_bytes("a, ä;b, c\n1,5;2,5\n".encode("cp1252"))
    for separator, names in ((";", ["a, ä", "b, c"]), (",", ["a", " ä;b", " c"])):
        assert list(script["load"]("h", "f", "csv", 2, separator=separator, encoding="cp1252")) == names


@pytest.mark.parametrize("values", [[1e20, None], ["1,200", None], [None, None], []])
def test_the_script_reads_a_column_as_numbers_exactly_as_the_app_does(script, values):
    style = {"decimal": ".", "thousands": ",", "currency": False, "percent": False}
    frame = pd.DataFrame({"x": pd.Series(values, dtype=float if values[:1] == [1e20] else "str")})
    blocks = [{"id": "n", "enabled": True, "kind": "readNumber", "params": {"columns": ["x"], **style}}]
    pd.testing.assert_frame_equal(script["read_as_numbers"](frame, ["x"], **style), apply_pipeline(frame, blocks)[0])


def test_an_xls_dataset_loads_as_the_engine_reads_it(tmp_path):
    f = Fixture(tmp_path)
    thread = f.thread(f.dataset("synthetic.xls", "xls", XLS.read_bytes()), {"column": "educ"}, small_sample=True)
    f.run(thread, "educ", {"outcome": "wage", "regressors": ["educ"], "estimator": {"kind": "ols"}, "se": "HC1"})
    assert re.search(r"^#     pip install .* python-calamine==\d", check(f), re.M)


def test_an_extra_gap_and_a_percentage_too_large_for_a_number_rerun_as_the_engine_reads_them(tmp_path):
    f = Fixture(tmp_path)
    rng = np.random.default_rng(7)
    zero_one = {name: rng.integers(0, 2, 400) for name in ("female", "married")}
    frame = pd.DataFrame({"wage": np.exp(rng.normal(size=400)), "rate": rng.uniform(1e-6, 5e-6, 400), **zero_one})
    data = f.dataset("gaps.csv", "csv", frame.to_csv(index=False).encode())
    log = {"id": "lw", "name": "lwage", "kind": "log", "inputs": ["wage"], "params": {"dropNonPositive": False}}
    both = {"id": "fm", "name": "both", "kind": "interaction", "inputs": ["female", "married"], "params": {}}
    regressors = ["both", "female", "married", "rate"]
    model = {"outcome": "lwage", "regressors": regressors, "estimator": {"kind": "ols"}, "se": "HC1"}
    gap = f.run(f.thread(data, {"term": "fm"}, small_sample=False), "both", model, terms=[log, both])["id"]
    rate = f.run(f.thread(data, {"column": "rate"}, small_sample=False), "rate", model, terms=[log, both])["id"]
    check(f)
    _, rerun = f.rerun()
    assert rerun[gap]["result"].get("gap") == {"term": "both", "of": "married", "at": "female"}
    # A difference of differences is no percentage change of the outcome.
    assert rerun[gap]["effects"] == []
    assert (rerun[gap]["result"]["mde"]["unit"], rerun[rate]["result"]["mde"]["unit"]) == ("level", "level")
    assert rerun[rate]["result"]["mde"]["percentTooLarge"] is True
    assert "gap" not in rerun[rate]["result"] and "percentTooLarge" not in rerun[gap]["result"]["mde"]
    assert "both is the extra gap: married = 1 against married = 0, at female = 1 against female = 0" in printed(f)


def test_a_panel_runs_extra_gap_and_a_percentage_too_large_for_a_number_rerun(tmp_path, wooldridge_data):
    f = Fixture(tmp_path)
    frame = unbalanced(wooldridge_data("wagepan"))
    frame = regions(frame).assign(wage=np.exp(frame.lwage), tiny=frame.hours * 1e-9).drop(columns="lwage")
    data = f.dataset("cut.csv", "csv", frame.to_csv(index=False).encode())
    log = {"id": "lw", "name": "lwage", "kind": "log", "inputs": ["wage"], "params": {"dropNonPositive": False}}
    both = {"id": "bu", "name": "both", "kind": "interaction", "inputs": ["black", "union"], "params": {}}
    gaps = f.thread(data, {"term": "bu"}, small_sample=False)
    rates = f.thread(data, {"column": "tiny"}, small_sample=False)
    for kind, regressors in [("fe", ["both", "union"]), ("re", ["both", "union", "black"])]:
        gap = f.run(gaps, "both", panel_spec(kind, regressors), terms=[log, both])["id"]
        rate = f.run(rates, "tiny", panel_spec(kind, ["tiny", "union"]), terms=[log, both])["id"]
        assert f.expected[gap]["result"].get("gap") == {"term": "both", "of": "union", "at": "black"}
        assert f.expected[rate]["result"]["mde"]["percentTooLarge"] is True
    f.run(gaps, "both", panel_spec("fe", ["both", "married"]), terms=[log, both])
    # Clustered above the unit, in regions that hold black workers and others.
    f.run(gaps, "both", panel_spec("fe", ["both", "union"]) | {"clusterBy": "region"}, terms=[log, both])
    check(f)
    _, rerun = f.rerun()
    assert ["gap" in rerun[run["id"]]["result"] for run in f.project["runs"]] == [True, False, True, False, False, True]


def named_again(folder: Path) -> Fixture:
    """WAGE1's log wage on experience and its square, both renamed in Clean, then experience named as built from its own
    square, so that no reading can open it: the run keeps the recipes its columns had."""
    f = Fixture(folder)
    data = f.sample("wage1")
    names = {"exper": "years", "expersq": "years2"}
    clean = [
        {"id": old, "enabled": True, "kind": "rename", "params": {"from": old, "to": new}} for old, new in names.items()
    ]
    spec = {"outcome": "lwage", "regressors": ["years", "years2", "educ"], "estimator": {"kind": "ols"}, "se": "HC1"}
    f.run(f.thread(data, {"column": "exper"}, small_sample=False), "years", spec, clean=clean)
    column = next(c for c in f.project["datasets"][0]["meta"]["columns"] if c["name"] == "exper")
    column["recipe"] = {"kind": "interaction", "inputs": ["expersq", "educ"], "params": {}}
    return f


def test_a_run_reruns_by_the_recipes_its_columns_had_once_one_is_named_again(tmp_path):
    f = named_again(tmp_path)
    check(f)
    run = f.project["runs"][0]["id"]
    assert len(f.rerun()[1][run]["effects"]) == 1


def asked_under(folder: Path) -> Fixture:
    """The same models asked for under no panel, then on one with a period and on one without."""
    f = Fixture(folder)
    thread = f.thread(f.sample("wagepan"), {"column": "union"}, small_sample=False)
    ols = panel_spec("ols", ["union", "married"], "cluster")
    two_stage = {"kind": "2sls", "endogenous": "union", "instruments": ["educ"]}
    for panel in (None, {"unit": "nr", "time": "year"}, {"unit": "nr", "time": None}):
        f.run(thread, "union", ols, panel=panel)
        f.run(thread, "union", ols | {"estimator": two_stage}, panel=panel)
    f.run(thread, "union", panel_spec("fe", ["union", "married"], "cluster"), panel={"unit": "nr", "time": "year"})
    return f


TITLES = [
    "OLS, cluster SEs by nr",
    "2SLS with instruments for union: educ, cluster SEs by nr",
    "pooled OLS on the panel nr over year, cluster SEs by nr",
    "2SLS with instruments for union: educ on the panel nr over year, cluster SEs by nr",
    "pooled OLS on the panel nr, cluster SEs by nr",
    "2SLS with instruments for union: educ on the panel nr, cluster SEs by nr",
    "fixed effects by nr, cluster SEs by nr",
]


def test_a_runs_title_names_its_estimator_and_the_panel_it_was_asked_for_under(tmp_path):
    f = asked_under(tmp_path)
    check(f)
    titles = re.findall(r"^Run \d: lwage on union, married, (.*)", printed(f), re.M)
    assert titles == TITLES


def test_the_variable_of_interests_effect_at_the_mean_reruns_as_the_app_reads_it(tmp_path, wooldridge_data):
    """Beside a square, at 0 and at 1 of a 0/1 variable, at the averages of several terms, and alone (5.7)."""
    f = Fixture(tmp_path)
    data = f.dataset("wage1.csv", "csv", wooldridge_data("wage1").head(200).to_csv(index=False).encode())
    thread = f.thread(data, {"column": "educ"}, small_sample=True)
    terms = [
        {"id": "s", "name": "educsq", "kind": "power", "inputs": ["educ"], "params": {"power": 2}},
        {"id": "f", "name": "educ_female", "kind": "interaction", "inputs": ["educ", "female"], "params": {}},
        {"id": "t", "name": "educ_tenure", "kind": "interaction", "inputs": ["educ", "tenure"], "params": {}},
        {"id": "u", "name": "tenuresq", "kind": "power", "inputs": ["tenure"], "params": {"power": 2}},
        {"id": "v", "name": "educ_tenuresq", "kind": "interaction", "inputs": ["educ", "tenuresq"], "params": {}},
        {"id": "l", "name": "lexper", "kind": "log", "inputs": ["exper"], "params": {"dropNonPositive": False}},
    ]
    square = {"kind": "quadratic", "term": "educ", "square": "educsq"}
    dummy = {"kind": "interaction", "term": "educ", "by": "female", "interaction": "educ_female", "at": [0, 1]}
    asked = {}
    for built, request in (
        (["educsq"], square),
        (["educ_female"], dummy),
        (["educsq", "educ_female", "educ_tenure"], {"kind": "average", "term": "educ"}),
        (["educ_tenuresq", "tenuresq"], {"kind": "average", "term": "educ"}),
        ([], {"kind": "logs", "term": "educ"}),
    ):
        for outcome in ("wage", "lwage"):
            spec = {
                "outcome": outcome,
                "regressors": ["educ", "female", "tenure", *built],
                "estimator": {"kind": "ols"},
                "se": "HC1",
            }
            run = f.run(thread, "educ", spec, terms=terms)
            key = {"dataset": data, "pipeline": run["pipelineHash"], "recipes": run["recipeHash"]}
            payload = {"key": key, "spec": spec, "recipes": f.recipes(data, []), "smallSample": True}
            # With wage in levels, educ alone has no reading beyond its coefficient.
            asked[run["id"]] = ask("helper", payload | {"helper": request}) if built or outcome == "lwage" else None
    # A log beside its level: what moves with it is a column of the data, built from nothing.
    spec = {"outcome": "wage", "regressors": ["lexper", "exper"], "estimator": {"kind": "ols"}, "se": "HC1"}
    lexper = f.thread(data, {"term": "l"}, small_sample=True)
    beside = f.run(lexper, "lexper", spec, terms=terms)["id"]
    alone = f.run(lexper, "lexper", spec | {"regressors": ["lexper"]}, terms=terms)["id"]
    check(f)
    _, rerun = f.rerun()
    assert rerun[beside]["effects"][0]["at"].keys() == {"exper"}
    for run_id, app in asked.items():
        if app is None:
            assert rerun[run_id]["effects"] == []
            continue
        effects = app.get("effects", [app.get("marginal", app.get("effect"))])
        if app["kind"] == "logs":
            # The app's log reading is 100 times the coefficient; the script's is in the outcome's own units.
            effects = [{"exact": app["exact"]}]
        assert len(rerun[run_id]["effects"]) == len(effects)
        for script, effect in zip(rerun[run_id]["effects"], effects, strict=True):
            same(script, {key: value for key, value in effect.items() if key != "at"}, run_id)
    shown = printed(f)
    educ, female, tenure = wooldridge_data("wage1").head(200)[["educ", "female", "tenure"]].mean()
    coefficient = next(c for c in rerun[alone]["result"]["coefs"] if c["term"] == "lexper")["estimate"]
    # A 1 percent change is of the variable before its log.
    assert f"\nlexper's effect per 1 percent more exper: {coefficient / 100:.4g}\n" in shown
    assert "\nlexper's effect per 1 percent more exper at the average exper (" in shown
    assert re.search(r"\nSmallest detectable effect of lexper: \S+ per 1 percent more exper\n", shown)
    assert "educ's effect at female = 1: " in shown and f"educ's effect at the average educ ({educ:.4g}): " in shown
    assert "\neduc's effect: " in shown
    means = (
        f"at the average educ ({educ:.4g}), the share of female ({female:.4g}) and the average tenure ({tenure:.4g})"
    )
    assert f"educ's effect {means}: " in shown
    assert re.search(rf"\nSmallest detectable effect of educ: \S+ percent, {re.escape(means)}\n", shown)
    exact = rerun[next(iter(asked))[:-1] + "1"]["effects"][0]["exact"]
    assert f"    exactly {exact['estimate']:.4g} percent, SE (HC1) {exact['se']:.4g}, SE (HC3) " in shown


def readings(folder: Path) -> Fixture:
    """Every way the variable of interest's effect is read (5.7), under every estimator: at its average, at 0 and at 1
    of a variable that changes within a unit and of one that doesn't, at several averages, per 1 percent
    there and alone, where it would divide by an average of 0 and where one cluster alone identifies one of the two; and
    of a logged outcome, an extra gap (5.7) among them whose black fixed effects hold."""
    rng = np.random.default_rng(3)
    unit, year = np.repeat(np.arange(40), 5), np.tile(np.arange(5), 40)
    effect = rng.normal(size=40)[unit]
    z1, z2, w, apart = rng.normal(size=(4, 200))
    x = np.exp(0.4 * (z1 + z2 + w) + 0.2 * effect)
    frame = pd.DataFrame({"nr": unit, "year": 2000 + year, "region": unit % 12, "x": x, "w": w, "z1": z1, "z2": z2})
    frame["d"], frame["black"] = rng.integers(0, 2, 200), unit % 3 // 2
    frame["own"] = ((frame.region == 3) & (year >= 2)) * 1
    frame["u"] = np.where(np.arange(200) % 2, 1, -1)
    frame["v"], frame["q"] = frame.u * np.exp(apart), z1 - z2 + w + rng.normal(size=200)
    frame["y"] = (
        x - 0.1 * x**2 + 0.4 * x * frame.d - 0.6 * x * frame.black + 0.3 * x * w + effect + rng.normal(size=200)
    )
    frame["pay"] = np.exp(0.1 * frame.y)
    frame = frame.round(4)
    frame.loc[::17, "w"], frame.loc[5::23, "x"] = np.nan, np.nan

    def term(name: str, kind: str, *inputs: str, **params) -> dict:
        return {"id": name, "name": name, "kind": kind, "inputs": list(inputs), "params": params}

    terms = [term("xsq", "power", "x", power=2), term("lx", "log", "x", dropNonPositive=False)]
    terms += [term(f"x_{by}", "interaction", "x", by) for by in ("d", "black", "w", "own")]
    terms.append(term("lx_d", "interaction", "lx", "d"))
    terms += [term("uv", "interaction", "u", "v"), term("luv", "log", "uv", dropNonPositive=False)]
    terms += [term("lpay", "log", "pay", dropNonPositive=False), term("both", "interaction", "d", "black")]
    f = Fixture(folder)
    data = f.dataset("readings.csv", "csv", frame.to_csv(index=False).encode())
    x, lx, u, both = (
        f.thread(data, focus, small_sample=True)
        for focus in ({"column": "x"}, {"term": "lx"}, {"column": "u"}, {"term": "both"})
    )
    models = [
        (x, ["x", "xsq", "d"]),
        (x, ["x", "x_d", "d"]),
        (x, ["x", "x_black", "black"]),
        (x, ["x", "xsq", "x_w"]),
        (x, ["x", "x_own", "own"]),
        (lx, ["lx", "d"]),
        (lx, ["lx", "x"]),
        (u, ["u", "luv"]),
        (x, ["x", "x_w", "w"]),
        (lx, ["lx", "lx_d", "d"]),
    ]
    region = {"se": "cluster", "clusterBy": "region"}
    kinds = {
        "ols": [{"se": "HC1"}, {"se": "HC3"}, region],
        "fe": [{"se": "classical"}, {"se": "cluster", "clusterBy": "nr"}, region],
        "re": [{"se": "classical"}, region],
        "2sls": [{"se": "HC1"}, region],
    }
    logged = [
        (x, ["x", "d"]),
        (x, ["x", "xsq"]),
        (x, ["x", "x_d", "d"]),
        (x, ["x", "x_own", "own"]),
        (lx, ["lx", "d"]),
        (both, ["both", "d", "black"]),
    ]
    # Under one kind of SE each, for time.
    some = {kind: errors[-1 if kind in ("fe", "2sls") else 0 :][:1] for kind, errors in kinds.items()}
    asked = [("y", *model, kinds) for model in models] + [("lpay", *model, some) for model in logged]
    for outcome, thread, regressors, under in asked:
        for kind, errors in under.items():
            estimator = {"kind": kind} | ({"unit": "nr"} if kind in ("fe", "re") else {})
            if kind == "2sls":
                # What is built from the endogenous regressor would need instruments of its own.
                estimator |= {"endogenous": "q", "instruments": ["z1", "z2"]}
            own = [name for name in regressors if kind != "fe" or name != "black"] + ["q"] * (kind == "2sls")
            for se in errors:
                spec = {"outcome": outcome, "regressors": own, "estimator": estimator} | se
                f.run(thread, regressors[0], spec, terms=terms)
    return f


def test_every_reading_under_every_estimator_reruns_as_the_app_reads_it(tmp_path):
    f = readings(tmp_path)
    check(f)
    # Each model's effects under OLS, fixed effects, random effects and 2SLS in turn.
    effects = [f.expected[run["id"]]["effects"] for run in f.project["runs"][:100]]
    by_model = [effects[i : i + 10] for i in range(0, 100, 10)]
    counts = [{len(found) for found in model} for model in by_model]
    assert counts == [{1}, {2}, {1, 2}, {1}, {2}, {1}, {1}, {0}, {1}, {2}]
    # Fixed effects hold black, so its share is where their one effect is read.
    assert [len(found) for found in by_model[2]] == [2, 2, 2, 1, 1, 1, 2, 2, 2, 2]
    assert all(found[0]["at"].keys() == {"black"} for found in by_model[2])
    # A share, though the model leaves black out.
    assert f.expected["run-23"]["result"]["binary"] == ["black"]
    # Four runs each of the models with a logged outcome.
    logged = [f.expected[run["id"]] for run in f.project["runs"][100:]]
    exact = [["exact" in effect for effect in run.get("effects", [])] for run in logged]
    assert exact == [*[[True]] * 8, *[[True, True]] * 8, *[[]] * 8]
    assert ["gap" in run["result"] for run in logged] == [False] * 20 + [True] * 4


@pytest.mark.parametrize("kind", ["ols", "fe", "re", "2sls"])
def test_the_script_warns_of_under_40_clusters_and_not_of_40(tmp_path, kind):
    rng = np.random.default_rng(5)
    firm = np.repeat(np.arange(80), 4)
    z, u, e = rng.normal(size=(3, len(firm)))
    x = z + u
    frame = pd.DataFrame({"y": x + u + e, "x": x, "z": z, "firm": firm, "forty": firm // 2, "fewer": firm % 78 // 2})
    f = Fixture(tmp_path)
    data = f.dataset("firms.csv", "csv", frame.to_csv(index=False).encode())
    thread = f.thread(data, {"column": "x"}, small_sample=False)
    more = {"unit": "firm"} if kind in ("fe", "re") else {}
    if kind == "2sls":
        more = {"endogenous": "x", "instruments": ["z"]}
    model = {"outcome": "y", "regressors": ["x"], "estimator": {"kind": kind} | more}
    f.run(thread, "x", model | {"se": "cluster", "clusterBy": "forty"})
    f.run(thread, "x", model | {"se": "classical"})
    f.run(thread, "x", model | {"se": "cluster", "clusterBy": "fewer"})
    if not more.get("unit"):
        f.run(thread, "x", model | {"se": "cluster", "clusterBy": "fewer"}, panel={"unit": "fewer", "time": None})
        f.run(thread, "x", model | {"se": "cluster", "clusterBy": "fewer"}, panel={"unit": "firm", "time": None})
    else:
        few = more | {"unit": "fewer"}
        f.run(thread, "x", model | {"estimator": {"kind": kind} | few, "se": "cluster", "clusterBy": "fewer"})
    _, rerun = f.rerun()
    groups = ["clusters", "units"] + ([] if more.get("unit") else ["clusters"])
    assert [rerun[run]["result"].get("clusters") for run in f.expected] == [40, None, *[39] * len(groups)]
    for run, expected in f.expected.items():
        same(rerun[run], expected)
    warned = [line for line in printed(f).splitlines() if line.startswith("Only ")]
    assert warned == [f"Only 39 {word}: clustered SEs tend to be too small with under 40." for word in groups]


def test_the_script_warns_under_a_test_that_few_clusters_identify(tmp_path):
    f = identified_by_few(tmp_path)
    check(f)
    tests = [test for expected in f.expected.values() for test in expected["tests"]]
    assert {test["identifyingUnits"] for test in tests} >= {None, 2, 4, 6, 9, 10}
    warned = [line for line in printed(f).splitlines() if "reject too often" in line]
    wanted = [few_identify(run, f.expected[run["id"]]["tests"]) for run in f.project["runs"]]
    assert warned == [line for lines in wanted for line in lines] and any("this term" in line for line in warned)
    assert {re.split(r" \d+ | identify", line)[1] for line in warned} == {"units", "clusters"}


def test_the_script_counts_the_same_clusters_whichever_group_of_a_category_is_the_base(tmp_path):
    f = other_bases(tmp_path)
    check(f)
    assert [test["identifyingUnits"] for run in f.expected.values() for test in run["tests"]] == [3] * 7 + [8] * 2
    warned = [line.partition(" identify")[0] for line in printed(f).splitlines() if "reject too often" in line]
    assert warned == ["Only 3 clusters"] * 3 + ["Only 3 units"] * 4 + ["Only 8 clusters"] * 2


def test_the_script_runs_to_its_end_where_the_output_cant_hold_a_name(tmp_path, monkeypatch):
    """Python writes to a file or a pipe on Windows in the system's own encoding, which has no letters for this name."""
    f = Fixture(tmp_path)
    frame = pd.DataFrame({"y": [1.0, 2.5, 2.0, 4.5, 4.0, 6.5], "عمر": [1, 2, 3, 4, 5, 6]})
    data = f.dataset("ages.csv", "csv", frame.to_csv(index=False).encode())
    thread = f.thread(data, {"column": "عمر"}, small_sample=False)
    f.run(thread, "عمر", {"outcome": "y", "regressors": ["عمر"], "estimator": {"kind": "ols"}, "se": "HC1"})
    f.rerun()
    done = subprocess.run(
        [sys.executable, "analysis.py"],
        cwd=tmp_path,
        capture_output=True,
        env=os.environ | {"PYTHONIOENCODING": "cp1252"},
    )
    assert done.returncode == 0, done.stderr.decode()
    assert "\\u0639\\u0645\\u0631" in done.stdout.decode("cp1252")
    # A notebook's output is no TextIOWrapper.
    monkeypatch.syspath_prepend(tmp_path)
    with contextlib.redirect_stdout(io.StringIO()) as shown:
        runpy.run_path(str(tmp_path / "analysis.py"))
    sys.modules.pop("ctrs_func")
    assert "عمر" in shown.getvalue()


def test_a_small_sample_robustness_row_carries_its_own_ps_verdict(tmp_path, wooldridge_data):
    f = Fixture(tmp_path)
    data = f.dataset("ceosal1.csv", "csv", wooldridge_data("ceosal1").to_csv(index=False).encode())
    thread = f.thread(data, {"column": "roe"}, small_sample=True)
    model = {"outcome": "salary", "regressors": ["sales", "roe"], "estimator": {"kind": "ols"}}
    main, row = (f.run(thread, "roe", model | {"se": se})["id"] for se in ("HC1", "classical"))
    _, rerun = f.rerun()
    for run_id, own in ((main, True), (row, False)):
        same(rerun[run_id], f.expected[run_id])
        roe = next(c for c in rerun[run_id]["result"]["coefs"] if c["term"] == "roe")
        assert roe["conclusion"]["significant"] is True and roe["ownSignificant"] is own


def test_an_effect_prints_each_se_type_once_and_says_why_one_is_missing(tmp_path, wooldridge_data):
    f = Fixture(tmp_path)
    data = f.dataset("wage1.csv", "csv", wooldridge_data("wage1").head(200).to_csv(index=False).encode())
    thread = f.thread(data, {"column": "educ"}, small_sample=True)
    f.run(
        thread, "educ", {"outcome": "lwage", "regressors": ["educ", "exper"], "estimator": {"kind": "ols"}, "se": "HC3"}
    )
    rng = np.random.default_rng(3)
    x, errors = rng.normal(size=20).repeat(2), rng.normal(size=20).repeat(2) * np.tile([1, -1], 20)
    x = np.append(x, 6e4)
    far = pd.DataFrame({"x": x, "level": np.exp(1e-4 * x + np.append(errors, 0))})
    log = {"id": "l", "name": "y", "kind": "log", "inputs": ["level"], "params": {"dropNonPositive": False}}
    data = f.dataset("far.csv", "csv", far.to_csv(index=False).encode())
    model = {"outcome": "y", "regressors": ["x"], "estimator": {"kind": "ols"}, "se": "HC1"}
    f.run(f.thread(data, {"column": "x"}, small_sample=True), "x", model, terms=[log])
    check(f)
    own, missing = printed(f).split("\nRun ")[1:]
    (exact,) = [line for line in own.splitlines() if "exactly" in line]
    assert exact.count("SE (HC3)") == 1 and own.count("    SE (HC3)") == 1
    (exact,) = [line for line in missing.splitlines() if "exactly" in line]
    assert "SE (HC1)" in exact and "SE (HC3)" not in exact
    assert "There is no HC3 SE" in missing.split("x's effect")[1].split("exactly")[0]


def test_the_coefficients_of_an_hc3_model_print_its_ses_once(tmp_path, wooldridge_data):
    f = Fixture(tmp_path)
    data = f.dataset("wage1.csv", "csv", wooldridge_data("wage1").head(200).to_csv(index=False).encode())
    thread = f.thread(data, {"column": "educ"}, small_sample=True)
    for se in ("HC3", "HC1"):
        model = {"outcome": "lwage", "regressors": ["educ", "exper"], "estimator": {"kind": "ols"}, "se": se}
        f.run(thread, "educ", model)
    check(f)
    headings = [line.split() for line in printed(f).splitlines() if line.lstrip().startswith("estimate ")]
    assert headings == [["estimate", "SE", "(HC3)", "t", "p"], ["estimate", "SE", "(HC1)", "t", "p", "HC3", "SE"]]


def test_an_hc3_model_says_once_why_a_coefficient_has_no_se(tmp_path):
    """No one is a union member in the base region and the south, so robust SEs of both are zero."""
    f = Fixture(tmp_path)
    region = np.repeat(np.arange(4), 50)
    frame = pd.DataFrame({name: (region == i) * 1 for i, name in enumerate(["base", "south", "east", "west"])})
    frame["member"] = np.where(region > 1, np.random.default_rng(3).random(200) < 0.4, False) * 1
    data = f.dataset("regions.csv", "csv", frame.to_csv(index=False).encode())
    model = {"outcome": "member", "regressors": ["south", "east", "west"], "estimator": {"kind": "ols"}, "se": "HC3"}
    f.run(f.thread(data, {"column": "west"}, small_sample=True), "west", model)
    check(f)
    assert printed(f).count("\nconst, south: There is no HC3 SE, because") == 1


def test_only_a_project_with_an_excel_dataset_pins_python_calamine(tmp_path):
    f = Fixture(tmp_path)
    data = f.dataset("synthetic.csv", "csv", synthetic().to_csv(index=False).encode())
    f.run(
        f.thread(data, {"column": "age"}, small_sample=False),
        "age",
        {"outcome": "wage", "regressors": ["age"], "estimator": {"kind": "ols"}, "se": "HC1"},
    )
    assert "python-calamine" not in export_python(f.project)


def test_each_estimands_runs_are_together_and_counted_from_1_whichever_order_they_were_made_in(tmp_path):
    f = Fixture(tmp_path)
    data = f.dataset("synthetic.csv", "csv", synthetic().to_csv(index=False).encode())
    age, tenure = (f.thread(data, {"column": name}, small_sample=name == "tenure") for name in ("age", "tenure"))
    for thread, regressors in (
        (tenure, ["tenure"]),
        (age, ["age"]),
        (tenure, ["tenure", "age"]),
        (age, ["age", "firm"]),
    ):
        spec = {"outcome": "wage", "estimator": {"kind": "ols"}, "regressors": regressors, "se": "HC1"}
        f.run(thread, regressors[0], spec)
    question = "Does it matter? Really?"
    assert re.findall(r"^# (?:Run \d|Estimand \d|A model here).*", export_python(f.project), re.M) == [
        f"# Estimand 1: {question}",
        "# Run 1: wage on age, OLS, HC1 SEs",
        "# Run 2: wage on age, firm, OLS, HC1 SEs",
        f"# Estimand 2: {question}",
        "# A model here had under 250 observations, so every unclustered OLS run carries HC3.",
        "# Run 1: wage on tenure, OLS, HC1 SEs",
        "# Run 2: wage on tenure, age, OLS, HC1 SEs",
    ]


def test_an_estimand_without_runs_writes_nothing_for_it_and_a_lost_focus_is_refused(tmp_path):
    f = Fixture(tmp_path)
    data = f.dataset("synthetic.csv", "csv", synthetic().to_csv(index=False).encode())
    f.thread(data, {"column": "age"}, small_sample=False)
    assert "Estimand 1" not in export_python(f.project)
    thread = f.thread(data, {"term": "gone"}, small_sample=False)
    f.run(thread, "age", {"outcome": "wage", "regressors": ["age"], "estimator": {"kind": "ols"}, "se": "HC1"})
    with pytest.raises(EngineError, match="variable of interest"):
        export_python(f.project)


def test_a_filter_operator_that_isnt_a_comparison_never_reaches_the_script(tmp_path):
    f = Fixture(tmp_path)
    data = f.dataset("synthetic.csv", "csv", synthetic().to_csv(index=False).encode())
    clean = [{"id": "c", "enabled": True, "kind": "filter", "params": {"column": "age", "op": ">=", "value": 18}}]
    f.run(
        f.thread(data, {"column": "age"}, small_sample=False),
        "age",
        {"outcome": "wage", "regressors": ["age"], "estimator": {"kind": "ols"}, "se": "HC1"},
        clean=clean,
    )
    clean[0]["params"]["op"] = "> 0) | __import__('os').system('x') | (1 <"
    with pytest.raises(EngineError, match="can't compare"):
        export_python(f.project)


def test_a_version_mismatch_warns_and_still_runs(tmp_path):
    f = Fixture(tmp_path)
    data = f.sample("wage1")
    f.run(
        f.thread(data, {"column": "educ"}, small_sample=False),
        "educ",
        {"outcome": "lwage", "regressors": ["educ"], "estimator": {"kind": "ols"}, "se": "HC1"},
    )
    helper = replication().replace(f'"pandas": "{pd.__version__}"', '"pandas": "0.0.0"')
    (tmp_path / "analysis.py").write_text(export_python(f.project))
    (tmp_path / "ctrs_func.py").write_text(helper)
    done = subprocess.run(
        [sys.executable, *APART, "analysis.py"], cwd=tmp_path, check=True, capture_output=True, text=True
    )
    assert f"Ceteris used pandas 0.0.0 and this is pandas {pd.__version__}" in done.stderr
    assert "Run 1: lwage on educ, OLS, HC1 SEs" in done.stdout


def test_a_control_or_format_character_in_project_text_reaches_the_script_as_a_space():
    """A NUL would make analysis.py unrunnable, and a bidirectional override could make code look like a comment."""
    project = {
        "name": "a\x00b\u202ec\x1bd\u2066e",
        "datasets": [],
        "threads": [],
        "runs": [],
        "pipelines": {},
        "recipes": {},
    }
    script = export_python(project)
    assert "# Ceteris analysis script for the project a b c d e.\n" in script
    assert not [c for c in script if c != "\n" and unicodedata.category(c).startswith("C")]
    compile(script, "analysis.py", "exec")


def test_the_script_says_what_each_name_it_imports_does_and_what_is_missing_without_the_helper_file(tmp_path, script):
    f = Fixture(tmp_path)
    thread = f.thread(f.sample("wage1"), {"column": "educ"}, small_sample=False)
    model = {"outcome": "wage", "regressors": ["educ"], "estimator": {"kind": "ols"}, "se": "HC1"}
    log = {"id": "l", "name": "log(exper)", "kind": "log", "inputs": ["exper"], "params": {"dropNonPositive": True}}
    f.run(thread, "educ", model)
    plain = check(f)
    f.run(thread, "educ", model | {"regressors": ["educ", log["name"]]}, terms=[log], tests=[{"kind": "reset"}])
    logged = check(f)
    wanted = ["load", "fit", "estimate", "effects", "show"]
    for text, names in ((plain, wanted), (logged, [*wanted[:4], "tested", "reset", "show"])):
        (imports,) = re.findall(r"^from ctrs_func import \(\n(.*?),\n\)$", text, re.M | re.S)
        assert re.split(r",\s+", imports.strip()) == names
        assert re.findall(r"^# (\w+): \S", text.partition(",\n)\n\n")[2].partition("\n\n")[0], re.M) == names
    assert "import numpy" not in plain and "\nimport numpy as np\n" in logged
    assert export._VOCABULARY.keys() <= script.keys()
    (tmp_path / "ctrs_func.py").unlink()
    run = subprocess.run([sys.executable, *APART, "analysis.py"], cwd=tmp_path, capture_output=True, text=True)
    error = "No module named 'ctrs_func'"
    assert run.returncode == 1 and run.stderr.endswith(f"\nModuleNotFoundError: {error}\n") and f'"{error}"' in plain


def test_the_script_runs_only_on_the_helper_version_it_was_exported_with(tmp_path):
    f = Fixture(tmp_path)
    thread = f.thread(f.sample("wage1"), {"column": "educ"}, small_sample=False)
    f.run(thread, "educ", {"outcome": "wage", "regressors": ["educ"], "estimator": {"kind": "ols"}, "se": "HC1"})
    (tmp_path / "analysis.py").write_text(export_python(f.project))
    helper = replication()
    (version,) = re.findall(r'^VERSION = "(\w{12})"$', helper, re.M)
    # The last has no version and none of the names the script imports.
    for other in (
        helper.replace(version, "0" * 12),
        helper.replace("def fit(", "def fitted(").replace(version, "1" * 12),
        "",
    ):
        (tmp_path / "ctrs_func.py").write_text(other)
        run = subprocess.run([sys.executable, *APART, "analysis.py"], cwd=tmp_path, capture_output=True, text=True)
        assert (run.returncode, run.stdout, run.stderr) == (1, "", export.OTHER_VERSION + "\n")
    (tmp_path / "ctrs_func.py").write_text(replication())
    done = subprocess.run([sys.executable, *APART, "analysis.py"], cwd=tmp_path, capture_output=True, text=True)
    assert done.returncode == 0 and "Run 1: wage on educ" in done.stdout


def test_a_script_named_like_a_library_runs(tmp_path):
    f = Fixture(tmp_path)
    thread = f.thread(f.sample("wage1"), {"column": "educ"}, small_sample=False)
    f.run(thread, "educ", {"outcome": "wage", "regressors": ["educ"], "estimator": {"kind": "ols"}, "se": "HC1"})
    (tmp_path / "ctrs_func.py").write_text(replication())
    for name in ("numbers.py", "pandas.py"):
        (tmp_path / name).write_text(export_python(f.project))
        done = subprocess.run([sys.executable, *APART, name], cwd=tmp_path, capture_output=True, text=True)
        assert (done.returncode, done.stderr) == (0, "") and "Run 1: wage on educ" in done.stdout


def test_the_helper_version_follows_its_contents(monkeypatch):
    before = export._replication_version()
    assert export._replication_version() == before
    monkeypatch.setattr(export, "TOO_LONG", "other words")
    assert export._replication_version() != before


def test_the_helper_file_defines_what_script_py_does_as_it_stands_and_every_name_it_uses(script):
    source = Path(export.script.__file__).read_text("utf-8")
    exported = replication()
    names = set()
    for node in ast.parse(source).body:
        if isinstance(node, ast.Import | ast.ImportFrom):
            names |= {alias.asname or alias.name for alias in node.names}
        elif isinstance(node, ast.Assign):
            names |= {target.id for target in node.targets}
        elif isinstance(node, ast.FunctionDef | ast.ClassDef):
            assert exported.count(f"\n\n\n{ast.get_source_segment(source, node)}\n") == 1, node.name
    assert names <= script.keys()
