"""The Stata do-file of a project (SPEC P2.4): it loads each dataset as the app reads it, rebuilds each run's Clean
pipeline and terms from the recipes that run used, and estimates and tests every run in the order it was made.

It holds the project's recipes and specs, never a fitted number (rule 5). Text from the project reaches the file only
through _names, _text and _note, and numbers through _number: Stata expands macros inside quotes and reads /* and ///
inside comments, so any other way in could run as code.
"""

import math
import re
from dataclasses import dataclass, replace
from itertools import groupby
from pathlib import PurePath
from string import Template
from typing import Any

import pandas as pd

from . import EngineError
from .clean import _OPS, LONG_WHOLE
from .contracts import CleanBlock, Project, TermRecipe
from .export import _comment
from .io import BOOLS, EXACT, iso_dates
from .terms import built_columns

_NUMBER_KINDS = {"numeric", "log", "binary"}
# The formats that give each cell or column a type, where Stata's dates are numbers.
_TYPED = {"xlsx", "xls", "dta"}
_VCE = {
    "classical": "",
    "HC0": ", vce(robust)",
    "HC1": ", vce(robust)",
    "HC2": ", vce(hc2)",
    "HC3": ", vce(hc3)",
}
_RESERVED = {"_all", "_b", "byte", "_coef", "_cons", "double", "float", "if", "in", "int", "long", "_n", "_N", "_pi"}
_RESERVED |= {"_pred", "_rc", "_se", "_skip", "strL", "using", "with", "_r_b", "_r_ci", "_r_cri", "_r_crlb", "_r_crub"}
_RESERVED |= {"_r_df", "_r_lb", "_r_p", "_r_se", "_r_ub", "_r_z", "_est_ceteris_model"}
_NAME_LENGTH = 32
# inlist takes at most 250 numbers.
_ROWS_IN_A_LINE = 200
# Up to here single precision holds every whole number.
_SINGLE_WHOLE = 2**24
# An Excel cell that holds a number, as the load has Stata write it: 17 digits hold any double, and no text looks so.
_CELL = "%24.16e"
_NUMBER_CELL = "^ *-?[0-9][.][0-9]{16}e[+-][0-9]+ *$"
_DATE_FORMAT = "^%-?[td]"
# macval keeps a $ or a quote in the file's name from being read as a macro.
_FILE = "`\"`macval(file)'\"'"
# How a .dta file whose text is UTF-8 starts, before its version.
_UNICODE_DTA = "<stata_dta><header><release>"
_ERRORS = ", ".join(f'"{e}"' for e in ["#N/A", "#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NUM!", "#NULL!"])
# What pandas skips around a number.
_BLANK = r"[ \t\n\x0B\f\r]"
# A quoted value of a CSV file, between separators or line ends. The \uFEFF is a byte-order mark.
_QUOTED = r"""(?<![^`separator'\r\n\uFEFF])"[^"]*+(?:""[^"]*+)*+"(?![^`separator'\r\n])"""
# The infinities as the app sends them, and what stands for them in Stata.
_INFINITIES = {"inf": "maxdouble()", "-inf": "mindouble()"}
_INFINITE = "^[+-]?[iI][nN][fF]([iI][nN][iI][tT][yY])?$"
# The start of any text pandas may read as a date with the year first, and the one form that sorts as dates do.
_LIKE_A_DATE = r"^ *[0-9]{4}( *$|[-/ ]|[0-9]{4}([T ]|$))"
_DATE = "^[0-9]{4}-[0-9]{2}-[0-9]{2}$"

# r"" and $$ keep the regular expressions and the end-of-text sign as Stata reads them.
_PRELUDE = Template(r"""$title
*
* Ceteris wrote this from the project file, for Stata 17 or later. It reads each dataset from data/ as Ceteris loaded
* it, rebuilds each run's Clean steps and built terms from the recipes that run used, estimates every run in the order
* it was made and runs its tests again. Run the whole file in the unzipped project folder, beside data/. It clears
* Stata's memory first.
*
* Where the data can't give a standard error or a test, Ceteris says so and gives no number. Stata may still print one.

version 17
clear all
set varabbrev off

* A text column becomes numbers when every value in it reads as one, by the rule Ceteris uses: no leading zero, in an
* Excel file no text but plain digits, and no whole number of 2^53 or more beside an empty value. Past 2^53 a double
* can't hold every whole number, so a file's column with a longer one stays text here, marked for ceteris_known. An
* infinite value becomes the largest or smallest number.
program ceteris_numbers
    syntax varlist [, csv marked]
    foreach column of local varlist {
        capture confirm string variable `column'
        if _rc == 0 {
            generate ceteris_plain = ustrregexra(`column', "^$blank+|$blank+$$", "")
            generate byte ceteris_infinite = ustrregexm(ceteris_plain, "$infinite")
            quietly count if `column' != "" & ceteris_infinite == 0 & ///
                !ustrregexm(ceteris_plain, "^[+-]?([0-9]+[.]?[0-9]*|[.][0-9]+)([eE][+-]?[0-9]+)?$$")
            local odd = r(N)
            quietly count if ustrregexm(ceteris_plain, "^[+-]?0[0-9]")
            local odd = `odd' + r(N)
            if "`csv'`marked'" == "" {
                quietly count if `column' != "" & !ustrregexm(`column', "$number_cell") & ///
                    !ustrregexm(`column', "^[+-]?([0-9]+[.]?[0-9]*|[.][0-9]+)$$")
                local odd = `odd' + r(N)
            }
            if `odd' == 0 {
                generate double ceteris_number = real(ceteris_plain)
                replace ceteris_number = cond(substr(ceteris_plain, 1, 1) == "-", mindouble(), maxdouble()) ///
                    if ceteris_infinite == 1
                assert !missing(ceteris_number) if `column' != ""
                generate byte ceteris_whole = ustrregexm(ceteris_plain, "^[+-]?[0-9]+$$")
                quietly count if ceteris_whole == 0 & `column' != ""
                local others = r(N)
                quietly count if ceteris_whole == 1 & abs(ceteris_number) >= 2^53
                local long = r(N)
                quietly count if `column' == ""
                local gaps = r(N)
                quietly count if ceteris_whole == 1 & abs(ceteris_number) >= 2^63
                if `gaps' > 0 & `long' > 0 & `others' == 0 & "`csv'`marked'" != "" {
                    drop ceteris_number
                }
                else {
                    if "`marked'" == "" & (r(N) > 0 | (`long' > 0 & (`others' == 0 | "`csv'" == ""))) {
                        char `column'[ceteris_unsure] compared
                        quietly count if `column' != "" & !ustrregexm(`column', "^(0|-?[1-9][0-9]*)\z")
                        if r(N) > 0 | (`others' + `gaps' > 0 & "`csv'" == "") {
                            char `column'[ceteris_unsure] any
                        }
                        drop ceteris_number
                    }
                    else {
                        drop `column'
                        rename ceteris_number `column'
                    }
                }
                drop ceteris_whole
            }
            drop ceteris_plain ceteris_infinite
        }
    }
end

* A text column of nothing but true and false becomes 1 and 0, unless Stata can't be sure of it.
program ceteris_booleans
    syntax varlist
    foreach column of local varlist {
        capture confirm string variable `column'
        if _rc == 0 & "`: char `column'[ceteris_unsure]'" == "" {
            quietly count if `column' != "" & !inlist(`column', "True", "TRUE", "true", "False", "FALSE", "false")
            if r(N) == 0 {
                replace `column' = cond(strlower(`column') == "true", "1", "0") if `column' != ""
            }
        }
    }
end

* A number among text becomes the text Ceteris makes of it: its digits, or the fewest decimals that give it back.
program ceteris_written
    args column number whole
    replace `column' = "" if !missing(`number')
    replace `column' = strtrim(strofreal(`number', "%40.0f")) + "`whole'" ///
        if `number' == floor(`number') & !missing(`number') & ("`whole'" == "" | abs(`number') < 1e16)
    forvalues decimals = 22(-1)1 {
        replace `column' = strtrim(strofreal(`number', "%40.`decimals'f")) ///
            if `number' != floor(`number') & abs(`number') >= 1e-4 & ///
            real(strtrim(strofreal(`number', "%40.`decimals'f"))) == `number'
    }
    quietly count if `column' == "" & !missing(`number')
    if r(N) > 0 {
        char `column'[ceteris_unsure] any
    }
end

* Stops at a step or run that uses a column Stata may hold otherwise than Ceteris: any use, or only a comparison.
program ceteris_known
    syntax varlist [, compared]
    foreach column of local varlist {
        local unsure : char `column'[ceteris_unsure]
        if "`unsure'" == "any" | ("`unsure'" == "compared" & "`compared'" != "") {
            display as error "Stata can't be sure it holds `column' as Ceteris does, so the do-file stops here."
            exit 459
        }
    }
end

* Arithmetic on Stata's largest number isn't arithmetic on an infinite value.
program ceteris_finite
    syntax varlist
    foreach column of local varlist {
        quietly count if inlist(`column', mindouble(), maxdouble())
        if r(N) > 0 {
            display as error "`column' holds an infinite value, so the do-file stops here."
            exit 459
        }
    }
end

* Ceteris compares a text column that holds only dates as dates. The same text is the same date, and the order of the
* text theirs, only when each is written as year-month-day, and so is the date they are compared with.
program ceteris_dates
    syntax varname [, another]
    capture confirm string variable `varlist'
    if _rc == 0 {
        quietly count if `varlist' != "" & !ustrregexm(`varlist', "$like_a_date")
        if r(N) == 0 {
            quietly count if `varlist' != "" & !ustrregexm(`varlist', "$date")
            if r(N) > 0 | "`another'" != "" {
                display as error "`varlist' has dates that aren't written as year-month-day, so the do-file stops here."
                exit 459
            }
        }
    }
end

* Stata estimates a smaller model when it finds a regressor collinear, and that isn't the run Ceteris estimated.
program ceteris_complete
    local terms : colnames e(b)
    if strpos(" `terms'", " o.") > 0 {
        display as error "Stata left out a regressor as collinear, so this isn't the model Ceteris estimated."
        exit 459
    }
end

* HC0 is HC1 without its small-sample factor, n / (n - k).
program ceteris_hc0, eclass
    tempname factor b V
    tempvar used
    scalar `factor' = e(df_r) / e(N)
    matrix `b' = e(b)
    matrix `V' = e(V) * `factor'
    generate byte `used' = e(sample)
    local n = e(N)
    local df = e(df_r)
    ereturn post `b' `V', esample(`used') obs(`n') dof(`df')
    ereturn local cmd "ceteris_hc0"
    ereturn display
end
""")


class _CannotWrite(Exception):
    """Why a run can't be rebuilt in Stata for certain, for the comment in its place."""


@dataclass
class _Data:
    """A dataset in the do-file. names: every column's and term's name in the app to its name in Stata; kinds: the
    loaded columns' types, by their names as the pipeline has them so far."""

    frame: str
    format: str
    names: dict[str, str]
    kinds: dict[str, str]


def export_stata(project: Project) -> str:
    """A do-file for Stata 17 that rebuilds each run's pipeline and terms from their snapshots and estimates and tests
    every run, in the order they were made."""
    title = _note(f"Ceteris do-file for the project {project['name']}.")
    patterns = {"number_cell": _NUMBER_CELL, "infinite": _INFINITE, "like_a_date": _LIKE_A_DATE, "date": _DATE}
    parts = [_PRELUDE.substitute(title=title, blank=_BLANK, **patterns)]
    threads = {thread["id"]: (i, thread) for i, thread in enumerate(project["threads"], 1)}
    loaded: dict[str, _Data] = {}
    built = None
    for number, run in enumerate(project["runs"], 1):
        position, thread = threads[run["threadId"]]
        meta = next(d["meta"] for d in project["datasets"] if d["meta"]["hash"] == thread["dataset"])
        if meta["reading"]["firstRow"] not in {None, 2}:
            parts.append("\n".join(_heading(number, run, position, thread)))
            parts.append(_note("This run isn't in the do-file: its file's data don't start on row 2."))
            continue
        if meta["hash"] not in loaded:
            names, marked = _names(project, meta), _marked_text(project, meta)
            kinds = {c["name"]: c["kind"] for c in meta["columns"]}
            kinds |= {name: "text" for name in marked if kinds[name] in _NUMBER_KINDS}
            data = loaded[meta["hash"]] = _Data(f"dataset_{len(loaded) + 1}", meta["format"], names, kinds)
            parts.append("\n".join(_load(meta, data)))
            built = None
        parts.append("\n".join(_heading(number, run, position, thread)))
        data = replace(loaded[meta["hash"]])
        key = (meta["hash"], run["pipelineHash"], run["recipeHash"])
        if key != built:
            try:
                clean, terms = project["pipelines"][run["pipelineHash"]], project["recipes"][run["recipeHash"]]
                parts.append("\n".join(_frame(data, clean, terms)))
            except _CannotWrite as reason:
                parts.append(_note(f"This run isn't in the do-file: {reason}"))
                continue
            built = key
        parts.append("\n".join(_run(run, data.names, thread["smallSample"])))
    return "\n".join(parts) + "\n"


def _note(text: str) -> str:
    """Text as a one-line comment, with nothing in it that Stata reads inside a comment: a macro, /*, */ or ///."""
    line = _comment(text).removeprefix("# ").replace("`", "'").replace("$", "$ ")
    return "* " + re.sub(r"(?<=[/*])(?=[/*])", " ", line)


def _text(value: str) -> str:
    """Text as a Stata string expression. What could end the string, name a macro or start a comment is written by its
    code."""
    parts = []
    for plain, run in groupby(value, lambda c: c.isprintable() and c not in "\"`'$\\/"):
        if plain:
            parts.append(f'"{"".join(run)}"')
        else:
            parts += [f"{'char' if ord(c) < 128 else 'uchar'}({ord(c)})" for c in run]
    return " + ".join(parts) or '""'


def _number(value: Any) -> str:
    if isinstance(value, bool) or not isinstance(value, int | float) or not math.isfinite(value):
        raise EngineError("bad-request", f"{value!r} isn't a number.")
    return repr(value)


def _names(project: Project, meta: dict[str, Any]) -> dict[str, str]:
    """Every name the dataset's columns and terms have in any run, to its own name in Stata: itself when Stata takes
    it. One map for all the dataset's runs, so a column keeps one name through the file."""
    hashes = {thread["id"]: thread["dataset"] for thread in project["threads"]}
    names = [column["name"] for column in meta["columns"]]
    for run in project["runs"]:
        if hashes[run["threadId"]] == meta["hash"]:
            clean, terms = project["pipelines"][run["pipelineHash"]], project["recipes"][run["recipeHash"]]
            names += [block["params"]["to"] for block in clean if block["enabled"] and block["kind"] == "rename"]
            names += built_columns(terms)
    names = list(dict.fromkeys(names))
    given = {name: name for name in names if _valid(name)}
    taken = set(given)
    for name in names:
        if name not in given:
            given[name] = _free(name, taken)
            taken.add(given[name])
    return given


def _valid(name: str) -> bool:
    letters = all(c.isalpha() or c in "_0123456789" for c in name)
    reserved = name in _RESERVED or re.fullmatch(r"str[0-9]+", name) or name.startswith("ceteris_")
    return 0 < len(name) <= _NAME_LENGTH and letters and name[0] not in "0123456789" and not reserved


def _free(name: str, taken: set[str]) -> str:
    base = "".join(c if c.isalpha() or c in "_0123456789" else "_" for c in name)[:_NAME_LENGTH]
    if not _valid(base):
        base = f"_{base}"[:_NAME_LENGTH]
    found, count = base, 1
    while found in taken:
        count += 1
        found = f"{base[: _NAME_LENGTH - len(str(count)) - 1]}_{count}"
    return found


def _path(meta: dict[str, Any]) -> str:
    """The dataset's path as an expression."""
    # A sample is kept under its bundled file name, which read_sample gives as its lower-case name.
    stored = f"{meta['name'].lower()}.csv" if meta["format"] == "sample" else meta["name"]
    # A shared project file can be edited by hand, and the do-file must never read outside its data folder.
    if stored != PurePath(stored).name or "\\" in stored or stored in {".", ".."}:
        raise EngineError("bad-request", f"A dataset's file name can't be a path: {stored!r}.")
    return f'"data/" + {_text(meta["hash"])} + "/" + {_text(stored)}'


def _marked_text(project: Project, meta: dict[str, Any]) -> set[str]:
    """The columns a step marks text missing in, by their loaded names. Even one with a number type may have loaded as
    text, since that type is also offered for what Clean leaves as numbers."""
    hashes = {thread["id"]: thread["dataset"] for thread in project["threads"]}
    marked = set()
    for run in project["runs"]:
        if hashes[run["threadId"]] != meta["hash"]:
            continue
        loaded = {column["name"]: column["name"] for column in meta["columns"]}
        for block in project["pipelines"][run["pipelineHash"]]:
            params = block["params"]
            if block["enabled"] and block["kind"] == "rename":
                loaded[params["to"]] = loaded.pop(params["from"])
            if block["enabled"] and block["kind"] == "markMissing":
                # An infinity and a long whole number are text only on their way here.
                text = any(isinstance(v, str) and v not in _INFINITIES and not _long(v) for v in params["values"])
                marked |= {loaded[name] for name in params["columns"] if text}
    return marked


def _load(meta: dict[str, Any], data: _Data) -> list[str]:
    columns = [column["name"] for column in meta["columns"]]
    names = [data.names[name] for name in columns]
    lines = ["\n" + _note(f"Dataset {data.frame.removeprefix('dataset_')}: {meta['name']}")]
    lines += [_note(f"{app} is called {stata} here.") for app, stata in data.names.items() if app != stata]
    lines += [f"frame create {data.frame}", f"frame change {data.frame}", f"local file = {_path(meta)}"]
    match data.format:
        case "xlsx" | "xls":
            return lines + _load_excel(
                data.frame, _shape(meta), {data.names[x]: kind for x, kind in data.kinds.items()}
            )
        case "dta":
            return lines + _load_dta(data.frame, _shape(meta), columns, names)
    return lines + _load_csv(meta, names)


def _shape(meta: dict[str, Any]) -> str:
    """Stops the file when Stata read other rows or columns than the app did."""
    return f"assert _N == {_number(meta['rows'])} & c(k) == {len(meta['columns'])}"


def _load_csv(meta: dict[str, Any], names: list[str]) -> list[str]:
    count, first = len(names), meta["columns"][0]["name"]
    # A first column without a name is called this by pandas, and so by any file pandas saved.
    header = 'inlist(v1[1], "", "Unnamed: 0")' if first == "Unnamed: 0" else None
    header = header or f"strtrim(v1[1]) == strtrim({_text(first.replace('"', ''))})"
    options = "varnames(nonames) stringcols(_all) bindquotes(strict) maxquotedrows(unlimited)"
    options = f'delimiters("`separator\'") {options} encoding("`encoding\'") clear'
    lines = [
        "* As Ceteris does, UTF-8 unless the file says UTF-16 or isn't valid UTF-8.",
        f"scalar ceteris_file = fileread({_FILE})",
        'local encoding = cond(ustrinvalidcnt(ceteris_file) == 0, "UTF-8", "windows-1252")',
        "if inlist(substr(ceteris_file, 1, 2), char(255) + char(254), char(254) + char(255)) {",
        '    local encoding "UTF-16"',
        "}",
        'if "`encoding\'" != "UTF-8" {',
        '    scalar ceteris_file = ustrfrom(ceteris_file, "`encoding\'", 1)',
        "}",
    ]
    if count == 1:
        lines.append('local separator ","')
    else:
        lines += [
            "* The separator is the one that gives the first column its name.",
            'local found ""',
            'foreach separator in "\\t" ";" "|" "," {',
            f"    import delimited using {_FILE}, rowrange(1:1) {options}",
            "    * Stata may keep a byte-order mark, and then the quotation marks after it.",
            '    replace v1 = subinstr(subinstr(v1, uchar(65279), "", .), char(34), "", .)',
            f"    if c(k) > 1 & {header} {{",
            '        local found "`separator\'"',
            "    }",
            "}",
            'assert "`found\'" != ""',
            'local separator "`found\'"',
        ]
    return [
        *lines,
        "* The first row holds the column names.",
        f"import delimited using {_FILE}, {options}",
        "drop in 1",
        "* A separator at the end of every row makes one more column, with nothing in it.",
        f"if c(k) == {count + 1} {{",
        f'    assert v{count + 1} == ""',
        f"    drop v{count + 1}",
        "}",
        _shape(meta),
        "* Stata may take a quotation mark inside a value for the start of a quoted one, and shift the row.",
        f'scalar ceteris_rest = ustrregexra(ceteris_file, `"{_QUOTED}"\', "")',
        'assert ceteris_rest != "" & strpos(ceteris_rest, char(34)) == 0',
        "scalar drop ceteris_rest ceteris_file",
        f"rename ({' '.join(f'v{i}' for i in range(1, count + 1))}) ({' '.join(names)})",
        "ceteris_booleans _all",
        "ceteris_numbers _all, csv",
        "generate long ceteris_row = _n",
    ]


def _load_excel(frame: str, shape: str, kinds: dict[str, str]) -> list[str]:
    names = list(kinds)
    numbers = [name for name in names if kinds[name] in _NUMBER_KINDS]
    others = [name for name in names if name not in numbers]
    renamed = f"rename ({' '.join(map(_letters, range(len(names))))}) ({' '.join(names)})"
    lines = [
        "* Read twice: as typed, which tells the dates, and as text, which tells the number 5 from the text 5.",
        f"import excel using {_FILE}, cellrange(A2) clear",
        shape,
        renamed,
        "generate long ceteris_row = _n",
        f"frame copy {frame} ceteris_typed, replace",
        f'import excel using {_FILE}, cellrange(A2) allstring("{_CELL}") clear',
        shape,
        renamed,
        "generate long ceteris_row = _n",
        "frlink 1:1 ceteris_row, frame(ceteris_typed)",
    ]
    if numbers:
        lines += [
            "* In a column of numbers an error value is missing, but true or false among them may be text in Ceteris.",
            f"foreach column in {' '.join(numbers)} {{",
            f"    replace `column' = \"\" if inlist(`column', {_ERRORS})",
            '    quietly count if inlist(`column\', "TRUE", "FALSE")',
            "    local truth = r(N)",
            '    quietly count if `column\' != "" & !inlist(`column\', "TRUE", "FALSE")',
            "    if r(N) > 0 & `truth' > 0 {",
            "        char `column'[ceteris_unsure] any",
            "    }",
            "}",
        ]
    if others:
        lines += [
            "* In any other column, Stata can't tell an error value, true or false from the same text.",
            f"foreach column in {' '.join(others)} {{",
            f'    quietly count if inlist(`column\', {_ERRORS}, "TRUE", "FALSE")',
            "    if r(N) > 0 {",
            "        char `column'[ceteris_unsure] any",
            "    }",
            "}",
        ]
    lines.append(f"ceteris_booleans {' '.join(names)}")
    lines += [
        f"foreach column in {' '.join(names)} {{",
        "    frame change ceteris_typed",
        "    local format : format `column'",
        "    capture confirm string variable `column'",
        "    local typed = _rc == 0",
        f"    frame change {frame}",
        f'    if ustrregexm("`format\'", "{_DATE_FORMAT}") {{',
        "        drop `column'",
        "        generate double `column' = frval(ceteris_typed, `column')",
        "        format `column' `format'",
        "    }",
        "    else {",
        "        * A date among other values is a number in the text read and words in the typed one.",
        "        local dates = 0",
        "        if `typed' {",
        f'            quietly count if ustrregexm(`column\', "{_NUMBER_CELL}") & ///',
        "                missing(real(strtrim(frval(ceteris_typed, `column'))))",
        "            local dates = r(N)",
        "        }",
        "        ceteris_numbers `column'",
        "        if `dates' > 0 {",
        "            char `column'[ceteris_unsure] any",
        "        }",
        "        capture confirm string variable `column'",
        '        if _rc == 0 & "`: char `column\'[ceteris_unsure]\'" == "" {',
        "            * A number among text is written as Ceteris writes it.",
        "            generate double ceteris_value = real(strtrim(`column')) "
        f'if ustrregexm(`column\', "{_NUMBER_CELL}")',
        "            ceteris_written `column' ceteris_value",
        "            drop ceteris_value",
        "        }",
        "    }",
        "}",
    ]
    return [
        *lines,
        "drop ceteris_typed",
        "frame drop ceteris_typed",
    ]


def _letters(index: int) -> str:
    """The Excel column's letters, which Stata names it by: 0 is A, 26 is AA."""
    letters = ""
    while index >= 0:
        index, letter = divmod(index, 26)
        letters, index = chr(ord("A") + letter) + letters, index - 1
    return letters


def _load_dta(frame: str, shape: str, columns: list[str], names: list[str]) -> list[str]:
    changed = [(old, new) for old, new in zip(columns, names, strict=True) if old != new]
    lines = [f"use {_FILE}, clear", shape]
    if changed:
        old, new = zip(*changed, strict=True)
        lines.append(f"rename ({' '.join(old)}) ({' '.join(new)})")
    every = f"foreach column in {' '.join(names)} {{"
    return [
        *lines,
        "generate long ceteris_row = _n",
        "* Files older than Stata 14's hold text in Latin-1, which is how Ceteris reads it.",
        f'local old = !inlist(substr(fileread({_FILE}), 1, 31), "{_UNICODE_DTA}118", "{_UNICODE_DTA}119")',
        "* Every number a double and every missing one alike. A filter needs to know which were single precision.",
        every,
        "    capture confirm numeric variable `column'",
        "    if _rc == 0 {",
        "        char `column'[ceteris_stored] `: type `column''",
        "        recast double `column'",
        "        replace `column' = . if missing(`column')",
        "    }",
        "    else if `old' {",
        "        replace `column' = ustrfrom(`column', \"latin1\", 1)",
        "    }",
        "}",
        "* Ceteris reads the codes of the whole file when two codes that a column uses share a label.",
        "local codes = 0",
        every,
        "    capture decode `column', generate(ceteris_text)",
        "    if _rc == 0 {",
        "        bysort ceteris_text (`column'): generate byte ceteris_same = `column' == `column'[1]",
        '        quietly count if ceteris_same == 0 & ceteris_text != ""',
        "        if r(N) > 0 {",
        "            local codes = 1",
        "        }",
        "        * Without a label, a code shows as itself; Ceteris reads an empty label as missing. Only whole",
        "        * numbers under 2^31 have labels.",
        "        quietly levelsof `column' if ceteris_text == \"\" & `column' == floor(`column') & "
        "abs(`column') < 2^31, local(bare)",
        "        foreach code of local bare {",
        "            local shown : label (`column') `code'",
        '            assert "`shown\'" != ""',
        "        }",
        "        drop ceteris_text ceteris_same",
        "    }",
        "}",
        "* Otherwise a labelled column is its labels, and a value without a label is its number as text.",
        "if `codes' == 0 {",
        f"    {every}",
        "        capture decode `column', generate(ceteris_text)",
        "        if _rc == 0 {",
        '            quietly count if ceteris_text != ""',
        "            if r(N) > 0 {",
        "                if `old' {",
        '                    replace ceteris_text = ustrfrom(ceteris_text, "latin1", 1)',
        "                }",
        '                generate double ceteris_value = `column\' if ceteris_text == ""',
        "                quietly count if missing(`column')",
        "                local whole = cond(r(N) == 0 & "
        'inlist("`: char `column\'[ceteris_stored]\'", "byte", "int", "long"), "", ".0")',
        "                drop `column'",
        "                rename ceteris_text `column'",
        "                ceteris_written `column' ceteris_value `whole'",
        "                drop ceteris_value",
        "            }",
        "            else {",
        "                drop ceteris_text",
        "            }",
        "        }",
        "    }",
        "}",
        "sort ceteris_row",
    ]


def _heading(number: int, run: dict[str, Any], position: int, thread: dict[str, Any]) -> list[str]:
    spec = run["spec"]
    title = f"Run {number}: {spec['outcome']} on {', '.join(spec['regressors'])}, {spec['se']} SEs"
    if spec["se"] == "cluster":
        title += f" by {spec['clusterBy']}"
    if run.get("note"):
        title += f" ({run['note']})"
    looked = f"Looked at {run['lookedAt']}." if run.get("lookedAt") else "Not looked at."
    return ["\n" + _note(title), _note(f"Estimand {position}: {thread['estimand']['text']}"), _note(looked)]


def _frame(data: _Data, clean: list[CleanBlock], terms: list[TermRecipe]) -> list[str]:
    lines = [
        "* Its data: the dataset through its Clean steps, then its built terms.",
        f"frame change {data.frame}",
        f"frame copy {data.frame} work, replace",
        "frame change work",
    ]
    for block in clean:
        if block["enabled"]:
            lines += _CLEAN[block["kind"]](data, block["params"])
    for recipe in terms:
        lines += _TERMS[recipe["kind"]](data, recipe)
    return lines


def _own(data: _Data, name: str, values: list[str | float]) -> str:
    """The Stata name of a column that a step compares with values from the project."""
    if data.kinds.get(name) == "date" and data.format in _TYPED and any(isinstance(value, str) for value in values):
        raise _CannotWrite(f"one of its steps compares {name} with a date, and Stata may hold its dates as numbers.")
    return data.names[name]


def _known(columns: list[str], *, compared: bool = False) -> str:
    return f"ceteris_known {' '.join(columns)}{', compared' if compared else ''}"


def _number_in(value: str) -> str | None:
    """The number the app takes a value for once Clean has left its text column numbers: None for other text."""
    number = float(BOOLS.get(value, pd.to_numeric(value, errors="coerce")))
    if math.isinf(number):
        return "maxdouble()" if number > 0 else "mindouble()"
    return None if math.isnan(number) else _number(number)


def _meant(data: _Data, x: str, value: str | float, place: int = 1) -> tuple[list[str], str]:
    """A value as a column holds it by now, with the lines that find it out: a value picked from text is a number when
    Mark as missing has left the column numbers."""
    if not isinstance(value, str):
        return [], _as_stored(data, x, value)
    if (number := _number_in(value)) is None:
        return [], _text(value)
    lines = [f"capture confirm string variable {x}"]
    if data.format in _TYPED:
        lines.append(f'assert _rc == 0 | (!{_is_date(x)} & "`: char {x}[ceteris_stored]\'" != "float")')
    lines.append(f'local value{place} = cond(_rc == 0, char(34) + {_text(value)} + char(34), "{number}")')
    return lines, f"`value{place}'"


def _is_date(x: str) -> str:
    return f'ustrregexm("`: format {x}\'", "{_DATE_FORMAT}")'


def _drop_missing(data: _Data, params: dict[str, Any]) -> list[str]:
    columns = [data.names[name] for name in params["columns"]]
    return [_known(columns), f"drop if missing({', '.join(columns)})"]


def _filter(data: _Data, params: dict[str, Any]) -> list[str]:
    op, value = params["op"], params["value"]
    x = _own(data, params["column"], [value])
    # The comparison is the one value from the project written as code, so it must be one of the engine's own.
    if op not in _OPS:
        raise EngineError("bad-request", f"A filter can't compare with {op!r}.")
    lines = [_known([x], compared=True)]
    date = iso_dates(value) if isinstance(value, str) else pd.NaT
    if not pd.isna(date):
        written = f"{date:%Y-%m-%d}"
        if op in ("==", "!="):
            lines.append(f"ceteris_dates {x}{'' if value == written else ', another'}")
        elif date != date.normalize():
            raise _CannotWrite(f"one of its steps puts {params['column']} in order around a time of day.")
        elif _number_in(value) is None:
            lines, value = [*lines, f"ceteris_dates {x}"], written
        else:
            lines.append(f"ceteris_dates {x}, another")
    before, compared = _meant(data, x, value)
    return [*lines, *before, f"keep if {x} {op} {compared} & !missing({x})"]


def _as_stored(data: _Data, x: str, value: float) -> str:
    """A number as the app compares it with a loaded column: in single precision when a .dta file stores the column so,
    where 0.1 is another number."""
    number = _number(value)
    if data.format != "dta" or (float(value).is_integer() and abs(value) <= _SINGLE_WHOLE):
        return number
    return f'cond("`: char {x}[ceteris_stored]\'" == "float", float({number}), {number})'


def _mark_missing(data: _Data, params: dict[str, Any]) -> list[str]:
    values = params["values"]
    # A text column holds no number, and in a number column only an infinity or a long whole number travels as text.
    texts = [_text(value) for value in values if isinstance(value, str)]
    lines = []
    for name in params["columns"]:
        x = _own(data, name, values)
        numbers = [_as_stored(data, x, value) for value in values if not isinstance(value, str)]
        numbers += [_INFINITIES[value] for value in values if value in _INFINITIES]
        numbers += [_as_stored(data, x, int(v)) for v in values if isinstance(v, str) and _long(v)]
        numeric = _marked(x, ".", numbers)
        if data.format in _TYPED:
            numeric.insert(0, f"assert !{_is_date(x)}")
        lines += [
            _known([x], compared=True),
            f"capture confirm string variable {x}",
            "if _rc == 0 {",
            *(f"    {line}" for line in _marked(x, '""', texts)),
            f"    ceteris_booleans {x}",
            f"    ceteris_numbers {x}, marked",
            "}",
            *(["else {", *(f"    {line}" for line in numeric), "}"] if numeric else []),
        ]
    return lines


def _long(value: str) -> bool:
    return LONG_WHOLE.fullmatch(value) is not None and abs(int(value)) > EXACT


def _marked(x: str, missing: str, values: list[str]) -> list[str]:
    return [f"replace {x} = {missing} if {x} == {value} & !missing({x})" for value in values]


def _drop_duplicates(data: _Data, _: dict[str, Any]) -> list[str]:
    columns = [data.names[name] for name in data.kinds]
    return [
        "* The row's number would make every row unique, so it is left out.",
        _known(columns),
        f"duplicates drop {' '.join(columns)}, force",
        "sort ceteris_row",
    ]


def _rename(data: _Data, params: dict[str, Any]) -> list[str]:
    old, new = params["from"], params["to"]
    data.kinds = {new if name == old else name: kind for name, kind in data.kinds.items()}
    return [f"rename {data.names[old]} {data.names[new]}"]


def _read_number(data: _Data, params: dict[str, Any]) -> list[str]:
    raise _CannotWrite("one of its steps reads text as numbers.")


_CLEAN = {
    "readNumber": _read_number,
    "dropMissing": _drop_missing,
    "filter": _filter,
    "markMissing": _mark_missing,
    "dropDuplicates": _drop_duplicates,
    "rename": _rename,
}


def _log(data: _Data, recipe: TermRecipe) -> list[str]:
    x = data.names[recipe["inputs"][0]]
    return [f"ceteris_finite {x}", f"generate double {data.names[recipe['name']]} = ln({x}) if {x} > 0 & !missing({x})"]


def _power(data: _Data, recipe: TermRecipe) -> list[str]:
    x, power = data.names[recipe["inputs"][0]], _number(recipe["params"]["power"])
    return [f"ceteris_finite {x}", f"generate double {data.names[recipe['name']]} = {x}^{power}"]


def _interaction(data: _Data, recipe: TermRecipe) -> list[str]:
    first, second = (data.names[name] for name in recipe["inputs"])
    made = f"generate double {data.names[recipe['name']]} = {first} * {second}"
    return [f"ceteris_finite {first} {second}", made]


def _rescale(data: _Data, recipe: TermRecipe) -> list[str]:
    x, factor = data.names[recipe["inputs"][0]], _number(recipe["params"]["factor"])
    return [f"ceteris_finite {x}", f"generate double {data.names[recipe['name']]} = {x} * {factor}"]


def _dummies(data: _Data, recipe: TermRecipe) -> list[str]:
    inputs, base, dummies = recipe["inputs"], recipe["params"]["base"], recipe["params"]["dummies"]
    groups = zip(*(dummy["values"] for dummy in dummies), strict=True)
    columns = [_own(data, name, list(values)) for name, values in zip(inputs, groups, strict=True)]
    lines = [_note(f"Dummies from {', '.join(inputs)}; the base group, left out, is {', '.join(map(str, base))}.")]
    lines.append(_known(columns, compared=True))
    for dummy in dummies:
        hits = []
        for place, (x, value) in enumerate(zip(columns, dummy["values"], strict=True), 1):
            before, compared = _meant(data, x, value, place)
            lines += before
            hits.append(f"{x} == {compared}")
        lines.append(
            f"generate double {data.names[dummy['name']]} = ({' & '.join(hits)}) if !missing({', '.join(columns)})"
        )
    return lines


_TERMS = {"log": _log, "power": _power, "interaction": _interaction, "dummies": _dummies, "rescale": _rescale}


def _run(run: dict[str, Any], names: dict[str, str], small_sample: bool) -> list[str]:
    spec = run["spec"]
    model = " ".join(names[name] for name in [spec["outcome"], *spec["regressors"]])
    lines, kept = [], ""
    # Positions count from 0 and the app shows rows from 1.
    excluded = [str(int(row) + 1) for row in spec.get("excludeRows") or []]
    if excluded:
        kept = " if ceteris_kept == 1"
        lines += ["* Without some rows, by their number in the loaded file.", "generate byte ceteris_kept = 1"]
        for start in range(0, len(excluded), _ROWS_IN_A_LINE):
            rows = ", ".join(excluded[start : start + _ROWS_IN_A_LINE])
            lines.append(f"replace ceteris_kept = 0 if inlist(ceteris_row, {rows})")
    vce = f", vce(cluster {names[spec['clusterBy']]})" if spec["se"] == "cluster" else _VCE[spec["se"]]
    hc0 = spec["se"] == "HC0"
    lines.append(_known([*model.split(), *([names[spec["clusterBy"]]] if spec["se"] == "cluster" else [])]))
    lines += [f"{'quietly ' if hc0 else ''}regress {model}{kept}{vce}", "ceteris_complete"]
    if hc0:
        lines.append("ceteris_hc0")
    if any(test["kind"] in {"breuschPagan", "white"} for test in run["tests"]):
        lines.append("estimates store ceteris_model")
    for test in run["tests"]:
        lines += _DIAGNOSTICS[test["kind"]](model) if test["kind"] in _DIAGNOSTICS else _hypothesis(test, spec, names)
    if small_sample and spec["se"] not in {"cluster", "HC3"}:
        lines += [
            "* A model of this estimand has under 250 observations, so Ceteris's conclusions follow HC3.",
            f"regress {model}{kept}, vce(hc3)",
        ]
        for test in run["tests"]:
            lines += [] if test["kind"] in _DIAGNOSTICS else _hypothesis(test, spec, names)
    if excluded:
        lines.append("drop ceteris_kept")
    return lines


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


_DIAGNOSTICS = {"reset": _reset, "breuschPagan": _breusch_pagan, "white": _white, "jarqueBera": _normality}


def _hypothesis(test: dict[str, Any], spec: dict[str, Any], names: dict[str, str]) -> list[str]:
    if test["kind"] == "linear":
        return _linear(test, names)
    if test["kind"] == "restrictions":
        parts = [f"({_sum(r['combination'], names)} = {_number(r['value'])})" for r in test["restrictions"]]
        title, tested = "Several restrictions together.", " ".join(parts)
    elif test["kind"] == "joint":
        title = "Are these coefficients all zero?"
        tested = " ".join(_coefficient(term, names) for term in test["terms"])
    else:
        smaller = test["against"]["spec"]["regressors"]
        title = "The terms this run adds to a smaller one, on this run's rows."
        tested = " ".join(names[term] for term in spec["regressors"] if term not in smaller)
    return [
        f"* {title}",
        f"test {tested}",
        'if r(drop) == 1 display as error "Stata dropped a restriction, so Ceteris gives no F for this test."',
    ]


def _coefficient(term: str, names: dict[str, str]) -> str:
    """The intercept is const in the app, whose models can't hold a column called that."""
    return "_cons" if term == "const" else names[term]


def _sum(combination: list[dict[str, Any]], names: dict[str, str]) -> str:
    parts = [f"{_number(part['weight'])}*_b[{_coefficient(part['term'], names)}]" for part in combination]
    return " + ".join(parts).replace("+ -", "- ")


def _linear(test: dict[str, Any], names: dict[str, str]) -> list[str]:
    t = f"(r(estimate) - ({_number(test['value'])})) / r(se)"
    lines = [
        f"* Does this sum of coefficients equal {_number(test['value'])}?",
        f"lincom {_sum(test['combination'], names)}",
        f'display "t = " ({t}) ", p = " (2 * ttail(r(df), abs({t})))',
    ]
    if direction := test.get("direction"):
        tail = "ttail" if direction == "+" else "t"
        lines.append(f'display "one-sided p, expecting {"+" if direction == "+" else "-"}: " ({tail}(r(df), {t}))')
    return lines
