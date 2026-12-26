from collections.abc import Callable
from pathlib import Path

import pandas as pd
import pytest
import wooldridge

from ceteris_engine import protocol
from ceteris_engine.export import export_python
from ceteris_engine.regression import estimate

# How the tests' CSV files are split and decoded, as a request says it.
COMMAS = {"separator": ",", "encoding": "utf-8-sig"}


def _read(name: str) -> pd.DataFrame:
    """A wooldridge dataset parsed as the app reads its bundled samples: round-trip floats, the same bits everywhere."""
    return pd.read_csv(Path(wooldridge.__file__).parent / "datasets" / f"{name}.csv.bz2", float_precision="round_trip")


@pytest.fixture(autouse=True)
def fresh_engine():
    """Each test starts with an engine that holds nothing, as after a worker restart."""
    protocol._datasets.clear()
    protocol._frames.clear()
    estimate.forget()
    yield
    protocol._datasets.clear()
    protocol._frames.clear()
    estimate.forget()


@pytest.fixture
def wage1() -> pd.DataFrame:
    """WAGE1 from wooldridge 0.5.0, the fixture of Examples 7.6 and 8.1 (SPEC Phase 1 criterion 6)."""
    return _read("wage1")


@pytest.fixture
def wooldridge_data() -> Callable[[str], pd.DataFrame]:
    return _read


@pytest.fixture(scope="session")
def script() -> dict:
    """The names an exported script defines before its first run."""
    empty = {"name": "p", "datasets": [], "threads": [], "runs": [], "pipelines": {}, "recipes": {}}
    names = {"__file__": __file__, "__name__": "analysis"}
    exec(compile(export_python(empty), "analysis.py", "exec"), names)
    return names
