"""How text and numbers from the project are written in a do-file. Stata expands macros inside quotes and reads /* and
/// inside comments, so any other way in could run as code."""

import math
import re
from itertools import groupby
from typing import Any

from .. import EngineError
from ..described import one_line


def _note(text: str) -> str:
    """Text as a one-line comment, with nothing in it that Stata reads inside a comment: a macro, /*, */ or ///."""
    line = one_line(text).replace("`", "'").replace("$", "$ ")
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
