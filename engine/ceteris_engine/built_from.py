"""Which columns of a built frame the data show, row by row, are built from the columns rule 5 hides (5.1)."""

import pandas as pd


def built_from(frame: pd.DataFrame, focus: list[str]) -> list[str]:
    raise NotImplementedError("builtFromFocus")
