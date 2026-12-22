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


# Random effects


@pytest.fixture(params=["balanced", "unbalanced"])
def few(request, wagepan) -> pd.DataFrame:
    """120 workers, few enough for an error covariance matrix over all their rows."""
    if request.param == "balanced":
        return wagepan[wagepan.nr.isin(wagepan.nr.unique()[:120])]
    return unbalanced(wagepan)


def variances(frame, regressors=EXAMPLE_144) -> tuple[float, float]:
    """The variance components of Stata's default, longhand: the row variance e from the within regression, SSR_w /
    (n - units - slopes that change within units), and the unit variance max(0, SSR_b / (units - rank_b) - e / T),
    with SSR_b from unweighted OLS on the unit averages and T = units / sum(1 / T_i), the harmonic mean of the rows
    per unit. On a balanced panel these are Swamy and Arora's. The harmonic mean is recalled from Stata's manual."""
    changing = [name for name in regressors if name not in FIXED]
    e = dummies(frame, changing).fit().mse_resid
    averages = frame.groupby("nr")[["lwage", *regressors]].mean()
    x = sm.add_constant(averages[regressors], has_constant="add").to_numpy()
    b, _, rank, _ = np.linalg.lstsq(x, averages.lwage, rcond=1e-10)
    ssr = ((averages.lwage - x @ b) ** 2).sum()
    harmonic = len(averages) / (1 / frame.groupby("nr").size()).sum()
    return e, max(0, ssr / (len(averages) - rank) - e / harmonic)


def gls(frame, exog: pd.DataFrame):
    """Random effects by another route: native OLS, classical and clustered by unit, on data whitened by the errors'
    whole covariance, e on the diagonal plus u between any two rows of a unit. Not sm.GLS, whose scipy Cholesky factor
    (lower=True) is wrong from 64 rows on macOS's Accelerate."""
    e, u = variances(frame)
    units = frame.nr.to_numpy()
    covariance = e * np.eye(len(frame)) + u * (units[:, None] == units[None, :])
    root = np.linalg.cholesky(np.linalg.inv(covariance)).T
    model = sm.OLS(root @ frame.lwage.to_numpy(), pd.DataFrame(root @ exog.to_numpy(), columns=exog.columns))
    return model.fit(), model.fit(cov_type="cluster", cov_kwds={"groups": units}, use_t=True)


def with_constant(frame, regressors=EXAMPLE_144) -> pd.DataFrame:
    return sm.add_constant(frame[regressors].astype(float), has_constant="add")


def test_pooled_ols_and_random_effects_print_table_14_2(wagepan):
    """Wooldridge Table 14.2, columns 1 and 2, their values recalled from the book, not read from it."""
    spec = panel_spec("re", EXAMPLE_144, "classical")
    ols = pooled.estimate(
        wagepan, spec | {"estimator": {"kind": "ols"}}, focus="educ", small_sample=False, recipes=[], columns={}
    )
    for result, rows in [
        (ols, [("educ", ".091", ".005"), ("married", ".108", ".016"), ("union", ".182", ".017")]),
        (
            estimated(wagepan, spec),
            [("educ", ".092", ".011"), ("married", ".064", ".017"), ("union", ".106", ".018")],
        ),
    ]:
        by = {coef["term"]: coef for coef in result["coefs"]}
        for name, estimate, se in rows:
            printed(by[name]["estimate"], estimate)
            printed(by[name]["se"], se)


def test_random_effects_gives_what_stata_prints_for_example_14_4(wagepan):
    """xtreg, re's coefficients, classical SEs and rho on this model, recalled from published output and not from a
    run: they fix that Stata's classical SEs take the transformed regression's own error variance, SSR / (n - slopes
    - 1), and not the within regression's."""
    result = estimated(wagepan, panel_spec("re", EXAMPLE_144, "classical"))
    for name, estimate, se in [
        ("educ", ".0918763", ".0106597"),
        ("married", ".063986", ".0167742"),
        ("union", ".1061344", ".0178539"),
    ]:
        printed(result["by"][name]["estimate"], estimate)
        printed(result["by"][name]["se"], se)
    printed(result["panel"]["unitShare"], ".46100216")


@pytest.mark.parametrize("se", ["classical", "cluster"])
def test_random_effects_is_gls_with_statas_default_variance_components(few, se):
    native, clustered = gls(few, with_constant(few))
    result = estimated(few, panel_spec("re", EXAMPLE_144, se))
    covariance = (native if se == "classical" else clustered).cov_params()
    check_table(result, native.params, covariance, few.nr.nunique() - 1)
    for name in EXAMPLE_144:
        close(result["by"][name]["classicalSe"], native.bse[name])
    e, u = variances(few)
    close(result["panel"]["unitShare"], u / (e + u))
    assert result["estimator"] == "re" and "adjR2" not in result and "absorbed" not in result["panel"]


def test_random_effects_r_squareds_are_squared_correlations(few):
    native, _ = gls(few, with_constant(few))
    fitted = few[EXAMPLE_144] @ native.params[EXAMPLE_144]
    both = pd.DataFrame({"y": few.lwage, "fitted": fitted})
    averages = both.groupby(few.nr).mean()
    expected = {
        "within": (both - both.groupby(few.nr).transform("mean")).corr().iloc[0, 1] ** 2,
        "between": averages.corr().iloc[0, 1] ** 2,
        "overall": both.corr().iloc[0, 1] ** 2,
    }
    result = estimated(few, panel_spec("re", EXAMPLE_144))
    assert result["panel"]["r2"] == pytest.approx(expected, rel=1e-8)
    assert result["r2"] == result["panel"]["r2"]["overall"]


def test_random_effects_without_a_unit_variance_is_pooled_ols(wagepan):
    """Outcomes that alternate within a worker leave the unit averages less varied than the rows alone would, so the
    unit variance is 0 rather than negative."""
    frame = wagepan.assign(lwage=(wagepan.year % 2) * 1.0 + 0.1 * wagepan.union)
    frame.loc[frame.index[:3], "lwage"] += 0.01
    result = estimated(frame, panel_spec("re", ["union", "married"], "classical"))
    native = smf.ols("lwage ~ union + married", frame).fit()
    assert result["panel"]["unitShare"] == 0
    close(result["by"]["union"]["estimate"], native.params["union"])
    close(result["by"]["union"]["se"], native.bse["union"])


def test_regressors_that_never_change_give_random_effects_no_within_r_squared(wagepan):
    result = estimated(wagepan, panel_spec("re", ["educ", "black"]), "educ")
    assert result["panel"]["r2"]["within"] == 0
    assert result["panel"]["r2"]["between"] > 0


def test_random_effects_names_collinear_terms_and_needs_more_units_than_coefficients(wagepan):
    frame = wagepan.assign(white=1 - wagepan.black - wagepan.hisp)
    error = refused(estimated, frame, panel_spec("re", ["black", "hisp", "white", "union"]))
    assert (error.kind, error.fields["terms"]) == ("collinear", ["const", "black", "hisp", "white"])
    small = wagepan[wagepan.nr.isin(wagepan.nr.unique()[:4])]
    error = refused(estimated, small, panel_spec("re", ["union", "exper", "hours"], "classical"))
    assert error.kind == "bad-request" and "more units than coefficients" in error.message
