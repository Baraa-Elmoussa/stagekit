"""Video export (WP14): driven against a fake of the capture clock (tests/fake_capture.py), then ffmpeg.

The fake implements ``window.__stagekit_capture`` as docs/contract.md section 10 specifies and draws
a red box at ``x = 10 + 20 * (index of the position)`` that moves linearly over each play, so every
frame says at which capture time it was taken. At 8 fps every duration of the fake is a whole
number of frames (1/8 s is exact in binary).
"""

import json
import os
import shutil
import subprocess
import sys
import textwrap
from pathlib import Path

import pytest

import fake_capture
import stagekit as sk
from conftest import ROOT
from pngread import first_x
from pngread import png_pixels
from stagekit.export.html import runtime_dir
from stagekit.export.shot import chrome_available
from stagekit.export.video import FFMPEG_ENV
from stagekit.export.video import find_ffmpeg
from stagekit.export.video import video

headless = pytest.mark.skipif(not chrome_available(), reason="no Chrome or Chromium found (set STAGEKIT_CHROME)")


def ffmpeg_available():
    try:
        find_ffmpeg()
    except FileNotFoundError:
        return False
    return True


with_ffmpeg = pytest.mark.skipif(not ffmpeg_available(), reason="no ffmpeg found (set STAGEKIT_FFMPEG)")

RED, BLUE = (255, 0, 0), (0, 0, 255)


def frames_of(folder):
    return sorted(Path(folder).glob("frame-*.png"))


def red_x(frame):
    return first_x(frame.read_bytes(), 50, RED)


def blue_x(frame):
    return first_x(frame.read_bytes(), 110, BLUE)


def test_find_ffmpeg(tmp_path, monkeypatch):
    monkeypatch.setenv(FFMPEG_ENV, str(tmp_path / "nope"))
    with pytest.raises(FileNotFoundError, match=FFMPEG_ENV):
        find_ffmpeg()
    fake = tmp_path / "ffmpeg"
    fake.write_text("#!/bin/sh\n")
    monkeypatch.setenv(FFMPEG_ENV, str(fake))
    assert find_ffmpeg() == fake
    monkeypatch.delenv(FFMPEG_ENV)
    monkeypatch.setattr(shutil, "which", lambda name: None)
    with pytest.raises(FileNotFoundError) as error:
        find_ffmpeg()
    message = str(error.value)
    assert "brew install ffmpeg" in message and "apt install ffmpeg" in message and "--frames DIR" in message


def test_arguments_and_missing_ffmpeg_before_chrome(tmp_path, monkeypatch):
    deck = sk.Deck()
    deck.slide().add(sk.Text("x"))
    with pytest.raises(ValueError, match="path= .* or frames="):
        video(deck)
    with pytest.raises(ValueError, match=r"\.mp4, \.webm, \.gif"):
        video(deck, tmp_path / "x.avi")
    with pytest.raises(ValueError, match="fps"):
        video(deck, tmp_path / "x.mp4", fps=0)
    with pytest.raises(ValueError, match="not both"):
        video(deck, tmp_path / "x.mp4", slide=1, start=1)
    monkeypatch.delenv(FFMPEG_ENV, raising=False)
    monkeypatch.setattr(shutil, "which", lambda name: None)
    with pytest.raises(FileNotFoundError, match="needs ffmpeg"):
        video(deck, tmp_path / "x.mp4")


@pytest.fixture
def fake(tmp_path):
    return fake_capture.fake_page(tmp_path / "fake.html")


@headless
def test_frames_follow_the_capture_clock(fake, tmp_path):
    out = video(fake, frames=tmp_path / "frames", fps=8, hold=0.25)
    assert out == tmp_path / "frames"
    frames = frames_of(out)
    # 1.0 + hold | 1.1: 4 frames + hold | 1.2: 4 + hold | 2.0: transition 0.5 + stop 0 0.25 = 6 frames, then
    # its advance wait (0.5 s) until 3.0 is entered (no transition, empty stop 0) = 4 more, + hold | 3.1: 8 + hold
    assert len(frames) == 3 + 6 + 6 + 12 + 10 == 37
    xs = [red_x(f) for f in frames]
    expected = [10, 10, 10, 15, 20, 25, 30, 30, 30, 35, 40, 45, 50, 50, 50]
    expected += [50 + 20 * k / 6 for k in range(1, 7)] + [70, 70, 70, 90, 90, 90]
    expected += [90 + 20 * k / 8 for k in range(1, 9)] + [110, 110]
    assert len(expected) == 37
    assert all(abs(x - e) <= 1 for x, e in zip(xs, expected)), list(zip(xs, expected))
    assert png_pixels(frames[0].read_bytes())[:2] == (320, 180)


@headless
def test_start_end_slide_and_loop(fake, tmp_path):
    assert len(frames_of(video(fake, frames=tmp_path / "a", slide=1, fps=8, hold=0.25))) == 3 + 6 + 6
    # end at 2.0: its advance wait is recorded until the deck leaves it (the frame at 3.0 is not)
    assert len(frames_of(video(fake, frames=tmp_path / "b", end="2", fps=8, hold=0.25))) == 3 + 6 + 6 + 9
    assert len(frames_of(video(fake, frames=tmp_path / "c", start="1.1", fps=8, hold=0.25))) == 3 + 6 + 12 + 10
    single = video(fake, frames=tmp_path / "d", start=(3, 1), end="three.1", fps=8, hold=0.5)
    assert [red_x(f) for f in frames_of(single)] == [110] * 5
    with pytest.raises(ValueError, match="comes before"):
        video(fake, frames=tmp_path / "e", start="3", end="1")
    with pytest.raises(ValueError, match="slide must be 1..3"):
        video(fake, frames=tmp_path / "e", start="9")
    with pytest.raises(ValueError, match="must be 0..2"):
        video(fake, frames=tmp_path / "e", end="1.5")
    # a looping deck whose last slide advances by itself: the recording stops where it wraps around
    doc = fake_capture.document(loop=True)
    doc["slides"][2]["advance"] = 0.25
    looped = fake_capture.fake_page(tmp_path / "loop.html", doc)
    frames = frames_of(video(looped, frames=tmp_path / "f", fps=8, hold=0.25))
    assert len(frames) == 3 + 6 + 6 + 12 + 9 and red_x(frames[-1]) == 110


@headless
def test_seconds_starts_time_playback_and_records_at_least_that_long(fake, tmp_path):
    frames = frames_of(video(fake, frames=tmp_path / "s", slide=3, fps=8, hold=0, seconds=1.0))
    assert len(frames) == 1 + 8 + 8  # 3.0 for 1 s, then 3.1 (its stop is 1 s)
    assert abs(blue_x(frames[0]) - 10) <= 1 and abs(blue_x(frames[-1]) - 110) <= 1  # 50 px per capture second
    held = frames_of(video(fake, frames=tmp_path / "h", slide=3, fps=8, hold=0.5, seconds=0.5))
    assert len(held) == 1 + 4 + 4 + 8 + 4
    assert blue_x(held[-1]) > blue_x(held[-5]) > blue_x(held[0])  # the hold keeps the clock running


@headless
def test_a_one_slide_loop_ends_where_it_wraps_and_a_self_running_end_is_held_its_advance(fake, tmp_path, monkeypatch):
    import importlib

    video_module = importlib.import_module("stagekit.export.video")

    monkeypatch.setattr(video_module, "MAX_WAIT", 3.0)  # the real limit is 600 capture seconds
    # one slide that loops with advance: the position never changes, the wrap is seen by its count
    doc = fake_capture.document(loop=True)
    doc["slides"] = [doc["slides"][1]]  # "two": stop 0 of 0.25 s (after), advance 0.5
    doc["slides"][0]["transition"] = "none"
    one = fake_capture.fake_page(tmp_path / "one.html", doc)
    frames = frames_of(video(one, frames=tmp_path / "loop", fps=8, hold=0.25))
    assert len(frames) == 1 + 2 + 4 - 1  # entered: stop 0 (2 frames), the wait (4 frames, the last one wraps)
    # the last slide of a deck that does not loop, with advance: held that long (its rehearsed time)
    doc = fake_capture.document()
    doc["slides"][2]["advance"] = 1.5
    end = fake_capture.fake_page(tmp_path / "end.html", doc)
    frames = frames_of(video(end, frames=tmp_path / "end", slide=3, fps=8, hold=0.25))
    assert len(frames) == 1 + 2 + 8 + 12  # 3.0 held 0.25 s, 3.1 played (1 s), then held 1.5 s


def test_video_enters_position_0_of_its_first_slide(fake, tmp_path):
    """--slide 2 starts at 2.0: entered, its stop 0 (0.25 s) plays before the hold."""
    frames = frames_of(video(fake, frames=tmp_path / "two", slide=2, fps=8, hold=0.25))
    # stop 0 plays 0.25 s (2 frames); then the advance wait runs until 3.0 is entered (past the end)
    assert len(frames) == 1 + 2 + 3


def probe(path):
    ffprobe = Path(find_ffmpeg()).with_name("ffprobe")
    if not ffprobe.is_file():
        pytest.skip("no ffprobe next to ffmpeg")
    args = [str(ffprobe), "-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries"]
    args += ["stream=codec_name,width,height,pix_fmt,nb_read_frames", "-of", "json", str(path)]
    result = subprocess.run(args, capture_output=True, text=True, timeout=60, check=True)
    return json.loads(result.stdout)["streams"][0]


@headless
@with_ffmpeg
def test_mp4_webm_gif(fake, tmp_path):
    mp4 = probe(video(fake, tmp_path / "talk.mp4", fps=8, hold=0.25))
    assert (mp4["codec_name"], mp4["pix_fmt"], mp4["width"], mp4["height"]) == ("h264", "yuv420p", 320, 180)
    assert int(mp4["nb_read_frames"]) == 37
    webm = probe(video(fake, tmp_path / "talk.webm", slide=1, fps=8, hold=0.25))
    assert (webm["codec_name"], webm["width"], int(webm["nb_read_frames"])) == ("vp9", 320, 15)
    gif = probe(video(fake, tmp_path / "talk.gif", slide=1, fps=8, hold=0.25, scale=0.5))
    assert (gif["codec_name"], gif["width"], gif["height"]) == ("gif", 160, 90)
    odd = fake_capture.fake_page(tmp_path / "odd.html", fake_capture.document(size=(321, 181)))
    both = video(odd, tmp_path / "odd.mp4", frames=tmp_path / "odd", slide=1, fps=8, hold=0)
    assert (probe(both)["width"], probe(both)["height"]) == (320, 180)  # H.264 4:2:0 wants even sides
    odd_frames = frames_of(tmp_path / "odd")
    assert len(odd_frames) == 9 and png_pixels(odd_frames[0].read_bytes())[:2] == (321, 181)


@headless
@with_ffmpeg
def test_cli_video(fake, tmp_path):
    def run(*args):
        return subprocess.run(
            [sys.executable, "-m", "stagekit", "video", *args],
            cwd=tmp_path,
            capture_output=True,
            text=True,
            timeout=180,
            env={**os.environ},
        )

    result = run(str(fake), "-o", "fake.mp4", "--fps", "8", "--hold", "0.25", "--from", "1.1", "--to", "2")
    assert result.returncode == 0, result.stderr
    assert "wrote fake.mp4" in result.stderr and "18 frames" in result.stderr
    assert int(probe(tmp_path / "fake.mp4")["nb_read_frames"]) == 3 + 6 + 9
    result = run(str(fake), "--frames", "pngs", "--slide", "three", "--fps", "8", "--hold", "0", "--seconds", "1")
    assert result.returncode == 0, result.stderr
    assert len(frames_of(tmp_path / "pngs")) == 17
    result = run(str(fake), "-o", "x.mp4", "--to", "7")
    assert result.returncode == 1 and "slide must be 1..3" in result.stderr


def capture_runtime():
    """Whether the runtime in use has the capture clock (WP12)."""
    try:
        return "__stagekit_capture" in (runtime_dir() / "index.js").read_text(encoding="utf-8")
    except OSError:
        return False


@headless
@pytest.mark.skipif(not capture_runtime(), reason="the runtime in use has no capture clock yet (?capture=1)")
def test_the_real_capture_clock(tmp_path):
    deck = sk.Deck("capture", size=(320, 180))
    s = deck.slide("")
    s.add(sk.Text("# Fade", name="t"))
    s.step(s["t"].set(opacity=0.0), duration=0.5, ease="linear")
    out = video(deck, frames=tmp_path / "real", fps=10, hold=0.2)
    frames = frames_of(out)
    assert len(frames) == 1 + 2 + 5 + 2

    def ink(frame):  # how much dark text a frame shows: proportional to the text's opacity
        _, _, channels, rows = png_pixels(frame.read_bytes())
        return sum(255 - row[x] for row in rows for x in range(0, len(row), channels))

    amounts = [ink(f) for f in frames]
    assert amounts[0] == amounts[2] > 0 and amounts[-1] == 0
    assert amounts[3] > amounts[4] > amounts[5] > amounts[6], amounts


@headless
@pytest.mark.skipif(not capture_runtime(), reason="the runtime in use has no capture clock yet (?capture=1)")
def test_seconds_plays_the_time_params_a_slide_reads_on_the_real_runtime(tmp_path):
    """No Controls on the slide: the Time param a text reads is started by playTime()."""
    deck = sk.Deck("seconds", size=(320, 180))
    t = sk.Time("t", frames=11, fps=10)
    s = deck.slide("")
    s.add(sk.Text(sk.Track(t, [f"# {'I' * (k + 1)}" for k in range(11)], interp="step"), name="bars"))
    frames = frames_of(video(deck, frames=tmp_path / "t", fps=10, hold=0, seconds=1.0))
    assert len(frames) == 1 + 10

    def ink(frame):
        _, _, channels, rows = png_pixels(frame.read_bytes())
        return sum(255 - row[x] for row in rows for x in range(0, len(row), channels))

    amounts = [ink(f) for f in frames]
    assert amounts[0] > 0 and all(b > a for a, b in zip(amounts[1:], amounts[2:])), amounts  # one more bar per frame


# -- the real runtime (WP17): what the fake above cannot show -------------------------------------

RED_BOX = dict(fill="#ff0000", stroke="#ff0000")
BLUE_BOX = dict(fill="#0000ff", stroke="#0000ff")
real_runtime = pytest.mark.skipif(
    not capture_runtime(), reason="the runtime in use has no capture clock yet (?capture=1)"
)


def colour_at(frame, x, y):
    """The RGB of a pixel of a PNG frame."""
    width, _, channels, rows = png_pixels(frame.read_bytes())
    return tuple(rows[y][x * channels + k] for k in range(3))


def is_colour(rgb, target, tolerance=40):
    return all(abs(a - b) <= tolerance for a, b in zip(rgb, target))


@headless
@real_runtime
def test_real_runtime_advance_goes_on_by_time_whatever_the_frame_rate(tmp_path):
    """One frame a second: the wait of 0.5 s after a 0.5 s stop ends at 1.0 s, between two frames."""
    deck = sk.Deck("advance", size=(320, 180))
    s1 = deck.slide("", advance=0.5)
    s1.add(sk.Box(at=[40, 40, 80, 80], name="red", **RED_BOX))
    s1.step(s1["red"].set(opacity=0.5), duration=0.5)
    deck.slide("", transition="none").add(sk.Box(at=[40, 40, 80, 80], name="blue", **BLUE_BOX))
    frames = frames_of(video(deck, frames=tmp_path / "a", fps=1, hold=0))
    assert len(frames) == 2, len(frames)
    assert is_colour(colour_at(frames[0], 80, 80), RED)
    assert is_colour(colour_at(frames[1], 80, 80), BLUE)  # at 1.0 s the deck has gone on


@headless
@real_runtime
def test_real_runtime_loop_deck_stops_at_the_wrap(tmp_path, monkeypatch):
    import importlib

    monkeypatch.setattr(importlib.import_module("stagekit.export.video"), "MAX_WAIT", 5.0)
    deck = sk.Deck("kiosk", size=(320, 180), loop=True)
    s = deck.slide("", advance=0.5, transition="none")
    box = sk.Box(at=[40, 40, 80, 80], name="red", **RED_BOX)
    s.add(box)
    s.step(box.enter("fade"), trigger="with", duration=0.5, ease="linear")
    frames = frames_of(video(deck, frames=tmp_path / "k", fps=4, hold=0))
    # entered: the fade over 0.5 s, the wait of 0.5 s; the frame at 1.0 s is the wrap (not recorded)
    assert len(frames) == 1 + 3, len(frames)
    reds = [colour_at(f, 80, 80) for f in frames]
    assert is_colour(reds[0], (255, 255, 255)) and is_colour(reds[-1], RED)


@headless
@real_runtime
def test_real_runtime_records_the_opening_build_of_its_first_slide(tmp_path):
    deck = sk.Deck("stop 0", size=(320, 180))
    s = deck.slide("")
    box = sk.Box(at=[40, 40, 80, 80], name="red", **RED_BOX)
    s.add(box)
    s.step(box.enter("fade"), trigger="with", duration=1.0, ease="linear")
    frames = frames_of(video(deck, frames=tmp_path / "s0", fps=4, hold=0))
    assert len(frames) == 1 + 4
    greens = [colour_at(f, 80, 80)[1] for f in frames]  # red fading in over white: green goes 255 -> 0
    assert greens[0] > 250 and greens[-1] < 5 and all(a > b for a, b in zip(greens, greens[1:])), greens


@headless
@real_runtime
def test_real_runtime_advance_waits_for_a_video_cue_playback(tmp_path):
    clip = ROOT / "examples" / "media" / "clip.webm"
    deck = sk.Deck("cue", size=(320, 180))
    s1 = deck.slide("", advance=0.5)
    v = sk.Video(str(clip), cues=[0.0, 2.0], name="v", at=[0, 0, 160, 90])
    s1.add(v)
    s1.step(v.set(cue=1), duration=0.2)
    deck.slide("", transition="none").add(sk.Box(at=[200, 100, 80, 60], name="blue", **BLUE_BOX))
    frames = frames_of(video(deck, frames=tmp_path / "v", fps=2, hold=0))
    # the cue plays 2 s (frames at 0.5 .. 2.0), the wait 0.5 s: the next slide comes at 2.5 s
    assert len(frames) == 1 + 5, len(frames)
    assert not is_colour(colour_at(frames[-2], 240, 130), BLUE)
    assert is_colour(colour_at(frames[-1], 240, 130), BLUE)


@headless
@real_runtime
def test_real_runtime_self_running_deck_lasts_its_rehearsal(tmp_path):
    deck = sk.Deck("timed", size=(320, 180))
    deck.slide("").add(sk.Box(at=[40, 40, 80, 80], name="red", **RED_BOX))
    deck.slide("").add(sk.Box(at=[40, 40, 80, 80], name="blue", **BLUE_BOX))
    deck.apply_timings(
        {
            "slides": [
                {"name": "slide-1", "seconds": 1, "stops": [1]},
                {"name": "slide-2", "seconds": 1.5, "stops": [1.5]},
            ]
        },
        advance=True,
    )
    frames = frames_of(video(deck, frames=tmp_path / "t", fps=4, hold=0))
    # 1 s on slide 1 (no transition at the start), the 0.4 s fade, then the rest of 1.5 s held at the end
    assert 4 * 2.5 <= len(frames) <= 4 * 2.5 + 2, len(frames)
    assert is_colour(colour_at(frames[3], 80, 80), RED) and is_colour(colour_at(frames[-1], 80, 80), BLUE)


def _slow_box(r):
    import time as _time

    _time.sleep(0.25)  # slower than a frame of the export: a frame drawn before the answer would lag
    return [20 + 200 * r, 40, 20, 20]


@headless
@pytest.mark.skipif(not capture_runtime(), reason="the runtime in use has no capture clock yet (?capture=1)")
def test_video_of_a_live_deck_waits_for_the_live_answer_of_every_frame(tmp_path):
    pytest.importorskip("uvicorn")
    deck = sk.Deck("live video", size=(320, 180))
    r = sk.Slider("r", 0.0, 1.0, value=0.0)
    s = deck.slide("")
    s.add(sk.Box(at=sk.computed(_slow_box, r=r), fill="#ff0000", stroke="#ff0000", name="box"))
    s.step(r=1.0, duration=1.0, ease="linear")
    frames = frames_of(video(deck, frames=tmp_path / "live", fps=4, hold=0))
    assert len(frames) == 1 + 4
    xs = [red_x(f) for f in frames]  # row 50 crosses the box
    assert all(x is not None for x in xs), xs
    expected = [20, 70, 120, 170, 220]  # 20 + 200 r at r = 0, 0.25, 0.5, 0.75, 1
    assert all(abs(x - e) <= 2 for x, e in zip(xs, expected)), xs


@headless
@pytest.mark.skipif(not capture_runtime(), reason="the runtime in use has no capture clock yet (?capture=1)")
def test_a_viewer_frames_on_position_0_whatever_position_the_page_arrives_at(tmp_path):
    """shot at position 1 shows what the deck shows after playing to position 1 (contract section 7)."""
    import base64

    import numpy as np

    from stagekit.export.html import save_html
    from stagekit.export.shot import Browser
    from stagekit.export.shot import shot

    deck = sk.Deck("frame", size=(640, 360))
    g = sk.Slider("g", 0.0, 1.0, value=0.0)
    square = np.array([[-1, -1, 0], [1, -1, 0], [1, 1, 0], [-1, 1, 0]], float)
    plate = sk.styled((square, [[0, 1, 2, 3]]), positions=sk.Track(g, np.stack([square, 3 * square]), at=[0, 1]))
    s = deck.slide("")
    s.add(sk.Viewer(plate, view="top", name="view"))
    s.step(g=1.0, duration=0.5, ease="linear")
    played = frames_of(video(deck, frames=tmp_path / "v", fps=4, hold=0))[-1]  # position 1, reached by playing
    direct = tmp_path / "direct.png"
    shot(deck, 1, 1, direct)  # position 1, arrived at directly
    page = save_html(deck, tmp_path / "frame.html", quiet=True)
    with Browser() as browser:  # the print page of position 1: its store holds g = 1 before it mounts
        tab = browser.tab()
        tab.viewport(680, 1600)
        url, token = tab.mode_url(page.resolve().as_uri(), "print")
        tab.goto(url)
        tab.wait(f"location.search.includes('_sk={token}') && window.__stagekit_ready === true", 30, "print page")
        box = tab.evaluate(
            "(() => { const r = document.querySelector('[data-sk-page=\"1/1\"] .sk-canvas').getBoundingClientRect();"
            " return [r.x, r.y, r.width, r.height]; })()"
        )
        data = tab.call(
            "Page.captureScreenshot",
            {"format": "png", "clip": {"x": box[0], "y": box[1], "width": 640, "height": 360, "scale": 1}},
        )["data"]
        printed = tmp_path / "printed.png"
        printed.write_bytes(base64.b64decode(data))
    w, h, ca, rows_a = png_pixels(played.read_bytes())
    for other in (direct, printed):
        _, _, cb, rows_b = png_pixels(other.read_bytes())
        differ = sum(
            1
            for y in range(h)
            for x in range(w)
            if max(abs(rows_a[y][x * ca + k] - rows_b[y][x * cb + k]) for k in range(3)) > 12  # faces count
        )
        assert differ < 0.005 * w * h, f"{other.name}: {differ} of {w * h} pixels differ"


def test_cli_help_has_examples():
    for command in ("pdf", "video", "pptx"):
        result = subprocess.run(
            [sys.executable, "-m", "stagekit", command, "--help"], capture_output=True, text=True, timeout=60
        )
        assert result.returncode == 0 and f"python -m stagekit {command} " in result.stdout, result.stdout
    result = subprocess.run([sys.executable, "-m", "stagekit", "--help"], capture_output=True, text=True, timeout=60)
    assert all(command in result.stdout for command in ("pdf", "video", "pptx"))


def test_cli_script(tmp_path):
    """The CLI loads scripts for video like shot does (a script error is reported, nothing is recorded)."""
    (tmp_path / "bad.py").write_text(textwrap.dedent("raise ValueError('broken deck')\n"), encoding="utf-8")
    result = subprocess.run(
        [sys.executable, "-m", "stagekit", "video", "bad.py", "--frames", "f"],
        cwd=tmp_path,
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert result.returncode == 1 and "broken deck" in result.stderr and not (tmp_path / "f").exists()
