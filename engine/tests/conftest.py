import pandas as pd
import pytest
import wooldridge

from ceteris_engine import protocol


@pytest.fixture(autouse=True)
def fresh_engine():
    """Each test starts with an engine that holds nothing, as after a worker restart."""
    protocol._datasets.clear()
    protocol._frames.clear()
    yield
    protocol._datasets.clear()
    protocol._frames.clear()


@pytest.fixture
def wage1() -> pd.DataFrame:
    """WAGE1 from wooldridge 0.5.0, the fixture of Examples 7.6 and 8.1 (SPEC Phase 1 criterion 6)."""
    return wooldridge.data("wage1")
