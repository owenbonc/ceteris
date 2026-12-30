* Read twice: as typed, which tells the dates, and as text, which tells the number 5 from the text 5.
import excel using @file, cellrange(@first) clear
ceteris_counts @size
rename (@letters) (@names)
generate long ceteris_row = _n
frame copy @frame ceteris_typed, replace
import excel using @file, cellrange(@first) allstring("%24.16e") clear
ceteris_counts @size
rename (@letters) (@names)
generate long ceteris_row = _n
frlink 1:1 ceteris_row, frame(ceteris_typed)
@if unused
* No run uses these as numbers, so an error value in one may be the same text, typed in, in Ceteris.
local doubted ""
foreach column in @unused {
    quietly count if inlist(`column', @errors)
    if r(N) > 0 {
        local doubted "`doubted' `column'"
    }
}
@end
@if numbers
* In a column of numbers an error value is missing, but true or false among them may be text in Ceteris.
foreach column in @numbers {
    replace `column' = "" if inlist(`column', @errors)
    quietly count if inlist(`column', "TRUE", "FALSE")
    local truth = r(N)
    quietly count if `column' != "" & !inlist(`column', "TRUE", "FALSE")
    if r(N) > 0 & `truth' > 0 {
        char define `column'[ceteris_unsure] any
    }
}
@end
@if others
* In any other column, Stata can't tell an error value, true or false from the same text.
foreach column in @others {
    quietly count if inlist(`column', @errors, "TRUE", "FALSE")
    if r(N) > 0 {
        char define `column'[ceteris_unsure] any
    }
}
@end
ceteris_booleans @names
foreach column in @names {
    frame change ceteris_typed
    local format : format `column'
    capture confirm string variable `column'
    local typed = _rc == 0
    frame change @frame
    if ustrregexm("`format'", "@date_format") {
        drop `column'
        generate double `column' = frval(ceteris_typed, `column')
        format `column' `format'
    }
    else {
        * A date among other values is a number in the text read and words in the typed one.
        local dates = 0
        if `typed' {
            quietly count if ustrregexm(`column', "@number_cell") & ///
                missing(real(strtrim(frval(ceteris_typed, `column'))))
            local dates = r(N)
        }
        ceteris_numbers `column'
        if `dates' > 0 {
            char define `column'[ceteris_unsure] any
        }
        capture confirm string variable `column'
        if _rc == 0 & "`: char `column'[ceteris_unsure]'" == "" {
            * A number among text is written as Ceteris writes it.
            generate double ceteris_value = real(strtrim(`column')) if ustrregexm(`column', "@number_cell")
            ceteris_written `column' ceteris_value
            drop ceteris_value
        }
    }
}
@if unused
foreach column of local doubted {
    char define `column'[ceteris_unsure] any
}
@end
drop ceteris_typed
frame drop ceteris_typed
