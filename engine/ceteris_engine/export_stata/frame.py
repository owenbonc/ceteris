"""A run's data in the do-file: its dataset through its Clean steps, then its built terms."""

import math
import re
from typing import Any

import pandas as pd

from .. import EngineError
from ..clean import _OPS
from ..contracts import CleanBlock, TermRecipe
from ..io import BOOLS, SIGNS, iso_dates
from .load import DATE_FORMAT, INFINITIES, TYPED, Data, is_long
from .syntax import CannotWrite, literal, note, numeral

# Up to here single precision holds every whole number.
_SINGLE_WHOLE = 2**24
# How Read as number's marks and separators are written in a regular expression.
_MARKS = {".": "[.]", ",": ","}
_GROUPS = _MARKS | {" ": "[ \\u00a0\\u2009\\u202f]", "'": "['\\u2019]"}
# The characters of a number, of true and of false.
_PLAIN = re.compile(r"[0-9A-Za-z.+\t -]*")


def frame_lines(data: Data, clean: list[CleanBlock], terms: list[TermRecipe]) -> list[str]:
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


def _own(data: Data, name: str, values: list[str | float]) -> str:
    """The Stata name of a column that a step compares with values from the project."""
    if data.kinds.get(name) == "date" and data.format in TYPED and any(isinstance(value, str) for value in values):
        raise CannotWrite(f"one of its steps compares {name} with a date, and Stata may hold its dates as numbers.")
    return data.names[name]


def known_line(columns: list[str], *, compared: bool = False) -> str:
    return f"ceteris_known {' '.join(columns)}{', compared' if compared else ''}"


def _number_in(value: str) -> str | None:
    """The number the app takes a value for once Clean has left its text column numbers: None for other text."""
    number = float(BOOLS.get(value, pd.to_numeric(value, errors="coerce")))
    if math.isinf(number):
        return "maxdouble()" if number > 0 else "mindouble()"
    return None if math.isnan(number) else numeral(number)


def _meant(data: Data, x: str, value: str | float, place: int = 1) -> tuple[list[str], str]:
    """A value as a column holds it by now, with the lines that find it out: a value picked from text is a number when
    Mark as missing has left the column numbers."""
    if not isinstance(value, str):
        return [], _as_stored(data, x, value)
    number = _number_in(value)
    # The macro below puts the text itself in a line, and pandas reads a number in text that goes on after a NUL.
    if number is None or not _PLAIN.fullmatch(value):
        return [], literal(value)
    lines = [f"capture confirm string variable {x}"]
    if data.format in TYPED:
        lines.append(f'assert _rc == 0 | (!{_is_date(x)} & "`: char {x}[ceteris_stored]\'" != "float")')
    lines.append(f'local value{place} = cond(_rc == 0, char(34) + {literal(value)} + char(34), "{number}")')
    return lines, f"`value{place}'"


def _is_date(x: str) -> str:
    return f'ustrregexm("`: format {x}\'", "{DATE_FORMAT}")'


def _drop_missing(data: Data, params: dict[str, Any]) -> list[str]:
    columns = [data.names[name] for name in params["columns"]]
    return [known_line(columns), f"drop if missing({', '.join(columns)})"]


def _filter(data: Data, params: dict[str, Any]) -> list[str]:
    op, value = params["op"], params["value"]
    x = _own(data, params["column"], [value])
    # The comparison is the one value from the project written as code, so it must be one of the engine's own.
    if op not in _OPS:
        raise EngineError("bad-request", f"A filter can't compare with {op!r}.")
    lines = [known_line([x], compared=True)]
    date = _date(value)
    if not pd.isna(date):
        if op not in ("==", "!=") and date != date.normalize():
            raise CannotWrite(f"one of its steps puts {params['column']} in order around a time of day.")
        lines.append(f"ceteris_dates {x}{'' if _as_day(value) else ', another'}")
    before, compared = _meant(data, x, value)
    return [*lines, *before, f"keep if {x} {op} {_in_form(value, compared)} & !missing({x})"]


def _date(value: str | float) -> pd.Timestamp:
    """A value as the date the app takes it for beside a column of dates; NaT for what isn't one."""
    return iso_dates(value) if isinstance(value, str) else pd.NaT


def _as_day(value: str | float) -> bool:
    """Whether a value is a date that the forms ceteris_dates tells apart can write."""
    date = _date(value)
    return not pd.isna(date) and date == date.normalize() and _number_in(value) is None


def _in_form(value: str | float, compared: str, form: str = "ceteris_form") -> str:
    """compared, a value as code, or its date as the column writes dates, by the scalar form that ceteris_dates left."""
    if not _as_day(value):
        return compared
    date = _date(value)
    forms = {1: f"{date:%Y-%m-%d}", 2: f"{date:%Y-%m}" if date.day == 1 else f"{date:%Y-%m-%d}"}
    for number, written in forms.items():
        if written != value:
            compared = f"cond({form} == {number}, {literal(written)}, {compared})"
    return compared


def _as_stored(data: Data, x: str, value: float) -> str:
    """A number as the app compares it with a loaded column: in single precision when a .dta file stores the column so,
    where 0.1 is another number."""
    number = numeral(value)
    if data.format != "dta" or (float(value).is_integer() and abs(value) <= _SINGLE_WHOLE):
        return number
    return f'cond("`: char {x}[ceteris_stored]\'" == "float", float({number}), {number})'


def _mark_missing(data: Data, params: dict[str, Any]) -> list[str]:
    values = params["values"]
    # A text column holds no number, and in a number column only an infinity or a long whole number travels as text.
    texts = [literal(value) for value in values if isinstance(value, str)]
    lines = []
    for name in params["columns"]:
        x = _own(data, name, values)
        numbers = [_as_stored(data, x, value) for value in values if not isinstance(value, str)]
        numbers += [INFINITIES[value] for value in values if value in INFINITIES]
        numbers += [_as_stored(data, x, int(v)) for v in values if isinstance(v, str) and is_long(v)]
        numeric = _marked(x, ".", numbers)
        if data.format in TYPED:
            numeric.insert(0, f"assert !{_is_date(x)}")
        lines += [
            known_line([x], compared=True),
            f"capture confirm string variable {x}",
            "if _rc == 0 {",
            *(f"    {line}" for line in _marked(x, '""', texts)),
            f"    ceteris_booleans {x}",
            f"    ceteris_numbers {x}, marked",
            "}",
            *(["else {", *(f"    {line}" for line in numeric), "}"] if numeric else []),
        ]
    return lines


def _marked(x: str, missing: str, values: list[str]) -> list[str]:
    return [f"replace {x} = {missing} if {x} == {value} & !missing({x})" for value in values]


def _drop_duplicates(data: Data, _: dict[str, Any]) -> list[str]:
    columns = [data.names[name] for name in data.kinds]
    return [
        "* The row's number would make every row unique, so it is left out.",
        known_line(columns),
        f"duplicates drop {' '.join(columns)}, force",
        "sort ceteris_row",
    ]


def _rename(data: Data, params: dict[str, Any]) -> list[str]:
    old, new = params["from"], params["to"]
    data.kinds = {new if name == old else name: kind for name, kind in data.kinds.items()}
    return [f"rename {data.names[old]} {data.names[new]}"]


def _read_number(data: Data, params: dict[str, Any]) -> list[str]:
    decimal, thousands = params["decimal"], params["thousands"]
    if decimal not in _MARKS or thousands not in {None, *_GROUPS} or thousands == decimal:
        raise EngineError("bad-request", f"Numbers can't be written with {decimal!r} and {thousands!r}.")
    mark, columns = _MARKS[decimal], [data.names[name] for name in params["columns"]]
    whole = f"[0-9]{{1,3}}(?:{_GROUPS[thousands]}[0-9]{{3}})+|[0-9]+" if thousands else "[0-9]+"
    sign = r"[+\u2212-]?"
    signs = "".join(c if c == "-" else f"\\u{ord(c):04x}" for c in SIGNS)
    money = rf"[{signs}]?\s*" if params["currency"] else ""
    percent = r"%?\s*" if params["percent"] else ""
    number = rf"(?:(?:{whole})(?:{mark}[0-9]*)?|{mark}[0-9]+)"
    written = rf"^\s*{sign}\s*{money}{sign}\s*{number}\s*{money}{percent}\z"
    return [
        "* Text read as numbers, in the one way of writing them that Ceteris was told and found in every value.",
        known_line(columns),
        f"foreach column in {' '.join(columns)} {{",
        "    capture confirm string variable `column'",
        "    if _rc == 0 {",
        f'        assert `column\' == "" | ustrregexm(`column\', "{written}")',
        "        * What is left is the digits, the decimal mark and a minus sign.",
        f'        replace `column\' = ustrregexra(`column\', "[^0-9{decimal}\\u2212-]", "")',
        '        replace `column\' = ustrregexra(`column\', "\\u2212", "-")',
        *(['        replace `column\' = subinstr(`column\', ",", ".", .)'] if decimal == "," else []),
        '        replace `column\' = ustrregexra(`column\', "(?<![0-9.])0+(?=[0-9])", "")',
        "        ceteris_numbers `column', csv",
        "    }",
        "}",
    ]


_CLEAN = {
    "readNumber": _read_number,
    "dropMissing": _drop_missing,
    "filter": _filter,
    "markMissing": _mark_missing,
    "dropDuplicates": _drop_duplicates,
    "rename": _rename,
}


def _log(data: Data, recipe: TermRecipe) -> list[str]:
    x = data.names[recipe["inputs"][0]]
    return [f"ceteris_finite {x}", f"generate double {data.names[recipe['name']]} = ln({x}) if {x} > 0 & !missing({x})"]


def _power(data: Data, recipe: TermRecipe) -> list[str]:
    x, power = data.names[recipe["inputs"][0]], numeral(recipe["params"]["power"])
    return [f"ceteris_finite {x}", f"generate double {data.names[recipe['name']]} = {x}^{power}"]


def _interaction(data: Data, recipe: TermRecipe) -> list[str]:
    first, second = (data.names[name] for name in recipe["inputs"])
    made = f"generate double {data.names[recipe['name']]} = {first} * {second}"
    return [f"ceteris_finite {first} {second}", made]


def _rescale(data: Data, recipe: TermRecipe) -> list[str]:
    x, factor = data.names[recipe["inputs"][0]], numeral(recipe["params"]["factor"])
    return [f"ceteris_finite {x}", f"generate double {data.names[recipe['name']]} = {x} * {factor}"]


def _dummies(data: Data, recipe: TermRecipe) -> list[str]:
    inputs, base, dummies = recipe["inputs"], recipe["params"]["base"], recipe["params"]["dummies"]
    groups = zip(*(dummy["values"] for dummy in dummies), strict=True)
    columns = [_own(data, name, list(values)) for name, values in zip(inputs, groups, strict=True)]
    lines = [note(f"Dummies from {', '.join(inputs)}; the base group, left out, is {', '.join(map(str, base))}.")]
    lines.append(known_line(columns, compared=True))
    for place, x in enumerate(columns, 1):
        dates = [value for dummy in dummies if not pd.isna(_date(value := dummy["values"][place - 1]))]
        if dates:
            lines.append(f"ceteris_dates {x}{'' if all(map(_as_day, dates)) else ', another'}")
            lines.append(f"scalar ceteris_form{place} = ceteris_form")
    for dummy in dummies:
        hits = []
        for place, (x, value) in enumerate(zip(columns, dummy["values"], strict=True), 1):
            before, compared = _meant(data, x, value, place)
            lines += before
            hits.append(f"{x} == {_in_form(value, compared, f'ceteris_form{place}')}")
        lines.append(
            f"generate double {data.names[dummy['name']]} = ({' & '.join(hits)}) if !missing({', '.join(columns)})"
        )
    return lines


_TERMS = {"log": _log, "power": _power, "interaction": _interaction, "dummies": _dummies, "rescale": _rescale}
