import base64
import hashlib
import json
from io import BytesIO

import numpy as np
import pandas as pd
import pytest

from ceteris_engine import built_from, clean, io, protocol, terms
from ceteris_engine.contracts import Table
from ceteris_engine.regression import estimate, refine

CSV = b"wage,educ\n3.10,11\n3.24,12\n3.00,11\n"
SPEC = {"outcome": "wage", "regressors": ["educ"], "se": "HC1"}


def ask(type_: str, payload: dict, id_: str = "r1", data: bytes | None = None) -> dict:
    """Sends one request the way the worker does, a file's bytes beside the JSON, and reads the JSON response."""
    return json.loads(protocol.respond(json.dumps({"id": id_, "type": type_, "payload": payload}), data))


@pytest.fixture
def data_modules(monkeypatch):
    """Stand-ins for the reading, cleaning and term modules, so the protocol's caching is tested on its own."""
    monkeypatch.setattr(
        io, "read_file", lambda data, fmt, name, row: Table(pd.read_csv(BytesIO(data)), {}, {"firstRow": 2})
    )
    monkeypatch.setattr(io, "column_meta", lambda table: [{"name": c, "kind": "numeric"} for c in table.frame])
    monkeypatch.setattr(clean, "apply_pipeline", lambda frame, blocks: (frame, []))
    monkeypatch.setattr(terms, "build_terms", lambda frame, recipes: (frame, []))


def load() -> str:
    return ask("loadDataset", {"name": "wage.csv", "format": "csv"}, data=memoryview(CSV))["result"]["hash"]


def pipeline(dataset: str, clean_blocks: list | None = None) -> dict:
    return ask("applyPipeline", {"dataset": dataset, "firstRow": 2, "clean": clean_blocks or [], "terms": []})["result"]


def test_init_reports_the_pinned_library_versions():
    response = ask("init", {})
    assert response["ok"] is True
    versions = response["result"]["versions"]
    assert versions["python"] == "3.14.2"
    assert (versions["pandas"], versions["statsmodels"], versions["numpy"]) == ("3.0.2", "0.14.6", "2.4.6")
    assert versions["pyodide"] is None
    assert response["result"]["loadMs"] > 0


@pytest.mark.parametrize(
    "text",
    [
        '{"type": "init", "payload": {}}',
        '{"id": "r1", "type": "fit", "payload": {}}',
        '{"id": "r1", "type": "init"}',
        "{",
    ],
)
def test_a_malformed_envelope_gets_a_bad_request_answer(text):
    response = json.loads(protocol.respond(text))
    assert response["ok"] is False
    assert response["error"]["kind"] == "bad-request"


def test_a_dataset_is_keyed_by_the_sha256_of_its_bytes(data_modules):
    assert load() == hashlib.sha256(CSV).hexdigest()
    assert load() == hashlib.sha256(CSV).hexdigest()


def test_a_sample_comes_back_with_its_file_bytes_whose_hash_keys_it(monkeypatch):
    sample = b"wage,educ\n3.10,11\n\xff\x00\n"
    monkeypatch.setattr(
        io, "read_sample", lambda name: (sample, Table(pd.DataFrame({"wage": [3.1]}), {}, {"firstRow": 2}))
    )
    monkeypatch.setattr(io, "column_meta", lambda table: [])
    result = ask("loadSample", {"name": "wage1"})["result"]
    assert base64.b64decode(result["bytes"]) == sample
    assert result["meta"]["hash"] == hashlib.sha256(sample).hexdigest()


def test_a_dataset_without_its_bytes_is_refused():
    response = ask("loadDataset", {"name": "wage.csv", "format": "csv"})
    assert response["error"]["kind"] == "bad-request"


def test_pipeline_and_recipe_hashes_are_canonical_and_repeatable(data_modules):
    dataset = load()
    block = {"id": "b1", "enabled": True, "kind": "dropMissing", "params": {"columns": ["educ"]}}
    first = pipeline(dataset, [block])
    reordered = pipeline(dataset, [dict(reversed(block.items()))])
    assert first["pipelineHash"] == reordered["pipelineHash"] == protocol.content_hash([block])
    assert first["recipeHash"] == protocol.content_hash([])
    assert first["pipelineHash"] != pipeline(dataset)["pipelineHash"]


def test_a_request_for_data_the_engine_lost_names_what_to_resend(data_modules):
    dataset = load()
    held = pipeline(dataset)
    key = {"dataset": dataset, "pipeline": held["pipelineHash"], "recipes": held["recipeHash"]}

    missing_pipeline = ask("healthCheck", {"key": key | {"pipeline": "f" * 64}})
    assert missing_pipeline["error"]["kind"] == "missing-pipeline"

    protocol._datasets.clear()
    protocol._frames.clear()
    assert ask("healthCheck", {"key": key})["error"]["kind"] == "missing-dataset"
    assert (
        ask("applyPipeline", {"dataset": dataset, "firstRow": 2, "clean": [], "terms": []})["error"]["kind"]
        == "missing-dataset"
    )


def test_the_oldest_built_frame_goes_first_and_comes_back_when_resent(data_modules):
    dataset = load()
    blocks = [[{"id": f"b{i}", "enabled": True, "kind": "dropDuplicates", "params": {}}] for i in range(9)]
    keys = [pipeline(dataset, b) for b in blocks]
    first = {"dataset": dataset, "pipeline": keys[0]["pipelineHash"], "recipes": keys[0]["recipeHash"]}
    assert ask("healthCheck", {"key": first})["error"]["kind"] == "missing-pipeline"
    pipeline(dataset, blocks[0])
    assert ask("healthCheck", {"key": first})["ok"] is True


def test_a_malformed_model_spec_is_refused_in_plain_english(data_modules):
    dataset = load()
    held = pipeline(dataset)
    key = {"dataset": dataset, "pipeline": held["pipelineHash"], "recipes": held["recipeHash"]}
    response = ask(
        "estimate", {"key": key, "spec": SPEC | {"se": "cluster"}, "focus": "educ", "smallSample": False, "recipes": {}}
    )
    assert response["error"]["kind"] == "bad-request"
    assert response["error"]["message"].startswith("The engine got a malformed request: clusterBy should be")


def test_a_recipe_naming_a_variable_the_data_lacks_is_a_bad_request_not_an_internal_error(data_modules):
    rows = "\n".join(f"{3 + i % 4 * 0.7},{10 + i % 5},{i % 7}" for i in range(12))
    dataset = ask(
        "loadDataset", {"name": "w.csv", "format": "csv"}, data=memoryview(f"wage,educ,exper\n{rows}\n".encode())
    )
    held = pipeline(dataset["result"]["hash"])
    key = {"dataset": dataset["result"]["hash"], "pipeline": held["pipelineHash"], "recipes": held["recipeHash"]}
    gone = {"exper": {"kind": "interaction", "inputs": ["educ", "gone"], "params": {}}}
    spec = SPEC | {"regressors": ["educ", "exper"]}
    response = ask("estimate", {"key": key, "spec": spec, "focus": "educ", "smallSample": False, "recipes": gone})
    assert response["error"] == {
        "kind": "bad-request",
        "message": "The recipe of exper names gone, which the data has no variable called.",
    }


BAD_FILTER = {"id": "b1", "enabled": True, "kind": "filter", "params": {"column": "educ", "op": "=~", "value": 12}}
NO_POWER = {"id": "r1", "name": "educsq", "kind": "power", "inputs": ["educ"], "params": {}}
NO_DUMMY_ID = {
    "id": "r2",
    "name": "marital",
    "kind": "dummies",
    "inputs": ["female", "married"],
    "params": {"dummies": [{"name": "marrfem", "values": [1, 1]}], "base": [0, 0]},
}
ASKED = {"spec": SPEC, "smallSample": False}


@pytest.mark.parametrize(
    ("type_", "payload", "where"),
    [
        ("applyPipeline", {"clean": [BAD_FILTER], "terms": []}, "clean[0].params.op"),
        ("applyPipeline", {"clean": [], "terms": [NO_POWER]}, "terms[0].params.power"),
        ("applyPipeline", {"clean": [], "terms": [NO_DUMMY_ID]}, "terms[0].params.dummies[0].id"),
        ("runTest", ASKED | {"test": {"kind": "joint", "terms": "educ"}}, "test.terms"),
        *(
            (
                "runTest",
                ASKED | {"test": {"kind": "linear", "combination": [part], "value": 0}},
                "test.combination[0].weight",
            )
            for part in ({"term": "educ", "weight": weight} for weight in (np.inf, np.nan, 10**400))
        ),
        ("helper", ASKED | {"helper": {"kind": "quadratic", "term": "educ"}, "recipes": {}}, "helper.square"),
        ("helper", ASKED | {"helper": {"kind": "logs", "term": "educ"}, "recipes": ["lwage"]}, "recipes"),
        (
            "helper",
            ASKED
            | {
                "helper": {"kind": "logs", "term": "educ"},
                "recipes": {"lwage": {"kind": "log", "inputs": "wage", "params": {}}},
            },
            "recipes.lwage.inputs",
        ),
        ("builtFromFocus", {"focus": "educ"}, "focus"),
        ("builtFromFocus", {"focus": ["educ", ""]}, "focus"),
        ("builtFromFocus", {"focus": ["educ"], "released": "educ"}, "released"),
        (
            "helper",
            ASKED
            | {
                "helper": {"kind": "quadratic", "term": "exper", "square": "expersq"},
                "recipes": {"expersq": {"kind": "power", "inputs": ["exper"], "params": {}}},
            },
            "recipes.expersq.params.power",
        ),
    ],
)
def test_a_malformed_block_recipe_test_or_helper_is_refused_before_any_module_sees_it(
    data_modules, monkeypatch, type_, payload, where
):
    dataset = load()
    held = pipeline(dataset)
    key = {"dataset": dataset, "pipeline": held["pipelineHash"], "recipes": held["recipeHash"]}

    def unreachable(*_, **__):
        raise AssertionError("a module got a malformed request")

    targets = [(clean, "apply_pipeline"), (terms, "build_terms"), (refine, "restriction_test"), (refine, "helper")]
    targets += [(built_from, "built_from")]
    for module, name in targets:
        monkeypatch.setattr(module, name, unreachable)
    response = ask(type_, payload | ({"dataset": dataset, "firstRow": 2} if type_ == "applyPipeline" else {"key": key}))
    assert response["error"]["kind"] == "bad-request"
    assert response["error"]["message"].startswith(f"The engine got a malformed request: {where} should be")


@pytest.mark.parametrize("number", [float("nan"), float("inf"), np.float64("-inf")])
@pytest.mark.parametrize(
    ("result", "said"),
    [
        (
            lambda n: {"r2": 0.5, "coefs": [{"term": "educ", "se": 0.1}, {"term": "exper", "hc3": {"ci": [0, n]}}]},
            " for exper",
        ),
        (lambda n: {"r2": n, "coefs": [{"term": "educ", "se": 0.1}]}, ""),
    ],
    ids=["a term's", "the fit's"],
)
def test_a_result_holding_a_non_finite_number_is_refused_naming_its_term_in_words(
    data_modules, monkeypatch, number, result, said
):
    monkeypatch.setattr(estimate, "estimate", lambda *_, **__: result(number))
    dataset = load()
    held = pipeline(dataset)
    key = {"dataset": dataset, "pipeline": held["pipelineHash"], "recipes": held["recipeHash"]}
    response = ask(
        "estimate", {"key": key, "spec": SPEC, "focus": "educ", "smallSample": False, "recipes": {}}, id_="r9"
    )
    assert response == {
        "id": "r9",
        "ok": False,
        "error": {
            "kind": "bad-request",
            "message": f"The answer holds a number too large, too close to zero or undefined to state{said}. "
            "Rescale the model's variables so their values lie nearer 1, or leave out the one that is far off.",
        },
    }


def test_an_unexpected_failure_keeps_the_id_and_says_what_failed_and_where_but_never_the_errors_text(
    data_modules, monkeypatch
):
    def broken(*_, **__):
        coefficient = 61.25
        raise ZeroDivisionError(f"can't divide by {coefficient}")

    monkeypatch.setattr(estimate, "estimate", broken)
    dataset = load()
    held = pipeline(dataset)
    key = {"dataset": dataset, "pipeline": held["pipelineHash"], "recipes": held["recipeHash"]}
    response = ask(
        "estimate", {"key": key, "spec": SPEC, "focus": "educ", "smallSample": False, "recipes": {}}, id_="r7"
    )
    fault = response["error"].pop("fault", "")
    assert response == {"id": "r7", "ok": False, "error": {"kind": "internal"}}
    assert fault.startswith("ZeroDivisionError")
    assert "in _estimate" in fault and "in broken" in fault
    assert "61.25" not in fault


@pytest.mark.parametrize("error", [ValueError, MemoryError])
def test_an_answer_that_cant_be_written_says_what_failed_and_where_but_never_the_errors_text(monkeypatch, error):
    def unwritable(_):
        number = 61.25
        raise error(f"Out of range float values are not JSON compliant: {number}")

    monkeypatch.setitem(protocol._HANDLERS, "init", lambda _: {("a", "tuple"): "key"})
    by_type = ask("init", {}, id_="r8")
    fault = by_type["error"].pop("fault", "")
    assert by_type == {"id": "r8", "ok": False, "error": {"kind": "internal"}}
    assert fault.startswith("TypeError") and "in respond" in fault and "keys must be" not in fault

    written = protocol._dumps
    monkeypatch.setattr(protocol, "_dumps", lambda value: unwritable(value) if value["ok"] else written(value))
    fault = ask("init", {})["error"].get("fault", "")
    assert fault.startswith(error.__name__) and "in respond" in fault and "61.25" not in fault


def test_check_follows_the_small_sample_flag_and_an_interaction_may_leave_its_values_out(data_modules, wage1):
    frame = wage1[["lwage", "educ", "female"]].assign(femeduc=wage1.female * wage1.educ)
    data = memoryview(frame.to_csv(index=False).encode())
    dataset = ask("loadDataset", {"name": "wage1.csv", "format": "csv"}, data=data)["result"]["hash"]
    held = pipeline(dataset)
    key = {"dataset": dataset, "pipeline": held["pipelineHash"], "recipes": held["recipeHash"]}
    asked = {"key": key, "spec": {"outcome": "lwage", "regressors": ["educ", "female", "femeduc"], "se": "HC1"}}
    for small in (False, True):
        reset = ask("runTest", asked | {"smallSample": small, "test": {"kind": "reset"}})["result"]
        assert ("hc3" in reset) is small
    interaction = {"kind": "interaction", "term": "educ", "by": "female", "interaction": "femeduc"}
    response = ask("helper", asked | {"smallSample": False, "helper": interaction, "recipes": {}})
    assert [effect["at"] for effect in response["result"]["effects"]] == [pytest.approx(wage1.female.mean())]
