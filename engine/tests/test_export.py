"""The exported analysis.py (criterion 16): run natively beside a project's data/, it reproduces every run the engine
estimated to a relative 1e-8, and its text holds no fitted number (rule 5)."""

import hashlib
import json
import subprocess
import sys
from pathlib import Path

import numpy as np
import pandas as pd
import pytest
from regression.reference import EXAMPLE_76
from test_io import dta, xlsx

from ceteris_engine import EngineError, protocol
from ceteris_engine.export import export_python

SAMPLES = Path(protocol.__file__).parent / "samples"
# Text that describes a result rather than measuring it.
WORDS = {"reading", "hypothesis", "terms"}


def ask(type_: str, payload: dict, data: bytes | None = None) -> dict:
    response = json.loads(protocol.respond(json.dumps({"id": "r", "type": type_, "payload": payload}), data))
    assert response["ok"], response
    return response["result"]


class Fixture:
    """A project in a folder laid out as an unzipped .ctrs, with the engine's own results for every run."""

    def __init__(self, folder: Path) -> None:
        self.folder = folder
        self.project = {
            "name": "Fixture\nproject",
            "datasets": [],
            "threads": [],
            "runs": [],
            "pipelines": {},
            "recipes": {},
        }
        self.expected: dict[str, dict] = {}

    def dataset(self, name: str, fmt: str, data: bytes) -> str:
        digest = hashlib.sha256(data).hexdigest()
        (self.folder / "data" / digest).mkdir(parents=True)
        (self.folder / "data" / digest / name).write_bytes(data)
        meta = ask("loadDataset", {"name": name, "format": "csv" if fmt == "sample" else fmt}, data)
        self.project["datasets"].append({"meta": {**meta, "format": fmt}})
        return digest

    def thread(self, dataset: str, focus: dict, *, small_sample: bool) -> str:
        thread = {"id": f"t{len(self.project['threads'])}", "dataset": dataset, "smallSample": small_sample}
        self.project["threads"].append(thread | {"estimand": {"text": "Does it matter?\nReally?", "focus": focus}})
        return thread["id"]

    def run(self, thread: str, focus: str, spec: dict, *, clean=(), terms=(), tests=(), note=None) -> dict:
        dataset = next(t for t in self.project["threads"] if t["id"] == thread)
        small_sample = dataset["smallSample"]
        built = ask("applyPipeline", {"dataset": dataset["dataset"], "clean": list(clean), "terms": list(terms)})
        self.project["pipelines"][built["pipelineHash"]] = list(clean)
        self.project["recipes"][built["recipeHash"]] = list(terms)
        run = {
            "id": f"run-{len(self.project['runs'])}",
            "threadId": thread,
            "spec": spec,
            "pipelineHash": built["pipelineHash"],
            "recipeHash": built["recipeHash"],
            "tests": list(tests),
            **({"note": note} if note else {}),
        }
        self.project["runs"].append(run)
        key = {"dataset": dataset["dataset"], "pipeline": built["pipelineHash"], "recipes": built["recipeHash"]}
        keyed = {"key": key, "spec": spec, "smallSample": small_sample}
        self.expected[run["id"]] = {
            "result": ask("estimate", keyed | {"focus": focus}),
            "tests": [ask("runTest", keyed | {"test": test}) for test in tests],
        }
        return run

    def rerun(self) -> tuple[str, dict]:
        """Writes analysis.py beside data/ and runs it in a fresh Python, which reports its results as JSON."""
        script = export_python(self.project)
        (self.folder / "analysis.py").write_text(script)
        out = self.folder / "rerun.json"
        code = f"import json, runpy; json.dump(runpy.run_path('analysis.py')['results'], open({str(out)!r}, 'w'))"
        subprocess.run(
            [sys.executable, "-I", "-W", "error", "-c", code], cwd=self.folder, check=True, capture_output=True
        )
        return script, json.loads(out.read_text())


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


def fitted(value) -> list[float]:
    if isinstance(value, dict):
        return [x for key, item in value.items() if key not in WORDS for x in fitted(item)]
    if isinstance(value, list):
        return [x for item in value for x in fitted(item)]
    return [value] if isinstance(value, float) and not value.is_integer() else []


def check(fixture: Fixture) -> str:
    script, rerun = fixture.rerun()
    assert set(rerun) == set(fixture.expected)
    for run_id, expected in fixture.expected.items():
        same(rerun[run_id], expected, run_id)
    leaked = [x for run in fixture.expected.values() for x in fitted(run) if repr(x) in script or f"{x:.6g}" in script]
    assert not leaked, leaked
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
    wage1 = f.dataset("wage1.csv", "sample", (SAMPLES / "wage1.csv").read_bytes())
    thread = f.thread(wage1, {"term": "marriage", "dummy": "mf"}, small_sample=False)
    smaller = f.run(
        thread, "marrfem", {"outcome": "lwage", "regressors": EXAMPLE_76[:6], "se": "HC1"}, terms=[MARRIAGE]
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
            thread, "marrfem", {"outcome": "lwage", "regressors": EXAMPLE_76, "se": se}, terms=[MARRIAGE], tests=tests
        )
    script = check(f)
    assert "statsmodels==" in script and "pandas==" in script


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
    model = {"outcome": "lwage", "regressors": MODEL}
    smaller = f.run(thread, "years", model | {"regressors": MODEL[:6], "se": "HC1"}, clean=CLEAN, terms=TERMS)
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
        {"outcome": "lwage", "regressors": ["tenure", "age"], "se": "HC1"},
        clean=CLEAN[:4],
        terms=TERMS[:1],
    )
    script = check(f)
    assert "Fixture project" in script and "Does it matter? Really?" in script


def test_dta_and_xlsx_datasets_load_as_the_engine_reads_them(tmp_path):
    f = Fixture(tmp_path)
    frame = synthetic(120)[["wage", "age", "tenure", "union", "region"]].assign(union=lambda d: d.union.astype(int))
    for name, fmt, data in [
        ("synthetic.dta", "dta", dta(frame, {"age": "Age in years"})),
        ("synthetic.xlsx", "xlsx", xlsx([list(frame.columns), *frame.astype(object).values.tolist()])),
    ]:
        thread = f.thread(f.dataset(name, fmt, data), {"term": "rg", "dummy": "s"}, small_sample=False)
        f.run(
            thread, "south", {"outcome": "wage", "regressors": ["age", "union", "south"], "se": "HC1"}, terms=TERMS[-1:]
        )
    check(f)


def test_an_estimand_without_runs_writes_nothing_for_it_and_a_lost_focus_is_refused(tmp_path):
    f = Fixture(tmp_path)
    data = f.dataset("synthetic.csv", "csv", synthetic().to_csv(index=False).encode())
    f.thread(data, {"column": "age"}, small_sample=False)
    assert "Estimand 1" not in export_python(f.project)
    thread = f.thread(data, {"term": "gone"}, small_sample=False)
    f.run(thread, "age", {"outcome": "wage", "regressors": ["age"], "se": "HC1"})
    with pytest.raises(EngineError, match="variable of interest"):
        export_python(f.project)


def test_a_filter_operator_that_isnt_a_comparison_never_reaches_the_script(tmp_path):
    f = Fixture(tmp_path)
    data = f.dataset("synthetic.csv", "csv", synthetic().to_csv(index=False).encode())
    clean = [{"id": "c", "enabled": True, "kind": "filter", "params": {"column": "age", "op": ">=", "value": 18}}]
    f.run(
        f.thread(data, {"column": "age"}, small_sample=False),
        "age",
        {"outcome": "wage", "regressors": ["age"], "se": "HC1"},
        clean=clean,
    )
    clean[0]["params"]["op"] = "> 0) | __import__('os').system('x') | (1"
    with pytest.raises(EngineError, match="can't compare"):
        export_python(f.project)


def test_a_version_mismatch_warns_and_still_runs(tmp_path):
    f = Fixture(tmp_path)
    data = f.dataset("wage1.csv", "sample", (SAMPLES / "wage1.csv").read_bytes())
    f.run(
        f.thread(data, {"column": "educ"}, small_sample=False),
        "educ",
        {"outcome": "lwage", "regressors": ["educ"], "se": "HC1"},
    )
    script = export_python(f.project).replace(f'"pandas": "{pd.__version__}"', '"pandas": "0.0.0"')
    (tmp_path / "analysis.py").write_text(script)
    done = subprocess.run(
        [sys.executable, "-I", "analysis.py"], cwd=tmp_path, check=True, capture_output=True, text=True
    )
    assert f"Ceteris used pandas 0.0.0 and this is pandas {pd.__version__}" in done.stderr
    assert "Run 1: lwage on educ, HC1 SEs" in done.stdout
