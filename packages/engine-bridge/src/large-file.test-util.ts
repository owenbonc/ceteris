// A synthetic 100,000 by 50 dataset as CSV, .dta and XLSX, made in the test's own Pyodide from a fixed seed, so no
// file that size is committed: numbers, whole numbers, text and labelled categories, some with missing cells.
import type { PyodideAPI } from 'pyodide';

const SOURCE = `
import io
import zipfile
from xml.sax.saxutils import escape

import numpy as np
import pandas as pd

N = 100_000
rng = np.random.default_rng(20261212)


def with_missing(values, share):
    return pd.Series(values).mask(rng.random(N) < share)


def table():
    columns = {}
    for i in range(30):
        values = [rng.normal(50, 12, N), np.exp(rng.normal(10, 0.8, N)), rng.random(N)][i % 3].round(6)
        columns[f"x{i:02d}"] = with_missing(values, 0.03) if i % 3 == 0 else values
    for i in range(12):
        values = [rng.integers(0, 2, N), rng.poisson(3, N), rng.integers(1950, 2010, N), np.arange(N) + 100_000][i % 4]
        columns[f"n{i:02d}"] = with_missing(values, 0.03) if i in (1, 5) else values
    columns["person"] = [f"P{k:07d}" for k in rng.permutation(N)]
    columns["occupation"] = rng.choice([f"occupation {k:03d}" for k in range(300)], N)
    columns["city"] = with_missing(rng.choice([f"City {k}" for k in range(80)], N), 0.04)
    columns["comment"] = rng.choice(["", "moved during survey", "proxy respondent"], N, p=[0.9, 0.05, 0.05])
    for name, count in {"region": 5, "education": 6, "sector": 20, "status": 3}.items():
        levels = [f"{name} {k}" for k in range(count)]
        columns[name] = pd.Categorical(rng.choice(levels, N), categories=levels)
    frame = pd.DataFrame(columns)
    assert frame.shape == (N, 50)
    return frame


def csv(frame):
    return frame.to_csv(index=False).encode()


def dta(frame):
    file = io.BytesIO()
    # Stata has no missing text: an empty cell is the empty string.
    frame.assign(city=frame.city.fillna("")).to_stata(file, write_index=False, version=118)
    return file.getvalue()


SHEET = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
OFFICE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
PACKAGE = "http://schemas.openxmlformats.org/package/2006"
SPREADSHEET = "application/vnd.openxmlformats-officedocument.spreadsheetml"


def letters(i):
    return chr(65 + i) if i < 26 else chr(64 + i // 26) + chr(65 + i % 26)


def xlsx(frame):
    """A workbook as Excel saves one: each cell with its reference, and text in the shared strings."""
    shared = {}

    def cells(i, values):
        at = letters(i)
        for row, value in enumerate(values, 2):
            if value != value or value == "":
                yield ""
            elif isinstance(value, str):
                yield f'<c r="{at}{row}" t="s"><v>{shared.setdefault(value, len(shared))}</v></c>'
            else:
                yield f'<c r="{at}{row}"><v>{value!r}</v></c>'

    head = "".join(
        f'<c r="{letters(i)}1" t="s"><v>{shared.setdefault(name, len(shared))}</v></c>'
        for i, name in enumerate(frame.columns)
    )
    file = io.BytesIO()
    with zipfile.ZipFile(file, "w", zipfile.ZIP_DEFLATED, compresslevel=1) as book:
        with book.open("xl/worksheets/sheet1.xml", "w") as sheet:
            sheet.write(f'<worksheet xmlns="{SHEET}"><sheetData><row r="1">{head}</row>'.encode())
            columns = [cells(i, frame[name].tolist()) for i, name in enumerate(frame.columns)]
            for row, line in enumerate(zip(*columns), 2):
                sheet.write(f'<row r="{row}">{"".join(line)}</row>'.encode())
            sheet.write(b"</sheetData></worksheet>")
        strings = "".join(f"<si><t>{escape(text)}</t></si>" for text in shared)
        book.writestr("xl/sharedStrings.xml", f'<sst xmlns="{SHEET}">{strings}</sst>')
        book.writestr(
            "xl/workbook.xml",
            f'<workbook xmlns="{SHEET}" xmlns:r="{OFFICE}"><sheets><sheet name="data" sheetId="1" r:id="rId1"/></sheets></workbook>',
        )
        book.writestr(
            "xl/_rels/workbook.xml.rels",
            f'<Relationships xmlns="{PACKAGE}/relationships">'
            f'<Relationship Id="rId1" Type="{OFFICE}/worksheet" Target="worksheets/sheet1.xml"/>'
            f'<Relationship Id="rId2" Type="{OFFICE}/sharedStrings" Target="sharedStrings.xml"/></Relationships>',
        )
        book.writestr(
            "_rels/.rels",
            f'<Relationships xmlns="{PACKAGE}/relationships">'
            f'<Relationship Id="rId1" Type="{OFFICE}/officeDocument" Target="xl/workbook.xml"/></Relationships>',
        )
        book.writestr(
            "[Content_Types].xml",
            f'<Types xmlns="{PACKAGE}/content-types">'
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
            f'<Override PartName="/xl/workbook.xml" ContentType="{SPREADSHEET}.sheet.main+xml"/>'
            f'<Override PartName="/xl/worksheets/sheet1.xml" ContentType="{SPREADSHEET}.worksheet+xml"/>'
            f'<Override PartName="/xl/sharedStrings.xml" ContentType="{SPREADSHEET}.sharedStrings+xml"/></Types>',
        )
    return file.getvalue()


frame = table()
`;

/** Makes the dataset once; each format's file is written when asked for. */
export function largeFile(py: PyodideAPI): (format: 'csv' | 'dta' | 'xlsx') => Uint8Array<ArrayBuffer> {
  const scope = py.toPy({ __name__: 'large_file' }) as ReturnType<PyodideAPI['globals']['copy']>;
  py.runPython(SOURCE, { globals: scope });
  return (format) => {
    const bytes = py.runPython(`${format}(frame)`, { globals: scope }) as { toJs(): Uint8Array<ArrayBuffer>; destroy(): void };
    const copy = bytes.toJs();
    bytes.destroy();
    return copy;
  };
}
