"""How text and numbers from the project are written in a do-file. Stata expands macros inside quotes and reads /* and
/// inside comments, so any other way in could run as code."""

import math
import re
import unicodedata
from itertools import groupby
from pathlib import Path
from string import Template
from typing import Any

from .. import EngineError
from ..described import one_line


class CannotWrite(Exception):
    """Why a run can't be written for certain, for the comment in its place."""


def note(text: str) -> str:
    """Text as a one-line comment, with nothing in it that Stata reads inside a comment: a macro, /*, */ or ///."""
    line = one_line(text).replace("`", "'").replace("$", "$ ")
    return "* " + re.sub(r"(?<=[/*])(?=[/*])", " ", line)


def literal(value: str) -> str:
    """Text as a Stata string expression. What could end the string, name a macro or start a comment is written by its
    code."""
    parts = []
    for plain, run in groupby(value, lambda c: c.isprintable() and c not in "\"`'$\\/"):
        if plain:
            parts.append(f'"{"".join(run)}"')
        else:
            parts += [f"{'char' if ord(c) < 128 else 'uchar'}({ord(c)})" for c in run]
    return " + ".join(parts) or '""'


def bare(name: str) -> str:
    """A .dta file's own column name, which Stata takes only as it stands. Accents can be characters of their own."""
    if not all(c.isalnum() or c == "_" or unicodedata.category(c)[0] == "M" for c in name):
        raise CannotWrite(
            f"its file has a column called {name}, and in Stata a column's name holds only letters, digits and "
            "underscores."
        )
    return name


def file_name(name: str) -> str:
    """The name of a file that the do-file opens between compound quotes, as an expression."""
    if re.search('"\'|`"|`$|[\r\n]', name):
        raise CannotWrite(
            f"its file is called {name}, and Stata may take a line break there, a quotation mark beside a ' or a "
            "backtick, or a backtick at its end, for the end of the name."
        )
    return literal(name)


def numeral(value: Any) -> str:
    if isinstance(value, bool) or not isinstance(value, int | float) or not math.isfinite(value):
        raise EngineError("bad-request", f"{value!r} isn't a number.")
    return repr(value)


class _Template(Template):
    # Stata reads $ as a macro and a regular expression as the end of the text.
    delimiter = "@"


# Lines of a .do file that stand between @if name and @end, for when name has a value.
_PART = re.compile(r"^@if (\w+)\n(.*?)^@end\n", re.M | re.S)


def filled(file: str, /, **values: Any) -> str:
    """A .do file of this package with each @name in it replaced by that value, as it is given: text from the project
    comes through stata_names, note, literal, bare or file_name."""
    text = (Path(__file__).parent / file).read_text(encoding="utf-8")
    return _Template(_PART.sub(lambda part: part[2] if values[part[1]] else "", text)).substitute(values)
