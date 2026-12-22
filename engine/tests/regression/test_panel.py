"""Fixed and random effects, the tests and plots on their models and the Hausman test (P2.2), against Wooldridge's
Example 14.4 and routes that share no code with the engine: OLS on unit dummies and GLS on the error covariance."""

import numpy as np
import pandas as pd
import pytest
import statsmodels.api as sm
import statsmodels.formula.api as smf
from scipy import stats

from ceteris_engine import EngineError
from ceteris_engine.regression import estimate as pooled
from ceteris_engine.regression import panel

from reference import CHANGING, EXAMPLE_144, FIXED, YEARS, close, panel_spec, printed, unbalanced

WITHIN = [*CHANGING, *YEARS]


@pytest.fixture
def wagepan(wooldridge_data) -> pd.DataFrame:
    return wooldridge_data("wagepan")


@pytest.fixture(params=["balanced", "unbalanced"])
def workers(request, wagepan) -> pd.DataFrame:
    return wagepan if request.param == "balanced" else unbalanced(wagepan)


def estimated(frame, spec, focus="union", recipes=(), columns=None) -> dict:
    result = panel.estimate(frame, spec, focus=focus, recipes=list(recipes), columns=columns or {})
    return result | {"by": {coef["term"]: coef for coef in result["coefs"]}}


def refused(call, *arguments, **keywords) -> EngineError:
    with pytest.raises(EngineError) as error:
        call(*arguments, **keywords)
    return error.value


def dummies(frame, regressors=WITHIN, outcome="lwage"):
    """Fixed effects by another route: native OLS on the regressors and a dummy for every unit."""
    return smf.ols(f"{outcome} ~ {' + '.join(regressors)} + C(nr)", frame)


def dummies_covariance(frame, regressors=WITHIN) -> tuple[pd.Series, pd.DataFrame]:
    """The slopes and their covariance clustered by unit as Stata's xtreg, fe reports it: OLS on unit dummies counts
    the unit effects in its small-sample factor, (n - 1) / (n - units - slopes), and xtreg counts one constant in
    their place, (n - 1) / (n - slopes - 1), so its covariance is the first's times (n - units - slopes) / (n - slopes
    - 1)."""
    native = dummies(frame, regressors).fit(cov_type="cluster", cov_kwds={"groups": frame.nr}, use_t=True)
    n, units, slopes = len(frame), frame.nr.nunique(), len(regressors)
    covariance = native.cov_params().loc[regressors, regressors]
    return native.params[regressors], covariance * (n - units - slopes) / (n - slopes - 1)


def check_table(result: dict, params: pd.Series, covariance: pd.DataFrame, df: int) -> None:
    """Every coefficient's SE, t, p and interval, and the overall Wald F of the slopes, by the textbook formulas."""
    assert result["df"] == df
    for name, b in params.items():
        coef, se = result["by"][name], np.sqrt(covariance.loc[name, name])
        close(coef["estimate"], b)
        close(coef["se"], se)
        close(coef["t"], b / se)
        close(coef["p"], 2 * stats.t.sf(abs(b / se), df))
        half = stats.t.ppf(0.975, df) * se
        close(coef["ci"], [b - half, b + half])
        assert coef["conclusion"] == {"significant": coef["p"] < 0.05, "borderline": False}
    slopes = [name for name in params.index if name != "Intercept" and name != "const"]
    b, v = params[slopes].to_numpy(), covariance.loc[slopes, slopes].to_numpy()
    f = b @ np.linalg.solve(v, b) / len(slopes)
    close(result["f"]["stat"], f)
    close(result["f"]["p"], stats.f.sf(f, len(slopes), df))
    assert result["f"]["df"] == [len(slopes), df]


# Fixed effects


def test_fixed_effects_prints_table_14_2(wagepan):
    """Wooldridge Table 14.2, column 3, its values recalled from the book, not read from it."""
    by = estimated(wagepan, panel_spec("fe", WITHIN, "classical"))["by"]
    for name, estimate, se in [
        ("married", ".047", ".018"),
        ("union", ".080", ".019"),
        ("expersq", "-.0052", ".0007"),
    ]:
        printed(by[name]["estimate"], estimate)
        printed(by[name]["se"], se)


def test_fixed_effects_is_ols_on_unit_dummies_with_classical_ses(workers):
    native = dummies(workers).fit()
    result = estimated(workers, panel_spec("fe", WITHIN, "classical"))
    n, units = len(workers), workers.nr.nunique()
    check_table(result, native.params[WITHIN], native.cov_params().loc[WITHIN, WITHIN], n - units - len(WITHIN))
    assert "const" not in result["by"]
    assert result["estimator"] == "fe" and "adjR2" not in result
    assert all("hc3" not in coef for coef in result["coefs"])


def test_fixed_effects_clusters_by_unit_as_xtreg_does(workers):
    params, covariance = dummies_covariance(workers)
    result = estimated(workers, panel_spec("fe", WITHIN))
    check_table(result, params, covariance, workers.nr.nunique() - 1)
    classical = dummies(workers).fit()
    for name in WITHIN:
        close(result["by"][name]["classicalSe"], classical.bse[name])
    assert (result["seType"], result["clusterBy"], result["f"]["robust"]) == ("cluster", "nr", True)
    # 2.8 times the clustered SE, as a percentage since the outcome is a log.
    spec = panel_spec("fe", WITHIN)
    logged = {"lwage": {"kind": "log", "inputs": ["wage"], "params": {}}}
    mde = estimated(workers, spec, columns=logged)["mde"]
    close(mde["value"], 100 * np.expm1(2.8 * np.sqrt(covariance.loc["union", "union"])))


def test_a_fixed_effects_fit_block_counts_its_units_and_gives_the_within_r_squared(workers):
    native = dummies(workers).fit()
    result = estimated(workers, panel_spec("fe", WITHIN))
    counts = workers.groupby("nr").size()
    within = workers.lwage - workers.groupby("nr").lwage.transform("mean")
    close(result["r2"], 1 - native.ssr / (within**2).sum())
    # Stata's sigma_u for fixed effects: the standard deviation of the estimated unit effects, one a unit.
    effects = (workers.lwage - workers[WITHIN] @ native.params[WITHIN]).groupby(workers.nr).mean()
    share = effects.var(ddof=1) / (effects.var(ddof=1) + native.mse_resid)
    assert result["panel"] == {
        "units": len(counts),
        "rowsPerUnit": [counts.min(), pytest.approx(counts.mean()), counts.max()],
        "singletons": (counts == 1).sum(),
        "absorbed": len(counts),
        "unitShare": pytest.approx(share, rel=1e-8),
    }


def test_units_with_one_row_count_as_units_and_add_nothing(wagepan):
    frame = unbalanced(wagepan)
    without = frame[frame.groupby("nr").nr.transform("size") > 1]
    spec = panel_spec("fe", WITHIN)
    kept, dropped = estimated(frame, spec), estimated(without, spec)
    assert (kept["panel"]["singletons"], dropped["panel"]["singletons"]) == (3, 0)
    assert kept["df"] == dropped["df"] + 3 == frame.nr.nunique() - 1
    close(kept["by"]["union"]["estimate"], dropped["by"]["union"]["estimate"])


def test_fixed_effects_names_each_regressor_that_never_changes_within_a_unit(wagepan):
    error = refused(estimated, wagepan, panel_spec("fe", ["educ", "black", "hisp", *WITHIN]))
    assert error.kind == "bad-request"
    assert error.message.startswith(
        "educ, black and hisp never change within nr, so fixed effects can't estimate them."
    )
    error = refused(estimated, wagepan, panel_spec("fe", ["educ", "union"]))
    assert error.message.startswith("educ never changes within nr, so fixed effects can't estimate it.")


def test_whether_a_regressor_changes_is_judged_on_the_rows_the_model_uses(wagepan):
    """married changes for some workers, but in none of the rows left once the outcome's missing values go."""
    changes = wagepan.groupby("nr").married.transform("nunique") > 1
    frame = wagepan.assign(lwage=wagepan.lwage.mask(changes))
    assert "married never changes within nr" in refused(estimated, frame, panel_spec("fe", CHANGING)).message
    assert estimated(wagepan, panel_spec("fe", CHANGING))["n"] == len(wagepan)


@pytest.mark.parametrize("units", [6, 545])
def test_fixed_effects_names_experience_beside_the_period_dummies_as_collinear(wagepan, units):
    frame = wagepan[wagepan.nr.isin(wagepan.nr.unique()[:units])]
    error = refused(estimated, frame, panel_spec("fe", ["exper", "hours", *YEARS], "classical"), "hours")
    assert (error.kind, error.fields["terms"]) == ("collinear", ["exper", *YEARS])
    assert "within nr" in error.message
    # The calendar year is large beside its changes within a worker, so rounding must not hide the relation.
    error = refused(estimated, frame, panel_spec("fe", ["exper", "hours", "year"], "classical"), "hours")
    assert (error.kind, error.fields["terms"]) == ("collinear", ["exper", "year"])


def test_rows_with_no_unit_are_left_out_and_counted_by_every_estimator(wagepan):
    frame = wagepan.assign(nr=wagepan.nr.where(wagepan.index % 10 != 0))
    missing = int(frame.nr.isna().sum())
    results = [estimated(frame, panel_spec(kind, WITHIN)) for kind in ("fe", "re")]
    ols = pooled.estimate(
        frame,
        panel_spec("fe", WITHIN) | {"estimator": {"kind": "ols"}},
        focus="union",
        small_sample=False,
        recipes=[],
        columns={},
    )
    for result in [*results, ols]:
        assert (result["n"], result["rowsLost"]["nr"]) == (len(frame) - missing, missing)
        assert result["df"] == frame.nr.nunique() - 1


@pytest.mark.parametrize("kind", ["fe", "re"])
@pytest.mark.parametrize(
    ("rows", "regressors", "se", "says"),
    [
        (lambda w: w[w.nr.isin(w.nr.unique()[:8])], WITHIN, "cluster", "more units than slopes: nr has 8"),
        (lambda w: w[~w.nr.duplicated()], ["union"], "classical", "one row"),
        (lambda w: w[w.nr == 13], ["union"], "classical", "at least two units"),
        (lambda w: w.assign(lwage=w.educ), ["union"], "classical", "lwage never changes within nr"),
        (lambda w: w.assign(lwage=2 * w.union + w.nr), ["union"], "classical", "fit lwage's changes within nr exactly"),
        (lambda w: w.assign(lwage=np.nan), ["union"], "classical", "no row"),
    ],
)
def test_a_model_the_panel_cannot_estimate_is_refused_in_plain_words(wagepan, kind, rows, regressors, se, says):
    error = refused(estimated, rows(wagepan), panel_spec(kind, regressors, se))
    assert error.kind == "bad-request"
    assert says in error.message


@pytest.mark.parametrize("kind", ["fe", "re"])
def test_clustering_refuses_a_term_one_unit_alone_identifies(wagepan, kind):
    """The unit's own scores sum to zero, so a clustered SE of the term would be near zero and mean nothing."""
    treated = ((wagepan.nr == 45) & (wagepan.year >= 1984)).astype(int)
    frame = wagepan.assign(treated=treated)
    error = refused(estimated, frame, panel_spec(kind, ["treated", "union"]))
    assert error.kind == "bad-request"
    assert "nr 45" in error.message and "treated" in error.message and "union" not in error.message
    assert estimated(frame, panel_spec(kind, ["treated", "union"], "classical"))["by"]["treated"]["se"] > 0
