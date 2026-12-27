"""How the effect of a variable of interest reads (5.5, 5.7), from the recipes the model's variables are built by, never
from the data or a fit."""

from collections.abc import Collection
from typing import NamedTuple

from .. import EngineError
from ..contracts import ColumnRecipe, ModelSpec, TermRecipe

# The minimum detectable effect's unit by whether the outcome and the variable of interest are logged (5.5).
_UNITS = {(False, False): "level", (True, False): "percent", (True, True): "elasticity", (False, True): "perPercent"}
# The recipes a variable is opened by into what it multiplies together; a log is opened for its own derivative.
_OPENED = {"power", "interaction", "rescale"}


class Held(NamedTuple):
    """A term whose coefficient joins the focus's effect with weight prod(factors) * prod(mean(v) ** k): more than one
    adds up where a term does so in several ways."""

    term: str
    factors: list[float]  # apart, because their product can leave a double's range where the weight doesn't
    powers: dict[str, int]  # under 0 where the effect divides by the mean, as a log's does


def opened(
    name: str, built: dict[str, ColumnRecipe | TermRecipe], ends: Collection[str], tangled: Collection[str]
) -> tuple[list[float], dict[str, int]]:
    """name as prod(factors) * prod(v ** k): powers, products and rescales opened down to ends and other variables.
    Raises EngineError("bad-request") at one of tangled."""
    recipe = built.get(name)
    if name in ends or recipe is None or recipe["kind"] not in _OPENED:
        return [], {name: 1}
    if name in tangled:
        raise EngineError(
            "bad-request",
            f"The recipe of {name} is built from {name} itself, so it can't be told which column was made from which, "
            "and the effect may depend on it. On Data, clear the recipe of the one that wasn't made from the others.",
        )
    parts = [opened(source, built, ends, tangled) for source in recipe["inputs"]]
    if recipe["kind"] == "power":
        factors, powers = parts[0]
        p = recipe["params"]["power"]
        return factors * p, {v: k * p for v, k in powers.items()}
    if recipe["kind"] == "rescale":
        return [recipe["params"]["factor"], *parts[0][0]], parts[0][1]
    (a, first), (b, second) = parts
    return a + b, {v: first.get(v, 0) + second.get(v, 0) for v in first | second}


def built_by_name(recipes: list[TermRecipe], columns: dict[str, ColumnRecipe]) -> dict[str, ColumnRecipe | TermRecipe]:
    """The recipes built in Model and the loaded columns' (5.1), by frame name; a set of dummies has no one name."""
    return columns | {recipe["name"]: recipe for recipe in recipes if recipe["kind"] != "dummies"}


def reach(name: str, built: dict[str, ColumnRecipe | TermRecipe], kinds: set[str], ends: Collection[str]) -> set[str]:
    """What name is built from, however indirectly, by recipes of kinds down to ends: itself where they lead back."""
    reached, left = set(), [name]
    while left:
        source = left.pop()
        if source in built and built[source]["kind"] in kinds and source not in ends:
            left += [each for each in built[source]["inputs"] if each not in reached]
            reached.update(built[source]["inputs"])
    return reached


def loops(focus: str, regressors: list[str], built: dict[str, ColumnRecipe | TermRecipe]) -> tuple[set[str], set[str]]:
    """The columns built from themselves (5.1). ends: one of each column a file holds in two units, each a multiple of
    the other, that stands for both. It is the first met from focus and the regressors down through what they are built
    from, since the other can miss values on the model's rows. tangled: the rest, as an amount in two currencies beside
    the rate and its inverse, each the other's product, where nothing says which was made from which."""
    met = list(dict.fromkeys([focus, *regressors]))
    ends: set[str] = set()
    for name in met:
        if name in reach(name, built, {"rescale"}, ends):
            ends.add(name)
        met += [source for source in built[name]["inputs"] if source not in met] if name in built else []
    return ends, {name for name in met if name in reach(name, built, _OPENED, ends)}


def parts_moving_with(focus: str, regressors: list[str], built: dict[str, ColumnRecipe | TermRecipe]) -> list[Held]:
    """The derivative in focus of every other regressor built from it (5.5), by the product rule: one Held for each
    part of a term that moves with focus. Those are focus itself with all that it is made of, a log of either, a log of
    that, and for a focus that is a log its level, since one more of the log moves the level by itself.

    Raises EngineError("bad-request") for a term built from tangled columns that may move with focus."""

    def is_log(name: str) -> bool:
        return name in built and built[name]["kind"] == "log"

    def over(powers: dict[str, int], divisor: dict[str, int]) -> dict[str, int]:
        return {v: k for v in powers | divisor if (k := powers.get(v, 0) - divisor.get(v, 0))}

    logged = is_log(focus)
    level = built[focus]["inputs"][0] if logged else focus
    ends, tangled = loops(focus, regressors, built)
    scale, makings = opened(level, built, ends | tangled, ())
    ends |= {focus} | ({level} & tangled)

    def holds(powers: dict[str, int]) -> int:
        """How many times over a product holds what focus, or its level, is made of."""
        return min(powers.get(v, 0) // k for v, k in makings.items())

    def moves(powers: dict[str, int], within: tuple[str, ...] = ()) -> list[tuple[int, dict[str, int]]]:
        """The derivative in focus of a product's log, as the sum of times / divisor over what is found."""
        found = [(powers[focus], {focus: 1})] if focus in powers else []
        if focus not in makings and (whole := holds(powers)):
            found.append((whole, {} if logged else {focus: 1}))
        for v, k in powers.items():
            if v != focus and v not in within and is_log(v):
                inside = moves(opened(built[v]["inputs"][0], built, ends, tangled)[1], (*within, v))
                found += [(k * times, {v: 1} | divisor) for times, divisor in inside]
        return found

    def parts(term: str) -> list[Held]:
        factors, powers = opened(term, built, ends, tangled)
        if not logged and (whole := holds(powers)):
            # What focus is made of, put back together: the term is read at focus's own mean and in its units.
            made = {v: k * whole for v, k in makings.items()}
            powers = over(powers, made | {focus: made.get(focus, 0) - whole})
            factors += [1 / factor for factor in scale for _ in range(whole)]
        return [Held(term, [times, *factors], over(powers, divisor)) for times, divisor in moves(powers)]

    held = []
    for term in regressors:
        if term == focus:
            continue
        try:
            held += parts(term)
        except EngineError:
            # What it is built from has nothing of focus's, whichever was made from which, so it doesn't move with it.
            kinds = _OPENED | {"log"}
            if not reach(term, built, kinds, ()).isdisjoint({focus} | reach(focus, built, kinds, ())):
                raise
    return held


def mde_form(
    spec: ModelSpec, focus: str, *, recipes: list[TermRecipe], columns: dict[str, ColumnRecipe]
) -> tuple[str, list[Held]]:
    """The minimum detectable effect's unit, and what every term built from focus adds to focus's effect, read from the
    recipes built in Model and the loaded columns' (by frame name, 5.1), never from the data or a fit."""
    built = built_by_name(recipes, columns)
    logged = [name in built and built[name]["kind"] == "log" for name in (spec["outcome"], focus)]
    return _UNITS[(logged[0], logged[1])], parts_moving_with(focus, spec["regressors"], built)


def interaction_by(
    spec: ModelSpec, focus: str, *, recipes: list[TermRecipe], columns: dict[str, ColumnRecipe]
) -> str | None:
    """The other variable, in the model too, where one product with it is all that moves with focus: the effect is read
    at that variable's values (5.7). None when focus's effect is read at the averages alone, as beside a product with a
    power or a product, whose mean isn't the one that what it is made of gives."""
    built = built_by_name(recipes, columns)
    terms = {h.term for h in parts_moving_with(focus, spec["regressors"], built)}
    recipe = built.get(terms.pop()) if len(terms) == 1 else None
    if recipe is None or recipe["kind"] != "interaction" or focus not in recipe["inputs"]:
        return None
    by = next((name for name in recipe["inputs"] if name != focus and name in spec["regressors"]), None)
    ends, tangled = loops(focus, spec["regressors"], built)
    return by if by is not None and sum(opened(by, built, ends, tangled)[1].values()) == 1 else None


def product_of(focus: str, *, recipes: list[TermRecipe], columns: dict[str, ColumnRecipe]) -> tuple[str, str] | None:
    """The two variables focus is the product of, by its recipe built in Model or a loaded column's; else None."""
    recipe = built_by_name(recipes, columns).get(focus)
    return tuple(recipe["inputs"]) if recipe is not None and recipe["kind"] == "interaction" else None
