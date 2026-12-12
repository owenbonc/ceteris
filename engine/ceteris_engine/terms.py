"""Built terms (5.5): log, power, interaction, dummies and rescale, from their recipes. Owned by agent A."""

import pandas as pd

from .contracts import TermRecipe


def build_terms(frame: pd.DataFrame, recipes: list[TermRecipe]) -> tuple[pd.DataFrame, list[str]]:
    """Adds each recipe's columns to a copy of the frame, in recipe order, so a recipe can use an earlier one's column.

    Returns the frame and plain-English warnings. Raises EngineError("log-nonpositive", column=..., rows=...) for a
    log of zero or negative values unless its recipe drops those rows. Never mutates the frame it is given.
    """
    raise NotImplementedError("build_terms")
