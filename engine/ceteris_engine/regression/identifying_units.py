"""How many clusters identify a test's 0/1 terms (P2.2). The exported script carries this source too, as
least_squares.py says, beside a zero_one of its own."""

import numpy as np
import pandas as pd

from .estimate import zero_one


def identifying_units(
    x: pd.DataFrame, weights: np.ndarray, groups: np.ndarray, units: np.ndarray | None = None
) -> int | None:
    """How many of groups, each row's cluster, identify the 0/1 terms of x that the tested weights, a row a restriction,
    weigh, or None when none is 0/1: the fewest behind any set of rows those terms set apart between them, by the rule
    below, a category's base among them. units: each row's, under fixed effects, whose effects leave a term only
    what changes within them."""
    dummies = zero_one(x.loc[:, weights.any(axis=0)])
    if not dummies:
        return None
    # One row for each cluster, unit and combination.
    own = pd.DataFrame(x[dummies].to_numpy() == 1)
    own = own.assign(cluster=groups, unit=groups if units is None else units).drop_duplicates()
    cluster, unit = (pd.factorize(own.pop(name))[0] for name in ("cluster", "unit"))
    weighed = weights[:, x.columns.isin(dummies)]

    def count(rows: np.ndarray) -> int:
        if units is not None:
            ones = np.bincount(unit, rows)
            rows = ((ones > 0) & (ones < np.bincount(unit)))[unit]
        return len(np.unique(cluster[rows]))

    # Each set's rows, their weight in each restriction, their clusters and, as bits, the sets they share no row with.
    sets, totals, counts, apart = [], [], [], []

    def add(rows: np.ndarray, total: np.ndarray) -> None:
        if not rows.any() or rows.all() or len(sets) >= most or any(np.array_equal(rows, known) for known in sets):
            return
        new, others = 1 << len(sets), [not (rows & known).any() for known in sets]
        for k in np.flatnonzero(others):
            apart[k] |= new
        sets.append(rows)
        totals.append(total)
        counts.append(count(rows))
        apart.append(sum(1 << k for k, clear in enumerate(others) if clear))

    most = np.inf
    for rows, total in zip(own.to_numpy().T, weighed.T, strict=True):
        add(rows, total)
    # Dozens of dummies that hardly overlap would never end.
    most, few = len(sets) + 300, len(sets) <= 20
    # Sets that share no row leave out a set of their own, as a category's dummies do their base. Each two such sets
    # start a family of them, which takes in every other that fits.
    families = []
    for i, first in enumerate(sets):
        for j in range(i + 1):
            if i != j and not apart[i] >> j & 1:
                continue
            # Under fixed effects fewer clusters may change between two sets and the rest than between the two.
            if units is not None and i != j and count(both := first | sets[j]) < min(counts[i], counts[j]):
                add(both, totals[i] + totals[j])
            pair, fits = 1 << i | 1 << j, apart[i] & apart[j]
            had = [family for family in families if family & pair == pair]
            # Each set that fits the two is in some family with them. shortcut: past 20 terms the first family does,
            # for time. Either way crossed categories can hide the scarcest set, often past 20; search the span then.
            left = fits if few else 0
            for family in had:
                left &= ~family
            while left or not had:
                family, room, turn = pair, fits, left
                while room:
                    at = turn & room or room
                    k = (at & -at).bit_length() - 1
                    family, room, turn = family | 1 << k, room & apart[k], 0
                had.append(family)
                families.append(family)
                left &= ~family
                members = [k for k in range(len(sets)) if family >> k & 1]
                add(~np.any([sets[k] for k in members], axis=0), -sum(totals[k] for k in members))
    # A set the test puts no weight on isn't tested, as the base when it weighs a category's dummies against others.
    nothing = 1e-8 * np.abs(weighed).sum(axis=1)
    return min(n for n, total in zip(counts, totals, strict=True) if (np.abs(total) > nothing).any())
