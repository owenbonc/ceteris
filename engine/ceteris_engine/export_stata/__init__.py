"""The Stata do-file of a project (SPEC P2.4): it loads each dataset as the app reads it, rebuilds each run's Clean
pipeline and terms from the recipes that run used, and estimates and tests every run in the order it was made.

It holds the project's recipes and specs, never a fitted number (rule 5). Text from the project reaches the file only
through _names, _text and _note, and numbers through _number: Stata expands macros inside quotes and reads /* and ///
inside comments, so any other way in could run as code.
"""

from dataclasses import replace

from ..contracts import Project
from ..described import runs
from ..regression.least_squares import ALONE
from ..regression.panel import POSITIVE
from .frame import _CannotWrite, _frame
from .load import _NUMBER_CELL, _NUMBER_KINDS, _Data, _load, _long_numbers, _names, _uses
from .run import _heading, _run
from .syntax import _filled, _note

# The files of library/, in the order the do-file has them.
_LIBRARY = ("opening", "columns", "models", "clusters", "effects", "checks", "tables", "panel", "iv")
# What pandas skips around a number.
_BLANK = r"[ \t\n\x0B\f\r]"
_INFINITE = "^[+-]?[iI][nN][fF]([iI][nN][iI][tT][yY])?$"
# The start of any text pandas may read as a date with the year first, and the two forms that each sort as dates do.
# Stata's date() takes no year before 100.
_LIKE_A_DATE = rf"^{_BLANK}*[0-9]{{4}}({_BLANK}*$|[-/. ]|[0-9]{{4}}([T ]|{_BLANK}*$))"
_MONTH = "^(?!00)[0-9]{4}-[0-9]{2}$"
_DAY = "^(?!00)[0-9]{4}-[0-9]{2}-[0-9]{2}$"


def export_stata(project: Project) -> str:
    """A do-file for Stata 17 that rebuilds each run's pipeline and terms from their snapshots and estimates and tests
    every run, in the order they were made."""
    title = _note(f"Ceteris do-file for the project {project['name']}.")
    patterns = {"number_cell": _NUMBER_CELL, "infinite": _INFINITE, "like_a_date": _LIKE_A_DATE}
    patterns |= {"day": _DAY, "month": _MONTH, "blank": _BLANK}
    parts = [
        _filled(f"library/{name}.do", title=title, positive=POSITIVE, alone=ALONE, **patterns) for name in _LIBRARY
    ]
    loaded: dict[str, _Data] = {}
    built = None
    described = runs(project)
    for run in described:
        meta = run.meta
        if meta["hash"] not in loaded:
            names, (marked, numbers) = _names(described, meta), _uses(described, meta)
            kinds = {c["name"]: c["kind"] for c in meta["columns"]}
            kinds |= {name: "text" for name in marked if kinds[name] in _NUMBER_KINDS}
            data = loaded[meta["hash"]] = _Data(f"dataset_{len(loaded) + 1}", meta["format"], names, kinds)
            parts.append("\n".join(_load(meta, data, numbers)))
            built = None
        parts.append("\n".join(_heading(run)))
        data = replace(loaded[meta["hash"]])
        try:
            if run.frame != built:
                parts.append("\n".join(_frame(data, run.clean, run.terms)))
                built = run.frame
        except _CannotWrite as reason:
            parts.append(_note(f"This run isn't in the do-file: {reason}"))
            continue
        parts.append("\n".join(_run(run, data.names, _long_numbers(run, described))))
    return "\n".join(parts) + "\n"
