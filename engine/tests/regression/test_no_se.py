"""A standard error the data can't give (section 8): exactly zero, so a computed one is rounding. test_fit.py judges the
rule against exact arithmetic; these are the models users meet it in, and every answer built from such an SE."""

import json

import numpy as np
import pandas as pd
import pytest

from ceteris_engine import protocol

SAMPLES = 150
REGIONS = ["d1", "d2", "d3"]


def never_in_two_groups(rng: np.random.Generator) -> pd.DataFrame:
    """200 people in four groups: a 0/1 outcome that is 0 for everyone in the base group and in d1's."""
    group = np.repeat(np.arange(4), 50)
    frame = pd.DataFrame({name: (group == i) * 1 for i, name in enumerate(REGIONS, 1)})
    return frame.assign(y=((group > 1) & (rng.random(200) < 0.4)) * 1)


def units(rng: np.random.Generator, outcome: str) -> pd.DataFrame:
    """40 units of 5 rows in four groups, and an outcome that never changes in the base group, or is also the same 0 for
    everyone in d1's."""
    unit = np.repeat(np.arange(40), 5)
    group = unit % 4
    frame = pd.DataFrame({name: (group == i) * 1 for i, name in enumerate(REGIONS, 1)})
    y = {
        "one figure in the base group": np.where(group == 0, 3.0, rng.normal(size=40)[unit] + rng.normal(size=200)),
        "0 in two groups": ((group > 1) & (rng.random(200) < 0.4)) * 1,
    }[outcome]
    return frame.assign(unit=unit, y=y)


def ask(kind: str, frame: pd.DataFrame, se: str, *, small_sample: bool = False, **payload) -> dict:
    """The answer to a request on frame, sent as the worker sends it, on the model of y on the groups."""

    def send(type_: str, body: dict, data: bytes | None = None) -> dict:
        return json.loads(protocol.respond(json.dumps({"id": "r", "type": type_, "payload": body}), data))

    file = frame.to_csv(index=False).encode()
    dataset = send("loadDataset", {"name": "groups.csv", "format": "csv"}, file)["result"]["hash"]
    built = send("applyPipeline", {"dataset": dataset, "clean": [], "terms": []})["result"]
    key = {"dataset": dataset, "pipeline": built["pipelineHash"], "recipes": built["recipeHash"]}
    spec = {"outcome": "y", "regressors": REGIONS, "se": se} | ({"clusterBy": "unit"} if se == "cluster" else {})
    return send(kind, {"key": key, "spec": spec, "smallSample": small_sample, **payload})


def estimated(frame: pd.DataFrame, se: str, **options) -> dict[str, dict]:
    answer = ask("estimate", frame, se, focus="d1", recipes={}, **options)
    assert answer["ok"], answer["error"]
    return {coef["term"]: coef for coef in answer["result"]["coefs"]}


@pytest.mark.parametrize("se", ["HC0", "HC1", "HC2", "HC3"])
def test_a_coefficient_whose_robust_se_is_zero_is_never_a_result(se):
    """d1's coefficient is 0 and its robust SE is 0, so a t made of the two is rounding over rounding."""
    rng = np.random.default_rng(1)
    for _ in range(SAMPLES):
        frame = never_in_two_groups(rng)
        coefs = estimated(frame, se)
        for term in ("const", "d1"):
            assert coefs[term].keys() == {"term", "estimate", "unavailable", "classicalSe"}, coefs[term]
            assert abs(coefs[term]["estimate"]) < 1e-12 and coefs[term]["classicalSe"] > 0.01
        for term in ("d2", "d3"):
            assert coefs[term]["t"] > 1 and "conclusion" in coefs[term]
        test = {"kind": "linear", "combination": [{"term": "d1", "weight": 1}], "value": 0}
        assert ask("runTest", frame, se, test=test).get("error", {}).get("kind") == "no-test"


@pytest.mark.parametrize(
    ("outcome", "without"), [("one figure in the base group", {"const"}), ("0 in two groups", {"const", "d1"})]
)
def test_a_group_whose_outcome_never_changes_never_gets_a_clustered_model_refused(outcome, without):
    rng = np.random.default_rng(2)
    for _ in range(SAMPLES):
        coefs = estimated(units(rng, outcome), "cluster")
        assert {term for term, coef in coefs.items() if "unavailable" in coef} == without
        assert all(("conclusion" in coef) == (term not in without) for term, coef in coefs.items())
