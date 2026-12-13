"""Built terms (5.5): log, power, interaction, dummies and rescale, from their recipes."""

from collections.abc import Callable

import numpy as np
import pandas as pd

from . import EngineError
from .clean import column
from .contracts import TermRecipe

type Built = tuple[dict[str, pd.Series], list[str]]


def build_terms(frame: pd.DataFrame, recipes: list[TermRecipe]) -> tuple[pd.DataFrame, list[str]]:
    """Adds each recipe's columns to a copy of the frame, in recipe order, so a recipe can use an earlier one's column.

    Returns the frame and plain-English warnings. Raises EngineError("log-nonpositive", column=..., rows=...) for a
    log of zero or negative values unless its recipe drops those rows. Never mutates the frame it is given.
    """
    warnings: list[str] = []
    for recipe in recipes:
        columns, notes = _BUILDS[recipe["kind"]](frame, recipe)
        for name in columns:
            if name in frame.columns:
                raise EngineError("bad-request", f"There is already a column called {name}.")
        frame = frame.assign(**columns)
        warnings += notes
    return frame, warnings


def _numbers(frame: pd.DataFrame, name: str) -> pd.Series:
    values = column(frame, name)
    if not pd.api.types.is_numeric_dtype(values):
        raise EngineError("bad-request", f"{name} holds text, so it can't be built into a numeric term.")
    return values.astype(float)


def _log(frame: pd.DataFrame, recipe: TermRecipe) -> Built:
    name, built = recipe["inputs"][0], recipe["name"]
    x = _numbers(frame, name)
    nonpositive = int((x <= 0).sum())
    if not nonpositive:
        return {built: np.log(x)}, []
    if not recipe["params"]["dropNonPositive"]:
        message = (
            f"The log of {name} isn't defined where {name} is zero or negative ({nonpositive} rows). "
            f"Leave those rows out, or keep {name} in levels."
        )
        raise EngineError("log-nonpositive", message, column=name, rows=nonpositive)
    # There is no log(x + c): its results depend on the constant and the units (Chen and Roth 2024).
    note = (
        f"{built} leaves out the {nonpositive} rows where {name} is zero or negative. "
        "If it is the outcome, that selects the sample on the outcome."
    )
    return {built: np.log(x.where(x > 0))}, [note]


def _power(frame: pd.DataFrame, recipe: TermRecipe) -> Built:
    return {recipe["name"]: _numbers(frame, recipe["inputs"][0]) ** recipe["params"]["power"]}, []


def _interaction(frame: pd.DataFrame, recipe: TermRecipe) -> Built:
    first, second = recipe["inputs"]
    return {recipe["name"]: _numbers(frame, first) * _numbers(frame, second)}, []


def _dummies(frame: pd.DataFrame, recipe: TermRecipe) -> Built:
    """One 0/1 column per dummy, by its name; rows missing any input are missing on every dummy."""
    inputs = [column(frame, name) for name in recipe["inputs"]]
    dummies, base = recipe["params"]["dummies"], recipe["params"]["base"]
    groups = [tuple(dummy["values"]) for dummy in dummies] + [tuple(base)]
    if any(len(group) != len(inputs) for group in groups):
        raise EngineError("bad-request", f"Each group of {recipe['name']} needs one value per column it is built from.")
    if len(set(groups)) < len(groups) or len({dummy["name"] for dummy in dummies}) < len(dummies):
        raise EngineError("bad-request", f"Two groups of {recipe['name']} have the same values or the same name.")

    def matches(values: tuple) -> pd.Series:
        hit = pd.Series(True, index=frame.index)
        for x, value in zip(inputs, values, strict=True):
            hit &= x == value
        return hit

    known = pd.concat(inputs, axis=1).notna().all(axis=1)
    columns, notes, matched = {}, [], matches(groups[-1])
    for dummy, group in zip(dummies, groups[:-1], strict=True):
        hit = matches(group)
        matched |= hit
        columns[dummy["name"]] = hit.astype(float).where(known)
        if not hit.any():
            notes.append(f"{dummy['name']} matches no rows.")
    unmatched = int((known & ~matched).sum())
    if unmatched:
        notes.append(f"{unmatched} rows match no group of {recipe['name']}, so they count with the base group.")
    return columns, notes


def _rescale(frame: pd.DataFrame, recipe: TermRecipe) -> Built:
    name, built, factor = recipe["inputs"][0], recipe["name"], recipe["params"]["factor"]
    note = (
        f"{built} is {name} times {factor:g}: its coefficient is the coefficient on {name} divided by {factor:g}, "
        f"and as the outcome it multiplies every coefficient by {factor:g}."
    )
    return {built: _numbers(frame, name) * factor}, [note]


_BUILDS: dict[str, Callable[[pd.DataFrame, TermRecipe], Built]] = {
    "log": _log,
    "power": _power,
    "interaction": _interaction,
    "dummies": _dummies,
    "rescale": _rescale,
}
