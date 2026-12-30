* Makes as many columns, named by stub and a number, that are an orthonormal basis of these, and the matrix
* ceteris_triangle with a row for each of these on them. A column the others make but for rounding adds one of zeros.
program ceteris_basis
    syntax varlist, stub(name)
    local count = wordcount("`varlist'")
    matrix ceteris_sizes = J(`count', `count', 0)
    local scaled ""
    local basis ""
    local others ""
    forvalues i = 1/`count' {
        local column = word("`varlist'", `i')
        egen double ceteris_length = total(`column'^2)
        matrix ceteris_sizes[`i', `i'] = sqrt(ceteris_length[1])
        generate double ceteris_scaled`i' = cond(ceteris_length > 0, `column' / sqrt(ceteris_length), 0)
        drop ceteris_length
        generate double `stub'`i' = ceteris_scaled`i'
        * Once more takes out the rounding the first time leaves.
        forvalues pass = 1/2 {
            if "`others'" != "" {
                quietly regress `stub'`i' `others', noconstant
                predict double ceteris_left if e(sample), residuals
                replace `stub'`i' = ceteris_left
                drop ceteris_left
            }
            egen double ceteris_length = total(`stub'`i'^2)
            replace `stub'`i' = cond(ceteris_length > 1e-24, `stub'`i' / sqrt(ceteris_length), 0)
            scalar ceteris_left_over = ceteris_length[1] > 1e-24
            drop ceteris_length
        }
        if ceteris_left_over == 1 {
            local others "`others' `stub'`i'"
        }
        local scaled "`scaled' ceteris_scaled`i'"
        local basis "`basis' `stub'`i'"
    }
    matrix accum ceteris_cross = `scaled' `basis', noconstant
    local first = `count' + 1
    matrix ceteris_triangle = ceteris_cross[1..`count', `first'...]
    matrix ceteris_triangle = ceteris_sizes * ceteris_triangle
    drop `scaled'
end

* What too few clusters' rows identify, by Ceteris's rules, from the columns a model is fitted on. All of it is on an
* orthonormal basis of them: ceteris_inverse has each coefficient's direction as a row, and ceteris_lone the directions
* that one cluster alone identifies as columns, after one of zeros. ceteris_own_group is whether any cluster's rows have
* the leverage for one. ceteris_scores is the triangle of a drawn outcome's scores, summed by cluster. Where those leave
* directions unmeasured, ceteris_few projects on what only the clusters that vary there identify.
program ceteris_lone
    syntax varlist, by(varname)
    local count = wordcount("`varlist'")
    egen long ceteris_group = group(`by')
    ceteris_basis `varlist', stub(ceteris_basis)
    matrix ceteris_inverse = inv(ceteris_triangle)
    matrix ceteris_inverse = ceteris_inverse'
    generate double ceteris_fit = 0
    local basis ""
    forvalues i = 1/`count' {
        replace ceteris_fit = ceteris_fit + ceteris_basis`i'^2
        local basis "`basis' ceteris_basis`i'"
    }
    matrix ceteris_lone = J(`count', 1, 0)
    egen double ceteris_share = total(ceteris_fit), by(ceteris_group)
    local groups ""
    quietly count if ceteris_share >= @alone
    scalar ceteris_own_group = r(N) > 0
    if r(N) > 0 {
        quietly levelsof ceteris_group if ceteris_share >= @alone, local(groups)
    }
    foreach group of local groups {
        matrix accum ceteris_cross = `basis' if ceteris_group == `group', noconstant
        matrix symeigen ceteris_vectors ceteris_values = ceteris_cross
        forvalues i = 1/`count' {
            if ceteris_values[1, `i'] >= @alone {
                matrix ceteris_lone = ceteris_lone, ceteris_vectors[1..., `i']
            }
        }
    }
    set seed 1
    generate double ceteris_drawn = rnormal()
    regress ceteris_drawn `basis', noconstant
    predict double ceteris_residual if e(sample), residuals
    generate double ceteris_one_row = 1
    egen double ceteris_rows_there = total(ceteris_one_row), by(ceteris_group)
    local scores ""
    local summed ""
    forvalues i = 1/`count' {
        generate double ceteris_score`i' = ceteris_basis`i' * ceteris_residual
        egen double ceteris_sum`i' = total(ceteris_score`i'), by(ceteris_group)
        * Each cluster's sum counts once, spread over its rows.
        replace ceteris_sum`i' = ceteris_sum`i' / sqrt(ceteris_rows_there)
        local scores "`scores' ceteris_score`i'"
        local summed "`summed' ceteris_sum`i'"
    }
    matrix accum ceteris_cross = `scores', noconstant
    matrix symeigen ceteris_vectors ceteris_values = ceteris_cross
    scalar ceteris_norm = sqrt(ceteris_values[1, 1])
    ceteris_basis `summed', stub(ceteris_turned)
    matrix ceteris_scores = ceteris_triangle' / ceteris_norm
    matrix svd ceteris_left_ways ceteris_spread ceteris_right_ways = ceteris_scores
    generate double ceteris_beyond = 0
    forvalues j = 1/`count' {
        if ceteris_spread[1, `j'] <= 1e-8 {
            generate double ceteris_part = 0
            forvalues i = 1/`count' {
                replace ceteris_part = ceteris_part + ceteris_right_ways[`i', `j'] * ceteris_basis`i'
            }
            replace ceteris_beyond = ceteris_beyond + ceteris_part^2
            drop ceteris_part
        }
    }
    egen double ceteris_reach = max(ceteris_beyond), by(ceteris_group)
    matrix ceteris_few = J(`count', `count', 0)
    quietly count if ceteris_reach > 1e-16
    if r(N) > 0 {
        matrix accum ceteris_cross = `basis' if ceteris_reach > 1e-16, noconstant
        matrix symeigen ceteris_vectors ceteris_values = ceteris_cross
        forvalues i = 1/`count' {
            if ceteris_values[1, `i'] >= @alone {
                matrix ceteris_vector = ceteris_vectors[1..., `i']
                matrix ceteris_few = ceteris_few + ceteris_vector * ceteris_vector'
            }
        }
    }
    drop ceteris_group-ceteris_reach
end

* Keeps what ceteris_lone found with the last model.
program ceteris_marked, eclass
    ereturn matrix ceteris_inverse = ceteris_inverse, copy
    ereturn matrix ceteris_lone = ceteris_lone, copy
    ereturn matrix ceteris_scores = ceteris_scores, copy
    ereturn matrix ceteris_few = ceteris_few, copy
end

* Takes sums of the last model's coefficients, each written "term weight term weight", with a comma between two.
* ceteris_rest is 1 when one of them rests on the rows of one cluster alone, 2 when too few clusters' rows tell them
* apart, and 0 when Ceteris can test them together.
program ceteris_rests
    scalar ceteris_rest = 0
    matrix ceteris_ways = e(ceteris_inverse)
    matrix ceteris_own_ways = e(ceteris_lone)
    matrix ceteris_shared = e(ceteris_few)
    local terms = rowsof(ceteris_ways)
    local sums = 1
    matrix ceteris_weights1 = J(1, `terms', 0)
    local at ""
    local words = wordcount("`0'")
    forvalues i = 1/`words' {
        local word = word("`0'", `i')
        if "`word'" == "," {
            local sums = `sums' + 1
            matrix ceteris_weights`sums' = J(1, `terms', 0)
        }
        else if "`at'" == "" {
            local at = rownumb(ceteris_ways, "`word'")
        }
        else {
            matrix ceteris_weights`sums'[1, `at'] = ceteris_weights`sums'[1, `at'] + (`word')
            local at ""
        }
    }
    forvalues i = 1/`sums' {
        matrix ceteris_way = ceteris_weights`i' * ceteris_ways
        matrix ceteris_square = ceteris_way * ceteris_way'
        scalar ceteris_norm = sqrt(ceteris_square[1, 1])
        matrix ceteris_way = ceteris_way / ceteris_norm
        if `i' > 1 {
            forvalues pass = 1/2 {
                matrix ceteris_part = ceteris_way * ceteris_tested'
                matrix ceteris_way = ceteris_way - ceteris_part * ceteris_tested
            }
            matrix ceteris_square = ceteris_way * ceteris_way'
            scalar ceteris_norm = sqrt(ceteris_square[1, 1])
            matrix ceteris_way = ceteris_way / ceteris_norm
            matrix ceteris_tested = ceteris_tested \ ceteris_way
        }
        else {
            matrix ceteris_tested = ceteris_way
        }
        matrix ceteris_part = ceteris_way * ceteris_own_ways
        matrix ceteris_square = ceteris_part * ceteris_part'
        if ceteris_square[1, 1] > 1 - @alone {
            scalar ceteris_rest = 1
        }
    }
    if ceteris_rest == 0 & `sums' > 1 & trace(ceteris_shared) > 0.5 {
        matrix ceteris_part = ceteris_shared * ceteris_tested'
        matrix ceteris_summed = e(ceteris_scores)
        matrix ceteris_summed = ceteris_summed * ceteris_part
        matrix svd ceteris_left_ways ceteris_cosines ceteris_right_ways = ceteris_part
        matrix svd ceteris_left_ways ceteris_spread ceteris_right_ways = ceteris_summed
        local gap = 0
        forvalues i = 1/`sums' {
            local gap = `gap' + (ceteris_cosines[1, `i'] > 1e-8) - (ceteris_spread[1, `i'] > 1e-8)
        }
        if `gap' > 0 {
            scalar ceteris_rest = 2
        }
    }
    if ceteris_rest == 1 {
        display "Ceteris gives no test here: the rows of one cluster alone identify what it tests, and its standard"
        display "error would leave that cluster's own error out."
    }
    if ceteris_rest == 2 {
        display "Ceteris gives no test here: only the rows of a few clusters identify what it tests, too few to tell"
        display "its parts from one another."
    }
end

* Warns when under 10 clusters identify the 0/1 terms of the test above it, whose sums ceteris_rests read last: such a
* test tends to reject too often. They are the fewest behind any set of rows those terms set apart between them, by the
* rule below, a category's base among them. Its arguments are what to call the terms and the clusters, the
* clusters' column and, under fixed effects, which leave a term only what changes within a unit, the units' column.
program ceteris_few_identify
    args tested groups by unit
    local so "so this clustered test tends to reject too often."
    local names : rownames ceteris_ways
    local sums = rowsof(ceteris_tested)
    matrix ceteris_weighs = ceteris_weights1
    forvalues i = 2/`sums' {
        matrix ceteris_weighs = ceteris_weighs \ ceteris_weights`i'
    }
    * Each set has a column of its rows, ceteris_set1 and so on, one in ceteris_totals of what they weigh in each sum,
    * and its clusters in ceteris_counts.
    local sets = 0
    foreach name of local names {
        local at = rownumb(ceteris_ways, "`name'")
        local weighed = 0
        forvalues i = 1/`sums' {
            local weighed = `weighed' + (ceteris_weighs[`i', `at'] != 0)
        }
        if "`name'" != "_cons" & `weighed' > 0 {
            quietly count if e(sample) & !inlist(`name', 0, 1)
            if r(N) == 0 {
                quietly generate double ceteris_new = `name' if e(sample)
                matrix ceteris_total = ceteris_weighs[1..., `at']
                ceteris_add_set `sets' . `by' `unit'
                drop ceteris_new
                local sets = `sets' + 1
            }
        }
    }
    local terms = `sets'
    local most = `sets' + 300
    * Sets that share no row leave out a set of their own, as a category's dummies do their base. Each two such sets
    * start a family of them, which takes in every other that fits. Where the terms are 20 or fewer, each set that fits
    * the two is in some family with them; with more that would take too long.
    local listed = 0
    local families = 0
    local i = 1
    while `i' <= `sets' {
        forvalues j = 1/`i' {
            * The sets each new one shares no row with.
            while `listed' < `sets' {
                local listed = `listed' + 1
                local apart`listed' ""
                forvalues k = 1/`listed' {
                    quietly count if ceteris_set`listed' == 1 & ceteris_set`k' == 1
                    if r(N) == 0 {
                        local apart`listed' "`apart`listed'' `k'"
                        local apart`k' "`apart`k'' `listed'"
                    }
                }
            }
            local pair "`i' `j'"
            local start : list j in apart`i'
            if `i' == `j' {
                local pair "`i'"
                local start = 1
            }
            * Under fixed effects fewer clusters may change between two sets and the rest than between the two.
            if `start' & "`unit'" != "" & `i' != `j' {
                quietly generate double ceteris_new = max(ceteris_set`i', ceteris_set`j') if e(sample)
                ceteris_identified ceteris_new `by' `unit'
                if ceteris_identify < min(ceteris_counts[1, `i'], ceteris_counts[1, `j']) {
                    matrix ceteris_total = ceteris_totals[1..., `i'] + ceteris_totals[1..., `j']
                    ceteris_add_set `sets' `most' `by' `unit'
                    local sets = colsof(ceteris_totals)
                }
                drop ceteris_new
            }
            if `start' {
                local fits : list apart`i' & apart`j'
                local left ""
                if `terms' <= 20 {
                    local left "`fits'"
                }
                local had = 0
                local f = 1
                while `f' <= `families' & (`had' == 0 | "`left'" != "") {
                    local holds : list pair in family`f'
                    if `holds' {
                        local had = 1
                        local left : list left - family`f'
                    }
                    local f = `f' + 1
                }
                while `had' == 0 | "`left'" != "" {
                    local had = 1
                    local family "`pair'"
                    local room "`fits'"
                    local next ""
                    if "`left'" != "" {
                        local next : word 1 of `left'
                    }
                    while "`room'" != "" {
                        if "`next'" == "" {
                            local next : word 1 of `room'
                        }
                        local family "`family' `next'"
                        local room : list room & apart`next'
                        local next ""
                    }
                    local left : list left - family
                    local families = `families' + 1
                    local family`families' "`family'"
                    quietly generate double ceteris_new = 1 if e(sample)
                    matrix ceteris_total = J(`sums', 1, 0)
                    foreach k of local family {
                        quietly replace ceteris_new = 0 if ceteris_set`k' == 1
                        matrix ceteris_total = ceteris_total - ceteris_totals[1..., `k']
                    }
                    ceteris_add_set `sets' `most' `by' `unit'
                    local sets = colsof(ceteris_totals)
                    drop ceteris_new
                }
            }
        }
        local i = `i' + 1
    }
    * A set the test puts no weight on isn't tested, as the base when it weighs a category's dummies against others.
    scalar ceteris_identify = .
    forvalues i = 1/`sums' {
        scalar ceteris_size = 0
        forvalues k = 1/`terms' {
            scalar ceteris_size = ceteris_size + abs(ceteris_totals[`i', `k'])
        }
        forvalues k = 1/`sets' {
            if abs(ceteris_totals[`i', `k']) > 1e-8 * ceteris_size {
                scalar ceteris_identify = min(ceteris_identify, ceteris_counts[1, `k'])
            }
        }
    }
    forvalues k = 1/`sets' {
        drop ceteris_set`k'
    }
    * At least 2, since what one cluster alone identifies has no test.
    if ceteris_identify < 10 {
        display "Only " ceteris_identify " `groups' identify `tested', `so'"
    }
end

* Adds the rows where ceteris_new is 1, which weigh ceteris_total, to the sets of ceteris_few_identify, unless they are
* none, all or a set it has, or it has the most it may.
program ceteris_add_set
    args sets most by unit
    quietly count if ceteris_new == 1
    local kept = r(N) > 0
    quietly count if ceteris_new == 0
    local kept = `kept' & r(N) > 0
    forvalues k = 1/`sets' {
        quietly count if ceteris_new != ceteris_set`k'
        local kept = `kept' & r(N) > 0
    }
    * Dozens of dummies that hardly overlap would never end, so it stops at 300 sets beyond the terms' own.
    if `kept' & `sets' < `most' {
        ceteris_identified ceteris_new `by' `unit'
        if `sets' == 0 {
            matrix ceteris_totals = ceteris_total
            matrix ceteris_counts = J(1, 1, ceteris_identify)
        }
        else {
            matrix ceteris_totals = ceteris_totals, ceteris_total
            matrix ceteris_counts = ceteris_counts, J(1, 1, ceteris_identify)
        }
        local next = `sets' + 1
        quietly generate double ceteris_set`next' = ceteris_new
    }
end

* Sets ceteris_identify to the number of clusters that identify this 0/1 column: those with a row where it is 1 or,
* given the units' column, those with a unit it changes in.
program ceteris_identified
    args column by unit
    quietly generate double ceteris_value = `column'
    if "`unit'" != "" {
        quietly egen double ceteris_low = min(ceteris_value), by(`unit')
        quietly egen double ceteris_high = max(ceteris_value), by(`unit')
        quietly replace ceteris_value = ceteris_low < ceteris_high if !missing(ceteris_value)
        drop ceteris_low ceteris_high
    }
    quietly egen byte ceteris_tag = tag(`by') if ceteris_value == 1
    quietly count if ceteris_tag == 1
    scalar ceteris_identify = r(N)
    drop ceteris_tag ceteris_value
end
