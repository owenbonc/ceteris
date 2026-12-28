* The last xtreg by its formula, and more regressors with it: regress on each variable less its unit's average, or
* under random effects less the share of it that xtreg's variance components give. With basis, each regressor is only
* what those before it leave, on one scale: a test that the last of them are 0 is the same.
program ceteris_transformed
    syntax varlist [, cluster(varname) basis]
    local model "`e(model)'"
    generate byte ceteris_used = e(sample)
    frame copy work ceteris_panel, replace
    drop ceteris_used
    frame change ceteris_panel
    keep if ceteris_used == 1
    generate double ceteris_one = 1
    egen double ceteris_rows = total(ceteris_one), by(ceteris_unit)
    generate double ceteris_held = 0
    if "`model'" == "re" {
        replace ceteris_held = sqrt(e(sigma_e)^2 / (e(sigma_e)^2 + ceteris_rows * e(sigma_u)^2))
        replace ceteris_one = ceteris_held
    }
    foreach column of local varlist {
        egen double ceteris_average = mean(`column'), by(ceteris_unit)
        replace `column' = `column' - ceteris_average
        * Twice, since rounding the first average leaves a share of the column's level in the changes.
        egen double ceteris_rest = mean(`column'), by(ceteris_unit)
        replace `column' = `column' - ceteris_rest + ceteris_held * ceteris_average
        drop ceteris_average ceteris_rest
    }
    drop ceteris_held
    local vce ""
    if "`cluster'" != "" {
        gettoken outcome slopes : varlist
        if "`model'" == "re" {
            quietly ceteris_lone ceteris_one `slopes', by(`cluster')
            matrix rownames ceteris_inverse = _cons `slopes'
        }
        else {
            quietly ceteris_lone `slopes', by(`cluster')
            matrix rownames ceteris_inverse = `slopes'
        }
        local vce "vce(cluster `cluster')"
    }
    if "`basis'" != "" {
        * Cross products square how nearly an average copies its column, and an orthonormal basis has none to square.
        ceteris_basis ceteris_one `slopes', stub(ceteris_basis)
        local count = wordcount("`slopes'")
        replace ceteris_one = ceteris_basis1
        forvalues i = 1/`count' {
            local column = word("`slopes'", `i')
            local place = `i' + 1
            replace `column' = ceteris_basis`place'
        }
    }
    if "`model'" == "re" {
        quietly regress `varlist' ceteris_one, noconstant `vce'
    }
    else {
        quietly regress `varlist', `vce'
    }
    frame change work
    frame drop ceteris_panel
end

* Stata's manual doesn't give the small-sample factors of xtreg's standard errors. Where they aren't Ceteris's, which
* are regress's, the do-file stops. A clustered one that Ceteris doesn't give isn't compared: one cluster's rows alone
* identify its coefficient, or it is only rounding beside the classical one.
program ceteris_factor
    syntax varlist [, cluster(varname) stored(name)]
    if "`stored'" == "" {
        local stored "ceteris_xtreg"
    }
    local slopes = wordcount("`varlist'") - 1
    matrix ceteris_own = e(V)
    estimates store `stored'
    ceteris_transformed `varlist'
    matrix ceteris_classical = e(V)
    quietly estimates restore `stored'
    matrix ceteris_same = ceteris_classical
    if "`cluster'" != "" {
        ceteris_transformed `varlist', cluster(`cluster')
        matrix ceteris_same = e(V)
        quietly estimates restore `stored'
        ceteris_marked
    }
    scalar ceteris_rest = 0
    local count = `slopes' + ("`e(model)'" == "re")
    forvalues i = 1/`count' {
        local name = cond(`i' > `slopes', "_cons", word("`varlist'", `i' + 1))
        if "`cluster'" != "" {
            quietly ceteris_rests `name' 1
        }
        scalar ceteris_rounding = 1e-14 * ceteris_classical[`i', `i']
        if ceteris_rest == 0 & ceteris_own[`i', `i'] < ceteris_rounding & ceteris_same[`i', `i'] < ceteris_rounding {
            display "Ceteris may give no standard error for `name': clustered, it is only rounding."
        }
        else if ceteris_rest == 0 & !(abs(ceteris_own[`i', `i'] / ceteris_same[`i', `i'] - 1) < 2e-6) {
            display as error "Stata's standard errors for this model aren't Ceteris's, so the do-file stops here."
            exit 459
        }
    }
end

* Whether a column changes among the model's rows that share a value of another.
program ceteris_changes
    args column group
    egen double ceteris_low = min(`column') if ceteris_sample == 1 & !missing(`group'), by(`group')
    egen double ceteris_high = max(`column') if ceteris_sample == 1 & !missing(`group'), by(`group')
    quietly count if ceteris_low != ceteris_high
    scalar ceteris_changing = r(N) > 0
    drop ceteris_low ceteris_high
end

* ceteris_refused becomes 1, and a line says why, where the most a column from 0 up changes within a unit is under a
* 1,000,000th of its size. Stata rounds an average at 2^-53 of the column, so changes that large are right to 1e-10 of
* themselves: a 9,000th of the 1e-6 the tests are held to, for the sums, an F near 0 and a steep p to use up.
program ceteris_slight
    syntax varlist
    foreach column of local varlist {
        egen double ceteris_low = min(`column'), by(ceteris_unit)
        egen double ceteris_high = max(`column'), by(ceteris_unit)
        generate double ceteris_change = ceteris_high - ceteris_low
        egen double ceteris_widest = max(ceteris_change)
        quietly count if `column' > 1e6 * ceteris_widest & ceteris_widest > 0
        if r(N) > 0 & ceteris_refused == 0 {
            scalar ceteris_refused = 1
            display "The Hausman tests aren't here: `column' changes so little within a unit, beside its size, that"
            display "rounding could make them other numbers than Ceteris's."
        }
        drop ceteris_low ceteris_high ceteris_change ceteris_widest
    }
end

* The random effects model of a Hausman test, stored as ceteris_random. ceteris_refused is
* 1, and a line says why, where one row alone identifies a term, so that Ceteris can't estimate it though fixed effects
* may be: by its leverage among all rows, and by its unit's in the model.
program ceteris_random
    syntax varlist
    gettoken outcome regressors : varlist
    scalar ceteris_refused = 0
    frame copy work ceteris_panel, replace
    frame change ceteris_panel
    generate double ceteris_one = 1
    quietly ceteris_basis ceteris_one `regressors', stub(ceteris_basis)
    generate double ceteris_fit = 0
    local count = wordcount("`varlist'")
    forvalues i = 1/`count' {
        quietly replace ceteris_fit = ceteris_fit + ceteris_basis`i'^2
    }
    local alone ""
    quietly count if ceteris_fit >= @alone
    if r(N) > 0 {
        quietly levelsof ceteris_row if ceteris_fit >= @alone, local(alone)
    }
    frame change work
    frame drop ceteris_panel
    quietly xtreg `varlist', re
    estimates store ceteris_random
    local names : colnames e(b)
    if strpos(" `names'", " o.") > 0 {
        scalar ceteris_refused = 1
        display "The Hausman tests aren't here: Stata leaves a regressor out of random effects as collinear."
        exit
    }
    if "`alone'" != "" {
        ceteris_transformed `varlist', cluster(ceteris_unit)
        scalar ceteris_refused = ceteris_own_group
    }
    if ceteris_refused == 1 {
        local count = wordcount("`alone'")
        local rows = cond(`count' == 1, "row", "rows")
        forvalues i = 1/`count' {
            local before = cond(`i' == 1, " ", cond(`i' == `count', " and ", ", "))
            local rows = "`rows'" + "`before'" + strtrim(strofreal(real(word("`alone'", `i')), "%40.0fc"))
        }
        display "The Hausman tests aren't here: without `rows' random effects can't identify every term, so no SE"
        display "means anything there, as when a dummy is 1 for one row only."
    }
end

* ceteris_left is what a basis leaves of a column less its mean, on length 1, and ceteris_apart how long it was.
* ceteris_whole is how long the column is that the first was made of, and up to ceteris_nothing Ceteris takes what is
* left for rounding, which goes by ceteris_lengths, how long that column was with its smallest value on.
program ceteris_beyond
    syntax varname, of(varname) basis(varlist)
    egen double ceteris_size = total(`of'^2)
    scalar ceteris_whole = sqrt(ceteris_size[1])
    drop ceteris_size
    quietly summarize `varlist'
    local at = colnumb(ceteris_lengths, "`of'")
    scalar ceteris_nothing = max(@rounding * ceteris_lengths[1, `at'], @collinear * r(sd) * sqrt(r(N) - 1))
    quietly replace `varlist' = `varlist' - r(mean)
    quietly regress `varlist' `basis', noconstant
    predict double ceteris_left if e(sample), residuals
    egen double ceteris_size = total(ceteris_left^2)
    scalar ceteris_apart = sqrt(ceteris_size[1])
    quietly replace ceteris_left = ceteris_left / ceteris_apart
    drop ceteris_size
end

* ceteris_independents is how many regressors, and the constant, no others make within a unit. What is left of one is a
* sum of it and those before. Over the root sum of squares of its shares of them, each times the size below which
* Ceteris takes that column for rounding, it is never under the singular value that Ceteris judges the regressors by, so
* none that Ceteris keeps is left out here.
program ceteris_independent
    syntax varlist
    local count = wordcount("`varlist'")
    local basis "ceteris_one"
    local kept = 1
    matrix ceteris_shares = J(`count' + 1, `count', 0)
    forvalues place = 1/`count' {
        local column = word("`varlist'", `place')
        egen double ceteris_average = mean(`column'), by(ceteris_unit)
        generate double ceteris_change = `column' - ceteris_average
        egen double ceteris_further = mean(ceteris_change), by(ceteris_unit)
        quietly replace ceteris_change = ceteris_change - ceteris_further
        ceteris_beyond ceteris_change, of(`column') basis(`basis')
        local next = `kept' + 1
        scalar ceteris_carried = 0
        forvalues j = 1/`count' {
            matrix ceteris_shares[`next', `j'] = (`j' == `place') * ceteris_nothing
            forvalues i = 2/`kept' {
                matrix ceteris_shares[`next', `j'] = ceteris_shares[`next', `j'] ///
                    - _b[ceteris_within`i'] * ceteris_shares[`i', `j']
            }
            scalar ceteris_carried = ceteris_carried + ceteris_shares[`next', `j']^2
        }
        if ceteris_apart > sqrt(ceteris_carried) {
            local kept = `next'
            forvalues j = 1/`count' {
                matrix ceteris_shares[`kept', `j'] = ceteris_shares[`kept', `j'] / ceteris_apart
            }
            rename ceteris_left ceteris_within`kept'
            local basis "`basis' ceteris_within`kept'"
        }
        else {
            drop ceteris_left
        }
        drop ceteris_average ceteris_change ceteris_further
    }
    forvalues i = 2/`kept' {
        drop ceteris_within`i'
    }
    scalar ceteris_independents = `kept'
end

* Whether the fixed and random effects estimates differ, on the rows of the last model. Compared are the coefficients
* fixed effects can estimate whichever of some collinear regressors it leaves out, but those of regressors that are the
* same for every unit in a period, or whose unit averages the model already holds.
program ceteris_hausman
    syntax varlist, cluster(varname) [time(varname)]
    if "`time'" != "" {
        capture ceteris_known `time'
        local unsure = _rc
        capture ceteris_grouped `time'
        if `unsure' + _rc > 0 {
            display "The Hausman tests aren't here: Stata can't be sure which rows of `time' are one period in Ceteris."
            exit
        }
    }
    gettoken outcome regressors : varlist
    * The data come back when the program ends. Each column less its smallest value has the same slopes and tests, and
    * loses no digits to its level when it is averaged, as Ceteris's doesn't.
    preserve
    generate byte ceteris_sample = e(sample)
    quietly keep if ceteris_sample == 1
    * The table of random effects was posted over xtreg's results, which ceteris_factor stored.
    if "`e(cmd)'" != "xtreg" {
        quietly estimates restore ceteris_xtreg
    }
    if "`e(model)'" == "re" {
        scalar ceteris_between = e(sigma_u)
    }
    else {
        scalar ceteris_between = .
    }
    matrix ceteris_lengths = J(1, wordcount("`varlist'"), 0)
    matrix colnames ceteris_lengths = `varlist'
    foreach column of local varlist {
        egen double ceteris_size = total(`column'^2)
        local at = colnumb(ceteris_lengths, "`column'")
        matrix ceteris_lengths[1, `at'] = sqrt(ceteris_size[1])
        egen double ceteris_low = min(`column')
        quietly replace `column' = `column' - ceteris_low
        drop ceteris_low ceteris_size
    }
    quietly levelsof ceteris_unit, local(units)
    local units = wordcount("`units'")
    quietly levelsof `cluster', local(clusters)
    local clusters = wordcount("`clusters'")
    local kind = cond("`cluster'" == "ceteris_unit", "unit", "cluster")
    local few "than the model has slopes with the units' averages."
    if `units' <= wordcount("`regressors'") + 1 {
        display "The Hausman tests aren't here: they need more units `few'"
        exit
    }
    ceteris_random `varlist'
    ceteris_slight `varlist'
    if ceteris_refused == 1 {
        exit
    }
    quietly estimates restore ceteris_random
    ceteris_factor `varlist', stored(ceteris_random)
    local moving ""
    foreach column of local regressors {
        ceteris_changes `column' ceteris_unit
        if ceteris_changing == 1 {
            local moving "`moving' `column'"
        }
    }
    local shared = 0
    if "`time'" != "" {
        egen double ceteris_rows = total(ceteris_sample) if !missing(`time'), by(`time')
        quietly count if ceteris_rows > 1 & !missing(ceteris_rows)
        local shared = r(N)
        drop ceteris_rows
    }
    local compared ""
    generate double ceteris_one = 1
    if "`moving'" != "" {
        quietly xtreg `outcome' `moving', fe
        estimates store ceteris_fixed
        local names : colnames e(b)
        local collinear = strpos(" `names'", " o.") > 0
        if `collinear' == 1 {
            * Stata takes what is nearly collinear for collinear long before Ceteris does.
            local given = 0
            foreach name of local names {
                local given = `given' + (substr("`name'", 1, 2) != "o.")
            }
            ceteris_independent `moving'
            local all = ceteris_independents
            if `all' > `given' {
                display "The Hausman tests aren't here: Stata leaves out of fixed effects, as collinear, a regressor"
                display "that is only nearly so within a unit and that Ceteris keeps."
                exit
            }
        }
        foreach column of local moving {
            scalar ceteris_changing = 1
            if `shared' > 0 {
                ceteris_changes `column' `time'
            }
            local own = ceteris_changing
            if `collinear' == 1 {
                local others : list moving - column
                scalar ceteris_independents = 1
                if "`others'" != "" {
                    ceteris_independent `others'
                }
                if ceteris_independents == `all' {
                    local own = 0
                }
            }
            if `own' == 1 {
                local compared "`compared' `column'"
            }
        }
    }
    quietly ceteris_basis ceteris_one `regressors', stub(ceteris_basis)
    local basis "ceteris_basis1"
    local count = wordcount("`varlist'")
    forvalues i = 2/`count' {
        local basis "`basis' ceteris_basis`i'"
    }
    local place = 0
    local averages ""
    local kept ""
    foreach column of local compared {
        * What is tested of a unit average is what the rest of the model leaves of it. Where that is only rounding, by
        * this rule, Ceteris leaves the average out. Under a 1,000,000th of its column it is too rounded to test, as in
        * ceteris_slight.
        local place = `place' + 1
        egen double ceteris_mean`place' = mean(`column'), by(ceteris_unit)
        ceteris_beyond ceteris_mean`place', of(`column') basis(`basis')
        if ceteris_apart > ceteris_nothing {
            if ceteris_apart < 1e-6 * ceteris_whole {
                display "The Hausman tests aren't here: the units' averages of `column' differ so little from what the"
                display "rest of the model makes of them that rounding could make them other numbers than Ceteris's."
                exit
            }
            rename ceteris_left ceteris_left`place'
            local basis "`basis' ceteris_left`place'"
            local averages "`averages' ceteris_mean`place'"
            local kept "`kept' `column'"
        }
        else {
            drop ceteris_left
        }
    }
    drop ceteris_one `basis'
    if "`kept'" == "" {
        display "The Hausman tests have nothing to compare: no regressor in both estimates changes within a unit,"
        display "beyond any that is the same for every unit in a period."
    }
    else {
        quietly estimates restore ceteris_random
        if !missing(ceteris_between) & abs(e(sigma_u) - ceteris_between) > 1e-7 * (e(sigma_u) + e(sigma_e)) {
            display "The Hausman tests aren't here: with each column's smallest value off, Stata gives this model"
            display "another sigma_u, as where the units' averages of two regressors are nearly the same."
            exit
        }
        local slopes = wordcount("`varlist' `averages'") - 1
        scalar ceteris_rest = 0
        if `clusters' > `slopes' {
            ceteris_transformed `varlist' `averages', cluster(`cluster') basis
            quietly ceteris_rounded `averages'
            ceteris_marked
            local sums ""
            foreach column of local averages {
                if "`sums'" != "" {
                    local sums "`sums' ,"
                }
                local sums "`sums' `column' 1"
            }
            quietly ceteris_rests `sums'
        }
        if `clusters' <= `slopes' {
            display "The Hausman tests aren't here: they need more `kind's `few'"
        }
        else if ceteris_rest == 1 {
            display "The Hausman tests aren't here: the rows of one `kind' alone identify a coefficient they compare."
        }
        else if ceteris_rest == 2 {
            display "The Hausman tests aren't here: a few `kind's alone identify the coefficients they compare, too few"
            display "to tell them from one another."
        }
        else if ceteris_uneven == 1 {
            display "The Hausman tests aren't here: the SEs of what they compare are so unlike one another that"
            display "rounding could make them other numbers than Ceteris's."
        }
        else if ceteris_rounding >= 2e-7 {
            display "The Hausman tests aren't here: these terms or the outcome vary too little for clustered SEs to"
            display "test them, as when the outcome is nearly the same as a regressor."
        }
        else {
            quietly test `averages'
            if r(drop) == 1 {
                display as error "Stata dropped a restriction, so the Hausman tests aren't here."
                exit
            }
            display "The Hausman tests compare`kept'."
            display "Robust: the unit averages of these, added to random effects with its variance components kept."
            test `averages'
            quietly estimates restore ceteris_random
            quietly ceteris_transformed `varlist'
            matrix ceteris_b_random = e(b)
            matrix ceteris_V_random = e(V)
            quietly estimates restore ceteris_fixed
            scalar ceteris_freedom = e(df_r)
            quietly ceteris_transformed `outcome' `moving'
            matrix ceteris_b_fixed = e(b)
            matrix ceteris_V_fixed = e(V)
            * regress doesn't count the unit effects taken out, so its variances want this factor.
            scalar ceteris_freedom = e(df_r) / ceteris_freedom
            ceteris_textbook `kept'
            if ceteris_definite == 1 & "`kept'" == "`moving'" {
                quietly hausman ceteris_fixed ceteris_random
                if abs(r(chi2) / ceteris_chi2[1, 1] - 1) < 1e-6 {
                    hausman ceteris_fixed ceteris_random
                }
                else {
                    display "Stata's own hausman isn't here: rounding makes it another number."
                }
            }
        }
    }
end

* ceteris_rounding is how far rounding moves the outcome's SD, over the smallest clustered SE of any combination of some
* terms, the last of a model that ceteris_transformed fitted on a basis. Ceteris gives no test from 2e-7.
program ceteris_rounded
    syntax varlist
    matrix ceteris_part = e(b)
    local slopes = colsof(ceteris_part) - 1
    local first = `slopes' - wordcount("`varlist'") + 1
    matrix ceteris_part = ceteris_part[1, 1..`slopes']
    matrix ceteris_square = ceteris_part * ceteris_part'
    scalar ceteris_norm = sqrt(e(rss) + ceteris_square[1, 1])
    local last = `slopes' + 1
    matrix ceteris_part = ceteris_triangle[2..`last', 2..`last']
    forvalues i = 1/`slopes' {
        matrix ceteris_way = ceteris_part[`i', 1...]
        matrix ceteris_square = ceteris_way * ceteris_way'
        forvalues j = 1/`slopes' {
            matrix ceteris_part[`i', `j'] = ceteris_way[1, `j'] / sqrt(ceteris_square[1, 1])
        }
    }
    matrix svd ceteris_left_ways ceteris_spread ceteris_right_ways = ceteris_part
    scalar ceteris_most = 1
    scalar ceteris_fewest = 1
    forvalues i = 1/`slopes' {
        scalar ceteris_most = max(ceteris_most, ceteris_spread[1, `i'])
        scalar ceteris_fewest = min(ceteris_fewest, ceteris_spread[1, `i'])
    }
    matrix ceteris_part = e(V)
    matrix ceteris_part = ceteris_part[`first'..`slopes', `first'..`slopes']
    matrix ceteris_part = (ceteris_part + ceteris_part') / 2
    matrix symeigen ceteris_vectors ceteris_values = ceteris_part
    local terms = colsof(ceteris_values)
    * Stata's test inverts these variances, which rounds its F by about 2^-53 over this ratio.
    scalar ceteris_uneven = ceteris_values[1, `terms'] < 1e-9 * ceteris_values[1, 1]
    local clusters = e(N_clust)
    scalar ceteris_factor = `clusters' / (`clusters' - 1) * (e(N) - 1) / (e(N) - `slopes' - 1)
    scalar ceteris_least = sqrt(max(ceteris_values[1, `terms'], 0) / ceteris_factor)
    scalar ceteris_rounding = ceteris_most / ceteris_fewest * ceteris_norm / sqrt(e(N)) / ceteris_least / 2^52
end

* The textbook Hausman test of some coefficients, from the two classical estimates and their variances, fixed effects'
* times ceteris_freedom. Each is measured in fixed effects' standard errors, so that no regressor's scale decides
* whether the variances' difference is positive definite.
program ceteris_textbook
    syntax varlist
    local count = wordcount("`varlist'")
    matrix ceteris_gap = J(1, `count', 0)
    matrix ceteris_spread = J(`count', `count', 0)
    forvalues i = 1/`count' {
        local row = word("`varlist'", `i')
        local f = colnumb(ceteris_V_fixed, "`row'")
        local r = colnumb(ceteris_V_random, "`row'")
        scalar ceteris_se = sqrt(ceteris_V_fixed[`f', `f'] * ceteris_freedom)
        matrix ceteris_gap[1, `i'] = (ceteris_b_fixed[1, `f'] - ceteris_b_random[1, `r']) / ceteris_se
        forvalues j = 1/`count' {
            local column = word("`varlist'", `j')
            local g = colnumb(ceteris_V_fixed, "`column'")
            local s = colnumb(ceteris_V_random, "`column'")
            scalar ceteris_scale = ceteris_freedom * sqrt(ceteris_V_fixed[`f', `f'] * ceteris_V_fixed[`g', `g'])
            scalar ceteris_fixed_part = ceteris_V_fixed[`f', `g'] * ceteris_freedom
            matrix ceteris_spread[`i', `j'] = (ceteris_fixed_part - ceteris_V_random[`r', `s']) / ceteris_scale
        }
    }
    matrix symeigen ceteris_vectors ceteris_values = ceteris_spread
    scalar ceteris_definite = ceteris_values[1, `count'] > @positive
    * Rounding moves the variances by a few 2^-53 of themselves, and the statistic by that over the smallest eigenvalue.
    if ceteris_definite == 1 & ceteris_values[1, `count'] < 1e-8 {
        scalar ceteris_definite = 0
        display "The textbook test isn't here: the two estimates' variances differ so little in some direction that"
        display "rounding could make it another number than Ceteris's."
    }
    else if ceteris_definite == 1 {
        matrix ceteris_chi2 = ceteris_gap * inv(ceteris_spread) * ceteris_gap'
        display "Textbook: chi2(" `count' ") = " %21.0g ceteris_chi2[1, 1] ", p = " ///
            %21.0g chi2tail(`count', ceteris_chi2[1, 1])
    }
    else {
        display "Textbook: can't be computed here. The difference between the two estimates' variances isn't positive"
        display "definite. Stata's hausman would still print a number."
    }
end
