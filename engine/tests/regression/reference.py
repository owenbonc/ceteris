"""What the regression tests check against: textbook fixtures and native statsmodels through its formula interface,
which builds the design matrix without the engine's code."""

import pandas as pd
import pytest
import statsmodels.formula.api as smf

# Wooldridge Examples 7.6 and 8.1 (SPEC Phase 1 criterion 6).
EXAMPLE_76 = ["marrmale", "marrfem", "singfem", "educ", "exper", "expersq", "tenure", "tenursq"]
SE_TYPES = ["classical", "HC0", "HC1", "HC2", "HC3"]
PANEL = ["educ", "exper", "union", "married"]


def example76(wage1: pd.DataFrame) -> pd.DataFrame:
    """WAGE1 with Example 7.6's combination dummies from female and married; single men are the base group."""
    return wage1.assign(
        marrmale=(1 - wage1.female) * wage1.married,
        marrfem=wage1.female * wage1.married,
        singfem=wage1.female * (1 - wage1.married),
    )


# Wooldridge 6e, (7.14): Example 7.6's model with female, married and their product in place of its three dummies.
MODEL_714 = ["female_married", "female", "married", "educ", "exper", "expersq", "tenure", "tenursq"]
FEMALE_MARRIED = {
    "id": "r-fm",
    "name": "female_married",
    "kind": "interaction",
    "inputs": ["female", "married"],
    "params": {},
}


def workers(wooldridge_data) -> pd.DataFrame:
    """WAGEPAN's first 30 workers over its 8 years: 240 rows, so a small-sample estimand (rule 10). On PANEL, HC3
    rejects educ = 0 (p .009) and the cluster-robust SE by nr doesn't (p .183)."""
    return wooldridge_data("wagepan").head(240)


def native(frame: pd.DataFrame, outcome: str, regressors: list[str], se: str, groups=None):
    return smf.ols(f"{outcome} ~ {' + '.join(regressors)}", frame).fit(
        cov_type="nonrobust" if se == "classical" else se,
        cov_kwds={"groups": groups} if se == "cluster" else None,
        use_t=True,
    )


def term(name: str) -> str:
    """The formula interface's name for an engine term."""
    return "Intercept" if name == "const" else name


def close(value, expected):
    """Equal to a relative 1e-8 (SPEC Phase 1 criteria 6, 10, 11 and 24)."""
    assert value == pytest.approx(expected, rel=1e-8, abs=0)


def printed(value: float, text: str):
    """value rounds to a number as the book prints it, at the book's precision."""
    assert round(value, len(text.split(".")[1])) == float(text), (value, text)
