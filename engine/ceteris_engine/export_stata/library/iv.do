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
