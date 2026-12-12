"""Check (5.6): the diagnostic tests and the plots and tables behind the assumption cards. Owned by agent B."""

import pandas as pd

from ..contracts import DiagnoseResult, DiagnosticTest, ModelSpec, TestResult


def diagnostic_test(frame: pd.DataFrame, spec: ModelSpec, kind: DiagnosticTest) -> TestResult:
    """RESET (powers 2 and 3 of the fitted values, F form), Breusch-Pagan, White's special form or Jarque-Bera, with
    a plain-English reading that accounts for sample size and the model's SE type."""
    raise NotImplementedError("diagnostic_test")


def diagnose(frame: pd.DataFrame, spec: ModelSpec) -> DiagnoseResult:
    """Residuals against fitted values, Q-Q points, VIF per term, and leverage and Cook's distance per row."""
    raise NotImplementedError("diagnose")
