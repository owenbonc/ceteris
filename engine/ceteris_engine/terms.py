"""Built terms (5.5): log, power, interaction, dummies and rescale, from their recipes."""

from collections.abc import Callable
from typing import Any

import numpy as np
import pandas as pd

from . import EngineError
from .clean import column, comparable, numbers
from .contracts import TermRecipe
from .panel_data import periods_of
from .regression.estimate import listed

type Built = tuple[dict[str, pd.Series], list[str]]


def build_terms(frame: pd.DataFrame, recipes: list[TermRecipe]) -> tuple[pd.DataFrame, list[str]]:
    """Adds each recipe's columns to a copy of the frame, in recipe order, so a recipe can use an earlier one's column.

    Returns the frame and plain-English warnings. Raises EngineError("log-nonpositive", column=..., rows=...) for a
    log of zero or negative values unless its recipe drops those rows, and EngineError("bad-request") for a term with a
    value no number holds. Never mutates the frame it is given.
    """
    warnings: list[str] = []
    frame = frame.copy()
    for recipe in recipes:
        columns, notes = _BUILDS[recipe["kind"]](frame, recipe)
        for name in columns:
            if name in frame.columns:
                raise EngineError("bad-request", f"There is already a column called {name}.")
        for name, values in columns.items():
            frame[name] = values
        warnings += notes
    return frame, warnings


def built_columns(recipes: list[TermRecipe]) -> list[str]:
    """The columns the recipes add: each dummy by its name, any other recipe by its own."""
    return [
        built["name"]
        for recipe in recipes
        for built in (recipe["params"]["dummies"] if recipe["kind"] == "dummies" else [recipe])
    ]


def _rows(count: int) -> str:
    return f"{count:,} row{'' if count == 1 else 's'}"


def _those(count: int) -> str:
    return "that row" if count == 1 else "those rows"


def _held(frame: pd.DataFrame, recipe: TermRecipe, values: pd.Series) -> pd.Series:
    """The term's values, refused where what it is built from gives no number, or one too large or too close to zero for
    a number to hold."""
    inputs = frame[recipe["inputs"]].to_numpy(dtype=float)
    rescale = f"Rescale {' and '.join(recipe['inputs'])} first so the values lie nearer 1"
    for hit, why, way in (
        (np.isinf(values) & np.isfinite(inputs).all(axis=1), "is too large for a number to hold", rescale),
        (
            (np.abs(values) < np.finfo(float).tiny) & (inputs != 0).all(axis=1),
            "is too close to zero for a number to hold",
            rescale,
        ),
        (
            np.isnan(values) & ~np.isnan(inputs).any(axis=1),
            "is zero times infinity, which isn't a number,",
            "Mark the infinite value as missing",
        ),
    ):
        rows = values.index[hit]
        if not rows.empty:
            first = f"row {rows[0] + 1:,}"
            where = first if len(rows) == 1 else f"{_rows(len(rows))}, {first} the first"
            message = f"{recipe['name']} {why} in {where}. {way}, or filter {_those(len(rows))} out in Clean."
            raise EngineError("bad-request", message)
    return values


def _log(frame: pd.DataFrame, recipe: TermRecipe) -> Built:
    name, built = recipe["inputs"][0], recipe["name"]
    x = numbers(frame, name)
    nonpositive = int((x <= 0).sum())
    if not nonpositive:
        return {built: np.log(x)}, []
    if not recipe["params"]["dropNonPositive"]:
        message = (
            f"The log of {name} isn't defined where {name} is zero or negative ({_rows(nonpositive)}). "
            f"Leave {_those(nonpositive)} out, or keep {name} in levels."
        )
        raise EngineError("log-nonpositive", message, column=name, rows=nonpositive)
    # There is no log(x + c): its results depend on the constant and the units (Chen and Roth 2024).
    note = (
        f"{built} leaves out the {_rows(nonpositive)} where {name} is zero or negative. "
        "If it is the outcome, that selects the sample on the outcome."
    )
    return {built: np.log(x.where(x > 0))}, [note]


def _power(frame: pd.DataFrame, recipe: TermRecipe) -> Built:
    values = numbers(frame, recipe["inputs"][0]) ** recipe["params"]["power"]
    return {recipe["name"]: _held(frame, recipe, values)}, []


def _interaction(frame: pd.DataFrame, recipe: TermRecipe) -> Built:
    first, second = recipe["inputs"]
    return {recipe["name"]: _held(frame, recipe, numbers(frame, first) * numbers(frame, second))}, []


def _dummies(frame: pd.DataFrame, recipe: TermRecipe) -> Built:
    inputs = [periods_of(column(frame, name)) for name in recipe["inputs"]]
    dummies, base = recipe["params"]["dummies"], recipe["params"]["base"]
    groups = [tuple(dummy["values"]) for dummy in dummies] + [tuple(base)]
    if any(len(group) != len(inputs) for group in groups):
        raise EngineError("bad-request", f"Each group of {recipe['name']} needs one value per column it is built from.")

    def own(x: pd.Series, value: Any) -> Any:
        compared = comparable(x, value)[1]
        # What is no date among dates matches no row, but stays apart from another such value.
        return value if pd.isna(compared) else compared

    groups = [tuple(own(x, value) for x, value in zip(inputs, group, strict=True)) for group in groups]
    if len(set(groups)) < len(groups) or len({dummy["name"] for dummy in dummies}) < len(dummies):
        raise EngineError("bad-request", f"Two groups of {recipe['name']} have the same values or the same name.")

    def matches(values: tuple) -> pd.Series:
        hit = pd.Series(True, index=frame.index)
        for x, value in zip(inputs, values, strict=True):
            hit &= x == value
        return hit

    compared = pd.concat(inputs, axis=1)
    known = compared.notna().all(axis=1)
    columns, notes, matched = {}, [], matches(groups[-1])
    for dummy, group in zip(dummies, groups[:-1], strict=True):
        hit = matches(group)
        matched |= hit
        columns[dummy["name"]] = hit.astype(float).where(known)
        if not hit.any():
            notes.append(f"{dummy['name']} matches no rows.")
    unmatched = known & ~matched
    marks = _marking(frame, compared[unmatched])
    marked = int(sum(marks.values()))
    if marked:
        match, them, count = ("matches", "it", "it counts") if marked == 1 else ("match", "them", "they count")
        verb, those = ("marks", "that") if len(marks) == 1 else ("mark", "those")
        notes.append(
            f"{_rows(marked)} {match} no group of {recipe['name']}: {listed(list(marks))} {verb} {them}. Without "
            f"{those} in the model {count} with the base group."
        )
    if rest := int(unmatched.sum()) - marked:
        match, count = ("matches", "it counts") if rest == 1 else ("match", "they count")
        notes.append(f"{_rows(rest)} {match} no group of {recipe['name']}, so {count} with the base group.")
    return columns, notes


def _marking(frame: pd.DataFrame, rows: pd.DataFrame) -> dict[str, int]:
    """The frame's 0/1 columns that are each 1 on every row of one of rows' groups and nowhere else, one a group, with
    how many rows each marks."""
    groups = rows.groupby(list(rows.columns), sort=False).ngroup()
    sizes, found = groups.value_counts(), {}
    for name in frame.columns if len(rows) else []:
        ones = frame.index[frame[name].isin([1])]
        if len(ones) and ones.isin(rows.index).all() and frame[name].dropna().isin([0, 1]).all():
            group = groups[ones[0]]
            if (groups[ones] == group).all() and len(ones) == sizes[group]:
                found.setdefault(group, (name, len(ones)))
    return dict(found.values())


def _rescale(frame: pd.DataFrame, recipe: TermRecipe) -> Built:
    name, built, factor = recipe["inputs"][0], recipe["name"], recipe["params"]["factor"]
    note = (
        f"{built} is {name} times {factor:g}: its coefficient is the coefficient on {name} divided by {factor:g}, "
        f"and as the outcome it multiplies every coefficient by {factor:g}."
    )
    return {built: _held(frame, recipe, numbers(frame, name) * factor)}, [note]


_BUILDS: dict[str, Callable[[pd.DataFrame, TermRecipe], Built]] = {
    "log": _log,
    "power": _power,
    "interaction": _interaction,
    "dummies": _dummies,
    "rescale": _rescale,
}
