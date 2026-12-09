"""Headless Chrome (WP6): shots, reports, contact sheets, browser checks. Skipped when no Chrome is found."""

import json
import os
import struct
import subprocess
import sys
import textwrap

import pytest

import make_fixtures
import stagekit as sk
from stagekit.export.check import check
from stagekit.export.check import report_problems
from stagekit.export.html import save_html
from stagekit.export.shot import CHROME_ENV
from stagekit.export.shot import Browser
from stagekit.export.shot import chrome_available
from stagekit.export.shot import find_chrome
from stagekit.export.shot import report
from stagekit.export.shot import sheet
from stagekit.export.shot import shot
from stagekit.export.shot import shots

headless = pytest.mark.skipif(not chrome_available(), reason="no Chrome or Chromium found (set STAGEKIT_CHROME)")


def png_size(path):
    data = path.read_bytes()
    assert data[:8] == b"\x89PNG\r\n\x1a\n", f"{path} is not a PNG"
    return struct.unpack(">II", data[16:24])


def check_report(result, slide, step):
    assert result["stagekit"] == 1 and result["slide"] == slide and result["step"] == step
    assert isinstance(result["ready_ms"], (int, float)) and result["ready_ms"] >= 0
    assert isinstance(result["overflow"], list) and isinstance(result["errors"], list)
    assert "frame_ms" in result


def test_without_websockets_the_headless_part_is_skipped(monkeypatch):
    """A core install (numpy only) has no websockets: a clear error, and check() keeps its static part."""
    monkeypatch.setitem(sys.modules, "websockets.sync.client", None)
    with pytest.raises(ImportError, match=r"stagekit\[live\]"):
        Browser()
    deck = sk.Deck()
    deck.slide().add(sk.Text("hello"))
    (warning,) = check(deck)
    assert warning["level"] == "warn" and warning["kind"] == "browser" and "websockets" in warning["message"]


def test_find_chrome_override(tmp_path, monkeypatch):
    monkeypatch.setenv(CHROME_ENV, str(tmp_path / "nope"))
    with pytest.raises(FileNotFoundError, match=CHROME_ENV):
        find_chrome()
    fake = tmp_path / "chrome"
    fake.write_text("#!/bin/sh\n")
    monkeypatch.setenv(CHROME_ENV, str(fake))
    assert find_chrome() == fake


def test_report_problems_format():
    reports = [
        {
            "slide": 2,
            "step": 0,
            "ready_ms": 5000.0,
            "frame_ms": 40.0,
            "overflow": [{"element": "eq", "kind": "overflow-y", "box": [0, 0, 100, 50], "content": [100, 80]}],
            "errors": [{"level": "warn", "message": "careful"}, {"level": "error", "message": "boom"}],
        }
    ]
    problems = report_problems(reports)
    kinds = [(p["level"], p["kind"]) for p in problems]
    assert kinds == [
        ("warn", "overflow-y"),
        ("warn", "console"),
        ("error", "console"),
        ("warn", "frame-time"),
        ("warn", "ready-time"),
    ]
    assert problems[0]["element"] == "eq" and problems[0]["slide"] == 2 and "100x80" in problems[0]["message"]
    assert report_problems(reports, {"max_frame_ms": 100, "max_ready_ms": 10000})[-1]["kind"] == "console"


@headless
def test_shot_two_fixtures_built_in_python(tmp_path):
    text = make_fixtures.element_text()  # Decks built through the Python API, not loaded from JSON
    viewer = make_fixtures.element_viewer()
    result = shot(text, 1, 1, tmp_path / "text.png")
    check_report(result, 1, 1)
    assert png_size(tmp_path / "text.png") == (1600, 900)
    result = shot(viewer, 1, 0, tmp_path / "viewer.png", scale=0.5)
    check_report(result, 1, 0)
    assert png_size(tmp_path / "viewer.png") == (800, 450)
    with pytest.raises(ValueError, match="step must be 0..1"):
        shot(text, 1, 5, tmp_path / "x.png")
    with pytest.raises(ValueError, match="PNG"):
        shot(text, 1, 0, tmp_path / "x.jpg")


@headless
def test_shots_reports_and_sheet(tmp_path):
    deck = make_fixtures.steps()
    positions = [(i + 1, k) for i, slide in enumerate(deck.slides) for k in range(len(slide.steps) + 1)]
    results = shots(deck, tmp_path / "shots")
    assert [(r["slide"], r["step"]) for r in results] == positions
    for r in results:
        check_report(r["report"], r["slide"], r["step"])
        assert png_size(r["image"]) == (1600, 900)
    reports = report(deck, slide=1)
    assert [r["step"] for r in reports] == list(range(len(deck.slides[0].steps) + 1))
    out = sheet(deck, tmp_path / "sheet.png", columns=3, width=200)
    width, height = png_size(out)
    rows = -(-len(positions) // 3)
    assert width == 16 + 3 * (200 + 16) and height == 16 + rows * (round(200 * 900 / 1600) + 28 + 16)


@headless
def test_pages_folders_and_live_sources(tmp_path):
    deck = make_fixtures.element_viewer()
    page = save_html(deck, tmp_path / "page.html", quiet=True)
    check_report(shot(page, 1, 0, tmp_path / "page.png"), 1, 0)
    folder = tmp_path / "site"
    save_html(deck, folder, single_file=False, quiet=True)
    result = shot(folder, 1, 0, tmp_path / "folder.png")  # sidecar buffers need HTTP: served locally
    check_report(result, 1, 0)
    assert not [e for e in result["errors"] if "fetch" in e["message"].lower()]
    rise = sk.Slider("rise", 0.5, 2.0, value=1.0)
    app = sk.App(sk.Text(sk.computed(lambda rise: f"rise {rise}", rise=rise), name="t"), controls=[rise])
    result = shot(app, 1, 0, tmp_path / "live.png")  # a live app without bake is shot on a live server
    check_report(result, 1, 0)


@headless
def test_check_with_browser(tmp_path):
    deck = make_fixtures.element_text()
    problems = check(deck)
    assert all(set(p) == {"level", "slide", "step", "element", "kind", "message"} for p in problems)
    assert not [p for p in problems if p["level"] == "error"], problems
    page = save_html(deck, tmp_path / "t.html", quiet=True)
    assert not [p for p in check(page) if p["level"] == "error"]


@headless
def test_browser_is_always_terminated():
    browser = Browser()
    process = browser.process
    profile = browser.profile
    tab = browser.tab()
    assert tab.evaluate("1 + 1") == 2
    browser.close()
    assert process.poll() is not None and not profile.exists()


@headless
def test_cli_shot_and_sheet(tmp_path):
    script = """
    import stagekit as sk
    deck = sk.Deck("cli shots")
    s = deck.slide("First")
    s.add(sk.Text("one", name="one"))
    s.step(s["one"].set(opacity=0.3))
    deck.slide("Second").add(sk.Text("two"))
    """
    (tmp_path / "deck.py").write_text(textwrap.dedent(script), encoding="utf-8")

    def run(*args):
        return subprocess.run(
            [sys.executable, "-m", "stagekit", *args],
            cwd=tmp_path,
            capture_output=True,
            text=True,
            timeout=180,
            env={**os.environ},
        )

    result = run("shot", "deck.py", "--slide", "1", "--step", "1", "-o", "s.png")
    assert result.returncode == 0, result.stderr
    check_report(json.loads(result.stdout), 1, 1)
    assert png_size(tmp_path / "s.png") == (1600, 900)
    result = run("shot", "deck.py", "--all", "-o", "all")
    assert result.returncode == 0, result.stderr
    assert len(json.loads(result.stdout)) == 3 and len(list((tmp_path / "all").glob("*.png"))) == 3
    result = run("sheet", "deck.py", "-o", "sheet.png")
    assert result.returncode == 0, result.stderr and png_size(tmp_path / "sheet.png")[0] > 0
    result = run("check", "deck.py")
    assert result.returncode == 0, result.stdout + result.stderr
    assert isinstance(json.loads(result.stdout), list)


@headless
def test_live_shot_waits_for_the_first_live_answer(tmp_path):
    """A slow computed value is on the page when the report is written (it overflows its small box)."""
    import time as _time

    def slow(rise):
        _time.sleep(1.0)
        return "a long live text " * 200

    rise = sk.Slider("rise", 0.5, 2.0, value=1.0)
    app = sk.App(sk.Text(sk.computed(slow, rise=rise), name="t", at=[100, 100, 300, 60]), controls=[rise])
    result = shot(app, 1, 0, tmp_path / "live.png")
    assert result["ready_ms"] >= 900
    assert [(o["element"], o["kind"]) for o in result["overflow"]] == [("t", "overflow-y")]
    assert not [e for e in result["errors"] if e["level"] == "error"]

    def broken(rise):
        raise ValueError("no thrust line")

    app = sk.App(sk.Text(sk.computed(broken, rise=rise), name="t"), controls=[rise])
    result = shot(app, 1, 0, tmp_path / "broken.png")
    assert any("no thrust line" in e["message"] for e in result["errors"] if e["level"] == "error")
