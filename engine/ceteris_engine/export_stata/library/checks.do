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
