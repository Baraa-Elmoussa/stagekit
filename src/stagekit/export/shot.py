"""Headless checks and screenshots (WP6) with the Chrome installed on the machine (no downloads).

The runtime's ``?shot=1`` mode (``docs/contract.md`` section 10) disables transitions, sets
``window.__stagekit_ready = true`` when the slide is drawn and writes a JSON report into
``<script type="application/json" id="stagekit-report">``.

Chrome (or Chromium, or Edge) is found with :func:`find_chrome` (``STAGEKIT_CHROME`` overrides),
started headless on a temporary profile with a remote debugging port, and driven over the
DevTools protocol on a WebSocket (the ``websockets`` package). WebGL runs on SwiftShader (software
GL); if Chrome does not start with those flags it is started again without them. The browser is
always terminated and its profile removed.

A *source* is any of: a :class:`~stagekit.Deck` or :class:`~stagekit.App` (exported to a
temporary page, or served live when it has ``$live`` values and no ``bake``), a deck script
``.py`` (the command line rule), a document ``.json``, a static page ``.html``, a folder export
(served over a local HTTP server, since browsers refuse ``fetch`` on ``file://``), or an
``http(s)://`` URL (for example a running live server).
"""

from __future__ import annotations

import base64
import contextlib
import functools
import html
import http.server
import itertools
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
import urllib.request
from collections.abc import Iterator
from collections.abc import Mapping
from pathlib import Path
from typing import Any

__all__ = [
    "CHROME_ENV",
    "find_chrome",
    "Browser",
    "Tab",
    "Source",
    "open_source",
    "shot",
    "shots",
    "report",
    "sheet",
]

CHROME_ENV = "STAGEKIT_CHROME"
"""Environment variable holding the path of the Chrome executable to use."""
DEFAULT_TIMEOUT = 30.0
"""Seconds to wait for Chrome to start or a slide to become ready."""

_GL_FLAGS = ("--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist")
_FALLBACK_FLAGS = ("--disable-gpu",)


# ----------------------------------------------------------------------------------------------
# finding and starting Chrome
# ----------------------------------------------------------------------------------------------


def _candidates() -> list[Path]:
    home = Path.home()
    if sys.platform == "darwin":
        apps = [
            ("Google Chrome.app", "Google Chrome"),
            ("Chromium.app", "Chromium"),
            ("Google Chrome Canary.app", "Google Chrome Canary"),
            ("Microsoft Edge.app", "Microsoft Edge"),
            ("Brave Browser.app", "Brave Browser"),
        ]
        out = []
        for root in (Path("/Applications"), home / "Applications"):
            out += [root / app / "Contents" / "MacOS" / exe for app, exe in apps]
        return out
    if sys.platform.startswith("win"):
        roots = [os.environ.get(k) for k in ("PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA")]
        tails = [
            ("Google", "Chrome", "Application", "chrome.exe"),
            ("Chromium", "Application", "chrome.exe"),
            ("Microsoft", "Edge", "Application", "msedge.exe"),
        ]
        return [Path(root, *tail) for root in roots if root for tail in tails]
    names = [
        "google-chrome",
        "google-chrome-stable",
        "chromium",
        "chromium-browser",
        "chrome",
        "microsoft-edge",
        "microsoft-edge-stable",
    ]
    out = [Path(found) for name in names if (found := shutil.which(name))]
    out += [Path("/snap/bin/chromium"), Path("/usr/bin/chromium"), Path("/opt/google/chrome/chrome")]
    return out


def find_chrome() -> Path:
    """Path of the installed Chrome or Chromium executable; raise ``FileNotFoundError`` if none.

    ``STAGEKIT_CHROME`` (a path) takes precedence over the usual install locations of Chrome,
    Chromium, Edge and Brave on macOS, Linux and Windows.

    Examples
    --------
    >>> find_chrome()  # doctest: +SKIP
    PosixPath('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
    """
    override = os.environ.get(CHROME_ENV)
    if override:
        path = Path(override).expanduser()
        if path.is_file():
            return path
        raise FileNotFoundError(f"{CHROME_ENV}={override!r} is not a file; point it at the Chrome executable")
    candidates = _candidates()
    for path in candidates:
        if path.is_file() and os.access(path, os.X_OK):
            return path
    shown = "\n  ".join(str(p) for p in candidates) or "(none on PATH)"
    raise FileNotFoundError(
        f"no Chrome, Chromium or Edge found; install one or set {CHROME_ENV} to its executable. Looked in:\n  {shown}"
    )


def chrome_available() -> bool:
    """Whether :func:`find_chrome` finds a browser."""
    try:
        find_chrome()
    except FileNotFoundError:
        return False
    return True


class CDPError(RuntimeError):
    """A DevTools protocol command failed."""


class Browser:
    """A headless Chrome driven over the DevTools protocol; terminated by :meth:`close` (or ``with``).

    Parameters
    ----------
    executable : path, optional
        Chrome executable (default: :func:`find_chrome`).
    timeout : float, optional
        Seconds to wait for Chrome to start and for each protocol answer.
    gl : bool, optional
        Ask for software WebGL (SwiftShader); Chrome is restarted without it when it fails to start.

    Examples
    --------
    >>> with Browser() as browser:  # doctest: +SKIP
    ...     tab = browser.tab()
    ...     tab.goto("file:///path/talk.html?shot=1#/1/0")
    """

    def __init__(self, executable: str | Path | None = None, timeout: float = DEFAULT_TIMEOUT, gl: bool = True):
        try:
            import websockets.sync.client  # noqa: F401
        except ImportError:
            raise ImportError(
                "the headless tools (check, shot, sheet) drive Chrome over its DevTools WebSocket and need the "
                'websockets package: python -m pip install "stagekit[live]"'
            ) from None
        self.executable = Path(executable) if executable is not None else find_chrome()
        self.timeout = float(timeout)
        self.profile = Path(tempfile.mkdtemp(prefix="stagekit-chrome-"))
        self.process: subprocess.Popen | None = None
        self.ws: Any = None
        self.gl = gl
        self._ids = itertools.count(1)
        self.events: list[dict] = []
        try:
            try:
                self._launch(_GL_FLAGS if gl else _FALLBACK_FLAGS)
            except RuntimeError:
                if not gl:
                    raise
                self._terminate()
                self.gl = False
                self._launch(_FALLBACK_FLAGS)
        except BaseException:
            self.close()
            raise

    def _launch(self, extra: tuple[str, ...]) -> None:
        from websockets.sync.client import connect

        port_file = self.profile / "DevToolsActivePort"
        with contextlib.suppress(FileNotFoundError):
            port_file.unlink()
        args = [
            str(self.executable),
            "--headless=new",
            "--remote-debugging-port=0",
            f"--user-data-dir={self.profile}",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-extensions",
            "--disable-background-networking",
            "--disable-component-update",
            "--disable-default-apps",
            "--disable-sync",
            "--disable-features=Translate,MediaRouter,OptimizationHints",
            "--mute-audio",
            "--hide-scrollbars",
            "--allow-file-access-from-files",
            *extra,
        ]
        if sys.platform.startswith("linux"):
            args.append("--disable-dev-shm-usage")
            if hasattr(os, "geteuid") and os.geteuid() == 0:
                args.append("--no-sandbox")
        args.append("about:blank")
        log = open(self.profile / "chrome.log", "wb")  # noqa: SIM115 - closed in _terminate
        self._log = log
        self.process = subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=log, stderr=log)
        deadline = time.monotonic() + self.timeout
        endpoint = None
        while time.monotonic() < deadline:
            if self.process.poll() is not None:
                break
            if port_file.is_file():
                lines = port_file.read_text(encoding="utf-8").split()
                if len(lines) >= 2:
                    endpoint = f"ws://127.0.0.1:{lines[0]}{lines[1]}"
                    break
            time.sleep(0.02)
        if endpoint is None:
            raise RuntimeError(f"Chrome did not start ({self.executable}); its log:\n{self.log_tail()}")
        stack = contextlib.ExitStack()
        self.ws = stack.enter_context(
            connect(endpoint, max_size=None, max_queue=None, compression=None, proxy=None, open_timeout=self.timeout)
        )
        self._stack = stack

    def log_tail(self, lines: int = 20) -> str:
        """The last lines Chrome wrote to its log."""
        path = self.profile / "chrome.log"
        try:
            text = path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            return "(no log)"
        return "\n".join(text.strip().splitlines()[-lines:]) or "(empty log)"

    # -- protocol ---------------------------------------------------------------------------------

    def call(self, method: str, params: dict | None = None, session: str | None = None, timeout: float | None = None):
        """Send one DevTools command and return its result (events received meanwhile are kept)."""
        if self.ws is None:
            raise CDPError("the browser is closed")
        key = next(self._ids)
        message: dict[str, Any] = {"id": key, "method": method, "params": params or {}}
        if session is not None:
            message["sessionId"] = session
        self.ws.send(json.dumps(message))
        deadline = time.monotonic() + (self.timeout if timeout is None else timeout)
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError(f"Chrome did not answer {method} within {self.timeout:g} s")
            data = json.loads(self.ws.recv(timeout=remaining))
            if data.get("id") == key:
                if "error" in data:
                    raise CDPError(f"{method}: {data['error'].get('message', data['error'])}")
                return data.get("result", {})
            if "method" in data:
                self.events.append(data)
                del self.events[:-500]

    def tab(self) -> Tab:
        """Open a new tab (an attached page target)."""
        target = self.call("Target.createTarget", {"url": "about:blank"})["targetId"]
        session = self.call("Target.attachToTarget", {"targetId": target, "flatten": True})["sessionId"]
        return Tab(self, target, session)

    # -- closing ----------------------------------------------------------------------------------

    def _terminate(self) -> None:
        if self.ws is not None:
            with contextlib.suppress(Exception):
                self.ws.send(json.dumps({"id": next(self._ids), "method": "Browser.close", "params": {}}))
            with contextlib.suppress(Exception):
                self._stack.close()
            self.ws = None
        if self.process is not None:
            with contextlib.suppress(Exception):
                self.process.wait(timeout=5)
            if self.process.poll() is None:
                self.process.terminate()
                try:
                    self.process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    self.process.kill()
                    self.process.wait(timeout=5)
            self.process = None
        log = getattr(self, "_log", None)
        if log is not None:
            log.close()
            self._log = None

    def close(self) -> None:
        """Terminate Chrome and remove its temporary profile (idempotent)."""
        self._terminate()
        shutil.rmtree(self.profile, ignore_errors=True)

    def __enter__(self) -> Browser:
        return self

    def __exit__(self, *exc: Any) -> None:
        self.close()

    def __del__(self) -> None:  # last resort: never leave a Chrome behind
        with contextlib.suppress(Exception):
            self.close()


class Tab:
    """One page of a :class:`Browser`.

    Parameters
    ----------
    browser : Browser
        The browser.
    target, session : str
        DevTools target and session ids.
    """

    def __init__(self, browser: Browser, target: str, session: str) -> None:
        self.browser = browser
        self.target = target
        self.session = session
        self._tokens = itertools.count(1)
        self.call("Page.enable")
        self.call("Runtime.enable")

    def call(self, method: str, params: dict | None = None, timeout: float | None = None) -> dict:
        """A DevTools command on this tab."""
        return self.browser.call(method, params, session=self.session, timeout=timeout)

    def evaluate(self, expression: str, timeout: float | None = None) -> Any:
        """Evaluate a JavaScript expression in the page and return its JSON value."""
        result = self.call(
            "Runtime.evaluate", {"expression": expression, "returnByValue": True, "awaitPromise": True}, timeout
        )
        if "exceptionDetails" in result:
            details = result["exceptionDetails"]
            text = details.get("exception", {}).get("description") or details.get("text")
            raise CDPError(f"page script failed: {text}")
        return result.get("result", {}).get("value")

    def viewport(self, width: int, height: int, scale: float = 1.0) -> None:
        """Set the window to ``width`` x ``height`` CSS px with ``scale`` device pixels per px."""
        self.call(
            "Emulation.setDeviceMetricsOverride",
            {"width": int(width), "height": int(height), "deviceScaleFactor": float(scale), "mobile": False},
        )

    def goto(self, url: str) -> None:
        """Navigate and wait for the new document to exist (not for the slide to be ready)."""
        result = self.call("Page.navigate", {"url": url})
        if result.get("errorText"):
            raise RuntimeError(f"Chrome could not open {url}: {result['errorText']}")

    def mode_url(self, url: str, mode: str, slide: int | str | None = None, step: int | None = None) -> tuple[str, str]:
        """``url`` with ``?<mode>=1`` (``shot``, ``print``, ``capture``), a fresh token (so every load is a full
        page load) and, when ``slide`` is given, ``#/slide/step``."""
        token = f"{os.getpid()}-{next(self._tokens)}"
        parts = urllib.parse.urlsplit(url)
        query = urllib.parse.parse_qsl(parts.query, keep_blank_values=True)
        query = [(k, v) for k, v in query if k not in (mode, "_sk")] + [(mode, "1"), ("_sk", token)]
        fragment = ""
        if slide is not None:
            fragment = f"/{urllib.parse.quote(str(slide), safe='')}/{0 if step is None else step}"
        full = urllib.parse.urlunsplit(
            (parts.scheme, parts.netloc, parts.path or "/", urllib.parse.urlencode(query), fragment)
        )
        return full, token

    def shot_url(self, url: str, slide: int | str, step: int) -> tuple[str, str]:
        """``url`` with ``?shot=1``, a fresh token (so every shot is a full page load) and ``#/slide/step``."""
        return self.mode_url(url, "shot", slide, step)

    def wait(self, expression: str, timeout: float | None, what: str) -> None:
        """Poll a JavaScript expression until it is true; ``TimeoutError`` naming ``what`` (with the page text)."""
        timeout = self.browser.timeout if timeout is None else timeout
        deadline = time.monotonic() + timeout
        while not self.evaluate(expression):
            if time.monotonic() > deadline:
                text = self.evaluate(
                    "(document.getElementById('stagekit-app')||document.body||{innerText:''}).innerText.slice(0, 400)"
                )
                raise TimeoutError(f"{what} after {timeout:g} s; page text: {text!r}")
            time.sleep(0.03)

    def load(self, url: str, slide: int | str, step: int, timeout: float | None = None) -> dict:
        """Open ``slide``/``step`` of a stagekit page in shot mode, wait until ready, return the report."""
        full, token = self.shot_url(url, slide, step)
        self.goto(full)
        ready = f"location.search.includes('_sk={token}') && window.__stagekit_ready === true"
        timeout = self.browser.timeout if timeout is None else timeout
        what = f"slide {slide} step {step} of {url} was not ready (window.__stagekit_ready never became true)"
        self.wait(ready, timeout, what)
        raw = self.evaluate("(document.getElementById('stagekit-report') || {}).textContent || null")
        if raw is None:
            raise RuntimeError(f"slide {slide} step {step}: the page is ready but has no #stagekit-report")
        return json.loads(raw)

    def load_presenter(self, url: str, slide: int | str, step: int, timeout: float | None = None) -> dict:
        """Open the presenter view (``?notes=1``) of a page at ``slide``/``step`` in shot mode and wait until
        both of its pictures are drawn; return ``{"presenter": True, "slide", "step", "counters"}``."""
        parts = urllib.parse.urlsplit(url)
        query = [(k, v) for k, v in urllib.parse.parse_qsl(parts.query, keep_blank_values=True) if k != "notes"]
        base = urllib.parse.urlunsplit((*parts[:3], urllib.parse.urlencode([*query, ("notes", "1")]), parts.fragment))
        full, token = self.shot_url(base, slide, step)
        self.goto(full)
        ready = f"location.search.includes('_sk={token}') && window.__stagekit_ready === true"
        timeout = self.browser.timeout if timeout is None else timeout
        what = f"the presenter view at slide {slide} step {step} of {url} was not ready (its pictures were not drawn)"
        self.wait(ready, timeout, what)
        counters = self.evaluate("[...document.querySelectorAll('.sk-presenter-count')].map((e) => e.textContent)")
        return {"presenter": True, "slide": slide, "step": step, "counters": counters}

    def capture(
        self, width: int, height: int, format: str = "png", quality: int | None = None, fast: bool = False
    ) -> bytes:
        """The top-left ``width`` x ``height`` CSS px as image bytes (``png``, ``jpeg`` or ``webp``) at the
        viewport's device scale; ``fast`` asks Chrome for its fastest encoder settings (video frames)."""
        params: dict[str, Any] = {
            "format": format,
            "clip": {"x": 0, "y": 0, "width": int(width), "height": int(height), "scale": 1},
            "captureBeyondViewport": False,
            "fromSurface": True,
        }
        if quality is not None and format != "png":
            params["quality"] = int(quality)
        if fast:
            params["optimizeForSpeed"] = True
        return base64.b64decode(self.call("Page.captureScreenshot", params)["data"])

    def screenshot(self, path: str | Path, width: int, height: int) -> Path:
        """Write a PNG of the top-left ``width`` x ``height`` CSS px (at the viewport's device scale)."""
        path = Path(path)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(self.capture(width, height))
        return path

    def print_pdf(self, width: int, height: int, ranges: str = "", timeout: float | None = None) -> bytes:
        """``Page.printToPDF`` on paper of ``width`` x ``height`` CSS px, no margins, backgrounds printed."""
        params = {
            "printBackground": True,
            "preferCSSPageSize": True,
            "paperWidth": width / 96,
            "paperHeight": height / 96,
            "marginTop": 0,
            "marginBottom": 0,
            "marginLeft": 0,
            "marginRight": 0,
            "scale": 1,
            "pageRanges": ranges,
        }
        return base64.b64decode(self.call("Page.printToPDF", params, timeout=timeout)["data"])

    def webgl(self) -> bool:
        """Whether this page can create a WebGL context."""
        return bool(self.evaluate("!!document.createElement('canvas').getContext('webgl2')"))

    def webgl_renderer(self) -> str | None:
        """The WebGL renderer of this page (unmasked when the browser says it), or None without WebGL."""
        return self.evaluate(
            "(() => { const gl = document.createElement('canvas').getContext('webgl2'); if (!gl) return null;"
            " const info = gl.getExtension('WEBGL_debug_renderer_info');"
            " return String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)); })()"
        )


def software_renderer(renderer: str | None) -> bool:
    """Whether a WebGL renderer name is a software one (SwiftShader, llvmpipe, ...): frame times are CPU times.

    Examples
    --------
    >>> software_renderer("ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)")
    True
    >>> software_renderer("ANGLE (Apple, ANGLE Metal Renderer: Apple M4 Pro, Unspecified Version)")
    False
    """
    return bool(renderer) and re.search(r"swiftshader|llvmpipe|softpipe|software", renderer, re.IGNORECASE) is not None


# ----------------------------------------------------------------------------------------------
# sources
# ----------------------------------------------------------------------------------------------


class Source:
    """A page Chrome can open, and what is known about its document.

    Attributes
    ----------
    url : str
        ``file://`` or ``http://`` URL of the page.
    data : dict
        The document (buffers may be descriptors only).
    live : bool
        Served by a live server.
    """

    def __init__(self, url: str, data: dict, live: bool = False) -> None:
        self.url = url
        self.data = data
        self.live = live

    @property
    def size(self) -> tuple[int, int]:
        """Logical canvas size of the document."""
        width, height = self.data["size"]
        return int(width), int(height)

    @property
    def steps(self) -> list[int]:
        """The last position of each slide: its number of stops after stop 0 (``last_stop``)."""
        from ..document import last_stop

        return [last_stop(slide) for slide in self.data["slides"]]

    def positions(self) -> list[tuple[int, int]]:
        """Every ``(slide, position)``: 1-based slide, position ``0..N`` (stops completed)."""
        return [(i, k) for i, count in enumerate(self.steps, start=1) for k in range(count + 1)]

    def check_position(self, slide: int | str, step: int) -> int:
        """The 1-based index of ``slide`` (index or name); raise ``ValueError`` when it or the position ``step``
        (stops completed, ``0..N``) is out of range."""
        names = [s["name"] for s in self.data["slides"]]
        if isinstance(slide, str) and not slide.isdigit():
            if slide not in names:
                raise ValueError(f"no slide named {slide!r}; slides: {', '.join(names)}")
            index = names.index(slide) + 1
        else:
            index = int(slide)
            if not 1 <= index <= len(names):
                raise ValueError(f"slide must be 1..{len(names)} (or a slide name); got {slide!r}")
        count = self.steps[index - 1]
        if isinstance(step, bool) or not isinstance(step, int) or not 0 <= step <= count:
            raise ValueError(
                f"slide {index} has positions 0..{count} (stops completed): step must be 0..{count}; got {step!r}"
            )
        return index


class _QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002 - signature of the base class
        pass


@contextlib.contextmanager
def _serve_folder(folder: Path) -> Iterator[str]:
    handler = functools.partial(_QuietHandler, directory=str(folder))
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    thread = threading.Thread(target=server.serve_forever, name="stagekit-folder", daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_address[1]}/index.html"
    finally:
        server.shutdown()
        server.server_close()


def _fetch(url: str) -> bytes:
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open(url, timeout=DEFAULT_TIMEOUT) as response:
        return response.read()


@contextlib.contextmanager
def open_source(source: Any, *, bake: Mapping | None = None, object: str | None = None) -> Iterator[Source]:
    """Make ``source`` openable by Chrome for the duration of the ``with`` block.

    Parameters
    ----------
    source : Deck or App or Document or path or str
        See the module docstring.
    bake : dict, optional
        Param name -> samples for ``$live`` values (default: the deck's own ``bake``). Without
        either, a deck with live values is served live by an in-process
        :class:`~stagekit.server.app.LiveServer`.
    object : str, optional
        Name of the deck in a script.

    Yields
    ------
    Source
    """
    from ..document import Deck
    from ..document import Document
    from .html import read_page_document
    from .html import save_html

    if isinstance(source, (str, Path)) and str(source).startswith(("http://", "https://")):
        url = str(source)
        body = _fetch(url).decode("utf-8", errors="replace")
        data = read_page_document(body)
        live = data is None
        if data is None:
            data = json.loads(_fetch(urllib.parse.urljoin(url, "/document")))
        yield Source(url, data, live=live)
        return
    if isinstance(source, (str, Path)):
        path = Path(source)
        if path.is_dir():
            index = path / "index.html"
            if not index.is_file():
                raise FileNotFoundError(f"{str(path)!r} is a folder without index.html (not a folder export)")
            data = read_page_document(index)
            if data is None:
                raise ValueError(f"{index} embeds no stagekit document")
            with _serve_folder(path.resolve()) as url:
                yield Source(url, data)
            return
        if not path.is_file():
            raise FileNotFoundError(f"no file {str(path)!r}")
        suffix = path.suffix.lower()
        if suffix in (".html", ".htm"):
            data = read_page_document(path)
            if data is None:
                raise ValueError(f"{path} embeds no stagekit document (a live page? give its http:// URL)")
            yield Source(path.resolve().as_uri(), data)
            return
        if suffix == ".py":
            from ..server.script import load_script

            source = load_script(path, object)
        elif suffix == ".json":
            source = Deck.from_json(path)
        else:
            raise ValueError(
                f"cannot open {path.name!r}: give a deck script .py, a document .json, a page .html or a folder"
            )
    if isinstance(source, Deck):
        source = source.document()
    if not isinstance(source, Document):
        raise TypeError(
            f"cannot open a {type(source).__name__}: give a Deck, an App, a Document, a .py/.json/.html path, "
            "a folder export or an http(s) URL"
        )
    if source.live and bake is None and source.bake is None:  # no bake given and none on the deck: live
        from ..server.app import LiveServer

        server = LiveServer(source, reload=False).start(quiet=True)
        try:
            yield Source(server.url, source.data, live=True)
        finally:
            server.stop()
        return
    folder = Path(tempfile.mkdtemp(prefix="stagekit-page-"))
    try:
        page = save_html(source, folder / "index.html", bake=bake, quiet=True)
        data = read_page_document(page)
        assert data is not None
        yield Source(page.as_uri(), data)
    finally:
        shutil.rmtree(folder, ignore_errors=True)


# ----------------------------------------------------------------------------------------------
# shots, reports, sheets
# ----------------------------------------------------------------------------------------------


def _out_path(path: str | Path) -> Path:
    path = Path(path)
    if path.suffix.lower() != ".png":
        raise ValueError(f"screenshots are PNG files; got {str(path)!r}")
    return path


def shot(
    source: Any,
    slide: int | str = 1,
    step: int = 0,
    out: str | Path = "shot.png",
    scale: float = 1.0,
    *,
    bake: Mapping | None = None,
    object: str | None = None,
    timeout: float = DEFAULT_TIMEOUT,
    presenter: bool = False,
) -> dict:
    """Screenshot one slide and position at the document's logical size (or the presenter view there).

    Parameters
    ----------
    source : Deck or App or path or str
        What to shoot (see the module docstring).
    slide : int or str, optional
        1-based slide index or slide name.
    step : int, optional
        The position: stops completed (0 = before the first click step; equal to the steps
        applied when every step is a click step).
    out : path, optional
        The PNG to write.
    scale : float, optional
        Device pixels per logical px (2 doubles the resolution).
    bake : dict, optional
        Param name -> samples for ``$live`` values.
    object : str, optional
        Name of the deck in a script.
    timeout : float, optional
        Seconds to wait for Chrome and for the slide to be ready.
    presenter : bool, optional
        Picture the presenter view (``?notes=1``) at that position instead, at the same size: the
        pictures of the current and the next state, the notes, the counters (the clocks read 0).

    Returns
    -------
    dict
        The ``stagekit-report`` of that slide and position; with ``presenter``,
        ``{"presenter": True, "slide", "step", "counters"}``.

    Examples
    --------
    >>> from stagekit import Deck, Text
    >>> deck = Deck("Talk")
    >>> _ = deck.slide("Hello").add(Text("World"))
    >>> shot(deck, 1, 0, "hello.png")["overflow"]  # doctest: +SKIP
    []
    """
    out = _out_path(out)
    with open_source(source, bake=bake, object=object) as page, Browser(timeout=timeout) as browser:
        index = page.check_position(slide, step)
        tab = browser.tab()
        width, height = page.size
        tab.viewport(width, height, scale)
        result = tab.load_presenter(page.url, index, step) if presenter else tab.load(page.url, index, step)
        tab.screenshot(out, width, height)
        return result


def shots(
    source: Any,
    out_dir: str | Path,
    scale: float = 1.0,
    *,
    bake: Mapping | None = None,
    object: str | None = None,
    timeout: float = DEFAULT_TIMEOUT,
) -> list[dict]:
    """Screenshot every slide and position (stops completed) with one browser.

    Parameters
    ----------
    source : Deck or App or path or str
        What to shoot.
    out_dir : path
        Folder receiving ``slide-<ii>-step-<kk>.png``.
    scale : float, optional
        Device pixels per logical px.
    bake, object, timeout : optional
        See :func:`shot`.

    Returns
    -------
    list of dict
        ``{"slide", "step", "image", "report"}`` per slide and position (``step``), in order.
    """
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    results = []
    with open_source(source, bake=bake, object=object) as page, Browser(timeout=timeout) as browser:
        tab = browser.tab()
        width, height = page.size
        tab.viewport(width, height, scale)
        for index, step in page.positions():
            result = tab.load(page.url, index, step)
            image = tab.screenshot(out_dir / f"slide-{index:02d}-step-{step:02d}.png", width, height)
            results.append({"slide": index, "step": step, "image": image, "report": result})
    return results


def report(
    source: Any,
    slide: int | str | None = None,
    step: int | None = None,
    *,
    bake: Mapping | None = None,
    object: str | None = None,
    timeout: float = DEFAULT_TIMEOUT,
) -> list[dict]:
    """The parsed shot-mode reports of every slide and position (or of one slide, or one slide and position).

    Parameters
    ----------
    source : Deck or App or path or str
        What to check.
    slide : int or str, optional
        Only this slide.
    step : int, optional
        Only this position, stops completed (needs ``slide``).
    bake, object, timeout : optional
        See :func:`shot`.

    Returns
    -------
    list of dict
        One ``stagekit-report`` per slide and position (keys ``slide``, ``step``, ``ready_ms``,
        ``frame_ms``, ``overflow``, ``errors``).
    """
    if step is not None and slide is None:
        raise ValueError("report(step=...) needs slide=...")
    with open_source(source, bake=bake, object=object) as page:
        return _reports(page, slide, step, timeout)


def _reports(page: Source, slide: int | str | None, step: int | None, timeout: float) -> list[dict]:
    if slide is None:
        positions = page.positions()
    else:
        index = page.check_position(slide, step or 0)
        steps = [step] if step is not None else range(page.steps[index - 1] + 1)
        positions = [(index, k) for k in steps]
    out = []
    with Browser(timeout=timeout) as browser:
        tab = browser.tab()
        width, height = page.size
        tab.viewport(width, height, 1.0)
        for index, k in positions:
            out.append(tab.load(page.url, index, k))
    return out


_SHEET_GAP = 16
_SHEET_LABEL = 28


def sheet(
    source: Any,
    out: str | Path,
    *,
    columns: int = 4,
    width: int = 400,
    scale: float = 1.0,
    bake: Mapping | None = None,
    object: str | None = None,
    timeout: float = DEFAULT_TIMEOUT,
) -> Path:
    """A contact sheet PNG of every slide and position, labelled ``<slide>.<position>`` and the slide title.

    The thumbnails are screenshots; the sheet is an HTML grid of them, screenshotted (no imaging
    library needed).

    Parameters
    ----------
    source : Deck or App or path or str
        What to shoot.
    out : path
        The PNG to write.
    columns : int, optional
        Thumbnails per row.
    width : int, optional
        Thumbnail width in px.
    scale : float, optional
        Device pixels per px of the sheet.
    bake, object, timeout : optional
        See :func:`shot`.

    Returns
    -------
    Path
    """
    out = _out_path(out)
    if columns < 1 or width < 16:
        raise ValueError(f"sheet needs columns >= 1 and width >= 16; got columns={columns}, width={width}")
    work = Path(tempfile.mkdtemp(prefix="stagekit-sheet-"))
    try:
        with open_source(source, bake=bake, object=object) as page, Browser(timeout=timeout) as browser:
            tab = browser.tab()
            w, h = page.size
            thumb_h = round(width * h / w)
            tab.viewport(w, h, width * scale / w)
            cells = []
            for index, step in page.positions():
                tab.load(page.url, index, step)
                image = tab.screenshot(work / f"{index:02d}-{step:02d}.png", w, h)
                title = page.data["slides"][index - 1]["title"]
                cells.append((f"{index}.{step}", title, image))
            rows = -(-len(cells) // columns)
            sheet_w = _SHEET_GAP + columns * (width + _SHEET_GAP)
            sheet_h = _SHEET_GAP + rows * (thumb_h + _SHEET_LABEL + _SHEET_GAP)
            figures = "".join(
                f'<figure><img src="{html.escape(image.name)}" width="{width}" height="{thumb_h}" alt="">'
                f"<figcaption><b>{html.escape(label)}</b> {html.escape(title)}</figcaption></figure>"
                for label, title, image in cells
            )
            grid = (
                "<!DOCTYPE html><html><head><meta charset='utf-8'><style>"
                "html,body{margin:0;background:#fff;color:#111;"
                "font:14px system-ui,-apple-system,'Segoe UI',Roboto,Arial,sans-serif}"
                f"main{{display:grid;grid-template-columns:repeat({columns},{width}px);gap:{_SHEET_GAP}px;"
                f"padding:{_SHEET_GAP}px}}figure{{margin:0}}"
                "img{display:block;outline:1px solid #d4d4d4}"
                f"figcaption{{height:{_SHEET_LABEL}px;line-height:{_SHEET_LABEL}px;white-space:nowrap;"
                "overflow:hidden;text-overflow:ellipsis}"
                f"</style></head><body><main>{figures}</main></body></html>"
            )
            page_path = work / "sheet.html"
            page_path.write_text(grid, encoding="utf-8")
            tab.viewport(sheet_w, sheet_h, scale)
            tab.goto(page_path.as_uri())
            deadline = time.monotonic() + timeout
            done = "document.readyState === 'complete' && [...document.images].every(i => i.complete)"
            while not tab.evaluate(done):
                if time.monotonic() > deadline:
                    raise TimeoutError("the contact sheet did not finish loading its images")
                time.sleep(0.03)
            tab.screenshot(out, sheet_w, sheet_h)
    finally:
        shutil.rmtree(work, ignore_errors=True)
    return out
