"""The Stata do-file of a project (SPEC P2.4): it loads each dataset as the app reads it, rebuilds each run's Clean
pipeline and terms from the recipes that run used, and estimates and tests every run in the order it was made.

It holds the project's recipes and specs, never a fitted number (rule 5). Text from the project reaches the file only
through _names, _text and _note, and numbers through _number: Stata expands macros inside quotes and reads /* and ///
inside comments, so any other way in could run as code.
"""

from dataclasses import replace
from string import Template

from ..contracts import Project
from ..described import runs
from ..regression.least_squares import ALONE
from ..regression.panel import POSITIVE
from .frame import _CannotWrite, _frame
from .load import _NUMBER_CELL, _NUMBER_KINDS, _Data, _load, _long_numbers, _names, _uses
from .run import _heading, _run
from .syntax import _note

# What pandas skips around a number.
_BLANK = r"[ \t\n\x0B\f\r]"
_INFINITE = "^[+-]?[iI][nN][fF]([iI][nN][iI][tT][yY])?$"
# The start of any text pandas may read as a date with the year first, and the two forms that each sort as dates do.
# Stata's date() takes no year before 100.
_LIKE_A_DATE = rf"^{_BLANK}*[0-9]{{4}}({_BLANK}*$|[-/. ]|[0-9]{{4}}([T ]|{_BLANK}*$))"
_MONTH = "^(?!00)[0-9]{4}-[0-9]{2}$"
_DAY = "^(?!00)[0-9]{4}-[0-9]{2}-[0-9]{2}$"
# r"" and $$ keep the regular expressions and the end-of-text sign as Stata reads them.
_PRELUDE = Template(r"""$title
*
* Ceteris wrote this from the project file, for Stata 17 or later. It reads each dataset from data/ as Ceteris loaded
* it, rebuilds each run's Clean steps and built terms from the recipes that run used, estimates every run in the order
* it was made and runs its tests again. Run the whole file in the unzipped project folder, beside data/. It clears
* Stata's memory first.
*
* Where the data can't give a standard error or a test, Ceteris says so and gives no number. Stata may still print one,
* but not for a coefficient that one cluster's rows alone identify or a test that too few clusters decide: the do-file
* leaves those out and says so.

version 17
clear all
set varabbrev off

* A text column becomes numbers when every value in it reads as one, by the rule Ceteris uses: no leading zero, in an
* Excel file no text but plain digits, and no whole number of 2^53 or more beside an empty value. Past 2^53 a double
* can't hold every whole number, so a file's column with a longer one stays text here, marked for ceteris_known. An
* infinite value becomes the largest or smallest number.
program ceteris_numbers
    syntax varlist [, csv marked]
    foreach column of local varlist {
        capture confirm string variable `column'
        if _rc == 0 {
            generate ceteris_plain = ustrregexra(`column', "^$blank+|$blank+$$", "")
            generate byte ceteris_infinite = ustrregexm(ceteris_plain, "$infinite")
            quietly count if `column' != "" & ceteris_infinite == 0 & ///
                !ustrregexm(ceteris_plain, "^[+-]?([0-9]+[.]?[0-9]*|[.][0-9]+)([eE][+-]?[0-9]+)?$$")
            local odd = r(N)
            quietly count if ustrregexm(ceteris_plain, "^[+-]?0[0-9]")
            local odd = `odd' + r(N)
            if "`csv'`marked'" == "" {
                quietly count if `column' != "" & !ustrregexm(`column', "$number_cell") & ///
                    !ustrregexm(`column', "^[+-]?([0-9]+[.]?[0-9]*|[.][0-9]+)$$")
                local odd = `odd' + r(N)
            }
            if `odd' == 0 {
                generate double ceteris_number = real(ceteris_plain)
                replace ceteris_number = cond(substr(ceteris_plain, 1, 1) == "-", mindouble(), maxdouble()) ///
                    if ceteris_infinite == 1
                assert !missing(ceteris_number) if `column' != ""
                generate byte ceteris_whole = ustrregexm(ceteris_plain, "^[+-]?[0-9]+$$")
                quietly count if ceteris_whole == 0 & `column' != ""
                local others = r(N)
                quietly count if ceteris_whole == 1 & abs(ceteris_number) >= 2^53
                local long = r(N)
                quietly count if `column' == ""
                local gaps = r(N)
                quietly count if ceteris_whole == 1 & abs(ceteris_number) >= 2^63
                if `gaps' > 0 & `long' > 0 & `others' == 0 & "`csv'`marked'" != "" {
                    drop ceteris_number
                }
                else {
                    if "`marked'" == "" & (r(N) > 0 | (`long' > 0 & (`others' == 0 | "`csv'" == ""))) {
                        char `column'[ceteris_unsure] compared
                        quietly count if `column' != "" & !ustrregexm(`column', "^(0|-?[1-9][0-9]*)\z")
                        if r(N) > 0 | (`others' + `gaps' > 0 & "`csv'" == "") {
                            char `column'[ceteris_unsure] any
                        }
                        drop ceteris_number
                    }
                    else {
                        drop `column'
                        rename ceteris_number `column'
                    }
                }
                drop ceteris_whole
            }
            drop ceteris_plain ceteris_infinite
        }
    }
end

* A text column of nothing but true and false becomes 1 and 0, unless Stata can't be sure of it. Ceteris takes them in
* any mix of capitals only as it loads a CSV file.
program ceteris_booleans
    syntax varlist [, csv]
    foreach column of local varlist {
        capture confirm string variable `column'
        if _rc == 0 & "`: char `column'[ceteris_unsure]'" == "" {
            quietly count if `column' != "" & !inlist(`column', "True", "TRUE", "true", "False", "FALSE", "false") & ///
                !("`csv'" != "" & inlist(strlower(`column'), "true", "false"))
            if r(N) == 0 {
                replace `column' = cond(strlower(`column') == "true", "1", "0") if `column' != ""
            }
        }
    }
end

* A number among text becomes the text Ceteris makes of it: its digits, or the fewest decimals that give it back.
program ceteris_written
    args column number whole
    replace `column' = "" if !missing(`number')
    replace `column' = strtrim(strofreal(`number', "%40.0f")) + "`whole'" ///
        if `number' == floor(`number') & !missing(`number') & ("`whole'" == "" | abs(`number') < 1e16)
    forvalues decimals = 22(-1)1 {
        replace `column' = strtrim(strofreal(`number', "%40.`decimals'f")) ///
            if `number' != floor(`number') & abs(`number') >= 1e-4 & ///
            real(strtrim(strofreal(`number', "%40.`decimals'f"))) == `number'
    }
    quietly count if `column' == "" & !missing(`number')
    if r(N) > 0 {
        char `column'[ceteris_unsure] any
    }
end

* Stops at a step or run that uses a column Stata may hold otherwise than Ceteris: any use, or only a comparison.
program ceteris_known
    syntax varlist [, compared]
    foreach column of local varlist {
        local unsure : char `column'[ceteris_unsure]
        if "`unsure'" == "any" | ("`unsure'" == "compared" & "`compared'" != "") {
            display as error "Stata can't be sure it holds `column' as Ceteris does, so the do-file stops here."
            exit 459
        }
    }
end

* Arithmetic on Stata's largest number isn't arithmetic on an infinite value.
program ceteris_finite
    syntax varlist
    foreach column of local varlist {
        quietly count if inlist(`column', mindouble(), maxdouble())
        if r(N) > 0 {
            display as error "`column' holds an infinite value, so the do-file stops here."
            exit 459
        }
    }
end

* Ceteris compares a text column that holds only dates as dates. The same text is the same date, and the order of the
* text theirs, only when each is written as year-month-day, or each as year-month, and so is the date they are compared
* with. ceteris_form is 1 for days, 2 for months and 0 for any other column, compared as it is.
program ceteris_dates
    syntax varname [, another]
    scalar ceteris_form = 0
    capture confirm string variable `varlist'
    if _rc == 0 {
        quietly count if `varlist' != "" & !ustrregexm(`varlist', "$like_a_date")
        if r(N) == 0 {
            quietly count if `varlist' != "" & !ustrregexm(`varlist', "$day")
            local days = r(N) == 0
            quietly count if `varlist' != "" & !ustrregexm(`varlist', "$month")
            if (`days' == 0 & r(N) > 0) | "`another'" != "" {
                display as error "`varlist' has dates that aren't written as year-month-day, so the do-file stops here."
                exit 459
            }
            local first = cond(`days' == 1, "", "-01")
            * One date that no calendar has makes the column text in Ceteris.
            quietly count if `varlist' != "" & missing(date(`varlist' + "`first'", "YMD"))
            if r(N) == 0 {
                scalar ceteris_form = cond(`days' == 1, 1, 2)
            }
        }
    }
end

* Ceteris groups the rows of a text column that holds only dates by date. One date is one text only when all are written
* one way, and none with a time zone.
program ceteris_grouped
    syntax varlist
    foreach column of local varlist {
        capture confirm string variable `column'
        if _rc == 0 {
            quietly count if `column' != "" & !ustrregexm(`column', "$like_a_date")
            if r(N) == 0 {
                generate ceteris_shape = ustrregexra(`column', "[0-9]", "0")
                egen long ceteris_written = group(ceteris_shape)
                quietly count if (ceteris_written > 1 | ustrregexm(`column', "[0-9][T ].*[+-]")) & `column' != ""
                drop ceteris_shape ceteris_written
                if r(N) > 0 {
                    display as error "`column' may hold one date written in two ways, so the do-file stops here."
                    exit 459
                }
            }
        }
    }
end

* A CSV column that stays text so that its long whole numbers stay apart is doubles in a model, as in Ceteris.
program ceteris_doubles
    syntax varlist
    foreach column of local varlist {
        capture confirm string variable `column'
        if _rc == 0 {
            generate double ceteris_number = real(`column')
            assert !missing(ceteris_number) if `column' != ""
            drop `column'
            rename ceteris_number `column'
        }
    }
end

* Stata estimates a smaller model when it finds a regressor collinear, and that isn't the run Ceteris estimated.
program ceteris_complete
    local terms : colnames e(b)
    if strpos(" `terms'", " o.") > 0 {
        display as error "Stata left out a regressor as collinear, so this isn't the model Ceteris estimated."
        exit 459
    }
end

* Under 40 clusters, clustered standard errors tend to be too small. Its argument is what to call them: units when they
* are the panel's.
program ceteris_few_clusters
    args groups
    if e(N_clust) < 40 {
        display "Only " e(N_clust) " `groups': clustered SEs tend to be too small with under 40."
    }
end

* xtreg works from the units' averages, which lose digits when a column lies far from zero for its range.
program ceteris_level
    syntax varlist
    generate byte ceteris_sample = e(sample)
    foreach column of local varlist {
        egen double ceteris_low = min(`column') if ceteris_sample == 1
        egen double ceteris_high = max(`column') if ceteris_sample == 1
        quietly count if ceteris_sample == 1 & abs(ceteris_low) > 1e7 * (ceteris_high - ceteris_low)
        if r(N) > 0 {
            display as error "`column' lies so far from zero that Stata's averages may round away digits Ceteris keeps."
            display as error "The do-file stops here."
            exit 459
        }
        drop ceteris_low ceteris_high
    }
    drop ceteris_sample
end

* The last model again, with its covariance times a factor and with t and F on the degrees of freedom given.
program ceteris_posted, eclass
    args factor df
    tempname scale b V
    tempvar used
    scalar `scale' = `factor'
    matrix `b' = e(b)
    matrix `V' = e(V) * `scale'
    generate byte `used' = e(sample)
    local n = e(N)
    local left = `df'
    ereturn post `b' `V', esample(`used') obs(`n') dof(`left')
    ereturn local cmd "ceteris_posted"
    ereturn display
end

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
* that one cluster alone identifies as columns, after one of zeros. ceteris_scores is the triangle of a drawn outcome's
* scores, summed by cluster. Where those leave directions unmeasured, ceteris_few projects on what only the clusters
* that vary there identify.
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
    quietly count if ceteris_share >= $alone
    if r(N) > 0 {
        quietly levelsof ceteris_group if ceteris_share >= $alone, local(groups)
    }
    foreach group of local groups {
        matrix accum ceteris_cross = `basis' if ceteris_group == `group', noconstant
        matrix symeigen ceteris_vectors ceteris_values = ceteris_cross
        forvalues i = 1/`count' {
            if ceteris_values[1, `i'] >= $alone {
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
            if ceteris_values[1, `i'] >= $alone {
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
        if ceteris_square[1, 1] > 1 - $alone {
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

* The variable of interest's effect as Ceteris's Result and Robustness read it: a sum of the last model's coefficients,
* written "term weight term weight", with its SE, t, p and interval on the model's degrees of freedom. A weight is a
* number or a scalar: a macro would keep fewer of its digits.
program ceteris_effect
    matrix ceteris_spread = e(V)
    matrix ceteris_weighed = J(1, rowsof(ceteris_spread), 0)
    scalar ceteris_effect = 0
    local term ""
    foreach word of local 0 {
        if "`term'" == "" {
            local term "`word'"
        }
        else {
            local at = colnumb(ceteris_spread, "`term'")
            matrix ceteris_weighed[1, `at'] = ceteris_weighed[1, `at'] + (`word')
            scalar ceteris_effect = ceteris_effect + (`word') * _b[`term']
            local term ""
        }
    }
    matrix ceteris_spread = ceteris_weighed * ceteris_spread * ceteris_weighed'
    scalar ceteris_effect_se = sqrt(ceteris_spread[1, 1])
    scalar ceteris_effect_t = ceteris_effect / ceteris_effect_se
    scalar ceteris_effect_p = 2 * ttail(e(df_r), abs(ceteris_effect_t))
    scalar ceteris_effect_low = ceteris_effect - invttail(e(df_r), 0.025) * ceteris_effect_se
    scalar ceteris_effect_high = ceteris_effect + invttail(e(df_r), 0.025) * ceteris_effect_se
    display "Effect = " %21.0g ceteris_effect
    display "  SE = " %21.0g ceteris_effect_se
    display "  t = " %21.0g ceteris_effect_t
    display "  p = " %21.0g ceteris_effect_p
    display "  95% interval: " %21.0g ceteris_effect_low " to " %21.0g ceteris_effect_high
end

* The same under clustered standard errors, without the numbers that too few clusters decide.
program ceteris_effect_clustered
    quietly ceteris_rests `0'
    if ceteris_rest == 0 {
        ceteris_effect `0'
    }
    else {
        quietly ceteris_effect `0'
        scalar ceteris_effect_se = .
        display "Effect = " %21.0g ceteris_effect
        display "Ceteris gives it no standard error: the rows of one cluster alone identify it."
    }
end

* The last effect, in log points of the outcome, as its exact percentage change: the SE by the delta method, and the
* interval from the ends of the effect's. beside: the same model's covariance under the other SEs Ceteris shows, since
* it leaves the percentage out under both when a number of either can't be held.
program ceteris_percent
    args beside
    scalar ceteris_exact = 100 * expm1(ceteris_effect)
    scalar ceteris_withheld = missing(ceteris_exact)
    scalar ceteris_other_se = .
    if "`beside'" != "" {
        matrix ceteris_spread = ceteris_weighed * `beside' * ceteris_weighed'
        scalar ceteris_other_se = sqrt(ceteris_spread[1, 1])
    }
    * The effect's own SE comes last, so its numbers are the ones left to show.
    foreach se in ceteris_other_se ceteris_effect_se {
        if !missing(`se') {
            scalar ceteris_exact_se = 100 * exp(ceteris_effect) * `se'
            scalar ceteris_exact_low = 100 * expm1(ceteris_effect - invttail(e(df_r), 0.025) * `se')
            scalar ceteris_exact_high = 100 * expm1(ceteris_effect + invttail(e(df_r), 0.025) * `se')
            if missing(ceteris_exact_se, ceteris_exact_low, ceteris_exact_high) | ///
                ceteris_exact_se < c(smallestdouble) {
                scalar ceteris_withheld = 1
            }
        }
    }
    if ceteris_withheld == 1 {
        display "No exact percentage change: it is too large for a number, or its SE too close to zero."
    }
    else {
        display "Exact percentage change = " %21.0g ceteris_exact
        if !missing(ceteris_effect_se) {
            display "  SE = " %21.0g ceteris_exact_se
            display "  95% interval: " %21.0g ceteris_exact_low " to " %21.0g ceteris_exact_high
        }
    }
end

* The smallest effect the model has an 80 percent chance to detect at the 5 percent level, by the standard
* approximation, from the last effect's SE.
program ceteris_detectable
    args unit
    if missing(ceteris_effect_se) {
        display "Ceteris gives no smallest detectable effect: the effect has no standard error."
    }
    else {
        scalar ceteris_smallest = (invttail(e(df_r), 0.025) + invttail(e(df_r), 0.2)) * ceteris_effect_se
        local measure "in the effect's own units"
        if "`unit'" == "percent" {
            local measure "in log points, since the percentage is too large for a number"
            if !missing(100 * expm1(ceteris_smallest)) {
                scalar ceteris_smallest = 100 * expm1(ceteris_smallest)
                local measure "percent"
            }
        }
        display "Smallest detectable effect = " %21.0g ceteris_smallest " `measure'"
    }
end

* Makes ceteris_is_gap 1 when the product of these two columns is an extra gap, which has no percentage: when each is 0
* or 1 and the model holds it. unheld names those that aren't regressors. Fixed effects hold one of them when it never
* changes within a unit.
program ceteris_extra
    syntax varlist [, unheld(varlist)]
    scalar ceteris_is_gap = 1
    foreach column of local varlist {
        quietly count if e(sample) & !inlist(`column', 0, 1)
        if r(N) > 0 {
            scalar ceteris_is_gap = 0
        }
    }
    generate byte ceteris_sample = e(sample)
    foreach column of local unheld {
        ceteris_changes `column' ceteris_unit
        if ceteris_changing == 1 {
            scalar ceteris_is_gap = 0
        }
    }
    drop ceteris_sample
end

* Stata's results hold variances, the squares of such numbers, and a double can't hold those. Ceteris rescales first.
program ceteris_sized
    syntax varlist
    foreach column of local varlist {
        quietly summarize `column'
        scalar ceteris_size = max(abs(r(min)), abs(r(max)))
        if !missing(ceteris_size) & ceteris_size != 0 & (ceteris_size > 1e70 | ceteris_size < 1e-70) {
            display as error "`column' is too large or too small for Stata's variances, so the do-file stops here."
            exit 459
        }
    }
end

* Stops where Stata read another table from a file than Ceteris did.
program ceteris_counts
    args rows columns
    if _N != `rows' | c(k) != `columns' {
        display as error "Ceteris read `rows' rows and `columns' columns from this file, and Stata " _N " and " c(k) "."
        display as error "The do-file stops here."
        exit 459
    }
end

* Drops the columns that hold nothing from the one given on, the first past the last name. A separator at the end of
* every row makes one.
program ceteris_spare
    args first
    local width = c(k)
    forvalues extra = `first'/`width' {
        quietly count if v`extra' != ""
        if r(N) == 0 {
            drop v`extra'
        }
    }
end

* Stops unless a column's nearest filled cell on these rows, those above the data, is the name given after it as an
* expression.
program ceteris_above
    gettoken column name : 0
    replace `column' = ustrtrim(subinstr(`column', char(34), "", .))
    generate long ceteris_place = cond(`column' == "", 0, _n)
    quietly summarize ceteris_place
    if `column'[r(max)] != (`name') {
        display as error "The rows above the data don't give column `column' the name Ceteris read."
        display as error "The do-file stops here."
        exit 459
    }
    drop ceteris_place
end

* The last model's table without the coefficients that one cluster alone identifies, which come under it with the
* reason, and without Stata's overall F where Ceteris gives none.
program ceteris_shown, eclass
    ceteris_marked
    matrix ceteris_named = e(ceteris_inverse)
    local names : colnames e(b)
    local given ""
    local alone ""
    local slopes ""
    foreach name of local names {
        * Fixed effects' constant, which Ceteris doesn't show, has no row there.
        if !missing(rownumb(ceteris_named, "`name'")) {
            quietly ceteris_rests `name' 1
            if ceteris_rest == 1 {
                local alone "`alone' `name'"
            }
            else {
                local given "`given' `name'"
            }
            if "`name'" != "_cons" & "`slopes'" != "" {
                local slopes "`slopes' ,"
            }
            if "`name'" != "_cons" {
                local slopes "`slopes' `name' 1"
            }
        }
    }
    quietly ceteris_rests `slopes'
    local overall = ceteris_rest == 0
    local header = inlist("`e(cmd)'", "regress", "xtreg")
    if "`alone'" != "" | (`overall' == 0 & `header' == 1) {
        estimates store ceteris_full
        display "Number of obs = " e(N)
        local count = wordcount("`given'")
        if `count' > 0 {
            matrix ceteris_b_all = e(b)
            matrix ceteris_V_all = e(V)
            matrix ceteris_b_given = J(1, `count', 0)
            matrix ceteris_V_given = J(`count', `count', 0)
            forvalues i = 1/`count' {
                local f = colnumb(ceteris_V_all, word("`given'", `i'))
                matrix ceteris_b_given[1, `i'] = ceteris_b_all[1, `f']
                forvalues j = 1/`count' {
                    local g = colnumb(ceteris_V_all, word("`given'", `j'))
                    matrix ceteris_V_given[`i', `j'] = ceteris_V_all[`f', `g']
                }
            }
            matrix colnames ceteris_b_given = `given'
            matrix colnames ceteris_V_given = `given'
            matrix rownames ceteris_V_given = `given'
            local n = e(N)
            local left = e(df_r)
            ereturn post ceteris_b_given ceteris_V_given, obs(`n') dof(`left')
            ereturn local cmd "ceteris_shown"
            ereturn display
            quietly estimates restore ceteris_full
        }
        if `header' == 1 & `overall' == 0 {
            display "Stata's overall F isn't shown: too few clusters' rows decide it for Ceteris to give one."
        }
    }
    else if "`e(cmd)'" == "regress" {
        regress
    }
    else if "`e(cmd)'" == "xtreg" {
        xtreg
    }
    else {
        ereturn display
    }
    if "`alone'" != "" {
        display "Ceteris gives these an estimate but no standard error, t, p or interval. The rows of one cluster"
        display "alone identify each, so Stata's standard error would leave out that cluster's own error and be far"
        display "too small."
        foreach name of local alone {
            display "`name' = " %21.0g _b[`name']
        }
    }
end

program ceteris_clustered
    syntax varlist, by(varname)
    estimates store ceteris_full
    generate byte ceteris_used = e(sample)
    frame copy work ceteris_design, replace
    drop ceteris_used
    frame change ceteris_design
    quietly keep if ceteris_used == 1
    generate double ceteris_one = 1
    quietly ceteris_lone ceteris_one `varlist', by(`by')
    matrix rownames ceteris_inverse = _cons `varlist'
    frame change work
    frame drop ceteris_design
    quietly estimates restore ceteris_full
    ceteris_shown
end

* The last xtreg by its formula, and more regressors with it: regress on each variable less its unit's average, or
* under random effects less the share of it that xtreg's variance components give.
program ceteris_transformed
    syntax varlist [, cluster(varname)]
    local model "`e(model)'"
    generate byte ceteris_used = e(sample)
    frame copy work ceteris_panel, replace
    drop ceteris_used
    frame change ceteris_panel
    keep if ceteris_used == 1
    generate double ceteris_one = 1
    egen double ceteris_rows = total(ceteris_one), by(ceteris_unit)
    generate double ceteris_share = 1
    if "`model'" == "re" {
        replace ceteris_share = 1 - sqrt(e(sigma_e)^2 / (e(sigma_e)^2 + ceteris_rows * e(sigma_u)^2))
        replace ceteris_one = 1 - ceteris_share
    }
    foreach column of local varlist {
        egen double ceteris_average = mean(`column'), by(ceteris_unit)
        replace `column' = `column' - ceteris_share * ceteris_average
        drop ceteris_average
    }
    drop ceteris_share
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
    syntax varlist [, cluster(varname)]
    local slopes = wordcount("`varlist'") - 1
    matrix ceteris_own = e(V)
    estimates store ceteris_xtreg
    ceteris_transformed `varlist'
    matrix ceteris_classical = e(V)
    quietly estimates restore ceteris_xtreg
    matrix ceteris_same = ceteris_classical
    if "`cluster'" != "" {
        ceteris_transformed `varlist', cluster(`cluster')
        matrix ceteris_same = e(V)
        quietly estimates restore ceteris_xtreg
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
    generate byte ceteris_sample = e(sample)
    quietly levelsof ceteris_unit if ceteris_sample == 1, local(units)
    local units = wordcount("`units'")
    quietly levelsof `cluster' if ceteris_sample == 1, local(clusters)
    local clusters = wordcount("`clusters'")
    local kind = cond("`cluster'" == "ceteris_unit", "unit", "cluster")
    local few "than the model has slopes with the units' averages."
    if `units' <= wordcount("`regressors'") + 1 {
        display "The Hausman tests aren't here: they need more units `few'"
        drop ceteris_sample
        exit
    }
    quietly xtreg `varlist' if ceteris_sample == 1, re
    ceteris_factor `varlist'
    estimates store ceteris_random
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
    if "`moving'" != "" {
        quietly xtreg `outcome' `moving' if ceteris_sample == 1, fe
        estimates store ceteris_fixed
        local rank = e(rank)
        local names : colnames e(b)
        local collinear = strpos(" `names'", " o.") > 0
        foreach column of local moving {
            scalar ceteris_changing = 1
            if `shared' > 0 {
                ceteris_changes `column' `time'
            }
            local own = ceteris_changing
            if `collinear' == 1 {
                local others : list moving - column
                quietly xtreg `outcome' `others' if ceteris_sample == 1, fe
                if e(rank) == `rank' {
                    local own = 0
                }
            }
            if `own' == 1 {
                local compared "`compared' `column'"
            }
        }
    }
    local place = 0
    local made ""
    local averages ""
    local kept ""
    foreach column of local compared {
        local place = `place' + 1
        egen double ceteris_mean`place' = mean(`column') if ceteris_sample == 1, by(ceteris_unit)
        local made "`made' ceteris_mean`place'"
        quietly regress `varlist' `averages' ceteris_mean`place' if ceteris_sample == 1
        local names : colnames e(b)
        if strpos(" `names'", " o.") == 0 {
            local averages "`averages' ceteris_mean`place'"
            local kept "`kept' `column'"
        }
    }
    if "`kept'" == "" {
        display "The Hausman tests have nothing to compare: no regressor in both estimates changes within a unit,"
        display "beyond any that is the same for every unit in a period."
    }
    else {
        quietly estimates restore ceteris_random
        local slopes = wordcount("`varlist' `averages'") - 1
        scalar ceteris_rest = 0
        if `clusters' > `slopes' {
            ceteris_transformed `varlist' `averages', cluster(`cluster')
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
        else {
            display "The Hausman tests compare`kept'."
            display "Robust: the unit averages of these, added to random effects with its variance components kept."
            test `averages'
            if r(drop) == 1 {
                display as error "Stata dropped a restriction, so Ceteris gives neither test."
            }
            else {
                ceteris_textbook `kept'
                if ceteris_definite == 1 & "`kept'" == "`moving'" {
                    hausman ceteris_fixed ceteris_random
                }
            }
        }
    }
    foreach column of local made {
        drop `column'
    }
    drop ceteris_sample
end

* The textbook Hausman test of some coefficients, from the two classical estimates. Each is measured in fixed effects'
* standard errors, so that no regressor's scale decides whether the variances' difference is positive definite.
program ceteris_textbook
    syntax varlist
    local count = wordcount("`varlist'")
    quietly estimates restore ceteris_random
    matrix ceteris_b_random = e(b)
    matrix ceteris_V_random = e(V)
    quietly estimates restore ceteris_fixed
    matrix ceteris_b_fixed = e(b)
    matrix ceteris_V_fixed = e(V)
    matrix ceteris_gap = J(1, `count', 0)
    matrix ceteris_spread = J(`count', `count', 0)
    forvalues i = 1/`count' {
        local row = word("`varlist'", `i')
        local f = colnumb(ceteris_V_fixed, "`row'")
        local r = colnumb(ceteris_V_random, "`row'")
        scalar ceteris_se = sqrt(ceteris_V_fixed[`f', `f'])
        matrix ceteris_gap[1, `i'] = (ceteris_b_fixed[1, `f'] - ceteris_b_random[1, `r']) / ceteris_se
        forvalues j = 1/`count' {
            local column = word("`varlist'", `j')
            local g = colnumb(ceteris_V_fixed, "`column'")
            local s = colnumb(ceteris_V_random, "`column'")
            scalar ceteris_scale = sqrt(ceteris_V_fixed[`f', `f'] * ceteris_V_fixed[`g', `g'])
            matrix ceteris_spread[`i', `j'] = (ceteris_V_fixed[`f', `g'] - ceteris_V_random[`r', `s']) / ceteris_scale
        }
    }
    matrix symeigen ceteris_vectors ceteris_values = ceteris_spread
    scalar ceteris_definite = ceteris_values[1, `count'] > $positive
    if ceteris_definite == 1 {
        matrix ceteris_chi2 = ceteris_gap * inv(ceteris_spread) * ceteris_gap'
        display "Textbook: chi2(" `count' ") = " %21.0g ceteris_chi2[1, 1] ", p = " ///
            %21.0g chi2tail(`count', ceteris_chi2[1, 1])
    }
    else {
        display "Textbook: can't be computed here. The difference between the two estimates' variances isn't positive"
        display "definite. Stata's hausman would still print a number."
    }
end

* The last ivregress with the clustered standard errors that regress gives its second stage: the outcome less the
* coefficient times the first stage's residual, on what the first stage fits and the other regressors. That has
* ivregress's coefficients and residuals, and regress's factor (n - 1) / (n - k), as in Ceteris. ceteris_times is how
* many times these ivregress's own standard errors are.
program ceteris_second, eclass
    syntax varlist, endogenous(varname) instruments(varlist) cluster(varname)
    gettoken outcome regressors : varlist
    local others : list regressors - endogenous
    tempname slope b V
    tempvar used
    scalar `slope' = _b[`endogenous']
    matrix ceteris_own = e(V)
    generate byte `used' = e(sample)
    quietly regress `endogenous' `others' `instruments' if `used' == 1
    predict double ceteris_stage if e(sample), residuals
    generate double ceteris_outcome = `outcome' - `slope' * ceteris_stage
    generate double ceteris_fitted = `endogenous' - ceteris_stage
    quietly regress ceteris_outcome ceteris_fitted `others' if `used' == 1, vce(cluster `cluster')
    ceteris_complete
    quietly ceteris_clustered ceteris_fitted `others', by(`cluster')
    matrix rownames ceteris_inverse = _cons `endogenous' `others'
    drop ceteris_stage ceteris_outcome ceteris_fitted
    matrix `b' = e(b)
    matrix `V' = e(V)
    scalar ceteris_times = sqrt(trace(ceteris_own) / trace(`V'))
    matrix colnames `b' = `endogenous' `others' _cons
    matrix colnames `V' = `endogenous' `others' _cons
    matrix rownames `V' = `endogenous' `others' _cons
    local n = e(N)
    local left = e(df_r)
    ereturn post `b' `V', esample(`used') obs(`n') dof(`left')
    ereturn local cmd "ceteris_second"
    ereturn display
end
""")


def export_stata(project: Project) -> str:
    """A do-file for Stata 17 that rebuilds each run's pipeline and terms from their snapshots and estimates and tests
    every run, in the order they were made."""
    title = _note(f"Ceteris do-file for the project {project['name']}.")
    patterns = {"number_cell": _NUMBER_CELL, "infinite": _INFINITE, "like_a_date": _LIKE_A_DATE}
    patterns |= {"day": _DAY, "month": _MONTH}
    parts = [_PRELUDE.substitute(title=title, blank=_BLANK, positive=POSITIVE, alone=ALONE, **patterns)]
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
