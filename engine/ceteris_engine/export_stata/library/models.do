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
