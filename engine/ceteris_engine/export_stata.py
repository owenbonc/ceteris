"""The Stata do-file of a project (SPEC P2.4): it loads each dataset as the app reads it, rebuilds each run's Clean
pipeline and terms from the recipes that run used, and estimates and tests every run in the order it was made.

It holds the project's recipes and specs, never a fitted number (rule 5). Text from the project reaches the file only
through _names, _text and _note, and numbers through _number: Stata expands macros inside quotes and reads /* and ///
inside comments, so any other way in could run as code.
"""

import math
import re
from dataclasses import dataclass, replace
from fractions import Fraction
from itertools import groupby
from string import Template
from typing import Any

import pandas as pd

from . import EngineError
from .clean import _OPS, LONG_WHOLE
from .contracts import CleanBlock, ColumnRecipe, Project, TermRecipe
from .described import _PANEL_ESTIMATORS, _column_recipes, _comment, _estimator, _focus, grouped_by, stored_name
from .io import BOOLS, EXACT, SIGNS, iso_dates
from .regression.estimate import interaction_by, mde_form, product_of
from .regression.panel import POSITIVE
from .regression.wald import ALONE
from .terms import built_columns

_NUMBER_KINDS = {"numeric", "log", "binary"}
# The formats that give each cell or column a type, where Stata's dates are numbers.
_TYPED = {"xlsx", "xls", "dta"}
_VCE = {
    "classical": "",
    "HC0": ", vce(robust)",
    "HC1": ", vce(robust)",
    "HC2": ", vce(hc2)",
    "HC3": ", vce(hc3)",
}
_RESERVED = {"_all", "_b", "byte", "_coef", "_cons", "double", "float", "if", "in", "int", "long", "_n", "_N", "_pi"}
_RESERVED |= {"_pred", "_rc", "_se", "_skip", "strL", "using", "with", "_r_b", "_r_ci", "_r_cri", "_r_crlb", "_r_crub"}
_RESERVED |= {"_r_df", "_r_lb", "_r_p", "_r_se", "_r_ub", "_r_z"}
_RESERVED |= {f"_est_ceteris_{name}" for name in ("model", "xtreg", "random", "fixed", "full")}
_NAME_LENGTH = 32
# inlist takes at most 250 numbers.
_ROWS_IN_A_LINE = 200
# Up to here single precision holds every whole number.
_SINGLE_WHOLE = 2**24
# An Excel cell that holds a number, as the load has Stata write it: 17 digits hold any double, and no text looks so.
_CELL = "%24.16e"
_NUMBER_CELL = "^ *-?[0-9][.][0-9]{16}e[+-][0-9]+ *$"
_DATE_FORMAT = "^%-?[td]"
# macval keeps a $ or a quote in the file's name from being read as a macro.
_FILE = "`\"`macval(file)'\"'"
# How a .dta file whose text is UTF-8 starts, before its version.
_UNICODE_DTA = "<stata_dta><header><release>"
_ERRORS = ", ".join(f'"{e}"' for e in ["#N/A", "#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NUM!", "#NULL!"])
# What pandas skips around a number.
_BLANK = r"[ \t\n\x0B\f\r]"
# Stata's names for the encodings the app reads a CSV file in.
_ENCODINGS = {"utf-8-sig": "UTF-8", "utf-16": "UTF-16", "cp1252": "windows-1252"}
# The infinities as the app sends them, and what stands for them in Stata.
_INFINITIES = {"inf": "maxdouble()", "-inf": "mindouble()"}
_INFINITE = "^[+-]?[iI][nN][fF]([iI][nN][iI][tT][yY])?$"
# The start of any text pandas may read as a date with the year first, and the two forms that each sort as dates do.
# Stata's date() takes no year before 100.
_LIKE_A_DATE = rf"^{_BLANK}*[0-9]{{4}}({_BLANK}*$|[-/. ]|[0-9]{{4}}([T ]|{_BLANK}*$))"
_MONTH = "^(?!00)[0-9]{4}-[0-9]{2}$"
_DAY = "^(?!00)[0-9]{4}-[0-9]{2}-[0-9]{2}$"

# How Read as number's marks and separators are written in a regular expression.
_MARKS = {".": "[.]", ",": ","}
_GROUPS = _MARKS | {" ": "[ \\u00a0\\u2009\\u202f]", "'": "['\\u2019]"}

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


class _CannotWrite(Exception):
    """Why a run can't be rebuilt in Stata for certain, for the comment in its place."""


@dataclass
class _Data:
    """A dataset in the do-file. names: every column's and term's name in the app to its name in Stata; kinds: the
    loaded columns' types, by their names as the pipeline has them so far."""

    frame: str
    format: str
    names: dict[str, str]
    kinds: dict[str, str]


def export_stata(project: Project) -> str:
    """A do-file for Stata 17 that rebuilds each run's pipeline and terms from their snapshots and estimates and tests
    every run, in the order they were made."""
    title = _note(f"Ceteris do-file for the project {project['name']}.")
    patterns = {"number_cell": _NUMBER_CELL, "infinite": _INFINITE, "like_a_date": _LIKE_A_DATE}
    patterns |= {"day": _DAY, "month": _MONTH}
    parts = [_PRELUDE.substitute(title=title, blank=_BLANK, positive=POSITIVE, alone=ALONE, **patterns)]
    threads = {thread["id"]: (i, thread) for i, thread in enumerate(project["threads"], 1)}
    loaded: dict[str, _Data] = {}
    built = None
    for number, run in enumerate(project["runs"], 1):
        position, thread = threads[run["threadId"]]
        meta = next(d["meta"] for d in project["datasets"] if d["meta"]["hash"] == thread["dataset"])
        if meta["hash"] not in loaded:
            names, (marked, numbers) = _names(project, meta), _uses(project, meta)
            kinds = {c["name"]: c["kind"] for c in meta["columns"]}
            kinds |= {name: "text" for name in marked if kinds[name] in _NUMBER_KINDS}
            data = loaded[meta["hash"]] = _Data(f"dataset_{len(loaded) + 1}", meta["format"], names, kinds)
            parts.append("\n".join(_load(meta, data, numbers)))
            built = None
        parts.append("\n".join(_heading(number, run, position, thread)))
        data = replace(loaded[meta["hash"]])
        key = (meta["hash"], run["pipelineHash"], run["recipeHash"])
        clean, terms = project["pipelines"][run["pipelineHash"]], project["recipes"][run["recipeHash"]]
        try:
            if key != built:
                parts.append("\n".join(_frame(data, clean, terms)))
                built = key
        except _CannotWrite as reason:
            parts.append(_note(f"This run isn't in the do-file: {reason}"))
            continue
        hc3 = thread["smallSample"] and _takes_hc3(run["spec"])
        focus, columns = _focus(thread, clean, terms), _column_recipes(run, clean)
        effect = _effect(run["spec"], focus, terms, columns, data.names, hc3)
        maybe_text = _long_numbers(project, meta, run, key)
        parts.append("\n".join(_run(run, data.names, hc3, maybe_text, effect)))
    return "\n".join(parts) + "\n"


def _takes_hc3(spec: dict[str, Any]) -> bool:
    """Whether a small sample gives the run a table under HC3 beside its own (rule 10)."""
    return spec["estimator"]["kind"] == "ols" and spec["se"] not in {"cluster", "HC3"}


def _variables(spec: dict[str, Any]) -> list[str]:
    return [spec["outcome"], *spec["regressors"], *spec["estimator"].get("instruments", [])]


def _long_numbers(project: Project, meta: dict[str, Any], run: dict[str, Any], key: tuple[str, str, str]) -> list[str]:
    """The loaded columns of a run's model that a CSV file may hold as text for their long whole numbers, less those a
    model on the same frame groups by, which must stay text."""
    if meta["format"] in _TYPED:
        return []
    groups = set()
    for same in project["runs"]:
        if key[1:] == (same["pipelineHash"], same["recipeHash"]):
            groups |= {same["spec"].get("clusterBy"), same["spec"]["estimator"].get("unit")}
            groups |= {test.get("time") for test in same["tests"]}
    built = built_columns(project["recipes"][run["recipeHash"]])
    return [name for name in _variables(run["spec"]) if name not in groups and name not in built]


def _note(text: str) -> str:
    """Text as a one-line comment, with nothing in it that Stata reads inside a comment: a macro, /*, */ or ///."""
    line = _comment(text).removeprefix("# ").replace("`", "'").replace("$", "$ ")
    return "* " + re.sub(r"(?<=[/*])(?=[/*])", " ", line)


def _text(value: str) -> str:
    """Text as a Stata string expression. What could end the string, name a macro or start a comment is written by its
    code."""
    parts = []
    for plain, run in groupby(value, lambda c: c.isprintable() and c not in "\"`'$\\/"):
        if plain:
            parts.append(f'"{"".join(run)}"')
        else:
            parts += [f"{'char' if ord(c) < 128 else 'uchar'}({ord(c)})" for c in run]
    return " + ".join(parts) or '""'


def _number(value: Any) -> str:
    if isinstance(value, bool) or not isinstance(value, int | float) or not math.isfinite(value):
        raise EngineError("bad-request", f"{value!r} isn't a number.")
    return repr(value)


def _names(project: Project, meta: dict[str, Any]) -> dict[str, str]:
    """Every name the dataset's columns and terms have in any run, to its own name in Stata: itself when Stata takes
    it. One map for all the dataset's runs, so a column keeps one name through the file."""
    hashes = {thread["id"]: thread["dataset"] for thread in project["threads"]}
    names = [column["name"] for column in meta["columns"]]
    for run in project["runs"]:
        if hashes[run["threadId"]] == meta["hash"]:
            clean, terms = project["pipelines"][run["pipelineHash"]], project["recipes"][run["recipeHash"]]
            names += [block["params"]["to"] for block in clean if block["enabled"] and block["kind"] == "rename"]
            names += built_columns(terms)
    names = list(dict.fromkeys(names))
    given = {name: name for name in names if _valid(name)}
    taken = set(given)
    for name in names:
        if name not in given:
            given[name] = _free(name, taken)
            taken.add(given[name])
    return given


def _valid(name: str) -> bool:
    letters = all(c.isalpha() or c in "_0123456789" for c in name)
    reserved = name in _RESERVED or re.fullmatch(r"str[0-9]+", name) or name.startswith("ceteris_")
    return 0 < len(name) <= _NAME_LENGTH and letters and name[0] not in "0123456789" and not reserved


def _free(name: str, taken: set[str]) -> str:
    base = "".join(c if c.isalpha() or c in "_0123456789" else "_" for c in name)[:_NAME_LENGTH]
    if not _valid(base):
        base = f"_{base}"[:_NAME_LENGTH]
    found, count = base, 1
    while found in taken:
        count += 1
        found = f"{base[: _NAME_LENGTH - len(str(count)) - 1]}_{count}"
    return found


def _path(meta: dict[str, Any]) -> str:
    """The dataset's path as an expression."""
    return f'"data/" + {_text(meta["hash"])} + "/" + {_text(stored_name(meta))}'


def _uses(project: Project, meta: dict[str, Any]) -> tuple[set[str], set[str]]:
    """Columns by their loaded names, whatever type each was given since: those that may have loaded as text, since a
    step marks text missing in them or reads them as numbers, and those that loaded as numbers, since a run uses them
    so."""
    hashes = {thread["id"]: thread["dataset"] for thread in project["threads"]}
    marked, numbers = set(), set()
    for run in project["runs"]:
        if hashes[run["threadId"]] != meta["hash"]:
            continue
        loaded = {column["name"]: column["name"] for column in meta["columns"]}
        for block in project["pipelines"][run["pipelineHash"]]:
            params = block["params"]
            if block["enabled"] and block["kind"] == "rename":
                loaded[params["to"]] = loaded.pop(params["from"])
            if block["enabled"] and block["kind"] == "filter" and not isinstance(params["value"], str):
                numbers.add(loaded[params["column"]])
            if block["enabled"] and block["kind"] == "markMissing":
                # An infinity and a long whole number are text only on their way here.
                text = any(isinstance(v, str) and v not in _INFINITIES and not _long(v) for v in params["values"])
                marked |= {loaded[name] for name in params["columns"] if text}
            if block["enabled"] and block["kind"] == "readNumber":
                marked |= {loaded[name] for name in params["columns"]}
        used = _variables(run["spec"])
        for recipe in project["recipes"][run["recipeHash"]]:
            used += recipe["inputs"] if recipe["kind"] != "dummies" else []
        numbers |= {loaded[name] for name in used if name in loaded}
    return marked, numbers


def _load(meta: dict[str, Any], data: _Data, numbers: set[str]) -> list[str]:
    columns = [column["name"] for column in meta["columns"]]
    names = [data.names[name] for name in columns]
    lines = ["\n" + _note(f"Dataset {data.frame.removeprefix('dataset_')}: {meta['name']}")]
    lines += [_note(f"{app} is called {stata} here.") for app, stata in data.names.items() if app != stata]
    lines += [f"frame create {data.frame}", f"frame change {data.frame}", f"local file = {_path(meta)}"]
    match data.format:
        case "xlsx" | "xls":
            kinds = {data.names[x]: kind for x, kind in data.kinds.items()}
            first = f"A{_number(meta['reading']['firstRow'])}"
            return lines + _load_excel(data.frame, first, _shape(meta), kinds, {data.names[x] for x in numbers})
        case "dta":
            return lines + _load_dta(data.frame, _shape(meta), columns, names)
    return lines + _load_csv(data.frame, meta, names)


def _shape(meta: dict[str, Any]) -> str:
    """Stops the file when Stata read other rows or columns than the app did."""
    return f"ceteris_counts {_number(meta['rows'])} {len(meta['columns'])}"


def _load_csv(frame: str, meta: dict[str, Any], names: list[str]) -> list[str]:
    reading, count, rows = meta["reading"], len(names), _number(meta["rows"])
    separator = reading["csv"]["separator"].replace("\t", "\\t")
    encoding = _ENCODINGS[reading["csv"]["encoding"]]
    options = (
        f'delimiters("{separator}") varnames(nonames) stringcols(_all) bindquotes(strict) maxquotedrows(unlimited)'
    )
    lines = [
        "* Split and decoded as Ceteris did it, with every cell as text.",
        f'import delimited using {_FILE}, {options} encoding("{encoding}") clear',
    ]
    titled = reading["firstRow"] != 2
    if titled:
        # Stata's help doesn't say whether a line of blanks is one of the empty lines it skips.
        lines += [
            "* The data are the file's last rows.",
            f"frame copy {frame} ceteris_titles, replace",
            f"drop if _n <= _N - {rows}",
        ]
    else:
        lines += ["* The first row holds the column names.", "drop in 1"]
    lines += [f"ceteris_spare {count + 1}", _shape(meta)]
    if titled:
        lines += _named_above(frame, meta)
    text = f"fileread({_FILE})"
    if encoding != "UTF-8":
        text = f'ustrfrom({text}, "{encoding}", 1)'
    # A quoted value, between separators or line ends. FEFF is a byte-order mark.
    quoted = rf"""(?<![^{separator}\r\n\uFEFF])"[^"]*+(?:""[^"]*+)*+"(?![^{separator}\r\n])"""
    return [
        *lines,
        "* Stata may take a quotation mark inside a value for the start of a quoted one, and shift the row.",
        f'scalar ceteris_rest = ustrregexra({text}, `"{quoted}"\', "")',
        'assert ceteris_rest != "" & strpos(ceteris_rest, char(34)) == 0',
        "scalar drop ceteris_rest",
        f"rename ({' '.join(f'v{i}' for i in range(1, count + 1))}) ({' '.join(names)})",
        "ceteris_booleans _all, csv",
        "ceteris_numbers _all, csv",
        "generate long ceteris_row = _n",
    ]


def _named_above(frame: str, meta: dict[str, Any]) -> list[str]:
    """Stops the file when the rows above its data don't give every column the name the app read."""
    written = {change["column"]: change["was"] for change in meta["reading"]["renamed"]}
    found = [written.get(column["name"], column["name"]).replace('"', "").strip() for column in meta["columns"]]
    return [
        "* A column's name is the nearest filled cell above its data. Stata may keep a byte-order mark.",
        "frame change ceteris_titles",
        f"drop if _n > _N - {_number(meta['rows'])}",
        'replace v1 = subinstr(v1, uchar(65279), "", .)',
        *(f"ceteris_above v{i} {_text(name)}" for i, name in enumerate(found, 1)),
        "* More rows than Ceteris counts here would be the data's, pushed up by a blank line under them.",
        f"assert _N < {_number(meta['reading']['firstRow'])}",
        f"frame change {frame}",
        "frame drop ceteris_titles",
    ]


def _load_excel(frame: str, first: str, shape: str, kinds: dict[str, str], used: set[str]) -> list[str]:
    """used: the columns some run uses as numbers."""
    names = list(kinds)
    numbers = [name for name in names if kinds[name] in _NUMBER_KINDS]
    others = [name for name in names if name not in numbers]
    renamed = f"rename ({' '.join(map(_letters, range(len(names))))}) ({' '.join(names)})"
    lines = [
        "* Read twice: as typed, which tells the dates, and as text, which tells the number 5 from the text 5.",
        f"import excel using {_FILE}, cellrange({first}) clear",
        shape,
        renamed,
        "generate long ceteris_row = _n",
        f"frame copy {frame} ceteris_typed, replace",
        f'import excel using {_FILE}, cellrange({first}) allstring("{_CELL}") clear',
        shape,
        renamed,
        "generate long ceteris_row = _n",
        "frlink 1:1 ceteris_row, frame(ceteris_typed)",
    ]
    if retyped := [name for name in numbers if name not in used]:
        lines += [
            "* No run uses these as numbers, so an error value in one may be the same text, typed in, in Ceteris.",
            'local doubted ""',
            f"foreach column in {' '.join(retyped)} {{",
            f"    quietly count if inlist(`column', {_ERRORS})",
            "    if r(N) > 0 {",
            "        local doubted \"`doubted' `column'\"",
            "    }",
            "}",
        ]
    if numbers:
        lines += [
            "* In a column of numbers an error value is missing, but true or false among them may be text in Ceteris.",
            f"foreach column in {' '.join(numbers)} {{",
            f"    replace `column' = \"\" if inlist(`column', {_ERRORS})",
            '    quietly count if inlist(`column\', "TRUE", "FALSE")',
            "    local truth = r(N)",
            '    quietly count if `column\' != "" & !inlist(`column\', "TRUE", "FALSE")',
            "    if r(N) > 0 & `truth' > 0 {",
            "        char `column'[ceteris_unsure] any",
            "    }",
            "}",
        ]
    if others:
        lines += [
            "* In any other column, Stata can't tell an error value, true or false from the same text.",
            f"foreach column in {' '.join(others)} {{",
            f'    quietly count if inlist(`column\', {_ERRORS}, "TRUE", "FALSE")',
            "    if r(N) > 0 {",
            "        char `column'[ceteris_unsure] any",
            "    }",
            "}",
        ]
    lines.append(f"ceteris_booleans {' '.join(names)}")
    lines += [
        f"foreach column in {' '.join(names)} {{",
        "    frame change ceteris_typed",
        "    local format : format `column'",
        "    capture confirm string variable `column'",
        "    local typed = _rc == 0",
        f"    frame change {frame}",
        f'    if ustrregexm("`format\'", "{_DATE_FORMAT}") {{',
        "        drop `column'",
        "        generate double `column' = frval(ceteris_typed, `column')",
        "        format `column' `format'",
        "    }",
        "    else {",
        "        * A date among other values is a number in the text read and words in the typed one.",
        "        local dates = 0",
        "        if `typed' {",
        f'            quietly count if ustrregexm(`column\', "{_NUMBER_CELL}") & ///',
        "                missing(real(strtrim(frval(ceteris_typed, `column'))))",
        "            local dates = r(N)",
        "        }",
        "        ceteris_numbers `column'",
        "        if `dates' > 0 {",
        "            char `column'[ceteris_unsure] any",
        "        }",
        "        capture confirm string variable `column'",
        '        if _rc == 0 & "`: char `column\'[ceteris_unsure]\'" == "" {',
        "            * A number among text is written as Ceteris writes it.",
        "            generate double ceteris_value = real(strtrim(`column')) "
        f'if ustrregexm(`column\', "{_NUMBER_CELL}")',
        "            ceteris_written `column' ceteris_value",
        "            drop ceteris_value",
        "        }",
        "    }",
        "}",
    ]
    if retyped:
        lines += ["foreach column of local doubted {", "    char `column'[ceteris_unsure] any", "}"]
    return [
        *lines,
        "drop ceteris_typed",
        "frame drop ceteris_typed",
    ]


def _letters(index: int) -> str:
    """The Excel column's letters, which Stata names it by: 0 is A, 26 is AA."""
    letters = ""
    while index >= 0:
        index, letter = divmod(index, 26)
        letters, index = chr(ord("A") + letter) + letters, index - 1
    return letters


def _load_dta(frame: str, shape: str, columns: list[str], names: list[str]) -> list[str]:
    changed = [(old, new) for old, new in zip(columns, names, strict=True) if old != new]
    lines = [f"use {_FILE}, clear", shape]
    if changed:
        old, new = zip(*changed, strict=True)
        lines.append(f"rename ({' '.join(old)}) ({' '.join(new)})")
    every = f"foreach column in {' '.join(names)} {{"
    return [
        *lines,
        "generate long ceteris_row = _n",
        "* Files older than Stata 14's hold text in Latin-1, which is how Ceteris reads it.",
        f'local old = !inlist(substr(fileread({_FILE}), 1, 31), "{_UNICODE_DTA}118", "{_UNICODE_DTA}119")',
        "* Every number a double and every missing one alike. A filter needs to know which were single precision.",
        every,
        "    capture confirm numeric variable `column'",
        "    if _rc == 0 {",
        "        char `column'[ceteris_stored] `: type `column''",
        "        recast double `column'",
        "        replace `column' = . if missing(`column')",
        "    }",
        "    else if `old' {",
        "        replace `column' = ustrfrom(`column', \"latin1\", 1)",
        "    }",
        "}",
        "* Ceteris reads the codes of the whole file when two codes that a column uses share a label.",
        "local codes = 0",
        every,
        "    capture decode `column', generate(ceteris_text)",
        "    if _rc == 0 {",
        "        bysort ceteris_text (`column'): generate byte ceteris_same = `column' == `column'[1]",
        '        quietly count if ceteris_same == 0 & ceteris_text != ""',
        "        if r(N) > 0 {",
        "            local codes = 1",
        "        }",
        "        * Without a label, a code shows as itself; Ceteris reads an empty label as missing. Only whole",
        "        * numbers under 2^31 have labels.",
        "        quietly levelsof `column' if ceteris_text == \"\" & `column' == floor(`column') & "
        "abs(`column') < 2^31, local(bare)",
        "        foreach code of local bare {",
        "            local shown : label (`column') `code'",
        '            assert "`shown\'" != ""',
        "        }",
        "        drop ceteris_text ceteris_same",
        "    }",
        "}",
        "* Otherwise a labelled column is its labels, and a value without a label is its number as text.",
        "if `codes' == 0 {",
        f"    {every}",
        "        capture decode `column', generate(ceteris_text)",
        "        if _rc == 0 {",
        '            quietly count if ceteris_text != ""',
        "            if r(N) > 0 {",
        "                if `old' {",
        '                    replace ceteris_text = ustrfrom(ceteris_text, "latin1", 1)',
        "                }",
        '                generate double ceteris_value = `column\' if ceteris_text == ""',
        "                quietly count if missing(`column')",
        "                local whole = cond(r(N) == 0 & "
        'inlist("`: char `column\'[ceteris_stored]\'", "byte", "int", "long"), "", ".0")',
        "                drop `column'",
        "                rename ceteris_text `column'",
        "                ceteris_written `column' ceteris_value `whole'",
        "                drop ceteris_value",
        "            }",
        "            else {",
        "                drop ceteris_text",
        "            }",
        "        }",
        "    }",
        "}",
        "sort ceteris_row",
    ]


def _heading(number: int, run: dict[str, Any], position: int, thread: dict[str, Any]) -> list[str]:
    spec = run["spec"]
    title = f"Run {number}: {spec['outcome']} on {', '.join(spec['regressors'])}, {_estimator(run)}, {spec['se']} SEs"
    if spec["se"] == "cluster":
        title += f" by {spec['clusterBy']}"
    if run.get("note"):
        title += f" ({run['note']})"
    looked = f"Looked at {run['lookedAt']}." if run.get("lookedAt") else "Not looked at."
    return ["\n" + _note(title), _note(f"Estimand {position}: {thread['estimand']['text']}"), _note(looked)]


def _frame(data: _Data, clean: list[CleanBlock], terms: list[TermRecipe]) -> list[str]:
    lines = [
        "* Its data: the dataset through its Clean steps, then its built terms.",
        f"frame change {data.frame}",
        f"frame copy {data.frame} work, replace",
        "frame change work",
    ]
    for block in clean:
        if block["enabled"]:
            lines += _CLEAN[block["kind"]](data, block["params"])
    for recipe in terms:
        lines += _TERMS[recipe["kind"]](data, recipe)
    return lines


def _own(data: _Data, name: str, values: list[str | float]) -> str:
    """The Stata name of a column that a step compares with values from the project."""
    if data.kinds.get(name) == "date" and data.format in _TYPED and any(isinstance(value, str) for value in values):
        raise _CannotWrite(f"one of its steps compares {name} with a date, and Stata may hold its dates as numbers.")
    return data.names[name]


def _known(columns: list[str], *, compared: bool = False) -> str:
    return f"ceteris_known {' '.join(columns)}{', compared' if compared else ''}"


def _number_in(value: str) -> str | None:
    """The number the app takes a value for once Clean has left its text column numbers: None for other text."""
    number = float(BOOLS.get(value, pd.to_numeric(value, errors="coerce")))
    if math.isinf(number):
        return "maxdouble()" if number > 0 else "mindouble()"
    return None if math.isnan(number) else _number(number)


def _meant(data: _Data, x: str, value: str | float, place: int = 1) -> tuple[list[str], str]:
    """A value as a column holds it by now, with the lines that find it out: a value picked from text is a number when
    Mark as missing has left the column numbers."""
    if not isinstance(value, str):
        return [], _as_stored(data, x, value)
    if (number := _number_in(value)) is None:
        return [], _text(value)
    lines = [f"capture confirm string variable {x}"]
    if data.format in _TYPED:
        lines.append(f'assert _rc == 0 | (!{_is_date(x)} & "`: char {x}[ceteris_stored]\'" != "float")')
    lines.append(f'local value{place} = cond(_rc == 0, char(34) + {_text(value)} + char(34), "{number}")')
    return lines, f"`value{place}'"


def _is_date(x: str) -> str:
    return f'ustrregexm("`: format {x}\'", "{_DATE_FORMAT}")'


def _drop_missing(data: _Data, params: dict[str, Any]) -> list[str]:
    columns = [data.names[name] for name in params["columns"]]
    return [_known(columns), f"drop if missing({', '.join(columns)})"]


def _filter(data: _Data, params: dict[str, Any]) -> list[str]:
    op, value = params["op"], params["value"]
    x = _own(data, params["column"], [value])
    # The comparison is the one value from the project written as code, so it must be one of the engine's own.
    if op not in _OPS:
        raise EngineError("bad-request", f"A filter can't compare with {op!r}.")
    lines = [_known([x], compared=True)]
    date = _date(value)
    if not pd.isna(date):
        if op not in ("==", "!=") and date != date.normalize():
            raise _CannotWrite(f"one of its steps puts {params['column']} in order around a time of day.")
        lines.append(f"ceteris_dates {x}{'' if _as_day(value) else ', another'}")
    before, compared = _meant(data, x, value)
    return [*lines, *before, f"keep if {x} {op} {_in_form(value, compared)} & !missing({x})"]


def _date(value: str | float) -> pd.Timestamp:
    """A value as the date the app takes it for beside a column of dates; NaT for what isn't one."""
    return iso_dates(value) if isinstance(value, str) else pd.NaT


def _as_day(value: str | float) -> bool:
    """Whether a value is a date that the forms ceteris_dates tells apart can write."""
    date = _date(value)
    return not pd.isna(date) and date == date.normalize() and _number_in(value) is None


def _in_form(value: str | float, compared: str, form: str = "ceteris_form") -> str:
    """compared, a value as code, or its date as the column writes dates, by the scalar form that ceteris_dates left."""
    if not _as_day(value):
        return compared
    date = _date(value)
    forms = {1: f"{date:%Y-%m-%d}", 2: f"{date:%Y-%m}" if date.day == 1 else f"{date:%Y-%m-%d}"}
    for number, written in forms.items():
        if written != value:
            compared = f"cond({form} == {number}, {_text(written)}, {compared})"
    return compared


def _as_stored(data: _Data, x: str, value: float) -> str:
    """A number as the app compares it with a loaded column: in single precision when a .dta file stores the column so,
    where 0.1 is another number."""
    number = _number(value)
    if data.format != "dta" or (float(value).is_integer() and abs(value) <= _SINGLE_WHOLE):
        return number
    return f'cond("`: char {x}[ceteris_stored]\'" == "float", float({number}), {number})'


def _mark_missing(data: _Data, params: dict[str, Any]) -> list[str]:
    values = params["values"]
    # A text column holds no number, and in a number column only an infinity or a long whole number travels as text.
    texts = [_text(value) for value in values if isinstance(value, str)]
    lines = []
    for name in params["columns"]:
        x = _own(data, name, values)
        numbers = [_as_stored(data, x, value) for value in values if not isinstance(value, str)]
        numbers += [_INFINITIES[value] for value in values if value in _INFINITIES]
        numbers += [_as_stored(data, x, int(v)) for v in values if isinstance(v, str) and _long(v)]
        numeric = _marked(x, ".", numbers)
        if data.format in _TYPED:
            numeric.insert(0, f"assert !{_is_date(x)}")
        lines += [
            _known([x], compared=True),
            f"capture confirm string variable {x}",
            "if _rc == 0 {",
            *(f"    {line}" for line in _marked(x, '""', texts)),
            f"    ceteris_booleans {x}",
            f"    ceteris_numbers {x}, marked",
            "}",
            *(["else {", *(f"    {line}" for line in numeric), "}"] if numeric else []),
        ]
    return lines


def _long(value: str) -> bool:
    return LONG_WHOLE.fullmatch(value) is not None and abs(int(value)) > EXACT


def _marked(x: str, missing: str, values: list[str]) -> list[str]:
    return [f"replace {x} = {missing} if {x} == {value} & !missing({x})" for value in values]


def _drop_duplicates(data: _Data, _: dict[str, Any]) -> list[str]:
    columns = [data.names[name] for name in data.kinds]
    return [
        "* The row's number would make every row unique, so it is left out.",
        _known(columns),
        f"duplicates drop {' '.join(columns)}, force",
        "sort ceteris_row",
    ]


def _rename(data: _Data, params: dict[str, Any]) -> list[str]:
    old, new = params["from"], params["to"]
    data.kinds = {new if name == old else name: kind for name, kind in data.kinds.items()}
    return [f"rename {data.names[old]} {data.names[new]}"]


def _read_number(data: _Data, params: dict[str, Any]) -> list[str]:
    decimal, thousands = params["decimal"], params["thousands"]
    if decimal not in _MARKS or thousands not in {None, *_GROUPS} or thousands == decimal:
        raise EngineError("bad-request", f"Numbers can't be written with {decimal!r} and {thousands!r}.")
    mark, columns = _MARKS[decimal], [data.names[name] for name in params["columns"]]
    whole = f"[0-9]{{1,3}}(?:{_GROUPS[thousands]}[0-9]{{3}})+|[0-9]+" if thousands else "[0-9]+"
    sign = r"[+\u2212-]?"
    signs = "".join(c if c == "-" else f"\\u{ord(c):04x}" for c in SIGNS)
    money = rf"[{signs}]?\s*" if params["currency"] else ""
    percent = r"%?\s*" if params["percent"] else ""
    number = rf"(?:(?:{whole})(?:{mark}[0-9]*)?|{mark}[0-9]+)"
    written = rf"^\s*{sign}\s*{money}{sign}\s*{number}\s*{money}{percent}\z"
    return [
        "* Text read as numbers, in the one way of writing them that Ceteris was told and found in every value.",
        _known(columns),
        f"foreach column in {' '.join(columns)} {{",
        "    capture confirm string variable `column'",
        "    if _rc == 0 {",
        f'        assert `column\' == "" | ustrregexm(`column\', "{written}")',
        "        * What is left is the digits, the decimal mark and a minus sign.",
        f'        replace `column\' = ustrregexra(`column\', "[^0-9{decimal}\\u2212-]", "")',
        '        replace `column\' = ustrregexra(`column\', "\\u2212", "-")',
        *(['        replace `column\' = subinstr(`column\', ",", ".", .)'] if decimal == "," else []),
        '        replace `column\' = ustrregexra(`column\', "(?<![0-9.])0+(?=[0-9])", "")',
        "        ceteris_numbers `column', csv",
        "    }",
        "}",
    ]


_CLEAN = {
    "readNumber": _read_number,
    "dropMissing": _drop_missing,
    "filter": _filter,
    "markMissing": _mark_missing,
    "dropDuplicates": _drop_duplicates,
    "rename": _rename,
}


def _log(data: _Data, recipe: TermRecipe) -> list[str]:
    x = data.names[recipe["inputs"][0]]
    return [f"ceteris_finite {x}", f"generate double {data.names[recipe['name']]} = ln({x}) if {x} > 0 & !missing({x})"]


def _power(data: _Data, recipe: TermRecipe) -> list[str]:
    x, power = data.names[recipe["inputs"][0]], _number(recipe["params"]["power"])
    return [f"ceteris_finite {x}", f"generate double {data.names[recipe['name']]} = {x}^{power}"]


def _interaction(data: _Data, recipe: TermRecipe) -> list[str]:
    first, second = (data.names[name] for name in recipe["inputs"])
    made = f"generate double {data.names[recipe['name']]} = {first} * {second}"
    return [f"ceteris_finite {first} {second}", made]


def _rescale(data: _Data, recipe: TermRecipe) -> list[str]:
    x, factor = data.names[recipe["inputs"][0]], _number(recipe["params"]["factor"])
    return [f"ceteris_finite {x}", f"generate double {data.names[recipe['name']]} = {x} * {factor}"]


def _dummies(data: _Data, recipe: TermRecipe) -> list[str]:
    inputs, base, dummies = recipe["inputs"], recipe["params"]["base"], recipe["params"]["dummies"]
    groups = zip(*(dummy["values"] for dummy in dummies), strict=True)
    columns = [_own(data, name, list(values)) for name, values in zip(inputs, groups, strict=True)]
    lines = [_note(f"Dummies from {', '.join(inputs)}; the base group, left out, is {', '.join(map(str, base))}.")]
    lines.append(_known(columns, compared=True))
    for place, x in enumerate(columns, 1):
        dates = [value for dummy in dummies if not pd.isna(_date(value := dummy["values"][place - 1]))]
        if dates:
            lines.append(f"ceteris_dates {x}{'' if all(map(_as_day, dates)) else ', another'}")
            lines.append(f"scalar ceteris_form{place} = ceteris_form")
    for dummy in dummies:
        hits = []
        for place, (x, value) in enumerate(zip(columns, dummy["values"], strict=True), 1):
            before, compared = _meant(data, x, value, place)
            lines += before
            hits.append(f"{x} == {_in_form(value, compared, f'ceteris_form{place}')}")
        lines.append(
            f"generate double {data.names[dummy['name']]} = ({' & '.join(hits)}) if !missing({', '.join(columns)})"
        )
    return lines


_TERMS = {"log": _log, "power": _power, "interaction": _interaction, "dummies": _dummies, "rescale": _rescale}


def _run(
    run: dict[str, Any],
    names: dict[str, str],
    hc3: bool,
    maybe_text: list[str],
    effect: tuple[list[str], list[str], list[str]],
) -> list[str]:
    averages, reading, detectable = effect
    in_percent = any("ceteris_percent ceteris_beside" in line for line in reading)
    spec, kind = run["spec"], run["spec"]["estimator"]["kind"]
    panel, clustered = kind in _PANEL_ESTIMATORS, spec["se"] == "cluster"
    model = " ".join(names[name] for name in [spec["outcome"], *spec["regressors"]])
    lines, conditions = [], []
    # Positions count from 0 and the app shows rows from 1.
    excluded = [str(int(row) + 1) for row in spec.get("excludeRows") or []]
    if excluded:
        conditions.append("ceteris_kept == 1")
        lines += ["* Without some rows, by their number in the loaded file.", "generate byte ceteris_kept = 1"]
        for start in range(0, len(excluded), _ROWS_IN_A_LINE):
            rows = ", ".join(excluded[start : start + _ROWS_IN_A_LINE])
            lines.append(f"replace ceteris_kept = 0 if inlist(ceteris_row, {rows})")
    unit, group = spec["estimator"].get("unit"), spec.get("clusterBy")
    lines.append(_known([names[x] for x in dict.fromkeys([*_variables(spec), unit, group]) if x]))
    if grouped := [names[x] for x in dict.fromkeys([unit, group]) if x]:
        lines.append(f"ceteris_grouped {' '.join(grouped)}")
    above = panel and clustered and group != unit
    if maybe_text:
        lines.append(f"ceteris_doubles {' '.join(names[name] for name in maybe_text)}")
    lines.append(f"ceteris_sized {' '.join(names[name] for name in _variables(spec))}")
    if panel:
        conditions.append("!missing(ceteris_unit)")
        lines += [f"egen long ceteris_unit = group({names[unit]})", "quietly xtset ceteris_unit"]
        if above:
            conditions.append("!missing(ceteris_cluster)")
            lines.append(f"egen long ceteris_cluster = group({names[group]})")
    elif kind == "2sls" and clustered:
        # The manual doesn't say that ivregress leaves out a row with no cluster, as regress does.
        conditions.append(f"!missing({names[group]})")
    kept = f" if {' & '.join(conditions)}" if conditions else ""
    if panel:
        by = "ceteris_cluster" if above else "ceteris_unit"
        lines += _xtreg(kind, model, kept, by if clustered else None)
    elif kind == "2sls":
        lines += _ivregress(spec, names, kept)
    else:
        if in_percent:
            lines += [
                "* Its SEs under HC3 too, since Ceteris leaves a percentage out when either SE takes it too far.",
                f"quietly regress {model}{kept}, vce(hc3)",
                "matrix ceteris_beside = e(V)",
            ]
        hc0 = spec["se"] == "HC0"
        lines += [
            f"{'quietly ' if hc0 or clustered else ''}regress {model}{kept}{_vce(spec, names)}",
            "ceteris_complete",
        ]
        if hc0:
            lines += [
                "* HC0 is HC1 without its small-sample factor, n / (n - k).",
                "ceteris_posted e(df_r)/e(N) e(df_r)",
            ]
        if clustered:
            lines.append(_clustered([names[x] for x in spec["regressors"]], spec, names))
    if clustered:
        # Before the tables, which post estimates that no longer hold the number of clusters.
        lines.insert(lines.index("ceteris_complete") + 1, f"ceteris_few_clusters {grouped_by(run)}")
    lines += [
        *averages,
        *reading,
        *(["matrix ceteris_beside = e(V)"] if in_percent else []),
        *([] if hc3 else detectable),
    ]
    if kind != "2sls" and any(test["kind"] in {"breuschPagan", "white", "hausman"} for test in run["tests"]):
        lines.append("estimates store ceteris_model")
    for test in run["tests"]:
        if test["kind"] == "hausman":
            lines += _hausman(model, by, names[test["time"]] if "time" in test else None)
        elif test["kind"] == "overid":
            lines += _overid(spec)
        elif test["kind"] == "endogeneity":
            lines += _endogeneity(spec, names)
        elif kind != "ols" and test["kind"] in {"breuschPagan", "white"}:
            lines.append("* Breusch-Pagan and White aren't here: they aren't established for this estimator.")
        elif test["kind"] in _DIAGNOSTICS:
            lines += _DIAGNOSTICS[test["kind"]](model)
        else:
            lines += _hypothesis(test, run, names)
    if hc3:
        lines += [
            "* A model of this estimand has under 250 observations, so Ceteris's conclusions follow HC3.",
            f"regress {model}{kept}, vce(hc3)",
            *reading,
            *detectable,
        ]
        for test in run["tests"]:
            lines += [] if test["kind"] in _DIAGNOSTICS else _hypothesis(test, run, names)
    if excluded:
        lines.append("drop ceteris_kept")
    if panel:
        lines.append(f"drop ceteris_unit{' ceteris_cluster' if above else ''}")
    return lines


def _effect(
    spec: dict[str, Any],
    focus: str,
    recipes: list[TermRecipe],
    columns: dict[str, ColumnRecipe],
    names: dict[str, str],
    hc3: bool,
) -> tuple[list[str], list[str], list[str]]:
    """The averages of the last model's rows that focus's effect is read at; that effect as its reading gives it (5.7),
    which a table under other SEs repeats; and its smallest detectable effect (5.5), under the SE conclusions follow."""
    known = {"recipes": recipes, "columns": columns}
    unit, held = mde_form(spec, focus, **known)
    own = (names[focus], "0.01" if unit == "perPercent" else "1")
    size = f"* The effect of {own[0]}{' for 1 percent more of its level' if unit == 'perPercent' else ''}"
    program = "ceteris_effect_clustered" if spec["se"] == "cluster" else "ceteris_effect"
    detectable = [f"ceteris_detectable{' percent' if unit == 'percent' else ''}"]
    exact = [f"ceteris_percent{' ceteris_beside' if hc3 else ''}"] if unit == "percent" else []
    lines = []
    if unit == "percent" and (gap := _gap(spec, product_of(focus, **known), names)):
        lines += gap
        exact = ["if ceteris_is_gap == 0 {", *(f"    {line}" for line in exact), "}"]
        detectable = ["if ceteris_is_gap == 0 {", f"    {detectable[0]}", *_otherwise(["ceteris_detectable"])]

    def weighed(*pairs: tuple[str, str]) -> str:
        return " ".join([program, *(f"{term} {weight}" for term, weight in [own, *pairs])])

    if not held:
        return [*lines, f"{size}, as Ceteris reads it."], [weighed(), *exact], detectable
    averages = {v: f"ceteris_average{i}" for i, v in enumerate(dict.fromkeys(v for h in held for v in h.powers), 1)}
    by = interaction_by(spec, focus, **known)
    at = f"at 0 and at 1 of {names[by]} when it holds no other value, else at its average" if by else "at the averages"
    lines.append(f"{size}, as Ceteris reads it, {at} over the rows the model used.")
    if beside := [names[v] for v in averages if v not in spec["regressors"]]:
        lines.append(_known(beside))
    for v, average in averages.items():
        lines += [f"summarize {names[v]} if e(sample)", f"scalar {average} = r(mean)"]
    sums: dict[str, list[str]] = {}
    for h in held:
        factors = [own[1]] * (unit == "perPercent") + [f"({_number(factor)})" for factor in h.factors if factor != 1]
        powers = [averages[v] if k == 1 else f"{averages[v]}^({k})" for v, k in h.powers.items()]
        sums.setdefault(names[h.term], []).append(" * ".join([*factors, *powers]) or "1")
    weights = {term: f"ceteris_weight{i}" for i, term in enumerate(sums, 1)}
    lines += [f"scalar {weight} = {' + '.join(sums[term])}" for term, weight in weights.items()]
    at_averages = [weighed(*weights.items())]
    if any(k < 0 for h in held for k in h.powers.values()):
        at_averages = [
            f"if missing({', '.join(weights.values())}) {{",
            '    display "Ceteris gives no effect at these averages: it would divide by one that is 0."',
            "    scalar ceteris_effect_se = .",
            *_otherwise([*at_averages, *exact]),
        ]
    else:
        at_averages += exact
    if not by:
        return lines, at_averages, detectable
    lines += [f"quietly count if e(sample) & !inlist({names[by]}, 0, 1)", "scalar ceteris_others = r(N)"]
    (product,) = weights
    reading = [
        "if ceteris_others == 0 {",
        f'    display "At {names[by]} = 0:"',
        *(f"    {line}" for line in [weighed((product, "0")), *exact]),
        f'    display "At {names[by]} = 1:"',
        *(f"    {line}" for line in [weighed((product, own[1])), *exact]),
        *_otherwise(at_averages),
    ]
    return lines, reading, [f"quietly {weighed(*weights.items())}", *detectable]


def _gap(spec: dict[str, Any], product: tuple[str, str] | None, names: dict[str, str]) -> list[str]:
    """The lines that find out whether a variable of interest that is this product is an extra gap (5.7); none where it
    can't be."""
    fixed = spec["estimator"]["kind"] == "fe"
    unheld = [name for name in product or () if name not in spec["regressors"]]
    if product is None or (unheld and not (fixed and names.keys() >= set(unheld))):
        return []
    absent = " ".join(names[name] for name in unheld)
    beside = f", unheld({absent})" if unheld else ""
    return [
        *([_known(absent.split())] if unheld else []),
        f"ceteris_extra {' '.join(names[name] for name in product)}{beside}",
    ]


def _otherwise(lines: list[str]) -> list[str]:
    return ["}", "else {", *(f"    {line}" for line in lines), "}"]


def _clustered(columns: list[str], spec: dict[str, Any], names: dict[str, str]) -> str:
    """The table of the last regress on these columns, by their names in Stata, under spec's clustered SEs."""
    return f"ceteris_clustered {' '.join(columns)}, by({names[spec['clusterBy']]})"


def _xtreg(kind: str, model: str, kept: str, cluster: str | None) -> list[str]:
    """cluster: the numeric id the SEs are clustered by, None for classical ones."""
    options = f"{kind}{f' vce(cluster {cluster})' if cluster else ''}"
    whole = [f"ceteris_level {model}", "ceteris_complete"]
    factor = f"ceteris_factor {model}{f', cluster({cluster})' if cluster else ''}"
    if kind == "fe":
        lines = ["* The constant is the average of the unit effects, which Ceteris doesn't show."]
        if cluster:
            return [*lines, f"quietly xtreg {model}{kept}, {options}", *whole, factor, "ceteris_shown"]
        return [*lines, f"xtreg {model}{kept}, {options}", *whole]
    posted = ["quietly ceteris_posted 1 e(N_clust)-1", "ceteris_shown"] if cluster else ["ceteris_posted 1 e(N_g)-1"]
    return [
        f"quietly xtreg {model}{kept}, {options}",
        *whole,
        factor,
        "* With Ceteris's t and F on units (or clusters) - 1 degrees of freedom, where Stata's own table has z.",
        *posted,
    ]


def _ivregress(spec: dict[str, Any], names: dict[str, str], kept: str) -> list[str]:
    outcome, endogenous, others, instruments = _iv_names(spec, names)
    model, clustered = (
        f"{' '.join([outcome, *others])} ({endogenous} = {' '.join(instruments)})",
        spec["se"] == "cluster",
    )
    if clustered:
        group = names[spec["clusterBy"]]
        options = f"endogenous({endogenous}) instruments({' '.join(instruments)}) cluster({group})"
        lines = [
            f"quietly ivregress 2sls {model}{kept}, small vce(cluster {group})",
            "ceteris_complete",
            "* With regress's small-sample factor, g / (g - 1) x (n - 1) / (n - k) for g clusters, which is Ceteris's.",
            f"quietly ceteris_second {' '.join([outcome, endogenous, *others])}, {options}",
            "ceteris_shown",
            "* ivregress's manual gives it n for n - 1, which makes its standard errors sqrt(n / (n - 1)) times these.",
            'display "ivregress\'s own standard errors are these times " %21.0g ceteris_times ///',
            '    ", and its manual\'s factor makes that " %21.0g sqrt(e(N) / (e(N) - 1))',
        ]
    else:
        robust = " vce(robust)" if spec["se"] == "HC1" else ""
        lines = [f"ivregress 2sls {model}{kept}, small{robust}", "ceteris_complete"]
    first = " ".join([endogenous, *others, *instruments])
    reduced = " ".join([outcome, *others, *instruments])
    lines += [
        "estimates store ceteris_model",
        "* The first stage, and whether the instruments move the regressor.",
        *_on_instruments(first, instruments, spec, names),
        *([f"quietly regress {first} if e(sample)", f"quietly test {' '.join(instruments)}"] if clustered else []),
        'display "Partial R-squared = " %21.0g (r(df) * r(F) / (r(df) * r(F) + r(df_r)))',
        "quietly estimates restore ceteris_model",
    ]
    if spec["se"] == "classical":
        # The manual doesn't say which small-sample factor its F has under other SEs.
        lines.append("estat firststage")
    return [
        *lines,
        "* The reduced form.",
        *_on_instruments(reduced, instruments, spec, names),
        "quietly estimates restore ceteris_model",
    ]


def _iv_names(spec: dict[str, Any], names: dict[str, str]) -> tuple[str, str, list[str], list[str]]:
    """The outcome, the endogenous regressor, the others and the instruments, as Stata has them."""
    endogenous, instruments = spec["estimator"]["endogenous"], spec["estimator"]["instruments"]
    others = [names[name] for name in spec["regressors"] if name != endogenous]
    return names[spec["outcome"]], names[endogenous], others, [names[name] for name in instruments]


def _vce(spec: dict[str, Any], names: dict[str, str]) -> str:
    return f", vce(cluster {names[spec['clusterBy']]})" if spec["se"] == "cluster" else _VCE[spec["se"]]


def _on_instruments(model: str, instruments: list[str], spec: dict[str, Any], names: dict[str, str]) -> list[str]:
    test, regress = f"test {' '.join(instruments)}", f"regress {model} if e(sample)"
    tests = [test, _DROPPED]
    if spec["se"] != "classical":
        tests += ["* The same test under classical SEs.", f"quietly {regress}", test]
    lines = [f"{regress}{_vce(spec, names)}", "ceteris_complete", *tests]
    if spec["se"] == "cluster":
        lines = [
            f"quietly {lines[0]}",
            "ceteris_complete",
            _clustered(model.split()[1:], spec, names),
            *_if_enough_clusters(tests, [[(name, 1)] for name in instruments], spec),
        ]
    return lines


def _overid(spec: dict[str, Any]) -> list[str]:
    if len(spec["estimator"]["instruments"]) == 1:
        return ["* One instrument: nothing in the data can test it."]
    if spec["se"] == "cluster":
        return ["* No overidentification test is defined here for clustered SEs."]
    kind = "Sargan's" if spec["se"] == "classical" else "Wooldridge's robust score"
    return [f"* Do the instruments agree? Ceteris gives {kind} test.", "estat overid"]


def _endogeneity(spec: dict[str, Any], names: dict[str, str]) -> list[str]:
    outcome, endogenous, others, instruments = _iv_names(spec, names)
    added = f"{' '.join([outcome, endogenous, *others])} ceteris_stage if e(sample)"
    lines = [
        "* Do OLS and 2SLS differ? The first stage's residual, added to OLS.",
        f"quietly regress {' '.join([endogenous, *others, *instruments])} if e(sample)",
        "predict double ceteris_stage if e(sample), residuals",
        f"quietly regress {added}{_vce(spec, names)}",
    ]
    tests = ["test ceteris_stage", _DROPPED]
    if spec["se"] != "classical":
        tests += ["* The same test under classical SEs.", f"quietly regress {added}", "test ceteris_stage"]
    if spec["se"] == "cluster":
        lines.append(f"quietly {_clustered([endogenous, *others, 'ceteris_stage'], spec, names)}")
    lines += _if_enough_clusters(tests, [[("ceteris_stage", 1)]], spec)
    lines += ["drop ceteris_stage", "quietly estimates restore ceteris_model"]
    if spec["se"] != "cluster":
        lines += [
            "* Stata's own command, whose regression-based or Wu-Hausman F is the test above.",
            "estat endogenous",
        ]
    return lines


def _hausman(model: str, cluster: str, time: str | None) -> list[str]:
    return [
        f"ceteris_hausman {model}, cluster({cluster}){f' time({time})' if time else ''}",
        "quietly estimates restore ceteris_model",
    ]


def _reset(_: str) -> list[str]:
    return ["* RESET isn't here: Stata's estat ovtest adds three powers of the fitted values and Ceteris two."]


def _normality(_: str) -> list[str]:
    return ["* Jarque-Bera isn't here: Stata's sktest adjusts the statistic, so its numbers differ."]


def _breusch_pagan(model: str) -> list[str]:
    return [
        "* Breusch-Pagan, on the same model with classical SEs, which Stata needs for it.",
        f"quietly regress {model} if e(sample)",
        "estat hettest, rhs iid",
        "estimates restore ceteris_model",
    ]


def _white(model: str) -> list[str]:
    return [
        "* White's special form: the squared residuals on the fitted values and their square.",
        f"quietly regress {model} if e(sample)",
        "predict double ceteris_fitted if e(sample)",
        "generate double ceteris_fitted2 = ceteris_fitted^2",
        "estat hettest ceteris_fitted ceteris_fitted2, iid",
        "drop ceteris_fitted ceteris_fitted2",
        "estimates restore ceteris_model",
    ]


_DROPPED = 'if r(drop) == 1 display as error "Stata dropped a restriction, so Ceteris gives no F for this test."'
_DIAGNOSTICS = {"reset": _reset, "breuschPagan": _breusch_pagan, "white": _white, "jarqueBera": _normality}


def _if_enough_clusters(lines: list[str], sums: list[list[tuple[str, float]]], spec: dict[str, Any]) -> list[str]:
    """A test's lines, run under clustered SEs only when enough clusters decide the sums of coefficients it tests, each
    (term, weight) pairs in Stata's names."""
    if spec["se"] != "cluster":
        return lines
    written = " , ".join(" ".join(f"{term} {_number(weight)}" for term, weight in pairs) for pairs in sums)
    return [f"ceteris_rests {written}", "if ceteris_rest == 0 {", *(f"    {line}" for line in lines), "}"]


def _hypothesis(test: dict[str, Any], run: dict[str, Any], names: dict[str, str]) -> list[str]:
    spec = run["spec"]

    def by_enough(lines: list[str], sums: list[list[tuple[str, float]]]) -> list[str]:
        if spec["se"] != "cluster":
            return lines
        tested = "this term" if len({term for pairs in sums for term, _ in pairs}) == 1 else "these terms"
        kind, unit = spec["estimator"]["kind"], spec["estimator"].get("unit")
        by = names[spec["clusterBy"]]
        if kind in _PANEL_ESTIMATORS:
            by = "ceteris_unit" if spec["clusterBy"] == unit else "ceteris_cluster"
        few = f'ceteris_few_identify "{tested}" {grouped_by(run)} {by}{" ceteris_unit" if kind == "fe" else ""}'
        # After lincom, which leaves no r(drop), it is missing and so isn't 1.
        return _if_enough_clusters([*lines, f"if r(drop) != 1 {few}"], sums, spec)

    if test["kind"] == "linear":
        note, *lines = _linear(test, names)
        return [note, *by_enough(lines, [_pairs(test["combination"], names)])]
    if test["kind"] == "restrictions":
        sums = [_pairs(r["combination"], names) for r in test["restrictions"]]
        parts = [f"({_sum(r['combination'], names)} = {_number(r['value'])})" for r in test["restrictions"]]
        title, tested = "Several restrictions together.", " ".join(parts)
    elif test["kind"] == "joint":
        title = "Are these coefficients all zero?"
        terms = [_coefficient(term, names) for term in test["terms"]]
        sums, tested = [[(term, 1)] for term in terms], " ".join(terms)
    else:
        smaller = test["against"]["spec"]["regressors"]
        title = "The terms this run adds to a smaller one, on this run's rows."
        terms = [names[term] for term in spec["regressors"] if term not in smaller]
        sums, tested = [[(term, 1)] for term in terms], " ".join(terms)
    return [f"* {title}", *by_enough([f"test {tested}", _DROPPED], sums)]


def _coefficient(term: str, names: dict[str, str]) -> str:
    """The intercept is const in the app, whose models can't hold a column called that."""
    return "_cons" if term == "const" else names[term]


def _pairs(combination: list[dict[str, Any]], names: dict[str, str]) -> list[tuple[str, float]]:
    weights: dict[str, list[float]] = {}
    for part in combination:
        weights.setdefault(_coefficient(part["term"], names), []).append(part["weight"])
    # A term given twice counts once, with its weights summed as they are written: in Stata 0.1 + 0.2 - 0.3 isn't 0.
    return [
        (term, own[0] if len(own) == 1 else float(sum(Fraction(_number(weight)) for weight in own)))
        for term, own in weights.items()
    ]


def _sum(combination: list[dict[str, Any]], names: dict[str, str]) -> str:
    parts = [f"{_number(weight)}*_b[{term}]" for term, weight in _pairs(combination, names)]
    return " + ".join(parts).replace("+ -", "- ")


def _linear(test: dict[str, Any], names: dict[str, str]) -> list[str]:
    t = f"(r(estimate) - ({_number(test['value'])})) / r(se)"
    lines = [
        f"* Does this sum of coefficients equal {_number(test['value'])}?",
        f"lincom {_sum(test['combination'], names)}",
        f'display "t = " %21.0g ({t}) ", p = " %21.0g (2 * ttail(r(df), abs({t})))',
    ]
    if direction := test.get("direction"):
        tail = "ttail" if direction == "+" else "t"
        lines.append(
            f'display "one-sided p, expecting {"+" if direction == "+" else "-"}: " %21.0g ({tail}(r(df), {t}))'
        )
    return lines
