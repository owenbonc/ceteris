"""A project's runs as both exported scripts write them: export.py and export_stata render these.

Nothing here is a fitted number (rule 5)."""

import unicodedata
from collections import Counter
from dataclasses import dataclass
from pathlib import PurePath
from typing import Any, NamedTuple

from . import EngineError
from .clean import renamed
from .contracts import CleanBlock, ColumnRecipe, ModelSpec, Project, TermRecipe, TestRequest
from .regression.estimate import follows_hc3, in_the_data
from .regression.reading import Held, built_by_name, interaction_by, mde_form, product_of
from .terms import built_columns

PANEL_ESTIMATORS = {"fe": "fixed effects", "re": "random effects"}


class Reading(NamedTuple):
    """How the effect of a run's variable of interest reads (5.5, 5.7)."""

    focus: str  # its name in the run's frame
    unit: str
    held: list[Held]
    by: str | None  # the variable whose values the effect is read at
    product: tuple[str, str] | None  # the two variables focus is the product of
    level: str | None  # what a logged focus is the log of, where the effect is for 1 percent more of it


@dataclass(frozen=True)
class Run:
    number: int  # its place among the project's runs, in the order they were made, from 1
    index: int  # its place among its estimand's
    estimand: int  # its estimand's place in the project
    thread: dict[str, Any]
    meta: dict[str, Any]
    clean: list[CleanBlock]
    terms: list[TermRecipe]
    made: dict[str, Any]  # the run as the project holds it

    @property
    def spec(self) -> ModelSpec:
        return self.made["spec"]

    @property
    def tests(self) -> list[TestRequest]:
        return self.made["tests"]

    @property
    def frame(self) -> tuple[str, str, str]:
        """What its data is built from: runs with the same dataset, Clean steps and terms share a frame."""
        return self.meta["hash"], self.made["pipelineHash"], self.made["recipeHash"]

    @property
    def model(self) -> str:
        """The model in a run's title."""
        spec = self.spec
        by = f" by {spec['clusterBy']}" if spec["se"] == "cluster" else ""
        return f"{spec['outcome']} on {', '.join(spec['regressors'])}, {self._estimator()}, {spec['se']} SEs{by}"

    @property
    def note(self) -> str:
        """The user's note as a run's title ends with it."""
        return f" ({self.made['note']})" if self.made.get("note") else ""

    @property
    def left_out(self) -> list[int]:
        """The rows left out by their numbers in the app, which counts from 1 where a spec's positions count from 0."""
        return [row + 1 for row in self.spec.get("excludeRows") or []]

    @property
    def groups(self) -> str | None:
        """What clustered SEs group the rows by: the panel's units or clusters of another column (P2.2)."""
        if self.spec["se"] != "cluster":
            return None
        units = {self.spec["estimator"].get("unit"), (self.made["panel"] or {}).get("unit")}
        return "units" if self.spec["clusterBy"] in units else "clusters"

    @property
    def hc3(self) -> bool:
        """Whether the run carries HC3 and its conclusions follow it (rule 10), which only OLS can."""
        return self.spec["estimator"]["kind"] == "ols" and follows_hc3(self.spec["se"], self.thread["smallSample"])

    @property
    def reading(self) -> Reading:
        """Refuses a run that lacks its variable of interest or a column its effect is read at the mean of, so an export
        asks only for a run it can write."""
        focus, built = self._focus(), built_by_name(self.terms, self._column_recipes())
        unit, held = mde_form(self.spec, focus, built)
        loaded = [renamed(column["name"], self.clean) for column in self.meta["columns"]]
        in_the_data(held, {*loaded, *built_columns(self.terms)})
        level = built[focus]["inputs"][0] if unit == "perPercent" else None
        return Reading(focus, unit, held, interaction_by(self.spec, focus, built), product_of(focus, built), level)

    def added(self, test: TestRequest) -> list[str]:
        """The terms the run adds to the smaller one a nested test holds it against."""
        smaller = test["against"]["spec"]["regressors"]
        return [term for term in self.spec["regressors"] if term not in smaller]

    def _estimator(self) -> str:
        """The estimator's name in a run's title, with the panel the run was asked for under (P2.2)."""
        estimator, panel = self.spec["estimator"], self.made["panel"]
        if estimator["kind"] in PANEL_ESTIMATORS:
            return f"{PANEL_ESTIMATORS[estimator['kind']]} by {estimator['unit']}"
        name = "pooled OLS" if panel else "OLS"
        if estimator["kind"] == "2sls":
            name = f"2SLS with instruments for {estimator['endogenous']}: {', '.join(estimator['instruments'])}"
        if not panel:
            return name
        return f"{name} on the panel {panel['unit']}" + (f" over {panel['time']}" if panel["time"] is not None else "")

    def _column_recipes(self) -> dict[str, ColumnRecipe]:
        """The recipes the loaded columns had when the run was asked for, by their names after the Rename blocks,
        inputs renamed too, as the app sends them."""
        return {
            renamed(name, self.clean): recipe | {"inputs": [renamed(source, self.clean) for source in recipe["inputs"]]}
            for name, recipe in self.made["columnRecipes"].items()
        }

    def _focus(self) -> str:
        """The variable of interest's name in the run's frame: its column after any renames, or its built term. Unlike
        @ceteris/project's variableName, a dummy set on a term that isn't dummies is ignored rather than refused."""
        ref = self.thread["estimand"]["focus"] or {}
        if "column" in ref:
            return renamed(ref["column"], self.clean)
        recipe = next((r for r in self.terms if r["id"] == ref.get("term")), None)
        if recipe is not None and recipe["kind"] != "dummies":
            return recipe["name"]
        if recipe is not None:
            found = next((d["name"] for d in recipe["params"]["dummies"] if d["id"] == ref.get("dummy")), None)
            if found is not None:
                return found
        text = " ".join(self.thread["estimand"]["text"].split())
        raise EngineError("bad-request", f"A run of the estimand {text!r} lacks its variable of interest.")


def runs(project: Project) -> list[Run]:
    """The project's runs in the order they were made."""
    threads = {thread["id"]: (i, thread) for i, thread in enumerate(project["threads"], 1)}
    made: Counter[int] = Counter()
    described = []
    for number, run in enumerate(project["runs"], 1):
        estimand, thread = threads[run["threadId"]]
        made[estimand] += 1
        meta = next(d["meta"] for d in project["datasets"] if d["meta"]["hash"] == thread["dataset"])
        clean, terms = project["pipelines"][run["pipelineHash"]], project["recipes"][run["recipeHash"]]
        described.append(Run(number, made[estimand], estimand, thread, meta, clean, terms, run))
    return described


def stored_name(meta: dict[str, Any]) -> str:
    """The dataset's file name in its folder of data/."""
    # A sample is kept under its bundled file name, which read_sample gives as its lower-case name.
    stored = f"{meta['name'].lower()}.csv" if meta["format"] == "sample" else meta["name"]
    # A shared project file can be edited by hand, and a script must never read outside its data folder.
    if stored != PurePath(stored).name or "\\" in stored or stored in {".", ".."}:
        raise EngineError("bad-request", f"A dataset's file name can't be a path: {stored!r}.")
    return stored


def one_line(text: str) -> str:
    """Text from the project as one line for a comment, with no control or format characters (a bidirectional override
    could make code look like the comment, or the comment like code)."""
    visible = "".join(" " if unicodedata.category(c).startswith("C") else c for c in str(text))
    return " ".join(visible.split())
