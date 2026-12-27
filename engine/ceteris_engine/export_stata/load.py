"""A dataset in the do-file: its names in Stata, and the lines that load its file as the app reads it."""

import re
from dataclasses import dataclass
from typing import Any

from ..clean import LONG_WHOLE
from ..described import Run, stored_name
from ..io import EXACT
from ..terms import built_columns
from .syntax import bare, file_name, filled, literal, note, numeral

NUMBER_KINDS = {"numeric", "log", "binary"}
# The formats that give each cell or column a type, where Stata's dates are numbers.
TYPED = {"xlsx", "xls", "dta"}
_RESERVED = {"_all", "_b", "byte", "_coef", "_cons", "double", "float", "if", "in", "int", "long", "_n", "_N", "_pi"}
_RESERVED |= {"_pred", "_rc", "_se", "_skip", "strL", "using", "with", "_r_b", "_r_ci", "_r_cri", "_r_crlb", "_r_crub"}
_RESERVED |= {"_r_df", "_r_lb", "_r_p", "_r_se", "_r_ub", "_r_z"}
_RESERVED |= {f"_est_ceteris_{name}" for name in ("model", "xtreg", "random", "fixed", "full")}
_NAME_LENGTH = 32
# An Excel cell that holds a number, as load_excel.do has it written: 17 digits hold any double, and no text looks so.
NUMBER_CELL = "^ *-?[0-9][.][0-9]{16}e[+-][0-9]+ *$"
DATE_FORMAT = "^%-?[td]"
# macval keeps a $ or a quote in the file's name from being read as a macro.
_FILE = "`\"`macval(file)'\"'"
_ERRORS = ", ".join(f'"{e}"' for e in ["#N/A", "#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NUM!", "#NULL!"])
# Stata's names for the encodings the app reads a CSV file in.
_ENCODINGS = {"utf-8-sig": "UTF-8", "utf-16": "UTF-16", "cp1252": "windows-1252"}
# The infinities as the app sends them, and what stands for them in Stata.
INFINITIES = {"inf": "maxdouble()", "-inf": "mindouble()"}


@dataclass
class Data:
    """A dataset in the do-file. names: every column's and term's name in the app to its name in Stata; kinds: the
    loaded columns' types, by their names as the pipeline has them so far."""

    frame: str
    format: str
    names: dict[str, str]
    kinds: dict[str, str]


def model_variables(spec: dict[str, Any]) -> list[str]:
    return [spec["outcome"], *spec["regressors"], *spec["estimator"].get("instruments", [])]


def long_numbers(run: Run, described: list[Run]) -> list[str]:
    """The loaded columns of a run's model that a CSV file may hold as text for their long whole numbers, less those a
    model on the same frame groups by, which must stay text."""
    if run.meta["format"] in TYPED:
        return []
    groups = set()
    for same in described:
        if run.frame[1:] == same.frame[1:]:
            groups |= {same.spec.get("clusterBy"), same.spec["estimator"].get("unit")}
            groups |= {test.get("time") for test in same.tests}
    built = built_columns(run.terms)
    return [name for name in model_variables(run.spec) if name not in groups and name not in built]


def stata_names(described: list[Run], meta: dict[str, Any]) -> dict[str, str]:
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
    return f'"data/" + {literal(meta["hash"])} + "/" + {file_name(stored_name(meta))}'


def loaded_as(described: list[Run], meta: dict[str, Any]) -> tuple[set[str], set[str]]:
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
                text = any(isinstance(v, str) and v not in INFINITIES and not is_long(v) for v in params["values"])
                marked |= {loaded[name] for name in params["columns"] if text}
            if block["enabled"] and block["kind"] == "readNumber":
                marked |= {loaded[name] for name in params["columns"]}
        used = model_variables(run.spec)
        for recipe in run.terms:
            used += recipe["inputs"] if recipe["kind"] != "dummies" else []
        numbers |= {loaded[name] for name in used if name in loaded}
    return marked, numbers


def is_long(value: str) -> bool:
    return LONG_WHOLE.fullmatch(value) is not None and abs(int(value)) > EXACT


def load_lines(meta: dict[str, Any], data: Data, numbers: set[str]) -> list[str]:
    columns = [column["name"] for column in meta["columns"]]
    names = [data.names[name] for name in columns]
    lines = ["\n" + note(f"Dataset {data.frame.removeprefix('dataset_')}: {meta['name']}")]
    lines += [note(f"{app} is called {stata} here.") for app, stata in data.names.items() if app != stata]
    lines += [f"frame create {data.frame}", f"frame change {data.frame}", f"local file = {_path(meta)}"]
    match data.format:
        case "xlsx" | "xls":
            kinds = {data.names[x]: kind for x, kind in data.kinds.items()}
            return [*lines, _load_excel(data.frame, meta, kinds, {data.names[x] for x in numbers})]
        case "dta":
            return [*lines, _load_dta(meta, columns, names)]
    return lines + _load_csv(data.frame, meta, names)


def _size(meta: dict[str, Any]) -> str:
    """The rows and columns the app read, for ceteris_counts, which stops the file when Stata read others."""
    return f"{numeral(meta['rows'])} {len(meta['columns'])}"


def _load_csv(frame: str, meta: dict[str, Any], names: list[str]) -> list[str]:
    reading, count, rows = meta["reading"], len(names), numeral(meta["rows"])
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
    lines += [f"ceteris_spare {count + 1}", f"ceteris_counts {_size(meta)}"]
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
        f"drop if _n > _N - {numeral(meta['rows'])}",
        'replace v1 = subinstr(v1, uchar(65279), "", .)',
        *(f"ceteris_above v{i} {literal(name)}" for i, name in enumerate(found, 1)),
        "* More rows than Ceteris counts here would be the data's, pushed up by a blank line under them.",
        f"assert _N < {numeral(meta['reading']['firstRow'])}",
        f"frame change {frame}",
        "frame drop ceteris_titles",
    ]


def _load_excel(frame: str, meta: dict[str, Any], kinds: dict[str, str], used: set[str]) -> str:
    """used: the columns some run uses as numbers."""
    numbers = [name for name in kinds if kinds[name] in NUMBER_KINDS]
    return filled(
        "load_excel.do",
        file=_FILE,
        frame=frame,
        first=f"A{numeral(meta['reading']['firstRow'])}",
        size=_size(meta),
        letters=" ".join(map(_letters, range(len(kinds)))),
        names=" ".join(kinds),
        numbers=" ".join(numbers),
        unused=" ".join(name for name in numbers if name not in used),
        others=" ".join(name for name in kinds if name not in numbers),
        errors=_ERRORS,
        date_format=DATE_FORMAT,
        number_cell=NUMBER_CELL,
    ).removesuffix("\n")


def _letters(index: int) -> str:
    """The Excel column's letters, which Stata names it by: 0 is A, 26 is AA."""
    letters = ""
    while index >= 0:
        index, letter = divmod(index, 26)
        letters, index = chr(ord("A") + letter) + letters, index - 1
    return letters


def _load_dta(meta: dict[str, Any], columns: list[str], names: list[str]) -> str:
    changed = [(old, new) for old, new in zip(columns, names, strict=True) if old != new]
    return filled(
        "load_dta.do",
        file=_FILE,
        size=_size(meta),
        names=" ".join(names),
        changed=" ".join(bare(old) for old, _ in changed),
        renamed=" ".join(new for _, new in changed),
    ).removesuffix("\n")
