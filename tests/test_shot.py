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
from conftest import FIXTURES
from stagekit.export.check import check
from stagekit.export.check import report_problems
from stagekit.export.html import save_html
from stagekit.export.shot import CHROME_ENV
from stagekit.export.shot import Browser
from stagekit.export.shot import Source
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


def test_check_warns_about_an_element_that_enters_at_opacity_0():
    """An enter shows an element; with its own opacity 0 it draws nothing (it is hidden before its enter by itself)."""
    from stagekit.export.check import check as check_deck

    deck = sk.Deck("invisible")
    s = deck.slide("one")
    ghost = sk.Text("never seen", opacity=0, name="ghost")
    later = sk.Text("raised by a step", opacity=0, name="later")
    fine = sk.Text("fine", name="fine")
    s.add(ghost, later, fine)
    s.step(fine.enter("fade"))
    s.step(ghost.enter("fade"), later.enter("fade"), trigger="after")
    s.step(later.set(opacity=1))
    problems = check_deck(deck, browser=False)
    assert [(p["kind"], p["element"], p["slide"], p["step"], p["level"]) for p in problems] == [
        ("invisible-enter", "ghost", 1, 1, "warn")
    ]
    assert "opacity is 0" in problems[0]["message"] and "remove opacity=0" in problems[0]["message"]
    # an opacity a step sets to 0 before the enter counts too; an exit ends the search
    deck = sk.Deck("set")
    s = deck.slide("one")
    a = sk.Text("a", name="a")
    s.add(a)
    s.step(a.set(opacity=0))
    s.step(a.exit("fade"))
    s.step(a.enter("zoom"))
    assert [p["element"] for p in check_deck(deck, browser=False)] == ["a"]


def test_frame_time_is_not_judged_under_software_rendering_unless_a_limit_is_given():
    reports = [{"slide": 1, "step": 0, "ready_ms": 10.0, "frame_ms": 27.4, "overflow": [], "errors": []}]
    assert [p["kind"] for p in report_problems(reports)] == ["frame-time"]
    assert report_problems(reports, frame_time=False) == []


@headless
def test_check_under_software_webgl_gives_no_frame_time_warning_by_default(tmp_path):
    from stagekit.export.check import check as check_deck
    from stagekit.export.shot import Browser

    with Browser() as browser:
        renderer = browser.tab().webgl_renderer()
    assert renderer is None or isinstance(renderer, str)
    deck = make_fixtures.element_viewer()
    slow = {"max_frame_ms": 0.0001}  # every redraw is slower than this
    explicit = [p for p in check_deck(deck, thresholds=slow) if p["kind"] == "frame-time"]
    assert explicit, "an explicit limit is always applied"
    default = [p for p in check_deck(deck, thresholds={}) if p["kind"] == "frame-time"]
    from stagekit.export.shot import software_renderer

    if software_renderer(renderer):
        assert default == []
    print("renderer:", renderer)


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
def test_shot_of_the_presenter_view(tmp_path):
    """`shot(..., presenter=True)` / `shot --presenter`: the presenter view at a position, both pictures drawn."""
    deck = sk.Deck("presented")
    s = deck.slide("First", notes="Say **hello**.")
    s.add(sk.Text("one", name="one"))
    s.step(s["one"].set(opacity=0.3))
    deck.slide("Second", notes="Second notes.").add(sk.Text("two"))
    out = tmp_path / "presenter.png"
    result = shot(deck, 1, 1, out, presenter=True)
    assert result["presenter"] is True and (result["slide"], result["step"]) == (1, 1)
    assert result["counters"] == ["Slide 1 / 2", "Stop 1 / 1"]
    assert png_size(out) == (1600, 900)
    page = save_html(deck, tmp_path / "p.html", quiet=True)
    with Browser() as browser:  # the page itself: the pictures show the positions, the notes are those of the hash
        tab = browser.tab()
        tab.viewport(1600, 900)
        full, token = tab.mode_url(page.resolve().as_uri() + "?notes=1", "shot", 2, 0)
        tab.goto(full)
        tab.wait(f"location.search.includes('_sk={token}') && window.__stagekit_ready === true", 30, "presenter")
        assert tab.evaluate("document.querySelector('.sk-presenter-notes').textContent.trim()") == "Second notes."
        assert tab.evaluate("document.querySelector('[data-sk-count=slide]').textContent") == "Slide 2 / 2"
        assert (
            tab.evaluate("document.querySelector('.sk-presenter-next .sk-picture-message').textContent")
            == "End of the deck"
        )


@headless
def test_a_param_moved_on_an_earlier_slide_is_the_same_however_the_position_is_reached(tmp_path):
    """Clicked through from the start, a hash, shot mode, a print page and a presenter picture agree."""
    x = sk.Slider("x", 0.0, 100.0, value=10.0)
    deck = sk.Deck("carry")
    s1 = deck.slide("Slide 1 moves x to 90")
    s1.add(sk.Text(x, size=120, name="v1"))
    s1.step(x.set(90.0), duration=0.5)
    deck.slide("Slide 2 shows x").add(sk.Text(x, size=120, name="v2"))
    url = save_html(deck, tmp_path / "carry.html", quiet=True).resolve().as_uri()
    text = "(document.querySelector('.sk-layer:not(.sk-layer-hidden) [data-sk-name=v2]') || {}).textContent"
    seen = {}
    with Browser() as browser:
        tab = browser.tab()
        tab.viewport(1600, 900, 0.25)
        tab.load(url, 2, 0)  # shot mode
        seen["shot"] = tab.evaluate(text)
        full, token = tab.mode_url(url, "capture", 1, 0)  # clicked through, on the capture clock
        tab.goto(full)
        tab.wait(f"location.search.includes('_sk={token}') && !!window.__stagekit_capture", 30, "capture")
        tab.evaluate("window.__stagekit_capture.ready.then(() => 1)")
        play = "(async (c) => { c.play('next'); await c.advance(1); c.play('next'); await c.advance(1); })"
        tab.evaluate(f"{play}(window.__stagekit_capture)")
        seen["played"] = tab.evaluate(text)
        tab.evaluate("window.__stagekit_capture.goto(2, 0).then(() => 1)")  # a capture goto opens the position
        seen["goto"] = tab.evaluate(text)
        for mode in ("picture", "hash"):  # a presenter picture, and a page loaded at the hash
            full, token = tab.mode_url(url, mode, 2, 0)
            tab.goto(full)
            tab.wait(
                f"location.search.includes('_sk={token}') && !!document.querySelector('[data-sk-name=v2]')", 30, mode
            )
            seen[mode] = tab.evaluate(text)
        full, token = tab.mode_url(url, "print")
        tab.goto(full)
        tab.wait(f"location.search.includes('_sk={token}') && window.__stagekit_ready === true", 30, "print")
        seen["print"] = tab.evaluate("document.querySelector('[data-sk-page=\"2/0\"] [data-sk-name=v2]').textContent")
    assert {key: value.strip() for key, value in seen.items()} == dict.fromkeys(seen, "90"), seen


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


TIMING_POSITIONS = [(1, 0), (1, 1), (1, 2), (2, 0), (2, 1), (2, 2), (3, 0)]


def test_positions_count_stops():
    """timing.json: slides of 7, 2 and 2 steps have 2, 2 and 0 click steps: positions 0..2, 0..2 and 0."""
    data = json.loads((FIXTURES / "timing.json").read_text(encoding="utf-8"))
    assert [len(s["steps"]) for s in data["slides"]] == [7, 2, 2]
    page = Source("file:///timing.html", data)
    assert page.steps == [2, 2, 0]
    assert page.positions() == TIMING_POSITIONS
    assert page.check_position(1, 2) == 1 and page.check_position("slide-3", 0) == 3
    with pytest.raises(ValueError, match=r"positions 0..2 \(stops completed\): step must be 0..2; got 3"):
        page.check_position(1, 3)
    with pytest.raises(ValueError, match="step must be 0..0"):
        page.check_position("slide-3", 1)


@headless
def test_shots_sheet_and_check_count_stops(tmp_path):
    deck = sk.Deck.from_json(FIXTURES / "timing.json")
    results = shots(deck, tmp_path / "shots")
    assert [(r["slide"], r["step"]) for r in results] == TIMING_POSITIONS
    with pytest.raises(ValueError, match="step must be 0..2"):
        shot(deck, 1, 3, tmp_path / "x.png")
    width, height = png_size(sheet(deck, tmp_path / "sheet.png", columns=4, width=200))
    assert height == 16 + 2 * (round(200 * 900 / 1600) + 28 + 16)  # 7 thumbnails: two rows
    problems = check(deck)
    assert not [p for p in problems if p["kind"] in ("timeout", "browser")], problems
    assert {p["step"] for p in problems if p["step"] is not None} <= {0, 1, 2}


@headless
def test_a_callout_whose_text_overflows_is_an_overflow_problem_not_a_console_one():
    deck = sk.Deck("t")
    s = deck.slide("Callouts")
    target = sk.Text("target", name="target")
    long = "a callout whose text is far too long for the small box it was given, so it runs out"
    s.add(target, sk.Callout(long, target="target", at=[900, 300, 160, 60], name="tight"))
    s.add(sk.Callout("fits", target="target", at=[900, 500, 240, 80], name="roomy"))
    problems = check(deck)
    assert not [p for p in problems if p["kind"] == "console"], problems
    tight = [p for p in problems if p["element"] == "tight"]
    assert [p["kind"] for p in tight] == ["overflow-y"], problems
    assert tight[0]["level"] == "warn" and tight[0]["slide"] == 1 and tight[0]["step"] == 0
    assert not [p for p in problems if p["element"] == "roomy"], problems
