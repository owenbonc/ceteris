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
