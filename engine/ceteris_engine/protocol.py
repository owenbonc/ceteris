"""The engine's entry point: a request envelope in, exactly one response envelope out (SPEC §8).

The engine keeps no state that matters. It caches datasets by the SHA-256 of their bytes and built frames by
(dataset, pipeline, recipe) hashes; a request naming something it no longer holds gets missing-dataset or
missing-pipeline, and the client re-sends it. It holds the last model's fit too (estimate.sample). Every request is
idempotent. Cached frames are shared, so the modules this dispatches to never mutate the frames they are given.
"""

import base64
import hashlib
import json
import platform
import re
import sys
import time
import traceback
from collections import OrderedDict
from collections.abc import Callable
from typing import Any, NamedTuple

_started = time.perf_counter()
import numpy  # noqa: E402
import pandas  # noqa: E402
import patsy  # noqa: E402
import scipy  # noqa: E402
import statsmodels  # noqa: E402
import statsmodels.api  # noqa: E402  loaded here so init reports what the libraries cost

_LOAD_MS = (time.perf_counter() - _started) * 1000

from . import EngineError, built_from, clean, column_recipes, export, export_stata, io, panel_data, summary, terms  # noqa: E402
from .contracts import BuiltColumn, BuiltFromFocusResult, CleanBlock, ColumnRecipe, Panel, Table, TermRecipe  # noqa: E402
from .regression import diagnose, estimate, iv, panel, refine  # noqa: E402

FORMATS = ("csv", "xlsx", "xls", "dta")
SAMPLES = ("wage1", "wage2", "gpa1", "hprice1", "ceosal1", "401ksubs", "wagepan", "crime4", "mroz", "card")
SE_TYPES = ("classical", "HC0", "HC1", "HC2", "HC3", "cluster")
DIAGNOSTICS = ("reset", "breuschPagan", "white", "jarqueBera")
INSTRUMENT_TESTS = ("overid", "endogeneity")
RESTRICTIONS = ("joint", "linear", "restrictions")
_SHA256 = re.compile(r"[0-9a-f]{64}")
# shortcut: a fixed count of built frames, not a memory budget; measure memory with 100k-row datasets before raising it.
_FRAMES_KEPT = 8


class _Dataset(NamedTuple):
    table: Table
    name: str
    format: str
    # The first data row the load asked for, null for the one the file gives (5.1).
    asked: int | None = None
    # Whether reading it chose its separator, rather than took the one a project holds.
    chose: bool = True


class _Frame(NamedTuple):
    frame: pandas.DataFrame
    blocks: list[CleanBlock]
    recipes: list[TermRecipe]


# shortcut: datasets are never evicted; a project holds a handful, each re-sendable from its file.
_datasets: dict[str, _Dataset] = {}
_frames: OrderedDict[tuple[str, str, str], _Frame] = OrderedDict()


def content_hash(value: Any) -> str:
    """SHA-256 of canonical JSON: the one hashing of pipelines and recipes, so a run's snapshots are found by it."""
    text = json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)
    return hashlib.sha256(text.encode()).hexdigest()


def respond(text: str, data: Any = None) -> bytes:
    """The worker's call: a request envelope as JSON in, its response envelope as JSON's bytes out.

    data: a file's bytes for loadDataset, which travel beside the JSON as a buffer.
    """
    try:
        request = json.loads(text)
    except json.JSONDecodeError:
        request = None
    if data is not None and isinstance(request, dict) and isinstance(request.get("payload"), dict):
        request["payload"]["bytes"] = data
    response = handle(request)
    try:
        return _dumps(response)
    except Exception as error:
        return _dumps(_fault(response["id"], error))


def handle(request: Any) -> dict[str, Any]:
    request_id = request.get("id") if isinstance(request, dict) else None
    request_id = request_id if isinstance(request_id, str) else ""
    try:
        if not request_id:
            raise EngineError("bad-request", "Every request needs an id, a type and a payload.")
        handler = _HANDLERS.get(request.get("type"))
        if handler is None:
            raise EngineError("bad-request", f"The engine has no request called {request.get('type')!r}.")
        payload = request.get("payload")
        if not isinstance(payload, dict):
            raise EngineError("bad-request", "A request's payload must be an object.")
        result = handler(payload)
        term = _non_finite(result)
        if term is not None:
            raise EngineError(
                "bad-request",
                "The answer holds a number too large, too close to zero or undefined to state"
                f"{f' for {term}' if term else ''}. Rescale the model's variables so their values lie nearer 1, or "
                "leave out the one that is far off.",
            )
        return {"id": request_id, "ok": True, "result": result}
    except EngineError as error:
        body = error.body()
        if error.kind == "unreadable-file" and error.__cause__ is not None:
            body["fault"] = _place(error.__cause__)
        return {"id": request_id, "ok": False, "error": body}
    except Exception as error:
        return _fault(request_id, error)


def _fault(request_id: str, error: Exception) -> dict[str, Any]:
    return {"id": request_id, "ok": False, "error": {"kind": "internal", "fault": _place(error)}}


def _place(error: BaseException) -> str:
    """An error's type and the code it came through, never its text: it can quote the data or a number rule 5 hides."""
    return f"{type(error).__name__}\n{''.join(traceback.format_tb(error.__traceback__))}"


def _non_finite(value: Any) -> str | None:
    """None when every number in value is finite, which JSON needs (section 8); otherwise the term the first other
    number belongs to, or "" when it belongs to none. Names only, never a number (rule 5)."""
    if isinstance(value, float | numpy.floating):
        return None if numpy.isfinite(value) else ""
    if isinstance(value, dict):
        found = next((term for term in map(_non_finite, value.values()) if term is not None), None)
        own = value.get("term")
        return own if found == "" and isinstance(own, str) else found
    if isinstance(value, list | tuple):
        if all(type(item) is float or type(item) is int for item in value):
            return "" if not numpy.isfinite(numpy.asarray(value, dtype=float)).all() else None
        return next((term for term in map(_non_finite, value) if term is not None), None)
    return None


def _init(_: dict[str, Any]) -> dict[str, Any]:
    try:
        import pyodide  # type: ignore[import-not-found]

        pyodide_version = pyodide.__version__
    except ImportError:
        pyodide_version = None
    versions = {
        "python": platform.python_version(),
        "pyodide": pyodide_version,
        "numpy": numpy.__version__,
        "scipy": scipy.__version__,
        "pandas": pandas.__version__,
        "statsmodels": statsmodels.__version__,
        "patsy": patsy.__version__,
    }
    return {"versions": versions, "loadMs": _LOAD_MS}


def _load_dataset(p: dict[str, Any]) -> dict[str, Any]:
    name = _text(p, "name")
    fmt = _choice(p, "format", FORMATS)
    first_row = _first_row(p.get("firstRow"))
    saved = None if p.get("saved") is None else _object(p, "saved")
    chosen, shape = (_csv(saved), (_count(saved, "rows"), _list(saved, "columns"))) if saved else (None, None)
    if saved and (chosen is not None) != (fmt == "csv"):
        raise _bad("saved.csv", "a separator and an encoding for a CSV file and no other")
    digest = ""
    estimate.forget()
    try:
        data = _bytes(p, "bytes")
        digest = hashlib.sha256(data).hexdigest()
        kept = _datasets.get(digest)
        # Null asks for the row the file itself gives, which a dataset kept from another first row isn't.
        same = kept is not None and first_row in (kept.asked, kept.table.reading["firstRow"])
        same = same and (kept.table.reading["csv"] == chosen if saved else kept.chose)
        if kept and same:
            table, chose = kept.table, kept.chose
        else:
            table, chose = io.read_file(data, fmt, name, first_row, chosen), not saved
        if shape and shape != (len(table.frame), list(table.frame)):
            raise _other_data(name, *shape)
        return _keep(digest, _Dataset(table, name, fmt, first_row, chose))
    except EngineError as error:
        if shape and error.kind == "unreadable-file":
            raise _other_data(name, *shape) from error.__cause__
        raise
    except MemoryError:
        # Kept before its columns were read, it would hold the memory the next file needs.
        _datasets.pop(digest, None)
        _drop_frames(digest)
        raise EngineError(
            "unreadable-file",
            f"{name} is too large for the engine's memory. Try a file with fewer rows or columns.",
        ) from None


def _other_data(name: str, rows: int, columns: list[str]) -> EngineError:
    """A project's file that no longer gives the table its runs rest on, refused as one changed outside Ceteris is."""
    shape = f"{rows:,} row{'s' * (rows != 1)} and {len(columns):,} column{'s' * (len(columns) != 1)}"
    return EngineError(
        "unreadable-file",
        f"{name} no longer gives the {shape} it had when it was loaded. Every run on it would rest on other data, so "
        "Ceteris won't use it.",
    )


def _load_sample(p: dict[str, Any]) -> dict[str, Any]:
    name = _choice(p, "name", SAMPLES)
    estimate.forget()
    data, table = io.read_sample(name)
    meta = _keep(hashlib.sha256(data).hexdigest(), _Dataset(table, name.upper(), "sample"))
    # JSON carries the file's bytes as base64, for the project to keep in data/ like any loaded file.
    return {"meta": meta, "bytes": base64.b64encode(data).decode("ascii")}


def _keep(digest: str, dataset: _Dataset) -> dict[str, Any]:
    kept = _datasets.get(digest)
    if kept and _how(dataset) != _how(kept):
        _drop_frames(digest)
    _datasets[digest] = dataset
    return _meta(digest, dataset, dataset.table)


def _drop_frames(digest: str) -> None:
    for key in [key for key in _frames if key[0] == digest]:
        del _frames[key]


def _how(dataset: _Dataset) -> tuple[Any, Any]:
    """How the file was read: from which row, and split and decoded how."""
    return dataset.table.reading["firstRow"], dataset.table.reading["csv"]


def _meta(digest: str, dataset: _Dataset, table: Table) -> dict[str, Any]:
    return {
        "name": dataset.name,
        "format": dataset.format,
        "rows": len(table.frame),
        "hash": digest,
        "columns": column_recipes.column_meta(table),
        "reading": table.reading,
    }


def _compare_rows(p: dict[str, Any]) -> dict[str, Any]:
    a, b = _read_as(_object(p, "a")), _read_as(_object(p, "b"))
    return {"share": io.compare_rows(a.table.frame, b.table.frame)}


def _apply_pipeline(p: dict[str, Any]) -> dict[str, Any]:
    blocks = _kinds(p, "clean", _BLOCKS)
    recipes = _kinds(p, "terms", _RECIPES)
    digest = _hash(p, "dataset")
    first_row = _first_row(p.get("firstRow"))
    dataset = _read_as(p)
    # The first data row goes into the hash, so a frame of one reading of a file never answers for another.
    key = (digest, content_hash(blocks if first_row in (None, 2) else [first_row, *blocks]), content_hash(recipes))
    if key not in _frames:  # the app sends a held frame's pipeline again as a step opens
        estimate.forget()
    cleaned, effects = clean.apply_pipeline(dataset.table.frame, blocks)
    built, warnings = terms.build_terms(cleaned, recipes)
    _frames[key] = _Frame(built, blocks, recipes)
    _frames.move_to_end(key)
    while len(_frames) > _FRAMES_KEPT:
        _frames.popitem(last=False)
    return {
        "meta": _meta(digest, dataset, dataset.table._replace(frame=built)),
        "pipelineHash": key[1],
        "recipeHash": key[2],
        "effects": effects,
        "warnings": warnings,
    }


def _health_check(p: dict[str, Any]) -> Any:
    if "panel" not in p:
        raise _bad("panel", "the dataset's declaration or null")
    declared = None if p["panel"] is None else _panel(p)
    held = _frame(p)
    loaded = _dataset(_hash(_object(p, "key"), "dataset")).table.frame
    repeats = {"count": 0, "rows": [], "handled": False}
    if declared and declared["time"] is not None:
        repeats = panel_data.repeated_rows(loaded, held.blocks, declared)
    return clean.health_check(loaded, held.blocks) | {"repeats": repeats}


def _forget_frames(_: dict[str, Any]) -> None:
    """A frame's key doesn't say how its file was split, so none outlives the project it was built for."""
    _frames.clear()


def _suggest_panel(p: dict[str, Any]) -> Any:
    return panel_data.suggest_panel(_read_as(p).table)


def _panel_shape(p: dict[str, Any]) -> Any:
    declared = _panel(p)
    return panel_data.panel_shape(_frame(p).frame, declared)


def _rows(p: dict[str, Any]) -> Any:
    limit = _count(p, "limit")
    if not 1 <= limit <= 1000:
        raise EngineError("bad-request", "A page of rows holds 1 to 1000 rows.")
    positions = p.get("positions")
    if positions is not None and not (
        isinstance(positions, list) and all(type(n) is int and n >= 0 for n in positions)
    ):
        raise _bad("positions", "a list of row positions")
    return io.rows(_frame(p).frame, _count(p, "offset"), limit, positions)


def _summarize(p: dict[str, Any]) -> Any:
    columns = _list(p, "columns")
    if not all(
        isinstance(c, dict) and isinstance(c.get("name"), str) and isinstance(c.get("kind"), str) for c in columns
    ):
        raise EngineError("bad-request", "Each column to summarize needs a name and a kind.")
    correlate = _names(p, "correlate")
    pairs = _list(p, "scatter")
    if not all(isinstance(pair, list) and len(pair) == 2 and all(isinstance(n, str) for n in pair) for pair in pairs):
        raise EngineError("bad-request", "Each scatter plot needs two column names.")
    unit = _text(p, "unit") if "unit" in p else None
    frame = _frame(p).frame
    result = summary.summarize(frame, columns, correlate, [(x, y) for x, y in pairs])
    if unit is not None:
        constant = panel_data.constant_within(frame, [column["name"] for column in columns], unit)
        for column in result["columns"]:
            column["unitConstant"] = constant[column["name"]]
    return result


def _built_from_focus(p: dict[str, Any]) -> BuiltFromFocusResult:
    return built_from.built_from(_frame(p).frame, _names(p, "focus"), _names(p, "released"))


def _estimate(p: dict[str, Any]) -> Any:
    held = _frame(p)
    spec, small_sample = _spec(p, "spec"), _flag(p, "smallSample")
    read = {"focus": _text(p, "focus"), "recipes": held.recipes, "columns": _column_recipes(p)}
    if _is_panel(spec):
        return panel.estimate(held.frame, spec, **read)
    if _is_iv(spec):
        return iv.estimate(held.frame, spec, **read, recorded=_recorded(p))
    return estimate.estimate(held.frame, spec, small_sample=small_sample, **read)


def _judge_instrument(p: dict[str, Any]) -> None:
    held, spec, name = _frame(p), _spec(p, "spec"), _text(p, "instrument")
    if not _is_iv(spec) or name not in spec["estimator"]["instruments"]:
        raise _bad("instrument", "one of the instruments of a 2SLS model")
    read = {"recipes": held.recipes, "columns": _column_recipes(p), "recorded": _recorded(p)}
    iv.judge_instrument(held.frame, spec, name, **read)


def _fixed_effects_terms(p: dict[str, Any]) -> Any:
    spec = _spec(p, "spec")
    if spec["estimator"]["kind"] != "fe":
        raise _bad("estimator", "fixed effects")
    if "time" not in p:
        raise _bad("time", _TIME.what)
    _check(p["time"], _TIME, "time")
    return panel.fixed_effects_terms(_frame(p).frame, spec, time=p["time"])


def _same_estimator(a: dict[str, Any], b: dict[str, Any]) -> bool:
    """Whether two specs' estimators are one, instruments being a set (5.10)."""
    return all(a.get(key) == b.get(key) for key in {*a, *b} - {"instruments"}) and set(a.get("instruments", [])) == set(
        b.get("instruments", [])
    )


def _as_named(frame: pandas.DataFrame, spec: dict[str, Any], renamed: list[dict[str, str]]) -> pandas.DataFrame:
    """The frame with the columns spec reads under spec's names, renamed saying what the frame calls some of them. The
    others go, since a Rename can give one's name to another."""
    if not renamed:
        return frame
    was = {each["name"]: each["was"] for each in renamed}
    estimator = spec["estimator"]
    names = {spec["outcome"], *spec["regressors"], *estimator.get("instruments", [])}
    names |= {name for name in (estimator.get("unit"), spec.get("clusterBy")) if name is not None}
    called = {was.get(name, name): name for name in names}
    return frame[[column for column in frame.columns if column in called]].rename(columns=called)


def _run_test(p: dict[str, Any]) -> Any:
    test = _item(p.get("test"), "test", _TESTS)
    spec, small_sample, columns, held = _spec(p, "spec"), _flag(p, "smallSample"), _column_recipes(p), _frame(p)
    kind, read = test["kind"], {"recipes": held.recipes, "columns": columns}
    if kind == "hausman":
        if not _is_panel(spec):
            raise EngineError(
                "bad-request",
                "The Hausman test compares fixed and random effects, so it needs a model with one of them.",
            )
        return panel.hausman(held.frame, spec, time=test.get("time"))
    if kind != "nested" and _is_panel(spec):
        return panel.run_test(held.frame, spec, test, smaller=None, **read)
    if kind != "nested" and _is_iv(spec):
        return iv.run_test(held.frame, spec, test, smaller=None, **read)
    if kind in INSTRUMENT_TESTS:
        raise EngineError("bad-request", "This test is about a model's instruments, and this model has none.")
    if kind in DIAGNOSTICS:
        return diagnose.diagnostic_test(held.frame, spec, kind, small_sample=small_sample)
    if kind in RESTRICTIONS:
        return refine.restriction_test(held.frame, spec, test, small_sample=small_sample, **read)
    against = _object(test, "against")
    smaller_key = {"dataset": _hash(_object(p, "key"), "dataset")}
    smaller_key |= {"pipeline": _hash(against, "pipelineHash"), "recipes": _hash(against, "recipeHash")}
    smaller_spec = _spec(against, "spec")
    smaller = _as_named(_frame({"key": smaller_key}).frame, smaller_spec, against.get("renamed", []))
    if not _same_estimator(smaller_spec["estimator"], spec["estimator"]):
        raise EngineError(
            "bad-request", "The runs use different estimators or instruments, so an F test can't compare them."
        )
    if _is_panel(spec):
        return panel.run_test(held.frame, spec, test, smaller=smaller, **read)
    if _is_iv(spec):
        return iv.run_test(held.frame, spec, test, smaller=smaller, **read)
    return refine.nested_test(
        held.frame,
        spec,
        smaller,
        smaller_spec,
        against=_text(against, "runId"),
        small_sample=small_sample,
        **read,
    )


def _helper(p: dict[str, Any]) -> Any:
    request = _item(p.get("helper"), "helper", _HELPERS)
    spec, small_sample, columns, held = _spec(p, "spec"), _flag(p, "smallSample"), _column_recipes(p), _frame(p)
    if _is_panel(spec):
        return panel.helper(held.frame, spec, request, recipes=held.recipes, columns=columns)
    if _is_iv(spec):
        return iv.helper(held.frame, spec, request, recipes=held.recipes, columns=columns)
    return refine.helper(held.frame, spec, request, recipes=held.recipes, columns=columns, small_sample=small_sample)


def _diagnose(p: dict[str, Any]) -> Any:
    frame, spec = _frame(p).frame, _spec(p, "spec")
    module = panel if _is_panel(spec) else iv if _is_iv(spec) else diagnose
    return module.diagnose(frame, spec)


def _export_python(p: dict[str, Any]) -> dict[str, Any]:
    return {"script": export.export_python(_object(p, "project"))}


def _export_stata(p: dict[str, Any]) -> dict[str, Any]:
    return {"script": export_stata.export_stata(_object(p, "project"))}


_HANDLERS: dict[str, Callable[[dict[str, Any]], Any]] = {
    "init": _init,
    "loadDataset": _load_dataset,
    "loadSample": _load_sample,
    "compareRows": _compare_rows,
    "applyPipeline": _apply_pipeline,
    "forgetFrames": _forget_frames,
    "suggestPanel": _suggest_panel,
    "panelShape": _panel_shape,
    "healthCheck": _health_check,
    "rows": _rows,
    "summarize": _summarize,
    "builtFromFocus": _built_from_focus,
    "fixedEffectsTerms": _fixed_effects_terms,
    "judgeInstrument": _judge_instrument,
    "estimate": _estimate,
    "runTest": _run_test,
    "helper": _helper,
    "diagnose": _diagnose,
    "exportPython": _export_python,
    "exportStata": _export_stata,
}


def _dataset(digest: str) -> _Dataset:
    dataset = _datasets.get(digest)
    if dataset is None:
        raise EngineError("missing-dataset", "The engine no longer holds this dataset, so the app sends it again.")
    return dataset


def _read_as(p: dict[str, Any]) -> _Dataset:
    """The dataset p names as it says the project reads it: two projects can hold one file and read it differently
    (5.1)."""
    dataset = _dataset(_hash(p, "dataset"))
    if _how(dataset) != (_first_row(p.get("firstRow")), _csv(p)):
        raise EngineError("missing-dataset", "The engine holds this file read another way, so the app sends it again.")
    return dataset


def _csv(p: dict[str, Any]) -> dict[str, str] | None:
    """How p says a CSV file is split and decoded, None for another format."""
    if p.get("csv") is None:
        return None
    csv = _object(p, "csv")
    return {
        "separator": _choice(csv, "separator", tuple(io.SEPARATORS)),
        "encoding": _choice(csv, "encoding", io.ENCODINGS),
    }


def _first_row(value: Any) -> int | None:
    if value is not None and (type(value) is not int or value < 2):
        raise _bad("firstRow", "a row number of at least 2, or null")
    return value


def _frame(p: dict[str, Any]) -> _Frame:
    key = _object(p, "key")
    cache_key = (_hash(key, "dataset"), _hash(key, "pipeline"), _hash(key, "recipes"))
    _dataset(cache_key[0])
    held = _frames.get(cache_key)
    if held is None:
        raise EngineError(
            "missing-pipeline", "The engine no longer holds this cleaned data, so the app sends it again."
        )
    _frames.move_to_end(cache_key)
    return held


def _bad(field: str, what: str) -> EngineError:
    return EngineError("bad-request", f"The engine got a malformed request: {field} should be {what}.")


def _object(p: dict[str, Any], field: str) -> dict[str, Any]:
    value = p.get(field)
    if not isinstance(value, dict):
        raise _bad(field, "an object")
    return value


def _list(p: dict[str, Any], field: str) -> list[Any]:
    value = p.get(field)
    if not isinstance(value, list):
        raise _bad(field, "a list")
    return value


def _text(p: dict[str, Any], field: str) -> str:
    value = p.get(field)
    if not isinstance(value, str) or not value:
        raise _bad(field, "a non-empty string")
    return value


def _names(p: dict[str, Any], field: str) -> list[str]:
    value = _list(p, field)
    if not all(isinstance(name, str) and name for name in value):
        raise _bad(field, "a list of names")
    return value


def _flag(p: dict[str, Any], field: str) -> bool:
    value = p.get(field)
    if not isinstance(value, bool):
        raise _bad(field, "true or false")
    return value


def _count(p: dict[str, Any], field: str) -> int:
    value = p.get(field)
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise _bad(field, "a whole number of at least 0")
    return value


def _hash(p: dict[str, Any], field: str) -> str:
    value = p.get(field)
    if not isinstance(value, str) or not _SHA256.fullmatch(value):
        raise _bad(field, "a SHA-256 hash")
    return value


def _choice(p: dict[str, Any], field: str, options: tuple[str, ...]) -> str:
    value = p.get(field)
    if value not in options:
        raise _bad(field, "one of " + ", ".join(options))
    return value


def _bytes(p: dict[str, Any], field: str) -> bytes:
    value = p.get(field)
    if not isinstance(value, bytes | bytearray | memoryview):
        raise _bad(field, "the file's bytes")
    return bytes(value)


class _Is(NamedTuple):
    """A check on one value, and what the value should be, for the bad-request message."""

    ok: Callable[[Any], bool]
    what: str


class _Each(NamedTuple):
    """A list of at least one item, each of the shape."""

    shape: _Shape


# An object's shape maps each key to its check; a key ending in "?" may be left out.
type _Shape = _Is | _Each | dict[str, _Shape]


def _number(value: Any) -> bool:
    return isinstance(value, int | float) and not isinstance(value, bool) and abs(value) <= sys.float_info.max


def _one_of(*options: Any) -> _Is:
    return _Is(lambda value: value in options, "one of " + ", ".join(map(str, options)))


def _exactly(count: int) -> _Is:
    def ok(value: Any) -> bool:
        return isinstance(value, list) and len(value) == count and all(map(_NAME.ok, value))

    return _Is(ok, f"{count} names")


_NAME = _Is(lambda value: isinstance(value, str) and value != "", "a non-empty string")
_FLAG = _Is(lambda value: isinstance(value, bool), "true or false")
_NUMBER = _Is(_number, "a number")
_CELL = _Is(lambda value: isinstance(value, str) or _number(value), "a text or number value")
_HASH = _Is(lambda value: isinstance(value, str) and _SHA256.fullmatch(value) is not None, "a SHA-256 hash")
_NONZERO = _Is(lambda value: _number(value) and value != 0, "a non-zero number")
_COMBINATION = _Each({"term": _NAME, "weight": _NUMBER})
_DUMMY: dict[str, _Shape] = {"id": _NAME, "name": _NAME, "values": _Each(_CELL)}

# The shapes of model.ts's cleanBlock, termRecipe, testRequest, estimator and helperRequest, by kind.
_BLOCK: dict[str, _Shape] = {"id": _NAME, "enabled": _FLAG}
_BLOCKS: dict[str, dict[str, _Shape]] = {
    "dropMissing": _BLOCK | {"params": {"columns": _Each(_NAME)}},
    "filter": _BLOCK | {"params": {"column": _NAME, "op": _one_of("==", "!=", "<", "<=", ">", ">="), "value": _CELL}},
    "markMissing": _BLOCK | {"params": {"columns": _Each(_NAME), "values": _Each(_CELL)}},
    "readNumber": _BLOCK
    | {
        "params": {
            "columns": _Each(_NAME),
            "decimal": _one_of(".", ","),
            "thousands": _one_of(None, ",", ".", " ", "'"),
            "currency": _FLAG,
            "percent": _FLAG,
        }
    },
    "dropDuplicates": _BLOCK | {"params": {}},
    "rename": _BLOCK | {"params": {"from": _NAME, "to": _NAME}},
}
_RECIPE: dict[str, _Shape] = {"id": _NAME, "name": _NAME, "note?": _Is(lambda value: isinstance(value, str), "text")}
_RECIPES: dict[str, dict[str, _Shape]] = {
    "log": _RECIPE | {"inputs": _exactly(1), "params": {"dropNonPositive": _FLAG}},
    "power": _RECIPE | {"inputs": _exactly(1), "params": {"power": _one_of(2, 3)}},
    "interaction": _RECIPE | {"inputs": _exactly(2), "params": {}},
    "dummies": _RECIPE | {"inputs": _Each(_NAME), "params": {"dummies": _Each(_DUMMY), "base": _Each(_CELL)}},
    "rescale": _RECIPE | {"inputs": _exactly(1), "params": {"factor": _NONZERO}},
}
# model.ts's columnRecipe, by kind.
_COLUMN_RECIPES: dict[str, dict[str, _Shape]] = {
    "log": {"inputs": _exactly(1), "params": {}},
    "power": {"inputs": _exactly(1), "params": {"power": _one_of(2, 3)}},
    "interaction": {"inputs": _exactly(2), "params": {}},
    "dummies": {"inputs": _Each(_NAME), "params": {"values": _Each(_CELL)}},
    "rescale": {"inputs": _exactly(1), "params": {"factor": _NONZERO}},
    "other": {"inputs": _Each(_NAME), "params": {}},
}
_TESTS: dict[str, dict[str, _Shape]] = {kind: {} for kind in (*DIAGNOSTICS, *INSTRUMENT_TESTS)} | {
    "joint": {"terms": _Each(_NAME)},
    "linear": {"combination": _COMBINATION, "value": _NUMBER, "direction?": _one_of("+", "-")},
    "restrictions": {"restrictions": _Each({"combination": _COMBINATION, "value": _NUMBER})},
    # The nested run's spec gets _spec's own checks where it is used.
    "nested": {
        "against": {
            "runId": _NAME,
            "spec": {},
            "pipelineHash": _HASH,
            "recipeHash": _HASH,
            "renamed?": _Each({"name": _NAME, "was": _NAME}),
        }
    },
    "hausman": {"time?": _NAME},
}
_ESTIMATORS: dict[str, dict[str, _Shape]] = {
    "ols": {},
    "fe": {"unit": _NAME},
    "re": {"unit": _NAME},
    "2sls": {"endogenous": _NAME, "instruments": _Each(_NAME)},
}
_RECORDED: _Shape = {"name": _NAME, "inputs": _Each(_NAME)}
_TIME = _Is(lambda value: value is None or _NAME.ok(value), "a column's name or null")
_PANEL: _Shape = {"unit": _NAME, "time": _TIME}
_HELPERS: dict[str, dict[str, _Shape]] = {
    "logs": {"term": _NAME},
    "gap": {"term": _NAME},
    "average": {"term": _NAME},
    "quadratic": {"term": _NAME, "square": _NAME, "at?": _NUMBER},
    "interaction": {"term": _NAME, "by": _NAME, "interaction": _NAME, "at?": _Each(_NUMBER)},
}


def _check(value: Any, shape: _Shape, where: str) -> None:
    if isinstance(shape, _Is):
        if not shape.ok(value):
            raise _bad(where, shape.what)
    elif isinstance(shape, _Each):
        if not isinstance(value, list) or not value:
            raise _bad(where, "a list of at least one item")
        for i, item in enumerate(value):
            _check(item, shape.shape, f"{where}[{i}]")
    else:
        if not isinstance(value, dict):
            raise _bad(where, "an object")
        for key, expected in shape.items():
            name = key.removesuffix("?")
            if name != key and name not in value:
                continue
            _check(value.get(name), expected, f"{where}.{name}")


def _item(value: Any, where: str, shapes: dict[str, dict[str, _Shape]]) -> dict[str, Any]:
    """One block, recipe, test or helper: its kind, then the keys and types that kind requires."""
    _check(value, {"kind": _one_of(*shapes)}, where)
    _check(value, shapes[value["kind"]], where)
    return value


def _kinds(p: dict[str, Any], field: str, shapes: dict[str, dict[str, _Shape]]) -> list[dict[str, Any]]:
    items = _list(p, field)
    for i, item in enumerate(items):
        _item(item, f"{field}[{i}]", shapes)
    return items


def _column_recipes(p: dict[str, Any]) -> dict[str, ColumnRecipe]:
    """The request's recipes: the frame's columns that have recipes, by name, each with its recipe (5.1)."""
    recipes = _object(p, "recipes")
    for name, recipe in recipes.items():
        _item(recipe, f"recipes.{name}", _COLUMN_RECIPES)
    return recipes


def _panel(p: dict[str, Any]) -> Panel:
    declared = p.get("panel")
    _check(declared, _PANEL, "panel")
    if "time" not in declared or declared["time"] == declared["unit"]:
        raise _bad("panel.time", "null or another column than the unit")
    return declared


def _is_panel(spec: dict[str, Any]) -> bool:
    return spec["estimator"]["kind"] in ("fe", "re")


def _is_iv(spec: dict[str, Any]) -> bool:
    return spec["estimator"]["kind"] == "2sls"


def _recorded(p: dict[str, Any]) -> list[BuiltColumn] | None:
    """Every recipe the loaded columns have or had, without which no first stage is shown, or None for a model already
    looked at (P2.3)."""
    if "recorded" in p and p["recorded"] is None:
        return None
    recorded = _list(p, "recorded")
    for i, built in enumerate(recorded):
        _check(built, _RECORDED, f"recorded[{i}]")
    return recorded


def _spec(p: dict[str, Any], field: str) -> dict[str, Any]:
    spec = _object(p, field)
    _text(spec, "outcome")
    if not _names(spec, "regressors"):
        raise _bad("regressors", "at least one name")
    if (_choice(spec, "se", SE_TYPES) == "cluster") != ("clusterBy" in spec):
        raise _bad("clusterBy", "a column exactly when the SE type is cluster")
    if "clusterBy" in spec:
        _text(spec, "clusterBy")
    estimator = _item(spec.get("estimator"), "estimator", _ESTIMATORS)
    if _is_panel(spec) and spec["se"] not in ("classical", "cluster"):
        raise _bad("se", "classical or cluster for fixed and random effects")
    if _is_iv(spec):
        if spec["se"] not in ("classical", "HC1", "cluster"):
            raise _bad("se", "classical, HC1 or cluster for 2SLS")
        if estimator["endogenous"] not in spec["regressors"]:
            raise _bad("estimator.endogenous", "one of the regressors")
    if "excludeRows" in spec and not all(
        isinstance(row, int) and not isinstance(row, bool) and row >= 0 for row in _list(spec, "excludeRows")
    ):
        raise _bad("excludeRows", "a list of row positions")
    return spec


def _jsonable(value: Any) -> Any:
    if isinstance(value, numpy.generic):
        return value.item()
    raise TypeError(f"{type(value).__name__} is not a JSON value")


def _dumps(value: Any) -> bytes:
    return json.dumps(value, allow_nan=False, default=_jsonable, separators=(",", ":")).encode()
