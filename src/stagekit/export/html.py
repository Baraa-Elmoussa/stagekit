"""Static HTML export (WP6): one self-contained page holding the runtime and the document.

Page format (``docs/contract.md`` section 10): the runtime CSS in a ``<style>``, the document in
``<script type="application/json" id="stagekit-document">`` (with every ``</`` written as
``<\\/``), the runtime JS in a classic ``<script>`` after it. Nothing is loaded from the network.

A folder export (``single_file=False``) writes ``index.html`` (the document embedded, buffers as
``url``), ``runtime/index.js``, ``runtime/index.css``, ``buffers/<id>.bin`` and ``media/`` (local
images and videos). Browsers refuse ``fetch`` from ``file://`` pages, so a folder export is
opened through any static HTTP server (``python -m http.server -d talk``).
"""

from __future__ import annotations

import base64
import hashlib
import html
import json
import os
import re
import shutil
import sys
import tempfile
import urllib.parse
import warnings
import webbrowser
from collections.abc import Iterator
from collections.abc import Mapping
from pathlib import Path
from typing import Any

__all__ = [
    "runtime_dir",
    "runtime_files",
    "render_page",
    "static_document",
    "save_html",
    "notebook_html",
    "show",
    "size_text",
]

RUNTIME_FILES = ("index.js", "index.css")
"""The files of the built runtime shipped in ``stagekit/runtime``."""
BUFFERS_DIR = "buffers"
"""Folder of sidecar buffer files in a folder export."""
MEDIA_DIR = "media"
"""Folder of copied local images and videos in a folder export."""
NOTEBOOK_SAMPLES = 9
"""Samples per param when a notebook display bakes ``$live`` values."""

_URL = re.compile(r"^([a-zA-Z][a-zA-Z0-9+.-]*:|//)")


# ----------------------------------------------------------------------------------------------
# runtime and page
# ----------------------------------------------------------------------------------------------


RUNTIME_ENV = "STAGEKIT_RUNTIME"
"""Environment variable naming a folder that holds a built runtime (``index.js``, ``index.css``) to use instead."""


def runtime_dir() -> Path:
    """The folder of the built runtime: ``$STAGEKIT_RUNTIME`` when set, else the one shipped in the package.

    Contributors who build the runtime elsewhere (``npm --prefix frontend run build -- --outDir
    <folder>``) point every command at it with the environment variable ``STAGEKIT_RUNTIME=<folder>``
    (a folder holding ``index.js`` and ``index.css``); static pages, folder exports and the live
    server then use it. Unset or empty: ``stagekit/runtime``.

    Examples
    --------
    >>> import os
    >>> runtime_dir().name if not os.environ.get("STAGEKIT_RUNTIME") else "runtime"
    'runtime'
    """
    folder = os.environ.get(RUNTIME_ENV, "").strip()
    if folder:
        return Path(folder).expanduser().resolve()
    return Path(__file__).resolve().parent.parent / "runtime"


def runtime_files() -> tuple[str, str]:
    """The built runtime shipped in the package.

    Returns
    -------
    tuple of str
        ``(index_js, index_css)`` text of ``stagekit/runtime/index.js`` and ``index.css``.

    Examples
    --------
    >>> js, css = runtime_files()
    >>> "stagekit" in js
    True
    """
    folder = runtime_dir()
    missing = [name for name in RUNTIME_FILES if not (folder / name).is_file()]
    if missing:
        if os.environ.get(RUNTIME_ENV, "").strip():
            raise FileNotFoundError(
                f"the runtime folder {folder} given by {RUNTIME_ENV} lacks {', '.join(missing)}; build into it with "
                "`npm --prefix frontend run build -- --outDir <folder> --emptyOutDir`, or unset the variable"
            )
        raise FileNotFoundError(
            f"the stagekit runtime is missing {', '.join(missing)} in {folder}; "
            "build it with `npm --prefix frontend run build:runtime` (contributors) or reinstall stagekit"
        )
    js = (folder / "index.js").read_text(encoding="utf-8")
    css = (folder / "index.css").read_text(encoding="utf-8")
    return js, css


def embed_json(document: Any) -> str:
    """JSON text safe inside ``<script type="application/json">``: every ``</`` is written ``<\\/``.

    ``<!--`` is written ``<\\u0021--`` as well, so the HTML parser never leaves the script element
    early. ``json.loads`` of the result gives the document back.

    Examples
    --------
    >>> embed_json({"text": "</script>"})
    '{"text":"<\\\\/script>"}'
    """
    text = json.dumps(document, separators=(",", ":"), ensure_ascii=False, allow_nan=False)
    return text.replace("</", "<\\/").replace("<!--", "<\\u0021--")


def _inline_js(js: str) -> str:
    # a classic script ends at the first "</script"; "<!--" could start an escaped section
    js = re.sub(r"</(script)", r"<\\/\1", js, flags=re.IGNORECASE)
    return js.replace("<!--", "<\\x21--")


def _inline_css(css: str) -> str:
    return re.sub(r"</(style)", r"<\\/\1", css, flags=re.IGNORECASE)


def render_page(document: dict | None, title: str = "", live: bool = False, runtime_url: str | None = None) -> str:
    """The HTML page for a document.

    Parameters
    ----------
    document : dict or None
        The complete document (``Document.to_dict()``); None in live mode (fetched from ``/document``).
    title : str, optional
        The page ``<title>``; default: the document title.
    live : bool, optional
        Live page: no embedded document, the runtime linked from ``/runtime/``.
    runtime_url : str, optional
        Link the runtime from ``<runtime_url>index.js`` and ``index.css`` instead of inlining it
        (folder exports use ``"runtime/"``).

    Returns
    -------
    str

    Examples
    --------
    >>> page = render_page(None, "Talk", live=True)
    >>> 'href="/runtime/index.css"' in page and "stagekit-document" not in page
    True
    """
    from .. import __version__

    if live:
        if document is not None:
            raise ValueError("a live page embeds no document (the runtime fetches /document); pass document=None")
        from ..server.protocol import RUNTIME_PATH

        runtime_url = RUNTIME_PATH
    elif document is None:
        raise ValueError("a static page needs the document (Document.to_dict()); for a live page pass live=True")
    if not title and document is not None:
        title = str(document.get("title") or "")
    head = [
        "<!DOCTYPE html>",
        '<html lang="en">',
        "<head>",
        '<meta charset="utf-8">',
        '<meta name="viewport" content="width=device-width, initial-scale=1">',
        f'<meta name="generator" content="stagekit {__version__}">',
        f"<title>{html.escape(title or 'stagekit')}</title>",
    ]
    body = ["</head>", "<body>", '<div id="stagekit-app"></div>']
    if document is not None:
        body.append(f'<script type="application/json" id="stagekit-document">{embed_json(document)}</script>')
    if runtime_url is None:
        js, css = runtime_files()
        head.append(f"<style>{_inline_css(css)}</style>")
        body.append(f"<script>{_inline_js(js)}</script>")
    else:
        prefix = html.escape(runtime_url, quote=True)
        head.append(f'<link rel="stylesheet" href="{prefix}index.css">')
        body.append(f'<script src="{prefix}index.js"></script>')
    body += ["</body>", "</html>", ""]
    return "\n".join(head + body)


def read_page_document(page: str | Path) -> dict | None:
    """The document embedded in a static page (file path or HTML text), or None for a live page.

    Examples
    --------
    >>> text = render_page({"stagekit": 1, "title": "</t>"}, runtime_url="runtime/")
    >>> read_page_document(text)["title"]
    '</t>'
    """
    text = page
    if isinstance(page, Path) or (isinstance(page, str) and "<" not in page):
        text = Path(page).read_text(encoding="utf-8")
    match = re.search(
        r'<script type="application/json" id="stagekit-document">(.*?)</script>', str(text), flags=re.DOTALL
    )
    if match is None:
        return None
    return json.loads(match.group(1))


# ----------------------------------------------------------------------------------------------
# building the static document
# ----------------------------------------------------------------------------------------------


def size_text(nbytes: int) -> str:
    """Human-readable byte count.

    Examples
    --------
    >>> size_text(1536), size_text(3 * 1024**2)
    ('1.5 KB', '3.0 MB')
    """
    if nbytes < 1024:
        return f"{nbytes} B"
    if nbytes < 1024**2:
        return f"{nbytes / 1024:.1f} KB"
    return f"{nbytes / 1024**2:.1f} MB"


def _as_document(source: Any) -> Any:
    from ..document import Deck
    from ..document import Document

    if isinstance(source, Document):
        return source
    if isinstance(source, Deck):
        return source.document()
    raise TypeError(f"expected a Deck, an App or a Document; got {type(source).__name__}")


def live_summary(document: Any) -> str:
    """``live-1 (arch, params: rise), ...``: the ``$live`` values of a built document (or its ``live`` table)."""
    parts = []
    for key, binding in getattr(document, "live", document).items():
        func = getattr(binding.computed.func, "__name__", None) or "function not available"
        parts.append(f"{key} ({func}, params: {', '.join(binding.param_names) or 'none'})")
    return ", ".join(parts)


def live_params(document: Any) -> list[str]:
    """Names of every param a ``$live`` value of the document depends on, in first-seen order."""
    names: list[str] = []
    for binding in document.live.values():
        for name in binding.param_names:
            if name not in names:
                names.append(name)
    return names


def _bake_samples(bake: Mapping) -> dict:
    from ..params import Param

    if not isinstance(bake, Mapping):
        raise TypeError(f"bake must be a dict: param name -> number of samples or sample values; got {bake!r}")
    samples: dict[str, Any] = {}
    for key, value in bake.items():
        name = key.name if isinstance(key, Param) else key
        if not isinstance(name, str):
            raise TypeError(f"bake keys must be param names or Params; got {key!r}")
        samples[name] = value
    return samples


def static_document(source: Any, bake: Mapping | None = None) -> Any:
    """The built document of ``source`` with no ``$live`` values left (baked when ``bake`` is given).

    Parameters
    ----------
    source : Deck or App or Document
        What to export.
    bake : dict, optional
        Param name (or Param) -> number of samples or the sample values, passed to
        :func:`stagekit.export.bake.bake_document` (every slider must be listed; time, select and
        toggle params bake every value when not listed). Required when the document has ``$live``
        values, even if empty (``{}``).

    Returns
    -------
    stagekit.Document

    Raises
    ------
    ValueError
        When ``$live`` values remain and ``bake`` was not given (the message names them).
    """
    document = _as_document(source)
    if not document.live:
        return document
    needed = live_params(document)
    if bake is None:
        bake = document.bake
    if bake is None:
        example = ", ".join(f"{name!r}: 21" for name in needed) or "'param': 21"
        flags = " ".join(f"--bake {name}=21" for name in needed) or "--bake param=21"
        raise ValueError(
            f"this deck has live values a static page cannot compute: {live_summary(document)}. "
            f"Bake them into tracks with save(path, bake={{{example}}}), or once for every command with "
            f"Deck(..., bake={{{example}}}) / App(..., bake={{{example}}}) "
            f"(command line: python -m stagekit build deck.py {flags}), "
            "or serve them live with deck.serve() (python -m stagekit serve deck.py)."
        )
    from .bake import bake_document

    progress = None
    if sys.stderr.isatty():

        def progress(done: int, total: int) -> None:
            end = "\n" if done == total else ""
            print(f"\rstagekit: baking {done}/{total}", end=end, file=sys.stderr, flush=True)

    baked = bake_document(document, _bake_samples(bake), progress=progress)
    if baked.live:
        raise RuntimeError(f"baking left live values in the document: {live_summary(baked)}")
    return baked


def _nodes(node: dict) -> Iterator[dict]:
    yield node
    for child in node.get("children", []):
        yield from _nodes(child)


def _media(data: dict, folder: Path | None, base: Path) -> None:
    """Embed (single file) or copy into ``folder/media`` (folder export) every local image and video."""
    from ..elements import media_src

    for slide in data["slides"]:
        for node in _nodes(slide["root"]):
            if node["type"] not in ("image", "video"):
                continue
            src = node["props"].get("src")
            if not isinstance(src, str) or not src or _URL.match(src):
                continue
            path = Path(src) if Path(src).is_absolute() else base / src
            if not path.is_file():
                warnings.warn(
                    f"{node['type']} {node['name']!r}: no file {src!r} (looked in {path.parent}); the page "
                    "keeps the relative path and finds the file only if you put it next to the page",
                    stacklevel=3,
                )
                continue
            if folder is None:
                node["props"]["src"] = media_src(path, True, node["type"].capitalize())
                continue
            digest = hashlib.blake2b(path.read_bytes(), digest_size=4).hexdigest()
            target = folder / MEDIA_DIR / f"{digest}-{path.name}"
            target.parent.mkdir(parents=True, exist_ok=True)
            if not target.exists():
                shutil.copyfile(path, target)
            node["props"]["src"] = f"{MEDIA_DIR}/{urllib.parse.quote(target.name)}"  # "fig #1.png" is a URL too


def _folder_size(folder: Path) -> int:
    return sum(p.stat().st_size for p in folder.rglob("*") if p.is_file())


def save_html(
    source: Any,
    path: str | Path,
    *,
    bake: Mapping | None = None,
    single_file: bool = True,
    quiet: bool = False,
    base: str | Path | None = None,
) -> Path:
    """Write the static page of a deck (the body of ``Deck.save``).

    Parameters
    ----------
    source : Deck or App or Document
        What to export.
    path : path
        The ``.html`` file (``single_file=True``) or the folder to write (``single_file=False``).
    bake : dict, optional
        Param name -> samples, passed to :func:`stagekit.export.bake.bake_document`.
    single_file : bool, optional
        One self-contained file (default), or a folder with ``index.html``, ``runtime/``,
        ``buffers/<id>.bin`` and ``media/`` (open it through an HTTP server).
    quiet : bool, optional
        Do not print the written path and size.
    base : path, optional
        Folder that relative image and video paths are read from (default: the working directory).

    Returns
    -------
    Path
        The written file (single file) or ``<folder>/index.html``.

    Examples
    --------
    >>> from stagekit import Deck, Text
    >>> deck = Deck("Talk")
    >>> _ = deck.slide().add(Text("Hello"))
    >>> save_html(deck, "talk.html")  # doctest: +SKIP
    stagekit: wrote talk.html (459.6 KB)
    """
    document = static_document(source, bake)
    path = Path(path)
    base = Path.cwd() if base is None else Path(base)
    if single_file:
        if path.suffix.lower() not in (".html", ".htm"):
            raise ValueError(
                f"a single-file export is an .html file; got {str(path)!r} (use single_file=False for a folder)"
            )
        data = document.to_dict(buffers="base64")
        _media(data, None, base)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(render_page(data), encoding="utf-8")
        written, nbytes = path, path.stat().st_size
    else:
        if path.suffix.lower() in (".html", ".htm"):
            raise ValueError(
                f"with single_file=False, path is the folder to write; got {str(path)!r} "
                f"(try {str(path.with_suffix(''))!r})"
            )
        path.mkdir(parents=True, exist_ok=True)
        ids = list(document.data["buffers"])
        document.buffers.write(path / BUFFERS_DIR, ids=ids)
        runtime = path / "runtime"
        runtime.mkdir(exist_ok=True)
        runtime_files()  # a clear error when the runtime is missing
        for name in RUNTIME_FILES:
            shutil.copyfile(runtime_dir() / name, runtime / name)
        data = document.to_dict(buffers="url", url_prefix=f"{BUFFERS_DIR}/")
        _media(data, path, base)
        written = path / "index.html"
        written.write_text(render_page(data, runtime_url="runtime/"), encoding="utf-8")
        nbytes = _folder_size(path)
    if not quiet:
        shown = written if single_file else path
        print(f"stagekit: wrote {shown} ({size_text(nbytes)})")
    return written


# ----------------------------------------------------------------------------------------------
# notebooks and show()
# ----------------------------------------------------------------------------------------------


def _message_box(text: str) -> str:
    return (
        '<div style="font-family:system-ui,sans-serif;padding:12px 16px;border:1px solid #d4d4d4;'
        f'border-radius:4px;color:#111;background:#f4f4f4">{html.escape(text)}</div>'
    )


def notebook_html(source: Any, samples: int = NOTEBOOK_SAMPLES) -> str:
    """Notebook display of a deck, app or element: an ``<iframe srcdoc>`` of the static export.

    ``$live`` values are baked with ``samples`` samples per param when they depend on one or two
    params; otherwise (or when baking fails) the display says to use ``serve()``.

    Parameters
    ----------
    source : Deck or App or Element
        What to display (an element is wrapped in an :class:`~stagekit.App`).
    samples : int, optional
        Samples per param for baking.

    Returns
    -------
    str
    """
    from ..document import App
    from ..document import Element

    deck = App(source) if isinstance(source, Element) else source
    document = deck.document()
    if document.live:
        from ..params import Slider

        params = live_params(document)
        bound = [p for binding in document.live.values() for p in binding.computed.params.values()]
        sliders = {p.name for p in bound if isinstance(p, Slider)}
        if len(params) > 2:
            return _message_box(
                f"{type(deck).__name__} {deck.title!r} has live values depending on {len(params)} params "
                f"({live_summary(document)}): too many to bake for a notebook. Use .serve(), or "
                ".save(path, bake={...}) with your own grid."
            )
        grid = document.bake if document.bake is not None else {name: samples for name in params if name in sliders}
        try:
            document = static_document(document, grid)
        except Exception as error:  # baking is user code: show why instead of failing the display
            return _message_box(
                f"{type(deck).__name__} {deck.title!r} has live values ({live_summary(document)}) that could not be "
                f"baked for the notebook ({type(error).__name__}: {error}). Use .serve() to compute them live."
            )
    page = render_page(document.to_dict(buffers="base64"))
    width, height = document.data["size"]
    return (
        f'<iframe srcdoc="{html.escape(page, quote=True)}" '
        f'style="width:100%;aspect-ratio:{width}/{height};border:1px solid #d4d4d4" '
        "allowfullscreen></iframe>"
    )


def show(
    *objects: Any,
    live: bool = False,
    path: str | Path | None = None,
    open: bool = True,
    bake: Mapping | None = None,
    **viewer_options: Any,
) -> Any:
    """Show objects in the browser at once: an :class:`~stagekit.App` holding one Viewer (or the element given).

    The default is static: the app is saved to a self-contained page (a temporary file unless
    ``path`` is given) and opened in the default browser; nothing keeps running. ``live=True``
    serves the app instead (needed for :func:`~stagekit.computed` values, unless ``bake`` is given)
    and blocks until Ctrl-C (in a notebook it runs in the background).

    Parameters
    ----------
    *objects
        Geometry for a :class:`~stagekit.Viewer`, or a single element, deck or app.
    live : bool, optional
        Serve live instead of writing a static page.
    path : path, optional
        Where to write the static page (default: a new temporary file).
    open : bool, optional
        Open the page in the default browser.
    bake : dict, optional
        Param name -> samples for ``$live`` values (static mode).
    **viewer_options
        Passed to :class:`~stagekit.Viewer` (``view``, ``camera``, ``orbit``, ...).

    Returns
    -------
    Path or LiveServer
        The written page (static), or the server (live).

    Examples
    --------
    >>> square = ([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], [[0, 1, 2, 3]])
    >>> show(square, view="top")  # doctest: +SKIP
    """
    from ..document import App
    from ..document import Deck
    from ..document import Element
    from ..elements import Viewer
    from ..server.script import is_loading_script
    from ..server.script import record_shown
    from ..server.script import skipped

    if not objects:
        raise TypeError("show() needs something to show: geometry, an element, a deck or an app")
    if len(objects) == 1 and isinstance(objects[0], Deck):
        if viewer_options:
            raise TypeError(f"viewer options ({', '.join(viewer_options)}) apply to geometry, not to a deck")
        deck = objects[0]
    elif len(objects) == 1 and isinstance(objects[0], Element):
        if viewer_options:
            raise TypeError(f"viewer options ({', '.join(viewer_options)}) apply to geometry, not to an element")
        deck = App(objects[0])
    else:
        viewer_options.setdefault("orbit", True)
        deck = App(Viewer(*objects, **viewer_options), title="stagekit")
    if is_loading_script():
        skipped("show()")
        record_shown(deck)  # the deck of a script that defines no Deck or App (docs/cli.md)
        return None
    if live:
        return deck.serve(open=open, reload=False)
    if path is None:
        handle, name = tempfile.mkstemp(prefix="stagekit-show-", suffix=".html")
        import os

        os.close(handle)
        path = Path(name)
    written = save_html(deck, path, bake=bake)
    if open:
        webbrowser.open(written.resolve().as_uri())
    return written


def data_uri(path: str | Path, mime: str = "image/png") -> str:
    """A ``data:`` URI of a file (used by the contact sheet)."""
    return f"data:{mime};base64," + base64.b64encode(Path(path).read_bytes()).decode("ascii")
