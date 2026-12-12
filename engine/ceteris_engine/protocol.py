"""The engine's entry point: a request envelope in, exactly one response envelope out (SPEC §8).

The engine keeps no state that matters. It caches datasets by the SHA-256 of their bytes and built frames by
(dataset, pipeline, recipe) hashes; a request naming something it no longer holds gets missing-dataset or
missing-pipeline, and the client re-sends it. Every request is idempotent. Cached frames are shared, so the
modules this dispatches to never mutate the frames they are given.
"""

import hashlib
import json
import platform
import re
import time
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

from . import EngineError, clean, export, io, summary, terms  # noqa: E402
from .contracts import Table, TermRecipe  # noqa: E402
from .regression import diagnose, estimate, refine  # noqa: E402

FORMATS = ("csv", "xlsx", "dta")
SAMPLES = ("wage1", "wage2", "gpa1", "hprice1", "ceosal1", "401ksubs")
SE_TYPES = ("classical", "HC0", "HC1", "HC2", "HC3", "cluster")
BLOCKS = ("dropMissing", "filter", "markMissing", "dropDuplicates", "rename")
RECIPES = ("log", "power", "interaction", "dummies", "rescale")
DIAGNOSTICS = ("reset", "breuschPagan", "white", "jarqueBera")
RESTRICTIONS = ("joint", "linear", "restrictions")
HELPERS = ("logs", "quadratic", "interaction")
_SHA256 = re.compile(r"[0-9a-f]{64}")
# shortcut: a fixed count of built frames, not a memory budget; measure memory with 100k-row datasets before raising it.
_FRAMES_KEPT = 8


class _Dataset(NamedTuple):
    table: Table
    name: str
    format: str


class _Frame(NamedTuple):
    frame: pandas.DataFrame
    recipes: list[TermRecipe]


# shortcut: datasets are never evicted; a project holds a handful, each re-sendable from its file.
_datasets: dict[str, _Dataset] = {}
_frames: OrderedDict[tuple[str, str, str], _Frame] = OrderedDict()


def content_hash(value: Any) -> str:
    """SHA-256 of canonical JSON: the one hashing of pipelines and recipes, so a run's snapshots are found by it."""
    text = json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)
    return hashlib.sha256(text.encode()).hexdigest()


def respond(text: str, data: Any = None) -> str:
    """The worker's call: a request envelope as JSON in, its response envelope as JSON out.

    data: a file's bytes for loadDataset, which travel beside the JSON as a buffer.
    """
    try:
        request = json.loads(text)
    except json.JSONDecodeError:
        request = None
    if data is not None and isinstance(request, dict) and isinstance(request.get("payload"), dict):
        request["payload"]["bytes"] = bytes(data)
    response = handle(request)
    try:
        return _dumps(response)
    except (TypeError, ValueError) as error:
        body = {"kind": "internal", "message": f"The engine produced a result it can't send ({error})."}
        return _dumps({"id": response["id"], "ok": False, "error": body})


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
        return {"id": request_id, "ok": True, "result": handler(payload)}
    except EngineError as error:
        return {"id": request_id, "ok": False, "error": error.body()}
    except NotImplementedError as error:
        return {"id": request_id, "ok": False, "error": {"kind": "internal", "message": f"not implemented: {error}"}}
    except Exception as error:
        message = f"The engine hit an unexpected error ({type(error).__name__}: {error})."
        return {"id": request_id, "ok": False, "error": {"kind": "internal", "message": message}}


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
    data = _bytes(p, "bytes")
    fmt = _choice(p, "format", FORMATS)
    digest = hashlib.sha256(data).hexdigest()
    kept = _datasets.get(digest)
    table = kept.table if kept else io.read_file(data, fmt)
    return _keep(digest, _Dataset(table, _text(p, "name"), fmt))


def _load_sample(p: dict[str, Any]) -> dict[str, Any]:
    name = _choice(p, "name", SAMPLES)
    data, table = io.read_sample(name)
    return _keep(hashlib.sha256(data).hexdigest(), _Dataset(table, name.upper(), "sample"))


def _keep(digest: str, dataset: _Dataset) -> dict[str, Any]:
    _datasets[digest] = dataset
    return _meta(digest, dataset, dataset.table)


def _meta(digest: str, dataset: _Dataset, table: Table) -> dict[str, Any]:
    return {
        "name": dataset.name,
        "format": dataset.format,
        "rows": len(table.frame),
        "hash": digest,
        "columns": io.column_meta(table),
    }


def _compare_rows(p: dict[str, Any]) -> dict[str, Any]:
    a, b = _dataset(_hash(p, "a")), _dataset(_hash(p, "b"))
    return {"share": io.compare_rows(a.table.frame, b.table.frame)}


def _apply_pipeline(p: dict[str, Any]) -> dict[str, Any]:
    digest = _hash(p, "dataset")
    dataset = _dataset(digest)
    blocks = _kinds(p, "clean", BLOCKS)
    recipes = _kinds(p, "terms", RECIPES)
    cleaned, clean_warnings = clean.apply_pipeline(dataset.table.frame, blocks)
    built, term_warnings = terms.build_terms(cleaned, recipes)
    key = (digest, content_hash(blocks), content_hash(recipes))
    _frames[key] = _Frame(built, recipes)
    _frames.move_to_end(key)
    while len(_frames) > _FRAMES_KEPT:
        _frames.popitem(last=False)
    return {
        "meta": _meta(digest, dataset, Table(built, dataset.table.descriptions)),
        "pipelineHash": key[1],
        "recipeHash": key[2],
        "warnings": clean_warnings + term_warnings,
    }


def _health_check(p: dict[str, Any]) -> Any:
    return clean.health_check(_frame(p).frame)


def _rows(p: dict[str, Any]) -> Any:
    limit = _count(p, "limit")
    if not 1 <= limit <= 1000:
        raise EngineError("bad-request", "A page of rows holds 1 to 1000 rows.")
    return io.rows(_frame(p).frame, _count(p, "offset"), limit)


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
    return summary.summarize(_frame(p).frame, columns, correlate, [(x, y) for x, y in pairs])


def _estimate(p: dict[str, Any]) -> Any:
    return estimate.estimate(
        _frame(p).frame, _spec(p, "spec"), focus=_text(p, "focus"), small_sample=_flag(p, "smallSample")
    )


def _run_test(p: dict[str, Any]) -> Any:
    held, spec, small_sample = _frame(p), _spec(p, "spec"), _flag(p, "smallSample")
    test = _object(p, "test")
    kind = _choice(test, "kind", DIAGNOSTICS + RESTRICTIONS + ("nested",))
    if kind in DIAGNOSTICS:
        return diagnose.diagnostic_test(held.frame, spec, kind)
    if kind in RESTRICTIONS:
        return refine.restriction_test(held.frame, spec, test, small_sample=small_sample)
    against = _object(test, "against")
    smaller_key = {"dataset": _hash(_object(p, "key"), "dataset")}
    smaller_key |= {"pipeline": _hash(against, "pipelineHash"), "recipes": _hash(against, "recipeHash")}
    smaller = _frame({"key": smaller_key})
    return refine.nested_test(
        held.frame,
        spec,
        smaller.frame,
        _spec(against, "spec"),
        against=_text(against, "runId"),
        small_sample=small_sample,
    )


def _helper(p: dict[str, Any]) -> Any:
    held = _frame(p)
    request = _object(p, "helper")
    _choice(request, "kind", HELPERS)
    return refine.helper(
        held.frame, _spec(p, "spec"), request, recipes=held.recipes, small_sample=_flag(p, "smallSample")
    )


def _diagnose(p: dict[str, Any]) -> Any:
    return diagnose.diagnose(_frame(p).frame, _spec(p, "spec"))


def _export_python(p: dict[str, Any]) -> dict[str, Any]:
    return {"script": export.export_python(_object(p, "project"))}


_HANDLERS: dict[str, Callable[[dict[str, Any]], Any]] = {
    "init": _init,
    "loadDataset": _load_dataset,
    "loadSample": _load_sample,
    "compareRows": _compare_rows,
    "applyPipeline": _apply_pipeline,
    "healthCheck": _health_check,
    "rows": _rows,
    "summarize": _summarize,
    "estimate": _estimate,
    "runTest": _run_test,
    "helper": _helper,
    "diagnose": _diagnose,
    "exportPython": _export_python,
}


def _dataset(digest: str) -> _Dataset:
    dataset = _datasets.get(digest)
    if dataset is None:
        raise EngineError("missing-dataset", "The engine no longer holds this dataset, so the app sends it again.")
    return dataset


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


# Input checks: the TypeScript side validates with zod, and these keep a malformed request from reaching the modules.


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


def _kinds(p: dict[str, Any], field: str, kinds: tuple[str, ...]) -> list[dict[str, Any]]:
    items = _list(p, field)
    if not all(isinstance(item, dict) and item.get("kind") in kinds for item in items):
        raise _bad(field, "a list of items, each of kind " + ", ".join(kinds))
    return items


def _spec(p: dict[str, Any], field: str) -> dict[str, Any]:
    spec = _object(p, field)
    _text(spec, "outcome")
    if not _names(spec, "regressors"):
        raise _bad("regressors", "at least one name")
    if (_choice(spec, "se", SE_TYPES) == "cluster") != ("clusterBy" in spec):
        raise _bad("clusterBy", "a column exactly when the SE type is cluster")
    if "clusterBy" in spec:
        _text(spec, "clusterBy")
    if "excludeRows" in spec and not all(
        isinstance(row, int) and not isinstance(row, bool) and row >= 0 for row in _list(spec, "excludeRows")
    ):
        raise _bad("excludeRows", "a list of row positions")
    return spec


def _jsonable(value: Any) -> Any:
    if isinstance(value, numpy.generic):
        return value.item()
    raise TypeError(f"{type(value).__name__} is not a JSON value")


def _dumps(value: Any) -> str:
    return json.dumps(value, allow_nan=False, default=_jsonable, separators=(",", ":"))
