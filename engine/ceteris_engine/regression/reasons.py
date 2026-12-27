"""Why the data can't give an F or an SE, in the words a user reads. The exported script carries this source too, as
least_squares.py says."""

import numpy as np

from .inference import decided_by_one, directions, weighed
from .least_squares import Ols


def almost_a_copy(fit: Ols, what: str) -> str:
    """The example of rounding that hides an SE or an F, by what is almost a copy."""
    hardly = ", or the instruments hardly move the regressor they are for" if fit.estimator == "2sls" else ""
    return f"{what} is almost an exact combination of others{hardly}"


def no_f(test: str, fit: Ols, few: int = 0) -> str:
    """Why a test has no F under this fit's SEs, for the user. few: how many terms it tests, when the clusters are too
    few for them."""
    se, name = fit.se, "clustered" if fit.se == "cluster" else fit.se
    if few:
        if fit.df < few:
            return (
                "Clustered SEs can only test fewer terms together than there are clusters. Here there are "
                f"{fit.df + 1} clusters and {few} terms."
            )
        too_few = "vary in too few of the clusters for"
        if test == "reset":
            return f"The square and cube of the fitted values {too_few} {name} SEs to test the two together."
        if test == "endogeneity":
            return (
                "One cluster's rows alone decide this test, and clustered SEs would leave out that cluster's own error."
            )
        example = (
            "as when a dummy is 1 for one cluster only, several are 1 for the same few, or there are hardly more "
            "clusters than terms and one is a single row"
        )
        if test == "overall":
            return (
                f"There is no overall F under {name} SEs: some regressors {too_few} all the slopes to be tested "
                f"together, {example}."
            )
        return f"These terms {too_few} {name} SEs to test them, {example}."
    if test == "reset":
        return (
            f"With the square and cube of the fitted values in the model, too little variation is left for {name} SEs "
            "to test the two, as when one row alone decides a term, the model then fits the outcome exactly, or the "
            "two are almost an exact combination of the regressors."
        )
    if test == "overid":
        return (
            "The outcome or the instruments vary too little to test whether the instruments agree, as when "
            f"{almost_a_copy(fit, 'one instrument')}."
        )
    if test == "endogeneity":
        return (
            f"The outcome or the first stage's residual varies too little for {name} SEs to test whether OLS and 2SLS "
            "differ, as when the instruments hardly move the regressor or the model then fits the outcome exactly."
        )
    example, far = almost_a_copy(fit, "one term"), ""
    if se != "classical":
        example = f"{fit.outcome} is the same for everyone in two of the groups dummies mark, or {example}"
    if se in ("HC2", "HC3"):
        far = f", or one row lies so far from the others that rounding leaves too little of an {se} F to trust"
        example += ", or one row holds a typo or a missing-value code such as 999999"
    if test == "overall":
        return (
            f"There is no overall F under {name} SEs: the outcome or some regressors don't vary enough to test all "
            f"the slopes together{far}, as when {example}."
        )
    return f"These terms or {fit.outcome} vary too little for {name} SEs to test them{far}, as when {example}."


def no_se(fit: Ols, weights: np.ndarray) -> str:
    """Why weights @ coefficients has no SE under fit's SEs, nor the t, p and interval made from it, for the user."""
    turned = directions(fit, weighed(fit, weights[None])[0])
    if decided_by_one(fit, turned / np.linalg.norm(turned)).any():
        return (
            "There is no clustered SE, because the rows of one cluster alone identify this estimate, as when a dummy "
            "is 1 for one cluster only. The SE would leave out that cluster's own error and be far too small."
        )
    se, others = fit.se, almost_a_copy(fit, "a term")
    if se == "classical":
        return f"There is no classical SE, because {others}."
    typo = "a few rows hold a typo many orders of magnitude out"
    if se == "cluster":
        return (
            f"There is no clustered SE, because {fit.outcome} doesn't vary between the clusters that decide the "
            "estimate, or varies so much less between them than between others that rounding hides it, as when it "
            "never changes in the base group, which decides the intercept, or "
            f"{typo}, or because {others}."
        )
    return (
        f"There is no {se} SE, because {fit.outcome} doesn't vary in the rows that decide the estimate, or varies so "
        "much less there than in other rows that rounding hides it, as when a 0/1 outcome is the same for everyone in "
        f"the base group and in the group a dummy marks, or {typo}, or because "
        f"{others}{' or one row alone decides the estimate' if se in ('HC2', 'HC3') else ''}."
    )
