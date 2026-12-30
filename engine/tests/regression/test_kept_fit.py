"""The fit that requests about one model share: every answer read from it is, to the last bit, the one a fresh fit
gives, whatever model, data, filter or term the request before it was about."""

import json
from itertools import product

import numpy as np
import pandas as pd
import pytest
from conftest import COMMAS

from ceteris_engine import protocol
from ceteris_engine.regression import estimate
from ceteris_engine.regression.estimators import SE_TYPES

X = ["a", "b", "copy", "year", "d"]
OLS = {"estimator": {"kind": "ols"}}
KINDS = [
    {"type": "diagnose", "se": "HC1"},  # first, as it alone names each row
    *({"type": "estimate", "se": se} for se in SE_TYPES),
    *(
        {"type": "runTest", "se": "HC1", "test": {"kind": kind}}
        for kind in ("reset", "breuschPagan", "white", "jarqueBera")
    ),
    {"type": "runTest", "se": "cluster", "test": {"kind": "reset"}},
    {"type": "runTest", "se": "HC3", "test": {"kind": "joint", "terms": ["a", "year"]}},
    {"type": "helper", "se": "HC2", "helper": {"kind": "quadratic", "term": "a", "square": "power"}},
]


def ask(type_: str, payload: dict, data: bytes | None = None) -> str:
    return protocol.respond(json.dumps({"id": "r", "type": type_, "payload": payload}), data).decode()


def design(seed: int, near: float) -> pd.DataFrame:
    """near: how far apart, in SDs, a and its copy are."""
    rng = np.random.default_rng(seed)
    n = 60
    frame = pd.DataFrame({"a": rng.normal(size=n), "b": rng.normal(size=n) * 1e3})
    frame["copy"] = frame["a"] + near * rng.normal(size=n)
    frame["year"] = rng.integers(1990, 2000, n)
    frame["d"] = rng.integers(0, 2, n)
    frame["y"] = frame["a"] + 0.5 * frame["d"] + rng.normal(size=n)
    frame["g"] = rng.integers(0, 12, n)
    frame.loc[1] = frame.loc[0]  # rows 0 and 1 are twins: a model without either has the same numbers
    return frame


def applied(dataset: str, clean: list = (), terms: list = ()) -> str:
    return ask(
        "applyPipeline", {"dataset": dataset, "firstRow": 2, "csv": COMMAS, "clean": list(clean), "terms": list(terms)}
    )


def loaded(frame: pd.DataFrame, clean: list = (), power: int = 2) -> dict:
    """The key of the frame loaded from its CSV, cleaned, with a raised to power as the term "power"."""
    meta = json.loads(ask("loadDataset", {"name": "f.csv", "format": "csv"}, frame.to_csv(index=False).encode()))
    term = {"id": "t", "name": "power", "kind": "power", "inputs": ["a"], "params": {"power": power}}
    dataset = meta["result"]["hash"]
    built = json.loads(applied(dataset, clean, [term]))["result"]
    return {"dataset": dataset, "pipeline": built["pipelineHash"], "recipes": built["recipeHash"]}


def models(frame: pd.DataFrame) -> list[tuple[dict, dict]]:
    """Models that differ in one thing each: a last digit of the data, a filter, the rows, a term, the terms' order."""

    def nudged(column: str) -> pd.DataFrame:
        other = frame.copy()
        other.loc[7, column] = np.nextafter(other.loc[7, column], np.inf)
        return other

    dropped = {"id": "f", "enabled": True, "kind": "filter", "params": {"column": "b", "op": "<", "value": 1e3}}
    key, every = loaded(frame), OLS | {"outcome": "y", "regressors": [*X, "power"]}
    return [
        (key, every),
        (loaded(nudged("a")), every),
        (loaded(nudged("y")), every),
        (loaded(frame.iloc[::-1]), every),
        (loaded(frame, [dropped]), every),
        (loaded(frame, power=3), every),
        (key, every | {"excludeRows": [0]}),
        (key, every | {"excludeRows": [1]}),
        (key, every | {"regressors": ["power", *X]}),
        (key, every | {"regressors": ["a", "b", "year", "d", "power"]}),
        (key, every | {"outcome": "b", "regressors": ["a", "copy", "year", "d", "power"]}),
    ]


def request(model: tuple[dict, dict], kind: dict) -> str:
    key, spec = model
    kind = dict(kind)
    type_, se = kind.pop("type"), kind.pop("se")
    payload = {"key": key, "spec": spec | {"se": se} | ({"clusterBy": "g"} if se == "cluster" else {}), **kind}
    if type_ != "diagnose":
        payload |= {"smallSample": True}
    if type_ in ("estimate", "helper", "runTest"):
        payload |= {"recipes": {}}
    if type_ == "estimate":
        payload |= {"focus": "a", "recorded": []}
    return ask(type_, payload)


@pytest.fixture
def fits(monkeypatch) -> list:
    """How many fits were held as each model was fitted from scratch."""
    made, settled = [], estimate.settled
    monkeypatch.setattr(estimate, "settled", lambda *args: (made.append(len(estimate._kept)), settled(*args))[1])
    return made


@pytest.mark.parametrize(("seed", "near"), [(1, 1.0), (2, 1e-7), (3, 1e-9)])
def test_every_answer_after_any_other_model_is_the_fresh_one_to_the_last_bit(seed, near):
    asked = models(design(seed, near))
    fresh = {}
    for (i, model), (j, kind) in product(enumerate(asked), enumerate(KINDS)):
        estimate.forget()
        fresh[i, j] = request(model, kind)
    answers = {tuple(fresh[i, j] for j in range(len(KINDS))) for i in range(len(asked))}
    assert len(answers) == len(asked), "a stale fit shows only where the models' answers differ"
    assert sum('"ok":true' in answer for answer in fresh.values()) > 0.8 * len(fresh)
    rng = np.random.default_rng(seed)
    for before, after in product(range(len(asked)), repeat=2):
        for j in (0, rng.integers(1, len(KINDS))):
            request(asked[before], KINDS[rng.integers(0, len(KINDS))])
            assert request(asked[after], KINDS[j]) == fresh[after, j], (before, after, KINDS[j])


@pytest.mark.parametrize("near", [1.0, 1e-9])
def test_every_answer_about_one_model_shares_one_fit(near, fits):
    model, *_ = models(design(1, near))
    for kind in KINDS:
        request(model, kind)
    assert len(fits) == 1


def test_models_that_share_a_fit_read_the_effect_at_the_means_of_their_own_rows(fits):
    """Rows 0 and 1 differ only in w, which the model holds through a times w alone, and a is 0 in both."""
    frame = design(1, 1.0)
    frame.loc[[0, 1], "a"] = 0.0
    frame["w"] = 1 + np.random.default_rng(1).random(len(frame))
    product = {"id": "t", "name": "aw", "kind": "interaction", "inputs": ["a", "w"], "params": {}}
    dataset = loaded(frame)["dataset"]
    built = json.loads(applied(dataset, terms=[product]))["result"]
    key = {"dataset": dataset, "pipeline": built["pipelineHash"], "recipes": built["recipeHash"]}
    for kind in (KINDS[1], {"type": "helper", "se": "HC1", "helper": {"kind": "average", "term": "a"}}):
        rows = [(key, OLS | {"outcome": "y", "regressors": ["a", "b", "aw"], "excludeRows": [row]}) for row in (0, 1)]
        fresh = [(estimate.forget(), request(row, kind))[1] for row in rows]
        assert fresh[0] != fresh[1]
        assert all('"ok":true' in answer for answer in fresh)
        fits.clear()
        estimate.forget()
        assert [request(row, kind) for row in rows] == fresh
        assert len(fits) == 1


def test_only_the_last_model_is_kept_and_its_outcome_apart_from_the_frame(fits):
    first, second, *_ = models(design(1, 1.0))
    for model in (first, second):
        request(model, KINDS[1])
    assert len(estimate._kept) == 1
    assert fits == [0, 0], "the last one goes before the next takes its memory"
    y, _ = estimate._kept[0]
    assert y.base is None, "a view would hold every variable's rows"


def test_a_file_read_or_data_cleaned_anew_lets_the_fit_go():
    model, *_ = models(design(1, 1.0))
    for step in (
        lambda: ask("loadDataset", {"name": "f.csv", "format": "csv"}, b"p,q\n1,2\n"),
        lambda: ask("loadSample", {"name": "wage1"}),
        lambda: applied(model[0]["dataset"]),
    ):
        request(model, KINDS[1])
        assert estimate._kept
        assert '"ok":true' in step()
        assert not estimate._kept


def test_a_held_frame_sent_again_as_a_step_opens_keeps_the_fit():
    dataset = loaded(design(1, 1.0))["dataset"]
    built = json.loads(applied(dataset))["result"]
    key = {"dataset": dataset, "pipeline": built["pipelineHash"], "recipes": built["recipeHash"]}
    request((key, OLS | {"outcome": "y", "regressors": X}), KINDS[1])
    assert '"ok":true' in applied(dataset)
    assert estimate._kept


def test_nothing_can_change_the_kept_fit_in_place():
    model, *_ = models(design(1, 1e-9))
    request(model, KINDS[1])
    ((y, fit),) = estimate._kept
    for part in (y, *(part for part in fit if isinstance(part, np.ndarray))):
        with pytest.raises(ValueError, match="read-only"):
            part[0] = 0


def test_a_panel_or_2sls_answer_after_any_other_model_is_the_fresh_one_to_the_last_bit():
    """OLS on the instruments has the very numbers of a 2SLS model's first stage or reduced form, and lone is 1 in one
    row, which each refuses in its own words."""
    frame = design(1, 1.0)
    frame["lone"] = (frame.index == 5).astype(int)
    key, base = loaded(frame), {"outcome": "y", "regressors": ["a", "power", "b"]}

    def on_instruments(outcome: str, *instruments: str) -> dict:
        return OLS | {"outcome": outcome, "regressors": ["a", "power", *instruments]}

    def two_stage(*instruments: str) -> dict:
        return base | {"estimator": {"kind": "2sls", "endogenous": "b", "instruments": list(instruments)}}

    every = [
        {"type": "diagnose", "se": "classical"},
        *({"type": "estimate", "se": se} for se in ("classical", "cluster")),
    ]
    every += [{"type": "helper", "se": "cluster", "helper": {"kind": "quadratic", "term": "a", "square": "power"}}]
    every += [{"type": "runTest", "se": "cluster", "test": {"kind": "joint", "terms": ["a", "power"]}}]
    test = {"type": "runTest", "se": "classical"}
    hausman, iv = [test | {"test": {"kind": "hausman"}}], [{"kind": "overid"}, {"kind": "endogeneity"}]
    robust = [{"type": "estimate", "se": "HC1"}]
    instrumented = [*robust, *(test | {"test": kind} for kind in iv)]
    asked = [
        (spec, kind)
        for spec, own in [
            (OLS | base, robust),
            (base | {"estimator": {"kind": "fe", "unit": "g"}}, hausman),
            (base | {"estimator": {"kind": "re", "unit": "g"}}, hausman),
            (two_stage("copy", "year"), instrumented),
            (on_instruments("b", "copy", "year"), robust),
            (on_instruments("y", "copy", "year"), robust),
            (two_stage("copy", "lone"), []),
            (on_instruments("b", "copy", "lone"), []),
        ]
        for kind in [*every, *own]
    ]
    fresh = [(estimate.forget(), request((key, spec), kind))[1] for spec, kind in asked]
    ok = ['"ok":true' in answer for answer in fresh]
    assert all(ok[:-10])
    assert not any(ok[-10:])
    before = {str(spec): (spec, kind) for spec, kind in asked}  # each model's last answer
    for (earlier, first), ((spec, kind), answer) in product(before.values(), zip(asked, fresh, strict=True)):
        request((key, earlier), first)
        assert request((key, spec), kind) == answer, (earlier, first, spec, kind)
