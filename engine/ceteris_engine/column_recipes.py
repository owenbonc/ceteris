"""What each column of a frame is built from (5.1): the log, power, product, rescale or dummy of the others that it equals
row by row. And how near two columns must be to count as equal, within what rounding and storage moved, which rule 5's own
check (built_from) reads too."""

from collections.abc import Iterator
from itertools import product
from typing import Any

import numpy as np
import pandas as pd

from .contracts import ColumnKind, ColumnMeta, ColumnRecipe, Table
from .io import FEW_CATEGORIES, inferred_kind

# shortcut: the Data step's labels miss a recipe whose columns are present together on none of the screened rows, so
# the user names it (5.1); rule 5's own check (built_from) reads every row. Screen more rows if real files miss one.
_SCREEN_ROWS = 256
# shortcut: the Data step's labels seek products among the first 60 number columns only (1,770 pairs, about 0.2 s in
# Pyodide), so a wider file's later products are named by hand (5.1); rule 5's own check (built_from) reads every
# column. Raise it if wide files load well inside P0.3's limits.
_PRODUCT_INPUTS = 60
# A first pass on this many of the screened rows, which rules out most forms at a fraction of the cost.
_QUICK_ROWS = 16
# Four rounding steps of a single-precision float, which wooldridge's files and many .dta files store numbers as.
_SINGLE = 2.0**-22
# Two of a double's.
_DOUBLE = 2.0**-52
# A column spans this many steps before the step between its values says what they were rounded to.
_STEPS = 100
# With fewer values than this a column is codes, which storage in single precision keeps.
_CODES = 10
_MOST_STEPS_IN_A_GAP = 20_000
_DIFFERENCES_READ = 50
_FEW_VALUES = 60


def column_meta(table: Table) -> list[ColumnMeta]:
    """Each column's inferred kind, the recipe it equals row by row (5.1) and its description, in the frame's column
    order. A column whose recipe is a log has the kind log."""
    kinds = {name: inferred_kind(table.frame[name]) for name in table.frame.columns}
    recipes = _recipes(table.frame, kinds)
    meta = []
    for name in table.frame.columns:
        column: ColumnMeta = {"name": name, "kind": kinds[name]}
        if name in recipes:
            column |= {"kind": "log"} if recipes[name]["kind"] == "log" else {}
            column["recipe"] = recipes[name]
        if name in table.descriptions:
            column["description"] = table.descriptions[name]
        meta.append(column)
    return meta


def _recipes(frame: pd.DataFrame, kinds: dict[str, ColumnKind]) -> dict[str, ColumnRecipe]:
    """The recipe each column equals row by row, comparing columns only and never with an outcome (rule 4): a numeric
    column's log, power, rescale or product of others, a binary column's dummy for a category or a combination of two.
    Rows where an input is missing don't count; a constant column, or one only equal to another, gets none."""
    distinct = {name: _distinct(frame[name]) for name, kind in kinds.items() if kind not in ("date", "text")}
    numeric = [name for name, kind in kinds.items() if kind == "numeric" and distinct[name] > 1]
    binary = [name for name, kind in kinds.items() if kind == "binary" and distinct[name] > 1]
    found: dict[str, ColumnRecipe] = {
        y: {"kind": "log", "inputs": [x], "params": {}} for y, x in _logs(frame[numeric]).items()
    }
    found |= _arithmetic(frame, [name for name in numeric if name not in found], numeric + binary)
    return found | _dummies(frame, kinds, distinct, binary)


def _distinct(values: pd.Series) -> int:
    """How many different values a column holds, or only its first rows when that is past FEW_CATEGORIES."""
    first = values.head(1000).nunique()
    return first if first > FEW_CATEGORIES else values.nunique()


def _logs(numeric: pd.DataFrame) -> dict[str, str]:
    values = numeric.to_numpy(dtype=float, na_value=np.nan)
    screen = values[screened_rows(len(values))]
    places = _decimal_places(screen)
    found: dict[str, str] = {}
    for x in range(values.shape[1]):
        fits, evidence = _log_fits(screen, places, screen[:, [x]], places[[x]])
        for y in np.flatnonzero(fits & evidence):
            if numeric.columns[y] not in found and _is_log_of(values[:, [y]], values[:, [x]]):
                found[numeric.columns[y]] = numeric.columns[x]
    return found


def _is_log_of(y: np.ndarray, x: np.ndarray) -> bool:
    fits, _ = _log_fits(y, _decimal_places(y), x, _decimal_places(x))
    both = np.isfinite(y) & (x > 0)
    return bool(fits[0]) and np.unique(x[both]).size > 1


def _log_fits(
    y: np.ndarray, y_places: np.ndarray, x: np.ndarray, x_places: np.ndarray
) -> tuple[np.ndarray, np.ndarray]:
    with np.errstate(divide="ignore", invalid="ignore"):
        log_x = np.log(np.where(x > 0, x, np.nan))
        # log(x) moves most, by -log(1 - h/x), when x was rounded up by its half unit h.
        tolerance = (
            _half_unit(y_places, whole=0.0) - np.log1p(-_half_unit(x_places, whole=0.5) / x) + _SINGLE * (np.abs(y) + 1)
        )
    both = np.isfinite(y) & np.isfinite(log_x)
    return ((np.abs(y - log_x) <= tolerance) | ~both).all(axis=0), both.any(axis=0)


def _dummies(
    frame: pd.DataFrame, kinds: dict[str, ColumnKind], distinct: dict[str, int], targets: list[str]
) -> dict[str, ColumnRecipe]:
    """Each binary target that is 1 exactly where one column takes one category, or two categorical or binary columns
    one combination, among the rows where they and it are present. One column may also be a numeric one with few
    values, such as a code."""
    sources = [name for name, count in distinct.items() if 1 < count <= FEW_CATEGORIES]
    if not sources:
        return {}
    codes = {name: pd.factorize(frame[name]) for name in sources}
    position = {name: i for i, name in enumerate(sources)}
    matrix = np.column_stack([codes[name][0] for name in sources])
    found: dict[str, ColumnRecipe] = {}
    for target in targets:
        y = frame[target].to_numpy(dtype=float, na_value=np.nan)
        # The category each source takes on every row where the target is 1, when it takes only one there.
        on = matrix[y == 1]
        low = on.min(axis=0, where=on >= 0, initial=np.iinfo(on.dtype).max)
        high = on.max(axis=0, where=on >= 0, initial=-1)
        held = {
            name: high[i] for i, name in enumerate(sources) if name != target and high[i] >= 0 and low[i] == high[i]
        }
        if not held:
            continue
        names = list(held)
        zeros = np.flatnonzero(y == 0)
        rows = zeros[screened_rows(zeros.size)]
        hits = (matrix[np.ix_(rows, [position[name] for name in names])] == [held[name] for name in names]).astype(
            np.float32
        )
        never_together = hits.T @ hits == 0
        index = {name: i for i, name in enumerate(names)}
        # A binary column's own 1 would make the target equal to it, which is no recipe (5.1).
        singles = [
            (name,)
            for name in held
            if not (kinds[name] == "binary" and codes[name][1][held[name]] == 1)
            and never_together[index[name], index[name]]
        ]
        paired = [index[name] for name in held if kinds[name] != "numeric"]
        pairs = [
            (names[paired[i]], names[paired[j]])
            for i, j in np.argwhere(np.triu(never_together[np.ix_(paired, paired)], 1))
        ]
        for chosen in [*singles, *pairs]:
            if _only_where(y, [(codes[name][0], held[name]) for name in chosen]):
                values = [_plain(codes[name][1][held[name]]) for name in chosen]
                found[target] = {"kind": "dummies", "inputs": list(chosen), "params": {"values": values}}
                break
    return found


def _only_where(y: np.ndarray, categories: list[tuple[np.ndarray, int]]) -> bool:
    """Whether y is 0 on every row where the inputs are present and outside the combination, and there is such a row."""
    present = np.isfinite(y) & np.all([codes >= 0 for codes, _ in categories], axis=0)
    inside = np.all([codes == code for codes, code in categories], axis=0)
    return (present & inside).any() and not (present & inside & (y == 0)).any() and (present & ~inside).any()


def _plain(value: Any) -> Any:
    return value.item() if isinstance(value, np.generic) else value


def _arithmetic(frame: pd.DataFrame, targets: list[str], inputs: list[str]) -> dict[str, ColumnRecipe]:
    """Each target equal row by row to a square, cube, product or constant multiple of inputs, preferred in that
    order and then in file order, but for a form of its own multiple, which comes last: tried on a handful of rows,
    then on the screened rows, then on every row. None is built from itself through a power."""
    values = frame[inputs].to_numpy(dtype=float, na_value=np.nan)
    rows = screened_rows(len(values))
    screen, errors = values[rows], rounding_errors(values[rows])
    quick = slice(None, None, max(1, -(-len(rows) // _QUICK_ROWS)))
    columns = np.array([inputs.index(name) for name in targets], dtype=int)
    width = min(len(inputs), _PRODUCT_INPUTS)
    forms = [(power - 2, (j,), f"power{power}") for j in range(len(inputs)) for power in (2, 3)]
    forms += [(2, (a, b), "product") for a in range(width) for b in range(a + 1, width)]
    forms += [(3, (j,), "rescale") for j in range(len(inputs))]
    candidates: list[list[tuple[int, tuple[int, ...], str]]] = [[] for _ in targets]
    for rank, used, kind in forms:
        fits = _fitting(screen[quick], errors[quick], columns, kind, used, evidence=False)
        if fits.size:
            for t in fits[_fitting(screen, errors, columns[fits], kind, used)]:
                candidates[t].append((rank, used, kind))

    full = np.empty(values.shape)

    def fitted(column: int, ranked: list[tuple[int, tuple[int, ...], str]]) -> Iterator[ColumnRecipe]:
        multiples = {used[0] for _, used, kind in ranked if kind == "rescale"}
        # A column of two values equals its multiple's square too, and the multiple is what holds for any others.
        for _, used, kind in sorted(ranked, key=lambda f: (f[2] != "rescale" and not multiples.isdisjoint(f[1]), f)):
            needed = [column, *used]
            full[:, needed] = rounding_errors(values[:, needed])
            present = np.isfinite(values[:, needed]).all(axis=1)
            # Each input takes two values where all are present, so the data can tell the recipe apart.
            if (
                all(np.unique(values[present, i]).size > 1 for i in used)
                and _fitting(values, full, [column], kind, used, distinct=True).size
            ):
                yield _recipe(kind, [inputs[i] for i in used], values[:, needed[:2]], full[:, needed[:2]])

    found: dict[str, ColumnRecipe] = {}
    # Products last: a column equals its square times its reciprocal, and only the square says how it was made.
    for products in (False, True):
        for target, column, ranked in zip(targets, columns, candidates, strict=True):
            if target in found:
                continue
            for recipe in fitted(column, ranked):
                if recipe["kind"] == "interaction" and not products:
                    break
                if not _from_its_power(target, recipe, found):
                    found[target] = recipe
                    break
    return found


def _from_its_power(target: str, recipe: ColumnRecipe, found: dict[str, ColumnRecipe]) -> bool:
    """Whether recipe builds target, through found's, from a power that is itself built from target."""
    left, reached = [(name, False) for name in recipe["inputs"]], set()
    while left:
        name, power = step = left.pop()
        if step == (target, True):
            return True
        if name in found and step not in reached:
            reached.add(step)
            left += [(source, power or found[name]["kind"] == "power") for source in found[name]["inputs"]]
    return False


def _fitting(
    sample: np.ndarray,
    errors: np.ndarray,
    columns,
    kind: str,
    used: tuple[int, ...],
    *,
    evidence: bool = True,
    distinct: bool = False,
) -> np.ndarray:
    """The positions among columns whose values equal the recipe of the inputs on every row of the sample where both
    are present, within their rounding: on one at least, given evidence; and, when distinct, equal to none of the
    inputs, which only every row can show (a column equal to another is no recipe, 5.1)."""
    y, y_error = sample[:, columns], errors[:, columns]
    xs = [(sample[:, i], errors[:, i]) for i in used]
    if kind == "rescale":
        f, spread, multiple = rescale(y, y_error, *xs[0])
        fits = matches(y, y_error, f, spread, evidence=evidence) & multiple
    elif kind == "product":
        fits = matches(y, y_error, *_product(*xs[0], *xs[1]), evidence=evidence)
    else:
        fits = matches(y, y_error, *power_of(*xs[0], int(kind.removeprefix("power"))), evidence=evidence)
    for x, error in xs if distinct else ():
        fits &= ~matches(y, y_error, x[:, None], error[:, None])
    return np.flatnonzero(fits)


def _recipe(kind: str, names: list[str], pair: np.ndarray, errors: np.ndarray) -> ColumnRecipe:
    """pair, errors: the column and its first input, and how far rounding moved each."""
    if kind == "rescale":
        c, dc, _ = _multiple(pair[:, :1], errors[:, :1], pair[:, 1], errors[:, 1])
        return {"kind": "rescale", "inputs": names, "params": {"factor": _simplest(c[0], dc[0])}}
    if kind == "product":
        return {"kind": "interaction", "inputs": names, "params": {}}
    return {"kind": "power", "inputs": names, "params": {"power": int(kind.removeprefix("power"))}}


def screened_rows(rows: int) -> np.ndarray:
    return np.unique(np.linspace(0, rows - 1, min(rows, _SCREEN_ROWS)).astype(int))


def rounding_errors(values: np.ndarray, *, steps: bool = False, steps_only: bool = False) -> np.ndarray:
    """How far each stored value can be from the one computed (5.1), read from the digits its column holds and not from
    how far from zero they lie. steps: read from the step between a column's values too, but for whole numbers in steps
    of 1. steps_only: read from that step alone, whole numbers too, so that it is the same in any units (P2.3)."""
    errors = np.empty(values.shape)
    halves = np.zeros(values.shape[1]) if steps_only else _half_unit(_decimal_places(values), whole=0.0)
    for i, half in enumerate(halves):
        errors[:, i] = _error(values[:, i], half, steps, steps_only)
    return errors


def _error(x: np.ndarray, half: float, steps: bool, steps_only: bool) -> np.ndarray:
    here = np.sort(x[np.isfinite(x)])  # np.unique, called often below, is faster on sorted values
    if not here.size:
        return np.zeros(x.size)
    size, middle, span = np.abs(x), np.median(here), np.ptp(here)
    with np.errstate(over="ignore"):
        single = here.astype(np.float32)
    step, finest = _step(here), float(np.spacing(np.abs(single).max()))
    distinct = np.unique(here).size
    wide, blurred = distinct >= _CODES, False
    if steps_only:
        # Up to single precision's own step, at the number's size or 16 times the spread, a coarser one may be hidden.
        away = np.abs(here - middle)
        own = _SINGLE * max(np.abs(here).max(), 8 * (away.max() + away.mean()))
        hidden, by_size = (0.0, False) if step > own else _blurred_step(here)
        grid, blurred = max(step, hidden), by_size and hidden > step
        half = grid / 2 if wide or grid * _STEPS <= span else 0.0
    elif step and ((steps and step * _STEPS <= span and abs(step - 1) > 1e-9) or (step == finest and wide)):
        half = max(half, step / 2)
    worked = 4 * _SINGLE * (np.abs(x - middle) + np.abs(here - middle).mean())
    # Stored in single precision: within what nine printed digits leave, and no two values made one. Numbers in steps as
    # wide as single's own lost no more to it.
    stored = step < finest and (np.abs(here - single) <= 2.0**-27 * np.abs(here)).all()
    # Steps that show only through its blur were stored in it, whatever units the values are in now.
    if blurred or (stored and np.unique(single).size == distinct):
        worked = np.maximum(worked, _SINGLE * size)
    return half + worked + _DOUBLE * size


def _blurred_step(here: np.ndarray) -> tuple[float, bool]:
    """_step of values that were then stored in single precision, and may since have been put in other units or at
    another level, 0 when it doesn't show in _CODES of them; and whether the blur is a share of each value's size."""
    values = np.unique(here)
    if values.size < _CODES:
        return 0.0, False
    away = np.abs(values - np.median(here))
    # One rounding to single, as stored, or a second, as rescaled, is a share of the number. A level added since hides
    # that number, and one up to about 16 times the spread is allowed for.
    size, level = np.abs(values), away + away.mean()
    once, twice = _SINGLE / 4 * size, _SINGLE / 2 * size
    errors = (once, twice, *(k * _SINGLE * level + _DOUBLE * size for k in (1, 4)))
    starts = size.argmin(), values.size // 2
    apart = np.concatenate([np.diff(values), *(np.abs(values - values[start]) for start in starts)])
    order = apart.argsort()
    steps = [_divided(values, error, starts, apart, order) for error in errors]
    # The least error that shows the step, since one too small shows a finer one.
    return next((step, i < 2) for i, step in enumerate(steps) if 2 * step >= max(steps))


def _divided(
    values: np.ndarray, error: np.ndarray, starts: tuple[int, ...], apart: np.ndarray, order: np.ndarray
) -> float:
    """The largest whole part of one gap between neighbours that every difference is a whole multiple of, each value
    within its error, by trying each: with errors this near the step, the remainders _step takes would lose it. apart:
    those gaps, then how far each value is from each of starts; order: from the least apart to the most."""
    gaps, blur = apart[: values.size - 1], error[1:] + error[:-1]
    finest = np.maximum(4 * blur, gaps / _MOST_STEPS_IN_A_GAP)
    gap = finest.argmin()
    least_told = 4 * np.partition(blur, _CODES - 2)[_CODES - 2]
    parts = np.arange(1, int(gaps[gap] / max(finest[gap], least_told)) + 1)
    low, high = (gaps[gap] - blur[gap]) / parts, (gaps[gap] + blur[gap]) / parts
    blurs = np.concatenate([blur, *(error + error[start] for start in starts)])
    lengths = np.geomspace(gaps[gap], apart[order[-1]], _DIFFERENCES_READ)
    of_every_length = np.searchsorted(apart[order], lengths).clip(max=order.size - 1)
    read = order[np.union1d(of_every_length, np.arange(min(_DIFFERENCES_READ, order.size)))]
    # Among few values, learning only where one whole number of times fits can leave many parts: each is then followed.
    passes = (1, _MOST_STEPS_IN_A_GAP) if values.size <= _FEW_VALUES else (1,)
    for followed, j in product(passes, read):
        short, long = apart[j] - blurs[j], apart[j] + blurs[j]
        if short <= 0:
            continue
        least = np.ceil(short / high)
        counts = np.clip(np.floor(long / low) - least + 1, 0, _MOST_STEPS_IN_A_GAP).astype(int)
        if counts.sum() > followed:
            sure, some = counts == 1, counts > 0
            low[sure] = np.maximum(low[sure], short / least[sure])
            high[sure] = np.minimum(high[sure], long / least[sure])
            low, high = low[some], high[some]
        else:
            each = np.repeat(np.arange(low.size), counts)
            times = least[each] + np.arange(each.size) - np.searchsorted(each, each)
            low, high = np.maximum(low[each], short / times), np.minimum(high[each], long / times)
    if not low.size:
        return 0.0
    step, off = (low[0] + high[0]) / 2, (high[0] - low[0]) / 2
    times = np.round(apart / step)
    # A difference whose number of steps is unsure, as across a wide hole, is no evidence either way.
    told = (4 * np.maximum(blurs, times * off) < step) & (times > 0)
    if told[: gaps.size].sum() < _CODES - 1:
        return 0.0
    return float(step) if (np.abs(apart - times * step) <= blurs + times * off).all() else 0.0


def _step(here: np.ndarray) -> float:
    """The largest number that every difference between the values is a whole multiple of, in any units; 0 when there is
    none that a double's rounding shows. Euclid's algorithm on the gaps between neighbours, whose remainders rounding
    reaches least, then the differences that number divides surely, each farther than the last, for its digits."""
    values = np.unique(here)
    rounding = 4 * _DOUBLE * np.abs(values).max()
    gaps = np.diff(values)
    apart = np.concatenate([gaps, values - values[0]])
    left = gaps[gaps > rounding]
    errors = np.full(left.size, rounding)
    if not left.size:
        return 0.0
    while True:
        step, error = left[left.argmin()], errors[left.argmin()]
        if step <= 8 * error:
            return 0.0
        times = np.round(left / step)
        rest, errors = np.abs(left - times * step), errors + times * error
        more = rest > errors
        if not more.any():
            break
        left, errors = np.append(rest[more], step), np.append(errors[more], error)
    while True:
        far = apart[apart / step < step / error / 4].max()
        times = np.round(far / step)
        if not times or rounding / times >= error:
            break
        step, error = far / times, rounding / times
    return float(step) if (np.abs(apart - step * np.round(apart / step)) <= rounding).all() else 0.0


def matches(
    y: np.ndarray, y_error: np.ndarray, f: np.ndarray, spread: np.ndarray, *, evidence: bool = True
) -> np.ndarray:
    """Per column of y, whether it is f to within both roundings on every row where both are present, and, given
    evidence, on one at least. Without it only a real mismatch fails, so a check on some rows rejects nothing true."""
    with np.errstate(invalid="ignore"):
        close = np.abs(y - f) <= y_error + spread
    both = np.isfinite(y) & np.isfinite(f)
    fits = (close | ~both).all(axis=0)
    return fits & both.any(axis=0) if evidence else fits


def power_of(x: np.ndarray, error: np.ndarray, power: int) -> tuple[np.ndarray, np.ndarray]:
    size = np.abs(x)
    return (x**power)[:, None], ((size + error) ** power - size**power)[:, None]


def _product(a: np.ndarray, a_error: np.ndarray, b: np.ndarray, b_error: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    size_a, size_b = np.abs(a), np.abs(b)
    return (a * b)[:, None], ((size_a + a_error) * (size_b + b_error) - size_a * size_b)[:, None]


def _multiple(y: np.ndarray, y_error: np.ndarray, x: np.ndarray, error: np.ndarray) -> tuple[np.ndarray, ...]:
    """Per column of y, the multiple c of x read where |x| is largest, how far off rounding can make it, and whether
    the two are present together on some row."""
    both = np.isfinite(y) & (np.isfinite(x) & (x != 0))[:, None]
    row = np.where(both, np.abs(x)[:, None], -1).argmax(axis=0)
    at = row, np.arange(y.shape[1])
    with np.errstate(divide="ignore", invalid="ignore"):
        c = y[at] / x[row]
        dc = (y_error[at] + np.abs(c) * error[row]) / (np.abs(x[row]) - error[row])
    return c, dc, both.any(axis=0)


def rescale(y: np.ndarray, y_error: np.ndarray, x: np.ndarray, error: np.ndarray) -> tuple[np.ndarray, ...]:
    """Per column of y, c times x, the spread c's error allows, and, where the two are present together, whether c is
    a multiple other than 0 and 1."""
    c, dc, together = _multiple(y, y_error, x, error)
    error = error[:, None]
    with np.errstate(invalid="ignore"):
        spread = np.abs(c) * error + (np.abs(x)[:, None] + error) * dc
        return c * x[:, None], spread, ~together | ((np.abs(c) > dc) & (np.abs(c - 1) > dc))


def _simplest(value: float, within: float) -> float:
    """value to the fewest significant figures that stay within its error, so 12 reads 12, not 11.9999998."""
    if not np.isfinite(value) or not np.isfinite(within):
        return float(value)
    for figures in range(1, 17):
        rounded = float(f"{value:.{figures}g}")
        if abs(rounded - value) <= within:
            return rounded
    return float(value)


def _decimal_places(values: np.ndarray) -> np.ndarray:
    """Per column, the fewest decimal places, up to 9, that hold every value; inf when 9 don't, or when they hold every
    value only as 0."""
    places = np.full(values.shape[1], np.inf)
    with np.errstate(invalid="ignore"):
        for p in range(9, -1, -1):
            scaled = values * 10.0**p
            off, rounding = np.abs(scaled - np.round(scaled)), _DOUBLE * np.abs(scaled)
            some = (np.abs(np.round(scaled)) > 0).any(axis=0)
            stored = some & ((off <= 1e-9 + rounding) | ~np.isfinite(off)).all(axis=0)
            places = np.where(stored, p, places)
    return places


def _half_unit(places: np.ndarray, *, whole: float) -> np.ndarray:
    return np.where(places > 0, 0.5 * 10.0**-places, whole)
