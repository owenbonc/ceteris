"""OLS with the model's SE type (5.5, rule 10). Owned by agent B."""

import pandas as pd

from ..contracts import EstimateResult, ModelSpec


def estimate(frame: pd.DataFrame, spec: ModelSpec, *, focus: str, small_sample: bool) -> EstimateResult:
    """OLS of spec's outcome on its regressors and a constant, leaving out rows missing any of them and spec's
    excludeRows (original row positions, the frame's index).

    Every number under spec's SE type, classical SEs beside it, and the hc3 column when small_sample is set or the
    model has under 250 observations. mde: 2.8 times focus's SE under the SE the conclusion follows.
    Raises EngineError("collinear", terms=[...]) on perfect collinearity (MLR.3).
    """
    raise NotImplementedError("estimate")
