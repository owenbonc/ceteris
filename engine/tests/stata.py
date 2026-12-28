"""A small Stata, for the commands and functions a do-file from export_stata uses, so CI can run one: it follows Stata
17's manuals ([D], [R], [P], [FN]) where they differ from pandas, above all in that a missing number is larger than any
number, a string and a number can't be compared, and text is expanded for macros before a command reads it."""

import contextlib
import csv
import re
import shlex
import zipfile
from dataclasses import dataclass, field
from datetime import date
from io import StringIO
from pathlib import Path

import numpy as np
import pandas as pd
import python_calamine
import statsmodels.api as sm
from scipy import stats

COVARIANCE = {"": "nonrobust", "robust": "HC1", "hc2": "HC2", "hc3": "HC3"}
TOKEN = re.compile(
    r"""\s*(?:(?P<text>`"(?P<compound>.*?)"'|"(?P<plain>[^"]*)")|(?P<number>(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|\.)"""
    r"""|(?P<name>[^\W\d]\w*)|(?P<op>[=!<>]=|[-+*/^&|!<>(),\[\]]))"""
)
# The numbers that go on the lines under a first one, by how that line starts.
SHOWN = {"Effect = ": "effect", "Exact percentage change = ": "exact", "Smallest detectable effect = ": "detectable"}
MAX_DOUBLE = float(np.nextafter(2.0**1023, 0))
UNICODE_DTA = (b"<stata_dta><header><release>118", b"<stata_dta><header><release>119")
STORAGE = {"int8": "byte", "int16": "int", "int32": "long", "float32": "float", "float64": "double"}


class Leave(Exception):
    """exit without a code, which ends a program and no more."""


class StataError(Exception):
    """An error that stops a do-file, or sets _rc under capture to its code."""

    def __init__(self, message: str, code: int = 198) -> None:
        super().__init__(message)
        self.code = code


@dataclass
class Frame:
    data: pd.DataFrame = field(default_factory=pd.DataFrame)
    chars: dict = field(default_factory=dict)
    types: dict = field(default_factory=dict)
    labels: dict = field(default_factory=dict)
    formats: dict = field(default_factory=dict)
    titles: dict = field(default_factory=dict)  # variable labels
    panel: str | None = None

    def copy(self) -> Frame:
        kept = (dict(self.chars), dict(self.types), dict(self.labels), dict(self.formats), dict(self.titles))
        return Frame(self.data.copy(), *kept, self.panel)


def is_text(value) -> bool:
    return isinstance(value, str) or (isinstance(value, np.ndarray) and value.dtype == object)


def absent(value):
    return value == "" if is_text(value) else np.isnan(value)


class Stata:
    def __init__(self, folder: Path) -> None:
        self.folder = folder
        self.frames, self.current = {"default": Frame()}, "default"
        self.r, self.e, self.stored, self.programs, self.scalars, self.matrices = {}, {}, {}, {}, {}, {}
        # Each matrix's column and row names, for those that have them.
        self.columns: dict[str, list[str]] = {}
        self.row_names: dict[str, list[str]] = {}
        self.quiet = False
        self.rc = 0
        self.preserved: tuple[str, Frame] | None = None
        self.globals: dict[str, str] = {}
        # The small-sample factors of xtreg's SEs, over those Ceteris takes them to have. A test sets others.
        self.xtreg_factor = {"cluster": 1.0, "conventional": 1.0}
        # And of ivregress's clustered SEs, over those its manual gives.
        self.ivregress_factor = 1.0
        # Whether Stata drops a restriction from every test, as it does one that the others or the data make redundant.
        self.drops = False
        # Whether import delimited counts a blank line as a row, which the manual doesn't say.
        self.blank_lines = False
        # What each run printed, by the number in its heading, with what came before the first under 0.
        self.runs: dict[int, list[dict]] = {}
        self.number = 0
        # The data each estimation used, by the same number.
        self.used: dict[int, pd.DataFrame] = {}

    @property
    def frame(self) -> Frame:
        return self.frames[self.current]

    @property
    def data(self) -> pd.DataFrame:
        return self.frame.data

    def print(self, **what) -> None:
        """quietly hides everything but an error ([P] quietly, [P] display)."""
        if not self.quiet or "error" in what:
            self.runs.setdefault(self.number, []).append(what)

    def run(self, text: str) -> Stata:
        self.block(re.sub(r"///\n\s*", "", text).split("\n"), {})
        return self

    # The language: blocks, macros and qualifiers.

    @staticmethod
    def closing(lines: list[str], start: int) -> int:
        """The line that closes the block opened on this one."""
        if lines[start].startswith("program "):
            return lines.index("end", start)
        indent = len(lines[start]) - len(lines[start].lstrip())
        return lines.index(" " * indent + "}", start)

    def block(self, lines: list[str], local: dict[str, str]) -> None:
        i = 0
        while i < len(lines):
            line, end = lines[i].strip(), i
            if line.endswith("{") or line.startswith("program "):
                end = self.closing(lines, i)
            body = lines[i + 1 : end]
            if heading := re.match(r"\* Run (\d+): ", line):
                self.number = int(heading[1])
                self.runs[self.number] = []
            if not line or line.startswith("*"):
                pass
            elif line.startswith("program "):
                self.programs[re.match(r"program (\w+)", line)[1]] = body
            elif loop := re.match(r"foreach (\w+) (?:in (.*)|of local (\w+)) \{$", line):
                items = local.get(loop[3], "") if loop[3] else self.expand(loop[2], local)
                for quoted, bare in re.findall(r'"([^"]*)"|(\S+)', items):
                    local[loop[1]] = quoted or bare
                    self.block(body, local)
            elif loop := re.match(r"forvalues (\w+) = (\d+)(\(-1\)|/)(\d+) \{$", self.expand(line, local)):
                step = 1 if loop[3] == "/" else -1
                for number in range(int(loop[2]), int(loop[4]) + step, step):
                    local[loop[1]] = str(number)
                    self.block(body, local)
            elif line.startswith("while "):
                while self.truth(self.expand(line[6:-1], local)):
                    self.block(body, local)
            elif line.startswith("if ") and line.endswith("{"):
                taken = self.truth(self.expand(line[3:-1], local))
                if taken:
                    self.block(body, local)
                while other := re.match(r"else (?:if (.*) )?\{$", lines[end + 1].strip() if lines[end + 1 :] else ""):
                    start, end = end + 1, self.closing(lines, end + 1)
                    if not taken and (not other[1] or self.truth(self.expand(other[1], local))):
                        taken = True
                        self.block(lines[start + 1 : end], local)
            else:
                self.line(line, local)
            i = end + 1

    def expand(self, text: str, local: dict[str, str]) -> str:
        """Macros are replaced from the inside out; macval's contents aren't read again. An unset one is empty."""
        while macro := re.search(r"`(?!\")([^`']*)'", text):
            name = macro[1]
            if name.startswith("macval("):
                value = local[name[7:-1]].replace("`", "\ue000").replace("$", "\ue001").replace("'", "\ue002")
            elif name.startswith(":"):
                value = self.extended(name[1:].strip())
            elif name.startswith("e("):
                value = self.e[name[2:-1]]
            else:
                value = local.get(name, "")
            text = text[: macro.start()] + value + text[macro.end() :]
        text = re.sub(r"\$(\w+)", lambda found: self.globals.get(found[1], ""), text)
        return text.replace("\ue000", "`").replace("\ue001", "$").replace("\ue002", "'")

    def extended(self, function: str) -> str:
        if function == "colnames e(b)":
            return " ".join(self.e["colnames"])
        if found := re.fullmatch(r"rownames (\w+)", function):
            return " ".join(self.row_names[found[1]])
        if found := re.fullmatch(r"word 1 of ?(.*)", function):
            return next(iter(found[1].split()), "")
        if found := re.fullmatch(r"char (\w+)\[(\w+)\]", function):
            return self.frame.chars.get((found[1], found[2]), "")
        if found := re.fullmatch(r"type (\w+)", function):
            return self.frame.types[found[1]]
        if found := re.fullmatch(r"format (\w+)", function):
            return self.frame.formats.get(found[1], "%10.0g")
        # Only a whole number can have a label.
        found = re.fullmatch(r"label \((\w+)\) (-?\d+)", function)
        return self.frame.labels[found[1]].get(float(found[2]), found[2])

    def line(self, line: str, local: dict[str, str]) -> None:
        if line.startswith("capture "):
            before, command = self.frame.copy(), line.removeprefix("capture ").removeprefix("noisily ")
            try:
                self.line(command, local)
                self.rc = 0
            except StataError as error:
                self.rc = error.code
                # A program that stops leaves the data as it had made them by then.
                if command.split()[0] not in self.programs:
                    self.frames[self.current] = before
            return
        if line.startswith("quietly "):
            before, self.quiet = self.quiet, True
            try:
                return self.line(line.removeprefix("quietly "), local)
            finally:
                self.quiet = before
        if found := re.fullmatch(r"local (\S+) : list (\S+) (-|&|in) (\S+)", line):
            target, first, operator, second = (self.expand(part, local) for part in found.groups())
            names, others = (local.get(name, "").split() for name in (first, second))
            if operator == "in":
                local[target] = f"{set(names) <= set(others):d}"
            else:
                local[target] = " ".join(name for name in names if (name in others) == (operator == "&"))
            return
        if found := re.fullmatch(r"gettoken (\w+) (\w+) : (\w+)", line):
            local[found[1]], _, local[found[2]] = local[found[3]].partition(" ")
            return
        if found := re.fullmatch(r'local (\w+) : subinstr local (\w+) "(.*)" "", count\(local (\w+)\)', line):
            # The first of them goes, and the macro's text is never read ([P] macro).
            target, source, wanted, count = found.groups()
            wanted = self.expand(wanted, local)
            local[target], local[count] = local[source].replace(wanted, "", 1), f"{wanted in local[source]:d}"
            return
        if found := re.match(r"local (\w+) : (.*)", line):
            local[found[1]] = self.extended(self.expand(found[2], local))
            return
        line = self.expand(line, local)
        if conditional := re.match(r"if (.*?) ((?:display|ceteris_few_identify) .*)", line):
            if self.truth(conditional[1]):
                self.line(conditional[2], local)
            return
        command, _, rest = line.partition(" ")
        if command in self.programs:
            # What a program preserved comes back when it ends ([P] preserve).
            before, self.preserved = self.preserved, None
            try:
                return self.called(command, rest)
            finally:
                if self.preserved:
                    self.frames[self.preserved[0]] = self.preserved[1]
                self.preserved = before
        if command in {"tempname", "tempvar"}:
            local.update({name: f"__{name}" for name in rest.split()})
        elif command == "levelsof":
            name, condition, option = self.split(rest)
            found = np.unique(self.data.loc[self.rows(condition), name].dropna())
            local[re.fullmatch(r"local\((\w+)\)", option)[1]] = " ".join(f"{value:.16g}" for value in found)
        elif command == "local":
            name, _, value = rest.partition(" = " if " = " in rest else " ")
            value = self.value(value)
            local[name] = value if is_text(value) else "." if np.isnan(value) else f"{value:.16g}"
        else:
            getattr(self, f"do_{command}")(rest)

    def called(self, name: str, rest: str) -> None:
        program = self.programs[name]
        if program[0].strip().startswith("args "):
            names = program[0].split()[1:]
            with contextlib.suppress(Leave):
                self.block(program[1:], dict(zip(names, shlex.split(rest), strict=False)))
            return
        if not program[0].strip().startswith("syntax "):
            return self.block(program, {"0": rest})
        rest, _, options = rest.partition(",")
        # An option that the program doesn't declare is an error in Stata.
        declared = program[0].partition(",")[2].replace("[", "").replace("]", "").split()
        inner = {"varlist": " ".join(self.data.columns if rest == "_all" else rest.split())}
        for option, value in re.findall(r"(\w+)(?:\(([\w ]+)\))?", options):
            kinds = {f"{option}(varlist)", *([f"{option}(varname)"] if len(value.split()) == 1 else [])}
            if f"{option}(name)" not in declared:
                assert (kinds if value else {option}) & set(declared), f"{name} has no option {option}"
                assert set(value.split()) <= set(self.data.columns), value
            inner[option] = value or option
        for column in rest.split():
            assert column == "_all" or column in self.data.columns, column
        with contextlib.suppress(Leave):
            self.block([x for x in program if not x.strip().startswith("syntax")], inner)

    @staticmethod
    def split(rest: str) -> tuple[str, str, str]:
        """A command's arguments, its if condition and its options, leaving quotes and parentheses whole."""
        depth, quoted, cut, condition = 0, False, len(rest), None
        for i, c in enumerate(rest):
            quoted ^= c == '"'
            depth += (c in "([") - (c in ")]") if not quoted else 0
            if not quoted and depth == 0:
                if c == ",":
                    cut = i
                    break
                if rest[i : i + 4] == " if " or (i == 0 and rest.startswith("if ")):
                    condition = i
        if condition is None:
            return rest[:cut].strip(), "", rest[cut + 1 :].strip()
        return rest[:condition].strip(), rest[condition:cut].strip()[3:], rest[cut + 1 :].strip()

    # Expressions.

    def value(self, text: str):
        tokens, at = [], 0
        text = text.strip()
        while at < len(text):
            token = TOKEN.match(text, at)
            assert token and token.end() > at, f"can't read {text[at:]!r}"
            tokens.append(token)
            at = token.end()
        return Expression(self, tokens).whole()

    def rows(self, text: str) -> np.ndarray:
        """The rows a condition holds on: any value but 0, a missing one included."""
        if not text:
            return np.ones(len(self.data), dtype=bool)
        value = self.value(text)
        if is_text(value):
            raise StataError("type mismatch")
        return np.broadcast_to(np.asarray(value) != 0, len(self.data)).copy()

    def truth(self, text: str) -> bool:
        return bool(self.value(text) != 0)

    def series(self, value) -> np.ndarray:
        return (
            np.full(len(self.data), value, dtype=object if is_text(value) else float) if np.ndim(value) == 0 else value
        )

    # Commands.

    def do_version(self, rest: str) -> None:
        assert rest == "17"

    def do_clear(self, rest: str) -> None:
        """[D] clear: all but macros."""
        assert rest == "all"
        self.frames, self.current = {"default": Frame()}, "default"
        for kept in (self.r, self.e, self.stored, self.programs, self.scalars, self.matrices):
            kept.clear()

    def do_set(self, rest: str) -> None:
        assert rest in {"varabbrev off", "seed 1"}
        if rest == "seed 1":
            self.drawn = np.random.default_rng(1)

    def do_assert(self, rest: str) -> None:
        claim, condition, _ = self.split(rest)
        held = np.broadcast_to(np.asarray(self.value(claim)) != 0, max(len(self.data), 1))
        if not (held if not condition else held[self.rows(condition)]).all():
            raise StataError(f"assertion is false: {rest}", 9)

    def do_confirm(self, rest: str) -> None:
        kind, _, name = rest.split()
        if (kind == "string") != (self.data[name].dtype == object):
            raise StataError("wrong type")

    def do_count(self, rest: str) -> None:
        self.r = {"N": float(self.rows(self.split(rest)[1]).sum())}

    def do_summarize(self, rest: str) -> None:
        name, condition, _ = self.split(rest)
        values = self.data.loc[self.rows(condition), name]
        # Text has no observations here ([R] summarize).
        values = pd.Series(dtype=float) if values.dtype == object else values
        self.r = {name: float(getattr(values, name)()) for name in ("mean", "min", "max")}
        self.r |= {"N": float(values.count()), "sd": float(values.std())}

    def do_display(self, rest: str) -> None:
        if rest.startswith("as error"):
            return self.print(error=rest)
        if rest == '"Number of obs = " e(N)':
            return self.print(says=f"Number of obs = {self.e['N']:g}")
        if few := re.fullmatch(r'"Only " (e\(N_clust\)|\w+) "( (?:clusters|units)[^"]*)"', rest):
            return self.print(says=f"Only {self.value(few[1]):g}{few[2]}")
        if rest.startswith('"FAIL') or rest.startswith('"PASS'):
            return self.print(says=rest)
        first, *others = re.findall(r'"([^"]*)"', rest)
        parts = [part.strip() for part in re.split(r'"[^"]*"', rest) if part.strip()]
        numbers = [self.displayed(part) for part in parts]
        if not numbers:
            return self.print(says=rest.strip('"'))
        if first in SHOWN:
            return self.print(**{SHOWN[first]: numbers}, **({"measure": others[0].strip()} if others else {}))
        if first.startswith("  "):
            if not self.quiet:
                next(iter(self.runs[self.number][-1].values())).extend(numbers)
            return None
        if re.fullmatch(r"%21\.0g _b\[\w+\]", parts[0]):
            return self.print(alone={first.removesuffix(" = "): numbers[0]})
        self.print(display=numbers)

    def displayed(self, part: str) -> float:
        """A number as someone reads it from the log, which has the digits its format shows and no more."""
        form, value = re.fullmatch(r"(%\S+g )?(.*)", part).groups()
        return float(formatted(self.value(value), (form or "%9.0g").strip()))

    def do_exit(self, rest: str) -> None:
        if not rest:
            raise Leave
        raise StataError(f"exit {rest}", int(rest))

    def do_do(self, rest: str) -> None:
        self.run((self.folder / rest).read_text(encoding="utf-8"))

    def do_cd(self, rest: str) -> None:
        self.folder = (self.folder / rest).resolve(strict=True)

    def do_log(self, rest: str) -> None:
        assert re.fullmatch(r"close \w+|using [\w.]+, text replace name\(\w+\)", rest)

    def do_global(self, rest: str) -> None:
        name, _, value = rest.partition(" = ")
        self.globals[name] = f"{self.value(value):g}"

    def do_drop(self, rest: str) -> None:
        names, condition, _ = self.split(rest)
        if rest == "in 1":
            self.frame.data = self.data.iloc[1:].reset_index(drop=True)
        elif condition:
            self.frame.data = self.data[~self.rows(condition)].reset_index(drop=True)
        else:
            first, _, last = names.partition("-")
            dropped = list(self.data.loc[:, first:last]) if last else names.split()
            self.frame.data = self.data.drop(columns=dropped)
            for name in dropped:
                self.frame.labels.pop(name, None)
                self.frame.chars = {k: v for k, v in self.frame.chars.items() if k[0] != name}

    def do_keep(self, rest: str) -> None:
        self.frame.data = self.data[self.rows(self.split(rest)[1])].reset_index(drop=True)

    def do_generate(self, rest: str) -> None:
        target, condition, _ = self.split(rest)
        kind, name, value = re.fullmatch(r"(?:(double|long|byte) )?(\w+) = (.*)", target).groups()
        assert name not in self.data.columns, f"{name} is already defined"
        value = self.value(value)
        if is_text(value):
            if kind or condition:
                raise StataError("type mismatch")
            self.data[name] = pd.Series(value, dtype=object)
            return
        self.data[name] = np.where(self.rows(condition), self.series(value), np.nan)
        self.frame.types[name] = kind

    def do_replace(self, rest: str) -> None:
        target, condition, _ = self.split(rest)
        name, _, value = target.partition(" = ")
        value = np.nan if value == "." else self.value(value)
        if is_text(value) != (self.data[name].dtype == object):
            raise StataError("type mismatch")
        old = self.data[name].to_numpy()
        self.data[name] = pd.Series(np.where(self.rows(condition), self.series(value), old), dtype=old.dtype)

    def do_rename(self, rest: str) -> None:
        groups = re.fullmatch(r"\((.*)\) \((.*)\)", rest)
        old, new = (groups[1].split(), groups[2].split()) if groups else ([rest.split()[0]], [rest.split()[1]])
        names = dict(zip(old, new, strict=True))
        assert set(old) <= set(self.data.columns)
        self.frame.data = self.data.rename(columns=names)
        assert self.data.columns.is_unique, f"a name is taken: {rest}"
        for kept in ("types", "labels", "formats", "titles"):
            setattr(self.frame, kept, {names.get(k, k): v for k, v in getattr(self.frame, kept).items()})
        self.frame.chars = {(names.get(k, k), c): v for (k, c), v in self.frame.chars.items()}

    def do_recast(self, rest: str) -> None:
        kind, name = rest.split()
        self.frame.types[name] = kind

    def do_char(self, rest: str) -> None:
        """[P] char: without text it is deleted. The manual doesn't say whether, without define, a column named like a
        subcommand is taken for it."""
        if re.match(r"(list|rename|define)\[", rest):
            raise StataError(f"char may take {rest} for its subcommand")
        name, char, value = re.fullmatch(r"(?:define )?(\w+)\[(\w+)\] ?(.*)", rest).groups()
        self.frame.chars[name, char] = value

    def do_label(self, rest: str) -> None:
        name, title = re.fullmatch(r'variable (\w+) "(.*)"', rest).groups()
        assert name in self.data.columns
        self.frame.titles[name] = title

    def do_sort(self, rest: str) -> None:
        self.frame.data = self.data.sort_values(rest.split(), kind="stable").reset_index(drop=True)

    def do_duplicates(self, rest: str) -> None:
        names = re.fullmatch(r"drop (.*), force", rest)[1].split()
        self.frame.data = self.data[~self.data.duplicated(names)].reset_index(drop=True)

    def do_decode(self, rest: str) -> None:
        name, new = re.fullmatch(r"(\w+), generate\((\w+)\)", rest).groups()
        if name not in self.frame.labels:
            raise StataError(f"{name} isn't labelled")
        if new in self.data.columns:
            raise StataError(f"{new} is already defined")
        labels = self.frame.labels[name]
        self.data[new] = pd.Series([labels.get(v, "") for v in self.data[name]], dtype=object)

    def do_bysort(self, rest: str) -> None:
        by, made = re.fullmatch(r"(.*): generate (.*)", rest).groups()
        group, name = re.fullmatch(r"(\w+) \((\w+)\)", by).groups()
        # Stata leaves ties in any order; here, never the one they came in.
        self.frame.data = self.data.iloc[::-1].sort_values([group, name], kind="stable").reset_index(drop=True)
        assert made == f"byte ceteris_same = {name} == {name}[1]"
        # A missing number equals another, unlike in pandas.
        values = self.data[name].fillna(np.inf)
        self.data["ceteris_same"] = (values == values.groupby(self.data[group]).transform("first")).astype(float)

    def do_format(self, rest: str) -> None:
        name, form = rest.split()
        assert form.endswith("s") == (self.data[name].dtype == object), f"{form} isn't a format for {name}"
        self.frame.formats[name] = form

    def do_frame(self, rest: str) -> None:
        action, *names = rest.removesuffix(", replace").split()
        if action == "create":
            assert names[0] not in self.frames
            self.frames[names[0]] = Frame()
        elif action == "change":
            assert names[0] in self.frames
            self.current = names[0]
        elif action == "copy":
            assert names[1] != self.current
            self.frames[names[1]] = self.frames[names[0]].copy()
        else:
            assert action == "drop" and names[0] != self.current
            del self.frames[names[0]]

    def do_preserve(self, rest: str) -> None:
        assert not rest and self.preserved is None
        self.preserved = self.current, self.frame.copy()

    def do_frlink(self, rest: str) -> None:
        link = re.fullmatch(r"1:1 ceteris_row, frame\((\w+)\)", rest)
        assert self.frames[link[1]].data.ceteris_row.tolist() == self.data.ceteris_row.tolist()
        self.data[link[1]] = np.arange(len(self.data), dtype=float)

    def path(self, quoted: str) -> Path:
        return self.folder / (quoted[2:-2] if quoted.startswith("`") else quoted[1:-1])

    def do_use(self, rest: str) -> None:
        with pd.read_stata(
            self.path(rest.removesuffix(", clear")),
            iterator=True,
            convert_categoricals=False,
            convert_dates=False,
            preserve_dtypes=True,
        ) as reader:
            data, labels, names = reader.read(), reader.value_labels(), reader._lbllist
            titles = reader.variable_labels()
            # The type the file has: pandas makes a column of whole numbers with a missing one doubles.
            stored = [str(kind) for kind in reader._dtyplist]
        formats = dict(zip(data, reader._fmtlist, strict=True))
        types = {name: STORAGE.get(kind, "str") for name, kind in zip(data, stored, strict=True)}
        attached = {n: labels[label] for n, label in zip(data, names, strict=True) if label in labels}
        if not self.path(rest.removesuffix(", clear")).read_bytes().startswith(UNICODE_DTA):
            # Stata reads the bytes as UTF-8, whatever they are.
            data = data.map(lambda x: as_utf8(x) if isinstance(x, str) else x)
            attached = {n: {v: as_utf8(text) for v, text in label.items()} for n, label in attached.items()}
        data = data.apply(lambda x: x.astype(object if types[x.name] == "str" else float))
        # A format 117 file or later holds each characteristic as its length, variable, name and text ([P] dta).
        chars = {}
        held = self.path(rest.removesuffix(", clear")).read_bytes().partition(b"<characteristics>")[2]
        for found in re.finditer(rb"<ch>.{4}(.{129})(.{129})(.*?)\0</ch>", held, re.S):
            name, char, text = (part.split(b"\0")[0].decode() for part in found.groups())
            chars[name, char] = text
        self.frames[self.current] = Frame(
            data, chars=chars, types=types, labels=attached, formats=formats, titles=titles
        )

    def do_import(self, rest: str) -> None:
        kind, _, _, options = re.match(r"(delimited|excel) using ((`\").*?\"'), (.*)", rest).groups()
        path = self.path(re.match(r"\w+ using (`\".*?\"'), ", rest)[1])
        self.frames[self.current] = Frame()
        self.frame.data = getattr(self, f"read_{kind}")(path, options)

    def read_delimited(self, path: Path, options: str) -> pd.DataFrame:
        separator, encoding = re.fullmatch(
            r'delimiters\("(.*)"\) varnames\(nonames\) stringcols\(_all\) bindquotes\(strict\) '
            r'maxquotedrows\(unlimited\) encoding\("(.*)"\) clear',
            options,
        ).groups()
        text = StringIO(path.read_bytes().decode(encoding), newline="")
        rows = [row for row in csv.reader(text, delimiter=separator.replace("\\t", "\t")) if row or self.blank_lines]
        width = max(map(len, rows))
        rows = [[*row, *[""] * (width - len(row))] for row in rows]
        return pd.DataFrame(rows, columns=[f"v{i + 1}" for i in range(width)], dtype=object)

    def read_excel(self, path: Path, options: str) -> pd.DataFrame:
        first, shown = re.fullmatch(r'cellrange\(A(\d+)\)(?: allstring\("(.*)"\))? clear', options).groups()
        sheet = python_calamine.CalamineWorkbook.from_path(path).get_sheet_by_index(0)
        rows = sheet.to_python(skip_empty_area=False)[int(first) - 1 :]
        # calamine reads an error cell as an empty one.
        errors = {}
        if path.suffix == ".xlsx":
            sheet = zipfile.ZipFile(path).read("xl/worksheets/sheet1.xml").decode()
            errors = {ref: error for ref, error in re.findall(r'<c r="(\w+)" t="e"><v>([^<]*)', sheet)}
        columns = {}
        for i, cells in enumerate(zip(*rows, strict=True)):
            # The manual doesn't say how true, false and error cells come in; the do-file reads them as text.
            cells = [str(cell).upper() if isinstance(cell, bool) else cell for cell in cells]
            cells = [errors.get(f"{chr(ord('A') + i)}{row}", cell) for row, cell in enumerate(cells, int(first))]
            # A column of numbers with one date cell comes in wholly as dates ([D] import excel).
            serial = date(1899, 12, 30)
            if not shown and any(isinstance(cell, date) for cell in cells):
                numbers = [(cell - serial).days if isinstance(cell, date) else cell for cell in cells]
                if not any(isinstance(cell, str) and cell for cell in numbers):
                    self.frame.formats[chr(ord("A") + i)] = "%td"
                    cells = [cell if cell == "" else cell - (date(1960, 1, 1) - serial).days for cell in numbers]
            # A date among text is a number when all are written in one format, and else is written as a date.
            cells = [
                (float((cell - serial).days) if shown else f"{cell:%d%b%Y}".lower()) if isinstance(cell, date) else cell
                for cell in cells
            ]
            # Nor whether text that reads as numbers comes in as numbers when no format is given: here it does.
            if not shown and not any(np.isnan(real(cell)) for cell in cells if cell != ""):
                column = np.array([np.nan if cell == "" else float(cell) for cell in cells])
            else:
                # Without allstring's format, a number among text keeps only the digits a default format shows.
                form = shown or "%9.0g"
                column = np.array([c if isinstance(c, str) else formatted(c, form) for c in cells], dtype=object)
            columns[chr(ord("A") + i)] = column
        return pd.DataFrame({name: pd.Series(column, dtype=column.dtype) for name, column in columns.items()})

    # Estimation.

    def do_egen(self, rest: str) -> None:
        target, condition, options = self.split(rest)
        kind, name, function, inside = re.fullmatch(r"(double|long|byte) (\w+) = (\w+)\((.+)\)", target).groups()
        assert name not in self.data.columns, f"{name} is already defined"
        self.frame.types[name] = kind
        rows, values = self.rows(condition), pd.Series(self.value(inside), index=self.data.index)
        if function == "group":
            assert kind == "long" and not condition and not options
            values = values.mask(absent(values.to_numpy()))
            self.data[name] = pd.Series(1 + pd.factorize(values, sort=True)[0], dtype=float).where(values.notna())
            return
        if function == "tag":
            assert kind == "byte" and not options
            # The first row of each value but a missing one is 1, and every other row 0 ([D] egen).
            found = values.where(rows & ~absent(values.to_numpy()))
            self.data[name] = (found.notna() & ~found.duplicated()).astype(float)
            return
        by = self.data[re.fullmatch(r"by\((\w+)\)", options)[1]] if options else pd.Series(0, index=self.data.index)
        groups = values[rows].groupby(by[rows].to_numpy(), dropna=False)
        self.data[name] = groups.transform({"total": "sum"}.get(function, function)).reindex(self.data.index)

    def do_xtset(self, rest: str) -> None:
        if self.data[rest].dtype == object:
            raise StataError("string variables not allowed")
        self.frame.panel = rest

    def do_xtreg(self, rest: str) -> None:
        """Written from the methods and formulas of [XT] xtreg, on unit dummies and by GLS longhand."""
        if not rest:
            return self.print(xtreg=rest, **self.table())
        names, condition, options = self.split(rest)
        outcome, *regressors = names.split()
        model, _, vce = options.partition(" ")
        vce = re.fullmatch(r"(?:vce\(cluster (\w+)\))?", vce)[1]
        assert model in {"fe", "re"}, options
        if any(self.data[name].dtype == object for name in [outcome, *regressors]):
            raise StataError("no observations")
        panel = self.data[self.frame.panel]
        sample = self.rows(condition) & self.data[[outcome, *regressors]].notna().all(axis=1).to_numpy()
        assert panel[sample].notna().all(), "the manual doesn't say what xtreg does with a missing unit"
        units = pd.factorize(panel[sample])[0]
        clusters = pd.factorize(self.data.loc[sample, vce])[0] if vce else units
        assert (clusters >= 0).all(), "the manual doesn't say what xtreg does with a missing cluster"
        if pd.Series(clusters).groupby(units).nunique().max() > 1:
            raise StataError("panels are not nested within clusters")
        rows, count, n = np.bincount(units), units.max() + 1, int(sample.sum())
        y = self.data.loc[sample, outcome].to_numpy()
        x = np.column_stack([self.data.loc[sample, regressors], np.ones(n)])
        # Scaled, or least squares takes a small column beside a very large one for rounding.
        sizes = np.abs(x).max(axis=0)
        sizes[sizes == 0] = 1
        x = x / sizes

        def average(values: np.ndarray) -> np.ndarray:
            return np.array([values[units == unit].mean(axis=0) for unit in range(count)])

        level = x.mean(axis=0)
        level[-1] = 0
        within = x - level - average(x - level)[units]
        held = independent(within[:, :-1], np.abs(x[:, :-1]).max(axis=0))
        slopes = np.linalg.lstsq(within[:, held], y - average(y)[units], rcond=None)[0]
        errors = y - average(y)[units] - within[:, held] @ slopes
        sigma_e2 = errors @ errors / (n - count - len(held))
        if model == "fe":
            kept, share = [*held, len(regressors)], np.ones(n)
        else:
            kept = [*independent(np.column_stack([np.ones(n), x[:, :-1]]))[1:]]
            kept = [*(i - 1 for i in kept), len(regressors)]
            means = average(x - level)
            # Of collinear averages one stays, and one that every unit shares, whatever its rounding, is the constant.
            means = means[:, independent(means, np.ones(means.shape[1]))]
            fit = sm.OLS(average(y), means).fit()
            left = count - means.shape[1]
            assert left > 0, "the manual doesn't say what xtreg does with no more units than coefficients"
            sigma_u2 = max(0.0, fit.ssr / left - sigma_e2 * np.mean(1 / rows))
            share = (1 - np.sqrt(sigma_e2 / (rows * sigma_u2 + sigma_e2)))[units]
        design = (x - share[:, None] * average(x)[units])[:, kept]
        target = y - share * average(y)[units]
        if model == "fe":
            design[:, -1] = 1
        fit = sm.OLS(target, design).fit()
        k = design.shape[1]
        if vce:
            groups = clusters.max() + 1
            scores = np.array([(design * fit.resid[:, None])[clusters == group].sum(axis=0) for group in range(groups)])
            bread = np.linalg.inv(design.T @ design)
            v = (
                bread
                @ scores.T
                @ scores
                @ bread
                * groups
                / (groups - 1)
                * (n - 1)
                / (n - k)
                * self.xtreg_factor["cluster"]
            )
        else:
            v = fit.normalized_cov_params * fit.ssr / (n - count - k + 1 if model == "fe" else n - k)
            v = v * (self.xtreg_factor["conventional"] if model == "re" else 1)
        every = [*regressors, "_cons"]
        self.e = {
            "b": fit.params / sizes[kept],
            "V": v / np.outer(sizes[kept], sizes[kept]),
            "names": [every[i] for i in kept],
            "colnames": [name if i in kept else f"o.{name}" for i, name in enumerate(every)],
            "N": float(n),
            "N_g": float(count),
            "rank": float(k),
            "model": model,
            "sigma_e": np.sqrt(sigma_e2),
            "sample": pd.Series(sample, index=self.data.index),
            "vce": "cluster" if vce else "conventional",
            "cmd": "xtreg",
            **({"N_clust": float(groups)} if vce else {}),
        }
        if model == "re":
            self.e["sigma_u"] = np.sqrt(sigma_u2)
            # xtreg, re leaves no degrees of freedom: its tests are z and chi-squared.
            return self.print(xtreg=rest)
        self.e["df_r"] = float(groups - 1 if vce else n - count - k + 1)
        # Its constant is an average of the unit effects, which Ceteris doesn't show.
        self.used[max(self.runs)] = self.data[sample]
        self.print(xtreg=rest, **self.table())

    def do_hausman(self, rest: str) -> None:
        fixed, random = (self.stored[name] for name in rest.split())
        assert fixed["vce"] == random["vce"] == "conventional"
        shared = [name for name in fixed["names"] if name in random["names"] and name != "_cons"]
        first, second = ([e["names"].index(name) for name in shared] for e in (fixed, random))
        d = fixed["b"][first] - random["b"][second]
        spread = fixed["V"][np.ix_(first, first)] - random["V"][np.ix_(second, second)]
        self.r = {"chi2": d @ np.linalg.pinv(spread) @ d}
        self.print(hausman=self.r["chi2"], df=len(shared))

    def do_regress(self, rest: str) -> None:
        if not rest:
            return self.print(regress=self.e["line"], **self.table())
        names, condition, options = self.split(rest)
        outcome, *regressors = names.split()
        constant = not options.startswith("noconstant")
        options = options.removeprefix("noconstant").strip()
        vce = re.fullmatch(r"vce\((\w+)(?: (\w+))?\)", options) if options else None
        assert vce or not options, options
        kind, cluster = (vce[1], vce[2]) if vce else ("", None)
        used = [outcome, *regressors, *([cluster] if cluster else [])]
        if any(self.data[name].dtype == object for name in [outcome, *regressors]):
            raise StataError("no observations")
        gone = np.any([absent(self.data[name].to_numpy()) for name in used], axis=0)
        sample = self.rows(condition) & ~gone
        x = np.column_stack([self.data.loc[sample, regressors], np.ones(sample.sum())])
        kept: list[int] = [len(regressors)] if constant else []
        scaled = x / np.linalg.norm(x, axis=0).clip(min=1e-300)
        for i in range(len(regressors)):
            if np.linalg.matrix_rank(scaled[:, [*kept, i]], tol=1e-9) == len(kept) + 1:
                kept.append(i)
        kept.sort()
        # Scaled, or OLS takes a small column beside a very large one for rounding.
        lengths = np.linalg.norm(x[:, kept], axis=0)
        model = sm.OLS(self.data.loc[sample, outcome].to_numpy(), x[:, kept] / lengths)
        if kind == "cluster":
            groups = pd.factorize(self.data.loc[sample, cluster])[0]
            fit = model.fit(cov_type="cluster", cov_kwds={"groups": groups}, use_t=True)
            df = groups.max()
        else:
            fit, df = model.fit(cov_type=COVARIANCE[kind], use_t=True), model.df_resid
        every = [*regressors, *(["_cons"] if constant else [])]
        self.e = {
            "b": fit.params / lengths,
            "V": fit.cov_params() / np.outer(lengths, lengths),
            "names": [every[i] for i in kept],
            "colnames": [name if i in kept else f"o.{name}" for i, name in enumerate(every)],
            "N": float(sample.sum()),
            "df_r": float(df),
            "rank": float(len(kept)),
            "sample": pd.Series(sample, index=self.data.index),
            "vce": kind,
            "cmd": "regress",
            "line": rest,
            "resid": fit.resid,
            "x": x[:, kept],
            "rss": fit.ssr,
            **({"N_clust": float(df + 1)} if kind == "cluster" else {}),
        }
        if self.current == "work":
            self.used[max(self.runs)] = self.data[sample]
        self.print(regress=rest, **self.table())

    def do_ivregress(self, rest: str) -> None:
        """Written from the methods and formulas of [R] ivregress, which give small's factors as here: n / (n - k), and
        n g / ((n - k) (g - 1)) for g clusters, where regress has n - 1 for n."""
        names, condition, options = self.split(rest)
        outcome, others, endogenous, instruments = re.fullmatch(
            r"2sls (\w+)((?: \w+)*) \((\w+) = ([\w ]+)\)", names
        ).groups()
        others, instruments = others.split(), instruments.split()
        vce = re.fullmatch(r"small(?: vce\((robust|cluster (\w+))\))?", options)
        used = [outcome, *others, endogenous, *instruments]
        if any(self.data[name].dtype == object for name in used):
            raise StataError("no observations")
        sample = self.rows(condition) & self.data[used].notna().all(axis=1).to_numpy()
        data, n = self.data[sample], int(sample.sum())
        assert not vce[2] or not absent(data[vce[2]].to_numpy()).any(), "the manual doesn't say what a missing one does"
        y, one = data[outcome].to_numpy(), np.ones(n)
        x = np.column_stack([data[[endogenous, *others]], one])
        z = np.column_stack([data[[*others, *instruments]], one])
        # Scaled, or least squares takes a small column beside a very large one for rounding.
        held = z[:, independent(z)] / np.linalg.norm(z[:, independent(z)], axis=0)
        fitted = held @ np.linalg.lstsq(held, x, rcond=None)[0]
        kept = [*independent(np.column_stack([one, fitted[:, :-1]]))[1:]]
        kept = [*(i - 1 for i in kept), x.shape[1] - 1]
        x, fitted, k = x[:, kept], fitted[:, kept], len(kept)
        bread = np.linalg.inv(fitted.T @ fitted)
        b = bread @ fitted.T @ y
        resid, df = y - x @ b, n - k
        if not vce[1]:
            v = bread * (resid @ resid) / (n - k)
        else:
            scores, factor = fitted * resid[:, None], n / (n - k)
            if vce[2]:
                scores = pd.DataFrame(scores).groupby(data[vce[2]].to_numpy()).sum().to_numpy()
                df, factor = len(scores) - 1, factor * len(scores) / (len(scores) - 1) * self.ivregress_factor
            v = bread @ scores.T @ scores @ bread * factor
        every = [endogenous, *others, "_cons"]
        self.e = {
            "b": b,
            "V": v,
            "names": [every[i] for i in kept],
            "colnames": [name if i in kept else f"o.{name}" for i, name in enumerate(every)],
            "N": float(n),
            "df_r": float(df),
            "rank": float(k),
            "sample": pd.Series(sample, index=self.data.index),
            "vce": (vce[1] or "unadjusted").split()[0],
            "cmd": "ivregress",
            "resid": resid,
            "iv": {"y": y, "x": x, "held": held, "endogenous": data[endogenous].to_numpy(), "count": len(instruments)},
            **({"N_clust": float(df + 1)} if vce[2] else {}),
        }
        self.used[max(self.runs)] = data
        self.print(ivregress=rest, **self.table())

    def iv_estat(self, rest: str) -> None:
        """[R] ivregress postestimation, after 2SLS with classical or robust SEs."""
        iv, resid, robust = self.e["iv"], self.e["resid"], self.e["vce"] == "robust"
        assert self.e["vce"] in {"unadjusted", "robust"}, "the manual doesn't settle these after clustered SEs"
        held, count = iv["held"], iv["count"]
        n = len(held)
        first = sm.OLS(iv["endogenous"], held).fit()
        if rest == "firststage":
            # held is the other regressors, the instruments and the constant.
            own = np.eye(held.shape[1])[-1 - count : -1]
            f = first.f_test(own)
            rows = np.delete(held, range(held.shape[1] - 1 - count, held.shape[1] - 1), axis=1)
            without = sm.OLS(iv["endogenous"], rows).fit().ssr
            return self.print(firststage=float(f.fvalue), partial=(without - first.ssr) / without)
        if rest == "endogenous":
            fit = sm.OLS(iv["y"], np.column_stack([iv["x"], first.resid])).fit(
                cov_type="HC1" if robust else "nonrobust"
            )
            f, df = float(fit.tvalues[-1] ** 2), n - iv["x"].shape[1] - 1
            name = "regF" if robust else "wu"
            self.r = {name: f, f"p_{name}": stats.f.sf(f, 1, df)}
            return self.print(endogenous=f, df=(1, df))
        assert rest == "overid"
        if count == 1:
            raise StataError("no overidentifying restrictions")
        if not robust:
            statistic = n * sm.OLS(resid, held).fit().rsquared if held.shape[1] else np.nan
        else:
            fitted = np.column_stack([iv["x"][:, 1:], first.fittedvalues])
            extra = held[:, -count:-1]
            left = extra - fitted @ np.linalg.lstsq(fitted, extra, rcond=None)[0]
            scores = left * resid[:, None]
            statistic = n - sm.OLS(np.ones(n), scores).fit().ssr
        name, p = "score" if robust else "sargan", stats.chi2.sf(statistic, count - 1)
        self.r = {name: statistic, f"p_{name}": p, "df": count - 1.0}
        self.print(overid=statistic, df=count - 1, p=p)

    def table(self) -> dict:
        se = np.sqrt(np.diag(self.e["V"]))
        t = self.e["b"] / se
        half = stats.t.isf(0.025, self.e["df_r"]) * se
        p = 2 * stats.t.sf(np.abs(t), self.e["df_r"])
        columns = zip(self.e["names"], self.e["b"], se, t, p, self.e["b"] - half, self.e["b"] + half, strict=True)
        return {"n": self.e["N"], "coefs": {name: values for name, *values in columns}}

    def do_scalar(self, rest: str) -> None:
        if rest.startswith("drop "):
            for name in rest.split()[1:]:
                del self.scalars[name]
            return
        name, _, value = rest.partition(" = ")
        assert name not in self.matrices, "scalars and matrices share their names"
        self.scalars[name] = self.value(value)

    def do_matrix(self, rest: str) -> None:
        if made := re.fullmatch(r"accum (\w+) = (.*)", rest):
            names, condition, options = self.split(made[2])
            assert options == "noconstant" and self.rows(condition).any()
            rows = self.data.loc[self.rows(condition), names.split()].to_numpy(dtype=float)
            self.keep(made[1], rows.T @ rows)
        elif cell := re.fullmatch(r"(\w+)\[([^,]+), ([^,]+)\] = (.*)", rest):
            self.matrices[cell[1]][int(self.value(cell[2])) - 1, int(self.value(cell[3])) - 1] = self.value(cell[4])
        elif names := re.fullmatch(r"svd (\w+) (\w+) (\w+) = (\w+)", rest):
            matrix = self.matrices[names[4]]
            assert matrix.shape[0] >= matrix.shape[1], "matrix has more columns than rows"
            for name, part in zip(names.groups(), np.linalg.svd(matrix, full_matrices=False), strict=False):
                self.keep(name, np.atleast_2d(part).T if name == names[3] else np.atleast_2d(part))
        elif names := re.fullmatch(r"symeigen (\w+) (\w+) = (\w+)", rest):
            matrix = self.matrices[names[3]]
            assert (matrix == matrix.T).all(), "matrix not symmetric"
            values, vectors = np.linalg.eigh(matrix)
            self.keep(names[1], vectors[:, ::-1])
            self.keep(names[2], values[None, ::-1])
        elif names := re.fullmatch(r"(col|row)names (\w+) = (.*)", rest):
            assert len(names[3].split()) == self.matrices[names[2]].shape[names[1] == "col"], "conformability error"
            (self.columns if names[1] == "col" else self.row_names)[names[2]] = names[3].split()
        else:
            name, _, value = rest.partition(" = ")
            own = re.match(r"e\((\w+)\)", value)
            self.keep(name, self.matrix(value))
            if own and own[1] in {"b", "V"}:
                self.columns[name] = self.e["names"]
            if own and own[1] in self.e.get("rows", {}):
                self.row_names[name] = self.e["rows"][own[1]]

    def keep(self, name: str, matrix: np.ndarray) -> None:
        assert name not in self.scalars, "scalars and matrices share their names"
        self.matrices[name] = matrix.copy()
        self.columns.pop(name, None)
        self.row_names.pop(name, None)

    @staticmethod
    def parts(text: str, at: str) -> list[str]:
        """text cut at a character outside parentheses and brackets."""
        depth, found = 0, [""]
        for c in text:
            depth += (c in "([") - (c in ")]")
            if c == at and depth == 0:
                found.append("")
            else:
                found[-1] += c
        return [part.strip() for part in found]

    def matrix(self, text: str):
        """A matrix expression ([P] matrix define), its operators in Stata's order, the loosest first."""
        if len(rows := self.parts(text, "\\")) > 1:
            return np.vstack([self.matrix(part) for part in rows])
        if len(joined := self.parts(text, ",")) > 1:
            return np.hstack([self.matrix(part) for part in joined])
        if len(terms := self.parts(text.replace(" - ", " + -"), "+")) > 1:
            signed = [(-1, term[1:]) if term.startswith("-") else (1, term) for term in terms]
            return sum(sign * self.matrix(term) for sign, term in signed)
        if len(ratio := self.parts(text, "/")) > 1:
            return self.matrix(ratio[0]) / self.value(ratio[1])
        if len(factors := self.parts(text, "*")) > 1:
            product = self.matrix(factors[0])
            for factor in map(self.matrix, factors[1:]):
                scalar = np.ndim(product) == 0 or np.ndim(factor) == 0
                product = product * factor if scalar else product @ factor
            return product
        if text.endswith("'"):
            return self.matrix(text[:-1]).T
        if text.startswith("("):
            return self.matrix(text[1:-1])
        if re.fullmatch(r"[\d.]+", text):
            return float(text)
        if made := re.fullmatch(r"J\((.*)\)", text):
            rows, columns, value = map(self.value, self.parts(made[1], ","))
            return np.full((int(rows), int(columns)), value, dtype=float)
        if inside := re.fullmatch(r"inv\((.*)\)", text):
            return np.linalg.inv(self.matrix(inside[1]))
        if own := re.fullmatch(r"e\((\w+)\)", text):
            return np.atleast_2d(self.e[own[1]])
        if part := re.fullmatch(r"(\w+)\[(.*)\]", text):
            return self.matrices[part[1]][*map(self.span, self.parts(part[2], ","))]
        return self.matrices[text] if text in self.matrices else self.scalars[text]

    def span(self, text: str) -> slice:
        first, dots, last = text.partition("..")
        start = int(self.value(first)) - 1
        return slice(start, start + 1 if not dots else None if last == "." else int(self.value(last)))

    def do_ereturn(self, rest: str) -> None:
        if rest == "display":
            return self.print(ereturn=True, **self.table())
        if own := re.fullmatch(r'local cmd "(\w+)"', rest):
            self.e["cmd"] = own[1]
            return None
        if made := re.fullmatch(r"matrix (\w+) = (\w+), copy", rest):
            self.e[made[1]] = self.matrices[made[2]].copy()
            self.e["rows"] = self.e.get("rows", {}) | {made[1]: self.row_names.get(made[2])}
            return None
        # A post replaces every result, and leaves only what it is given.
        b, v, used, n, df = re.fullmatch(
            r"post (\w+) (\w+),(?: esample\((\w+)\))? obs\((\d+)\) dof\((\d+)\)", rest
        ).groups()
        assert self.columns[b] == self.columns[v], "conformability error"
        assert np.isfinite(self.matrices[v]).all(), "matrix has missing values"
        kept = {"names": self.columns[b], "colnames": self.columns[b]}
        sample = self.data.pop(used) == 1 if used else pd.Series(False, index=self.data.index)
        self.e = kept | {"b": self.matrices[b][0], "V": self.matrices[v], "N": float(n), "df_r": float(df)}
        self.e |= {"sample": sample, "vce": "posted"}

    def do_estimates(self, rest: str) -> None:
        action, name = rest.split()
        if action == "store":
            self.stored[name] = dict(self.e)
        else:
            self.e = dict(self.stored[name])

    def do_predict(self, rest: str) -> None:
        name, option = re.fullmatch(r"double (\w+) if e\(sample\)(?:, (\w+))?", rest).groups()
        assert self.e.get("cmd") == "regress" and name not in self.data
        if option == "leverage":
            # Not for a robust model: [R] regress postestimation.
            assert not self.e["vce"]
            values = (np.linalg.qr(self.e["x"] / np.linalg.norm(self.e["x"], axis=0))[0] ** 2).sum(axis=1)
        else:
            values = self.e["resid"] if option == "residuals" else self.e["x"] @ self.e["b"]
        self.data[name] = np.nan
        self.data.loc[self.e["sample"], name] = values

    def do_estat(self, rest: str) -> None:
        if self.e.get("cmd") == "ivregress":
            return self.iv_estat(rest)
        if self.e["vce"]:
            raise StataError("estat hettest isn't appropriate after robust or clustered estimation")
        names = re.fullmatch(r"hettest(.*), (?:rhs )?iid", rest)[1].split()
        assert names or ", rhs iid" in rest
        z = sm.add_constant(self.data.loc[self.e["sample"], names]) if names else self.e["x"]
        z = np.asarray(z)
        df = np.linalg.matrix_rank(z / np.linalg.norm(z, axis=0)) - 1
        chi2 = len(z) * sm.OLS(self.e["resid"] ** 2, z).fit().rsquared
        self.r = {"chi2": chi2, "df": float(df), "p": stats.chi2.sf(chi2, df)}
        self.print(hettest=chi2, df=df, p=self.r["p"])

    def weights(self, text: str) -> np.ndarray:
        """A sum of coefficients, each with its weight, as a row over the model's."""
        row = np.zeros(len(self.e["b"]))
        parts = re.findall(r"([-+]?) ?(-?[\d.e-]+)\*_b\[(\w+)\]", text)
        assert "".join(f"{sign}{weight}*_b[{name}]" for sign, weight, name in parts) == text.replace(" ", "")
        for sign, weight, name in parts:
            row[self.e["names"].index(name)] += float(weight) * (-1 if sign == "-" else 1)
        return row

    def do_test(self, rest: str) -> None:
        if rest.startswith("("):
            pairs = [part.split(" = ") for part in re.findall(r"\(([^()]*)\)", rest)]
            rows, values = [self.weights(left) for left, _ in pairs], np.array([float(right) for _, right in pairs])
        else:
            # A regressor the model left out is a restriction that Stata drops.
            assert set(rest.split()) <= {name.removeprefix("o.") for name in self.e["colnames"]}
            rows = [np.array([1.0 * (name == own) for own in self.e["names"]]) for name in rest.split()]
            values = np.zeros(len(rows))
        rows, df = np.array(rows), self.e["df_r"]
        gap, spread = rows @ self.e["b"] - values, rows @ self.e["V"] @ rows.T
        scale = np.sqrt(np.diag(spread)).clip(min=1e-300)
        gap, spread = gap / scale, spread / np.outer(scale, scale)
        rank = np.linalg.matrix_rank(spread, tol=1e-9)
        f = gap @ np.linalg.pinv(spread, rcond=1e-9) @ gap / rank if rank else np.nan
        p = stats.f.sf(f, rank, df) if rank else np.nan
        self.r = {"F": f, "p": p, "df": float(rank), "df_r": df, "drop": float(self.drops or rank < len(rows))}
        self.print(test=f, p=p, df=rank, df_r=df)

    def do_lincom(self, rest: str) -> None:
        row = self.weights(rest)
        self.r = {"estimate": row @ self.e["b"], "se": np.sqrt(row @ self.e["V"] @ row), "df": self.e["df_r"]}


def real(text: str | float) -> float:
    """Blanks around a number make it missing here, since the manual doesn't say that Stata ignores them."""
    try:
        value = float(text) if re.fullmatch(r"[-+.\deE]+", str(text)) else np.nan
        return value if abs(value) <= MAX_DOUBLE else np.nan
    except ValueError:
        return np.nan


def independent(columns: np.ndarray, sizes: np.ndarray | None = None) -> list[int]:
    """The columns that no earlier one makes collinear, sizes being the lengths that rounding is judged against."""
    scale = np.linalg.norm(columns, axis=0) if sizes is None else sizes * np.sqrt(len(columns))
    scaled, kept = columns / scale.clip(min=1e-300), []
    for i in range(columns.shape[1]):
        if np.linalg.matrix_rank(scaled[:, [*kept, i]], tol=1e-9) == len(kept) + 1:
            kept.append(i)
    return kept


def as_utf8(text: str) -> str:
    return text.encode("latin-1").decode(errors="surrogateescape")


# The digits %w.0g holds for a number of any size: %21.0g's exponent and sign take the rest of its width.
GENERAL = {"9": 7, "21": 13}


def formatted(number: float, form: str) -> str:
    width, digits, kind, commas = re.fullmatch(r"%(\d+)\.(\d+)([efg])(c?)", form).groups()
    return format(number, f">{width}{commas and ','}.{GENERAL[width] if kind == 'g' else digits}{kind}")


def held(value):
    """A result that isn't a number, or is too large for one, is missing."""
    return np.where(np.abs(value) <= MAX_DOUBLE, value, np.nan)[()]


class Expression:
    """Recursive descent over Stata's operators, the loosest first: |, &, comparisons, + -, * /, unary, ^."""

    def __init__(self, stata: Stata, tokens: list[re.Match]) -> None:
        self.stata, self.tokens, self.at = stata, tokens, 0

    def peek(self) -> str | None:
        return self.tokens[self.at]["op"] if self.at < len(self.tokens) else None

    def take(self, op: str) -> None:
        assert self.peek() == op, f"expected {op}"
        self.at += 1

    def whole(self):
        value = self.either()
        assert self.at == len(self.tokens), "text after the expression"
        return value

    def level(self, ops: dict, below):
        left = below()
        while (op := self.peek()) in ops:
            self.at += 1
            left = ops[op](left, below())
        return left

    def either(self):
        return self.level({"|": lambda a, b: ((a != 0) | (b != 0)) * 1.0}, self.both)

    def both(self):
        return self.level({"&": lambda a, b: ((a != 0) & (b != 0)) * 1.0}, self.compared)

    def compared(self):
        ops = {"==": np.equal, "!=": np.not_equal, "<": np.less, "<=": np.less_equal}
        ops |= {">": np.greater, ">=": np.greater_equal}
        return self.level({op: lambda a, b, f=f: self.compare(f, a, b) for op, f in ops.items()}, self.added)

    @staticmethod
    def compare(function, a, b):
        if is_text(a) != is_text(b):
            raise StataError("type mismatch")
        if is_text(a):
            return np.asarray(function(np.asarray(a, dtype=object), np.asarray(b, dtype=object)), dtype=float)
        return function(np.where(np.isnan(a), np.inf, a), np.where(np.isnan(b), np.inf, b)) * 1.0

    def added(self):
        return self.level({"+": lambda a, b: a + b, "-": lambda a, b: a - b}, self.multiplied)

    def multiplied(self):
        return self.level({"*": lambda a, b: held(a * b), "/": lambda a, b: held(a / b)}, self.signed)

    def signed(self):
        if self.peek() in {"-", "+", "!"}:
            op = self.peek()
            self.at += 1
            value = self.signed()
            return {"-": lambda: -value, "+": lambda: value, "!": lambda: (value == 0) * 1.0}[op]()
        return self.level({"^": self.raised}, self.atom)

    @staticmethod
    def raised(a, b):
        with np.errstate(divide="ignore", over="ignore", invalid="ignore"):
            return held(np.power(np.asarray(a, dtype=float), b))

    def atom(self):
        token = self.tokens[self.at]
        self.at += 1
        if token["text"]:
            return token["compound"] if token["compound"] is not None else token["plain"]
        if token["number"]:
            return np.nan if token["number"] == "." else float(token["number"])
        if token["op"] == "(":
            value = self.either()
            self.take(")")
            return value
        name = token["name"]
        assert name, f"unexpected {token[0]!r}"
        if name in {"_b", "_se"}:
            self.at += 3
            place = self.stata.e["names"].index(self.tokens[self.at - 2]["name"])
            return self.stata.e["b"][place] if name == "_b" else np.sqrt(self.stata.e["V"][place, place])
        if self.peek() == "[" and name in self.stata.matrices:
            self.take("[")
            row = self.either()
            self.take(",")
            column = self.either()
            self.take("]")
            return self.stata.matrices[name][int(row) - 1, int(column) - 1]
        if self.peek() == "[":
            self.take("[")
            row = self.either()
            self.take("]")
            # Row 0 or none is a missing value ([U] 13.7).
            return self.variable(name)[int(row) - 1] if row > 0 else ""
        if self.peek() != "(":
            return self.variable(name)
        self.take("(")
        if name in {"e", "r", "c"}:
            key = self.tokens[self.at]["name"]
            self.at += 1
            self.take(")")
            return self.result(name, key)
        if name == "frval":
            link, column = (self.tokens[self.at + i]["name"] for i in (0, 2))
            self.at += 3
            self.take(")")
            return self.stata.frames[link].data[column].to_numpy()
        if name in {"colnumb", "rownumb", "rowsof", "colsof", "trace"}:
            matrix = self.tokens[self.at]["name"]
            self.at += 1
            if name in {"rowsof", "colsof", "trace"}:
                self.take(")")
                found = {"rowsof": len, "colsof": lambda m: m.shape[1], "trace": np.trace}[name]
                return float(found(self.stata.matrices[matrix]))
            self.take(",")
            found = self.either()
            self.take(")")
            names = (self.stata.columns if name == "colnumb" else self.stata.row_names)[matrix]
            return names.index(found) + 1.0 if found in names else np.nan
        arguments = []
        while self.peek() != ")":
            arguments.append(self.either())
            if self.peek() == ",":
                self.at += 1
        self.take(")")
        return getattr(self, f"fn_{name}")(*arguments)

    def variable(self, name: str):
        data = self.stata.data
        if name in data.columns:
            return data[name].to_numpy()
        if name in self.stata.scalars:
            return self.stata.scalars[name]
        system = {"_N": float(len(data)), "_n": np.arange(1.0, len(data) + 1), "_rc": float(self.stata.rc)}
        assert name in system, f"{name} not found"
        return system[name]

    def result(self, kind: str, key: str):
        if kind == "c":
            return {"k": float(len(self.stata.data.columns)), "smallestdouble": 2.0**-1022}[key]
        if key == "sample":
            return self.stata.e["sample"].to_numpy(dtype=float)
        if key == "drop":
            return self.stata.r.get(key, np.nan)  # which only test leaves
        return (self.stata.e if kind == "e" else self.stata.r)[key]

    def fn_missing(self, *values):
        return np.any(np.broadcast_arrays(*map(absent, values)), axis=0) * 1.0

    def fn_inlist(self, x, *values):
        assert len(values) < (10 if is_text(x) else 250)
        return np.any([self.compare(np.equal, x, value) != 0 for value in values], axis=0) * 1.0

    def fn_cond(self, test, yes, no):
        if np.ndim(test) == 0:
            return yes if test != 0 else no
        return np.where(test != 0, yes, no).astype(object if is_text(yes) else float)

    def fn_ln(self, x):
        return np.log(np.where(np.asarray(x) > 0, x, np.nan))

    def fn_sqrt(self, x):
        return np.sqrt(x)

    def fn_max(self, *values):
        """Missing ones are left out ([FN] Mathematical functions)."""
        return np.fmax.reduce(values)

    def fn_min(self, *values):
        return np.fmin.reduce(values)

    def fn_exp(self, x):
        with np.errstate(over="ignore"):
            return held(np.exp(x))

    def fn_expm1(self, x):
        with np.errstate(over="ignore"):
            return held(np.expm1(x))

    def fn_chi2tail(self, df, x):
        return stats.chi2.sf(x, df)

    def fn_wordcount(self, text):
        return float(len(text.split()))

    def fn_word(self, text, place):
        words = text.split()
        return words[int(place) - 1] if 1 <= place <= len(words) else ""

    def fn_date(self, x, mask):
        """Days since 1960 of a year, a month and a day; missing for a day no calendar has."""
        assert mask == "YMD"

        def days(text: str) -> float:
            try:
                return float((date.fromisoformat(text) - date(1960, 1, 1)).days)
            except ValueError:
                return np.nan

        return self.each(days, x, float)

    def fn_floor(self, x):
        return np.floor(x)

    def fn_abs(self, x):
        return np.abs(x)

    def fn_float(self, x):
        return float(np.float32(x))

    def fn_ttail(self, df, t):
        return stats.t.sf(t, df)

    def fn_rnormal(self):
        return self.stata.drawn.normal(size=len(self.stata.data))

    def fn_invttail(self, df, p):
        return stats.t.isf(p, df)

    def fn_t(self, df, t):
        return stats.t.cdf(t, df)

    def each(self, function, x, kind=object):
        if not is_text(x):
            raise StataError("type mismatch")
        return function(x) if np.ndim(x) == 0 else np.array([function(v) for v in x], dtype=kind)

    def fn_strofreal(self, x, form):
        written = ["." if np.isnan(v) else formatted(v, form) for v in np.atleast_1d(x)]
        return written[0] if np.ndim(x) == 0 else np.array(written, dtype=object)

    def fn_real(self, x):
        return self.each(real, x, float)

    def fn_strtrim(self, x):
        return self.each(lambda v: v.strip(" "), x)

    def fn_ustrtrim(self, x):
        return self.each(str.strip, x)

    def fn_strlower(self, x):
        return self.each(str.lower, x)

    def fn_ustrregexm(self, x, pattern):
        return self.each(lambda v: float(bool(re.search(pattern, v))), x, float)

    def fn_ustrregexra(self, x, pattern, by):
        return self.each(lambda v: re.sub(pattern, by, v), x)

    def fn_strpos(self, x, inside):
        return self.each(lambda v: float(v.find(inside) + 1), x, float)

    def fn_char(self, code):
        # A byte that is no character by itself.
        return chr(int(code) + (0xDC00 if code > 127 else 0))

    def fn_uchar(self, code):
        return chr(int(code))

    def fn_subinstr(self, x, old, new, count):
        assert np.isnan(count)
        return self.each(lambda v: v.replace(old, new), x)

    def fn_maxdouble(self):
        return MAX_DOUBLE

    def fn_mindouble(self):
        return -MAX_DOUBLE

    def fn_fileread(self, path):
        return (self.stata.folder / path).read_bytes().decode("utf-8", errors="surrogateescape")

    def fn_substr(self, x, start, length):
        end = None if np.isnan(length) else int(start + length) - 1
        return self.each(lambda v: v[int(start) - 1 : end], x)

    def fn_ustrfrom(self, x, encoding, mode):
        return self.each(lambda v: v.encode(errors="surrogateescape").decode(encoding), x)
