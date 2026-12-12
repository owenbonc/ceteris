import json
import re
import tomllib
from pathlib import Path

ENGINE = Path(__file__).parent.parent
LOCK = ENGINE.parent / "packages/engine-bridge/node_modules/pyodide/pyodide-lock.json"


def test_native_pins_match_the_pyodide_the_app_ships():
    """Bumping the pyodide npm package fails here until pyproject.toml pins the versions it ships."""
    lock = json.loads(LOCK.read_text())
    project = tomllib.loads((ENGINE / "pyproject.toml").read_text())["project"]

    assert project["requires-python"] == f"=={lock['info']['python']}"
    for requirement in project["dependencies"]:
        name, version = re.fullmatch(r"([\w.-]+)==([^;\s]+).*", requirement).groups()
        assert lock["packages"][name.lower()]["version"] == version, name
