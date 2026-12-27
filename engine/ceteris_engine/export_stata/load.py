"""A dataset in the do-file: its names in Stata, and the lines that load its file as the app reads it."""

import re
from dataclasses import dataclass
from typing import Any

from ..clean import LONG_WHOLE
from ..described import Run, stored_name
from ..io import EXACT
from ..terms import built_columns
from .syntax import _note, _number, _text

_NUMBER_KINDS = {"numeric", "log", "binary"}
# The formats that give each cell or column a type, where Stata's dates are numbers.
_TYPED = {"xlsx", "xls", "dta"}
_RESERVED = {"_all", "_b", "byte", "_coef", "_cons", "double", "float", "if", "in", "int", "long", "_n", "_N", "_pi"}
_RESERVED |= {"_pred", "_rc", "_se", "_skip", "strL", "using", "with", "_r_b", "_r_ci", "_r_cri", "_r_crlb", "_r_crub"}
_RESERVED |= {"_r_df", "_r_lb", "_r_p", "_r_se", "_r_ub", "_r_z"}
_RESERVED |= {f"_est_ceteris_{name}" for name in ("model", "xtreg", "random", "fixed", "full")}
_NAME_LENGTH = 32
# An Excel cell that holds a number, as the load has Stata write it: 17 digits hold any double, and no text looks so.
_CELL = "%24.16e"
_NUMBER_CELL = "^ *-?[0-9][.][0-9]{16}e[+-][0-9]+ *$"
_DATE_FORMAT = "^%-?[td]"
# macval keeps a $ or a quote in the file's name from being read as a macro.
_FILE = "`\"`macval(file)'\"'"
# How a .dta file whose text is UTF-8 starts, before its version.
_UNICODE_DTA = "<stata_dta><header><release>"
_ERRORS = ", ".join(f'"{e}"' for e in ["#N/A", "#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NUM!", "#NULL!"])
# Stata's names for the encodings the app reads a CSV file in.
_ENCODINGS = {"utf-8-sig": "UTF-8", "utf-16": "UTF-16", "cp1252": "windows-1252"}
# The infinities as the app sends them, and what stands for them in Stata.
_INFINITIES = {"inf": "maxdouble()", "-inf": "mindouble()"}


@dataclass
class _Data:
    """A dataset in the do-file. names: every column's and term's name in the app to its name in Stata; kinds: the
    loaded columns' types, by their names as the pipeline has them so far."""

    frame: str
    format: str
    names: dict[str, str]
    kinds: dict[str, str]


def _variables(spec: dict[str, Any]) -> list[str]:
    return [spec["outcome"], *spec["regressors"], *spec["estimator"].get("instruments", [])]


def _long_numbers(run: Run, described: list[Run]) -> list[str]:
    """The loaded columns of a run's model that a CSV file may hold as text for their long whole numbers, less those a
    model on the same frame groups by, which must stay text."""
    if run.meta["format"] in _TYPED:
        return []
    groups = set()
    for same in described:
        if run.frame[1:] == same.frame[1:]:
            groups |= {same.spec.get("clusterBy"), same.spec["estimator"].get("unit")}
            groups |= {test.get("time") for test in same.tests}
    built = built_columns(run.terms)
    return [name for name in _variables(run.spec) if name not in groups and name not in built]


def _names(described: list[Run], meta: dict[str, Any]) -> dict[str, str]:
    """Every name the dataset's columns and terms have in any run, to its own name in Stata: itself when Stata takes
    it. One map for all the dataset's runs, so a column keeps one name through the file."""
    names = [column["name"] for column in meta["columns"]]
    for run in described:
        if run.meta["hash"] == meta["hash"]:
            names += [block["params"]["to"] for block in run.clean if block["enabled"] and block["kind"] == "rename"]
            names += built_columns(run.terms)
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
    return f'"data/" + {_text(meta["hash"])} + "/" + {_text(stored_name(meta))}'


def _uses(described: list[Run], meta: dict[str, Any]) -> tuple[set[str], set[str]]:
    """Columns by their loaded names, whatever type each was given since: those that may have loaded as text, since a
    step marks text missing in them or reads them as numbers, and those that loaded as numbers, since a run uses them
    so."""
    marked, numbers = set(), set()
    for run in described:
        if run.meta["hash"] != meta["hash"]:
            continue
        loaded = {column["name"]: column["name"] for column in meta["columns"]}
        for block in run.clean:
            params = block["params"]
            if block["enabled"] and block["kind"] == "rename":
                loaded[params["to"]] = loaded.pop(params["from"])
            if block["enabled"] and block["kind"] == "filter" and not isinstance(params["value"], str):
                numbers.add(loaded[params["column"]])
            if block["enabled"] and block["kind"] == "markMissing":
                # An infinity and a long whole number are text only on their way here.
                text = any(isinstance(v, str) and v not in _INFINITIES and not _long(v) for v in params["values"])
                marked |= {loaded[name] for name in params["columns"] if text}
            if block["enabled"] and block["kind"] == "readNumber":
                marked |= {loaded[name] for name in params["columns"]}
        used = _variables(run.spec)
        for recipe in run.terms:
            used += recipe["inputs"] if recipe["kind"] != "dummies" else []
        numbers |= {loaded[name] for name in used if name in loaded}
    return marked, numbers


def _long(value: str) -> bool:
    return LONG_WHOLE.fullmatch(value) is not None and abs(int(value)) > EXACT


def _load(meta: dict[str, Any], data: _Data, numbers: set[str]) -> list[str]:
    columns = [column["name"] for column in meta["columns"]]
    names = [data.names[name] for name in columns]
    lines = ["\n" + _note(f"Dataset {data.frame.removeprefix('dataset_')}: {meta['name']}")]
    lines += [_note(f"{app} is called {stata} here.") for app, stata in data.names.items() if app != stata]
    lines += [f"frame create {data.frame}", f"frame change {data.frame}", f"local file = {_path(meta)}"]
    match data.format:
        case "xlsx" | "xls":
            kinds = {data.names[x]: kind for x, kind in data.kinds.items()}
            first = f"A{_number(meta['reading']['firstRow'])}"
            return lines + _load_excel(data.frame, first, _shape(meta), kinds, {data.names[x] for x in numbers})
        case "dta":
            return lines + _load_dta(data.frame, _shape(meta), columns, names)
    return lines + _load_csv(data.frame, meta, names)


def _shape(meta: dict[str, Any]) -> str:
    """Stops the file when Stata read other rows or columns than the app did."""
    return f"ceteris_counts {_number(meta['rows'])} {len(meta['columns'])}"


def _load_csv(frame: str, meta: dict[str, Any], names: list[str]) -> list[str]:
    reading, count, rows = meta["reading"], len(names), _number(meta["rows"])
    separator = reading["csv"]["separator"].replace("\t", "\\t")
    encoding = _ENCODINGS[reading["csv"]["encoding"]]
    options = (
        f'delimiters("{separator}") varnames(nonames) stringcols(_all) bindquotes(strict) maxquotedrows(unlimited)'
    )
    lines = [
        "* Split and decoded as Ceteris did it, with every cell as text.",
        f'import delimited using {_FILE}, {options} encoding("{encoding}") clear',
    ]
    titled = reading["firstRow"] != 2
    if titled:
        # Stata's help doesn't say whether a line of blanks is one of the empty lines it skips.
        lines += [
            "* The data are the file's last rows.",
            f"frame copy {frame} ceteris_titles, replace",
            f"drop if _n <= _N - {rows}",
        ]
    else:
        lines += ["* The first row holds the column names.", "drop in 1"]
    lines += [f"ceteris_spare {count + 1}", _shape(meta)]
    if titled:
        lines += _named_above(frame, meta)
    text = f"fileread({_FILE})"
    if encoding != "UTF-8":
        text = f'ustrfrom({text}, "{encoding}", 1)'
    # A quoted value, between separators or line ends. FEFF is a byte-order mark.
    quoted = rf"""(?<![^{separator}\r\n\uFEFF])"[^"]*+(?:""[^"]*+)*+"(?![^{separator}\r\n])"""
    return [
        *lines,
        "* Stata may take a quotation mark inside a value for the start of a quoted one, and shift the row.",
        f'scalar ceteris_rest = ustrregexra({text}, `"{quoted}"\', "")',
        'assert ceteris_rest != "" & strpos(ceteris_rest, char(34)) == 0',
        "scalar drop ceteris_rest",
        f"rename ({' '.join(f'v{i}' for i in range(1, count + 1))}) ({' '.join(names)})",
        "ceteris_booleans _all, csv",
        "ceteris_numbers _all, csv",
        "generate long ceteris_row = _n",
    ]


def _named_above(frame: str, meta: dict[str, Any]) -> list[str]:
    """Stops the file when the rows above its data don't give every column the name the app read."""
    written = {change["column"]: change["was"] for change in meta["reading"]["renamed"]}
    found = [written.get(column["name"], column["name"]).replace('"', "").strip() for column in meta["columns"]]
    return [
        "* A column's name is the nearest filled cell above its data. Stata may keep a byte-order mark.",
        "frame change ceteris_titles",
        f"drop if _n > _N - {_number(meta['rows'])}",
        'replace v1 = subinstr(v1, uchar(65279), "", .)',
        *(f"ceteris_above v{i} {_text(name)}" for i, name in enumerate(found, 1)),
        "* More rows than Ceteris counts here would be the data's, pushed up by a blank line under them.",
        f"assert _N < {_number(meta['reading']['firstRow'])}",
        f"frame change {frame}",
        "frame drop ceteris_titles",
    ]


def _load_excel(frame: str, first: str, shape: str, kinds: dict[str, str], used: set[str]) -> list[str]:
    """used: the columns some run uses as numbers."""
    names = list(kinds)
    numbers = [name for name in names if kinds[name] in _NUMBER_KINDS]
    others = [name for name in names if name not in numbers]
    renamed = f"rename ({' '.join(map(_letters, range(len(names))))}) ({' '.join(names)})"
    lines = [
        "* Read twice: as typed, which tells the dates, and as text, which tells the number 5 from the text 5.",
        f"import excel using {_FILE}, cellrange({first}) clear",
        shape,
        renamed,
        "generate long ceteris_row = _n",
        f"frame copy {frame} ceteris_typed, replace",
        f'import excel using {_FILE}, cellrange({first}) allstring("{_CELL}") clear',
        shape,
        renamed,
        "generate long ceteris_row = _n",
        "frlink 1:1 ceteris_row, frame(ceteris_typed)",
    ]
    if retyped := [name for name in numbers if name not in used]:
        lines += [
            "* No run uses these as numbers, so an error value in one may be the same text, typed in, in Ceteris.",
            'local doubted ""',
            f"foreach column in {' '.join(retyped)} {{",
            f"    quietly count if inlist(`column', {_ERRORS})",
            "    if r(N) > 0 {",
            "        local doubted \"`doubted' `column'\"",
            "    }",
            "}",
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
    if retyped:
        lines += ["foreach column of local doubted {", "    char `column'[ceteris_unsure] any", "}"]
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
