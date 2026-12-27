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
