"""The check pack that Owen runs in Stata, run here in tests/stata.py."""

import re

import numpy as np
import pytest
from stata import Stata
from stata_pack import fixtures, write


@pytest.fixture(scope="module")
def pack(tmp_path_factory):
    folder = tmp_path_factory.mktemp("made") / "pack"
    write(folder)
    return folder


def ran(folder, only=None, **changes) -> Stata:
    stata = Stata(folder)
    for name, value in changes.items():
        setattr(stata, name, value)
    text = (folder / "check.do").read_text(encoding="utf-8")
    if only:
        start, *folders = re.split(r"(?=\nglobal ceteris_reached = 0\n)", text)
        text = start + next(part for part in folders if f"cd {only}\n" in part)
    return stata.run(text)


def said(stata: Stata, word: str) -> list[str]:
    return [e["says"] for number in stata.runs.values() for e in number if e.get("says", "").startswith(f'"{word}')]


def test_every_number_passes_and_every_fixture_made_to_stop_does(pack):
    stata = ran(pack)
    assert stata.globals["ceteris_fail"] == "0", said(stata, "FAIL")
    counts = [int(count) for count in re.findall(r"ceteris_reached == (\d+)", (pack / "check.do").read_text())]
    assert int(stata.globals["ceteris_pass"]) == sum(counts) + len(fixtures())
    assert [name for name, (_, code) in fixtures().items() if code] == [
        "edge-stop",
        "edge-stop-label",
        "edge-stop-error",
    ]
    assert counts.count(0) == 3


def test_the_checked_do_file_is_the_apps_with_nothing_but_comparisons_added(pack):
    for name in fixtures():
        own = (pack / name / "analysis.do").read_text(encoding="utf-8").splitlines()
        left = iter((pack / name / "checked.do").read_text(encoding="utf-8").splitlines())
        # Every line of the app's is there, in its order.
        assert all(line in left for line in own)


def test_a_number_that_isnt_the_apps_is_a_fail_and_one_never_reached_too(pack, tmp_path):
    for name in ("wage1", "edge-stop"):
        (tmp_path / name).symlink_to(pack / name)
    path = tmp_path / "edge-panel"
    path.mkdir()
    (path / "data").symlink_to(pack / "edge-panel" / "data")
    whole = (pack / "edge-panel" / "checked.do").read_text(encoding="utf-8")
    (tmp_path / "check.do").write_text((pack / "check.do").read_text(encoding="utf-8"), encoding="utf-8")
    wanted = re.search(r'ceteris_check "run 2, x, SE" (\S+)', whole)
    for factor, failed in ((1 + 5e-7, 0), (1 + 2e-6, 1), (-1, 1)):
        text = whole.replace(wanted[0], f'ceteris_check "run 2, x, SE" {float(wanted[1]) * factor!r}')
        (path / "checked.do").write_text(text, encoding="utf-8")
        fails = said(ran(tmp_path, "edge-panel"), "FAIL")
        assert len(fails) == failed and all("run 2, x, SE" in line for line in fails)
    stopped = whole.replace(wanted[0], "exit 459")
    (path / "checked.do").write_text(stopped, encoding="utf-8")
    assert "code 459" in said(ran(tmp_path, "edge-panel"), "FAIL")[-1]
    (path / "checked.do").write_text(whole.replace(wanted[0], "* gone"), encoding="utf-8")
    assert "edge-panel" in said(ran(tmp_path, "edge-panel"), "FAIL")[-1]


def test_a_missing_number_is_a_fail(pack):
    stata = ran(pack, "edge-panel")
    stata.scalars["ceteris_got"] = np.nan
    stata.line('ceteris_check "none" 1', {})
    assert "none" in said(stata, "FAIL")[-1]


def test_a_fixture_made_to_stop_that_goes_on_is_a_fail(pack, tmp_path):
    (tmp_path / "edge-stop").mkdir()
    (tmp_path / "edge-stop" / "checked.do").write_text("version 17\n", encoding="utf-8")
    (tmp_path / "check.do").write_text((pack / "check.do").read_text(encoding="utf-8"), encoding="utf-8")
    assert "edge-stop" in said(ran(tmp_path, "edge-stop"), "FAIL")[0]


def test_a_factor_of_statas_own_fails_the_pack(pack):
    """ivregress's own, which no run rests on, is one number of each clustered 2SLS run."""
    fails = said(ran(pack, "edge-iv", ivregress_factor=1.01), "FAIL")
    assert len(fails) == 2 and all("SEs of ivregress over these" in line for line in fails)
    assert "code 459" in said(ran(pack, "edge-panel", xtreg_factor={"cluster": 1.01, "conventional": 1.0}), "FAIL")[-1]
