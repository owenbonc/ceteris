use @file, clear
ceteris_counts @size
@if changed
rename (@changed) (@renamed)
@end
generate long ceteris_row = _n
* Files older than Stata 14's hold text in Latin-1, which is how Ceteris reads it.
local old = !inlist(substr(fileread(@file), 1, 31), "<stata_dta><header><release>118", "<stata_dta><header><release>119")
* The file's own variable labels, characteristics and display formats are text, which Stata would read as code where a
* command puts them in a line. So the labels go, with the characteristics this do-file reads, and of a format only
* whether the column holds dates is kept, found without putting the format in a line.
foreach column in @names {
    label variable `column' ""
    char define `column'[ceteris_stored]
    char define `column'[ceteris_unsure]
    local format : format `column'
    local dates = 0
    foreach kind in "%t" "%-t" "%d" "%-d" {
        local rest : subinstr local format "`kind'" "", count(local found)
        local dates = `dates' + `found'
    }
    local plain = cond(`dates' > 0, "%td", "%10.0g")
    capture confirm string variable `column'
    if _rc == 0 {
        local plain "%9s"
    }
    format `column' `plain'
}
* Every number a double and every missing one alike. A filter needs to know which were single precision.
foreach column in @names {
    capture confirm numeric variable `column'
    if _rc == 0 {
        char define `column'[ceteris_stored] `: type `column''
        recast double `column'
        replace `column' = . if missing(`column')
    }
    else if `old' {
        replace `column' = ustrfrom(`column', "latin1", 1)
    }
}
* Ceteris reads the codes of the whole file when two codes that a column uses share a label.
local codes = 0
foreach column in @names {
    capture decode `column', generate(ceteris_text)
    if _rc == 0 {
        bysort ceteris_text (`column'): generate byte ceteris_same = `column' == `column'[1]
        quietly count if ceteris_same == 0 & ceteris_text != ""
        if r(N) > 0 {
            local codes = 1
        }
        * Without a label, a code shows as itself; Ceteris reads an empty label as missing. Only whole
        * numbers under 2^31 have labels.
        quietly levelsof `column' if ceteris_text == "" & `column' == floor(`column') & abs(`column') < 2^31, local(bare)
        foreach code of local bare {
            local shown : label (`column') `code'
            assert "`shown'" != ""
        }
        drop ceteris_text ceteris_same
    }
}
* Otherwise a labelled column is its labels, and a value without a label is its number as text.
if `codes' == 0 {
    foreach column in @names {
        capture decode `column', generate(ceteris_text)
        if _rc == 0 {
            quietly count if ceteris_text != ""
            if r(N) > 0 {
                if `old' {
                    replace ceteris_text = ustrfrom(ceteris_text, "latin1", 1)
                }
                generate double ceteris_value = `column' if ceteris_text == ""
                quietly count if missing(`column')
                local whole = cond(r(N) == 0 & inlist("`: char `column'[ceteris_stored]'", "byte", "int", "long"), "", ".0")
                drop `column'
                rename ceteris_text `column'
                ceteris_written `column' ceteris_value `whole'
                drop ceteris_value
            }
            else {
                drop ceteris_text
            }
        }
    }
}
sort ceteris_row
