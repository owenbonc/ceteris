"""Regenerates the bundled samples from the wooldridge package (dev only): uv run python scripts/build_samples.py

Writes each sample as CSV, the package's variable labels as column descriptions, and the licence file Help shows.
"""

import json
from importlib.metadata import distribution
from pathlib import Path

import pandas as pd
import wooldridge

SAMPLES = ("wage1", "wage2", "gpa1", "hprice1", "ceosal1", "401ksubs", "wagepan", "crime4", "mroz", "card")
OUT = Path(__file__).resolve().parents[1] / "ceteris_engine" / "samples"
PACKAGE = Path(wooldridge.__file__).parent

LICENCE = """# Sample datasets

WAGE1, WAGE2, GPA1, HPRICE1, CEOSAL1, 401KSUBS, WAGEPAN, CRIME4, MROZ and CARD are data sets from the textbook

J.M. Wooldridge (2019) *Introductory Econometrics: A Modern Approach*, Cengage Learning, 7th edition.

Ceteris bundles them from the `wooldridge` Python package, version {version} (https://github.com/spring-haru/wooldridge),
under its licence:

{licence}"""


def package_data(name: str) -> pd.DataFrame:
    """The package's data, parsed exactly: `wooldridge.data` uses the default parser, whose last bits vary by CPU."""
    return pd.read_csv(PACKAGE / "datasets" / f"{name}.csv.bz2", float_precision="round_trip")


def labels(name: str) -> dict[str, str]:
    """The variable labels in the package's description table, which reads `| variable | label |` line by line."""
    text = (PACKAGE / "description" / f"{name}.txt").read_text(encoding="utf-8")
    cells = [line.strip().strip("|").split("|") for line in text.splitlines() if line.startswith("| ")]
    pairs = [(variable.strip(), label.strip()) for variable, label in cells]
    return {variable: label for variable, label in pairs if variable != "variable" and label}


def main() -> None:
    for name in SAMPLES:
        package_data(name).to_csv(OUT / f"{name}.csv", index=False, lineterminator="\n")
    descriptions = {name: labels(name) for name in SAMPLES}
    (OUT / "descriptions.json").write_text(json.dumps(descriptions, indent=2, ensure_ascii=False) + "\n")
    package = distribution("wooldridge")
    licence = package.read_text("licenses/LICENSE") or ""
    (OUT / "LICENSE.md").write_text(LICENCE.format(version=package.version, licence=licence.strip()) + "\n")


if __name__ == "__main__":
    main()
