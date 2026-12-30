"""Which variables can't be instruments, or stay in an equation beside them (P2.3). The first stage shows before the
lock and regresses the endogenous regressor on both, so the outcome among them, in any form, would show the t statistic
that rule 5 hides."""

import math
from collections.abc import Callable
from typing import NamedTuple

import numpy as np
import pandas as pd

from .. import EngineError
from ..built_from import BEYOND_CHANCE, both_present, relations
from ..contracts import BuiltColumn, BuiltFromFocusResult, ColumnRecipe, ModelSpec, TermRecipe
from .estimate import complete_rows, listed

type _Relations = Callable[..., BuiltFromFocusResult]
type _Inputs = dict[str, set[str]]  # each built variable's inputs, by every recipe it has or had

_HIDDEN = "so the first stage would show the result that waits for the lock."
_READS = "The data read as if"


class Recipes(NamedTuple):
    """Every recipe instruments are judged by."""

    terms: list[TermRecipe]  # those built in Model
    columns: dict[str, ColumnRecipe]  # the loaded columns', by frame name
    recorded: list[BuiltColumn]  # every one the loaded columns have or had


def _ancestors(name: str, inputs: _Inputs) -> set[str]:
    """Every variable name is built from, however far back."""
    found, fresh = set(), {name}
    while fresh:
        fresh = set().union(*(inputs.get(each, set()) for each in fresh)) - found
        found |= fresh
    return found


def _built(shown_by: _Relations, sources: set[str], inputs: _Inputs, *, releasable: bool) -> set[str]:
    """sources and every variable built from them, by its recipes or as the data show it (5.1). releasable: with those
    whose relation 5.1 lets the user call chance."""
    built = set(sources)
    while True:
        found = shown_by(sorted(built), any_units=True)
        shown = set(found["built"]) - (set() if releasable else set(found["releasable"]))
        grown = built | {name for name, own in inputs.items() if own & built} | shown
        if grown == built:
            return built
        built = grown


def _bands(frame: pd.DataFrame, name: str, outcome: str) -> bool:
    """Whether name bands the outcome or turns with it: no value of it is in two groups, and by the outcome each group
    is one stretch of rows, one group is all that lies around the others, the groups take turns in stretches of at
    least BEYOND_CHANCE values between two changes, or name, a number of three or more values, only rises or only falls
    over at least BEYOND_CHANCE on each side of every turn."""
    rows = both_present(frame, name, outcome).sort_values(outcome)
    groups = rows[name].nunique()
    if groups < 2 or (rows.groupby(outcome)[name].nunique() > 1).any():
        return False
    along = rows.drop_duplicates(outcome)[name]
    changes = np.flatnonzero(np.diff(pd.factorize(along)[0]))
    # With fewer rows than this for its groups, a column can look like a band by chance.
    if len(rows) >= BEYOND_CHANCE + groups and (len(changes) <= groups or np.diff(changes).min() >= BEYOND_CHANCE):
        return True
    if groups == 2 or not pd.api.types.is_numeric_dtype(along):
        return False
    rises = np.diff(along.to_numpy(float))[changes] > 0
    turns = changes[1:][rises[1:] != rises[:-1]]
    return len(turns) > 0 and bool(np.diff([0, *turns, len(along) - 1]).min() >= BEYOND_CHANCE)


def _in_order(rows: pd.DataFrame, name: str, by: str) -> bool:
    """Whether name is a number with one value for each of by's that only rises or only falls with it or, of two values,
    takes one in a single stretch of it, and shuffling its rows would order it so no more easily than BEYOND_CHANCE
    tosses of a coin come up heads."""
    rows = both_present(rows, name, by).sort_values(by)
    if not all(pd.api.types.is_numeric_dtype(rows[each]) for each in (name, by)):
        return False
    if (rows.groupby(by)[name].nunique() > 1).any():
        return False
    if rows[name].is_monotonic_increasing or rows[name].is_monotonic_decreasing:
        ways = 2
    elif rows[name].nunique() == 2 and rows[name].diff().iloc[1:].ne(0).sum() == 2:
        ways = len(rows)  # the rows it can start at, round from the last to the first
    else:
        return False
    orders = math.lgamma(len(rows) + 1) - sum(math.lgamma(size + 1) for size in rows[name].value_counts())
    return (orders - math.log(ways)) / math.log(2) >= BEYOND_CHANCE


def _one_row(rows: pd.DataFrame, name: str) -> bool:
    """Whether name takes one value in one row and another in all the rest."""
    counts = rows[name].value_counts()
    return len(counts) == 2 and counts.min() == 1


def _by_chance(frame: pd.DataFrame, name: str, source: str) -> bool | None:
    """Whether each of name's values could lie inside one of source's groups by chance: as easily as BEYOND_CHANCE
    tosses of a coin come up heads, were its rows shuffled. None when one doesn't. A source that bands name is no
    chance."""
    rows = both_present(frame, name, source)
    if (rows.groupby(name)[source].nunique() > 1).any():
        return None
    shares = rows[source].value_counts(normalize=True).to_numpy()
    sizes = rows[name].value_counts().value_counts()
    tosses = -sum(many * np.log2((shares**size).sum()) for size, many in sizes.items())
    return bool(tosses < BEYOND_CHANCE) and not _bands(frame, source, name)


def _bad(name: str, why: str) -> EngineError:
    return EngineError("bad-instrument", why, terms=[name])


def refuse_unusable(spec: ModelSpec, only: str | None = None) -> None:
    """Raises EngineError("bad-instrument", terms=[name]) for the first instrument, or for only, that is in the
    equation or named twice, with which no first stage can be made, whether or not the model was looked at."""
    instruments = spec["estimator"]["instruments"]
    for name in instruments if only is None else [only]:
        if name in spec["regressors"]:
            raise _bad(name, f"{name} can't be an instrument. It is already in the equation.")
        if instruments.count(name) > 1:
            raise _bad(name, f"{name} is an instrument twice. Take one out.")


def refuse_bad_instruments(frame: pd.DataFrame, spec: ModelSpec, judged_by: Recipes, only: str | None = None) -> None:
    """Raises EngineError("bad-instrument", terms=[name]) for the first variable P2.3 refuses: an instrument that
    refuse_unusable refuses or that is built from the endogenous regressor; another term of the equation built from it
    or from what it is built from; and an instrument or a term that is the outcome, is built from it or from what it is
    built from, or that it is built from. only: the one instrument to judge, and nothing else."""
    refuse_unusable(spec, only)
    outcome, regressors = spec["outcome"], spec["regressors"]
    endogenous, instruments = spec["estimator"]["endogenous"], spec["estimator"]["instruments"]
    # First, so that a variable the data lacks, or that is no number, is refused as that.
    rows, _ = complete_rows(frame, spec | {"regressors": [*regressors, *instruments]})
    # Estimate names the row such a dummy marks, which says more than what the dummy seems to be built from.
    one_row = set() if _one_row(rows, outcome) else {n for n in [*regressors, *instruments] if _one_row(rows, n)}
    shown_by = relations(frame.drop(columns=list(one_row)))
    inputs: _Inputs = {}
    for recipe in [*judged_by.recorded, *judged_by.terms]:
        names = [recipe["name"]]
        if recipe.get("kind") == "dummies":
            names = [dummy["name"] for dummy in recipe["params"]["dummies"]]
        for name in names:
            inputs.setdefault(name, set()).update(recipe["inputs"])

    logs = {(name, recipe["inputs"][0]) for name, recipe in judged_by.columns.items() if recipe["kind"] == "log"}
    logs |= {(recipe["name"], recipe["inputs"][0]) for recipe in judged_by.terms if recipe["kind"] == "log"}

    def made(name: str, source: str) -> str:
        return f"{name} is {'the log of' if (name, source) in logs else 'built from'} {source}"

    def related(name: str, other: str) -> str:
        up, own = _ancestors(other, inputs), _ancestors(name, inputs)
        if name in up:
            return made(other, name)
        if other in own:
            return made(name, other)
        if up & own:
            return f"{name} and {other} are both built from {listed(sorted(up & own))}"
        return f"{_READS} {name} and {other} were built one from the other or from the same variable"

    sources = {outcome, *_ancestors(outcome, inputs)}
    read = [name for name in sources if name in frame.columns]
    chance = set()
    for name in shown_by(read, any_units=True)["releasable"]:
        nested = [found for source in read if (found := _by_chance(frame, name, source)) is not None]
        if nested and all(nested):
            chance.add(name)
    holding = _built(lambda focus, **how: shown_by(focus, chance, **how), sources, inputs, releasable=True)

    def shows_outcome(name: str) -> bool:
        if name in one_row:
            return False
        found = shown_by([name])
        return (
            _bands(frame, name, outcome)
            or any(
                _in_order(judged, *pair)
                for judged in (frame, frame.loc[rows.index])
                for pair in ((name, outcome), (outcome, name))
            )
            or (outcome in found["built"] and outcome not in found["releasable"])
        )

    def unless(like: str, name: str) -> str:
        """What to do about name where only the data say it of like, as by chance they can of an unrelated variable."""
        return (
            f" If {like} weren't, nothing in the data can show it: leave {name} out, or estimate without instruments."
        )

    def holds_outcome(name: str) -> str | None:
        if name == outcome:
            return f"It is the outcome, {_HIDDEN}"
        shows = name in holding or shows_outcome(name)
        why = related(name, outcome)
        if shows and not why.startswith(_READS):
            return f"{why}, {_HIDDEN}"
        for source in frame.columns.intersection(list(_ancestors(name, inputs))):
            if shows_outcome(source):
                return f"{made(name, source)}, which reads as a form of {outcome}, {_HIDDEN}{unless(source, name)}"
        return f"{why}, {_HIDDEN}{unless(name, name)}" if shows else None

    same = _built(shown_by, {endogenous}, inputs, releasable=False)
    for name in instruments if only is None else [only]:
        if why := holds_outcome(name):
            raise _bad(name, f"{name} can't be an instrument. {why}")
        if name in same:
            raise _bad(
                name,
                f"{name} can't be an instrument. {related(name, endogenous)}, so {name} is as endogenous as "
                f"{endogenous} is.",
            )
    if only is not None:
        return
    sources = _ancestors(endogenous, inputs)
    beside = (_built(shown_by, {endogenous, *sources}, inputs, releasable=False) - sources) | same
    for name in regressors:
        if why := holds_outcome(name):
            raise _bad(name, f"{name} can't stay in a model with instruments. {why}")
        if name in beside - {endogenous}:
            why = related(name, endogenous)
            raise _bad(
                name,
                f"{why}, so {'it' if why.startswith(f'{name} is') else name} is endogenous too and needs its own "
                "instrument. Take it out, or estimate without instruments.",
            )
