* A text column becomes numbers when every value in it reads as one, by the rule Ceteris uses: no leading zero, in an
* Excel file no text but plain digits, and no whole number of 2^53 or more beside an empty value. Past 2^53 a double
* can't hold every whole number, so a file's column with a longer one stays text here, marked for ceteris_known. An
* infinite value becomes the largest or smallest number, and with a blank beside it is text.
program ceteris_numbers
    syntax varlist [, csv marked]
    foreach column of local varlist {
        capture confirm string variable `column'
        if _rc == 0 {
            generate ceteris_plain = ustrregexra(`column', "^@blank+|@blank+$", "")
            generate byte ceteris_infinite = ustrregexm(`column', "@infinite")
            quietly count if `column' != "" & ceteris_infinite == 0 & ///
                !ustrregexm(ceteris_plain, "^[+-]?([0-9]+[.]?[0-9]*|[.][0-9]+)([eE][+-]?[0-9]+)?$")
            local odd = r(N)
            quietly count if ustrregexm(ceteris_plain, "^[+-]?0[0-9]")
            local odd = `odd' + r(N)
            if "`csv'`marked'" == "" {
                quietly count if `column' != "" & !ustrregexm(`column', "@number_cell") & ///
                    !ustrregexm(`column', "^[+-]?([0-9]+[.]?[0-9]*|[.][0-9]+)$")
                local odd = `odd' + r(N)
            }
            if `odd' == 0 {
                generate double ceteris_number = real(ceteris_plain)
                replace ceteris_number = cond(substr(ceteris_plain, 1, 1) == "-", mindouble(), maxdouble()) ///
                    if ceteris_infinite == 1
                assert !missing(ceteris_number) if `column' != ""
                generate byte ceteris_whole = ustrregexm(ceteris_plain, "^[+-]?[0-9]+$")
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
                        char define `column'[ceteris_unsure] compared
                        quietly count if `column' != "" & !ustrregexm(`column', "^(0|-?[1-9][0-9]*)\z")
                        if r(N) > 0 | (`others' + `gaps' > 0 & "`csv'" == "") {
                            char define `column'[ceteris_unsure] any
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
        char define `column'[ceteris_unsure] any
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
        quietly count if `varlist' != "" & !ustrregexm(`varlist', "@like_a_date")
        if r(N) == 0 {
            quietly count if `varlist' != "" & !ustrregexm(`varlist', "@day")
            local days = r(N) == 0
            quietly count if `varlist' != "" & !ustrregexm(`varlist', "@month")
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
            quietly count if `column' != "" & !ustrregexm(`column', "@like_a_date")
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
