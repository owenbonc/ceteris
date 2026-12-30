"""A run in the do-file: its model, how its variable of interest's effect reads, and its tests."""

from dataclasses import dataclass
from fractions import Fraction
from typing import Any, NamedTuple

from .. import EngineError
from ..contracts import ModelSpec, TestRequest
from ..described import PANEL_ESTIMATORS, Run
from .frame import known_line
from .load import model_variables
from .syntax import note, numeral

_VCE = {
    "classical": "",
    "HC0": ", vce(robust)",
    "HC1": ", vce(robust)",
    "HC2": ", vce(hc2)",
    "HC3": ", vce(hc3)",
}
# inlist takes at most 250 numbers.
_ROWS_IN_A_LINE = 200
_DROPPED = 'if r(drop) == 1 display as error "Stata dropped a restriction, so Ceteris gives no F for this test."'


def heading(run: Run) -> list[str]:
    looked = f"Looked at {run.made['lookedAt']}." if run.made.get("lookedAt") else "Not looked at."
    return [
        "\n" + note(f"Run {run.number}: {run.model}{run.note}"),
        note(f"Estimand {run.estimand}: {run.thread['estimand']['text']}"),
        note(looked),
    ]


@dataclass(frozen=True)
class _Model:
    """A run's model in Stata. names: its columns' names there, by their names in the app."""

    run: Run
    names: dict[str, str]

    @property
    def spec(self) -> ModelSpec:
        return self.run.spec

    @property
    def kind(self) -> str:
        return self.spec["estimator"]["kind"]

    @property
    def regressors(self) -> list[str]:
        return [self.names[name] for name in self.spec["regressors"]]

    @property
    def columns(self) -> str:
        """What regress and xtreg take: its outcome, then its regressors."""
        return " ".join([self.names[self.spec["outcome"]], *self.regressors])

    @property
    def cluster(self) -> str | None:
        """The column its clustered SEs group the rows by, None under other SEs. A panel's groups are numbered."""
        if self.spec["se"] != "cluster":
            return None
        if self.kind not in PANEL_ESTIMATORS:
            return self.names[self.spec["clusterBy"]]
        return "ceteris_unit" if self.spec["clusterBy"] == self.spec["estimator"]["unit"] else "ceteris_cluster"

    @property
    def rows(self) -> str:
        """The if that keeps the rows it is fitted on, or nothing."""
        conditions = ["ceteris_kept == 1"] if self.run.left_out else []
        if self.kind in PANEL_ESTIMATORS:
            conditions.append("!missing(ceteris_unit)")
        # The manual doesn't say that ivregress leaves out a row with no cluster, as regress does.
        if self.kind != "ols" and self.cluster not in {None, "ceteris_unit"}:
            conditions.append(f"!missing({self.cluster})")
        return f" if {' & '.join(conditions)}" if conditions else ""

    @property
    def repeats(self) -> bool:
        """Whether its table comes again under HC3: a model whose own SEs are HC3 needs no second one."""
        return self.run.hc3 and self.spec["se"] != "HC3"


class _Effect(NamedTuple):
    """The effect of the variable of interest, as its reading gives it (5.7)."""

    averages: list[str]  # finds the averages of the last model's rows that it is read at
    reading: list[str]  # the effect itself, which a table under other SEs repeats
    detectable: list[str]  # its smallest detectable effect (5.5), under the SE conclusions follow
    both_ses: bool  # whether its percentage needs the covariance under the model's other SEs, in ceteris_beside


def run_lines(run: Run, names: dict[str, str], maybe_text: list[str]) -> list[str]:
    model = _Model(run, names)
    effect = _effect(model)
    lines = _prepared(model, maybe_text)
    if effect.both_ses:
        lines += [
            "* Its SEs under HC3 too, since Ceteris leaves a percentage out when either SE takes it too far.",
            f"quietly regress {model.columns}{model.rows}, vce(hc3)",
            "matrix ceteris_beside = e(V)",
        ]
    lines += [*_ESTIMATE[model.kind](model), *effect.averages, *effect.reading]
    if effect.both_ses:
        lines.append("matrix ceteris_beside = e(V)")
    if not model.repeats:
        lines += effect.detectable
    if model.kind != "2sls" and any(test["kind"] in _FIT_ANOTHER for test in run.tests):
        lines.append("estimates store ceteris_model")
    for test in run.tests:
        lines += _TESTS[test["kind"]](test, model)
    if model.repeats:
        lines += [
            "* A model of this estimand has under 250 observations, so Ceteris's conclusions follow HC3.",
            f"regress {model.columns}{model.rows}, vce(hc3)",
            *effect.reading,
            *effect.detectable,
        ]
        for test in run.tests:
            lines += [] if test["kind"] in _DIAGNOSTICS else _TESTS[test["kind"]](test, model)
    return [*lines, *_cleared(model)]


def _prepared(model: _Model, maybe_text: list[str]) -> list[str]:
    """The model's rows and columns as its command needs them. maybe_text: the loaded columns that may be text here."""
    spec, names, left_out = model.spec, model.names, model.run.left_out
    lines = []
    if left_out:
        lines += ["* Without some rows, by their number in the loaded file.", "generate byte ceteris_kept = 1"]
        for start in range(0, len(left_out), _ROWS_IN_A_LINE):
            rows = ", ".join(map(str, left_out[start : start + _ROWS_IN_A_LINE]))
            lines.append(f"replace ceteris_kept = 0 if inlist(ceteris_row, {rows})")
    used, groups = model_variables(spec), [x for x in (spec["estimator"].get("unit"), spec.get("clusterBy")) if x]
    lines.append(known_line([names[x] for x in dict.fromkeys([*used, *groups])]))
    if groups:
        lines.append(f"ceteris_grouped {' '.join(names[x] for x in dict.fromkeys(groups))}")
    if maybe_text:
        lines.append(f"ceteris_doubles {' '.join(names[x] for x in maybe_text)}")
    lines.append(f"ceteris_sized {' '.join(names[x] for x in used)}")
    if model.kind in PANEL_ESTIMATORS:
        unit = names[spec["estimator"]["unit"]]
        lines += [f"egen long ceteris_unit = group({unit})", "quietly xtset ceteris_unit"]
    if model.cluster == "ceteris_cluster":
        lines.append(f"egen long ceteris_cluster = group({names[spec['clusterBy']]})")
    return lines


def _cleared(model: _Model) -> list[str]:
    """Drops what _prepared made."""
    lines = ["drop ceteris_kept"] if model.run.left_out else []
    if model.kind in PANEL_ESTIMATORS:
        lines.append(f"drop ceteris_unit{' ceteris_cluster' if model.cluster == 'ceteris_cluster' else ''}")
    return lines


def _effect(model: _Model) -> _Effect:
    names = model.names
    focus, unit, held, by, product, _ = model.run.reading
    both_ses = model.repeats and unit == "percent"
    own = (names[focus], "0.01" if unit == "perPercent" else "1")
    size = f"* The effect of {own[0]}{' for 1 percent more of its level' if unit == 'perPercent' else ''}"
    program = "ceteris_effect_clustered" if model.cluster else "ceteris_effect"
    detectable = [f"ceteris_detectable{' percent' if unit == 'percent' else ''}"]
    exact = [f"ceteris_percent{' ceteris_beside' if both_ses else ''}"] if unit == "percent" else []
    lines = []
    if unit == "percent" and (gap := _gap(model, product)):
        lines += gap
        exact = ["if ceteris_is_gap == 0 {", *_indented(exact), "}"]
        detectable = ["if ceteris_is_gap == 0 {", *_indented(detectable), *_otherwise(["ceteris_detectable"])]

    def weighed(*pairs: tuple[str, str]) -> str:
        return " ".join([program, *(f"{term} {weight}" for term, weight in [own, *pairs])])

    if not held:
        return _Effect([*lines, f"{size}, as Ceteris reads it."], [weighed(), *exact], detectable, both_ses)
    averages = {v: f"ceteris_average{i}" for i, v in enumerate(dict.fromkeys(v for h in held for v in h.powers), 1)}
    at = f"at 0 and at 1 of {names[by]} when it holds no other value, else at its average" if by else "at the averages"
    lines.append(f"{size}, as Ceteris reads it, {at} over the rows the model used.")
    if beside := [names[v] for v in averages if v not in model.spec["regressors"]]:
        lines.append(known_line(beside))
    for v, average in averages.items():
        lines += [f"summarize {names[v]} if e(sample)", f"scalar {average} = r(mean)"]
    sums: dict[str, list[str]] = {}
    for h in held:
        factors = [own[1]] * (unit == "perPercent") + [f"({numeral(factor)})" for factor in h.factors if factor != 1]
        powers = [averages[v] if k == 1 else f"{averages[v]}^({k})" for v, k in h.powers.items()]
        sums.setdefault(names[h.term], []).append(" * ".join([*factors, *powers]) or "1")
    weights = {term: f"ceteris_weight{i}" for i, term in enumerate(sums, 1)}
    lines += [f"scalar {weight} = {' + '.join(sums[term])}" for term, weight in weights.items()]
    at_averages = [weighed(*weights.items()), *exact]
    if any(k < 0 for h in held for k in h.powers.values()):
        at_averages = [
            f"if missing({', '.join(weights.values())}) {{",
            '    display "Ceteris gives no effect at these averages: it would divide by one that is 0."',
            "    scalar ceteris_effect_se = .",
            *_otherwise(at_averages),
        ]
    if not by:
        return _Effect(lines, at_averages, detectable, both_ses)
    lines += [f"quietly count if e(sample) & !inlist({names[by]}, 0, 1)", "scalar ceteris_others = r(N)"]
    (term,) = weights
    reading = [
        "if ceteris_others == 0 {",
        f'    display "At {names[by]} = 0:"',
        *_indented([weighed((term, "0")), *exact]),
        f'    display "At {names[by]} = 1:"',
        *_indented([weighed((term, own[1])), *exact]),
        *_otherwise(at_averages),
    ]
    return _Effect(lines, reading, [f"quietly {weighed(*weights.items())}", *detectable], both_ses)


def _gap(model: _Model, product: tuple[str, str] | None) -> list[str]:
    """The lines that find out whether a variable of interest that is this product is an extra gap (5.7); none where it
    can't be."""
    names = model.names
    unheld = [name for name in product or () if name not in model.spec["regressors"]]
    if product is None or (unheld and not (model.kind == "fe" and names.keys() >= set(unheld))):
        return []
    absent = " ".join(names[name] for name in unheld)
    beside = f", unheld({absent})" if unheld else ""
    return [
        *([known_line(absent.split())] if unheld else []),
        f"ceteris_extra {' '.join(names[name] for name in product)}{beside}",
    ]


def _indented(lines: list[str]) -> list[str]:
    return [f"    {line}" for line in lines]


def _otherwise(lines: list[str]) -> list[str]:
    return ["}", "else {", *_indented(lines), "}"]


def _complete(model: _Model) -> list[str]:
    """What follows the model's own command, before its tables: they post estimates without the number of clusters."""
    return ["ceteris_complete", *([f"ceteris_few_clusters {model.run.groups}"] if model.cluster else [])]


def _vce(model: _Model) -> str:
    return f", vce(cluster {model.cluster})" if model.cluster else _VCE[model.spec["se"]]


def _clustered(columns: list[str], model: _Model) -> str:
    """The table of the last regress on these columns, by their names in Stata, under the model's clustered SEs."""
    return f"ceteris_clustered {' '.join(columns)}, by({model.cluster})"


def _regress(model: _Model) -> list[str]:
    fitted = f"regress {model.columns}{model.rows}{_vce(model)}"
    if model.cluster:
        return [f"quietly {fitted}", *_complete(model), _clustered(model.regressors, model)]
    if model.spec["se"] == "HC0":
        return [
            f"quietly {fitted}",
            *_complete(model),
            "* HC0 is HC1 without its small-sample factor, n / (n - k).",
            "ceteris_posted e(df_r)/e(N) e(df_r)",
        ]
    return [fitted, *_complete(model)]


def _xtreg(model: _Model) -> list[str]:
    cluster = model.cluster
    fitted = f"xtreg {model.columns}{model.rows}, {model.kind}{f' vce(cluster {cluster})' if cluster else ''}"
    whole = [f"ceteris_level {model.columns}", *_complete(model)]
    factor = f"ceteris_factor {model.columns}{f', cluster({cluster})' if cluster else ''}"
    if model.kind == "fe":
        average = "* The constant is the average of the unit effects, which Ceteris doesn't show."
        if cluster:
            return [average, f"quietly {fitted}", *whole, factor, "ceteris_shown"]
        return [average, fitted, *whole]
    posted = ["quietly ceteris_posted 1 e(N_clust)-1", "ceteris_shown"] if cluster else ["ceteris_posted 1 e(N_g)-1"]
    return [
        f"quietly {fitted}",
        *whole,
        factor,
        "* With Ceteris's t and F on units (or clusters) - 1 degrees of freedom, where Stata's own table has z.",
        *posted,
    ]


def _ivregress(model: _Model) -> list[str]:
    outcome, endogenous, others, instruments = _iv_names(model)
    fitted = f"{' '.join([outcome, *others])} ({endogenous} = {' '.join(instruments)}){model.rows}, small"
    if model.cluster:
        options = f"endogenous({endogenous}) instruments({' '.join(instruments)}) cluster({model.cluster})"
        lines = [
            f"quietly ivregress 2sls {fitted} vce(cluster {model.cluster})",
            *_complete(model),
            "* With regress's small-sample factor, g / (g - 1) x (n - 1) / (n - k) for g clusters, which is Ceteris's.",
            f"quietly ceteris_second {' '.join([outcome, endogenous, *others])}, {options}",
            "ceteris_shown",
            "* ivregress's manual gives it n for n - 1, which makes its standard errors sqrt(n / (n - 1)) times these.",
            'display "ivregress\'s own standard errors are these times " %21.0g ceteris_times ///',
            '    ", and its manual\'s factor makes that " %21.0g sqrt(e(N) / (e(N) - 1))',
        ]
    else:
        lines = [f"ivregress 2sls {fitted}{' vce(robust)' if model.spec['se'] == 'HC1' else ''}", *_complete(model)]
    first = " ".join([endogenous, *others, *instruments])
    reduced = " ".join([outcome, *others, *instruments])
    lines += [
        "estimates store ceteris_model",
        "* The first stage, and whether the instruments move the regressor.",
        *_on_instruments(first, instruments, model),
    ]
    if model.cluster:
        lines += [f"quietly regress {first} if e(sample)", f"quietly test {' '.join(instruments)}"]
    lines += [
        'display "Partial R-squared = " %21.0g (r(df) * r(F) / (r(df) * r(F) + r(df_r)))',
        "quietly estimates restore ceteris_model",
    ]
    if model.spec["se"] == "classical":
        # The manual doesn't say which small-sample factor its F has under other SEs.
        lines.append("estat firststage")
    return [
        *lines,
        "* The reduced form.",
        *_on_instruments(reduced, instruments, model),
        "quietly estimates restore ceteris_model",
    ]


def _iv_names(model: _Model) -> tuple[str, str, list[str], list[str]]:
    """The outcome, the endogenous regressor, the others and the instruments, as Stata has them."""
    spec, names = model.spec, model.names
    endogenous, instruments = spec["estimator"]["endogenous"], spec["estimator"]["instruments"]
    others = [names[name] for name in spec["regressors"] if name != endogenous]
    return names[spec["outcome"]], names[endogenous], others, [names[name] for name in instruments]


def _on_instruments(columns: str, instruments: list[str], model: _Model) -> list[str]:
    """regress on these columns, the outcome first, and the test of the instruments in it."""
    test, regress = f"test {' '.join(instruments)}", f"regress {columns} if e(sample)"
    tests = [test, _DROPPED]
    if model.spec["se"] != "classical":
        tests += ["* The same test under classical SEs.", f"quietly {regress}", test]
    lines = [f"{'quietly ' if model.cluster else ''}{regress}{_vce(model)}", "ceteris_complete"]
    if model.cluster:
        lines.append(_clustered(columns.split()[1:], model))
    return [*lines, *_if_enough_clusters(tests, [[(name, 1)] for name in instruments], model)]


_ESTIMATE = {"ols": _regress, "fe": _xtreg, "re": _xtreg, "2sls": _ivregress}


def _overid(_: TestRequest, model: _Model) -> list[str]:
    if len(model.spec["estimator"]["instruments"]) == 1:
        return ["* One instrument: nothing in the data can test it."]
    if model.cluster:
        return ["* No overidentification test is defined here for clustered SEs."]
    kind = "Sargan's" if model.spec["se"] == "classical" else "Wooldridge's robust score"
    return [f"* Do the instruments agree? Ceteris gives {kind} test.", "estat overid"]


def _endogeneity(_: TestRequest, model: _Model) -> list[str]:
    outcome, endogenous, others, instruments = _iv_names(model)
    added = f"{' '.join([outcome, endogenous, *others])} ceteris_stage if e(sample)"
    lines = [
        "* Do OLS and 2SLS differ? The first stage's residual, added to OLS.",
        f"quietly regress {' '.join([endogenous, *others, *instruments])} if e(sample)",
        "predict double ceteris_stage if e(sample), residuals",
        f"quietly regress {added}{_vce(model)}",
    ]
    tests = ["test ceteris_stage", _DROPPED]
    if model.spec["se"] != "classical":
        tests += ["* The same test under classical SEs.", f"quietly regress {added}", "test ceteris_stage"]
    if model.cluster:
        lines.append(f"quietly {_clustered([endogenous, *others, 'ceteris_stage'], model)}")
    lines += _if_enough_clusters(tests, [[("ceteris_stage", 1)]], model)
    lines += ["drop ceteris_stage", "quietly estimates restore ceteris_model"]
    if not model.cluster:
        lines += [
            "* Stata's own command, whose regression-based or Wu-Hausman F is the test above.",
            "estat endogenous",
        ]
    return lines


def _hausman(test: TestRequest, model: _Model) -> list[str]:
    # Only a project file edited by hand asks it of another model.
    if model.kind not in PANEL_ESTIMATORS:
        raise EngineError("bad-request", "The Hausman test compares fixed and random effects, so it needs one of them.")
    time = f" time({model.names[test['time']]})" if "time" in test else ""
    return [
        f"ceteris_hausman {model.columns}, cluster({model.cluster or 'ceteris_unit'}){time}",
        "quietly estimates restore ceteris_model",
    ]


def _reset(*_: Any) -> list[str]:
    return ["* RESET isn't here: Stata's estat ovtest adds three powers of the fitted values and Ceteris two."]


def _normality(*_: Any) -> list[str]:
    return ["* Jarque-Bera isn't here: Stata's sktest adjusts the statistic, so its numbers differ."]


def _breusch_pagan(_: TestRequest, model: _Model) -> list[str]:
    title = "* Breusch-Pagan, on the same model with classical SEs, which Stata needs for it."
    return _variance_test(title, ["estat hettest, rhs iid"], model)


def _white(_: TestRequest, model: _Model) -> list[str]:
    title = "* White's special form: the squared residuals on the fitted values and their square."
    tested = [
        "predict double ceteris_fitted if e(sample)",
        "generate double ceteris_fitted2 = ceteris_fitted^2",
        "estat hettest ceteris_fitted ceteris_fitted2, iid",
        "drop ceteris_fitted ceteris_fitted2",
    ]
    return _variance_test(title, tested, model)


def _variance_test(title: str, tested: list[str], model: _Model) -> list[str]:
    if model.kind != "ols":
        return ["* Breusch-Pagan and White aren't here: they aren't established for this estimator."]
    return [title, f"quietly regress {model.columns} if e(sample)", *tested, "estimates restore ceteris_model"]


def _if_enough_clusters(lines: list[str], sums: list[list[tuple[str, float]]], model: _Model) -> list[str]:
    """A test's lines, run under clustered SEs only when enough clusters decide the sums of coefficients it tests, each
    (term, weight) pairs in Stata's names."""
    if not model.cluster:
        return lines
    written = " , ".join(" ".join(f"{term} {numeral(weight)}" for term, weight in pairs) for pairs in sums)
    return [f"ceteris_rests {written}", "if ceteris_rest == 0 {", *_indented(lines), "}"]


def _hypothesis(title: str, tested: list[str], sums: list[list[tuple[str, float]]], model: _Model) -> list[str]:
    """A test of sums of coefficients, with the warning that few clusters identify its terms."""
    if model.cluster:
        terms = "this term" if len({term for pairs in sums for term, _ in pairs}) == 1 else "these terms"
        unit = " ceteris_unit" if model.kind == "fe" else ""
        few = f'ceteris_few_identify "{terms}" {model.run.groups} {model.cluster}{unit}'
        # After lincom, which leaves no r(drop), it is missing and so isn't 1.
        tested = [*tested, f"if r(drop) != 1 {few}"]
    return [f"* {title}", *_if_enough_clusters(tested, sums, model)]


def _all_zero(title: str, terms: list[str], model: _Model) -> list[str]:
    return _hypothesis(title, [f"test {' '.join(terms)}", _DROPPED], [[(term, 1)] for term in terms], model)


def _joint(test: TestRequest, model: _Model) -> list[str]:
    return _all_zero("Are these coefficients all zero?", [_coefficient(x, model.names) for x in test["terms"]], model)


def _nested(test: TestRequest, model: _Model) -> list[str]:
    added = [model.names[term] for term in model.run.added(test)]
    return _all_zero("The terms this run adds to a smaller one, on this run's rows.", added, model)


def _restrictions(test: TestRequest, model: _Model) -> list[str]:
    sums = [_pairs(r["combination"], model.names) for r in test["restrictions"]]
    parts = [f"({_sum(pairs)} = {numeral(r['value'])})" for pairs, r in zip(sums, test["restrictions"], strict=True)]
    return _hypothesis("Several restrictions together.", [f"test {' '.join(parts)}", _DROPPED], sums, model)


def _linear(test: TestRequest, model: _Model) -> list[str]:
    pairs, value = _pairs(test["combination"], model.names), numeral(test["value"])
    t = f"(r(estimate) - ({value})) / r(se)"
    lines = [
        f"lincom {_sum(pairs)}",
        f'display "t = " %21.0g ({t}) ", p = " %21.0g (2 * ttail(r(df), abs({t})))',
    ]
    if direction := test.get("direction"):
        tail = "ttail" if direction == "+" else "t"
        lines.append(
            f'display "one-sided p, expecting {"+" if direction == "+" else "-"}: " %21.0g ({tail}(r(df), {t}))'
        )
    return _hypothesis(f"Does this sum of coefficients equal {value}?", lines, [pairs], model)


def _coefficient(term: str, names: dict[str, str]) -> str:
    """The intercept is const in the app, whose models can't hold a column called that."""
    return "_cons" if term == "const" else names[term]


def _pairs(combination: list[dict[str, Any]], names: dict[str, str]) -> list[tuple[str, float]]:
    weights: dict[str, list[float]] = {}
    for part in combination:
        weights.setdefault(_coefficient(part["term"], names), []).append(part["weight"])
    # A term given twice counts once, with its weights summed as they are written: in Stata 0.1 + 0.2 - 0.3 isn't 0.
    return [
        (term, own[0] if len(own) == 1 else float(sum(Fraction(numeral(weight)) for weight in own)))
        for term, own in weights.items()
    ]


def _sum(pairs: list[tuple[str, float]]) -> str:
    return " + ".join(f"{numeral(weight)}*_b[{term}]" for term, weight in pairs).replace("+ -", "- ")


_DIAGNOSTICS = {"reset": _reset, "breuschPagan": _breusch_pagan, "white": _white, "jarqueBera": _normality}
_TESTS = _DIAGNOSTICS | {"joint": _joint, "linear": _linear, "restrictions": _restrictions, "nested": _nested}
_TESTS |= {"hausman": _hausman, "overid": _overid, "endogeneity": _endogeneity}
# These come back to the run's own model after others. What 2SLS's tests come back to, _ivregress has stored.
_FIT_ANOTHER = {"breuschPagan", "white", "hausman"}
