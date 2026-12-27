"""An effect read at the mean, with its own SE, t, p and conclusion, and the detectable effect's t quantiles (5.5, 5.7):
the engine's and the exported script's, against published values, native statsmodels and exact arithmetic."""

from fractions import Fraction

import numpy as np
import pandas as pd
import pytest
from exact import Design, Exact
from reference import FEMALE_MARRIED, MODEL_714, close, native, unrefused, workers
from scipy import stats

from ceteris_engine import EngineError
from ceteris_engine.column_recipes import column_meta
from ceteris_engine.contracts import Table
from ceteris_engine.regression import iv, panel
from ceteris_engine.regression.estimate import estimate
from ceteris_engine.regression.inference import raised
from ceteris_engine.regression.reading import interaction_by, mde_form, product_of
from ceteris_engine.regression.refine import helper
from ceteris_engine.terms import build_terms

SES = ["classical", "HC1", "HC3", "cluster"]


def recipe(name: str, kind: str, inputs: list[str], **params: object) -> dict:
    return {"id": name, "name": name, "kind": kind, "inputs": inputs, "params": params}


def log(name: str, of: str) -> dict:
    return recipe(name, "log", [of], dropNonPositive=False)


def model(regressors: list[str], outcome: str, se: str = "HC1", by: str | None = None) -> dict:
    return {
        "outcome": outcome,
        "estimator": {"kind": "ols"},
        "regressors": regressors,
        "se": se,
        **({"clusterBy": by} if se == "cluster" else {}),
    }


def read(frame, spec, request, recipes, *, small_sample=False) -> dict:
    return helper(frame, spec, request, recipes=recipes, columns={}, small_sample=small_sample)


def scripted(script: dict, frame, spec, focus: str, recipes, *, small_sample=False) -> tuple[list[dict], dict]:
    """The exported script's effects of focus and its detectable effect."""
    known = {"recipes": recipes, "columns": {}}
    unit, held = mde_form(spec, focus, **known)
    arguments = (focus, unit, [tuple(h) for h in held])
    run = script["fit"](
        frame, spec["outcome"], spec["regressors"], spec["se"], spec.get("clusterBy"), small_sample=small_sample
    )
    by = interaction_by(spec, focus, **known)
    product = product_of(focus, **known) or ()
    return script["effects"](run, *arguments, product, by), script["estimate"](run, *arguments)["mde"]


def matches(reading: dict, native_fit, weights: dict[str, float]) -> None:
    row = np.array([[weights.get(name, 0.0) for name in native_fit.model.exog_names]])
    test = native_fit.t_test(row)
    close(reading["estimate"], float(np.squeeze(test.effect)))
    close(reading["se"], float(np.squeeze(test.sd)))
    close(reading["t"], float(np.squeeze(test.tvalue)))
    close(reading["p"], float(np.squeeze(test.pvalue)))
    close(reading["ci"], np.squeeze(test.conf_int()).tolist())


# t tables print these to three decimals (Wooldridge 6e, Table G.2 for the 5 percent two-sided ones).
@pytest.mark.parametrize("name", ["engine", "script"])
@pytest.mark.parametrize(("df", "two_sided", "eighty"), [(1, 12.706, 1.376), (10, 2.228, 0.879), (30, 2.042, 0.854)])
def test_the_detectable_effect_is_its_se_times_the_two_t_quantiles_at_its_own_degrees_of_freedom(
    script, name, df, two_sided, eighty
):
    frame = pd.DataFrame(np.random.default_rng(df).normal(size=(4 * (df + 1), 3)), columns=["x", "z", "y"])
    frame["firm"] = np.arange(len(frame)) % (df + 1)
    # Rows less coefficients, and clusters less one.
    for spec, rows in ((model(["x", "z"], "y"), df + 3), (model(["x"], "y", "cluster", "firm"), len(frame))):
        some = frame.head(rows)
        if name == "engine":
            mde = estimate(some, spec, focus="x", small_sample=False, recipes=[], columns={})["mde"]
        else:
            mde = scripted(script, some, spec, "x", [])[1]
        times = mde["value"] / mde["se"]
        assert times == pytest.approx(two_sided + eighty, abs=0.001)
        close(times, stats.t.ppf(0.975, df) + stats.t.ppf(0.8, df))


def test_in_a_large_sample_the_multiplier_is_the_normals_2_80():
    x, y = np.random.default_rng(1).normal(size=(2, 200_000))
    frame = pd.DataFrame({"x": x, "y": y})
    mde = estimate(frame, model(["x"], "y"), focus="x", small_sample=False, recipes=[], columns={})["mde"]
    assert mde["value"] / mde["se"] == pytest.approx(2.8016, abs=1e-4)


EDUCSQ = recipe("educsq", "power", ["educ"], power=2)
EDUC_EXPER = recipe("educ_exper", "interaction", ["educ", "exper"])
EDUC_UNION = recipe("educ_union", "interaction", ["educ", "union"])
CONTROLS = ["union", "married", "exper"]


@pytest.mark.parametrize("small_sample", [False, True])
@pytest.mark.parametrize("se", SES)
def test_an_effect_at_the_mean_has_its_own_se_t_p_and_interval_in_the_app_and_the_script(
    wooldridge_data, script, se, small_sample
):
    recipes = [EDUCSQ, EDUC_EXPER, EDUC_UNION]
    frame, _ = build_terms(wooldridge_data("wagepan").head(800), recipes)
    recipes.append(log("lwage", "wage"))
    educ, exper, union = (float(frame[name].mean()) for name in ("educ", "exper", "union"))
    cases = [
        (["educsq"], {"kind": "quadratic", "term": "educ", "square": "educsq"}, [{"educsq": 2 * educ}]),
        (
            ["educ_exper"],
            {"kind": "interaction", "term": "educ", "by": "exper", "interaction": "educ_exper"},
            [{"educ_exper": exper}],
        ),
        (
            ["educ_union"],
            {"kind": "interaction", "term": "educ", "by": "union", "interaction": "educ_union", "at": [0, 1]},
            [{}, {"educ_union": 1}],
        ),
        (
            ["educsq", "educ_exper", "educ_union"],
            {"kind": "average", "term": "educ"},
            [{"educsq": 2 * educ, "educ_exper": exper, "educ_union": union}],
        ),
    ]
    for terms, request, weights in cases:
        spec = model(["educ", *CONTROLS, *terms], "lwage", se, "nr")
        result = read(frame, spec, request, recipes, small_sample=small_sample)
        effects = result.get("effects") or [result.get("marginal") or result["effect"]]
        shown, _ = scripted(script, frame, spec, "educ", recipes, small_sample=small_sample)
        fits = {
            kind: native(frame, "lwage", spec["regressors"], kind, frame["nr"] if kind == "cluster" else None)
            for kind in (se, "HC3")
        }
        for reading, printed, extra in zip(effects, shown, weights, strict=True):
            for found in (reading, printed):
                matches(found, fits[se], {"educ": 1} | extra)
                assert ("hc3" in found) == (small_sample and se != "cluster")
                if "hc3" in found:
                    matches(found["hc3"] | {"estimate": found["estimate"]}, fits["HC3"], {"educ": 1} | extra)
                decides = found.get("hc3", found)["p"] < 0.05
                borderline = decides != (found["p"] < 0.05)
                assert found["conclusion"] == {"significant": decides, "borderline": borderline}
                assert found["ownSignificant"] == (found["p"] < 0.05)
            exact, scripts = reading["exact"], printed["exact"]
            close(exact["estimate"], 100 * np.expm1(reading["estimate"]))
            assert scripts.keys() == exact.keys()
            for key in exact.keys() - {"hc3"}:
                close(scripts[key], exact[key])
            for key in exact.get("hc3", {}):
                close(scripts["hc3"][key], exact["hc3"][key])
        if request["kind"] == "average":
            assert result["at"] == {"educ": educ, "exper": exper, "union": union}


@pytest.mark.parametrize("se", SES)
def test_on_seeded_designs_the_effect_at_the_averages_is_the_exact_one(script, se):
    """x in a square and in a product with z, from ordinary scales to ones far apart, against exact fractions."""
    recipes = [recipe("xx", "power", ["x"], power=2), recipe("xz", "interaction", ["x", "z"])]
    for seed in range(12):
        rng = np.random.default_rng([25, seed])
        x, z, error = rng.normal(size=(3, 40)) * [[10.0 ** rng.integers(-3, 4)], [10.0 ** rng.integers(-3, 4)], [1]]
        x, z = x + rng.normal() * x.std() * 3, z + rng.normal() * z.std() * 3
        y = x / x.std() + (x * z) / (x * z).std() + error * (1 + np.abs(z / z.std()))
        frame, _ = build_terms(pd.DataFrame({"x": x, "z": z, "y": y, "firm": np.arange(40) // 4}), recipes)
        spec = model(["x", "z", "xx", "xz"], "y", se, "firm")
        weights = np.array([[0, 1, 0, 2 * frame["x"].mean(), frame["z"].mean()]])
        columns = frame[spec["regressors"]].to_numpy()
        exact = Exact(Design("means", y, columns, frame["firm"].to_numpy(), weights, np.zeros(1), 1.0))
        (estimated,), (variance,) = exact.estimates(), exact.variances(se)
        t = float(estimated) / float(variance) ** 0.5
        df = 9 if se == "cluster" else 35
        for found in (
            read(frame, spec, {"kind": "average", "term": "x"}, recipes)["effect"],
            scripted(script, frame, spec, "x", recipes)[0][0],
        ):
            assert found["estimate"] == pytest.approx(float(estimated), rel=1e-7, abs=1e-9 * float(variance) ** 0.5)
            assert found["se"] == pytest.approx(float(variance) ** 0.5, rel=1e-8)
            assert found["t"] == pytest.approx(t, rel=1e-7, abs=1e-9)
            assert found["p"] == pytest.approx(2 * stats.t.sf(abs(t), df), rel=1e-6)


def test_a_verdict_at_the_mean_is_not_the_coefficients_at_zero(wage1):
    """WAGE1: exper's coefficient is its effect at 0 and far from zero; past the turn of its square it is not."""
    spec = model(["exper", "expersq"], "wage")
    known = {"recipes": [], "columns": {"expersq": {"kind": "power", "inputs": ["exper"], "params": {"power": 2}}}}
    request = {"kind": "quadratic", "term": "exper", "square": "expersq"}
    turn = helper(wage1, spec, request, **known, small_sample=False)["turningPoint"]["estimate"]
    near = helper(wage1, spec, request | {"at": round(turn)}, **known, small_sample=False)["marginal"]
    own = estimate(wage1, spec, focus="exper", small_sample=False, **known)["coefs"][1]
    assert own["conclusion"]["significant"] is True and near["conclusion"]["significant"] is False
    past = helper(wage1, spec, request | {"at": 45.0}, **known, small_sample=False)["marginal"]
    assert past["estimate"] < 0 < own["estimate"] and past["conclusion"]["significant"] is True


def test_in_a_small_sample_an_effects_verdict_is_borderline_where_its_own_ses_disagree(wooldridge_data):
    """The effect of roe at sales = 0 to 40,000 in CEOSAL1: somewhere HC1 and HC3 fall on two sides of 5 percent."""
    product = recipe("roe_sales", "interaction", ["roe", "sales"])
    frame, _ = build_terms(wooldridge_data("ceosal1"), [product])
    spec = model(["roe", "sales", "roe_sales"], "lsalary")
    at = np.linspace(0, 40_000, 400).tolist()
    request = {"kind": "interaction", "term": "roe", "by": "sales", "interaction": "roe_sales", "at": at}
    effects = read(frame, spec, request, [product], small_sample=True)["effects"]
    split = [e for e in effects if (e["p"] < 0.05) != (e["hc3"]["p"] < 0.05)]
    assert split and all(e["conclusion"] == {"significant": e["hc3"]["p"] < 0.05, "borderline": True} for e in split)
    assert not any(e["conclusion"]["borderline"] for e in effects if e not in split)


def test_a_clustered_effect_at_the_mean_follows_its_cluster_p_with_no_hc3_beside_it(wooldridge_data):
    frame, _ = build_terms(workers(wooldridge_data), [EDUC_EXPER])
    spec = model(["educ", "exper", "educ_exper"], "lwage", "cluster", "nr")
    request = {"kind": "interaction", "term": "educ", "by": "exper", "interaction": "educ_exper"}
    [effect] = read(frame, spec, request, [EDUC_EXPER], small_sample=True)["effects"]
    fit = native(frame, "lwage", spec["regressors"], "cluster", frame["nr"])
    matches(effect, fit, {"educ": 1, "educ_exper": float(frame["exper"].mean())})
    assert "hc3" not in effect and effect["conclusion"] == {"significant": effect["p"] < 0.05, "borderline": False}


@pytest.mark.parametrize("small_sample", [False, True])
def test_an_effect_whose_se_the_data_cant_give_keeps_its_estimate_and_draws_no_conclusion(script, small_sample):
    """At d = 1 the effect of x is the gap between two groups whose outcome never varies."""
    cells = [(0, 0, [1, 3, 2, 5, 4]), (1, 0, [2, 6, 4, 9, 3]), (0, 1, [2] * 5), (1, 1, [7] * 5)]
    frame = pd.DataFrame([(x, d, y) for x, d, ys in cells for y in ys], columns=["x", "d", "y"]).astype(float)
    product = recipe("xd", "interaction", ["x", "d"])
    frame, _ = build_terms(frame, [product])
    spec = model(["x", "d", "xd"], "y")
    request = {"kind": "interaction", "term": "x", "by": "d", "interaction": "xd", "at": [0, 1]}
    engine = read(frame, spec, request, [product], small_sample=small_sample)["effects"]
    for given, missing in (engine, scripted(script, frame, spec, "x", [product], small_sample=small_sample)[0]):
        assert given["t"] and "conclusion" in given
        assert set(missing) == {"estimate", "at", "unavailable"} | ({"hc3"} if small_sample else set())
        close(missing["estimate"], 5)
        assert missing["unavailable"].startswith("There is no HC1 SE")
        assert not small_sample or set(missing["hc3"]) == {"unavailable"}


def test_the_effect_at_the_averages_takes_every_power_product_and_multiple_the_variable_is_in():
    """W2's design: the reading one product gives has the wrong sign, and the effect at the averages the right one."""
    x, z, w, error = np.random.default_rng(7).normal([[2], [5], [6], [0]], 1, (4, 500))
    recipes = [
        recipe("xz", "interaction", ["x", "z"]),
        recipe("xw", "interaction", ["x", "w"]),
        recipe("xcu", "power", ["x"], power=3),
        recipe("tenth", "rescale", ["xcu"], factor=0.1),
        recipe("cx", "rescale", ["x"], factor=0.01),
        recipe("xsq", "power", ["x"], power=2),
    ]
    frame, _ = build_terms(pd.DataFrame({"x": x, "z": z, "w": w, "y": x + z * x - 1.4 * w * x + error}), recipes)
    mx, mz, mw = (float(frame[name].mean()) for name in "xzw")
    for focus, regressors, weights, at in (
        ("x", ["x", "z", "w", "xz", "xw"], {"xz": mz, "xw": mw}, {"z": mz, "w": mw}),
        ("x", ["x", "tenth", "z"], {"tenth": 0.3 * mx**2}, {"x": mx}),
        ("x", ["x", "xz"], {"xz": mz}, {"z": mz}),
        # One more of 0.01x is 100 more of x, and it is read at its own mean.
        ("cx", ["cx", "xsq", "xz", "z"], {"xsq": 200 * mx, "xz": 100 * mz}, {"cx": 0.01 * mx, "z": mz}),
        # One more x squared, whose cube holds it times x.
        ("xsq", ["x", "xsq", "xcu"], {"xcu": mx}, {"x": mx}),
    ):
        spec = model(regressors, "y")
        result = read(frame, spec, {"kind": "average", "term": focus}, recipes)
        matches(result["effect"], native(frame, "y", regressors, "HC1"), {focus: 1} | weights)
        assert result["form"] == "level" and result["at"] == pytest.approx(at, rel=1e-12)
        mde = estimate(frame, spec, focus=focus, small_sample=False, recipes=recipes, columns={})["mde"]
        close(mde["se"], result["effect"]["se"])
        assert mde["at"] == result["at"]
    assert read(frame, model(["x", "z", "w", "xz", "xw"], "y"), {"kind": "average", "term": "x"}, recipes)["effect"][
        "estimate"
    ] == pytest.approx(1 + mz - 1.4 * mw, abs=0.2)


def test_the_effect_at_the_averages_counts_a_log_of_the_variable_and_the_variable_beside_its_log(
    wooldridge_data, script
):
    recipes = [
        log("lx", "sales"),
        log("lsq", "salessq"),
        recipe("salessq", "power", ["sales"], power=2),
        recipe("lx_roe", "interaction", ["lx", "roe"]),
        recipe("lxsq", "power", ["lx"], power=2),
        recipe("x_lx", "interaction", ["sales", "lx"]),
        log("llx", "lx"),
    ]
    ceo = wooldridge_data("ceosal1").assign(sales=lambda d: d.sales / 100)
    built = [recipes[i] for i in (0, 2, 1, 3, 4, 5, 6)]
    frame, _ = build_terms(ceo, built)
    x, roe, lx = (float(frame[name].mean()) for name in ("sales", "roe", "lx"))
    for focus, regressors, weights, at in (
        ("sales", ["sales", "lx"], {"lx": 1 / x}, {"sales": x}),
        ("sales", ["sales", "salessq", "lx"], {"salessq": 2 * x, "lx": 1 / x}, {"sales": x}),
        ("sales", ["sales", "roe", "lx_roe"], {"lx_roe": roe / x}, {"sales": x, "roe": roe}),
        ("sales", ["sales", "lsq"], {"lsq": 2 / x}, {"sales": x}),
        ("sales", ["sales", "lx", "lxsq"], {"lx": 1 / x, "lxsq": 2 * lx / x}, {"sales": x, "lx": lx}),
        ("sales", ["sales", "x_lx"], {"x_lx": lx + 1}, {"lx": lx}),
        ("sales", ["sales", "llx"], {"llx": 1 / (x * lx)}, {"sales": x, "lx": lx}),
        ("lx", ["lx", "llx"], {"llx": 1 / lx}, {"lx": lx}),
        ("lx", ["lx", "sales"], {"sales": x}, {"sales": x}),
        ("lx", ["lx", "lxsq", "salessq"], {"lxsq": 2 * lx, "salessq": 2 * x**2}, {"lx": lx, "sales": x}),
    ):
        result = read(frame, model(regressors, "salary"), {"kind": "average", "term": focus}, built)
        # With only the variable of interest logged the effect is per 1 percent of it.
        per = 0.01 if focus == "lx" else 1
        assert result["form"] == ("level-log" if focus == "lx" else "level")
        weighed = {name: per * weight for name, weight in ({focus: 1} | weights).items()}
        printed = scripted(script, frame, model(regressors, "salary"), focus, built)[0][0]
        for found in (result["effect"], printed):
            matches(found, native(frame, "salary", regressors, "HC1"), weighed)
        assert {name: result["at"].get(name) for name in at} == pytest.approx(at, rel=1e-12)


def test_a_reading_that_would_leave_a_log_of_its_variable_out_is_refused_naming_it(wooldridge_data):
    recipes = [log("lx", "sales"), recipe("salessq", "power", ["sales"], power=2)]
    frame, _ = build_terms(wooldridge_data("ceosal1"), recipes)
    for regressors, request, left_out, of in (
        (["sales", "salessq", "lx"], {"kind": "quadratic", "term": "sales", "square": "salessq"}, "lx", "sales"),
        (["sales", "lx"], {"kind": "logs", "term": "lx"}, "sales", "lx"),
    ):
        with pytest.raises(EngineError, match=f"The model also has {left_out}, built from {of}, so this reading would"):
            read(frame, model(regressors, "salary"), request, recipes)


def test_an_effect_at_the_averages_reads_in_the_outcomes_form_and_an_extra_gap_never_in_percent(wage1):
    crossed = recipe("fm_educ", "interaction", ["female", "married_educ"])
    recipes = [log("lw", "wage"), FEMALE_MARRIED, recipe("married_educ", "interaction", ["married", "educ"]), crossed]
    recipes += [EDUCSQ, recipe("educ_tenure", "interaction", ["educ", "tenure"])]
    frame, _ = build_terms(wage1, recipes)
    educ, tenure = float(frame["educ"].mean()), float(frame["tenure"].mean())
    spec = model(["educ", "educsq", "tenure", "educ_tenure"], "lw")
    result = read(frame, spec, {"kind": "average", "term": "educ"}, recipes)
    fit = native(frame, "lw", spec["regressors"], "HC1")
    matches(result["effect"], fit, {"educ": 1, "educsq": 2 * educ, "educ_tenure": tenure})
    assert result["form"] == "log-level"
    close(result["effect"]["exact"]["estimate"], 100 * np.expm1(result["effect"]["estimate"]))
    # (7.14) with the gap crossed with educ through another pair: the gap's own coefficient is its value at educ = 0.
    spec = model([*MODEL_714, "married_educ", "fm_educ"], "lw")
    result = read(frame, spec, {"kind": "average", "term": "female_married"}, recipes)
    matches(result["effect"], native(frame, "lw", spec["regressors"], "HC1"), {"female_married": 1, "fm_educ": educ})
    assert result["at"] == {"educ": educ} and not {"exact", "percentTooLarge"} & set(result["effect"])


def test_an_average_with_nothing_built_from_the_variable_or_no_mean_to_read_at_is_refused(wage1):
    with pytest.raises(EngineError, match="No other term in the model is built from educ"):
        read(wage1, model(["educ", "exper"], "wage"), {"kind": "average", "term": "educ"}, [])
    frame = wage1.assign(both=wage1.educ * wage1.exper, gone=np.nan, words="a")
    for other in ("gone", "words"):
        columns = {"both": {"kind": "interaction", "inputs": ["educ", other], "params": {}}}
        with pytest.raises(EngineError, match=f"{other} has no numbers in the rows the model uses, so it has no mean"):
            request = {"kind": "average", "term": "educ"}
            helper(frame, model(["educ", "both"], "wage"), request, recipes=[], columns=columns, small_sample=False)
    with pytest.raises(EngineError, match="only 0 complete rows"):
        request = {"kind": "quadratic", "term": "educ", "square": "gone"}
        read(frame, model(["educ", "gone"], "wage"), request, [])


def logged(effect: float, spread: float) -> tuple[pd.DataFrame, list[dict], dict]:
    """A logged outcome that x moves by effect log points, give or take spread."""
    x, error = np.random.default_rng(3).normal(size=(2, 60))
    x, error = x - x.mean(), error - error.mean()
    frame = pd.DataFrame({"x": x, "ly": effect * x + spread * (error - x * (x @ error) / (x @ x))})
    return frame, [log("ly", "y")], model(["x"], "ly")


@pytest.mark.parametrize(("effect", "spread"), [(-720, 1), (-707, 0.01), (-746, 1), (-900, 3), (-5000, 1)])
def test_an_exact_percentages_se_too_close_to_zero_for_a_number_is_never_given(effect, spread):
    """The change is -100 percent to every digit, and its SE is 100e^c times the slope's: not 0, and no double's."""
    frame, recipes, spec = logged(effect, spread)
    result = read(frame, spec, {"kind": "logs", "term": "x"}, recipes)
    assert "exact" not in result and result["percentTooLarge"] is True
    close(result["effect"]["estimate"], 100 * native(frame, "ly", ["x"], "HC1").params["x"])


@pytest.mark.parametrize(("effect", "spread"), [(-600, 1), (-690, 1), (-715, 4000), (3, 1), (690, 1e-3)])
def test_an_exact_percentages_se_is_the_exact_one_wherever_a_double_holds_it(effect, spread):
    """Under about e^-708 a double holds e^c in part, and its product with a large slope's SE in full."""
    frame, recipes, spec = logged(effect, spread)
    result = read(frame, spec, {"kind": "logs", "term": "x"}, recipes)
    x, y = (frame[name].to_numpy() for name in ("x", "ly"))
    exact = Exact(Design("", y, x[:, None], np.arange(60), np.array([[0.0, 1.0]]), np.zeros(1), 1.0))
    (slope,), (variance,) = exact.estimates(), exact.variances("HC1")
    # 2^k e^(c - k log 2), worked out near 1 and then moved, so nothing on the way leaves a double's range.
    k = round(float(slope) / np.log(2))
    e = Fraction(np.exp(float(slope - k * Fraction(np.log(2))))) * Fraction(2) ** k
    found = float(100 * e * Fraction(float(variance) ** 0.5))
    assert found > 0 and result["exact"]["se"] == pytest.approx(found, rel=1e-6)


def test_the_readings_a_script_prints_are_told_from_the_model_alone(wage1):
    """An interaction the app reads at 0 and at 1 names its other variable; every other reading is at the averages."""
    recipes = [EDUCSQ, recipe("fe", "interaction", ["female", "educ"]), recipe("fe2", "rescale", ["fe"], factor=2)]
    recipes += [recipe("ex", "interaction", ["female", "educsq"]), recipe("k", "rescale", ["exper"], factor=0.1)]
    recipes += [recipe("fk", "interaction", ["female", "k"]), recipe("me", "interaction", ["married", "educ"])]
    recipes += [recipe("fm", "interaction", ["female", "married"]), recipe("fme", "interaction", ["female", "me"])]
    recipes += [log("leduc", "educ")]
    known = {"recipes": recipes, "columns": {}}
    assert interaction_by(model(["educ", "female", "fe"], "wage"), "educ", **known) == "female"
    assert interaction_by(model(["female", "k", "fk"], "wage"), "female", **known) == "k"
    for focus, regressors in (
        ("educ", ["educ", "female", "fe", "educsq"]),
        ("educ", ["educ", "fe"]),
        ("educ", ["educ", "female", "fe2"]),
        ("educ", ["educ"]),
        # The product is of female and educ squared, whose mean isn't that of educ, squared.
        ("female", ["female", "educ", "educsq", "ex"]),
        ("fm", ["fm", "female", "married", "fme"]),
        ("leduc", ["leduc", "educ"]),
    ):
        assert interaction_by(model(regressors, "wage"), focus, **known) is None


def test_columns_said_to_be_built_from_each_others_log_end_the_search():
    columns = {
        "a": {"kind": "log", "inputs": ["b"], "params": {}},
        "b": {"kind": "rescale", "inputs": ["a"], "params": {"factor": 2}},
    }
    assert mde_form(model(["x", "a"], "y"), "x", recipes=[], columns=columns)[1] == []


def test_a_column_the_file_holds_in_two_units_is_one_variable_wherever_a_term_is_built_from_either():
    """Each reads as a multiple of the other (5.1): the effect is the one a file with one of them gives."""
    rng = np.random.default_rng(4)
    metres, z = rng.normal(1.7, 0.1, 80), rng.normal(size=80)
    frame = pd.DataFrame({"m": metres, "cm": 100 * metres, "square": 1e4 * metres**2, "mz": metres * z, "z": z})
    frame["y"] = metres + z + rng.normal(size=80)

    def made(kind: str, inputs: list[str], **params: object) -> dict:
        return {"kind": kind, "inputs": inputs, "params": params}

    both = {"cm": made("rescale", ["m"], factor=100.0), "m": made("rescale", ["cm"], factor=0.01)}
    both |= {"square": made("power", ["cm"], power=2), "mz": made("interaction", ["m", "z"])}
    for spec, ask in ((model(["m", "square", "mz", "z"], "y"), "m"), (model(["square", "mz", "z"], "y"), "square")):
        read_with = [columns for columns in (both, {n: r for n, r in both.items() if n != "m"})]
        found = [
            unrefused(estimate, frame, spec, focus=ask, small_sample=False, recipes=[], columns=columns)["mde"]
            for columns in read_with
        ]
        for key in ("value", "se"):
            close(found[0][key], found[1][key])
    # Terms built from each of the two still move together.
    frame["lcm"], frame["m2"] = np.log(frame.cm), frame.m**2
    mdes = []
    for of, columns in (("m", {}), ("cm", {name: both[name] for name in ("m", "cm")})):
        recipes = [recipe("m2", "power", ["m"], power=2), log("lcm", of)]
        asked = model(["lcm", "m2", "z"], "y")
        mdes.append(estimate(frame, asked, focus="lcm", small_sample=False, recipes=recipes, columns=columns)["mde"])
    for key in ("value", "se"):
        close(mdes[1][key], mdes[0][key])


def recipes_of(frame: pd.DataFrame) -> dict[str, dict]:
    """The recipes the app reads from a file with these columns (5.1)."""
    return {c["name"]: c["recipe"] for c in column_meta(Table(frame, {}, {})) if "recipe" in c}


def in_units(name: str) -> tuple[pd.DataFrame, dict[str, dict]]:
    """A file with x in other units too, and its recipes, two of them of each other."""
    rng = np.random.default_rng(8)
    x, z = rng.lognormal(1, 0.5, 120), rng.normal(3, 1, 120)
    if name == "three units":
        others = {"tenths": 10 * x, "fifths": 5 * x}
    elif name == "its half, 0 or 2":
        x = rng.choice([0.0, 4.0], 120)
        others = {"half": x / 2}
    else:
        x = rng.choice([-2.0, 0.0, 2.0], 120)
        others = {"cube": x**3}
    frame = pd.DataFrame({**others, "x": x, "z": z, "xz": x * z, "y": x + z + rng.normal(size=120)})
    loaded = recipes_of(frame)
    assert {loaded[name]["kind"] for name in ("x", *others)} == {"rescale"}
    return frame, loaded


def reads_as(frame, spec, focus: str, weights: dict[str, float], at: dict[str, float], recipes, columns) -> None:
    """The detectable effect and the effect at the averages are the combination's, at those means."""
    expected = native(frame, spec["outcome"], spec["regressors"], "HC1")
    known = {"small_sample": False, "recipes": recipes, "columns": columns}
    mde = estimate(frame, spec, focus=focus, **known)["mde"]
    close(mde["se"], float(np.squeeze(expected.t_test([weights.get(n, 0) for n in expected.model.exog_names]).sd)))
    assert mde["at"] == pytest.approx(at)
    matches(helper(frame, spec, {"kind": "average", "term": focus}, **known)["effect"], expected, weights)


@pytest.mark.parametrize("name", ["three units", "its half, 0 or 2", "its cube, -8, 0 or 8"])
def test_a_column_a_file_holds_in_other_units_leaves_an_effect_as_it_is_without_them(name):
    frame, loaded = in_units(name)
    x, z = frame.x.mean(), frame.z.mean()
    spec, known = model(["x", "z", "xz"], "y"), {"recipes": [], "columns": loaded}
    reads_as(frame, spec, "x", {"x": 1, "xz": z}, {"z": z}, **known)
    # In three units x is beside the loop, a multiple of a column on it, and is read by that one.
    means = {"tenths": 10 * x} if name == "three units" else {"x": x}
    reads_as(frame, spec, "z", {"z": 1, "xz": x}, means, **known)
    assert (interaction_by(spec, "x", **known), interaction_by(spec, "z", **known)) == ("z", "x")


def test_an_effect_is_read_at_the_mean_of_the_unit_its_terms_are_built_from_whatever_rows_another_misses():
    frame, _ = in_units("its half, 0 or 2")
    frame["half"] = frame["half"].where(frame["z"] > 3)
    known = {"recipes": [], "columns": recipes_of(frame)}
    assert known["columns"]["x"]["inputs"] == ["half"]
    reads_as(frame, model(["z", "xz"], "y"), "z", {"z": 1, "xz": frame.x.mean()}, {"x": frame.x.mean()}, **known)


def test_the_unit_in_the_model_gives_the_mean_though_a_term_is_built_from_the_other():
    rng = np.random.default_rng(3)
    metres, z = rng.lognormal(1, 0.4, 200), rng.normal(2, 1, 200)
    frame = pd.DataFrame({"m": metres, "cm": 100 * metres, "z": z, "cmz": 100 * metres * z})
    frame["y"] = metres + z + rng.normal(size=200)
    frame.loc[metres > np.median(metres), "cm"] = np.nan
    columns = {"m": recipe("m", "rescale", ["cm"], factor=0.01), "cm": recipe("cm", "rescale", ["m"], factor=100)}
    columns["cmz"] = recipe("cmz", "interaction", ["cm", "z"])
    weights, at = {"z": 1, "cmz": 100 * metres.mean()}, {"m": metres.mean()}
    reads_as(frame, model(["z", "cmz", "m"], "y"), "z", weights, at, [], columns)


def currencies() -> tuple[pd.DataFrame, dict[str, dict]]:
    """An amount in two currencies beside the rate and its inverse, each amount the other's product (5.1)."""
    rng = np.random.default_rng(8)
    euros, rate, z = rng.lognormal(1, 0.5, 120), rng.uniform(1, 1.4, 120), rng.normal(size=120)
    frame = pd.DataFrame({"euros": euros, "rate": rate, "inverse": 1 / rate, "dollars": euros * rate, "z": z})
    frame["y"] = euros + z + rng.normal(size=120)
    loaded = recipes_of(frame)
    assert loaded["euros"]["inputs"] == ["inverse", "dollars"] and loaded["dollars"]["inputs"] == ["euros", "rate"]
    return frame, loaded


MADE = [log("lrate", "rate"), log("ldollars", "dollars"), recipe("square", "power", ["dollars"], power=2)]
MADE += [recipe("euros_z", "interaction", ["euros", "z"]), recipe("dollars_z", "interaction", ["dollars", "z"])]
MADE += [recipe("compound", "power", ["dollars_z"], power=2), recipe("shifted", "rescale", ["euros"], factor=2)]
MADE += [log("lshifted", "shifted")]


@pytest.mark.parametrize(
    "terms",
    [
        ["rate", "dollars"],
        ["rate", "euros"],
        ["lrate", "euros"],
        ["dollars", "euros"],
        ["dollars", "euros_z"],
        ["ldollars", "euros_z"],
        ["z", "dollars_z"],
        ["lrate", "lshifted"],
    ],
)
def test_an_effect_that_may_depend_on_which_column_was_made_from_which_is_refused_until_that_is_known(terms):
    frame, loaded = currencies()
    frame, _ = build_terms(frame, MADE)
    spec, known = model(terms, "y"), {"focus": terms[0], "small_sample": False, "recipes": MADE}
    with pytest.raises(
        EngineError, match="it can't be told which column was made from which, and the effect may depend on it"
    ) as raised:
        estimate(frame, spec, columns=loaded, **known)
    assert raised.value.kind == "bad-request"
    for cleared in ("euros", "dollars"):
        estimate(frame, spec, columns={n: r for n, r in loaded.items() if n != cleared}, **known)


@pytest.mark.parametrize(
    ("terms", "held"),
    [
        (["z", "dollars", "euros", "rate"], []),
        (["dollars", "rate", "z"], []),
        (["dollars", "square"], [("square", [2], {"dollars": 1})]),
        (["dollars_z", "rate", "z"], []),
        (["dollars_z", "compound"], [("compound", [2], {"dollars_z": 1})]),
        (["ldollars", "square"], [("square", [2], {"dollars": 2})]),
        (["ldollars", "dollars"], [("dollars", [1], {"dollars": 1})]),
    ],
)
def test_a_variable_of_interest_made_with_the_others_is_read_at_its_own_mean_and_beside_no_term_of_theirs(terms, held):
    _, loaded = currencies()
    assert unrefused(mde_form, model(terms, "y"), terms[0], recipes=MADE, columns=loaded)[1] == held


def test_two_groups_coded_minus_1_and_1_beside_their_product_are_refused_until_the_product_is_known():
    a, b = np.random.default_rng(2).choice([-1.0, 1.0], (2, 60))
    loaded = recipes_of(pd.DataFrame({"a": a, "ab": a * b, "b": b}))
    assert loaded.keys() == {"a", "ab", "b"}
    for order in (["a", "b", "ab"], ["a", "ab", "b"]):
        with pytest.raises(EngineError, match=r"built from (b|ab) itself"):
            mde_form(model(order, "y"), "a", recipes=[], columns=loaded)
    one = {"ab": loaded["ab"]}
    assert mde_form(model(["a", "b", "ab"], "y"), "a", recipes=[], columns=one)[1] == [("ab", [1], {"b": 1})]


UNITS = {"tenths": 10, "fifths": 5, "x": 1}
# Each unit a multiple of the next, round to the first.
ROUND = {"tenths": ("fifths", 2), "fifths": ("x", 5), "x": ("tenths", 0.1)}


@pytest.mark.parametrize("focus", UNITS)
@pytest.mark.parametrize("unit", UNITS)
def test_a_term_built_from_a_column_in_one_unit_moves_with_it_in_any_other(focus, unit):
    frame, loaded = in_units("three units")
    recipes = [recipe("square", "power", [unit], power=2), log("log", unit), log("own", focus)]
    frame, _ = build_terms(frame, recipes)
    chain = {n: {"kind": "rescale", "inputs": [of], "params": {"factor": f}} for n, (of, f) in ROUND.items()}
    mean, share = frame[focus].mean(), UNITS[unit] / UNITS[focus]
    for columns in (loaded, chain):
        known = {"recipes": recipes, "columns": columns}
        spec = model([focus, "square", "log", "z"], "y")
        weights = {focus: 1, "square": 2 * share**2 * mean, "log": 1 / mean}
        reads_as(frame, spec, focus, weights, {focus: mean}, **known)
        spec = model(["own", "square", "z"], "y")
        value = estimate(frame, spec, focus="own", small_sample=False, **known)["mde"]["se"]
        fitted = native(frame, "y", ["own", "square", "z"], "HC1")
        # The log of either moves by the same, and what the square is of is read at the mean of one of the three.
        close(value, float(np.squeeze(fitted.t_test([0, 1, 2 * (UNITS[unit] * frame.x.mean()) ** 2, 0]).sd)))


PHASE_2 = {
    "fe": {"kind": "fe", "unit": "firm"},
    "re": {"kind": "re", "unit": "firm"},
    "2sls": {"kind": "2sls", "endogenous": "w", "instruments": ["shift"]},
}


def phase_2(kind: str, frame: pd.DataFrame, terms: list[str]) -> tuple[pd.DataFrame, dict]:
    """The frame and the spec of a model by kind of y on terms and w, which 2SLS takes as endogenous."""
    shift, own = np.random.default_rng(9).normal(size=(2, len(frame)))
    frame = frame.assign(firm=np.arange(len(frame)) % 24, shift=shift, w=shift + own)
    by = ("HC1", None) if kind == "2sls" else ("cluster", "firm")
    return frame, model([*terms, "w"], "y", *by) | {"estimator": PHASE_2[kind]}


def detectable(kind: str, frame: pd.DataFrame, spec: dict, recipes: list[dict], columns: dict) -> dict:
    """The detectable effect of spec's first term under its estimator."""
    known = {"focus": spec["regressors"][0], "recipes": recipes, "columns": columns}
    if kind != "2sls":
        return panel.estimate(frame, spec, **known)["mde"]
    recorded = [{"name": name, "inputs": r["inputs"]} for name, r in columns.items()]
    return iv.estimate(frame, spec, **known, recorded=recorded)["mde"]


@pytest.mark.parametrize("kind", PHASE_2)
@pytest.mark.parametrize("name", ["three units", "its half, 0 or 2", "its cube, -8, 0 or 8"])
def test_a_phase_2_model_reads_a_column_held_in_other_units_as_it_does_without_them(kind, name):
    units, loaded = in_units(name)
    product = [recipe("xz", "interaction", ["x", "z"])]
    for focus, other in (("x", "z"), ("z", "x")):
        frame, spec = phase_2(kind, units, [focus, other, "xz"])
        mde, alone = detectable(kind, frame, spec, [], loaded), detectable(kind, frame, spec, product, {})
        average, module = {"kind": "average", "term": focus}, iv if kind == "2sls" else panel
        effect = module.helper(frame, spec, average, recipes=[], columns=loaded)["effect"]
        expected = module.helper(frame, spec, average, recipes=product, columns={})["effect"]
        for key in ("value", "se"):
            close(mde[key], alone[key])
        for key in ("estimate", "se", "p"):
            close(effect[key], expected[key])


@pytest.mark.parametrize("kind", PHASE_2)
@pytest.mark.parametrize("terms", [["rate", "dollars"], ["dollars", "euros_z"], ["z", "dollars_z"]])
def test_a_phase_2_model_is_refused_where_the_effect_may_depend_on_which_column_was_made_from_which(kind, terms):
    frame, loaded = currencies()
    frame, spec = phase_2(kind, build_terms(frame, MADE)[0], terms)
    with pytest.raises(EngineError, match="it can't be told which column was made from which") as raised:
        detectable(kind, frame, spec, MADE, loaded)
    assert raised.value.kind == "bad-request"
    for cleared in ("euros", "dollars"):
        assert "value" in detectable(kind, frame, spec, MADE, {n: r for n, r in loaded.items() if n != cleared})


def test_a_zero_one_variable_in_a_product_alone_is_reported_as_one(wage1, script):
    """female and south are in no term of their own; educ's effect is read at the share of each (5.7)."""
    recipes = [recipe("fe", "interaction", ["educ", "female"]), recipe("te", "interaction", ["educ", "tenure"])]
    frame, _ = build_terms(wage1, recipes)
    known = {"recipes": recipes, "columns": {}}
    spec = model(["educ", "married", "fe", "te"], "wage")
    result = estimate(frame, spec, focus="educ", small_sample=False, **known)
    assert result["binary"] == ["married", "female"]
    assert result["mde"]["at"].keys() == {"female", "tenure"}
    unit, held = mde_form(spec, "educ", **known)
    run = script["fit"](frame, "wage", spec["regressors"], "HC1")
    assert script["estimate"](run, "educ", unit, [tuple(h) for h in held])["binary"] == ["married", "female"]
    # Over rows where it takes one value it has no two groups, so its mean isn't a share.
    alone = estimate(
        frame[frame["female"] == 1], spec | {"regressors": ["educ", "te"]}, focus="educ", small_sample=False, **known
    )
    assert alone["binary"] == []
    # It is one over the rows the model uses, whatever a row left out holds.
    coded = frame.assign(female=frame["female"].where(frame.index != 0, 2)).assign(fe=lambda f: f["educ"] * f["female"])
    for rows, found in (({}, ["married"]), ({"excludeRows": [0]}, ["married", "female"])):
        assert estimate(coded, spec | rows, focus="educ", small_sample=False, **known)["binary"] == found


def test_the_scripts_effect_of_a_term_alone_is_the_apps_log_reading(wage1, script):
    """With nothing else built from it: an exact percentage, per 1 percent of it, or none beside its coefficient."""
    lexper = log("lexper", "exper")
    frame, _ = build_terms(wage1, [lexper, recipe("fm", "interaction", ["female", "married"])])
    spec = model(["educ", "female", "married", "fm"], "lwage")
    app = read(frame, spec, {"kind": "logs", "term": "educ"}, [log("lwage", "wage")])
    recipes = [log("lwage", "wage"), lexper, recipe("fm", "interaction", ["female", "married"])]
    (found,) = scripted(script, frame, spec, "educ", recipes)[0]
    assert found["at"] == {}
    close(found["estimate"], app["effect"]["estimate"] / 100)
    close(
        [found["exact"]["estimate"], found["exact"]["se"], *found["exact"]["ci"]],
        [app["exact"]["estimate"], app["exact"]["se"], *app["exact"]["ci"]],
    )
    # The difference between two percentage gaps is no one percentage; a product with a variable of more values is one.
    assert scripted(script, frame, spec, "fm", recipes)[0] == []
    by_educ = [*recipes, recipe("fe", "interaction", ["female", "educ"])]
    frame, _ = build_terms(frame, [by_educ[-1]])
    effects = scripted(script, frame, model(["fe", "female", "educ"], "lwage"), "fe", by_educ)[0]
    assert len(effects) == 1
    app = read(frame, model(["fe", "female", "educ"], "lwage"), {"kind": "logs", "term": "fe"}, by_educ)
    close(effects[0]["exact"]["estimate"], app["exact"]["estimate"])
    spec = model(["lexper", "educ"], "wage")
    app = read(frame, spec, {"kind": "logs", "term": "lexper"}, [lexper])["effect"]
    (found,) = scripted(script, frame, spec, "lexper", recipes)[0]
    close([found["estimate"], found["se"], found["p"]], [app["estimate"], app["se"], app["p"]])
    assert "exact" not in found
    assert scripted(script, frame, spec, "educ", recipes)[0] == []


def test_the_script_leaves_out_an_exact_percentage_as_the_app_does(script):
    """Beyond what a double holds, or with an SE too close to zero for one."""
    rng = np.random.default_rng(5)
    for effect in (900, -900):
        x = rng.uniform(0, 1, 60)
        frame = pd.DataFrame({"x": x, "y": effect * x + rng.normal(size=60)})
        app = read(frame, model(["x"], "y"), {"kind": "logs", "term": "x"}, [log("y", "level")])
        (found,) = scripted(script, frame, model(["x"], "y"), "x", [log("y", "level")])[0]
        assert "exact" not in app and "exact" not in found
        assert app["percentTooLarge"] is found["percentTooLarge"] is True


def test_an_effect_that_divides_by_a_mean_of_zero_is_undefined():
    assert np.isnan(raised([1], {"x": 0.0, "z": 2.0}, {"z": 1, "x": -1}))


def test_an_effect_that_divides_by_a_mean_of_zero_is_left_out_with_why_and_the_model_still_estimates(script):
    """x's mean is 0, and one more x moves log(x * z) by 1 / x."""
    x = np.tile([1.0, 2, 3, -1, -2, -3], 20)
    rng = np.random.default_rng(1)
    z = np.sign(x) * rng.uniform(1, 3, 120)
    frame = pd.DataFrame({"x": x, "z": z, "lxz": np.log(x * z), "y": rng.normal(size=120)})
    built, spec = [recipe("xz", "interaction", ["x", "z"]), log("lxz", "xz")], model(["x", "lxz"], "y")
    why = "The mean of x is 0, and x's effect at the averages divides by it, so there is no such effect."
    result = estimate(frame, spec, focus="x", small_sample=False, recipes=built, columns={})
    assert result["mde"] == {"unavailable": why} and result["coefs"][1]["se"] > 0
    with pytest.raises(EngineError, match=why):
        read(frame, spec, {"kind": "average", "term": "x"}, built)
    assert scripted(script, frame, spec, "x", built) == ([], {"unavailable": why})


def test_an_effect_whose_hc3_se_alone_cant_be_given_draws_no_conclusion_in_the_app_or_the_script(script):
    """40 rows in pairs about a line and one so far out on it that its leverage is 1 within rounding: HC1 has an SE."""
    rng = np.random.default_rng(3)
    x, errors = rng.normal(size=20).repeat(2), rng.normal(size=20).repeat(2) * np.tile([1, -1], 20)
    x, errors = np.append(x, 6e4), np.append(errors, 0)
    frame = pd.DataFrame({"x": x, "y": 30 * x + errors})
    spec = model(["x"], "y")
    app = read(frame, spec, {"kind": "logs", "term": "x"}, [log("y", "level")], small_sample=True)
    ours = scripted(script, frame, spec, "x", [log("y", "level")], small_sample=True)[0][0]
    assert ours["exact"]["hc3"] == app["exact"]["hc3"] == {"unavailable": app["effect"]["hc3"]["unavailable"]}
    for found in (app["effect"], ours):
        assert found["p"] < 0.05 and set(found["hc3"]) == {"unavailable"} and "conclusion" not in found


def test_the_script_names_an_interactions_other_variable_as_the_app_does(script):
    """k, a rescaled exper, is what the app reads educ's effect at the mean of, not exper."""
    rng = np.random.default_rng(5)
    frame = pd.DataFrame({"educ": rng.normal(12, 2, 300), "exper": rng.normal(17, 5, 300), "y": rng.normal(size=300)})
    recipes = [recipe("k", "rescale", ["exper"], factor=0.1), recipe("ek", "interaction", ["educ", "k"])]
    frame, _ = build_terms(frame, recipes)
    spec = model(["educ", "k", "ek"], "y")
    app = read(frame, spec, {"kind": "interaction", "term": "educ", "by": "k", "interaction": "ek"}, recipes)
    (found,) = scripted(script, frame, spec, "educ", recipes)[0]
    (effect,) = app["effects"]
    assert found["at"].keys() == {"k"}
    close([found["at"]["k"], found["estimate"], found["se"]], [effect["at"], effect["estimate"], effect["se"]])
