"""A project's runs as both exported scripts write them: export.py and export_stata.py render these.

Everything here comes from the project's recipes and specs, never from the data or a fit (rule 5)."""

import unicodedata
from pathlib import PurePath
from typing import Any

from . import EngineError
from .clean import renamed
from .contracts import CleanBlock, ColumnRecipe, TermRecipe

_PANEL_ESTIMATORS = {"fe": "fixed effects", "re": "random effects"}


def _estimator(run: dict[str, Any]) -> str:
    """The estimator's name in a run's title, with the panel the run was asked for under (P2.2)."""
    estimator, panel = run["spec"]["estimator"], run["panel"]
    if estimator["kind"] in _PANEL_ESTIMATORS:
        return f"{_PANEL_ESTIMATORS[estimator['kind']]} by {estimator['unit']}"
    name = "pooled OLS" if panel else "OLS"
    if estimator["kind"] == "2sls":
        name = f"2SLS with instruments for {estimator['endogenous']}: {', '.join(estimator['instruments'])}"
    if not panel:
        return name
    return f"{name} on the panel {panel['unit']}" + (f" over {panel['time']}" if panel["time"] is not None else "")


def grouped_by(run: dict[str, Any]) -> str:
    """What the run's clustered SEs group its rows by: the panel's units or clusters of another column (P2.2)."""
    units = {run["spec"]["estimator"].get("unit"), (run["panel"] or {}).get("unit")}
    return "units" if run["spec"]["clusterBy"] in units else "clusters"


def _column_recipes(run: dict[str, Any], clean: list[CleanBlock]) -> dict[str, ColumnRecipe]:
    """The recipes the loaded columns had when the run was asked for, by their names after the Rename blocks, inputs
    renamed too, as the app sends them."""
    return {
        renamed(name, clean): recipe | {"inputs": [renamed(source, clean) for source in recipe["inputs"]]}
        for name, recipe in run["columnRecipes"].items()
    }


def _focus(thread: dict[str, Any], clean: list[CleanBlock], recipes: list[TermRecipe]) -> str:
    """The variable of interest's name in the run's frame: its column after any renames, or its built term. Unlike
    @ceteris/project's variableName, a dummy set on a term that isn't dummies is ignored rather than refused."""
    ref = thread["estimand"]["focus"] or {}
    if "column" in ref:
        return renamed(ref["column"], clean)
    recipe = next((r for r in recipes if r["id"] == ref.get("term")), None)
    if recipe is not None and recipe["kind"] != "dummies":
        return recipe["name"]
    if recipe is not None:
        found = next((d["name"] for d in recipe["params"]["dummies"] if d["id"] == ref.get("dummy")), None)
        if found is not None:
            return found
    text = " ".join(thread["estimand"]["text"].split())
    raise EngineError("bad-request", f"A run of the estimand {text!r} lacks its variable of interest.")


def stored_name(meta: dict[str, Any]) -> str:
    """The dataset's file name in its folder of data/."""
    # A sample is kept under its bundled file name, which read_sample gives as its lower-case name.
    stored = f"{meta['name'].lower()}.csv" if meta["format"] == "sample" else meta["name"]
    # A shared project file can be edited by hand, and a script must never read outside its data folder.
    if stored != PurePath(stored).name or "\\" in stored or stored in {".", ".."}:
        raise EngineError("bad-request", f"A dataset's file name can't be a path: {stored!r}.")
    return stored


def _comment(text: str) -> str:
    """Text from the project as a comment that stays a comment: one line, with no control or format characters (a
    bidirectional override could make code look like the comment, or the comment like code)."""
    visible = "".join(" " if unicodedata.category(c).startswith("C") else c for c in str(text))
    return "# " + " ".join(visible.split())
