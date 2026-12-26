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
        "edge-stop-size",
        "edge-stop-label",
        "edge-stop-error",
    ]
    assert counts.count(0) == 4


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
    assert len(fails) == 3 and all("SEs of ivregress over these" in line for line in fails)
    assert "code 459" in said(ran(pack, "edge-panel", xtreg_factor={"cluster": 1.01, "conventional": 1.0}), "FAIL")[-1]


def test_the_pack_checks_what_each_kind_of_run_shows_and_leaves_out(pack):
    """Nothing else notices a comparison the pack stops making."""
    labels = {
        name: set(re.findall(r'ceteris_check "([^"]*)"', (pack / name / "checked.do").read_text(encoding="utf-8")))
        for name in fixtures()
    }
    assert {f"run 1, {part}" for part in ("own, coefficient", "own, no SE", "x, SE", "x, p", "joint, refused")} <= (
        labels["edge-alone"]
    )
    refused = {f"run {run}, {kind}, refused" for run in (1, 2, 3) for kind in ("joint", "restrictions")}
    assert refused | {"run 1, joint, F", "run 1, joint, df", "run 1, joint, df_r"} <= labels["edge-few"]
    assert {"run 2, Hausman, refused", "run 3, Hausman, refused"} <= labels["edge-few"]
    stages = {f"run 5, {stage}, instruments, refused" for stage in ("first stage", "reduced form")}
    assert stages | {"run 3, first stage, instruments, df_r"} <= labels["edge-iv"]
    assert {f"run {run}, hausman command, chi2" for run in (3, 4)} <= labels["edge-panel"]
    assert "run 1, hausman command, not run" in labels["wagepan"]
    effects = [part for part in labels["edge-readings"] if "effect at" in part]
    assert {f"run 1, effect at the averages, {part}" for part in ("estimate", "se", "t", "p")} <= set(effects)
    assert {f"run 11, effect at {at}, p" for at in (0, 1)} | {"run 43, effect at 1, no SE"} <= set(effects)
    checked = (pack / "edge-readings" / "checked.do").read_text(encoding="utf-8")
    assert [checked.count(f'"run {run}, effect at the averages, p"') for run in (1, 2, 3)] == [2, 1, 1]


@pytest.mark.parametrize(
    "folder, line, broken, label",
    [
        ("edge-alone", "local left = e(df_r)", "local left = 1000", "x, p"),
        ("edge-alone", "local f = colnumb(ceteris_V_all, word(\"`given'\", `i'))", "local f = `i'", "z, SE"),
        ("edge-alone", "if ceteris_rest == 1 {", "if ceteris_rest == 3 {", "own, no SE"),
        (
            "edge-readings",
            "scalar ceteris_average1 = r(mean)",
            "scalar ceteris_average1 = 1",
            "effect at the averages, p",
        ),
        ("edge-readings", "ceteris_effect x 1 x_d 1", "ceteris_effect x 1 x_d 0", "effect at 1, estimate"),
        (
            "edge-readings",
            "scalar ceteris_exact_se = 100 * exp(ceteris_effect) * `se'",
            "scalar ceteris_exact_se = 100 * `se'",
            "exact percentage, se",
        ),
        (
            "edge-near-percent",
            "scalar ceteris_withheld = missing(ceteris_exact)",
            "scalar ceteris_withheld = 1",
            "exact percentage, given",
        ),
        (
            "edge-readings",
            "scalar ceteris_smallest = (invttail(e(df_r), 0.025) + invttail(e(df_r), 0.2)) * ceteris_effect_se",
            "scalar ceteris_smallest = (invttail(e(df_r), 0.025) + invttail(e(df_r), 0.1)) * ceteris_effect_se",
            "smallest detectable effect",
        ),
        ("edge-identified", "if r(N) == 0 {", "if 1 == 0 {", "clusters that identify it"),
        ("edge-panel", "scalar ceteris_own_chi2 = r(chi2)", "scalar ceteris_own_chi2 = .", "hausman command, chi2"),
    ],
)
def test_a_table_or_a_test_stata_gets_wrong_fails_the_pack(pack, tmp_path, folder, line, broken, label):
    (tmp_path / folder).mkdir()
    (tmp_path / folder / "data").symlink_to(pack / folder / "data")
    text = (pack / folder / "checked.do").read_text(encoding="utf-8")
    found = [part for part in text.splitlines() if part.strip() == line]
    assert found
    (tmp_path / folder / "checked.do").write_text(text.replace(line, broken), encoding="utf-8")
    (tmp_path / "check.do").write_text((pack / "check.do").read_text(encoding="utf-8"), encoding="utf-8")
    assert any(label in fail for fail in said(ran(tmp_path, folder), "FAIL"))


def test_a_refusal_that_isnt_ceteris_fails_the_pack(pack, tmp_path):
    """Neither a test run where the app gives none nor one left out where it gives one passes."""
    for folder, rest in (("edge-few", 0), ("edge-few", 1), ("edge-iv", 0)):
        path = tmp_path / f"{folder}{rest}" / folder
        path.mkdir(parents=True)
        (path / "data").symlink_to(pack / folder / "data")
        text = (pack / folder / "checked.do").read_text(encoding="utf-8")
        (path / "checked.do").write_text(
            re.sub(r"(?m)^(ceteris_rests .*)$", rf"\1\nscalar ceteris_rest = {rest}", text)
        )
        (path.parent / "check.do").write_text((pack / "check.do").read_text(encoding="utf-8"), encoding="utf-8")
        fails = said(ran(path.parent, folder), "FAIL")
        assert any("refused" in fail for fail in fails) if rest == 0 else fails
