"""The Stata do-file of a project (SPEC P2.4): it loads each dataset as the app reads it, rebuilds each run's Clean
pipeline and terms from the recipes that run used, and estimates and tests every run in the order it was made.

It holds the project's recipes and specs, never a fitted number (rule 5). Text the user or a file wrote reaches the
do-file only through stata_names and syntax.py's note, literal, bare and file_name, for the reason given there.
"""

from dataclasses import replace

from ..contracts import Project
from ..described import runs
from ..regression.estimate import COLLINEAR, LAST_DIGITS
from ..regression.least_squares import ALONE
from ..regression.panel import POSITIVE
from .frame import frame_lines
from .load import NUMBER_CELL, NUMBER_KINDS, Data, load_lines, loaded_as, long_numbers, stata_names
from .run import heading, run_lines
from .syntax import CannotWrite, filled, note

# The files of library/, in the order the do-file has them.
_LIBRARY = ("opening", "columns", "models", "clusters", "effects", "checks", "tables", "panel", "iv")
# What pandas skips around a number.
_BLANK = r"[ \t\n\x0B\f\r]"
# pandas reads an infinity only with no blank beside it, and a $ would let a line break stand there.
_INFINITE = r"^[+-]?[iI][nN][fF]([iI][nN][iI][tT][yY])?\z"
# The start of any text pandas may read as a date with the year first, and the two forms that each sort as dates do.
# Stata's date() takes no year before 100.
_LIKE_A_DATE = rf"^{_BLANK}*[0-9]{{4}}({_BLANK}*$|[-/. ]|[0-9]{{4}}([T ]|{_BLANK}*$))"
_MONTH = "^(?!00)[0-9]{4}-[0-9]{2}$"
_DAY = "^(?!00)[0-9]{4}-[0-9]{2}-[0-9]{2}$"


def export_stata(project: Project) -> str:
    """A do-file for Stata 17 that rebuilds each run's pipeline and terms from their snapshots and estimates and tests
    every run, in the order they were made."""
    title = note(f"Ceteris do-file for the project {project['name']}.")
    patterns = {"number_cell": NUMBER_CELL, "infinite": _INFINITE, "like_a_date": _LIKE_A_DATE}
    patterns |= {"day": _DAY, "month": _MONTH, "blank": _BLANK}
    cuts = {"positive": POSITIVE, "alone": ALONE, "collinear": COLLINEAR, "rounding": LAST_DIGITS}
    parts = [filled(f"library/{name}.do", title=title, **cuts, **patterns) for name in _LIBRARY]
    loaded: dict[str, Data] = {}
    built = None
    described = runs(project)
    for run in described:
        meta, own = run.meta, ["\n".join(heading(run))]
        try:
            if meta["hash"] not in loaded:
                names, (marked, numbers) = stata_names(described, meta), loaded_as(described, meta)
                kinds = {c["name"]: c["kind"] for c in meta["columns"]}
                kinds |= {name: "text" for name in marked if kinds[name] in NUMBER_KINDS}
                data = Data(f"dataset_{len(loaded) + 1}", meta["format"], names, kinds)
                parts.append("\n".join(load_lines(meta, data, numbers)))
                loaded[meta["hash"]], built = data, None
            data = replace(loaded[meta["hash"]])
            if run.frame != built:
                own.append("\n".join(frame_lines(data, run.clean, run.terms)))
                built = run.frame
            own.append("\n".join(run_lines(run, data.names, long_numbers(run, described))))
        except CannotWrite as reason:
            own.append(note(f"This run isn't in the do-file: {reason}"))
        parts += own
    return "\n".join(parts) + "\n"
