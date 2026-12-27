import base64
import hashlib
import json
from io import BytesIO

import numpy as np
import pandas as pd
import pytest
from conftest import COMMAS

from ceteris_engine import built_from, clean, column_recipes, io, panel_data, protocol, summary, terms
from ceteris_engine.contracts import Table
from ceteris_engine.regression import diagnose, estimate, iv, panel, refine

CSV = b"wage,educ\n3.10,11\n3.24,12\n3.00,11\n"
SPEC = {"outcome": "wage", "regressors": ["educ"], "estimator": {"kind": "ols"}, "se": "HC1"}


def ask(type_: str, payload: dict, id_: str = "r1", data: bytes | None = None) -> dict:
    """Sends one request the way the worker does, a file's bytes beside the JSON, and reads the JSON response."""
    return json.loads(protocol.respond(json.dumps({"id": id_, "type": type_, "payload": payload}), data))


@pytest.fixture
def data_modules(monkeypatch):
    """Stand-ins for the reading, cleaning and term modules, so the protocol's caching is tested on its own."""
    monkeypatch.setattr(
        io,
        "read_file",
        lambda data, fmt, name, row, chosen: Table(pd.read_csv(BytesIO(data)), {}, {"firstRow": 2, "csv": COMMAS}),
    )
    monkeypatch.setattr(
        column_recipes, "column_meta", lambda table: [{"name": c, "kind": "numeric"} for c in table.frame]
    )
    monkeypatch.setattr(clean, "apply_pipeline", lambda frame, blocks: (frame, []))
    monkeypatch.setattr(terms, "build_terms", lambda frame, recipes: (frame, []))


def load() -> str:
    return ask("loadDataset", {"name": "wage.csv", "format": "csv"}, data=memoryview(CSV))["result"]["hash"]


def pipeline(dataset: str, clean_blocks: list | None = None) -> dict:
    return ask(
        "applyPipeline", {"dataset": dataset, "firstRow": 2, "csv": COMMAS, "clean": clean_blocks or [], "terms": []}
    )["result"]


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
        io,
        "read_sample",
        lambda name: (sample, Table(pd.DataFrame({"wage": [3.1]}), {}, {"firstRow": 2, "csv": COMMAS})),
    )
    monkeypatch.setattr(column_recipes, "column_meta", lambda table: [])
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

    missing_pipeline = ask("healthCheck", {"panel": None, "key": key | {"pipeline": "f" * 64}})
    assert missing_pipeline["error"]["kind"] == "missing-pipeline"

    protocol._datasets.clear()
    protocol._frames.clear()
    assert ask("healthCheck", {"panel": None, "key": key})["error"]["kind"] == "missing-dataset"
    assert (
        ask("applyPipeline", {"dataset": dataset, "firstRow": 2, "csv": COMMAS, "clean": [], "terms": []})["error"][
            "kind"
        ]
        == "missing-dataset"
    )


def test_the_oldest_built_frame_goes_first_and_comes_back_when_resent(data_modules):
    dataset = load()
    blocks = [[{"id": f"b{i}", "enabled": True, "kind": "dropDuplicates", "params": {}}] for i in range(9)]
    keys = [pipeline(dataset, b) for b in blocks]
    first = {"dataset": dataset, "pipeline": keys[0]["pipelineHash"], "recipes": keys[0]["recipeHash"]}
    assert ask("healthCheck", {"panel": None, "key": first})["error"]["kind"] == "missing-pipeline"
    pipeline(dataset, blocks[0])
    assert ask("healthCheck", {"panel": None, "key": first})["ok"] is True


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
FE = SPEC | {"estimator": {"kind": "fe", "unit": "nr"}, "se": "cluster", "clusterBy": "nr"}
IV = SPEC | {"estimator": {"kind": "2sls", "endogenous": "educ", "instruments": ["motheduc", "fatheduc"]}}
IV_ASKED = {"spec": IV, "focus": "educ", "smallSample": False, "recipes": {}}


@pytest.mark.parametrize(
    ("type_", "payload", "where"),
    [
        ("applyPipeline", {"clean": [BAD_FILTER], "terms": []}, "clean[0].params.op"),
        ("applyPipeline", {"clean": [], "terms": [NO_POWER]}, "terms[0].params.power"),
        ("applyPipeline", {"clean": [], "terms": [NO_DUMMY_ID]}, "terms[0].params.dummies[0].id"),
        ("runTest", ASKED | {"test": {"kind": "joint", "terms": "educ"}, "recipes": {}}, "test.terms"),
        ("runTest", ASKED | {"test": {"kind": "reset"}}, "recipes"),
        *(
            (
                "runTest",
                ASKED | {"test": {"kind": "linear", "combination": [part], "value": 0}, "recipes": {}},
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
        ("diagnose", {"spec": {"outcome": "wage", "regressors": ["educ"], "se": "HC1"}}, "estimator"),
        ("diagnose", {"spec": SPEC | {"estimator": {"kind": "gmm"}}}, "estimator.kind"),
        ("diagnose", {"spec": SPEC | {"estimator": {"kind": "2sls", "instruments": ["z"]}}}, "estimator.endogenous"),
        ("diagnose", {"spec": IV | {"estimator": IV["estimator"] | {"instruments": []}}}, "estimator.instruments"),
        ("diagnose", {"spec": IV | {"estimator": IV["estimator"] | {"endogenous": "exper"}}}, "estimator.endogenous"),
        ("diagnose", {"spec": IV | {"se": "HC3"}}, "se"),
        ("estimate", IV_ASKED, "recorded"),
        ("estimate", IV_ASKED | {"recorded": [{"name": "lwage"}]}, "recorded[0].inputs"),
        ("diagnose", {"spec": FE | {"estimator": {"kind": "fe"}}}, "estimator.unit"),
        ("diagnose", {"spec": {**SPEC, "estimator": FE["estimator"], "se": "HC1"}}, "se"),
        ("runTest", ASKED | {"spec": FE, "test": {"kind": "hausman", "time": 1980}, "recipes": {}}, "test.time"),
        ("diagnose", {"spec": SPEC | {"estimator": {"kind": "re", "unit": "nr"}}}, "se"),
        ("healthCheck", {}, "panel"),
        ("healthCheck", {"panel": {"unit": "nr", "time": 1980}}, "panel.time"),
        ("fixedEffectsTerms", {"spec": FE}, "time"),
        ("fixedEffectsTerms", {"spec": FE, "time": 1980}, "time"),
        ("fixedEffectsTerms", {"spec": SPEC, "time": None}, "estimator"),
        ("panelShape", {"panel": None}, "panel"),
        ("panelShape", {"panel": {"unit": "", "time": None}}, "panel.unit"),
        ("panelShape", {"panel": {"unit": "nr", "time": "nr"}}, "panel.time"),
        ("panelShape", {"panel": {"unit": "nr"}}, "panel.time"),
        ("summarize", {"columns": [], "correlate": [], "scatter": [], "unit": ""}, "unit"),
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
    targets += [(built_from, "built_from"), (diagnose, "diagnose"), (clean, "health_check"), (summary, "summarize")]
    targets += [
        (iv, "diagnose"),
        (iv, "estimate"),
        (panel, "diagnose"),
        (panel_data, "panel_shape"),
        (panel, "fixed_effects_terms"),
    ]
    for module, name in targets:
        monkeypatch.setattr(module, name, unreachable)
    response = ask(
        type_,
        payload | ({"dataset": dataset, "firstRow": 2, "csv": COMMAS} if type_ == "applyPipeline" else {"key": key}),
    )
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
    asked = {
        "key": key,
        "spec": {
            "outcome": "lwage",
            "regressors": ["educ", "female", "femeduc"],
            "estimator": {"kind": "ols"},
            "se": "HC1",
        },
    }
    for small in (False, True):
        reset = ask("runTest", asked | {"smallSample": small, "test": {"kind": "reset"}, "recipes": {}})["result"]
        assert ("hc3" in reset) is small
    interaction = {"kind": "interaction", "term": "educ", "by": "female", "interaction": "femeduc"}
    response = ask("helper", asked | {"smallSample": False, "helper": interaction, "recipes": {}})
    assert [effect["at"] for effect in response["result"]["effects"]] == [pytest.approx(wage1.female.mean())]


def held_key() -> dict:
    dataset = load()
    held = pipeline(dataset)
    return {"dataset": dataset, "pipeline": held["pipelineHash"], "recipes": held["recipeHash"]}


JOINT = {"kind": "joint", "terms": ["educ"]}
LOGS = {"kind": "logs", "term": "educ"}


@pytest.mark.parametrize("estimator", ["fe", "re"])
@pytest.mark.parametrize(
    ("type_", "payload", "answers"),
    [
        ("estimate", {"smallSample": True, "focus": "educ", "recipes": {}}, "estimate"),
        ("runTest", {"smallSample": True, "test": JOINT, "recipes": {}}, "run_test"),
        ("runTest", {"smallSample": True, "test": {"kind": "jarqueBera"}, "recipes": {}}, "run_test"),
        ("runTest", {"smallSample": True, "test": {"kind": "hausman"}, "recipes": {}}, "hausman"),
        ("helper", {"smallSample": True, "helper": LOGS, "recipes": {}}, "helper"),
        ("diagnose", {}, "diagnose"),
    ],
)
def test_a_fixed_or_random_effects_model_is_never_answered_with_ols_numbers(
    data_modules, monkeypatch, estimator, type_, payload, answers
):
    monkeypatch.setattr(panel, answers, lambda *_, **__: {"from": answers})
    spec = FE | {"estimator": {"kind": estimator, "unit": "nr"}}
    assert ask(type_, payload | {"key": held_key(), "spec": spec})["result"] == {"from": answers}


@pytest.mark.parametrize(
    ("type_", "payload", "answers"),
    [
        ("estimate", {"smallSample": True, "focus": "educ", "recipes": {}, "recorded": []}, "estimate"),
        ("estimate", {"smallSample": True, "focus": "educ", "recipes": {}, "recorded": None}, "estimate"),
        ("runTest", {"smallSample": True, "test": JOINT, "recipes": {}}, "run_test"),
        ("runTest", {"smallSample": True, "test": {"kind": "overid"}, "recipes": {}}, "run_test"),
        ("runTest", {"smallSample": True, "test": {"kind": "endogeneity"}, "recipes": {}}, "run_test"),
        ("runTest", {"smallSample": True, "test": {"kind": "jarqueBera"}, "recipes": {}}, "run_test"),
        ("helper", {"smallSample": True, "helper": LOGS, "recipes": {}}, "helper"),
        ("diagnose", {}, "diagnose"),
    ],
)
def test_a_2sls_model_is_never_answered_with_ols_numbers(data_modules, monkeypatch, type_, payload, answers):
    monkeypatch.setattr(iv, answers, lambda *_, **__: {"from": answers})
    assert ask(type_, payload | {"key": held_key(), "spec": IV})["result"] == {"from": answers}


@pytest.mark.parametrize(
    ("type_", "payload"),
    [("estimate", {"recorded": []}), ("estimate", {"recorded": None}), ("diagnose", {}), ("runTest", {})],
)
@pytest.mark.parametrize(
    ("instruments", "says"),
    [(["exper"], "exper can't be an instrument. It is already in"), (["z", "z"], "z is an instrument twice.")],
)
def test_an_instrument_in_the_equation_or_named_twice_is_refused_by_every_request(
    data_modules, monkeypatch, wage1, type_, payload, instruments, says
):
    """Looked at or not: the engine can't estimate with it, so it is the user's to fix and no fault of the app's."""
    monkeypatch.setattr(
        io,
        "read_file",
        lambda data, fmt, name, row, chosen: Table(wage1.assign(z=wage1.tenure), {}, {"firstRow": 2, "csv": COMMAS}),
    )
    spec = SPEC | {"regressors": ["educ", "exper"]}
    spec["estimator"] = {"kind": "2sls", "endogenous": "educ", "instruments": instruments}
    asked = {"key": held_key(), "spec": spec, "focus": "educ", "smallSample": False, "recipes": {}, "test": JOINT}
    error = ask(type_, asked | payload)["error"]
    assert (error["kind"], error.get("terms")) == ("bad-instrument", instruments[:1])
    assert error["message"].startswith(says)


@pytest.mark.parametrize("kind", ["overid", "endogeneity"])
@pytest.mark.parametrize(("spec", "says"), [(SPEC, "this model has none"), (FE, "")])
def test_a_test_of_the_instruments_is_refused_on_a_model_without_them(data_modules, spec, says, kind):
    response = ask("runTest", ASKED | {"key": held_key(), "spec": spec, "test": {"kind": kind}, "recipes": {}})
    assert response["error"]["kind"] == "bad-request" and says in response["error"]["message"]


def test_an_instrument_is_judged_on_the_models_frame_by_every_recorded_recipe(data_modules, monkeypatch):
    monkeypatch.setattr(iv, "judge_instrument", lambda frame, *asked, **read: seen.append((len(frame), *asked, read)))
    seen, recipes = [], {"lwage": {"kind": "log", "inputs": ["wage"], "params": {}}}
    recorded = [{"name": "lwage", "inputs": ["wage"]}]
    asked = {"key": held_key(), "spec": IV, "instrument": "fatheduc", "recipes": recipes, "recorded": recorded}
    assert ask("judgeInstrument", asked) == {"id": "r1", "ok": True, "result": None}
    assert ask("judgeInstrument", asked | {"recorded": None})["ok"]
    square = {"id": "s", "name": "educsq", "kind": "power", "inputs": ["educ"], "params": {"power": 2}}
    key = asked["key"]
    built = ask(
        "applyPipeline", {"dataset": key["dataset"], "firstRow": 2, "csv": COMMAS, "clean": [], "terms": [square]}
    )["result"]
    assert ask("judgeInstrument", asked | {"key": key | {"recipes": built["recipeHash"]}})["ok"]
    read = [{"recorded": recorded}, {"recorded": None}, {"recorded": recorded, "recipes": [square]}]
    assert seen == [(3, IV, "fatheduc", {"recipes": [], "columns": recipes} | each) for each in read]
    for wrong in ({"instrument": "huseduc"}, {"instrument": ""}, {"spec": SPEC}, {"recorded": [{}]}, {"recipes": None}):
        assert ask("judgeInstrument", asked | wrong).get("error", {}).get("kind") == "bad-request"
    del asked["recorded"]
    assert ask("judgeInstrument", asked)["error"]["kind"] == "bad-request"


def test_fixed_effects_terms_are_asked_of_the_models_frame_with_the_panels_time(data_modules, monkeypatch):
    monkeypatch.setattr(panel, "fixed_effects_terms", lambda frame, spec, time: {"asked": [len(frame), spec, time]})
    for time in ("year", None):
        asked = ask("fixedEffectsTerms", {"key": held_key(), "spec": FE, "time": time})
        assert asked["result"] == {"asked": [3, FE, time]}


def nested_on(key: dict, spec: dict, against: dict) -> dict:
    run = {"runId": "A", "spec": against, "pipelineHash": key["pipeline"], "recipeHash": key["recipes"]}
    test = {"kind": "nested", "against": run}
    return ask("runTest", {"key": key, "smallSample": False, "spec": spec, "test": test, "recipes": {}})


def test_a_nested_test_needs_one_estimator_in_both_runs(data_modules, monkeypatch):
    key = held_key()
    monkeypatch.setattr(panel, "run_test", lambda *_, smaller, **__: {"rows": len(smaller)})
    assert nested_on(key, FE, FE)["result"] == {"rows": 3}
    monkeypatch.setattr(iv, "run_test", lambda *_, smaller, **__: {"rows": len(smaller)})
    turned = IV | {"estimator": IV["estimator"] | {"instruments": ["fatheduc", "motheduc"]}}
    assert nested_on(key, IV, turned)["result"] == {"rows": 3}
    fewer = IV | {"estimator": IV["estimator"] | {"instruments": ["fatheduc"]}}
    both = IV | {"regressors": ["educ", "exper"]}
    other = both | {"estimator": IV["estimator"] | {"endogenous": "exper"}}
    others = [(FE, SPEC), (SPEC, FE), (FE, FE | {"estimator": {"kind": "re", "unit": "nr"}})]
    others += [(IV, SPEC), (IV, fewer), (both, other)]
    for spec, against in others:
        assert nested_on(key, spec, against).get("error") == {
            "kind": "bad-request",
            "message": "The runs use different estimators or instruments, so an F test can't compare them.",
        }


@pytest.mark.parametrize(
    ("spec", "read"),
    [
        (SPEC | {"regressors": ["educ", "exper"]}, {"wage", "educ", "exper"}),
        (FE | {"clusterBy": "exper"}, {"exper", FE["estimator"]["unit"], FE["outcome"], *FE["regressors"]}),
        (IV, {IV["outcome"], *IV["regressors"], *IV["estimator"]["instruments"]}),
    ],
)
def test_the_smaller_runs_frame_is_read_under_the_bigger_runs_names(spec, read):
    names = sorted(read)
    frame = pd.DataFrame({name: [i] for i, name in enumerate([*names, "unread"])})
    assert protocol._as_named(frame, spec, []) is frame
    first, last = names[0], names[-1]
    was = [{"name": first, "was": "unread"}, {"name": last, "was": first}]
    named = protocol._as_named(frame, spec, was)
    values = {name: i for i, name in enumerate(names)} | {first: len(names), last: 0}
    assert named.iloc[0].to_dict() == values


def test_a_test_of_two_runs_either_side_of_a_rename_is_the_test_without_it(wooldridge_data):
    """The smaller run called educ x and tenure educ, so by name alone the bigger one would add other terms."""
    frame = wooldridge_data("wage1")[["lwage", "educ", "exper", "tenure", "numdep"]].rename(columns={"numdep": "x"})
    data = frame.to_csv(index=False).encode()
    dataset = ask("loadDataset", {"name": "w.csv", "format": "csv"}, data=data)["result"]["hash"]
    blocks = [("x", "numdep"), ("educ", "x"), ("tenure", "educ")]
    clean = [{"id": old, "enabled": True, "kind": "rename", "params": {"from": old, "to": new}} for old, new in blocks]
    plain, renamed = pipeline(dataset), pipeline(dataset, clean)
    spec = {"outcome": "lwage", "regressors": ["educ", "exper", "tenure"], "estimator": {"kind": "ols"}, "se": "HC1"}
    key = {"dataset": dataset, "pipeline": plain["pipelineHash"], "recipes": plain["recipeHash"]}

    def tested(held: dict, **extra) -> dict:
        against = {"runId": "A", "spec": spec | {"regressors": ["educ"]}, **extra}
        against |= {"pipelineHash": held["pipelineHash"], "recipeHash": held["recipeHash"]}
        test = {"kind": "nested", "against": against}
        return ask("runTest", {"key": key, "smallSample": False, "spec": spec, "test": test, "recipes": {}})

    without = tested(plain)["result"]
    assert without["terms"] == ["exper", "tenure"]
    assert tested(renamed, renamed=[{"name": "educ", "was": "x"}])["result"] == without
    assert "educ has different values" in tested(renamed)["error"]["message"]
    for malformed in ([], [{"name": "educ"}], [{"name": "educ", "was": 1}]):
        assert "malformed request" in tested(renamed, renamed=malformed)["error"]["message"]


def test_the_hausman_test_is_refused_on_an_ols_model(data_modules):
    response = ask("runTest", ASKED | {"key": held_key(), "test": {"kind": "hausman"}, "recipes": {}})
    assert response["error"]["kind"] == "bad-request"


def test_repeated_rows_are_looked_for_only_with_a_declared_time_column(data_modules, monkeypatch):
    key = held_key()
    found = {"count": 2, "rows": [0, 1], "handled": False}
    monkeypatch.setattr(panel_data, "repeated_rows", lambda *_: found)
    for declared in (None, {"unit": "educ", "time": None}):
        repeats = ask("healthCheck", {"key": key, "panel": declared})["result"]["repeats"]
        assert repeats == {"count": 0, "rows": [], "handled": False}
    assert ask("healthCheck", {"key": key, "panel": {"unit": "educ", "time": "wage"}})["result"]["repeats"] == found


def test_summarize_says_whether_each_column_changes_within_a_unit_only_when_asked_about_one(data_modules, monkeypatch):
    monkeypatch.setattr(panel_data, "constant_within", lambda _, names, unit: {name: name == unit for name in names})
    columns = [{"name": "wage", "kind": "numeric"}, {"name": "educ", "kind": "categorical"}]
    payload = {"key": held_key(), "columns": columns, "correlate": [], "scatter": []}
    asked = ask("summarize", payload | {"unit": "educ"})["result"]["columns"]
    assert [column["unitConstant"] for column in asked] == [False, True]
    assert all("unitConstant" not in column for column in ask("summarize", payload)["result"]["columns"])


@pytest.mark.parametrize("kind", ["ols", "fe", "re", "2sls"])
def test_a_test_of_an_extra_gap_words_its_null_by_the_loaded_columns_recipe(wooldridge_data, kind):
    """black never changes within a worker, so fixed effects hold it."""
    frame = wooldridge_data("wagepan")
    frame = frame.assign(both=frame.black * frame.union)
    dataset = ask("loadDataset", {"name": "w.csv", "format": "csv"}, data=frame.to_csv(index=False).encode())["result"][
        "hash"
    ]
    held = pipeline(dataset)
    regressors = ["both", "union", *(["black"] if kind != "fe" else [])]
    of = {"fe": {"unit": "nr"}, "re": {"unit": "nr"}, "2sls": {"endogenous": "union", "instruments": ["educ", "south"]}}
    estimator = {"kind": kind} | of.get(kind, {})
    spec = {"outcome": "lwage", "regressors": regressors, "estimator": estimator, "se": "cluster", "clusterBy": "nr"}
    key = {"dataset": dataset, "pipeline": held["pipelineHash"], "recipes": held["recipeHash"]}
    both = {"both": {"kind": "interaction", "inputs": ["black", "union"], "params": {}}}
    asked = {"key": key, "spec": spec, "smallSample": False, "test": {"kind": "joint", "terms": ["both"]}}
    same = "The gap between union = 1 and union = 0 is the same at black = 1 as at black = 0"
    for recipes, null in ((both, same), ({}, "both = 0")):
        assert ask("runTest", asked | {"recipes": recipes})["result"]["hypothesis"] == null
    against = {"runId": "A", "spec": spec | {"regressors": regressors[1:]}}
    against |= {"pipelineHash": key["pipeline"], "recipeHash": key["recipes"]}
    nested = asked | {"test": {"kind": "nested", "against": against}, "recipes": both}
    assert ask("runTest", nested)["result"]["hypothesis"] == same


@pytest.mark.parametrize(("export", "head"), [("exportPython", "# -*- coding"), ("exportStata", "* Ceteris do-file")])
def test_each_export_answers_its_script_and_refuses_a_project_that_isnt_one(export, head):
    project = {"name": "Wages", "datasets": [], "threads": [], "runs": [], "pipelines": {}, "recipes": {}}
    assert ask(export, {"project": project})["result"]["script"].startswith(head)
    assert ask(export, {"project": "Wages"})["error"]["kind"] == "bad-request"
