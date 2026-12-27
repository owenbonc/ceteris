"""A run in the do-file: its model, how its variable of interest's effect reads, and its tests."""

from fractions import Fraction
from typing import Any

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


def heading(run: Run) -> list[str]:
    looked = f"Looked at {run.made['lookedAt']}." if run.made.get("lookedAt") else "Not looked at."
    return [
        "\n" + note(f"Run {run.number}: {run.model}{run.note}"),
        note(f"Estimand {run.estimand}: {run.thread['estimand']['text']}"),
        note(looked),
    ]


def run_lines(run: Run, names: dict[str, str], maybe_text: list[str]) -> list[str]:
    spec, kind = run.spec, run.spec["estimator"]["kind"]
    # A model whose own SEs are HC3 needs no second table under them.
    hc3 = run.hc3 and spec["se"] != "HC3"
    averages, reading, detectable = _effect(run, names, hc3)
    in_percent = any("ceteris_percent ceteris_beside" in line for line in reading)
    panel, clustered = kind in PANEL_ESTIMATORS, spec["se"] == "cluster"
    model = " ".join(names[name] for name in [spec["outcome"], *spec["regressors"]])
    lines, conditions = [], []
    left_out = run.left_out
    if left_out:
        conditions.append("ceteris_kept == 1")
        lines += ["* Without some rows, by their number in the loaded file.", "generate byte ceteris_kept = 1"]
        for start in range(0, len(left_out), _ROWS_IN_A_LINE):
            rows = ", ".join(map(str, left_out[start : start + _ROWS_IN_A_LINE]))
            lines.append(f"replace ceteris_kept = 0 if inlist(ceteris_row, {rows})")
    unit, group = spec["estimator"].get("unit"), spec.get("clusterBy")
    lines.append(known_line([names[x] for x in dict.fromkeys([*model_variables(spec), unit, group]) if x]))
    if grouped := [names[x] for x in dict.fromkeys([unit, group]) if x]:
        lines.append(f"ceteris_grouped {' '.join(grouped)}")
    above = panel and clustered and group != unit
    if maybe_text:
        lines.append(f"ceteris_doubles {' '.join(names[name] for name in maybe_text)}")
    lines.append(f"ceteris_sized {' '.join(names[name] for name in model_variables(spec))}")
    if panel:
        conditions.append("!missing(ceteris_unit)")
        lines += [f"egen long ceteris_unit = group({names[unit]})", "quietly xtset ceteris_unit"]
        if above:
            conditions.append("!missing(ceteris_cluster)")
            lines.append(f"egen long ceteris_cluster = group({names[group]})")
    elif kind == "2sls" and clustered:
        # The manual doesn't say that ivregress leaves out a row with no cluster, as regress does.
        conditions.append(f"!missing({names[group]})")
    kept = f" if {' & '.join(conditions)}" if conditions else ""
    if panel:
        by = "ceteris_cluster" if above else "ceteris_unit"
        lines += _xtreg(kind, model, kept, by if clustered else None)
    elif kind == "2sls":
        lines += _ivregress(spec, names, kept)
    else:
        if in_percent:
            lines += [
                "* Its SEs under HC3 too, since Ceteris leaves a percentage out when either SE takes it too far.",
                f"quietly regress {model}{kept}, vce(hc3)",
                "matrix ceteris_beside = e(V)",
            ]
        hc0 = spec["se"] == "HC0"
        lines += [
            f"{'quietly ' if hc0 or clustered else ''}regress {model}{kept}{_vce(spec, names)}",
            "ceteris_complete",
        ]
        if hc0:
            lines += [
                "* HC0 is HC1 without its small-sample factor, n / (n - k).",
                "ceteris_posted e(df_r)/e(N) e(df_r)",
            ]
        if clustered:
            lines.append(_clustered([names[x] for x in spec["regressors"]], spec, names))
    if clustered:
        # Before the tables, which post estimates that no longer hold the number of clusters.
        lines.insert(lines.index("ceteris_complete") + 1, f"ceteris_few_clusters {run.groups}")
    lines += [
        *averages,
        *reading,
        *(["matrix ceteris_beside = e(V)"] if in_percent else []),
        *([] if hc3 else detectable),
    ]
    if kind != "2sls" and any(test["kind"] in {"breuschPagan", "white", "hausman"} for test in run.tests):
        lines.append("estimates store ceteris_model")
    for test in run.tests:
        if test["kind"] == "hausman":
            lines += _hausman(model, by, names[test["time"]] if "time" in test else None)
        elif test["kind"] == "overid":
            lines += _overid(spec)
        elif test["kind"] == "endogeneity":
            lines += _endogeneity(spec, names)
        elif kind != "ols" and test["kind"] in {"breuschPagan", "white"}:
            lines.append("* Breusch-Pagan and White aren't here: they aren't established for this estimator.")
        elif test["kind"] in _DIAGNOSTICS:
            lines += _DIAGNOSTICS[test["kind"]](model)
        else:
            lines += _hypothesis(test, run, names)
    if hc3:
        lines += [
            "* A model of this estimand has under 250 observations, so Ceteris's conclusions follow HC3.",
            f"regress {model}{kept}, vce(hc3)",
            *reading,
            *detectable,
        ]
        for test in run.tests:
            lines += [] if test["kind"] in _DIAGNOSTICS else _hypothesis(test, run, names)
    if left_out:
        lines.append("drop ceteris_kept")
    if panel:
        lines.append(f"drop ceteris_unit{' ceteris_cluster' if above else ''}")
    return lines


def _effect(run: Run, names: dict[str, str], hc3: bool) -> tuple[list[str], list[str], list[str]]:
    """The averages of the last model's rows that focus's effect is read at; that effect as its reading gives it (5.7),
    which a table under other SEs repeats; and its smallest detectable effect (5.5), under the SE conclusions follow."""
    spec = run.spec
    focus, unit, held, by, product, _ = run.reading
    own = (names[focus], "0.01" if unit == "perPercent" else "1")
    size = f"* The effect of {own[0]}{' for 1 percent more of its level' if unit == 'perPercent' else ''}"
    program = "ceteris_effect_clustered" if spec["se"] == "cluster" else "ceteris_effect"
    detectable = [f"ceteris_detectable{' percent' if unit == 'percent' else ''}"]
    exact = [f"ceteris_percent{' ceteris_beside' if hc3 else ''}"] if unit == "percent" else []
    lines = []
    if unit == "percent" and (gap := _gap(spec, product, names)):
        lines += gap
        exact = ["if ceteris_is_gap == 0 {", *(f"    {line}" for line in exact), "}"]
        detectable = ["if ceteris_is_gap == 0 {", f"    {detectable[0]}", *_otherwise(["ceteris_detectable"])]

    def weighed(*pairs: tuple[str, str]) -> str:
        return " ".join([program, *(f"{term} {weight}" for term, weight in [own, *pairs])])

    if not held:
        return [*lines, f"{size}, as Ceteris reads it."], [weighed(), *exact], detectable
    averages = {v: f"ceteris_average{i}" for i, v in enumerate(dict.fromkeys(v for h in held for v in h.powers), 1)}
    at = f"at 0 and at 1 of {names[by]} when it holds no other value, else at its average" if by else "at the averages"
    lines.append(f"{size}, as Ceteris reads it, {at} over the rows the model used.")
    if beside := [names[v] for v in averages if v not in spec["regressors"]]:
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
    at_averages = [weighed(*weights.items())]
    if any(k < 0 for h in held for k in h.powers.values()):
        at_averages = [
            f"if missing({', '.join(weights.values())}) {{",
            '    display "Ceteris gives no effect at these averages: it would divide by one that is 0."',
            "    scalar ceteris_effect_se = .",
            *_otherwise([*at_averages, *exact]),
        ]
    else:
        at_averages += exact
    if not by:
        return lines, at_averages, detectable
    lines += [f"quietly count if e(sample) & !inlist({names[by]}, 0, 1)", "scalar ceteris_others = r(N)"]
    (term,) = weights
    reading = [
        "if ceteris_others == 0 {",
        f'    display "At {names[by]} = 0:"',
        *(f"    {line}" for line in [weighed((term, "0")), *exact]),
        f'    display "At {names[by]} = 1:"',
        *(f"    {line}" for line in [weighed((term, own[1])), *exact]),
        *_otherwise(at_averages),
    ]
    return lines, reading, [f"quietly {weighed(*weights.items())}", *detectable]


def _gap(spec: dict[str, Any], product: tuple[str, str] | None, names: dict[str, str]) -> list[str]:
    """The lines that find out whether a variable of interest that is this product is an extra gap (5.7); none where it
    can't be."""
    fixed = spec["estimator"]["kind"] == "fe"
    unheld = [name for name in product or () if name not in spec["regressors"]]
    if product is None or (unheld and not (fixed and names.keys() >= set(unheld))):
        return []
    absent = " ".join(names[name] for name in unheld)
    beside = f", unheld({absent})" if unheld else ""
    return [
        *([known_line(absent.split())] if unheld else []),
        f"ceteris_extra {' '.join(names[name] for name in product)}{beside}",
    ]


def _otherwise(lines: list[str]) -> list[str]:
    return ["}", "else {", *(f"    {line}" for line in lines), "}"]


def _clustered(columns: list[str], spec: dict[str, Any], names: dict[str, str]) -> str:
    """The table of the last regress on these columns, by their names in Stata, under spec's clustered SEs."""
    return f"ceteris_clustered {' '.join(columns)}, by({names[spec['clusterBy']]})"


def _xtreg(kind: str, model: str, kept: str, cluster: str | None) -> list[str]:
    """cluster: the numeric id the SEs are clustered by, None for classical ones."""
    options = f"{kind}{f' vce(cluster {cluster})' if cluster else ''}"
    whole = [f"ceteris_level {model}", "ceteris_complete"]
    factor = f"ceteris_factor {model}{f', cluster({cluster})' if cluster else ''}"
    if kind == "fe":
        lines = ["* The constant is the average of the unit effects, which Ceteris doesn't show."]
        if cluster:
            return [*lines, f"quietly xtreg {model}{kept}, {options}", *whole, factor, "ceteris_shown"]
        return [*lines, f"xtreg {model}{kept}, {options}", *whole]
    posted = ["quietly ceteris_posted 1 e(N_clust)-1", "ceteris_shown"] if cluster else ["ceteris_posted 1 e(N_g)-1"]
    return [
        f"quietly xtreg {model}{kept}, {options}",
        *whole,
        factor,
        "* With Ceteris's t and F on units (or clusters) - 1 degrees of freedom, where Stata's own table has z.",
        *posted,
    ]


def _ivregress(spec: dict[str, Any], names: dict[str, str], kept: str) -> list[str]:
    outcome, endogenous, others, instruments = _iv_names(spec, names)
    model, clustered = (
        f"{' '.join([outcome, *others])} ({endogenous} = {' '.join(instruments)})",
        spec["se"] == "cluster",
    )
    if clustered:
        group = names[spec["clusterBy"]]
        options = f"endogenous({endogenous}) instruments({' '.join(instruments)}) cluster({group})"
        lines = [
            f"quietly ivregress 2sls {model}{kept}, small vce(cluster {group})",
            "ceteris_complete",
            "* With regress's small-sample factor, g / (g - 1) x (n - 1) / (n - k) for g clusters, which is Ceteris's.",
            f"quietly ceteris_second {' '.join([outcome, endogenous, *others])}, {options}",
            "ceteris_shown",
            "* ivregress's manual gives it n for n - 1, which makes its standard errors sqrt(n / (n - 1)) times these.",
            'display "ivregress\'s own standard errors are these times " %21.0g ceteris_times ///',
            '    ", and its manual\'s factor makes that " %21.0g sqrt(e(N) / (e(N) - 1))',
        ]
    else:
        robust = " vce(robust)" if spec["se"] == "HC1" else ""
        lines = [f"ivregress 2sls {model}{kept}, small{robust}", "ceteris_complete"]
    first = " ".join([endogenous, *others, *instruments])
    reduced = " ".join([outcome, *others, *instruments])
    lines += [
        "estimates store ceteris_model",
        "* The first stage, and whether the instruments move the regressor.",
        *_on_instruments(first, instruments, spec, names),
        *([f"quietly regress {first} if e(sample)", f"quietly test {' '.join(instruments)}"] if clustered else []),
        'display "Partial R-squared = " %21.0g (r(df) * r(F) / (r(df) * r(F) + r(df_r)))',
        "quietly estimates restore ceteris_model",
    ]
    if spec["se"] == "classical":
        # The manual doesn't say which small-sample factor its F has under other SEs.
        lines.append("estat firststage")
    return [
        *lines,
        "* The reduced form.",
        *_on_instruments(reduced, instruments, spec, names),
        "quietly estimates restore ceteris_model",
    ]


def _iv_names(spec: dict[str, Any], names: dict[str, str]) -> tuple[str, str, list[str], list[str]]:
    """The outcome, the endogenous regressor, the others and the instruments, as Stata has them."""
    endogenous, instruments = spec["estimator"]["endogenous"], spec["estimator"]["instruments"]
    others = [names[name] for name in spec["regressors"] if name != endogenous]
    return names[spec["outcome"]], names[endogenous], others, [names[name] for name in instruments]


def _vce(spec: dict[str, Any], names: dict[str, str]) -> str:
    return f", vce(cluster {names[spec['clusterBy']]})" if spec["se"] == "cluster" else _VCE[spec["se"]]


def _on_instruments(model: str, instruments: list[str], spec: dict[str, Any], names: dict[str, str]) -> list[str]:
    test, regress = f"test {' '.join(instruments)}", f"regress {model} if e(sample)"
    tests = [test, _DROPPED]
    if spec["se"] != "classical":
        tests += ["* The same test under classical SEs.", f"quietly {regress}", test]
    lines = [f"{regress}{_vce(spec, names)}", "ceteris_complete", *tests]
    if spec["se"] == "cluster":
        lines = [
            f"quietly {lines[0]}",
            "ceteris_complete",
            _clustered(model.split()[1:], spec, names),
            *_if_enough_clusters(tests, [[(name, 1)] for name in instruments], spec),
        ]
    return lines


def _overid(spec: dict[str, Any]) -> list[str]:
    if len(spec["estimator"]["instruments"]) == 1:
        return ["* One instrument: nothing in the data can test it."]
    if spec["se"] == "cluster":
        return ["* No overidentification test is defined here for clustered SEs."]
    kind = "Sargan's" if spec["se"] == "classical" else "Wooldridge's robust score"
    return [f"* Do the instruments agree? Ceteris gives {kind} test.", "estat overid"]


def _endogeneity(spec: dict[str, Any], names: dict[str, str]) -> list[str]:
    outcome, endogenous, others, instruments = _iv_names(spec, names)
    added = f"{' '.join([outcome, endogenous, *others])} ceteris_stage if e(sample)"
    lines = [
        "* Do OLS and 2SLS differ? The first stage's residual, added to OLS.",
        f"quietly regress {' '.join([endogenous, *others, *instruments])} if e(sample)",
        "predict double ceteris_stage if e(sample), residuals",
        f"quietly regress {added}{_vce(spec, names)}",
    ]
    tests = ["test ceteris_stage", _DROPPED]
    if spec["se"] != "classical":
        tests += ["* The same test under classical SEs.", f"quietly regress {added}", "test ceteris_stage"]
    if spec["se"] == "cluster":
        lines.append(f"quietly {_clustered([endogenous, *others, 'ceteris_stage'], spec, names)}")
    lines += _if_enough_clusters(tests, [[("ceteris_stage", 1)]], spec)
    lines += ["drop ceteris_stage", "quietly estimates restore ceteris_model"]
    if spec["se"] != "cluster":
        lines += [
            "* Stata's own command, whose regression-based or Wu-Hausman F is the test above.",
            "estat endogenous",
        ]
    return lines


def _hausman(model: str, cluster: str, time: str | None) -> list[str]:
    return [
        f"ceteris_hausman {model}, cluster({cluster}){f' time({time})' if time else ''}",
        "quietly estimates restore ceteris_model",
    ]


def _reset(_: str) -> list[str]:
    return ["* RESET isn't here: Stata's estat ovtest adds three powers of the fitted values and Ceteris two."]


def _normality(_: str) -> list[str]:
    return ["* Jarque-Bera isn't here: Stata's sktest adjusts the statistic, so its numbers differ."]


def _breusch_pagan(model: str) -> list[str]:
    return [
        "* Breusch-Pagan, on the same model with classical SEs, which Stata needs for it.",
        f"quietly regress {model} if e(sample)",
        "estat hettest, rhs iid",
        "estimates restore ceteris_model",
    ]


def _white(model: str) -> list[str]:
    return [
        "* White's special form: the squared residuals on the fitted values and their square.",
        f"quietly regress {model} if e(sample)",
        "predict double ceteris_fitted if e(sample)",
        "generate double ceteris_fitted2 = ceteris_fitted^2",
        "estat hettest ceteris_fitted ceteris_fitted2, iid",
        "drop ceteris_fitted ceteris_fitted2",
        "estimates restore ceteris_model",
    ]


_DROPPED = 'if r(drop) == 1 display as error "Stata dropped a restriction, so Ceteris gives no F for this test."'
_DIAGNOSTICS = {"reset": _reset, "breuschPagan": _breusch_pagan, "white": _white, "jarqueBera": _normality}


def _if_enough_clusters(lines: list[str], sums: list[list[tuple[str, float]]], spec: dict[str, Any]) -> list[str]:
    """A test's lines, run under clustered SEs only when enough clusters decide the sums of coefficients it tests, each
    (term, weight) pairs in Stata's names."""
    if spec["se"] != "cluster":
        return lines
    written = " , ".join(" ".join(f"{term} {numeral(weight)}" for term, weight in pairs) for pairs in sums)
    return [f"ceteris_rests {written}", "if ceteris_rest == 0 {", *(f"    {line}" for line in lines), "}"]


def _hypothesis(test: dict[str, Any], run: Run, names: dict[str, str]) -> list[str]:
    spec = run.spec

    def by_enough(lines: list[str], sums: list[list[tuple[str, float]]]) -> list[str]:
        if spec["se"] != "cluster":
            return lines
        tested = "this term" if len({term for pairs in sums for term, _ in pairs}) == 1 else "these terms"
        kind, unit = spec["estimator"]["kind"], spec["estimator"].get("unit")
        by = names[spec["clusterBy"]]
        if kind in PANEL_ESTIMATORS:
            by = "ceteris_unit" if spec["clusterBy"] == unit else "ceteris_cluster"
        few = f'ceteris_few_identify "{tested}" {run.groups} {by}{" ceteris_unit" if kind == "fe" else ""}'
        # After lincom, which leaves no r(drop), it is missing and so isn't 1.
        return _if_enough_clusters([*lines, f"if r(drop) != 1 {few}"], sums, spec)

    if test["kind"] == "linear":
        asked, *lines = _linear(test, names)
        return [asked, *by_enough(lines, [_pairs(test["combination"], names)])]
    if test["kind"] == "restrictions":
        sums = [_pairs(r["combination"], names) for r in test["restrictions"]]
        parts = [f"({_sum(r['combination'], names)} = {numeral(r['value'])})" for r in test["restrictions"]]
        title, tested = "Several restrictions together.", " ".join(parts)
    elif test["kind"] == "joint":
        title = "Are these coefficients all zero?"
        terms = [_coefficient(term, names) for term in test["terms"]]
        sums, tested = [[(term, 1)] for term in terms], " ".join(terms)
    else:
        title = "The terms this run adds to a smaller one, on this run's rows."
        terms = [names[term] for term in run.added(test)]
        sums, tested = [[(term, 1)] for term in terms], " ".join(terms)
    return [f"* {title}", *by_enough([f"test {tested}", _DROPPED], sums)]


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


def _sum(combination: list[dict[str, Any]], names: dict[str, str]) -> str:
    parts = [f"{numeral(weight)}*_b[{term}]" for term, weight in _pairs(combination, names)]
    return " + ".join(parts).replace("+ -", "- ")


def _linear(test: dict[str, Any], names: dict[str, str]) -> list[str]:
    t = f"(r(estimate) - ({numeral(test['value'])})) / r(se)"
    lines = [
        f"* Does this sum of coefficients equal {numeral(test['value'])}?",
        f"lincom {_sum(test['combination'], names)}",
        f'display "t = " %21.0g ({t}) ", p = " %21.0g (2 * ttail(r(df), abs({t})))',
    ]
    if direction := test.get("direction"):
        tail = "ttail" if direction == "+" else "t"
        lines.append(
            f'display "one-sided p, expecting {"+" if direction == "+" else "-"}: " %21.0g ({tail}(r(df), {t}))'
        )
    return lines
