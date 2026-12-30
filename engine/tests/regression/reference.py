"""What the regression tests check against: textbook fixtures and native statsmodels through its formula interface,
which builds the design matrix without the engine's code."""

import numpy as np
import pandas as pd
import pytest
import statsmodels.formula.api as smf
from scipy import stats

from ceteris_engine import EngineError

# Wooldridge Examples 7.6 and 8.1 (SPEC Phase 1 criterion 6).
EXAMPLE_76 = ["marrmale", "marrfem", "singfem", "educ", "exper", "expersq", "tenure", "tenursq"]
SE_TYPES = ["classical", "HC0", "HC1", "HC2", "HC3"]
PANEL = ["educ", "exper", "union", "married"]
# What an answer reads of the recipes behind a model of plain columns.
PLAIN = {"built": {}}


def refused(call, *arguments, **keywords) -> EngineError:
    """The refusal call answers with; an answer or any other error fails the test."""
    try:
        call(*arguments, **keywords)
    except Exception as error:
        assert isinstance(error, EngineError), f"not refused but failed: {error!r}"
        return error
    pytest.fail("not refused")


def unrefused(call, *arguments, **keywords):
    try:
        return call(*arguments, **keywords)
    except EngineError as error:
        pytest.fail(f"refused: {error.message}")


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


def trended(balanced: bool) -> pd.DataFrame:
    """40,000 units over 4 years, y following x and a cubic trend and y4 a quartic one: t counts the years from the
    panel's start and year is the calendar's. Unbalanced, the units start in different years and miss some."""
    rng = np.random.default_rng(4)
    units = 40_000
    rows = 4 * units
    nr, t = np.repeat(np.arange(units), 4), np.tile(np.arange(4), units)
    if not balanced:
        t = t + np.repeat(rng.integers(0, 4, units), 4)
    x = rng.normal(size=rows) + rng.normal(size=units)[nr] + 0.05 * t**3
    y = x + rng.normal(size=units)[nr] + t * (t - 1.5) * (t - 3) + rng.normal(size=rows)
    year = 1980 + t
    powers = {"t": t, "t2": t**2, "t3": t**3, "t4": t**4}
    powers |= {"year": year, "year2": year**2, "year3": year**3, "year4": year**4}
    frame = pd.DataFrame({"nr": nr, "y": y, "y4": y + t * (t - 2) * (t - 4) * (t - 6), "x": x, **powers})
    return frame if balanced else frame[rng.random(rows) < 0.8]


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


def detectable(df: float) -> float:
    """How many SEs a two-sided t test at 5 percent finds 80 percent of the time."""
    return stats.t.ppf(0.975, df) + stats.t.ppf(0.8, df)


def printed(value: float, text: str):
    """value rounds to a number as the book prints it, at the book's precision."""
    assert round(value, len(text.split(".")[1])) == float(text), (value, text)


# Wooldridge Example 14.4 on WAGEPAN (SPEC P2-4).
YEARS = [f"d{year}" for year in range(81, 88)]
FIXED = ["educ", "black", "hisp", "exper"]
CHANGING = ["expersq", "married", "union"]
EXAMPLE_144 = [*FIXED, *CHANGING, *YEARS]


def unbalanced(wagepan: pd.DataFrame) -> pd.DataFrame:
    """WAGEPAN's first 120 workers less every fifth row by worker and year, and all but one row of three of them."""
    rows = wagepan[wagepan.nr.isin(wagepan.nr.unique()[:120])]
    kept = rows[(rows.nr + rows.year) % 5 != 0]
    single = kept.nr.isin(kept.nr.unique()[[10, 50, 90]])
    return kept[~single | ~kept.nr.duplicated()]


def regions(frame: pd.DataFrame) -> pd.DataFrame:
    """The workers in 40 regions, each worker in one."""
    return frame.assign(region=frame.nr * 7919 % 40)


def panel_spec(kind: str, regressors: list[str], se: str = "cluster", outcome: str = "lwage") -> dict:
    return {
        "outcome": outcome,
        "regressors": regressors,
        "estimator": {"kind": kind, "unit": "nr"},
        "se": se,
        **({"clusterBy": "nr"} if se == "cluster" else {}),
    }


def lone_row(x: float = 1e6) -> pd.DataFrame:
    """30 units of four rows, and one whose only row, row 121, holds this x. A unit's own effect fits its only row, so
    fixed effects doesn't rest on it, however far out it is."""
    rng = np.random.default_rng(4)
    own, y = rng.normal(size=(2, 121))
    own[120] = x
    return pd.DataFrame({"nr": [*np.repeat(np.arange(30), 4), 30], "x": own, "lwage": y})


def far_units(level: float) -> pd.DataFrame:
    """30 units of four rows whose x and z change by hundreds within a unit and lie this far from one unit to the next,
    by the same steps."""
    rng = np.random.default_rng(1)
    own = np.round(rng.normal(size=30) * level)
    x, z, y = rng.normal(size=(3, 120))
    unit = np.repeat(np.arange(30), 4)
    return pd.DataFrame({"nr": unit, "x": own[unit] + 100 * x, "z": own[unit] + 100 * z, "lwage": y})


def two_units() -> pd.DataFrame:
    """Two units of three rows: with one regressor, random effects has none to spare for the units' own variance."""
    rng = np.random.default_rng(3)
    return pd.DataFrame({"nr": [1, 1, 1, 2, 2, 2], "x": rng.normal(size=6), "lwage": rng.normal(size=6)})
