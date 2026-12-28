"""Fixed and random effects, the tests and plots on their models and the Hausman test (P2.2), against Wooldridge's
Example 14.4 and routes that share no code with the engine: OLS on unit dummies and GLS on the error covariance."""

import itertools

import numpy as np
import pandas as pd
import pytest
import statsmodels.api as sm
import statsmodels.formula.api as smf
from exact import Design, Exact, components, decided_by_one, framed, sparse_panel
from reference import (
    CHANGING,
    EXAMPLE_144,
    FIXED,
    PLAIN,
    YEARS,
    close,
    detectable,
    panel_spec,
    printed,
    refused,
    regions,
    trended,
    unbalanced,
    unrefused,
)
from scipy import stats

from ceteris_engine import EngineError
from ceteris_engine.regression import estimate as pooled
from ceteris_engine.regression import iv, panel, refine
from ceteris_engine.regression.reading import built_by_name, mde_form

WITHIN = [*CHANGING, *YEARS]


@pytest.fixture
def wagepan(wooldridge_data) -> pd.DataFrame:
    return wooldridge_data("wagepan")


@pytest.fixture(params=["balanced", "unbalanced"])
def workers(request, wagepan) -> pd.DataFrame:
    return wagepan if request.param == "balanced" else unbalanced(wagepan)


def estimated(frame, spec, focus="union", recipes=(), columns=None) -> dict:
    result = panel.estimate(frame, spec, focus=focus, built=built_by_name(list(recipes), columns or {}))
    return result | {"by": {coef["term"]: coef for coef in result["coefs"]}}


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
        significant = coef["p"] < 0.05
        assert coef["conclusion"] == {"significant": significant, "borderline": False}
        assert coef["ownSignificant"] == significant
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
    # A multiple of the clustered SE, as a percentage since the outcome is a log.
    spec = panel_spec("fe", WITHIN)
    logged = {"lwage": {"kind": "log", "inputs": ["wage"], "params": {}}}
    mde = estimated(workers, spec, columns=logged)["mde"]
    close(
        mde["value"], 100 * np.expm1(detectable(workers.nr.nunique() - 1) * np.sqrt(covariance.loc["union", "union"]))
    )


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
        "belowMost": (counts < counts.max()).sum(),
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
    assert (error.kind, error.fields) == ("never-changes", {"terms": ["educ", "black", "hisp"]})
    assert error.message.startswith(
        "educ, black and hisp never change within nr, so fixed effects can't estimate them."
    )
    error = refused(estimated, wagepan, panel_spec("fe", ["educ", "union"]))
    assert error.message.startswith("educ never changes within nr, so fixed effects can't estimate it.")


def test_a_regressor_that_changes_only_in_its_last_digits_never_changes(wagepan):
    few = wagepan.head(80)
    frame = few.assign(share=np.where(few.year % 2, 0.1 + 0.2, 0.3))
    error = refused(estimated, frame, panel_spec("fe", ["share", "union"], "classical"))
    assert (error.kind, error.fields["terms"]) == ("never-changes", ["share"])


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


def test_a_relation_within_units_names_its_own_terms_alone_whatever_the_others_levels():
    """Decimals whose levels are up to 1e9 times their changes within a unit, so their last digits are rounded far
    above the changes' own."""
    for seed in range(120):
        rng = np.random.default_rng(seed)
        units = np.repeat(np.arange(rng.integers(6, 40)), 5)
        level, step = 10.0 ** rng.uniform(0, 9, 4), 10.0 ** rng.uniform(-3, 3, 4)
        between = level * (1 + rng.random(4) * rng.normal(size=(units.max() + 1, 4)))
        x = np.round(between[units] + step * rng.normal(size=(len(units), 4)), 3)
        frame = pd.DataFrame(x, columns=["a", "b", "c", "d"]).assign(nr=units, y=rng.normal(size=len(units)))
        frame["both"] = frame.a + 3 * frame.b
        spec = panel_spec("fe", ["a", "b", "c", "d", "both"]) | {"outcome": "y"}
        assert refused(estimated, frame, spec, "a").fields["terms"] == ["a", "b", "both"], seed


def unheld(frame: pd.DataFrame, regressors: list[str], time: str | None = "year") -> dict:
    return panel.fixed_effects_terms(frame, panel_spec("fe", regressors), time=time)


def test_what_fixed_effects_cannot_hold_in_example_14_4_is_named_and_the_rest_estimates(wagepan):
    answer = unheld(wagepan, EXAMPLE_144)
    assert answer == {
        "neverChange": ["educ", "black", "hisp"],
        "collinear": [{"terms": ["exper", *YEARS], "leaveOut": ["exper"]}],
    }
    gone = {*answer["neverChange"], "exper"}
    kept = [term for term in EXAMPLE_144 if term not in gone]
    assert unheld(wagepan, kept) == {"neverChange": [], "collinear": []}
    assert estimated(wagepan, panel_spec("fe", kept))["n"] == len(wagepan)


def gappy(seed: int) -> tuple[pd.DataFrame, list[str]]:
    """A small random panel whose regressors miss many values, unevenly, and its regressors: schooling that never
    changes, experience the period dummies hold, two more and the period dummies."""
    rng = np.random.default_rng(seed)
    units, periods = int(rng.integers(6, 14)), int(rng.integers(4, 7))
    frame = pd.DataFrame({"nr": np.repeat(np.arange(units), periods), "year": np.tile(np.arange(periods), units)})
    dummies = {f"d{t}": (frame.year == t) * 1.0 for t in range(1, periods)}
    rows = len(frame)
    frame = frame.assign(**dummies, exper=np.repeat(rng.integers(0, 9, units), periods) + frame.year)
    frame = frame.assign(x=rng.normal(size=rows), w=rng.normal(size=rows))
    frame = frame.assign(educ=np.repeat(rng.integers(8, 17, units), periods) * 1.0, lwage=rng.normal(size=rows))
    for name in ("exper", "x", "w", "educ"):
        if rng.random() < 0.8:
            missing = rng.random(rows) < rng.uniform(0.1, 0.6)
            if rng.random() < 0.5:
                missing &= frame.year.isin(rng.integers(0, periods, 2))
            frame[name] = frame[name].mask(missing)
    return frame, ["educ", "exper", "x", "w", *dummies]


@pytest.mark.parametrize("seed", [7, 22, 186, 201, 270, 368, 395])
def test_no_term_is_left_out_that_could_stay_once_the_others_are(seed):
    """Each of these had one: it was judged beside a term that was itself left out later."""
    frame, regressors = gappy(seed)
    answer = unheld(frame, regressors)
    left_out = {*answer["neverChange"], *(term for held in answer["collinear"] for term in held["leaveOut"])}
    stay = [term for term in regressors if term not in left_out]
    assert unheld(frame, stay) == {"neverChange": [], "collinear": []}
    for term in left_out:
        assert unheld(frame, [*stay, term]) != {"neverChange": [], "collinear": []}, term


def test_every_term_the_period_dummies_already_hold_is_left_out(wagepan):
    """Dummies built from the time column are period dummies as the file's own are; so is one year's alone."""
    built = {f"year_{y}": (wagepan.year == y).astype(float) for y in range(1981, 1988)}
    frame = wagepan.assign(**built, age=wagepan.exper + wagepan.educ + 6)
    assert unheld(frame, ["age", *built, "exper", "union"])["collinear"] == [
        {"terms": ["age", *built, "exper"], "leaveOut": ["age", "exper"]}
    ]
    copy = wagepan.assign(late=2 * wagepan.d87)
    assert unheld(copy, ["late", "d87", "union"])["collinear"] == [{"terms": ["late", "d87"], "leaveOut": ["late"]}]


@pytest.mark.parametrize(
    ("regressors", "terms", "time"),
    [
        (["exper", "year", "union"], ["exper", "year"], "year"),
        (["exper", *YEARS, "union"], ["exper", *YEARS], None),
        (["union", "d80", *YEARS], ["d80", *YEARS], "year"),
        (["exper", "d80", *YEARS], ["exper", "d80", *YEARS], "year"),
        (["part", "rest", *YEARS], ["part", "rest", *YEARS], "year"),
        (["event87", "twice", "union"], ["event87", "twice"], "year"),
    ],
    ids=["no dummies", "no time column", "every period's dummy", "those and experience", "either of two", "an event"],
)
def test_a_collinear_set_with_no_one_choice_is_named_whole_and_nothing_chosen(wagepan, regressors, terms, time):
    """part and rest add to experience, so leaving out either is enough; event87 is 1 in one year for some workers only,
    so it is no period dummy."""
    event = ((wagepan.year == 1987) & (wagepan.nr % 2 == 0)).astype(int)
    d80 = (wagepan.year == 1980).astype(int)
    frame = wagepan.assign(
        part=wagepan.hours, rest=wagepan.exper - wagepan.hours, event87=event, twice=2 * event, d80=d80
    )
    assert unheld(frame, regressors, time)["collinear"] == [{"terms": terms, "leaveOut": None}]


def test_what_fixed_effects_cannot_hold_is_judged_on_the_rows_the_model_uses(wagepan):
    changes = wagepan.groupby("nr").married.transform("nunique") > 1
    frame = wagepan.assign(lwage=wagepan.lwage.mask(changes))
    assert unheld(frame, CHANGING)["neverChange"] == ["married"]
    assert unheld(wagepan, CHANGING)["neverChange"] == []
    assert "one row" in refused(unheld, wagepan[~wagepan.nr.duplicated()], CHANGING).message


def test_a_term_only_a_dropped_controls_missing_values_kept_still_stays(wagepan):
    """score never changes and is known only for workers whose married never does, so on the rows with a score married
    never changes either; the model without score has every row, where it does. late is known only in 1986 and 1987,
    where d87 holds it, and there spell, which changes in other years, is a copy of late."""
    changes = wagepan.groupby("nr").married.transform("nunique") > 1
    frame = wagepan.assign(score=wagepan.educ.mask(changes))
    assert unheld(frame, ["score", *CHANGING]) == {"neverChange": ["score"], "collinear": []}
    assert unheld(frame, ["educ", *CHANGING, "score"])["neverChange"] == ["educ", "score"]
    assert unheld(frame, ["score"]) == {"neverChange": ["score"], "collinear": []}
    # With the control that changes instead, the rows stay as few, and so does what married can't show.
    kept = wagepan.assign(score=wagepan.hours.mask(changes))
    assert unheld(kept, ["score", *CHANGING]) == {"neverChange": ["married"], "collinear": []}

    late = wagepan.exper.where(wagepan.year >= 1986)
    frame = wagepan.assign(late=late, spell=late.fillna(wagepan.hours))
    assert unheld(frame, ["late", "spell", "union", "d87"]) == {
        "neverChange": [],
        "collinear": [{"terms": ["late", "spell", "d87"], "leaveOut": ["late"]}],
    }

    # Known together only for the third of the workers whose values of both are fixed, each changes without the other.
    third = wagepan.nr % 3
    first, second = (wagepan.hours.where(third == i).mask(third == 2, 1) for i in (0, 1))
    frame = wagepan.assign(first=first, second=second)
    assert unheld(frame, ["first", "second", "union"]) == {"neverChange": ["second"], "collinear": []}


def test_a_calendar_year_trend_over_many_periods_is_held_by_every_period_dummy():
    """Over 45 years the first dummy's share of the relation is within 1e-8 of nothing beside the calendar year's."""
    years = range(1960, 2005)
    rng = np.random.default_rng(4)
    frame = pd.DataFrame({"nr": np.repeat(np.arange(20), 45), "year": np.tile(years, 20)})
    dummies = {f"y{year}": (frame.year == year).astype(int) for year in years[1:]}
    frame = frame.assign(**dummies, trend=frame.year, lwage=rng.normal(size=900), union=rng.normal(size=900))
    assert unheld(frame, ["trend", "union", *dummies])["collinear"] == [
        {"terms": ["trend", *dummies], "leaveOut": ["trend"]}
    ]


def test_rows_with_no_unit_are_left_out_and_counted_by_every_estimator(wagepan):
    frame = wagepan.assign(nr=wagepan.nr.where(wagepan.index % 10 != 0))
    missing = int(frame.nr.isna().sum())
    results = [estimated(frame, panel_spec(kind, WITHIN)) for kind in ("fe", "re")]
    ols = pooled.estimate(
        frame,
        panel_spec("fe", WITHIN) | {"estimator": {"kind": "ols"}},
        focus="union",
        small_sample=False,
        built={},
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
        (
            lambda w: w[w.nr.isin(w.nr.unique()[:4]) & (w.year < 1982)],
            ["hours", "exper", "expersq", "union"],
            "classical",
            "4 slopes that change within them but only 8 complete rows",
        ),
    ],
)
def test_a_model_the_panel_cannot_estimate_is_refused_in_plain_words(wagepan, kind, rows, regressors, se, says):
    error = refused(estimated, rows(wagepan), panel_spec(kind, regressors, se))
    assert error.kind == "bad-request"
    assert says in error.message


ONE_ALONE = "There is no clustered SE, because the rows of one cluster alone identify this estimate"


def answers(kind: str, frame: pd.DataFrame, spec: dict, focus: str) -> dict:
    """The result of spec's model by pooled OLS, fixed or random effects, its coefficients by term too."""
    if kind != "ols":
        return estimated(frame, spec, focus)
    spec = spec | {"estimator": {"kind": "ols"}}
    result = pooled.estimate(frame, spec, focus=focus, small_sample=False, built={})
    return result | {"by": {coef["term"]: coef for coef in result["coefs"]}}


@pytest.mark.parametrize("kind", ["ols", "fe", "re"])
def test_a_term_one_unit_alone_identifies_keeps_its_estimate_and_leaves_out_its_clustered_se(wagepan, kind):
    """The unit's own scores sum to zero, so a clustered SE of the term leaves out its error and is far too small."""
    treated = ((wagepan.nr == 45) & (wagepan.year >= 1984)).astype(int)
    frame, terms = wagepan.assign(treated=treated), ["treated", "union", "expersq"]
    spec = panel_spec(kind, terms)
    result = answers(kind, frame, spec, "treated")
    classical = answers(kind, frame, panel_spec(kind, terms, "classical"), "treated")
    lone = result["by"]["treated"]
    assert lone.keys() == {"term", "estimate", "unavailable", "classicalSe"}
    assert lone["unavailable"].startswith(ONE_ALONE)
    close(lone["estimate"], classical["by"]["treated"]["estimate"])
    close(lone["classicalSe"], classical["by"]["treated"]["se"])
    assert result["mde"] == {"unavailable": lone["unavailable"]}
    assert result["f"]["kind"] == "too-few-clusters"
    assert all("se" in result["by"][term] for term in ("union", "expersq"))
    own, other = {"term": "treated", "weight": 1}, {"term": "union", "weight": -1}
    for combination in ([own], [own, other]):
        test = {"kind": "linear", "combination": combination, "value": 0}
        error = refused(answered, kind, frame, spec, test)
        assert error.kind == "no-test" and error.message.startswith(ONE_ALONE)
    for tested in (["treated"], ["treated", "union"]):
        error = refused(answered, kind, frame, spec, {"kind": "joint", "terms": tested})
        assert error.kind == "no-test" and "vary in too few of the clusters" in error.message
    assert answered(kind, frame, spec, {"kind": "joint", "terms": ["union", "expersq"]})["statistic"] > 0


@pytest.mark.parametrize("kind", ["ols", "re"])
def test_a_dummy_for_one_unit_only_leaves_out_its_clustered_se(wagepan, kind):
    frame = wagepan.assign(one=(wagepan.nr == 45).astype(int))
    by = answers(kind, frame, panel_spec(kind, ["one", "union"]), "union")["by"]
    assert by["one"]["unavailable"].startswith(ONE_ALONE)
    assert all("se" in by[term] for term in ("const", "union"))
    # Beside a dummy for all but two units, one of the two has the intercept to itself.
    rest = frame.assign(rest=(~wagepan.nr.isin([45, 13])).astype(int))
    by = answers(kind, rest, panel_spec(kind, ["one", "rest"]), "rest")["by"]
    assert all(by[term]["unavailable"].startswith(ONE_ALONE) for term in ("const", "one", "rest"))


@pytest.mark.parametrize("kind", ["ols", "fe", "re"])
def test_the_ses_one_cluster_cannot_give_are_those_exact_arithmetic_names(kind):
    """On small panels of sparse whole numbers: without one unit's rows, whether the rest still identify each term."""
    found = {True: 0, False: 0}
    for seed in range(150):
        design = sparse_panel(seed, kind)
        frame, regressors = framed(design)
        spec = panel_spec(kind, regressors, outcome="y") | {"clusterBy": "firm"}
        spec |= {"estimator": {"kind": kind, "unit": "firm"}}
        try:
            by = answers(kind, frame, spec, "x0")["by"]
        except EngineError as error:
            # A model the panel can't estimate, which exact arithmetic says too, is another test's.
            assert error.kind in ("bad-request", "collinear", "never-changes"), error
            continue
        for term, one in zip(regressors, decided_by_one(design), strict=True):
            assert by[term].get("unavailable", "").startswith(ONE_ALONE) == one, (seed, term)
            found[one] += 1
    assert min(found.values()) > 30, found


@pytest.mark.parametrize("se", ["classical", "cluster"])
@pytest.mark.parametrize("kind", ["ols", "fe", "re"])
def test_a_row_that_alone_identifies_a_term_stops_estimation_under_every_se_type(wagepan, kind, se):
    frame = wagepan.assign(once=((wagepan.nr == 45) & (wagepan.year == 1984)).astype(int))
    row = frame.index[frame.once == 1][0] + 1
    error = refused(answers, kind, frame, panel_spec(kind, ["once", "union"], se), "union")
    assert error.kind == "bad-request"
    assert f"row {row:,}" in error.message and "once" in error.message and "union" not in error.message


def test_two_rows_a_unit_leave_fixed_effects_nothing_to_judge_one_units_change_by(wagepan):
    """Without either row the unit's change is gone, so both are fitted exactly; pooled OLS and random effects have the
    other units' levels too. A unit of one row, which its own effect always fits, is no such row."""
    pairs = wagepan[wagepan.year.isin([1980, 1981])]
    frame = pairs.assign(level=np.where(pairs.nr == 45, pairs.year - 1980, pairs.educ)).iloc[1:]
    both = frame.index[frame.nr == 45] + 1
    error = refused(estimated, frame, panel_spec("fe", ["level", "union"], "classical"))
    assert f"rows {both[0]:,} and {both[1]:,}" in error.message and "identify level," in error.message
    assert "se" in estimated(frame, panel_spec("re", ["level", "union"]))["by"]["level"]


@pytest.mark.parametrize("kind", ["fe", "re"])
def test_a_row_far_out_on_one_regressor_names_that_regressor_alone(kind):
    """x's slope rests on row 9, a million out, and z's on every row. Under fixed effects x's levels differ so much from
    unit to unit that its million shows only within row 9's unit, where z has the further level."""
    rng = np.random.default_rng(5)
    units = np.repeat(np.arange(30), 5)
    x, z, y = rng.normal(size=(3, 150))
    x[8], z[8] = 1e6, 3
    if kind == "fe":
        x += (1e8 * rng.normal(size=30) * (np.arange(30) != 1))[units]
    frame = pd.DataFrame({"x": x, "z": z, "y": y, "nr": units})
    error = refused(answers, kind, frame, panel_spec(kind, ["z", "x"], "classical", "y"), "z")
    says = "random effects" if kind == "re" else "the model"
    assert f"Without row 9 {says} can't identify x, so" in error.message


# Random effects


@pytest.fixture(params=["balanced", "unbalanced"])
def few(request, wagepan) -> pd.DataFrame:
    """120 workers, few enough for an error covariance matrix over all their rows."""
    if request.param == "balanced":
        return wagepan[wagepan.nr.isin(wagepan.nr.unique()[:120])]
    return unbalanced(wagepan)


def nested_clusters(seed: int, kind: str) -> Design:
    """A panel of 24 units of 2 to 5 rows in 8 regions, whose errors share a part in each region."""
    rng = np.random.default_rng(seed)
    units = np.repeat(np.arange(24), rng.integers(2, 6, 24))
    regions = rng.permutation(np.repeat(np.arange(8), 3))[units]
    x = rng.normal(size=(24, 3))[units] + rng.normal(size=(len(units), 3))
    y = x.sum(axis=1) + rng.normal(size=(24, 1))[units, 0] + rng.normal(size=(8, len(units)))[regions, 0]
    y += rng.normal(size=len(units)) * (1 + regions)
    keep = np.zeros(len(units))
    if kind == "re":
        row, unit = components(Design("regions", y, x, units, np.eye(4)[1:], np.zeros(3), 1.0))
        keep = np.sqrt(row / (row + np.bincount(units)[units] * unit))
    return Design("regions", y, x, units, np.eye(4)[1:], np.zeros(3), 1.0, keep, clusters=regions)


@pytest.mark.parametrize("by", ["engine", "script"])
@pytest.mark.parametrize("kind", ["fe", "re"])
def test_ses_clustered_above_the_unit_are_the_exact_ones(kind, by, request):
    """With clusters less one degrees of freedom and xtreg's small-sample factor, as exact arithmetic has them."""
    for seed in range(12):
        design = nested_clusters(seed, kind)
        exact = Exact(design)
        frame, regressors = framed(design)
        frame = frame.assign(region=design.clusters)
        joint = {"kind": "joint", "terms": regressors[:2]}
        if by == "engine":
            spec = panel_spec(kind, regressors) | {"outcome": "y", "clusterBy": "region"}
            spec["estimator"] = {"kind": kind, "unit": "firm"}
            result = estimated(frame, spec, "x0")
            tested = refine.run_test(frame, spec, joint, small_sample=False, **PLAIN)
        else:
            script = request.getfixturevalue("script")
            run = script["panel_fit"](frame, kind, "firm", "y", regressors, "cluster", cluster="region")
            result = script["estimate"](run, "x0", "level", [])
            result["by"] = {coef["term"]: coef for coef in result["coefs"]}
            tested = script["joint"](run, joint["terms"])
        assert (result["df"], result["f"]["df"], result["clusterBy"]) == (7, [3, 7], "region")
        for term, estimate, variance in zip(regressors, exact.estimates(), exact.variances("cluster"), strict=True):
            coef, se = result["by"][term], float(variance) ** 0.5
            assert coef["se"] == pytest.approx(se, rel=1e-8)
            assert coef["p"] == pytest.approx(2 * stats.t.sf(abs(float(estimate)) / se, 7), rel=1e-7)
        assert result["f"]["stat"] == pytest.approx(exact.f("cluster"), rel=1e-7)
        two = Exact(design._replace(restrictions=np.eye(4)[1:3], values=np.zeros(2)))
        assert tested["statistic"] == pytest.approx(two.f("cluster"), rel=1e-7)
        assert tested["df"] == [2, 7]


def test_ses_clustered_above_the_unit_are_native_statsmodels(workers):
    """Fixed effects through OLS on unit dummies, with xtreg's factor in place of the one that counts them."""
    frame = regions(workers)
    params, _ = dummies_covariance(frame)
    fit = dummies(frame).fit(cov_type="cluster", cov_kwds={"groups": frame.region}, use_t=True)
    n, units, slopes = len(frame), frame.nr.nunique(), len(WITHIN)
    covariance = fit.cov_params().loc[WITHIN, WITHIN] * (n - units - slopes) / (n - slopes - 1)
    result = estimated(frame, panel_spec("fe", WITHIN) | {"clusterBy": "region"})
    check_table(result, params, covariance, frame.region.nunique() - 1)
    for name in WITHIN:
        close(result["by"][name]["classicalSe"], dummies(frame).fit().bse[name])


@pytest.mark.parametrize("kind", ["fe", "re"])
def test_a_column_that_changes_within_a_unit_cannot_cluster_its_ses(wagepan, kind):
    """As the model's rows have it: the one row on which a worker is in another region counts only when it is used."""
    frame = regions(wagepan)
    frame.loc[3, "region"] += 1
    spec = panel_spec(kind, ["union", "married"]) | {"clusterBy": "region"}
    error = refused(estimated, frame, spec)
    assert (error.kind, error.message) == (
        "bad-request",
        "SEs of fixed and random effects can't be clustered by region here, because it changes within nr. Cluster by "
        "nr or by a column that never changes within it, or use classical SEs.",
    )
    assert refused(panel.hausman, frame, spec, time="year").message == error.message
    assert estimated(frame.assign(union=frame.union.where(frame.index != 3)), spec)["clusterBy"] == "region"
    assert estimated(frame, spec | {"excludeRows": [3]})["n"] == len(frame) - 1


@pytest.mark.parametrize("kind", ["fe", "re"])
def test_rows_without_the_cluster_columns_value_are_left_out_and_counted(wagepan, kind):
    frame = regions(wagepan)
    frame["region"] = frame.region.where(frame.region > 3)
    spec = panel_spec(kind, ["union", "married"]) | {"clusterBy": "region"}
    result, rest = estimated(frame, spec), estimated(frame.dropna(), spec)
    assert result["rowsLost"]["region"] == frame.region.isna().sum() > 0
    assert (result["coefs"], result["panel"], result["df"]) == (rest["coefs"], rest["panel"], 35)
    test = {"time": "year"}
    assert panel.hausman(frame, spec, **test) == panel.hausman(frame.dropna(), spec, **test)


@pytest.mark.parametrize("kind", ["fe", "re"])
def test_a_model_needs_more_clusters_than_slopes_and_one_cluster_alone_gives_no_se(wagepan, kind):
    frame = regions(wagepan).assign(few=wagepan.nr % 3)
    error = refused(estimated, frame, panel_spec(kind, CHANGING) | {"clusterBy": "few"})
    assert error.kind == "bad-request"
    assert "SEs clustered by few need more groups than slopes: few has 3 here and the model has 3" in error.message
    # Many workers of one region only: enough units and one cluster.
    frame["treated"] = ((frame.region == 5) & (frame.year >= 1984)) * 1
    assert frame.nr[frame.treated == 1].nunique() > 5
    spec = panel_spec(kind, ["treated", "union"])
    assert "se" in estimated(frame, spec)["by"]["treated"]
    by = estimated(frame, spec | {"clusterBy": "region"})["by"]
    assert by["treated"]["unavailable"].startswith(ONE_ALONE) and "se" in by["union"]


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


def gls(frame, exog: pd.DataFrame, clusters: pd.Series | None = None, regressors=EXAMPLE_144):
    """Random effects by another route: native OLS, classical and clustered (by unit, or by clusters), on data whitened
    by the errors' whole covariance, e on the diagonal plus u between any two rows of a unit. Not sm.GLS, whose scipy
    Cholesky factor (lower=True) is wrong from 64 rows on macOS's Accelerate."""
    e, u = variances(frame, regressors)
    units = frame.nr.to_numpy()
    covariance = e * np.eye(len(frame)) + u * (units[:, None] == units[None, :])
    root = np.linalg.cholesky(np.linalg.inv(covariance)).T
    model = sm.OLS(root @ frame.lwage.to_numpy(), pd.DataFrame(root @ exog.to_numpy(), columns=exog.columns))
    return model.fit(), model.fit(
        cov_type="cluster", cov_kwds={"groups": units if clusters is None else clusters}, use_t=True
    )


def with_constant(frame, regressors=EXAMPLE_144) -> pd.DataFrame:
    return sm.add_constant(frame[regressors].astype(float), has_constant="add")


def test_pooled_ols_and_random_effects_print_table_14_2(wagepan):
    """Wooldridge Table 14.2, columns 1 and 2, their values recalled from the book, not read from it."""
    spec = panel_spec("re", EXAMPLE_144, "classical")
    ols = pooled.estimate(wagepan, spec | {"estimator": {"kind": "ols"}}, focus="educ", small_sample=False, built={})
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


@pytest.mark.parametrize("kind", ["fe", "re"])
@pytest.mark.parametrize("balanced", [True, False], ids=["balanced", "unbalanced"])
def test_a_calendar_years_powers_are_all_kept_whatever_its_level_and_the_number_of_rows(balanced, kind):
    """Calendar years beside their square and cube span what years since the panel's start do, over any number of rows.
    With the same years for every unit only the rows' variance rests on them; otherwise the units' does too."""
    frame = trended(balanced)
    trends = ["year", "year2", "year3"], ["t", "t2", "t3"]
    specs = [panel_spec(kind, ["x", *powers]) | {"outcome": "y"} for powers in trends]
    raw, start = (estimated(frame, spec, "x") for spec in specs)
    for number in ("estimate", "se", "classicalSe"):
        assert raw["by"]["x"][number] == pytest.approx(start["by"]["x"][number], rel=1e-6)
    assert 0.1 < start["panel"]["unitShare"] < 0.9
    assert raw["panel"]["unitShare"] == pytest.approx(start["panel"]["unitShare"], rel=1e-6)
    raw, start = (panel.hausman(frame, spec, time="year") for spec in specs)
    assert raw["terms"] == start["terms"] == ["x"]
    assert raw["statistic"] == pytest.approx(start["statistic"], rel=1e-4)
    assert raw["textbook"]["statistic"] == pytest.approx(start["textbook"]["statistic"], rel=1e-4)


@pytest.mark.parametrize("kind", ["fe", "re"])
def test_no_number_of_rows_makes_a_calendar_years_fourth_power_pass_for_rounding(kind):
    """The rows' and the units' variances, and so random effects' estimates, need every power the model holds."""
    frame = trended(balanced=False)
    trends = ["year", "year2", "year3", "year4"], ["t", "t2", "t3", "t4"]
    raw, start = (
        estimated(frame, panel_spec(kind, ["x", *powers]) | {"outcome": "y4"}, "x")["by"]["x"] for powers in trends
    )
    # The powers are near copies, so the slope keeps some rounding and its SE is left out.
    assert raw["estimate"] == pytest.approx(start["estimate"], rel=1e-4)


def test_no_number_of_rows_makes_a_small_change_beside_a_units_high_level_pass_for_rounding():
    frame = trended(balanced=True)
    levels = np.random.default_rng(5).integers(0, 10**11, 40_000)[frame.nr]
    change = frame.x.round(0)
    frame = frame.assign(change=change, high=levels + change)
    high, low = (
        estimated(frame, panel_spec("fe", [name, "t"]) | {"outcome": "y"}, name)["by"][name]
        for name in ("high", "change")
    )
    assert high["estimate"] == pytest.approx(low["estimate"], rel=1e-6)
    assert high["se"] == pytest.approx(low["se"], rel=1e-6)


def test_a_term_one_unit_identifies_is_the_only_one_without_an_se_beside_a_calendar_years_powers():
    frame = trended(balanced=False)
    frame = frame.assign(treated=((frame.nr == 7) & (frame.t > frame.t[frame.nr == 7].min())) * 1)
    by = estimated(frame, panel_spec("re", ["x", "treated", "year", "year2"]) | {"outcome": "y"}, "x")["by"]
    assert [term for term, coef in by.items() if "unavailable" in coef] == ["treated"]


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


def near_copies(seed: int, noise: float, gap: float) -> Design:
    """An outcome that is b but for a share of noise, beside a and a copy of it, a + gap b, in panels of 1 to 5 rows a
    unit."""
    rng = np.random.default_rng(seed)
    units = np.repeat(np.arange(14), rng.permutation([1, 2, 3, 3, *[4] * 6, *[5] * 4]))
    a, b, e = rng.normal(size=(3, len(units)))
    effects = 10.0 ** rng.uniform(-2, 1) * rng.normal(size=14)[units]
    x = np.column_stack([a, a + gap * b])
    return Design("near", b + noise * (e + effects), x, units, np.eye(3)[1:], np.zeros(2), 1.0)


@pytest.fixture(params=["engine", "script"])
def panel_answer(request):
    """estimate of a panel design's model under classical SEs, by the engine and by the exported script."""

    def by_engine(design: Design, kind: str) -> dict:
        frame, regressors = framed(design)
        spec = {"outcome": "y", "regressors": regressors, "estimator": {"kind": kind, "unit": "firm"}}
        return estimated(frame, spec | {"se": "classical"}, "x0")

    def by_script(design: Design, kind: str) -> dict:
        script = request.getfixturevalue("script")
        frame, regressors = framed(design)
        run = script["panel_fit"](frame, kind, "firm", "y", regressors, "classical")
        result = script["estimate"](run, "x0", "level", [])
        return result | {"by": {coef["term"]: coef for coef in result["coefs"]}}

    return by_engine if request.param == "engine" else by_script


def test_the_variance_components_beside_near_copies_are_the_exact_ones(panel_answer):
    """The copy's own part of b is all that explains the outcome, and rounding the changes within the units, or the
    averages, moves it by a part in a hundred thousand of itself for a copy 1e-11 away."""
    wrong = []
    for seed in range(120):
        rng = np.random.default_rng([seed, 1])
        noise, gap = 10.0 ** rng.uniform(-5, 0), 10.0 ** rng.uniform(-11, -3)
        design = near_copies(seed, noise, gap)
        row, unit = components(design)
        random = panel_answer(design, "re")
        keep = np.sqrt(row / (row + np.bincount(design.groups)[design.groups] * unit))
        exact = Exact(design._replace(keep=keep)).estimates().astype(float)
        off = max(abs(random["by"][f"x{i}"]["estimate"] / exact[i] - 1) for i in (0, 1))
        share = abs(random["panel"]["unitShare"] - unit / (unit + row))
        if share > 1e-6 or off > 1e-5:
            wrong.append((seed, noise, gap, share, off))
    assert not wrong


@pytest.mark.parametrize("kind", ["ols", "fe", "re"])
def test_a_perfect_fit_is_refused_behind_a_near_copy_too(kind):
    """The outcome is what a regressor's near copy adds to it, so its slopes are 2^30 and more."""
    given = []
    for seed, power in itertools.product(range(12), (24, 28, 30, 32, 34, 36)):
        rng = np.random.default_rng(seed)
        a, b = np.round(rng.normal(size=(2, 48)) * 1024) / 1024
        frame = pd.DataFrame({"x0": a, "x1": a + 2.0**-power * b, "y": b, "nr": np.repeat(np.arange(12), 4)})
        spec = panel_spec(kind, ["x0", "x1"], "classical") | {"outcome": "y"}
        try:
            answers(kind, frame, spec, "x0")
        except EngineError as error:
            assert "with no residual left to estimate standard errors from" in error.message
        else:
            given.append((seed, power))
    assert not given


def test_random_effects_beside_a_near_copy_a_million_from_zero_has_the_exact_ses(panel_answer):
    """The copy's own part is a hundredth of a millionth, so what rounding takes from a unit average shows in it."""
    rng = np.random.default_rng(3)
    units = np.repeat(np.arange(14), rng.permutation([1, 2, 3, 3, *[4] * 6, *[5] * 4]))
    a, b, e = rng.normal(size=(3, len(units)))
    x = np.column_stack([1e6 + a, 1e6 + a + 1e-8 * b])
    design = Design("far", b + e + rng.normal(size=14)[units], x, units, np.eye(3)[1:], np.zeros(2), 1.0)
    row, unit = components(design)
    keep = np.sqrt(row / (row + np.bincount(units)[units] * unit))
    exact = np.sqrt(Exact(design._replace(keep=keep)).variances("classical").astype(float))
    result = panel_answer(design, "re")
    assert [result["by"][term]["se"] for term in ("x0", "x1")] == pytest.approx(exact, rel=1e-6)


@pytest.mark.parametrize("level", [0, 0.3, 1990, 1e6])
def test_a_prediction_with_one_average_in_every_unit_has_no_between_r_squared(panel_answer, level):
    rng = np.random.default_rng(36)
    units = np.repeat(np.arange(24), 5)
    # Tenths in another order in each unit, so that rounding tells their averages apart.
    rows = np.array([[0.1, 0.3], [0.2, 0.1], [0.3, 0.4], [0.4, 0.1], [0.6, 0.5]])
    x = level + np.concatenate([rng.permutation(rows) for _ in range(24)])
    y = 5 * x[:, 0] + rng.normal(size=24)[units] + rng.normal(size=120)
    r2 = panel_answer(Design("one average", y, x, units, np.eye(3)[1:], np.zeros(2), 1.0), "re")["panel"]["r2"]
    assert r2["between"] == 0 < r2["within"]


def test_near_copies_with_one_average_in_every_unit_have_no_between_r_squared(panel_answer):
    """Their large slopes cancel in the prediction, and leave it the rounding of numbers far larger than it is."""
    rng = np.random.default_rng(36)
    units, moves = np.repeat(np.arange(24), 4), rng.integers(-9, 10, (24, 2, 2))
    a, b = 0.7 + np.stack([moves[:, 0], moves[:, 1], -moves.sum(axis=1), 0 * moves[:, 0]], axis=1).reshape(96, 2).T / 10
    y = 5 * (a + b) + rng.normal(size=24)[units] + rng.normal(size=96)
    x = np.column_stack([a, a + 1e-5 * b])
    r2 = panel_answer(Design("near copies", y, x, units, np.eye(3)[1:], np.zeros(2), 1.0), "re")["panel"]["r2"]
    assert r2["between"] == 0 < r2["within"]


@pytest.mark.parametrize("part", [2.0**-38, 2.0**-47])
def test_unit_averages_that_barely_differ_keep_their_between_r_squared(panel_answer, part):
    """The averages of the regressor are the unit's own number times part, which the changes within units, adding up to
    0 in each, hold exactly beside them."""
    rng = np.random.default_rng(3)
    units, own = np.repeat(np.arange(24), 4), rng.integers(-4, 5, 24)
    moves = np.array([rng.permutation([-3.0, -1.0, 0.0, 4.0]) for _ in range(24)]).ravel()
    y = moves + own[units] + rng.integers(-4, 5, 96)
    design = Design("barely", y, (moves + part * own[units])[:, None], units, np.eye(2)[1:], np.zeros(1), 1.0)
    r2 = np.corrcoef(own, np.bincount(units, y))[0, 1] ** 2
    assert panel_answer(design, "re")["panel"]["r2"]["between"] == pytest.approx(r2, rel=1e-9)


def test_units_far_apart_keep_their_within_r_squared(panel_answer):
    """With one regressor it is that of the changes within units, whose averages the numbers here hold exactly."""
    rng = np.random.default_rng(8)
    units = np.repeat(np.arange(30), 4)
    moves = np.array([rng.permutation([-3.0, -1.0, 0.0, 4.0]) for _ in range(30)]).ravel()
    y = moves + rng.integers(-4, 5, 120)
    r2 = np.corrcoef(moves, y - (np.bincount(units, y) / 4)[units])[0, 1] ** 2
    x = 2.0**41 * rng.permutation(30)[units] + moves
    found = panel_answer(Design("far apart", y, x[:, None], units, np.eye(2)[1:], np.zeros(1), 1.0), "re")
    assert found["panel"]["r2"]["within"] == pytest.approx(r2, rel=1e-9)


def test_random_effects_between_regression_leaves_out_unit_averages_that_are_rounding():
    """A regressor taken from its unit averages has averages of rounding alone, which are no regressor between units."""
    rng = np.random.default_rng(0)
    counts = rng.integers(2, 7, 60)
    units = np.repeat(np.arange(60), counts)
    hours, z, e = rng.normal(size=(3, len(units)))
    frame = pd.DataFrame({"nr": units, "hours": 100 * hours, "z": z, "y": z + e + rng.normal(size=60)[units]})
    frame["inside"] = frame.hours - frame.groupby("nr").hours.transform("mean")
    result = estimated(frame, panel_spec("re", ["inside", "z"], "classical", "y"), "z")
    row = dummies(frame, ["inside", "z"], "y").fit().mse_resid
    between = smf.ols("y ~ z", frame.groupby("nr")[["y", "z"]].mean()).fit().mse_resid
    unit = between - row * (1 / counts).mean()
    assert result["panel"]["unitShare"] == pytest.approx(unit / (unit + row), rel=1e-8)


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


# The Hausman tests


def test_the_hausman_tests_on_example_14_4(wagepan):
    """The values of an independent recomputation on December 22, 2026: chi-squared(3) 28.12 and F(3, 544) 9.96."""
    result = panel.hausman(wagepan, panel_spec("re", EXAMPLE_144), time="year")
    assert result["terms"] == CHANGING
    printed(result["textbook"]["statistic"], "28.12")
    assert result["textbook"]["df"] == 3
    printed(result["statistic"], "9.96")
    assert result["df"] == [3, 544]
    assert result["conclusion"] == {"significant": True, "borderline": False}


def one_row_in_1981(few: pd.DataFrame) -> pd.DataFrame:
    """1981 left to one row of one worker and to three workers with no other, so beside the unit effects that one row
    alone identifies d81."""
    lone = few.nr.isin(few.nr.unique()[1:4])
    return few[np.where(lone, few.year == 1981, (few.year != 1981) | (few.nr == few.nr.iloc[0]))]


@pytest.mark.parametrize("rows", [lambda few: few, one_row_in_1981], ids=["every row", "one row in 1981"])
@pytest.mark.parametrize("se", ["classical", "cluster"])
def test_both_hausman_tests_match_their_formulas_on_native_estimates(few, se, rows):
    """Robust: the Wald F, clustered by unit, of the unit averages added to random effects. Textbook: d'(V_fe -
    V_re)^-1 d of the classical estimates, chi-squared."""
    few = rows(few)
    result = panel.hausman(few, panel_spec("re", EXAMPLE_144, se), time="year")
    averages = few.groupby("nr")[CHANGING].transform("mean").add_suffix("_average")
    _, robust = gls(few, pd.concat([with_constant(few), averages], axis=1))
    added = robust.f_test(np.eye(robust.params.size)[-3:])
    close(result["statistic"], float(added.fvalue))
    close(result["p"], float(added.pvalue))
    assert result["df"] == [3, few.nr.nunique() - 1]
    fixed, (random, _) = dummies(few).fit(), gls(few, with_constant(few))
    d = fixed.params[CHANGING] - random.params[CHANGING]
    v = fixed.cov_params().loc[CHANGING, CHANGING] - random.cov_params().loc[CHANGING, CHANGING]
    statistic = d @ np.linalg.solve(v, d)
    assert result["textbook"] == pytest.approx(
        {"statistic": statistic, "df": 3, "p": stats.chi2.sf(statistic, 3)}, rel=1e-8
    )


def test_the_robust_hausman_test_clusters_as_the_model_does_above_the_unit(few):
    """The Wald F of the unit averages added to random effects on data whitened by the errors' whole covariance, under
    SEs clustered by region."""
    frame = regions(few)
    spec = panel_spec("re", EXAMPLE_144) | {"clusterBy": "region"}
    result = panel.hausman(frame, spec, time="year")
    averages = few.groupby("nr")[CHANGING].transform("mean").add_suffix("_average")
    _, robust = gls(frame, pd.concat([with_constant(few), averages], axis=1), frame.region)
    added = robust.f_test(np.eye(robust.params.size)[-3:])
    close(result["statistic"], float(added.fvalue))
    assert result["df"] == [3, frame.region.nunique() - 1]
    by_unit = panel.hausman(frame, panel_spec("re", EXAMPLE_144), time="year")
    assert result["textbook"] == by_unit["textbook"] and result["statistic"] != by_unit["statistic"]


def test_the_hausman_comparison_leaves_out_what_is_the_same_for_every_unit_in_a_period(wagepan):
    spec, frame = panel_spec("fe", WITHIN), unbalanced(wagepan)
    assert panel.hausman(frame, spec, time="year")["terms"] == CHANGING
    # A panel with no declared time column has no periods to know them by.
    assert panel.hausman(frame, spec, time=None)["terms"][:4] == [*CHANGING, "d81"]
    # On a balanced panel every worker's average of a period dummy is the same, so there is nothing to add.
    assert panel.hausman(wagepan, spec, time=None)["terms"] == CHANGING


def test_a_regressor_is_a_period_dummy_only_where_a_period_has_more_than_one_unit(wagepan):
    """Every row at its own time says nothing about units sharing a period."""
    frame = wagepan.assign(moment=np.arange(len(wagepan)))
    assert panel.hausman(frame, panel_spec("re", CHANGING), time="moment")["terms"] == CHANGING


def test_a_date_written_two_ways_is_one_period_to_a_models_terms(wagepan):
    """Every other worker's dates carry a midnight. A dummy for a period is one whichever way its rows write it, and a
    regressor that differs between the two halves in a period isn't the same for every worker there."""
    odd = wagepan.nr % 2 == 1
    date = wagepan.year.astype(str) + "-12-31" + np.where(odd, " 00:00", "")
    frame = wagepan.assign(date=date, half=(odd & (wagepan.year >= 1984)) * 1)
    held = {"neverChange": [], "collinear": [{"terms": ["exper", *YEARS], "leaveOut": ["exper"]}]}
    assert unheld(frame, ["exper", *YEARS], "date") == held
    spec = panel_spec("re", ["half", "union", *YEARS])
    assert panel.hausman(frame, spec, time="date")["terms"] == ["half", "union"]


@pytest.mark.parametrize(
    ("kind", "se"), [("ols", "cluster"), ("2sls", "cluster"), ("fe", "cluster"), ("re", "cluster"), ("fe", "classical")]
)
def test_a_date_written_two_ways_is_one_unit_and_one_cluster_to_a_model(wagepan, kind, se):
    """Workers known by a date, written with a midnight in every other year."""
    day = (pd.Timestamp("2020-01-01") + pd.to_timedelta(pd.factorize(wagepan.nr)[0], "D")).strftime("%Y-%m-%d")
    frame = wagepan.assign(day=day + np.where(wagepan.year % 2 == 1, " 00:00", ""))

    def estimated(unit):
        cluster = {"clusterBy": unit} if se == "cluster" else {}
        spec = {"outcome": "lwage", "regressors": CHANGING, "se": se, **cluster}
        if kind == "ols":
            return pooled.estimate(frame, spec, focus="union", small_sample=False, **PLAIN)
        if kind == "2sls":
            spec["estimator"] = {"kind": "2sls", "endogenous": "union", "instruments": ["educ"]}
            return iv.estimate(frame, spec, focus="union", judged_by=None, **PLAIN)
        spec["estimator"] = {"kind": kind, "unit": unit}
        return panel.estimate(frame, spec, focus="union", **PLAIN)

    by_day, by_nr = estimated("day"), estimated("nr")
    assert by_day["rowsLost"].pop("day") == by_nr["rowsLost"].pop("nr") == 0
    assert by_day.pop("clusterBy", "day") == "day"
    by_nr.pop("clusterBy", None)
    assert by_day == by_nr


def test_the_time_column_itself_is_left_out_of_the_comparison(wagepan):
    spec = panel_spec("re", ["year", *CHANGING[1:]])
    assert panel.hausman(wagepan, spec, time="year")["terms"] == CHANGING[1:]


def test_the_hausman_test_is_refused_only_where_one_unit_alone_identifies_a_compared_term(wagepan):
    frame = wagepan.assign(
        treated=((wagepan.nr == 45) & (wagepan.year >= 1984)).astype(int), one=(wagepan.nr == 45).astype(int)
    )
    error = refused(panel.hausman, frame, panel_spec("re", ["treated", "union"], "classical"), time="year")
    assert error.kind == "no-test" and "vary in too few of the clusters" in error.message
    assert panel.hausman(frame, panel_spec("re", ["one", "union"], "classical"), time="year")["terms"] == ["union"]


def test_a_regressor_whose_unit_averages_the_model_already_holds_is_not_compared(wagepan):
    frame = wagepan.assign(union_average=wagepan.groupby("nr").union.transform("mean"))
    spec = panel_spec("re", [*CHANGING, "union_average"])
    assert unrefused(panel.hausman, frame, spec, time="year")["terms"] == ["expersq", "married"]


def test_the_hausman_test_compares_no_term_of_a_relation_between_the_averages(wagepan):
    """c is union, and d union and married, each beside something fixed about the worker."""
    fixed = pd.DataFrame(np.random.default_rng(2).normal(size=(wagepan.nr.nunique(), 2)), wagepan.nr.unique())
    own = fixed.loc[wagepan.nr].to_numpy()
    frame = wagepan.assign(c=wagepan.union + own[:, 0], d=wagepan.union + wagepan.married + own[:, 1])
    spec = panel_spec("re", ["union", "married", "c", "d", "expersq"])
    assert panel.hausman(frame, spec, time="year")["terms"] == ["expersq"]


def test_the_hausman_test_needs_more_units_than_the_slopes_it_adds_up_to(wagepan):
    frame = wagepan[wagepan.nr.isin(wagepan.nr.unique()[:6])]
    error = refused(panel.hausman, frame, panel_spec("re", ["union", "hours", "expersq"], "classical"), time="year")
    assert error.kind == "no-test"
    assert "makes 6 slopes" in error.message and "nr has 6 here" in error.message


def test_the_hausman_test_is_one_the_data_cant_give_where_only_fixed_effects_can_be_estimated():
    """Two units of three rows, on one regressor: random effects has no unit to spare for the units' own variance."""
    rng = np.random.default_rng(3)
    frame = pd.DataFrame({"nr": [1, 1, 1, 2, 2, 2], "x": rng.normal(size=6), "lwage": rng.normal(size=6)})
    fixed, random = (panel_spec(kind, ["x"], "classical") for kind in ("fe", "re"))
    assert np.isfinite(estimated(frame, fixed, "x")["by"]["x"]["se"])
    error = refused(panel.hausman, frame, fixed, time=None)
    assert error.kind == "no-test"
    assert error.message.startswith("Random effects needs more units than coefficients")
    assert error.message.endswith("nr has 2 here.")  # no regressor left out would give two units the test
    assert refused(estimated, frame, random, "x").kind == "bad-request"


def test_the_hausman_test_suggests_fewer_regressors_only_where_they_would_give_it(wagepan):
    three = wagepan[wagepan.nr.isin(wagepan.nr.unique()[:3])]
    error = refused(panel.hausman, three, panel_spec("fe", ["hours", "exper"]), time="year")
    assert error.kind == "no-test" and error.message.endswith("nr has 3 here. Leave some regressors out.")
    assert "p" in panel.hausman(three, panel_spec("fe", ["hours"]), time="year")


def test_the_hausman_test_is_one_the_data_cant_give_where_a_lone_row_stops_random_effects_alone():
    """A unit's own effect fits its only row, so fixed effects doesn't rest on it, however far out it is."""
    rng = np.random.default_rng(4)
    x, y = rng.normal(size=(2, 121))
    x[120] = 1e6
    frame = pd.DataFrame({"nr": [*np.repeat(np.arange(30), 4), 30], "x": x, "lwage": y})
    assert np.isfinite(estimated(frame, panel_spec("fe", ["x"]), "x")["by"]["x"]["se"])
    error = refused(panel.hausman, frame, panel_spec("fe", ["x"]), time=None)
    assert error.kind == "no-test"
    assert error.message.startswith("Without row 121 random effects can't identify x, so")


def test_a_hausman_test_with_nothing_to_compare_says_so(wagepan):
    error = refused(panel.hausman, wagepan, panel_spec("re", ["educ", "black", *YEARS]), time="year")
    assert error.kind == "nothing-to-compare"
    assert "nothing to compare" in error.message


def some(wagepan: pd.DataFrame, start: int, count: int) -> pd.DataFrame:
    return wagepan[wagepan.nr.isin(wagepan.nr.unique()[start : start + count])]


def test_the_textbook_hausman_statistic_says_when_it_cannot_be_computed(wagepan):
    """Among these 20 workers random effects' estimated variance of expersq is above fixed effects', so the variance
    difference the statistic divides by isn't positive definite; the robust test still answers."""
    frame = some(wagepan, 280, 20)
    fixed, random = (estimated(frame, panel_spec(kind, CHANGING, "classical"))["by"] for kind in ("fe", "re"))
    assert random["expersq"]["se"] > fixed["expersq"]["se"]
    result = panel.hausman(frame, panel_spec("re", CHANGING), time="year")
    assert set(result["textbook"]) == {"unavailable"}
    assert np.isfinite(result["statistic"]) and result["df"] == [3, 19]


@pytest.mark.parametrize(
    ("kind", "start", "count", "says"),
    [
        ("re", 0, 545, "differ at the 5 percent level, which random effects assumes they don't"),
        ("fe", 0, 545, "consistent with choosing fixed effects"),
        ("re", 120, 20, "No evidence at the 5 percent level against random effects"),
        ("fe", 120, 20, "random effects would be more precise"),
    ],
)
def test_the_hausman_reading_follows_the_robust_test_and_the_estimator_chosen(wagepan, kind, start, count, says):
    result = panel.hausman(some(wagepan, start, count), panel_spec(kind, CHANGING), time="year")
    assert says in result["reading"]
    assert result["conclusion"]["significant"] == (result["p"] < 0.05) == (count == 545)


# Tests, readings and plots


def restricted(params: pd.Series, covariance: pd.DataFrame, rows: list[dict], values: list[float]) -> float:
    r = pd.DataFrame(rows, columns=params.index).fillna(0).to_numpy()
    gap = r @ params.to_numpy() - values
    return gap @ np.linalg.solve(r @ covariance.to_numpy() @ r.T, gap) / len(rows)


@pytest.mark.parametrize("kind", ["fe", "re"])
@pytest.mark.parametrize("se", ["classical", "cluster"])
def test_every_hypothesis_test_is_a_wald_test_under_the_models_ses(few, kind, se):
    if kind == "fe":
        regressors, native = WITHIN, dummies(few).fit()
        params, v = native.params[WITHIN], native.cov_params().loc[WITHIN, WITHIN]
        classical, df = v, len(few) - few.nr.nunique() - len(WITHIN)
        if se == "cluster":
            params, v = dummies_covariance(few)
            df = few.nr.nunique() - 1
    else:
        regressors, (native, clustered) = EXAMPLE_144, gls(few, with_constant(few))
        params, classical, df = native.params, native.cov_params(), few.nr.nunique() - 1
        v = classical if se == "classical" else clustered.cov_params()
    spec = panel_spec(kind, regressors, se)

    joint = refine.run_test(few, spec, {"kind": "joint", "terms": YEARS}, small_sample=False, **PLAIN)
    f = restricted(params, v, [{year: 1} for year in YEARS], [0] * 7)
    close(joint["statistic"], f)
    close(joint["p"], stats.f.sf(f, 7, df))
    close(joint["classical"]["statistic"], restricted(params, classical, [{year: 1} for year in YEARS], [0] * 7))
    assert joint["df"] == [7, df] and "hc3" not in joint

    equal = [{"term": "union", "weight": 1}, {"term": "married", "weight": -1}]
    linear = refine.run_test(
        few,
        spec,
        {"kind": "linear", "combination": equal, "value": 0.05, "direction": "+"},
        small_sample=False,
        **PLAIN,
    )
    t = (params["union"] - params["married"] - 0.05) / np.sqrt(
        v.loc["union", "union"] + v.loc["married", "married"] - 2 * v.loc["union", "married"]
    )
    close(linear["statistic"], t)
    close(linear["oneSidedP"], stats.t.sf(t, df))

    both = [{"combination": equal, "value": 0}, {"combination": [{"term": "union", "weight": 2}], "value": 0.1}]
    together = {"kind": "restrictions", "restrictions": both}
    restrictions = refine.run_test(few, spec, together, small_sample=False, **PLAIN)
    close(
        restrictions["statistic"],
        restricted(params, v, [{"union": 1, "married": -1}, {"union": 2}], [0, 0.1]),
    )

    smaller = spec | {"regressors": [r for r in regressors if r not in YEARS]}
    nested = refine.nested_test(few, spec, few, smaller, against="A", small_sample=False, **PLAIN)
    close(nested["statistic"], f)
    assert (nested["against"], nested["df"], nested["terms"]) == ("A", [7, df], YEARS)


EVENTS = ["event83", "event84", "event85"]
TOO_FEW = "vary in too few of the clusters"


def with_events(frame: pd.DataFrame, units: int) -> pd.DataFrame:
    """Three year dummies that are 1 for the first units only, as an event study of a few treated units has."""
    treated = frame.nr.isin(frame.nr.unique()[:units])
    return frame.assign(**{f"event{y}": (treated & (frame.year == 1900 + y)).astype(int) for y in (83, 84, 85)})


def pooled_estimate(frame: pd.DataFrame, spec: dict) -> dict:
    spec = spec | {"estimator": {"kind": "ols"}}
    return pooled.estimate(frame, spec, focus="union", small_sample=False, built={})


def answered(kind: str, frame: pd.DataFrame, spec: dict, test: dict) -> dict:
    if kind == "ols":
        spec = spec | {"estimator": {"kind": "ols"}}
    return refine.run_test(frame, spec, test, small_sample=False, **PLAIN)


@pytest.mark.parametrize("kind", ["ols", "fe", "re"])
@pytest.mark.parametrize("controls", [["union"], ["union", "married", "expersq"], CHANGING + YEARS])
@pytest.mark.parametrize("units", [2, 3])
def test_a_clustered_joint_test_of_terms_only_a_few_units_have_is_refused(wagepan, kind, controls, units):
    """WAGEPAN with three dummies that are 1 for two or three workers only: their scores sum to zero over those
    workers, so they can't tell three effects apart, and the joint F is in the hundreds whatever the data. Beside more
    controls the full covariance has full rank, filled by the controls' variance, and the F is as meaningless."""
    frame, joint = with_events(wagepan, units), {"kind": "joint", "terms": EVENTS}
    spec = panel_spec(kind, [*controls, *EVENTS])
    error = refused(answered, kind, frame, spec, joint)
    assert error.kind == "no-test"
    assert error.message.startswith("These terms vary in too few of the clusters for clustered SEs to test them")
    classical = panel_spec(kind, spec["regressors"], "classical")
    assert answered(kind, frame, classical, joint)["statistic"] > 0
    assert answered(kind, frame, spec, {"kind": "joint", "terms": ["union", "event83"]})["statistic"] > 0

    result = pooled_estimate(frame, spec) if kind == "ols" else estimated(frame, spec)
    assert result["f"].keys() == {"kind", "unavailable"} and result["f"]["kind"] == "too-few-clusters"
    assert [coef["term"] for coef in result["coefs"] if coef["term"] != "const"] == spec["regressors"]


@pytest.mark.parametrize("kind", ["ols", "fe", "re"])
def test_a_simulated_event_study_of_two_treated_units_never_reports_its_joint_f(kind):
    """40 units over 10 periods of pure noise, 2 of them treated: the clustered joint F of three event dummies rejected
    at 5 percent in most draws."""
    rng = np.random.default_rng(11)
    for _ in range(20):
        frame = pd.DataFrame({"nr": np.repeat(np.arange(40), 10), "year": np.tile(np.arange(1980, 1990), 40)})
        frame = with_events(frame, 2).assign(union=rng.normal(size=400), lwage=rng.normal(size=400))
        spec = panel_spec(kind, ["union", *EVENTS])
        assert TOO_FEW in refused(answered, kind, frame, spec, {"kind": "joint", "terms": EVENTS}).message


def two_groups(rng: np.random.Generator, few: int) -> pd.DataFrame:
    """40 units of pure noise over 8 periods, the first few units a group of their own, with each period's effect on
    either group (few_ and many_), the period dummies (all_) and two controls."""
    frame = pd.DataFrame({"nr": np.repeat(np.arange(40), 8), "year": np.tile(np.arange(8), 40)})
    small = frame.nr < few
    periods = {
        f"{group}_{t}": (rows & (frame.year == t)).astype(int)
        for group, rows in {"few": small, "many": ~small, "all": small | ~small}.items()
        for t in range(1, 8)
    }
    noise = {name: rng.normal(size=320) for name in ("lwage", "union", "married")}
    return frame.assign(few=small.astype(int), many=(~small).astype(int), **periods, **noise)


@pytest.mark.parametrize("kind", ["ols", "fe", "re"])
@pytest.mark.parametrize(("few", "gives"), [(2, False), (3, False), (4, True), (20, True)])
def test_a_clustered_joint_test_doesnt_depend_on_which_group_is_the_base(kind, few, gives):
    """The few units' effects in the last three periods, as their own dummies or, with them as the base group, as the
    period dummies beside the other units' dummies: one model and the same three coefficients. Rescaled regressors are
    the same model too."""
    rng = np.random.default_rng(5)
    level = {"few": [] if kind == "fe" else ["few"], "all": [] if kind == "fe" else ["many"]}
    for _ in range(5):
        frame, answers = two_groups(rng, few), []
        for base in ("few", "all"):
            tested = [f"{base}_{t}" for t in (5, 6, 7)]
            effects = [f"{group}_{t}" for group in (base, "many") for t in range(1, 8)]
            spec = panel_spec(kind, ["union", "married", *level[base], *effects])
            for scale in (1, 1e6, 1e-6):
                scaled = frame.assign(union=frame.union * scale, **{tested[0]: frame[tested[0]] * scale})
                test = {"kind": "joint", "terms": tested}
                if gives:
                    answers.append(answered(kind, scaled, spec, test)["statistic"])
                else:
                    assert TOO_FEW in refused(answered, kind, scaled, spec, test).message
        for answer in answers:
            assert answer == pytest.approx(answers[0], rel=1e-6)


@pytest.mark.parametrize("kind", ["ols", "fe", "re"])
def test_a_clustered_f_an_outcome_that_never_varies_cant_give_says_so_however_many_units_there_are(kind):
    """A 0/1 outcome no one has in two of four groups of ten units: the units are many, and their residuals zero."""
    rng = np.random.default_rng(10)
    frame = pd.DataFrame({"nr": np.repeat(np.arange(40), 8), "year": np.tile(np.arange(8), 40)})
    group = frame.nr % 4
    late = frame.year >= 4 if kind == "fe" else True
    terms = ["g1", "g2", "union"]
    frame = frame.assign(**{name: ((group == i) & late).astype(int) for i, name in enumerate(terms, 1)})
    frame["lwage"] = np.where((group == 1) | (group == 2), 0, rng.random(320) < 0.4).astype(int)
    spec = panel_spec(kind, terms)
    f = (pooled_estimate(frame, spec) if kind == "ols" else estimated(frame, spec))["f"]
    assert f.keys() == {"kind", "unavailable"} and f["kind"] == "too-little-variation"
    assert f["unavailable"].startswith("There is no overall F under clustered SEs: the outcome or some regressors")
    error = refused(answered, kind, frame, spec, {"kind": "joint", "terms": terms})
    assert error.kind == "no-test" and "vary too little for clustered SEs" in error.message
    classical = panel_spec(kind, terms, "classical")
    assert answered(kind, frame, classical, {"kind": "joint", "terms": terms})["statistic"] > 0
    # Beside a group whose outcome varies, one where it doesn't is no obstacle, unless each has only itself to compare.
    if kind != "fe":
        assert answered(kind, frame, spec, {"kind": "joint", "terms": ["g1", "union"]})["statistic"] > 0


@pytest.mark.parametrize("kind", ["ols", "fe", "re"])
@pytest.mark.parametrize("se", ["classical", "cluster"])
def test_a_joint_f_is_exact_when_one_groups_outcome_varies_far_more_than_anothers(kind, se):
    """The groups' effects late in the panel, each from its own units' rows alone, under an outcome whose spread in one
    group is 1e7 times the others': with no term in common the F is the average of the squared t's."""
    rng = np.random.default_rng(9)
    frame = pd.DataFrame({"nr": np.repeat(np.arange(60), 8), "year": np.tile(np.arange(8), 60)})
    terms = ["g0", "g1", "g2"]
    # +1 and -1 in halves, so the effects are orthogonal to the constant, each other and every unit's average.
    side = np.where(frame.year >= 4, 1.0, -1.0)
    frame = frame.assign(**{f"g{i}": (frame.nr % 3 == i) * side for i in (0, 1, 2)})
    frame["lwage"] = rng.normal(size=480) * np.where(frame.nr % 3 == 0, 1e7, 1)
    spec = panel_spec(kind, terms, se)
    f = answered(kind, frame, spec, {"kind": "joint", "terms": terms})
    ts = [answered(kind, frame, spec, {"kind": "joint", "terms": [term]})["statistic"] for term in terms]
    assert f["statistic"] == pytest.approx(np.mean(ts), rel=1e-6)


@pytest.mark.parametrize("kind", ["ols", "fe", "re"])
def test_a_joint_test_mixes_a_term_every_unit_has_with_ones_too_few_have(kind):
    """What each group's units can give is judged apart: a term every unit varies in, or a group with units to spare,
    never makes up for three effects of two units."""
    frame = two_groups(np.random.default_rng(6), 2)
    other = (frame.nr >= 20) & (frame.nr < 26)
    frame = frame.assign(**{f"other_{t}": (other & (frame.year == t)).astype(int) for t in (6, 7)})
    periods, few, others = [f"all_{t}" for t in range(1, 8)], ["few_5", "few_6", "few_7"], ["other_6", "other_7"]
    spec = panel_spec(kind, ["union", "married", *periods, *few, *others])
    for terms in (few, ["union", *few], [*few, *others], few[:2]):
        assert TOO_FEW in refused(answered, kind, frame, spec, {"kind": "joint", "terms": terms}).message
    for terms in (["union", "married"], ["union", "few_5"], others, periods):
        assert answered(kind, frame, spec, {"kind": "joint", "terms": terms})["statistic"] > 0


@pytest.mark.parametrize("kind", ["ols", "fe", "re"])
def test_a_clustered_test_the_units_can_make_is_the_wald_f(wagepan, kind):
    """Four treated workers are enough for three effects, and calendar years beside their squares, correlated all but
    perfectly, vary in every worker: neither is refused, and each F is the textbook Wald F of the full covariance."""
    frame = with_events(wagepan, 4).assign(yearsq=(wagepan.year - 1980) ** 2)
    spec = panel_spec(kind, ["union", "year", "yearsq", *EVENTS])
    ols = spec | {"estimator": {"kind": "ols"}}
    f = pooled.fit(frame, ols, small_sample=False) if kind == "ols" else panel.fitted(frame, spec).fit
    names = [*([] if kind == "fe" else ["const"]), *spec["regressors"]]
    x, y = pd.DataFrame(f.model.x, columns=names), f.model.fitted + f.model.residuals
    native = sm.OLS(y, x).fit(cov_type="cluster", cov_kwds={"groups": f.model.groups})
    # The constant the unit effects hold counts in fixed effects' correction.
    scale = native.df_resid / (native.df_resid - 1) if kind == "fe" else 1
    for terms in (EVENTS, ["year", "yearsq"], spec["regressors"]):
        b, v = native.params[terms].to_numpy(), native.cov_params().loc[terms, terms].to_numpy() * scale
        expected = b @ np.linalg.solve(v, b) / len(terms)
        close(answered(kind, frame, spec, {"kind": "joint", "terms": terms})["statistic"], expected)
    result = pooled_estimate(frame, spec) if kind == "ols" else estimated(frame, spec)
    close(result["f"]["stat"], expected)
    # The calendar year uncentred, whose square is within rounding of collinear with it.
    raw = panel_spec(kind, ["union", "year", "yearsq"])
    raw_frame = wagepan.assign(yearsq=wagepan.year**2)
    assert answered(kind, raw_frame, raw, {"kind": "joint", "terms": ["year", "yearsq"]})["statistic"] > 0


def test_a_fixed_effects_model_has_no_constant_to_test(wagepan):
    test = {"kind": "joint", "terms": ["const"]}
    error = refused(refine.run_test, wagepan, panel_spec("fe", CHANGING), test, small_sample=False, **PLAIN)
    assert error.kind == "bad-request"


def test_normality_is_tested_on_fixed_effects_residuals_alone(few):
    result = refine.run_test(few, panel_spec("fe", WITHIN), {"kind": "jarqueBera"}, small_sample=False, **PLAIN)
    residuals = dummies(few).fit().resid
    z = residuals / residuals.std(ddof=0)
    statistic = len(z) / 6 * ((z**3).mean() ** 2 + ((z**4).mean() - 3) ** 2 / 4)
    close(result["statistic"], statistic)
    assert result["df"] == [2] and "With robust SEs" in result["reading"]
    for kind, test in [("re", "jarqueBera"), ("fe", "reset"), ("re", "breuschPagan"), ("fe", "white")]:
        assert (
            refused(refine.run_test, few, panel_spec(kind, WITHIN), {"kind": test}, small_sample=False, **PLAIN).kind
            == "bad-request"
        )


@pytest.mark.parametrize(
    ("rows", "se", "says"),
    [
        (249, "classical", "With classical SEs and 249 rows, the t and F tests rest on normality."),
        (250, "classical", "With 250 rows, inference rests on large-sample results, not on normality."),
        (249, "cluster", "With robust SEs and 249 rows, inference rests on large-sample results, not on normality."),
    ],
)
def test_fixed_effects_tests_rest_on_normality_with_classical_ses_under_250_rows_alone(wagepan, rows, se, says):
    """FE.7 (P2.2), whether or not Jarque-Bera rejects."""
    rng = np.random.default_rng(1)
    for outcome, rejects in ((rng.normal(size=rows), False), (rng.exponential(size=rows), True)):
        result = panel.normality(wagepan[:rows].assign(lwage=outcome), panel_spec("fe", CHANGING, se))
        assert result["conclusion"]["significant"] == rejects
        assert result["reading"].endswith(says)


def test_the_helpers_read_the_models_coefficients_at_the_datas_own_values(few):
    """The quadratic's turning point and marginal effect at the workers' mean experience, not at its transform's."""
    exper = few.exper.astype(float)
    spec = panel_spec("fe", ["exper", "expersq", "union"])
    native = dummies(few, ["exper", "expersq", "union"]).fit()
    _, v = dummies_covariance(few, ["exper", "expersq", "union"])
    request = {"kind": "quadratic", "term": "exper", "square": "expersq"}
    result = refine.helper(few, spec, request, small_sample=False, built={})
    b1, b2 = native.params["exper"], native.params["expersq"]
    close(result["at"], exper.mean())
    close(result["marginal"]["estimate"], b1 + 2 * b2 * exper.mean())
    weights = np.array([1, 2 * exper.mean(), 0])
    close(result["marginal"]["se"], np.sqrt(weights @ v.to_numpy() @ weights))
    close(result["turningPoint"]["estimate"], -b1 / (2 * b2))
    close(result["sharePast"], (exper > -b1 / (2 * b2)).mean())

    logged = {"lwage": {"kind": "log", "inputs": ["wage"], "params": {}}}
    logs = refine.helper(few, spec, {"kind": "logs", "term": "union"}, small_sample=False, built=logged)
    close(logs["exact"]["estimate"], 100 * np.expm1(native.params["union"]))


@pytest.mark.parametrize("se", ["classical", "cluster"])
@pytest.mark.parametrize("kind", ["fe", "re"])
def test_the_effect_at_the_averages_and_the_detectable_effect_have_the_models_own_se_and_degrees_of_freedom(
    few, script, kind, se
):
    """At the plain averages of the model's rows, not of what the transform leaves of them."""
    terms = ["time", "square", "both", "union", "married"]
    time = few.hours / 1000
    frame = few.assign(time=time, square=time**2, both=time * few.married)
    if kind == "fe":
        native, clustered = dummies_covariance(frame, terms)
        covariance = dummies(frame, terms).fit().cov_params().loc[terms, terms] if se == "classical" else clustered
        params, df = native[terms], len(frame) - frame.nr.nunique() - len(terms)
    else:
        fits = gls(frame, with_constant(frame, terms), regressors=terms)
        params, covariance = fits[se == "cluster"].params, fits[se == "cluster"].cov_params()
    if kind == "re" or se == "cluster":
        df = frame.nr.nunique() - 1
    weights = pd.Series(0.0, params.index)
    weights["time"], weights["square"], weights["both"] = 1, 2 * frame.time.mean(), frame.married.mean()
    estimate, error = params @ weights, np.sqrt(weights @ covariance @ weights)
    recipes = [
        {"id": "s", "name": "square", "kind": "power", "inputs": ["time"], "params": {"power": 2}},
        {"id": "b", "name": "both", "kind": "interaction", "inputs": ["time", "married"], "params": {}},
    ]
    spec, known = panel_spec(kind, terms, se), {"built": built_by_name(recipes, {})}
    unit, held = mde_form(spec, "time", **known)
    run = script["panel_fit"](frame, kind, "nr", "lwage", terms, se)
    of = ("time", unit, [tuple(h) for h in held])
    mde = estimated(frame, spec, "time", recipes)["mde"]
    for found in (mde, script["estimate"](run, *of)["mde"]):
        assert (found["se"], found["value"]) == pytest.approx((error, detectable(df) * error), rel=1e-6)
        assert found["at"] == pytest.approx({"time": frame.time.mean(), "married": frame.married.mean()})
    effect = refine.helper(frame, spec, {"kind": "average", "term": "time"}, small_sample=False, **known)["effect"]
    half = stats.t.ppf(0.975, df) * error
    for found in (effect, *script["effects"](run, *of)):
        assert (found["estimate"], found["se"], found["t"]) == pytest.approx(
            (estimate, error, estimate / error), rel=1e-6
        )
        assert found["p"] == pytest.approx(2 * stats.t.sf(abs(estimate / error), df), rel=1e-5)
        assert found["ci"] == pytest.approx([estimate - half, estimate + half], rel=1e-5)
        assert found["conclusion"] == {"significant": bool(found["p"] < 0.05), "borderline": False}


LOGGED = {"lwage": {"kind": "log", "inputs": ["wage"], "params": {}}}


def test_a_product_of_two_0_1_variables_is_the_extra_gap_though_fixed_effects_leaves_one_out(few):
    """black never changes within a worker, so the unit effects hold it, and black·union's coefficient is still how much
    the union gap differs between black workers and the others: log points, never a percentage (P2.1)."""
    product = {"kind": "interaction", "inputs": ["black", "union"], "params": {}}
    frame, known = few.assign(both=few.black * few.union), {"built": LOGGED | {"both": product}}
    of_both = {"focus": "both", "columns": known["built"]}
    gap = {"term": "both", "of": "union", "at": "black"}
    for spec in (panel_spec("fe", ["both", "union"]), panel_spec("re", ["both", "union", "black"])):
        result = estimated(frame, spec, **of_both)
        assert (result.get("gap"), result["mde"]["unit"]) == (gap, "level")
        close(result["mde"]["value"], detectable(result["df"]) * result["by"]["both"]["se"])
        read = refine.helper(frame, spec, {"kind": "gap", "term": "both"}, small_sample=False, **known)
        close(read["effect"]["estimate"], result["by"]["both"]["estimate"])
    # The unit effects don't hold union, which changes, and random effects has none to hold black.
    for spec in (panel_spec("fe", ["both", "married"]), panel_spec("re", ["both", "union"])):
        result = estimated(frame, spec, **of_both)
        assert "gap" not in result and result["mde"]["unit"] == "percent"


def test_what_a_unit_effect_holds_is_judged_within_the_unit_and_not_the_cluster_above_it(few):
    frame = regions(few).assign(both=few.black * few.union)
    assert (frame.groupby("region").black.nunique() > 1).any()
    columns = LOGGED | {"both": {"kind": "interaction", "inputs": ["black", "union"], "params": {}}}
    spec = panel_spec("fe", ["both", "union"]) | {"clusterBy": "region"}
    assert estimated(frame, spec, focus="both", columns=columns)["gap"]["of"] == "union"


@pytest.mark.parametrize("kind", ["fe", "re"])
def test_a_percentage_too_large_for_a_number_reads_in_log_points(few, kind):
    frame, spec = few.assign(tiny=few.hours * 1e-9), panel_spec(kind, ["tiny", "union"])
    result = estimated(frame, spec, focus="tiny", columns=LOGGED)
    assert (result["mde"]["unit"], result["mde"]["percentTooLarge"]) == ("level", True)
    close(result["mde"]["value"], detectable(result["df"]) * result["by"]["tiny"]["se"])
    read = refine.helper(frame, spec, {"kind": "logs", "term": "tiny"}, small_sample=False, built=LOGGED)
    assert "exact" not in read and read["percentTooLarge"] is True


@pytest.mark.parametrize("kind", ["fe", "re"])
def test_diagnose_describes_the_transformed_model(few, kind):
    if kind == "fe":
        regressors, native = WITHIN, dummies(few).fit()
        x = few[WITHIN] - few.groupby("nr")[WITHIN].transform("mean")
        base, scale = x, native.mse_resid
        residuals = native.resid
        # The fitted changes within a worker.
        fitted = few.lwage - few.groupby("nr").lwage.transform("mean") - residuals
    else:
        regressors = EXAMPLE_144
        e, u = variances(few)
        theta = 1 - np.sqrt(e / (e + few.groupby("nr").nr.transform("size") * u))

        def partly(data):
            return data - data.groupby(few.nr).transform("mean").mul(theta, axis=0)

        y, x = few.lwage - theta * few.groupby("nr").lwage.transform("mean"), partly(with_constant(few))
        native = sm.OLS(y, x).fit()
        residuals, fitted, scale = native.resid, native.fittedvalues, native.scale
        # The regressors net of the transformed constant, against which random effects judges their variation.
        base = x[regressors].apply(lambda column: sm.OLS(column, x["const"]).fit().resid)
    result = panel.diagnose(few, panel_spec(kind, regressors))
    assert result["rows"] == few.index.tolist()
    assert result["residuals"] == pytest.approx(residuals.tolist(), rel=1e-8, abs=1e-10)
    assert result["fitted"] == pytest.approx(fitted.tolist(), rel=1e-8, abs=1e-10)
    assert result["qq"]["sample"] == pytest.approx(np.sort(residuals / np.sqrt(scale)).tolist(), rel=1e-8, abs=1e-9)
    assert len(result["qq"]["theoretical"]) == len(few)
    for item in result["vif"]:
        others = base.drop(columns=item["term"])
        auxiliary = sm.OLS(base[item["term"]], others).fit()
        close(item["value"], (base[item["term"]] ** 2).sum() / auxiliary.ssr)
        close(item["seFactor"], item["value"] ** 0.5)
    assert [item["term"] for item in result["vif"]] == regressors
    assert not {"leverage", "cooks", "studentized", "influential"} & set(result)
    assert len(result["pairs"]) == 3
    z = (residuals - residuals.mean()) / residuals.std(ddof=0)
    close(result["skewness"], (z**3).mean())
    close(result["kurtosis"], (z**4).mean())


@pytest.mark.parametrize(("kind", "beside"), [("fe", "moves"), ("re", "moves"), ("re", "level")])
def test_a_pair_whose_correlation_only_rounding_makes_has_none(kind, beside):
    """A balanced panel's years beside changes symmetrical in them, and beside what never changes within a unit."""
    rng = np.random.default_rng(3)
    unit, year = np.repeat(np.arange(545), 8), np.tile(np.arange(1980.0, 1988), 545)
    level = np.repeat(rng.normal(12, 2, 545), 8)
    moves = np.tile([0.1, 0.2, 0.3, 0.2, 0.2, 0.3, 0.2, 0.1], 545) + np.round(1000 * level)
    frame = pd.DataFrame({"nr": unit, "year": year, "level": level, "moves": moves, "lwage": rng.normal(size=4360)})
    pairs = panel.diagnose(frame, panel_spec(kind, ["year", beside]))["pairs"]
    assert pairs == [{"terms": ["year", beside], "correlation": 0}]


@pytest.mark.parametrize("kind", ["fe", "re"])
def test_a_small_correlation_the_data_hold_within_units_is_kept(kind):
    unit, year = np.repeat(np.arange(50), 4), np.tile([1.0, 2, 3, 4], 50)
    moves = np.tile([1.0, -1, -1, 1], 50)
    moves[3] += 1e-7
    frame = pd.DataFrame({"nr": unit, "year": year, "moves": moves, "lwage": np.random.default_rng(3).normal(size=200)})
    [pair] = panel.diagnose(frame, panel_spec(kind, ["year", "moves"]))["pairs"]
    assert 1e-10 < pair["correlation"] < 1e-8


@pytest.mark.parametrize("kind", ["fe", "re"])
def test_the_cut_for_rounding_goes_by_how_far_from_zero_the_column_itself_lies(kind):
    """The unit's part, a thousand times what moves within it, leaves its rounding in what is left."""
    level = np.repeat(np.round(np.random.default_rng(3).normal(12, 2, 545), 1), 4)
    frame = pd.DataFrame({"nr": np.repeat(np.arange(545), 4), "year": np.tile([1980.0, 1981, 1982, 1983], 545)})
    frame["moves"] = np.tile([0.1, 0.5, 0.2, 0.2], 545) + 1000 * level
    frame["lwage"] = np.random.default_rng(4).normal(size=2180)
    assert sum(a * b for a, b in zip((-3, -1, 1, 3), (1, 5, 2, 2), strict=True)) == 0
    [pair] = panel.diagnose(frame, panel_spec(kind, ["year", "moves"]))["pairs"]
    assert pair["correlation"] == 0


@pytest.mark.parametrize("kind", ["fe", "re"])
def test_a_pairs_correlation_is_the_same_in_any_units(kind):
    moves = np.tile([0.1, 0.2, 0.3, 0.2, 0.2, 0.3, 0.2, 0.1], 100) + 1e5
    moves[3] += 1e-5
    frame = pd.DataFrame({"nr": np.repeat(np.arange(100), 8), "year": np.tile(np.arange(1980.0, 1988), 100)})
    frame["lwage"] = np.random.default_rng(3).normal(size=800)
    found = []
    for size in (1, 1e-50, 1e50):
        [pair] = panel.diagnose(frame.assign(moves=moves * size), panel_spec(kind, ["year", "moves"]))["pairs"]
        found.append(pair["correlation"])
    assert found[0] != 0
    assert found[1:] == pytest.approx([found[0]] * 2, rel=1e-2)
