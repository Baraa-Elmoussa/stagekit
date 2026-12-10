"""``check``: static and headless checks of a deck, as a list of problems (WP6).

Static checks: the script runs and builds a document; the schema and cross references
(:func:`stagekit.validate_document`); live values a static export would have to bake; payload size
in total and per slide; the size of every ``$track`` (baked grids included); sidecar buffer files
of a folder export; elements that enter while their own opacity is 0 (``invisible-enter``).
Headless checks (unless ``browser=False``): every slide and step is opened in shot mode and its
report read (overflow, console errors, ``frame_ms``, ``ready_ms``). Under a software WebGL renderer
(SwiftShader, as headless Chrome uses) frame times are CPU times: ``frame-time`` is reported only
when ``max_frame_ms`` is given explicitly.

Each problem is ``{"level": "error" | "warn", "slide": int | None, "step": int | None,
"element": str | None, "kind": str, "message": str}`` (``slide`` is 1-based). Thresholds produce
warnings; errors are things that are broken.
"""

from __future__ import annotations

import json
import math
import re
from collections.abc import Mapping
from pathlib import Path
from typing import Any

__all__ = ["THRESHOLDS", "problem", "check", "static_problems", "report_problems", "has_errors"]

THRESHOLDS: dict[str, float] = {
    "max_total_mb": 50.0,
    "max_slide_mb": 20.0,
    "max_track_mb": 10.0,
    "max_bake_samples": 1000,
    "max_frame_ms": 16.7,
    "max_ready_ms": 3000.0,
}
"""Default warning thresholds: payload (MB, base64 as in a single-file page), one ``$track`` (MB),
samples of a bake grid, median redraw time and time to ready (ms)."""

_ITEMSIZE = {"int8": 1, "uint8": 1, "int16": 2, "uint16": 2, "int32": 4, "uint32": 4, "float32": 4}
_MB = 1024**2


def problem(
    level: str,
    kind: str,
    message: str,
    slide: int | None = None,
    step: int | None = None,
    element: str | None = None,
) -> dict:
    """One problem in the ``check`` format.

    Examples
    --------
    >>> problem("warn", "overflow-y", "too tall", slide=2, step=0, element="eq")
    {'level': 'warn', 'slide': 2, 'step': 0, 'element': 'eq', 'kind': 'overflow-y', 'message': 'too tall'}
    """
    if level not in ("error", "warn"):
        raise ValueError(f"level must be 'error' or 'warn'; got {level!r}")
    return {"level": level, "slide": slide, "step": step, "element": element, "kind": kind, "message": message}


def has_errors(problems: list[dict]) -> bool:
    """Whether any problem has level ``error``."""
    return any(p["level"] == "error" for p in problems)


def _slide_of(text: str) -> int | None:
    match = re.search(r"slides\[(\d+)\]", text)
    return int(match.group(1)) + 1 if match else None


def _validation_problems(lines: list[str], kind: str) -> list[dict]:
    return [problem("error", kind, line, slide=_slide_of(line)) for line in lines]


# ----------------------------------------------------------------------------------------------
# static checks
# ----------------------------------------------------------------------------------------------


def _b64(nbytes: int) -> int:
    return 4 * math.ceil(nbytes / 3)


def _buffer_bytes(entry: dict) -> int:
    count = 1
    for n in entry.get("shape", []):
        count *= int(n)
    return count * _ITEMSIZE.get(entry.get("dtype"), 1)


def _refs(value: Any, found: set[str]) -> None:
    if isinstance(value, dict):
        if len(value) == 1 and isinstance(value.get("$ref"), str):
            found.add(value["$ref"])
            return
        for item in value.values():
            _refs(item, found)
    elif isinstance(value, list):
        for item in value:
            _refs(item, found)


def _tracks(value: Any, out: list[dict]) -> None:
    if isinstance(value, dict):
        if len(value) == 1 and isinstance(value.get("$track"), dict):
            out.append(value["$track"])
        for item in value.values():
            _tracks(item, out)
    elif isinstance(value, list):
        for item in value:
            _tracks(item, out)


def _nodes(node: dict) -> list[dict]:
    out = [node]
    for child in node.get("children", []):
        out += _nodes(child)
    return out


def _invisible_enters(slide: dict, index: int) -> list[dict]:
    """Elements that an enter shows while their own opacity is 0, with no later step raising it before they leave."""
    from ..document import slide_stops

    nodes = {node["name"]: node for node in _nodes(slide["root"])}
    steps = slide["steps"]
    stop_of = {i: p for p, stop in enumerate(slide_stops(slide)) for i in stop}
    out = []
    for k, step in enumerate(steps):
        for effect in step.get("effects", []):
            name = effect["element"]
            if effect["kind"] != "enter" or name not in nodes:
                continue
            opacity = nodes[name]["props"].get("opacity", 1.0)
            for earlier in steps[: k + 1]:
                opacity = earlier["set"].get(f"{name}.opacity", opacity)
            values = [opacity]
            for later in steps[k + 1 :]:
                if any(e["element"] == name and e["kind"] == "exit" for e in later.get("effects", [])):
                    break
                values.append(later["set"].get(f"{name}.opacity", values[-1]))
            if all(isinstance(v, (int, float)) and not isinstance(v, bool) and v <= 0 for v in values):
                text = (
                    f"{name!r} enters ({effect['effect']}, step {k + 1}) while its own opacity is 0, and no later "
                    "step raises it: it never shows. An element whose first effect is an enter is hidden before it "
                    "by itself: remove opacity=0, or set its opacity in a step"
                )
                out.append(problem("warn", "invisible-enter", text, slide=index, step=stop_of.get(k, 0), element=name))
    return out


def static_problems(
    data: dict,
    *,
    base: Path | None = None,
    bake: Mapping | None = None,
    live: dict | None = None,
    thresholds: Mapping[str, float] | None = None,
) -> list[dict]:
    """Checks of a built document that need no browser.

    Parameters
    ----------
    data : dict
        The document (buffers with ``data``, ``url`` or descriptors only).
    base : path, optional
        Folder of the page, to check ``url`` buffer files.
    bake : dict, optional
        The bake grid used (param -> samples), to check its size.
    live : dict, optional
        ``$live`` id -> binding of the document, reported as needing a bake for static pages.
    thresholds : dict, optional
        Overrides of :data:`THRESHOLDS`.

    Returns
    -------
    list of dict
    """
    from .._contract import check as check_schema
    from ..validate import document_schema
    from ..validate import validate_document

    limits = {**THRESHOLDS, **(thresholds or {})}
    problems: list[dict] = []
    schema = document_schema()
    lines = check_schema(schema, data, "document", schema["$defs"])
    if lines:
        return _validation_problems(lines, "schema")
    lines = validate_document(data)
    if lines:
        return _validation_problems(lines, "reference")
    buffers = data["buffers"]
    sizes = {key: _buffer_bytes(entry) for key, entry in buffers.items()}
    skeleton = {**data, "buffers": {k: {"dtype": e["dtype"], "shape": e["shape"]} for k, e in buffers.items()}}
    total = len(json.dumps(skeleton, separators=(",", ":"))) + sum(_b64(n) for n in sizes.values())
    if total > limits["max_total_mb"] * _MB:
        problems.append(
            problem(
                "warn",
                "payload",
                f"the document is {total / _MB:.1f} MB (limit {limits['max_total_mb']:g} MB): the page will be slow "
                "to open; bake fewer samples, simplify meshes or use a folder export",
            )
        )
    for index, slide in enumerate(data["slides"], start=1):
        problems += _invisible_enters(slide, index)
        found: set[str] = set()
        _refs(slide, found)
        size = len(json.dumps(slide, separators=(",", ":"))) + sum(_b64(sizes.get(k, 0)) for k in found)
        if size > limits["max_slide_mb"] * _MB:
            problems.append(
                problem(
                    "warn",
                    "payload",
                    f"slide {index} carries {size / _MB:.1f} MB (limit {limits['max_slide_mb']:g} MB)",
                    slide=index,
                )
            )
        for node in _nodes(slide["root"]):
            tracks: list[dict] = []
            _tracks(node["props"], tracks)
            for track in tracks:
                values = track["values"]
                if isinstance(values, dict) and "$ref" in values:
                    nbytes = sizes.get(values["$ref"], 0)
                    samples = (buffers.get(values["$ref"], {}).get("shape") or [0])[0]
                else:
                    nbytes = len(json.dumps(values, separators=(",", ":")))
                    found_refs: set[str] = set()
                    _refs(values, found_refs)
                    nbytes += sum(sizes.get(k, 0) for k in found_refs)
                    samples = len(values)
                if nbytes > limits["max_track_mb"] * _MB:
                    problems.append(
                        problem(
                            "warn",
                            "track-size",
                            f"a track over {track['param']!r} with {samples} samples holds {nbytes / _MB:.1f} MB "
                            f"(limit {limits['max_track_mb']:g} MB); bake fewer samples",
                            slide=index,
                            element=node["name"],
                        )
                    )
    if bake:
        grid = 1
        for value in bake.values():
            grid *= value if isinstance(value, int) else len(list(value))
        if grid > limits["max_bake_samples"]:
            problems.append(
                problem(
                    "warn",
                    "bake-grid",
                    f"the bake grid has {grid} samples (limit {limits['max_bake_samples']:g}); "
                    "every sample runs the function and is stored in the page",
                )
            )
    for key, entry in buffers.items():
        if "url" in entry and base is not None:
            file = base / entry["url"]
            if not file.is_file():
                problems.append(problem("error", "buffer-file", f"buffer {key}: missing file {entry['url']}"))
            elif file.stat().st_size != sizes[key]:
                problems.append(
                    problem(
                        "error",
                        "buffer-file",
                        f"buffer {key}: {entry['url']} has {file.stat().st_size} bytes, expected {sizes[key]}",
                    )
                )
    if live:
        from .html import live_summary

        problems.append(
            problem(
                "warn",
                "live",
                f"live values are computed by Python ({live_summary(live)}): a static page needs bake=... "
                "(save(path, bake=...), --bake NAME=N, or a default on the deck: Deck(..., bake=...))",
            )
        )
    return problems


# ----------------------------------------------------------------------------------------------
# headless checks
# ----------------------------------------------------------------------------------------------


def report_problems(
    reports: list[dict], thresholds: Mapping[str, float] | None = None, *, frame_time: bool = True
) -> list[dict]:
    """Problems found in shot-mode reports (overflow, console errors, frame and ready time).

    The same problem on several steps of a slide is reported once, at the first step. With
    ``frame_time=False`` (a software WebGL renderer and no explicit ``max_frame_ms``) frame times
    are not judged.

    Examples
    --------
    >>> r = {"slide": 1, "step": 0, "ready_ms": 10, "frame_ms": None, "overflow": [],
    ...      "errors": [{"level": "error", "message": "boom"}]}
    >>> [p["kind"] for p in report_problems([r, {**r, "step": 1}])]
    ['console']
    """
    limits = {**THRESHOLDS, **(thresholds or {})}
    problems: list[dict] = []
    seen: set[tuple] = set()

    def add(p: dict) -> None:
        key = (p["level"], p["kind"], p["slide"], p["element"], p["message"])
        if key not in seen:
            seen.add(key)
            problems.append(p)

    for r in reports:
        slide, step = r.get("slide"), r.get("step")
        for entry in r.get("overflow", []):
            box = [round(v) for v in entry.get("box", [])]
            content = [round(v) for v in entry.get("content", [])]
            if entry.get("kind") == "outside-canvas":
                text = f"box {box} lies (partly) outside the canvas"
            else:
                text = f"content {content[0] if content else '?'}x{content[1] if len(content) > 1 else '?'} px "
                text += f"does not fit its box {box[2] if len(box) > 2 else '?'}x{box[3] if len(box) > 3 else '?'} px"
            add(problem("warn", entry.get("kind", "overflow"), text, slide, step, entry.get("element") or None))
        for entry in r.get("errors", []):
            level = "error" if entry.get("level") == "error" else "warn"
            add(problem(level, "console", str(entry.get("message", "")), slide, step))
        frame = r.get("frame_ms")
        if frame_time and frame is not None and frame > limits["max_frame_ms"]:
            add(
                problem(
                    "warn",
                    "frame-time",
                    f"median redraw {frame:.1f} ms (limit {limits['max_frame_ms']:g} ms)",
                    slide,
                    step,
                )
            )
        ready = r.get("ready_ms")
        if ready is not None and ready > limits["max_ready_ms"]:
            text = f"ready after {ready:.0f} ms (limit {limits['max_ready_ms']:g} ms)"
            add(problem("warn", "ready-time", text, slide, step))
    return problems


def _browser_problems(
    page: Any, timeout: float, thresholds: Mapping[str, float], frame_limit: bool = False
) -> list[dict]:
    """Headless problems; ``frame_limit``: ``max_frame_ms`` was given explicitly (judged under any renderer)."""
    from .shot import Browser
    from .shot import software_renderer

    problems: list[dict] = []
    reports = []
    try:
        browser = Browser(timeout=timeout)
    except (FileNotFoundError, ImportError) as error:  # no Chrome, or no websockets to talk to it
        return [problem("warn", "browser", f"headless checks skipped: {error}")]
    except Exception as error:
        return [problem("error", "browser", f"Chrome failed to start: {error}")]
    with browser:
        tab = browser.tab()
        width, height = page.size
        tab.viewport(width, height, 1.0)
        has_viewer = any(node["type"] == "viewer" for slide in page.data["slides"] for node in _nodes(slide["root"]))
        if has_viewer and not tab.webgl():
            problems.append(problem("warn", "webgl", "headless Chrome has no WebGL here: viewers cannot draw"))
        # software WebGL (SwiftShader) draws on the CPU: its frame times say nothing about a graphics card
        frame_time = frame_limit or not software_renderer(tab.webgl_renderer())
        for index, step in page.positions():
            try:
                reports.append(tab.load(page.url, index, step, timeout=timeout))
            except TimeoutError as error:
                problems.append(problem("error", "timeout", str(error), index, step))
            except Exception as error:
                problems.append(problem("error", "browser", f"{type(error).__name__}: {error}", index, step))
    return problems + report_problems(reports, thresholds, frame_time=frame_time)


# ----------------------------------------------------------------------------------------------
# check
# ----------------------------------------------------------------------------------------------


def check(
    source: Any,
    *,
    browser: bool = True,
    bake: Mapping | None = None,
    object: str | None = None,
    timeout: float = 30.0,
    thresholds: Mapping[str, float] | None = None,
) -> list[dict]:
    """Check a deck: static problems and, unless ``browser=False``, headless reports of every slide and step.

    Parameters
    ----------
    source : Deck or App or path or str
        A deck, a deck script ``.py``, a document ``.json``, a page ``.html``, a folder export or a URL.
    browser : bool, optional
        Open every slide and step in headless Chrome (skipped with a warning when none is found).
    bake : dict, optional
        Param name -> samples: check the baked static page instead of a live server (default:
        the deck's own ``bake``).
    object : str, optional
        Name of the deck in a script.
    timeout : float, optional
        Seconds to wait for each slide to be ready.
    thresholds : dict, optional
        Overrides of :data:`THRESHOLDS`. Under a software WebGL renderer (SwiftShader, which
        headless Chrome uses on most machines) frame time is judged only when ``max_frame_ms`` is
        given here.

    Returns
    -------
    list of dict
        Problems ``{"level", "slide", "step", "element", "kind", "message"}``; any ``"error"``
        level means the deck is broken.

    Examples
    --------
    >>> from stagekit import Deck, Text
    >>> deck = Deck("Talk")
    >>> _ = deck.slide().add(Text("Hello"))
    >>> check(deck, browser=False)
    []
    """
    from ..document import Deck
    from ..document import Document
    from .html import read_page_document
    from .html import static_document
    from .shot import open_source

    limits = {**THRESHOLDS, **(thresholds or {})}
    base: Path | None = None
    live: dict | None = None
    target: Any = source
    if isinstance(source, (str, Path)) and not str(source).startswith(("http://", "https://")):
        path = Path(source)
        if not path.exists():
            return [problem("error", "source", f"no file or folder {str(path)!r}")]
        if path.is_dir():
            base = path
            index = path / "index.html"
            data = read_page_document(index) if index.is_file() else None
            if data is None:
                text = f"{str(path)!r} is not a folder export (no index.html with a document)"
                return [problem("error", "source", text)]
        elif path.suffix.lower() in (".html", ".htm"):
            base = path.parent
            data = read_page_document(path)
            if data is None:
                return [problem("error", "source", f"{path.name} embeds no stagekit document")]
        elif path.suffix.lower() == ".json":
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError) as error:
                return [problem("error", "source", f"cannot read {path.name}: {error}")]
        elif path.suffix.lower() == ".py":
            from ..server.script import load_script

            try:
                target = load_script(path, object)
            except Exception as error:
                from ..server.script import script_error

                return [problem("error", "script", script_error(error, path))]
            data = None
        else:
            text = f"cannot check {path.name!r}: give a .py, .json or .html file or a folder"
            return [problem("error", "source", text)]
    elif isinstance(source, (str, Path)):
        data = None  # a URL: headless checks only
    else:
        data = None
    if isinstance(target, Deck):
        try:
            target = target.document()
        except ValueError as error:
            lines = [line.strip() for line in str(error).splitlines()[1:]] or [str(error)]
            return _validation_problems(lines, "schema")
        except Exception as error:
            return [problem("error", "build", f"building the document failed: {type(error).__name__}: {error}")]
    if isinstance(target, Document):
        if bake is None:
            bake = target.bake  # the deck's own default grid
        if target.live and bake is not None:
            try:
                target = static_document(target, bake)
            except Exception as error:
                return [problem("error", "bake", f"baking failed: {type(error).__name__}: {error}")]
        elif target.live:
            live = target.live
        data = target.to_dict(buffers="url")
        problems = static_problems(data, bake=bake, live=live, thresholds=limits)
        problems = [p for p in problems if p["kind"] != "buffer-file"]
    elif data is not None:
        problems = static_problems(data, base=base, bake=bake, thresholds=limits)
    else:
        problems = []
    if live is not None:
        # say what the headless part did with the live values (it does nothing without a browser)
        for p in problems:
            if p["kind"] == "live":
                ran = browser and not has_errors(problems)
                p["message"] += "; the headless checks ran against a live server" if ran else "; no headless check ran"
    if has_errors(problems) or not browser:
        return problems
    try:
        with open_source(target, bake=None, object=object) as page:
            problems += _browser_problems(page, timeout, limits, frame_limit="max_frame_ms" in (thresholds or {}))
    except Exception as error:
        problems.append(problem("error", "browser", f"could not open the deck: {type(error).__name__}: {error}"))
    return problems
