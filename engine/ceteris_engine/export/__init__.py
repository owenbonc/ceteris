"""The runnable Python script every project exports (5.10), as two files: analysis.py, the analysis for a student to
read, and ctrs_func.py beside it, the code its numbers come from.

ctrs_func.py is the same for every project: it carries the engine's own least squares and the rules on them
as source (_RULE) and repeats the rest of its semantics in plain pandas, scipy and statsmodels (script.py), without
importing ceteris_engine, so it runs without the app. analysis.py holds the project's recipes and specs, never a fitted
number: it reaches the file through the renderer, where rule 5 forbids hidden numbers.

Every value from the project reaches analysis.py's text through _literal or _comment, except a filter's comparison,
checked against the engine's own: the script is run and shared, and its names, labels and notes come from datasets and
users.
"""

import ast
import hashlib
import inspect
import json
import platform
import textwrap
from string import Template
from typing import Any

import numpy
import pandas
import patsy
import scipy
import statsmodels

from .. import EngineError
from ..clean import _OPS, LONG_WHOLE, comparable, held, meant, numbers_if_all, read_number, without
from ..contracts import CleanBlock, Project, TermRecipe
from ..described import PANEL_ESTIMATORS, Run, one_line, runs, stored_name
from ..io import (
    BOOLS,
    EXACT,
    PADDED,
    PADDED_CELL,
    PLAIN,
    SIGNS,
    TOO_LONG,
    as_number,
    as_text,
    bare,
    dates_of,
    excel_cell,
    filled,
    iso_dates,
    named,
    names_row,
    numbers_in,
    opened,
    padded,
    quoted,
    read_excel,
    read_separated,
    rows_above,
    unify,
    why_text,
    without_returns,
)
from ..panel_data import by_date
from ..regression.added_terms import (
    CELLS,
    TERMS,
    clear_powers,
    exact_sum,
    exactly_added,
    explained,
    lm_statistic,
    many_valued,
    pivots,
    powers_of_fitted,
    white_regressors,
    whole,
    with_powers,
)
from ..regression.estimate import (
    COLLINEAR,
    LAST_DIGITS,
    Sample,
    _named,
    collinear_error,
    collinear_sets,
    collinear_within,
    farthest,
    independent,
    listed,
    listed_rows,
    standardized,
)
from ..regression.identifying_units import identifying_units
from ..regression.inference import (
    centred,
    combined,
    decided_by_one,
    directions,
    raised,
    scored,
    solved,
    sound,
    stated,
    too_few_clusters,
    typed,
    wald_f,
    weighed,
)
from ..regression.iv import WEAK
from ..regression.least_squares import (
    ALONE,
    BLOCK_ROWS,
    CORRECT,
    FAR,
    LEFT,
    PASSES,
    REFIT,
    Ols,
    cleared,
    corrected,
    in_blocks,
    mean,
    missed,
    ols,
    orthonormal,
    over,
    passes,
    refined,
    scaled,
    settled,
)
from ..regression.panel import (
    _averages,
    _random_spread,
    _refuse_lone_rows,
    _results,
    _slopes,
    _unheld,
    between_units,
    scaled_frame,
    within_ols,
)
from ..regression.panel_ols import (
    between_ols,
    by_term,
    fixed_spread,
    lost_within,
    panel_ols,
    r_squareds,
    shares_kept,
    squared_correlation,
    two_product,
    two_sum,
    unit_averages,
    unit_spread,
    within_units,
)
from ..regression.reasons import almost_a_copy, no_f, no_se
from ..regression.two_stage import overidentified, second_stage, two_stage
from . import script

_CONSTANTS = {
    "ALONE": ALONE,
    "BLOCK_ROWS": BLOCK_ROWS,
    "CELLS": CELLS,
    "CORRECT": CORRECT,
    "FAR": FAR,
    "LEFT": LEFT,
    "PASSES": PASSES,
    "REFIT": REFIT,
    "TERMS": TERMS,
}
_CONSTANTS |= {"LAST_DIGITS": LAST_DIGITS, "COLLINEAR": COLLINEAR, "WEAK": WEAK}
_LIBRARIES = {"numpy": numpy, "scipy": scipy, "pandas": pandas, "statsmodels": statsmodels, "patsy": patsy}
_RULE = [scaled, in_blocks, mean, orthonormal, Ols, refined, ols, missed, over, passes, corrected, settled, cleared]
_RULE += [within_units, two_sum, two_product, unit_averages, lost_within, between_ols, panel_ols, unit_spread]
_RULE += [shares_kept, by_term, fixed_spread, squared_correlation, r_squareds, second_stage, two_stage]
_RULE += [overidentified, weighed, stated, raised, directions, scored]
_RULE += [sound, decided_by_one, combined, too_few_clusters, typed, centred, solved, wald_f, clear_powers, whole]
_RULE += [exact_sum, pivots, many_valued, exactly_added, powers_of_fitted, with_powers, white_regressors, explained]
_RULE += [lm_statistic, almost_a_copy, no_f, no_se]
_RULE += [standardized, collinear_sets, collinear_within, independent, listed, within_ols, scaled_frame, between_units]
_RULE += [identifying_units]
# Random effects' refusals, which stop a Hausman test of a model that fixed effects can estimate.
_RULE += [EngineError, Sample, listed_rows, farthest, _named, collinear_error, _slopes, _averages, _unheld, _results]
_RULE += [_random_spread, _refuse_lone_rows]
_READING = [
    read_separated,
    without_returns,
    bare,
    quoted,
    opened,
    rows_above,
    filled,
    names_row,
    named,
]
_READING += [why_text, padded, read_excel, excel_cell, numbers_in, as_number, unify, as_text, iso_dates, dates_of]
_READING += [comparable, held, meant, without, numbers_if_all, read_number, by_date]
# Pyodide loads python-calamine only for an Excel file, so the engine can't report it; tests/test_pins.py checks it.
CALAMINE = "0.6.2"

_LOADING = [script.load]
_REBUILDING = [script.mark_missing, script.read_as_numbers, script.dummy]
_RUNNING = [
    each
    for each in vars(script).values()
    if getattr(each, "__module__", None) == script.__name__ and each not in _LOADING + _REBUILDING
]

# What analysis.py can call from ctrs_func.py, and what it says of each name it does.
_VOCABULARY = {
    "load": "reads a dataset from data/ exactly as Ceteris loaded it",
    "comparable": "a column and a filter's value in a form that can be compared, dates as dates",
    "mark_missing": "makes the values given missing",
    "read_as_numbers": "reads text columns as numbers",
    "dummy": "1 in the group named, 0 outside it",
    "fit": "estimates a model by OLS",
    "iv_fit": "estimates a model by 2SLS, with its first stage and reduced form",
    "panel_fit": 'estimates a fixed effects ("fe") or random effects ("re") model',
    "estimate": "a run's coefficients with SEs, t statistics and p values, overall F and R-squared (none for 2SLS)",
    "effects": "the variable of interest's effect at the averages, per 1 percent or as an exact percentage, if any",
    "tested": "runs the test named, or says why it can't be run",
    "joint": "F test that these coefficients are all zero",
    "linear": "t test that a weighted sum of coefficients equals a value",
    "f_test": "F test of several restrictions together",
    "nested": "F test of the terms this model adds to a smaller one",
    "reset": "RESET test of the functional form",
    "breusch_pagan": "Breusch-Pagan test for heteroskedasticity",
    "white": "White test for heteroskedasticity, in its special form",
    "normality": "Jarque-Bera test that the errors are normal",
    "overid": "overidentification test: do the instruments agree with one another?",
    "endogeneity": "endogeneity test: do OLS and 2SLS differ?",
    "hausman": "Hausman test: do the fixed and random effects estimates differ?",
    "show": "prints a run's results",
}

OTHER_VERSION = (
    "Nothing was run: the ctrs_func.py beside this script isn't the version it was exported with, so its numbers "
    "might not match Ceteris's. Export the script from Ceteris again into this folder, which writes both files."
)

_OPENING = Template("""\
# -*- coding: utf-8 -*-
$title
#
# Ceteris wrote this from the project file. It reads each dataset from data/ exactly as Ceteris loaded it, rebuilds
# each run's Clean pipeline and built terms from the recipes that run used, re-estimates every run, reruns its tests
# and prints the results run by run. It needs only the libraries below and, in the same folder, two things:
#     ctrs_func.py, the app's own code: without it Python stops with "No module named 'ctrs_func'"
#     data/, the folder of that name in the project's .ctrs file or replication package, once unzipped
#
# Ceteris ran Python $python with these libraries; other versions can change the last digits of a result:
#     pip install $pins
$imports
# Every run's results by run id: its estimates, each test's result in the order the run lists its tests, and effects,
# the variable of interest's effect as Ceteris reads it, where that isn't its coefficient as it stands.
results = {}""")

_REPLICATION = Template("""\
# -*- coding: utf-8 -*-
# This is Ceteris's own code: how the app reads data, estimates models and runs tests. It is here so that the numbers
# match the app's exactly, and it is the same for every project.
# The analysis itself is in the script beside it, which imports what it uses from this file.

import csv
import json
import platform
import re
import sys
import warnings
from collections.abc import Callable
from datetime import date, datetime, timedelta
from fractions import Fraction
from io import BytesIO, TextIOWrapper
from math import frexp, fsum, gcd, lcm, sumprod
from pathlib import Path
from types import SimpleNamespace
from typing import Any, NamedTuple

import numpy as np
import pandas as pd
import patsy
import scipy
import statsmodels
import statsmodels.api as sm
from scipy import stats
from scipy.linalg import solve_triangular
from scipy.sparse.csgraph import connected_components
from statsmodels.stats.stattools import jarque_bera

# Names this file's contents: a script runs only on the version it was exported with.
VERSION = "$version"

PINNED = $versions
RUNNING = {
    "python": platform.python_version(),
    "numpy": np.__version__,
    "scipy": scipy.__version__,
    "pandas": pd.__version__,
    "statsmodels": statsmodels.__version__,
    "patsy": patsy.__version__,
}
for library, version in PINNED.items():
    if RUNNING[library] != version:
        warnings.warn(
            f"Ceteris used {library} {version} and this is {library} {RUNNING[library]}, so results may differ "
            "slightly.",
            stacklevel=1,
        )

# On Windows a file or a pipe takes only the system's own letters, and a name can hold any.
if isinstance(sys.stdout, TextIOWrapper):
    sys.stdout.reconfigure(errors="backslashreplace")

DATA = Path(__file__).resolve().parent / "data"


$loading


$reading


$rebuilding


$rule


$running
""")


def _versions() -> dict[str, str]:
    return {"python": platform.python_version()} | {name: lib.__version__ for name, lib in _LIBRARIES.items()}


def replication() -> str:
    """ctrs_func.py: every definition analysis.py runs on, pinned to the library versions the app uses."""
    return _replication(_replication_version())


def _replication_version() -> str:
    return hashlib.sha256(_replication("").encode()).hexdigest()[:12]


def _replication(version: str) -> str:
    return _REPLICATION.substitute(
        version=version,
        versions=json.dumps(_versions(), indent=4),
        loading=_source(_LOADING),
        reading="\n\n".join(
            [
                f"EXACT = {EXACT}\nBOOLS = {BOOLS}\nLONG_WHOLE = {LONG_WHOLE!r}\nPLAIN = {PLAIN!r}"
                f"\nPADDED = {PADDED!r}\nPADDED_CELL = {PADDED_CELL!r}\nSIGNS = {SIGNS!r}"
                f"\nTOO_LONG = {TOO_LONG!r}\n",
                _source(_READING),
            ]
        ),
        rebuilding=_source(_REBUILDING),
        rule="\n\n".join(
            [
                "\n".join(f"{name} = {value}" for name, value in _CONSTANTS.items()) + "\n",
                _source(_RULE),
            ]
        ),
        running=_source(_RUNNING),
    )


def export_python(project: Project) -> str:
    """analysis.py: rebuilds each run's pipeline and terms from their snapshots and re-estimates every run, by what
    ctrs_func.py defines."""
    parts: list[str] = []
    loaded: dict[str, str] = {}
    built: dict[tuple[str, str, str], str] = {}
    for run in sorted(runs(project), key=lambda run: run.estimand):
        meta = run.meta
        if run.index == 1:
            title = f"Estimand {run.estimand}: {run.thread['estimand']['text']}"
            on = f"On {meta['name']}. Each run below is one model Ceteris estimated, in the order it was made."
            parts += ["\n\n" + _comment(title), _comment(on)]
            if run.thread["smallSample"]:
                parts.append("# A model here had under 250 observations, so every unclustered OLS run carries HC3.")
        if meta["hash"] not in loaded:
            dataset = loaded[meta["hash"]] = f"dataset_{len(loaded) + 1}"
            fmt = "csv" if meta["format"] == "sample" else meta["format"]
            source = ", ".join(map(_literal, (meta["hash"], stored_name(meta), fmt, meta["reading"]["firstRow"])))
            source += "".join(f", {key}={_literal(value)}" for key, value in (meta["reading"]["csv"] or {}).items())
            parts.append(f"\n{dataset} = load({source})  {_comment(meta['name'])}")
        if run.frame not in built:
            built[run.frame] = f"frame_{len(built) + 1}"
            parts.append(_frame(built[run.frame], loaded[meta["hash"]], run.clean, run.terms))
        parts.append(_run(run, built[run.frame]))
    versions = _versions()
    pins = " ".join(f"{name}=={version}" for name, version in versions.items() if name != "python")
    if any(dataset["meta"]["format"] in ("xlsx", "xls") for dataset in project["datasets"]):
        pins += f" python-calamine=={CALAMINE}"
    opening = _OPENING.substitute(
        title=_comment(f"Ceteris analysis script for the project {project['name']}."),
        python=versions["python"],
        pins=pins,
        imports=_imports("\n".join(parts)),
    )
    return "\n".join([opening, *parts]) + "\n"


def _imports(code: str) -> str:
    """What this code uses of numpy and ctrs_func.py, and what each name does."""
    used = {node.id for node in ast.walk(ast.parse(code)) if isinstance(node, ast.Name)}
    names = [name for name in _VOCABULARY if name in used]
    if not names:
        return ""
    listed = textwrap.fill(", ".join(names), 100, initial_indent="    ", subsequent_indent="    ")
    lines = [
        "",
        "import sys",
        "",
        "# Python looks in this folder last, so a script here named like a library, such as numbers.py, doesn't hide it.",
        "sys.path.append(sys.path.pop(0))",
        "",
        *(["import numpy as np", ""] if "np" in used else []),
    ]
    # Checked before the names are imported, since another version may not have them all.
    lines += [
        "import ctrs_func",
        "",
        f'if getattr(ctrs_func, "VERSION", None) != "{_replication_version()}":',
        f"    raise SystemExit({_literal(OTHER_VERSION)})",
        "",
        f"from ctrs_func import (\n{listed},\n)",
        "",
    ]
    return "\n".join([*lines, *(f"# {name}: {_VOCABULARY[name]}" for name in names), ""])


def _source(definitions: list[Any]) -> str:
    return "\n\n".join(map(inspect.getsource, definitions)).strip()


def _literal(value: Any) -> str:
    """A value from the project as a Python literal: JSON's strings, numbers, booleans, lists and objects all repr
    to code that rebuilds them and nothing else."""
    return repr(value)


def _comment(text: str) -> str:
    return "# " + one_line(text)


def _frame(name: str, source: str, clean: list[CleanBlock], recipes: list[TermRecipe]) -> str:
    lines = [
        f"\n# The data for the runs below: {source} through its Clean steps, then its built terms.",
        f"{name} = {source}.copy()",
    ]
    for block in clean:
        if block["enabled"]:
            lines.append(_CLEAN[block["kind"]](name, block["params"]))
    for recipe in recipes:
        lines += _TERMS[recipe["kind"]](name, recipe)
    return "\n".join(lines)


def _drop_missing(frame: str, params: dict[str, Any]) -> str:
    return f"{frame} = {frame}.dropna(subset={_literal(params['columns'])})"


def _filter(frame: str, params: dict[str, Any]) -> str:
    op = params["op"]
    # The comparison is the one value from the project written as code, so it must be one of the engine's own.
    if op not in _OPS:
        raise EngineError("bad-request", f"A filter can't compare with {op!r}.")
    return (
        f"# A missing value meets no condition, so the filter keeps only rows known to meet it.\n"
        f"values, value = comparable({frame}[{_literal(params['column'])}], {_literal(params['value'])})\n"
        f"{frame} = {frame}[(values {op} value) & values.notna()]"
    )


def _mark_missing(frame: str, params: dict[str, Any]) -> str:
    return f"{frame} = mark_missing({frame}, {_literal(params['columns'])}, {_literal(params['values'])})"


def _read_number(frame: str, params: dict[str, Any]) -> str:
    style = ", ".join(f"{key}={_literal(params[key])}" for key in ("decimal", "thousands", "currency", "percent"))
    return f"{frame} = read_as_numbers({frame}, {_literal(params['columns'])}, {style})"


def _drop_duplicates(frame: str, _: dict[str, Any]) -> str:
    return f"{frame} = {frame}[~{frame}.duplicated()]"


def _rename(frame: str, params: dict[str, Any]) -> str:
    return f"{frame} = {frame}.rename(columns={{{_literal(params['from'])}: {_literal(params['to'])}}})"


_CLEAN = {
    "dropMissing": _drop_missing,
    "filter": _filter,
    "markMissing": _mark_missing,
    "readNumber": _read_number,
    "dropDuplicates": _drop_duplicates,
    "rename": _rename,
}


def _number(frame: str, name: str) -> str:
    return f"{frame}[{_literal(name)}].astype(float)"


def _log(frame: str, recipe: TermRecipe) -> list[str]:
    target, x = f"{frame}[{_literal(recipe['name'])}]", _number(frame, recipe["inputs"][0])
    if not recipe["params"]["dropNonPositive"]:
        return [f"{target} = np.log({x})"]
    return [
        "# The log isn't defined at zero or below, so those rows leave any model that uses it.",
        f"{target} = np.log({x}.where({x} > 0))",
    ]


def _power(frame: str, recipe: TermRecipe) -> list[str]:
    x, power = _number(frame, recipe["inputs"][0]), _literal(recipe["params"]["power"])
    return [f"{frame}[{_literal(recipe['name'])}] = {x} ** {power}"]


def _interaction(frame: str, recipe: TermRecipe) -> list[str]:
    first, second = (_number(frame, name) for name in recipe["inputs"])
    return [f"{frame}[{_literal(recipe['name'])}] = {first} * {second}"]


def _dummies(frame: str, recipe: TermRecipe) -> list[str]:
    inputs, base = recipe["inputs"], recipe["params"]["base"]
    lines = [_comment(f"Dummies from {', '.join(inputs)}; the base group, left out, is {', '.join(map(repr, base))}.")]
    for each in recipe["params"]["dummies"]:
        lines.append(
            f"{frame}[{_literal(each['name'])}] = dummy({frame}, {_literal(inputs)}, {_literal(each['values'])})"
        )
    return lines


def _rescale(frame: str, recipe: TermRecipe) -> list[str]:
    x, factor = _number(frame, recipe["inputs"][0]), _literal(recipe["params"]["factor"])
    return [f"{frame}[{_literal(recipe['name'])}] = {x} * {factor}"]


_TERMS = {"log": _log, "power": _power, "interaction": _interaction, "dummies": _dummies, "rescale": _rescale}


def _run(run: Run, frame: str) -> str:
    spec, reading = run.spec, run.reading
    estimator = spec["estimator"]
    without = f", without rows {', '.join(map(str, run.left_out))}" if run.left_out else ""
    title = f"Run {run.index}: {run.model}{without}{run.note}"
    function, arguments = "fit", [*map(_literal, (spec["outcome"], spec["regressors"], spec["se"]))]
    if estimator["kind"] == "2sls":
        function = "iv_fit"
        arguments = [_literal(estimator["endogenous"]), _literal(estimator["instruments"]), *arguments]
    if estimator["kind"] in PANEL_ESTIMATORS:
        function, arguments = "panel_fit", [_literal(estimator["kind"]), _literal(estimator["unit"]), *arguments]
    if spec["se"] == "cluster":
        arguments.append(f"cluster={_literal(spec['clusterBy'])}")
    if run.left_out:
        arguments.append(f"exclude={_literal(run.left_out)}")
    if estimator["kind"] == "ols":
        # The script's own fit decides from it which runs carry HC3 (rule 10).
        arguments.append(f"small_sample={_literal(run.thread['smallSample'])}")
    tests = [f"tested({_literal(test['kind'])}, {_test(test, run)})" for test in run.tests]
    held = f"results[{_literal(run.made['id'])}]"
    reads = ", ".join(map(_literal, (reading.focus, reading.unit, [tuple(h) for h in reading.held])))
    if reading.product:
        reads += f", {_literal(reading.product)}"
    by = f", by={_literal(reading.by)}" if reading.by else ""
    named = f", {_literal(reading.level)}" if reading.level else ""
    if run.groups:
        named += f", groups={_literal(run.groups)}"
    lines = [
        "\n" + _comment(title),
        f"run = {function}({', '.join([frame, *arguments])})",
        f"{held} = {{",
        f'    "result": estimate(run, {reads}),',
        f'    "effects": effects(run, {reads}{by}),',
        '    "tests": [' + "".join(f"\n        {test}," for test in tests) + ("\n    ]," if tests else "],"),
        "}",
        f"show({_literal(title)}, {_literal(reading.focus)}, {_literal(reading.unit)}, {held}{named})",
    ]
    return "\n".join(lines)


def _pairs(combination: list[dict[str, Any]]) -> str:
    return "[" + ", ".join(f"({_literal(part['term'])}, {_literal(part['weight'])})" for part in combination) + "]"


def _test(test: dict[str, Any], run: Run) -> str:
    """The script's function for the test and its arguments, as the script's tested takes them."""
    kind = test["kind"]
    if kind in _DIAGNOSTICS:
        return f"{_DIAGNOSTICS[kind]}, run"
    if kind == "joint":
        return f"joint, run, {_literal(test['terms'])}"
    if kind == "linear":
        direction = f", direction={_literal(test['direction'])}" if "direction" in test else ""
        return f"linear, run, {_pairs(test['combination'])}, {_literal(test['value'])}{direction}"
    if kind == "restrictions":
        restrictions = ", ".join(f"({_pairs(r['combination'])}, {_literal(r['value'])})" for r in test["restrictions"])
        return f'f_test, run, "restrictions", [{restrictions}]'
    if kind == "hausman":
        return f"hausman, run, time={_literal(test.get('time'))}"
    return f"nested, run, {_literal(run.added(test))}, against={_literal(test['against']['runId'])}"


_DIAGNOSTICS = {"reset": "reset", "breuschPagan": "breusch_pagan", "white": "white", "jarqueBera": "normality"}
_DIAGNOSTICS |= {"overid": "overid", "endogeneity": "endogeneity"}
