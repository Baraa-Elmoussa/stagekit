"""Command line (WP6, WP14): ``python -m stagekit serve | build | check | shot | sheet | pdf | video | pptx |
api | schema``.

- ``serve deck.py`` live server with hot reload;
- ``build deck.py -o out.html [--bake rise=31] [--folder]`` static page;
- ``check deck.py`` JSON list of problems (schema, dangling names, overflow, console errors,
  payload size, frame time); exit code 1 when one is an error;
- ``shot deck.py --slide 3 --step 1 -o s.png``; ``sheet deck.py -o sheet.png``;
- ``pdf deck.py -o talk.pdf``, ``video deck.py -o talk.mp4``, ``pptx deck.py -o talk.pptx`` exports;
- ``api [Name] [--json]`` the public API; ``schema`` the document JSON Schema.

How the deck is found in a script: see :mod:`stagekit.server.script` (and ``docs/cli.md``).
"""

from __future__ import annotations

import argparse
import json
import sys
import traceback
from pathlib import Path
from typing import Any

__all__ = ["main", "build_parser", "parse_bake", "parse_params", "apply_params"]

RULE = """\
how the deck is found in a script:
  The script runs in a fresh namespace with __name__ == "__stagekit__" (so code under
  `if __name__ == "__main__":` does not run) and its folder first on sys.path. Calls to
  save(), serve() and show() made while it runs are skipped. The deck is the module-level
  object named by --object (a Deck or App, or a function with no arguments returning one),
  else the first module-level Deck or App, in order of assignment, else the app of the
  first show(...) call (so a script that only calls show(mesh) works with every command).
"""

_EXAMPLES = {
    "serve": "example:\n  python -m stagekit serve talk.py --port 8000",
    "build": "examples:\n  python -m stagekit build talk.py -o talk.html\n"
    "  python -m stagekit build arch.py -o arch.html --bake rise=31\n"
    "  python -m stagekit build talk.py -o talk --folder",
    "check": "example:\n  python -m stagekit check talk.py > problems.json || echo 'talk.py has errors'",
    "shot": "examples:\n  python -m stagekit shot talk.py --slide 3 --step 1 -o s3.png\n"
    "  python -m stagekit shot arch.py --param rise=2.0 -o highest.png\n"
    "  python -m stagekit shot talk.html --all -o shots/\n"
    "  python -m stagekit shot talk.py --slide 3 --step 1 --presenter -o presenter.png",
    "sheet": "example:\n  python -m stagekit sheet talk.py -o sheet.png --columns 5",
    "pdf": "examples:\n  python -m stagekit pdf talk.py -o talk.pdf\n"
    "  python -m stagekit pdf talk.py -o handout.pdf --steps last\n"
    "  python -m stagekit pdf arch.py --param rise=2.0 -o highest.pdf",
    "video": "examples:\n  python -m stagekit video talk.py -o talk.mp4\n"
    "  python -m stagekit video talk.py -o slide3.webm --slide 3 --hold 2\n"
    "  python -m stagekit video talk.py -o part.mp4 --from 2 --to 4.1 --fps 60 --scale 2\n"
    "  python -m stagekit video mechanism.py -o mechanism.gif --seconds 4 --scale 0.5\n"
    "  python -m stagekit video talk.py --frames frames/       # PNGs, no ffmpeg needed",
    "pptx": "examples:\n  python -m stagekit pptx talk.py -o talk.pptx\n"
    "  python -m stagekit pptx talk.py -o handout.pptx --steps last --scale 1",
    "api": "examples:\n  python -m stagekit api\n  python -m stagekit api Viewer\n  python -m stagekit api --json",
    "schema": "example:\n  python -m stagekit schema -o document.schema.json",
}

SOURCES = (
    "a deck script .py, a document .json, a static page .html, a folder export, "
    "or an http(s):// URL (shot, sheet, check and the exports)"
)

POSITION = "a slide (3 or its name) or a slide and position (3.1: slide 3 after its first stop)"


class _Formatter(argparse.RawDescriptionHelpFormatter):
    pass


def _bake_value(text: str) -> Any:
    """One value of ``--bake NAME=v1,v2``: a number, ``true`` / ``false`` (Toggle), else a Select option."""
    text = text.strip()
    if text.lower() in ("true", "false"):
        return text.lower() == "true"
    try:
        return float(text)
    except ValueError:
        return text


def parse_bake(items: list[str] | None) -> dict | None:
    """``["rise=31", "n=1,2,4"]`` -> ``{"rise": 31, "n": [1.0, 2.0, 4.0]}`` (None when empty).

    ``NAME=N`` (a whole number) is a number of samples; anything else is a list of values: numbers,
    ``true`` / ``false`` for a Toggle, option names for a Select. A single value holds the param there.

    Examples
    --------
    >>> parse_bake(["rise=31", "n=1,2.5", "fixed=true", "mode=a,b", "f=0.5"])
    {'rise': 31, 'n': [1.0, 2.5], 'fixed': [True], 'mode': ['a', 'b'], 'f': [0.5]}
    """
    if not items:
        return None
    out: dict[str, Any] = {}
    for item in items:
        name, sep, value = item.partition("=")
        if not sep or not name.strip() or not value.strip():
            raise ValueError(f"--bake takes NAME=SAMPLES or NAME=v1,v2,...; got {item!r}")
        name = name.strip()
        try:
            out[name] = int(value)
        except ValueError:
            out[name] = [_bake_value(v) for v in value.split(",") if v.strip()]
    return out


def parse_params(items: list[str] | None) -> dict[str, str]:
    """``["rise=1.5", "mode=b"]`` -> ``{"rise": "1.5", "mode": "b"}`` (values are read by the param).

    Examples
    --------
    >>> parse_params(["rise=1.5", "show=true"])
    {'rise': '1.5', 'show': 'true'}
    """
    out: dict[str, str] = {}
    for item in items or []:
        name, sep, value = item.partition("=")
        if not sep or not name.strip() or not value.strip():
            raise ValueError(f"--param takes NAME=VALUE; got {item!r}")
        out[name.strip()] = value.strip()
    return out


def apply_params(deck: Any, values: dict[str, str]) -> None:
    """Set the initial value of params of ``deck`` (``--param``), as if ``value=`` had been changed."""
    from .params import Select
    from .params import Toggle

    params = deck.params
    for name, text in values.items():
        param = params.get(name)
        if param is None:
            raise ValueError(f"--param {name}: the deck has no param {name!r}; params: {', '.join(params) or 'none'}")
        if isinstance(param, Toggle):
            if text.lower() not in ("true", "false"):
                raise ValueError(f"--param {name}: a Toggle takes true or false; got {text!r}")
            value: Any = text.lower() == "true"
        elif isinstance(param, Select):
            matches = [option for option in param.options if str(option) == text]
            if not matches:
                options = ", ".join(str(o) for o in param.options)
                raise ValueError(f"--param {name}: one of {options}; got {text!r}")
            value = matches[0]
        else:
            try:
                value = float(text)
            except ValueError:
                raise ValueError(f"--param {name}: a number; got {text!r}") from None
        param.value = param.check_value(value)


def _add_params(parser: argparse.ArgumentParser) -> None:
    parser.add_argument(
        "--param",
        action="append",
        metavar="NAME=VALUE",
        help="start param NAME at VALUE (a number, true/false, or an option), as if its value= were changed "
        "in the script; slide params and steps still set it where they mention it; repeatable",
    )


def _add_source(parser: argparse.ArgumentParser, what: str = "deck script .py or document .json") -> None:
    parser.add_argument("source", help=what)
    parser.add_argument("--object", metavar="NAME", help="name of the deck in the script (default: the first Deck/App)")


def _add_bake(parser: argparse.ArgumentParser) -> None:
    parser.add_argument(
        "--bake",
        action="append",
        metavar="NAME=N",
        help="bake live values over param NAME with N samples (or the values NAME=v1,v2,...: numbers, true/false, "
        "options); repeat for two params",
    )


def build_parser() -> argparse.ArgumentParser:
    """The argument parser of ``python -m stagekit``."""
    parser = argparse.ArgumentParser(
        prog="python -m stagekit",
        description="stagekit: Python data and geometry as interactive web presentations.",
        epilog=RULE,
        formatter_class=_Formatter,
    )
    commands = parser.add_subparsers(dest="command", metavar="command")
    commands.required = True

    def command(name: str, help: str) -> argparse.ArgumentParser:
        return commands.add_parser(
            name, help=help, description=help, epilog=_EXAMPLES[name] + "\n\n" + RULE, formatter_class=_Formatter
        )

    p = command("serve", "serve a deck script live: computed values run in Python; reloads when the script changes")
    p.add_argument("source", help="deck script .py")
    p.add_argument("--object", metavar="NAME", help="name of the deck in the script (default: the first Deck/App)")
    p.add_argument("--host", default="127.0.0.1", help="address to listen on (default 127.0.0.1)")
    p.add_argument("--port", type=int, default=None, help="port (default: first free of 8000-8019)")
    p.add_argument("--no-open", action="store_true", help="do not open the browser")
    p.add_argument("--no-reload", action="store_true", help="do not watch the script for changes")
    p.add_argument(
        "--allow-host",
        action="append",
        metavar="NAME",
        help="also answer to this Host name (localhost names and --host always are; *.domain patterns, * for any); "
        "repeatable",
    )

    p = command("build", "write a static page: one self-contained .html file (or a folder with --folder)")
    _add_source(p)
    p.add_argument("-o", "--output", metavar="PATH", help="output .html (or folder); default <script stem>.html")
    p.add_argument("--folder", action="store_true", help="write a folder: index.html, runtime/, buffers/, media/")
    _add_bake(p)

    p = command("check", "check a deck: JSON list of problems on stdout; exit code 1 when one is an error")
    _add_source(p, SOURCES)
    p.add_argument("--no-browser", action="store_true", help="static checks only (no headless Chrome)")
    _add_bake(p)
    _add_params(p)
    p.add_argument("--timeout", type=float, default=30.0, help="seconds to wait for each slide (default 30)")
    p.add_argument("--max-total-mb", type=float, help="warn above this payload in MB (default 50)")
    p.add_argument("--max-slide-mb", type=float, help="warn above this payload per slide in MB (default 20)")
    p.add_argument("--max-track-mb", type=float, help="warn above this size of one track in MB (default 10)")
    p.add_argument("--max-frame-ms", type=float, help="warn above this median redraw time (default 16.7)")
    p.add_argument("--max-ready-ms", type=float, help="warn above this time to ready (default 3000)")

    p = command("shot", "screenshot one slide and position (or every one with --all); the report JSON goes to stdout")
    _add_source(p, SOURCES)
    p.add_argument("--slide", default="1", help="1-based slide index or slide name (default 1)")
    p.add_argument(
        "--step", type=int, default=0, help="the position: stops completed, 0..N (default 0, before the first click)"
    )
    p.add_argument("--all", action="store_true", help="every slide and position; -o is then a folder")
    p.add_argument(
        "--presenter",
        action="store_true",
        help="picture the presenter view (?notes=1) at that position: both pictures, the notes, the counters",
    )
    p.add_argument("-o", "--output", metavar="PATH", help="PNG file (or folder with --all)")
    p.add_argument("--scale", type=float, default=1.0, help="device pixels per logical px (default 1)")
    p.add_argument("--timeout", type=float, default=30.0, help="seconds to wait for the slide (default 30)")
    _add_bake(p)
    _add_params(p)

    p = command("sheet", "contact sheet: one PNG with every slide and position, labelled")
    _add_source(p, SOURCES)
    p.add_argument("-o", "--output", metavar="PATH", help="PNG file (default <stem>-sheet.png)")
    p.add_argument("--columns", type=int, default=4, help="thumbnails per row (default 4)")
    p.add_argument("--width", type=int, default=400, help="thumbnail width in px (default 400)")
    p.add_argument("--scale", type=float, default=1.0, help="device pixels per px (default 1)")
    p.add_argument("--timeout", type=float, default=30.0, help="seconds to wait for each slide (default 30)")
    _add_bake(p)
    _add_params(p)

    p = command("pdf", "print a deck to PDF: a page per position (or per slide), page size = canvas, text kept as text")
    _add_source(p, SOURCES)
    p.add_argument("-o", "--output", metavar="PATH", help="the .pdf (default <stem>.pdf)")
    p.add_argument(
        "--steps",
        choices=["all", "last"],
        default="all",
        help="all: a page per position, stops completed (default); last: a page per slide, at its last position",
    )
    p.add_argument(
        "--scale", type=float, default=1.0, help="device pixels per px of what is drawn in pixels: viewers (default 1)"
    )
    p.add_argument("--timeout", type=float, default=30.0, help="seconds to wait for the pages (default 30)")
    _add_bake(p)
    _add_params(p)

    p = command(
        "video",
        "record the deck played on the capture clock: .mp4, .webm or .gif through ffmpeg, or PNG frames with --frames",
    )
    _add_source(p, SOURCES)
    p.add_argument(
        "-o", "--output", metavar="PATH", help="the .mp4, .webm or .gif (default <stem>.mp4 without --frames)"
    )
    p.add_argument("--slide", metavar="SLIDE", help="only this slide (1-based index or name), every position of it")
    p.add_argument("--from", dest="start", metavar="POS", help=f"first position recorded: {POSITION} (default 1.0)")
    p.add_argument("--to", dest="end", metavar="POS", help=f"last position recorded: {POSITION} (default the end)")
    p.add_argument("--fps", type=float, default=30.0, help="frames per second (default 30)")
    p.add_argument("--scale", type=float, default=1.0, help="device pixels per logical px (default 1)")
    p.add_argument("--hold", type=float, default=1.0, help="seconds held at each position once played (default 1)")
    p.add_argument(
        "--seconds",
        type=float,
        metavar="N",
        help="for a slide that plays a Time param: record at least N seconds at each position, and start the Time "
        "params each slide entered uses (as their play buttons would)",
    )
    p.add_argument("--frames", metavar="DIR", help="write the frames as DIR/frame-000001.png ... (needs no ffmpeg)")
    p.add_argument("--timeout", type=float, default=30.0, help="seconds to wait for the page (default 30)")
    _add_bake(p)
    _add_params(p)

    p = command(
        "pptx",
        "PowerPoint file: a full-bleed picture per position (or per slide), notes as speaker notes, the title as alt "
        'text; needs python-pptx (python -m pip install "stagekit[pptx]")',
    )
    _add_source(p, SOURCES)
    p.add_argument("-o", "--output", metavar="PATH", help="the .pptx (default <stem>.pptx)")
    p.add_argument(
        "--steps",
        choices=["all", "last"],
        default="all",
        help="all: a picture per position, stops completed (default); last: one per slide, at its last position",
    )
    p.add_argument("--scale", type=float, default=2.0, help="device pixels per logical px of the pictures (default 2)")
    p.add_argument("--timeout", type=float, default=30.0, help="seconds to wait for each position (default 30)")
    _add_bake(p)
    _add_params(p)

    p = command("api", "the public API: one line per name, the detail of one name, or everything as JSON")
    p.add_argument("name", nargs="?", help="a public name (Deck, Viewer, Slider, ...)")
    p.add_argument("--json", action="store_true", help="print JSON")

    p = command("schema", "print the JSON Schema of the document")
    p.add_argument("-o", "--output", metavar="PATH", help="write to a file instead of stdout")
    return parser


# ----------------------------------------------------------------------------------------------
# helpers
# ----------------------------------------------------------------------------------------------


class _Fail(Exception):
    """A failure already explained to the user (exit code 1)."""


def _error(text: str) -> None:
    print(f"stagekit: error: {text}", file=sys.stderr)


def _script_traceback(error: BaseException, script: Path) -> str:
    """The traceback of a failing script without the frames of runpy and stagekit."""
    import stagekit

    package = Path(stagekit.__file__).resolve().parent
    tb = traceback.TracebackException.from_exception(error)
    frames = [
        f
        for f in tb.stack
        if "runpy" not in Path(f.filename).name and package not in Path(f.filename).resolve().parents
    ]
    tb.stack = traceback.StackSummary.from_list(frames)
    return "".join(tb.format()).rstrip()


def _load(source: str, object: str | None) -> Any:
    """A deck from a script or a JSON document (script errors are printed with their traceback)."""
    from .document import Deck
    from .server.script import find_deck
    from .server.script import run_script
    from .server.script import script_error

    path = Path(source)
    if not path.is_file():
        raise _Fail(f"no file {source!r}") from None
    if path.suffix == ".json":
        try:
            return Deck.from_json(path)
        except (ValueError, KeyError) as error:
            raise _Fail(f"{path.name} is not a valid stagekit document: {error}") from None
    if path.suffix != ".py":
        raise _Fail(f"expected a deck script .py or a document .json; got {path.name!r}")
    try:
        namespace = run_script(path)
    except Exception as error:
        print(_script_traceback(error, path), file=sys.stderr)
        raise _Fail(f"{script_error(error, path)} (traceback on stderr)") from None
    try:
        return find_deck(namespace, object, path)
    except (LookupError, TypeError) as error:
        raise _Fail(str(error.args[0]) if error.args else str(error)) from None
    except Exception as error:  # a --object function that raised
        print(_script_traceback(error, path), file=sys.stderr)
        raise _Fail(f"{object}() in {script_error(error, path)} (traceback on stderr)") from None


def _shot_source(source: str, object: str | None, params: list[str] | None = None) -> Any:
    """Scripts and JSON are loaded here (so their errors are reported well); pages, folders, URLs pass."""
    values = parse_params(params)
    path = Path(source)
    if values and (source.startswith(("http://", "https://")) or path.suffix not in (".py", ".json")):
        raise _Fail("--param needs a deck script .py or a document .json (a page has its values built in)")
    if source.startswith(("http://", "https://")):
        return source
    if path.suffix in (".py", ".json"):
        deck = _load(source, object)
        apply_params(deck, values)
        return deck
    if not path.exists():
        raise _Fail(f"no file or folder {source!r}")
    return path


def counted(n: int, word: str) -> str:
    """``n`` and ``word``, plural unless ``n`` is 1: ``counted(1, "page")`` is ``'1 page'``."""
    return f"{n} {word}" if n == 1 else f"{n} {word}s"


def _stem(source: str) -> str:
    if source.startswith(("http://", "https://")):
        return "page"
    path = Path(source)
    return path.stem if path.suffix else path.name


# ----------------------------------------------------------------------------------------------
# commands
# ----------------------------------------------------------------------------------------------


def _serve(args: argparse.Namespace) -> int:
    from .server.app import LiveServer

    path = Path(args.source)
    if path.suffix != ".py" or not path.is_file():
        raise _Fail(f"serve takes a deck script .py; got {args.source!r}")
    if args.no_reload:
        deck = _load(args.source, args.object)
        server = LiveServer(deck, host=args.host, port=args.port, reload=False, allowed_hosts=args.allow_host)
    else:
        server = LiveServer(
            script=path, object=args.object, host=args.host, port=args.port, reload=True, allowed_hosts=args.allow_host
        )
    server.run(open=not args.no_open)
    return 0


def _build(args: argparse.Namespace) -> int:
    from .export.html import save_html

    bake = parse_bake(args.bake)
    deck = _load(args.source, args.object)
    output = args.output or (_stem(args.source) if args.folder else f"{_stem(args.source)}.html")
    try:
        save_html(deck, output, bake=bake, single_file=not args.folder)
    except ValueError as error:
        raise _Fail(str(error).replace("build deck.py", f"build {args.source}")) from None
    return 0


def _check(args: argparse.Namespace) -> int:
    from .export.check import check
    from .export.check import has_errors
    from .export.check import problem

    names = ("max_total_mb", "max_slide_mb", "max_track_mb", "max_frame_ms", "max_ready_ms")
    thresholds = {name: getattr(args, name) for name in names if getattr(args, name) is not None}
    bake = parse_bake(args.bake)
    source: Any = args.source
    if args.source.endswith(".py") or args.param:
        try:
            source = _shot_source(args.source, args.object, args.param)
        except (_Fail, ValueError, TypeError) as error:
            kind = "param" if not isinstance(error, _Fail) else "script" if args.source.endswith(".py") else "source"
            problems = [problem("error", kind, str(error))]
            print(json.dumps(problems, indent=2))
            return 1
    problems = check(source, browser=not args.no_browser, bake=bake, timeout=args.timeout, thresholds=thresholds)
    print(json.dumps(problems, indent=2))
    return 1 if has_errors(problems) else 0


def _shot(args: argparse.Namespace) -> int:
    from .export.html import size_text
    from .export.shot import shot
    from .export.shot import shots

    bake = parse_bake(args.bake)
    source = _shot_source(args.source, args.object, args.param)
    if args.all and args.presenter:
        raise _Fail("--presenter pictures one position: give --slide and --step, not --all")
    if args.all:
        folder = Path(args.output or f"{_stem(args.source)}-shots")
        results = shots(source, folder, args.scale, bake=bake, timeout=args.timeout)
        for r in results:
            print(f"stagekit: wrote {r['image']}", file=sys.stderr)
        out = [{**r, "image": str(r["image"])} for r in results]
        print(json.dumps(out, indent=2))
        return 0
    slide: int | str = int(args.slide) if args.slide.isdigit() else args.slide
    suffix = "-presenter" if args.presenter else ""
    output = Path(args.output or f"{_stem(args.source)}-{args.slide}-{args.step}{suffix}.png")
    try:
        result = shot(
            source, slide, args.step, output, args.scale, bake=bake, timeout=args.timeout, presenter=args.presenter
        )
    except ValueError as error:
        raise _Fail(str(error)) from None
    if args.presenter:
        counts = "presenter view, " + ", ".join(result.get("counters", []))
    else:
        counts = f"report: {len(result.get('overflow', []))} overflow, {len(result.get('errors', []))} errors"
    print(f"stagekit: wrote {output} ({size_text(output.stat().st_size)}); {counts}", file=sys.stderr)
    print(json.dumps(result, indent=2))
    return 0


def _sheet(args: argparse.Namespace) -> int:
    from .export.html import size_text
    from .export.shot import sheet

    bake = parse_bake(args.bake)
    source = _shot_source(args.source, args.object, args.param)
    output = Path(args.output or f"{_stem(args.source)}-sheet.png")
    sheet(source, output, columns=args.columns, width=args.width, scale=args.scale, bake=bake, timeout=args.timeout)
    print(f"stagekit: wrote {output} ({size_text(output.stat().st_size)})", file=sys.stderr)
    return 0


def _pdf(args: argparse.Namespace) -> int:
    from .export.html import size_text
    from .export.pdf import page_count
    from .export.pdf import pdf

    bake = parse_bake(args.bake)
    source = _shot_source(args.source, args.object, args.param)
    output = Path(args.output or f"{_stem(args.source)}.pdf")
    try:
        pdf(source, output, args.steps, args.scale, bake=bake, timeout=args.timeout)
    except ValueError as error:
        raise _Fail(str(error)) from None
    pages = page_count(output.read_bytes())
    print(f"stagekit: wrote {output} ({size_text(output.stat().st_size)}, {counted(pages, 'page')})", file=sys.stderr)
    return 0


def _video(args: argparse.Namespace) -> int:
    from .export.html import size_text
    from .export.video import record

    bake = parse_bake(args.bake)
    output = args.output or (None if args.frames else f"{_stem(args.source)}.mp4")
    source = _shot_source(args.source, args.object, args.param)
    try:
        out, count = record(
            source,
            output,
            slide=int(args.slide) if args.slide and args.slide.isdigit() else args.slide,
            start=args.start,
            end=args.end,
            fps=args.fps,
            scale=args.scale,
            hold=args.hold,
            seconds=args.seconds,
            frames=args.frames,
            bake=bake,
            timeout=args.timeout,
        )
    except (ValueError, FileNotFoundError) as error:
        raise _Fail(str(error)) from None
    length = f"{counted(count, 'frame')}, {count / args.fps:.1f} s at {args.fps:g} fps"
    if args.frames:
        print(f"stagekit: wrote {args.frames}/frame-*.png ({length})", file=sys.stderr)
    if output:
        print(f"stagekit: wrote {output} ({size_text(Path(output).stat().st_size)}, {length})", file=sys.stderr)
    return 0


def _pptx(args: argparse.Namespace) -> int:
    import zipfile

    from .export.html import size_text
    from .export.pptx import pptx

    bake = parse_bake(args.bake)
    source = _shot_source(args.source, args.object, args.param)
    output = Path(args.output or f"{_stem(args.source)}.pptx")
    try:
        pptx(source, output, args.steps, args.scale, bake=bake, timeout=args.timeout)
    except (ValueError, ImportError) as error:
        raise _Fail(str(error)) from None
    with zipfile.ZipFile(output) as archive:
        slides = sum(1 for n in archive.namelist() if n.startswith("ppt/slides/slide") and n.endswith(".xml"))
    print(f"stagekit: wrote {output} ({size_text(output.stat().st_size)}, {counted(slides, 'slide')})", file=sys.stderr)
    return 0


def _api(args: argparse.Namespace) -> int:
    from .catalog import api
    from .catalog import api_entry
    from .catalog import api_lines
    from .catalog import api_text

    try:
        if args.name and args.json:
            print(json.dumps(api_entry(args.name), indent=2))
        elif args.name:
            print(api_text(args.name))
        elif args.json:
            print(json.dumps(api(), indent=2))
        else:
            print("\n".join(api_lines()))
    except KeyError as error:
        raise _Fail(str(error.args[0])) from None
    return 0


def _schema(args: argparse.Namespace) -> int:
    from .catalog import schema

    text = json.dumps(schema(), indent=2) + "\n"
    if args.output:
        Path(args.output).write_text(text, encoding="utf-8")
        print(f"stagekit: wrote {args.output}", file=sys.stderr)
    else:
        sys.stdout.write(text)
    return 0


_COMMANDS = {
    "serve": _serve,
    "build": _build,
    "check": _check,
    "shot": _shot,
    "sheet": _sheet,
    "pdf": _pdf,
    "video": _video,
    "pptx": _pptx,
    "api": _api,
    "schema": _schema,
}


def main(argv: list[str] | None = None) -> int:
    """Run the command line.

    Parameters
    ----------
    argv : list of str, optional
        Arguments (default: ``sys.argv[1:]``).

    Returns
    -------
    int
        Exit code: 0 success, 1 failure (or problems with level ``error`` for ``check``), 2 usage.

    Examples
    --------
    >>> main(["api"])  # doctest: +SKIP
    """
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return _COMMANDS[args.command](args)
    except _Fail as error:
        _error(str(error))
        return 1
    except (ValueError, TypeError, FileNotFoundError, LookupError, OSError, RuntimeError, TimeoutError) as error:
        _error(f"{type(error).__name__}: {error}")
        return 1
    except KeyboardInterrupt:
        return 130


if __name__ == "__main__":
    sys.exit(main())
