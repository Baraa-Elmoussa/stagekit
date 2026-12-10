"""Video export (WP14): the deck played on the runtime's capture clock and recorded frame by frame.

The page is opened with ``?capture=1`` (``docs/contract.md`` section 10, "Capture clock"): nothing
in it reads real time, and ``window.__stagekit_capture`` drives one manual clock. The recording:

1. ``goto`` the first position and take a frame. Position 0 of a slide is *entered* (``goto(slide,
   0, {enter: true})``): its stop 0 plays from there, without a transition, so the opening build of
   the first slide recorded is in the video; any other position is arrived at (nothing plays).
   Frames follow until what plays has finished; then hold.
2. For each next position: ``play("next")`` starts what the key would and returns its duration;
   then ``advance(1/fps)`` and a frame, again, until that duration has passed and ``idle()`` is
   true; then hold.
3. A *hold* is ``hold`` seconds of frames at the position reached. When nothing on the slide can
   move by itself (no autoplaying video, no Time playback the export started) the last frame is
   repeated; otherwise the clock keeps running and every frame is taken. The last position of a
   deck that does not loop, on a slide with ``advance`` (a deck made to play by itself), is held
   ``advance`` seconds if that is longer: the time rehearsed there.

A slide with ``advance`` goes on by itself: ``idle()`` stays false while its wait is pending, so
the recording runs through the wait, the transition and the next slide's stop 0 without a key
press. Frames whose position lies past ``end`` are not recorded, nor any after the deck wraps
around through ``loop`` (``window.__stagekit_capture.wraps()`` counts the wraps: a one-slide deck
that loops stays at the same position).

``seconds`` is for a slide that plays a Time param: at each position at least that many seconds
are recorded, and on entering a slide the export starts the Time playback of the Time params the
slide uses that are not playing yet (``window.__stagekit_capture.playTime()``: those a ``Controls``
of the slide lists or an element of the slide reads), so the playback is in the video.

Frames are screenshots (``Page.captureScreenshot``) piped to ``ffmpeg`` as they are taken, so a
long talk is never held in memory: ``.mp4`` (H.264, yuv420p, even dimensions), ``.webm`` (VP9),
``.gif`` (frames to a lossless temporary file, then a palette pass). ``frames=DIR`` writes
numbered PNGs instead (or as well) and needs no ffmpeg. ffmpeg is ``$STAGEKIT_FFMPEG``, else
the one on ``PATH``.
"""

from __future__ import annotations

import contextlib
import os
import shutil
import subprocess
import tempfile
import time
from collections.abc import Mapping
from pathlib import Path
from typing import Any

from .shot import DEFAULT_TIMEOUT
from .shot import Browser
from .shot import CDPError
from .shot import Source
from .shot import Tab
from .shot import open_source

__all__ = ["FFMPEG_ENV", "FORMATS", "find_ffmpeg", "video", "record", "parse_position"]

FFMPEG_ENV = "STAGEKIT_FFMPEG"
"""Environment variable holding the path of the ffmpeg executable to use."""
FORMATS = (".mp4", ".webm", ".gif")
"""The video files ``video`` writes (through ffmpeg)."""
MAX_WAIT = 600.0
"""Capture seconds a play may run past its announced duration before the page counts as stuck."""

FFMPEG_INSTALL = (
    "install it (macOS: brew install ffmpeg; Debian or Ubuntu: sudo apt install ffmpeg; Windows: "
    "winget install ffmpeg) or set STAGEKIT_FFMPEG to its executable; or write PNG frames with "
    "--frames DIR (video(..., frames=DIR)), which needs no ffmpeg"
)

_STATE = "({idle: c.idle(), position: c.position(), now: c.now(), wraps: c.wraps ? c.wraps() : 0})"


def find_ffmpeg() -> Path:
    """Path of the ffmpeg executable (``STAGEKIT_FFMPEG``, else ``PATH``); ``FileNotFoundError`` says how to get it.

    Examples
    --------
    >>> find_ffmpeg()  # doctest: +SKIP
    PosixPath('/opt/homebrew/bin/ffmpeg')
    """
    override = os.environ.get(FFMPEG_ENV)
    if override:
        path = Path(override).expanduser()
        if path.is_file():
            return path
        raise FileNotFoundError(f"{FFMPEG_ENV}={override!r} is not a file; point it at the ffmpeg executable")
    found = shutil.which("ffmpeg")
    if found:
        return Path(found)
    raise FileNotFoundError(f"the video export needs ffmpeg, which was not found on PATH: {FFMPEG_INSTALL}")


# ----------------------------------------------------------------------------------------------
# positions
# ----------------------------------------------------------------------------------------------


def parse_position(page: Source, value: Any, last: bool) -> tuple[int, int]:
    """``(slide, position)`` of a ``start`` / ``end`` value.

    ``3`` or ``"3"`` or a slide name is the slide (its position 0 for a start, its last position
    for an end, ``last``); ``"3.1"`` (or ``"3/1"``, ``"name.1"``, ``(3, 1)``) is slide 3 at position 1.

    Parameters
    ----------
    page : Source
        The opened source.
    value : int or str or tuple
        The value.
    last : bool
        Whether a slide alone means its last position (an end) or position 0 (a start).

    Returns
    -------
    (int, int)
        1-based slide and position.
    """
    if isinstance(value, tuple):
        slide, stop = value
    elif isinstance(value, str):
        text = value.strip()
        for sep in ("/", "."):
            if sep in text:
                slide_text, _, stop_text = text.rpartition(sep)
                if not stop_text.isdigit():
                    raise ValueError(f"a position is SLIDE or SLIDE.POSITION (3, 3.1, name.2); got {value!r}")
                slide, stop = slide_text, int(stop_text)
                break
        else:
            slide, stop = text, None
        if isinstance(slide, str) and slide.isdigit():
            slide = int(slide)
    elif isinstance(value, int) and not isinstance(value, bool):
        slide, stop = value, None
    else:
        raise TypeError(f"a position is a slide (index or name), 'SLIDE.POSITION' or (slide, position); got {value!r}")
    index = page.check_position(slide, 0)
    if stop is None:
        stop = page.steps[index - 1] if last else 0
    page.check_position(index, stop)
    return index, stop


# ----------------------------------------------------------------------------------------------
# frame sinks
# ----------------------------------------------------------------------------------------------


class _Frames:
    """Numbered PNG files ``frame-000001.png`` in a folder."""

    def __init__(self, folder: Path) -> None:
        self.folder = folder
        folder.mkdir(parents=True, exist_ok=True)
        for old in folder.glob("frame-*.png"):
            old.unlink()
        self.count = 0

    def write(self, frame: bytes) -> None:
        self.count += 1
        (self.folder / f"frame-{self.count:06d}.png").write_bytes(frame)

    def close(self) -> None:
        pass

    def abort(self) -> None:
        pass


class _Encoder:
    """ffmpeg reading frames (PNG or JPEG) on its standard input and writing a video file."""

    def __init__(self, ffmpeg: Path, path: Path, fps: float, codec: str, work: Path) -> None:
        self.ffmpeg = ffmpeg
        self.path = path
        self.fps = fps
        self.work = work
        self.count = 0
        suffix = path.suffix.lower()
        self.target = work / "frames.mkv" if suffix == ".gif" else path
        # limited-range BT.709 4:2:0, tagged, whatever the frames are (RGB PNG or full-range JPEG)
        yuv = "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p"
        tags = ["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv"]
        if suffix == ".mp4":  # H.264 4:2:0 needs even sides: an odd last row or column is cropped
            out = ["-vf", f"crop=trunc(iw/2)*2:trunc(ih/2)*2,{yuv}", "-c:v", "libx264", "-preset", "medium"]
            out += ["-crf", "18", *tags, "-movflags", "+faststart"]
        elif suffix == ".webm":
            out = ["-vf", yuv, "-c:v", "libvpx-vp9", "-crf", "30", "-b:v", "0", "-deadline", "good"]
            out += ["-cpu-used", "4", "-row-mt", "1", *tags]
        else:  # .gif: first a lossless file, then the palette pass in close()
            out = ["-c:v", "ffv1"]
        self.log = open(work / "ffmpeg.log", "wb")  # noqa: SIM115 - closed in close/abort
        args = [str(ffmpeg), "-hide_banner", "-loglevel", "error", "-y", "-f", "image2pipe", "-c:v", codec]
        args += ["-framerate", f"{fps:g}", "-i", "-", *out, "-r", f"{fps:g}", str(self.target)]
        self.process = subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=self.log)

    def _failure(self, what: str) -> RuntimeError:
        with contextlib.suppress(Exception):
            self.log.flush()
        text = (self.work / "ffmpeg.log").read_text(encoding="utf-8", errors="replace").strip()
        return RuntimeError(f"ffmpeg failed {what} {self.path.name}: {text[-2000:] or '(no message)'}")

    def write(self, frame: bytes) -> None:
        try:
            self.process.stdin.write(frame)
        except (BrokenPipeError, OSError):
            self.process.wait()
            raise self._failure("while writing") from None
        self.count += 1

    def close(self) -> None:
        with contextlib.suppress(BrokenPipeError, OSError):
            self.process.stdin.close()
        code = self.process.wait()
        if code != 0:
            raise self._failure("writing")
        if self.path.suffix.lower() == ".gif":
            palette = self.work / "palette.png"
            run = [str(self.ffmpeg), "-hide_banner", "-loglevel", "error", "-y", "-i", str(self.target)]
            steps = [
                [*run, "-vf", "palettegen=stats_mode=diff", str(palette)],
                [*run, "-i", str(palette), "-lavfi", "paletteuse=dither=sierra2_4a", str(self.path)],
            ]
            for args in steps:
                done = subprocess.run(args, stdout=subprocess.DEVNULL, stderr=self.log)
                if done.returncode != 0:
                    raise self._failure("making the palette of")
        self.log.close()

    def abort(self) -> None:
        with contextlib.suppress(Exception):
            self.process.stdin.close()
        with contextlib.suppress(Exception):
            self.process.kill()
            self.process.wait(timeout=5)
        with contextlib.suppress(Exception):
            self.log.close()


# ----------------------------------------------------------------------------------------------
# the capture clock
# ----------------------------------------------------------------------------------------------


class _Clock:
    """``window.__stagekit_capture`` of one tab."""

    def __init__(self, tab: Tab, timeout: float) -> None:
        self.tab = tab
        self.timeout = timeout

    def call(self, body: str) -> Any:
        """Evaluate ``body`` with ``c`` = the capture API (a promise is awaited)."""
        try:
            return self.tab.evaluate(f"((c) => {body})(window.__stagekit_capture)", timeout=self.timeout)
        except CDPError as error:
            raise RuntimeError(f"the capture clock failed: {error}") from None

    def open(self, url: str, slide: int, stop: int) -> None:
        full, token = self.tab.mode_url(url, "capture", slide, stop)
        self.tab.goto(full)
        deadline = time.monotonic() + self.timeout
        loaded = f"location.search.includes('_sk={token}') && document.readyState !== 'loading'"
        self.tab.wait(loaded, self.timeout, f"the capture page {url} did not load")
        while not self.tab.evaluate("typeof window.__stagekit_capture === 'object' && !!window.__stagekit_capture"):
            if time.monotonic() > deadline:
                raise RuntimeError(
                    "the page has no capture clock (window.__stagekit_capture is not defined with ?capture=1): "
                    "the runtime predates the video export, or STAGEKIT_RUNTIME points at an old build"
                )
            time.sleep(0.03)
        self.call("c.ready.then(() => true)")

    def goto(self, slide: int, stop: int, enter: bool = False) -> dict:
        """Arrive at a position, or (``enter``, position 0) enter the slide forward: its stop 0 plays from now."""
        options = ", {enter: true}" if enter else ""
        return self.call(f"c.goto({slide}, {stop}{options}).then(() => {_STATE})")

    def play(self) -> tuple[float, dict]:
        result = self.call(f'(() => {{ const d = c.play("next"); return {{duration: d, state: {_STATE}}}; }})()')
        return float(result["duration"] or 0.0), result["state"]

    def advance(self, dt: float) -> dict:
        return self.call(f"c.advance({dt!r}).then(() => {_STATE})")

    def play_time(self) -> list[str]:
        """Start the Time playback of the Time params the current slide uses that do not play yet (their names)."""
        return list(self.call("c.playTime()") or [])


def _position(state: dict) -> tuple[int, int]:
    position = state["position"]
    return int(position["slide"]), int(position["stop"])


def _moves_by_itself(slide: dict) -> bool:
    """Whether something on the slide can move while nothing plays: an autoplaying video."""

    def walk(node: dict) -> bool:
        if node.get("type") == "video" and node.get("props", {}).get("autoplay") is True:
            return True
        return any(walk(child) for child in node.get("children", []))

    return walk(slide["root"])


class _Recorder:
    def __init__(
        self,
        clock: _Clock,
        page: Source,
        sinks: list,
        fps: float,
        hold: float,
        seconds: float | None,
        image: tuple[str, int | None],
    ) -> None:
        self.clock = clock
        self.page = page
        self.sinks = sinks
        self.dt = 1.0 / fps
        self.fps = fps
        self.hold_frames = round(hold * fps)
        self.seconds = seconds
        self.image = image
        self.order = {position: i for i, position in enumerate(page.positions())}
        self.order_last = page.positions()[-1]  # the last position of the deck
        self.frame = b""
        self.count = 0
        self.played: set[int] = set()  # slides whose Time params the export started

    def shoot(self) -> None:
        width, height = self.page.size
        fmt, quality = self.image
        self.frame = self.clock.tab.capture(width, height, fmt, quality, fast=True)
        self.emit()

    def emit(self) -> None:
        for sink in self.sinks:
            sink.write(self.frame)
        self.count += 1

    def start_playback(self, state: dict) -> dict:
        """With ``seconds``: on a slide entered for the first time, start the Time params it uses."""
        slide = _position(state)[0]
        if self.seconds is not None and slide not in self.played:
            self.played.add(slide)
            if self.clock.play_time():
                return self.clock.advance(0)
        return state

    def run(self, duration: float, state: dict, end: int) -> tuple[dict, bool]:
        """Frames until ``duration`` has passed and the page is idle; False when the deck went past ``end``
        or wrapped around to its start (``loop``: told by the page's count of wraps, not by the position)."""
        k = 0
        wraps = state.get("wraps", 0)
        while not (k * self.dt >= duration - 1e-9 and state["idle"]):
            if k * self.dt > duration + MAX_WAIT:
                raise RuntimeError(
                    f"the page was still not idle {MAX_WAIT:g} capture seconds after the {duration:g} s announced "
                    f"by play() (at slide {state['position']['slide']}, position {state['position']['stop']}): "
                    "window.__stagekit_capture.idle() stayed false"
                )
            state = self.clock.advance(self.dt)
            k += 1
            if self.order.get(_position(state), -1) > end or state.get("wraps", 0) != wraps:
                return state, False  # past the end, or wrapped around by loop
            self.shoot()
        return state, True

    def hold(self, state: dict) -> dict:
        frames = self.hold_frames
        slide = _position(state)[0]
        data = self.page.data
        wait = data["slides"][slide - 1].get("advance")
        if wait is not None and not data.get("loop") and _position(state) == self.order_last:
            frames = max(frames, round(float(wait) * self.fps))  # the rehearsed time at the end of a self-running deck
        if frames <= 0:
            return state
        if _moves_by_itself(data["slides"][slide - 1]) or slide in self.played:
            for _ in range(frames):
                state = self.clock.advance(self.dt)
                self.shoot()
            return state
        for _ in range(frames):  # nothing can move: the same frame again
            self.emit()
        return state

    def record(self, start: tuple[int, int], end: tuple[int, int]) -> int:
        last = self.order[end]
        # position 0 of a slide is entered: its stop 0 (the opening build) is in the video
        state = self.clock.goto(*start, enter=start[1] == 0)
        self.shoot()
        state = self.start_playback(state)
        state, inside = self.run(self.seconds or 0.0, state, last)
        if inside:
            state = self.hold(state)
        while inside and self.order[_position(state)] < last:
            before = _position(state)
            duration, state = self.clock.play()
            if duration == 0 and state["idle"] and _position(state) == before:
                break  # the end of a deck that does not loop
            state = self.start_playback(state)
            state, inside = self.run(max(duration, self.seconds or 0.0), state, last)
            if inside:
                state = self.hold(state)
        return self.count


def video(
    source: Any,
    path: str | Path | None = None,
    slide: int | str | None = None,
    start: Any = None,
    end: Any = None,
    fps: float = 30,
    scale: float = 1.0,
    hold: float = 1.0,
    seconds: float | None = None,
    frames: str | Path | None = None,
    *,
    bake: Mapping | None = None,
    object: str | None = None,
    timeout: float = DEFAULT_TIMEOUT,
) -> Path:
    """Record a deck played on the capture clock as a video (``.mp4``, ``.webm``, ``.gif``) or PNG frames.

    Every position from ``start`` to ``end`` is played as a key press would play it (transitions,
    tweens, effects, Time params, videos, ``advance``), at ``fps`` frames per capture second, with
    ``hold`` seconds at each position. ffmpeg (``STAGEKIT_FFMPEG``, else ``PATH``) encodes the
    video; ``frames`` alone needs no ffmpeg.

    Parameters
    ----------
    source : Deck or App or path or str
        A deck, a deck script ``.py``, a document ``.json``, a page ``.html``, a folder export or the
        ``http(s)://`` URL of a live server (as for :func:`~stagekit.shot`).
    path : path, optional
        The ``.mp4``, ``.webm`` or ``.gif`` to write (optional when ``frames`` is given).
    slide : int or str, optional
        Only this slide (1-based index or name), from its position 0 to its last.
    start, end : int or str or tuple, optional
        The first and last position recorded: a slide (``3`` or its name: its position 0 for
        ``start``, its last for ``end``) or ``"3.1"`` / ``(3, 1)`` (slide 3, position 1). Default:
        the whole deck.
    fps : float, optional
        Frames per second.
    scale : float, optional
        Device pixels per logical px (a 1600 x 900 canvas at 0.5 gives 800 x 450 frames).
    hold : float, optional
        Seconds held at each position once it has finished playing (the first one included).
    seconds : float, optional
        For a slide that plays a Time param: record at least this many seconds at each position,
        and start the Time playback of the Time params each slide entered uses (as their play
        buttons would).
    frames : path, optional
        A folder receiving the frames as ``frame-000001.png``, ... (needs no ffmpeg); the
        ``frame-*.png`` files of an earlier recording there are removed first.
    bake : dict, optional
        Param name -> samples for ``$live`` values (default: the deck's own ``bake``; without
        either, a deck with live values is served live and its values arrive in real time).
    object : str, optional
        Name of the deck in a script.
    timeout : float, optional
        Seconds to wait for Chrome, the page and each step of the capture clock.

    Returns
    -------
    Path
        ``path``, else ``frames``.

    Examples
    --------
    >>> from stagekit import Deck, Text
    >>> deck = Deck("Talk")
    >>> s = deck.slide("Hello")
    >>> _ = s.add(Text("World", name="w"))
    >>> _ = s.step(s["w"].set(opacity=0.2), duration=1.0)
    >>> video(deck, "talk.mp4", fps=30, hold=1.5)  # doctest: +SKIP
    PosixPath('talk.mp4')
    """
    return record(
        source,
        path,
        slide,
        start,
        end,
        fps,
        scale,
        hold,
        seconds,
        frames,
        bake=bake,
        object=object,
        timeout=timeout,
    )[0]


def record(
    source: Any,
    path: str | Path | None = None,
    slide: int | str | None = None,
    start: Any = None,
    end: Any = None,
    fps: float = 30,
    scale: float = 1.0,
    hold: float = 1.0,
    seconds: float | None = None,
    frames: str | Path | None = None,
    *,
    bake: Mapping | None = None,
    object: str | None = None,
    timeout: float = DEFAULT_TIMEOUT,
) -> tuple[Path, int]:
    """:func:`video`, returning also the number of frames recorded: ``(path or frames, count)``."""
    if path is None and frames is None:
        raise ValueError("video needs path= (a .mp4, .webm or .gif file) or frames= (a folder for PNG frames)")
    target = Path(path) if path is not None else None
    if target is not None and target.suffix.lower() not in FORMATS:
        raise ValueError(f"the video file must end in {', '.join(FORMATS)}; got {str(target)!r}")
    if not fps > 0 or fps > 240:
        raise ValueError(f"fps must be within (0, 240]; got {fps!r}")
    if not 0.1 <= scale <= 8:
        raise ValueError(f"scale must be within 0.1..8; got {scale!r}")
    if hold < 0 or (seconds is not None and seconds < 0):
        raise ValueError(f"hold and seconds are seconds >= 0; got hold={hold!r}, seconds={seconds!r}")
    if slide is not None and (start is not None or end is not None):
        raise ValueError("give slide= or start= / end=, not both")
    ffmpeg = find_ffmpeg() if target is not None else None  # before Chrome starts: a missing ffmpeg is said first
    work = Path(tempfile.mkdtemp(prefix="stagekit-video-"))
    sinks: list = []
    try:
        with open_source(source, bake=bake, object=object) as page, Browser(timeout=timeout) as browser:
            if slide is not None:
                first, last = parse_position(page, slide, False), parse_position(page, slide, True)
            else:
                first = parse_position(page, start, False) if start is not None else page.positions()[0]
                last = parse_position(page, end, True) if end is not None else page.positions()[-1]
            if page.positions().index(last) < page.positions().index(first):
                raise ValueError(f"end {last[0]}.{last[1]} comes before start {first[0]}.{first[1]}")
            image: tuple[str, int | None] = ("png", None)
            if frames is not None:
                sinks.append(_Frames(Path(frames)))
            if target is not None:
                if frames is None and target.suffix.lower() != ".gif":  # JPEG is faster to take; PNG to keep
                    image = ("jpeg", 95)
                codec = "png" if image[0] == "png" else "mjpeg"
                target.parent.mkdir(parents=True, exist_ok=True)
                sinks.append(_Encoder(ffmpeg, target, fps, codec, work))
            width, height = page.size
            tab = browser.tab()
            tab.viewport(width, height, scale)
            clock = _Clock(tab, timeout)
            clock.open(page.url, *first)
            recorder = _Recorder(clock, page, sinks, fps, hold, seconds, image)
            count = recorder.record(first, last)
        for sink in sinks:
            sink.close()
        sinks = []
    finally:
        for sink in sinks:
            sink.abort()
        shutil.rmtree(work, ignore_errors=True)
    return (target if target is not None else Path(frames)), count
