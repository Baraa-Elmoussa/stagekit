"""PDF export (WP14): headless Chrome prints the runtime's print page.

A static page is opened with ``?print=1`` (``docs/contract.md`` section 10): the runtime mounts one
page per slide position (``p = 0..N`` of every slide), each in its own state, with
``@page { size: <w>px <h>px; margin: 0 }``. Once the page is mounted and drawn (fonts, images,
videos, viewers), ``Page.printToPDF`` prints it at 1:1, so text stays text (selectable, searchable)
and each page is the canvas. ``steps="last"`` keeps the last position of each slide only.

A deck with live values and no bake grid is served by a live server (as ``shot`` does); the print
page does not talk to Python, so each position is opened in shot mode instead, printed to its own
page, and the pages are joined into one file.

Chrome rounds the paper to 1/300 inch, so a 900 px canvas prints 0.12 pt taller than it is; the
page boxes are corrected to the exact canvas (in pt, 3/4 of a px) without moving the content.
The PDF handling here reads and writes only the classic cross-reference files Chrome writes
(no dependency).
"""

from __future__ import annotations

import json
import re
from collections.abc import Callable
from collections.abc import Mapping
from pathlib import Path
from typing import Any

from .shot import DEFAULT_TIMEOUT
from .shot import Browser
from .shot import Source
from .shot import Tab
from .shot import open_source

__all__ = ["pdf", "page_positions", "page_count", "read_pdf", "write_pdf", "join_pdfs", "fit_pages"]

STEPS = ("all", "last")
"""What ``pdf`` and ``pptx`` put on their pages: every position, or the last position of each slide."""

PT_PER_PX = 0.75
"""PDF points per CSS px (72 / 96)."""

# Waits, in the page, for what the print page does not wait for itself: web fonts, every image
# decoded, every video's frame (polled: its events may have fired already), then a few animation
# frames for the viewers and plots (which draw on requestAnimationFrame) and the fonts once more.
# Every wait is bounded.
_DRAWN = """(async () => {
  const bounded = (promise, ms) => Promise.race([promise, new Promise((r) => setTimeout(r, ms))]);
  await bounded(document.fonts.ready, 10000);
  await bounded(Promise.all([...document.images].map((i) => i.decode().catch(() => null))), 10000);
  const drawn = (v) => (v.readyState >= 2 && !v.seeking) || v.error || v.networkState === 3;
  const videos = [...document.querySelectorAll('video')];
  for (let k = 0; k < 200 && !videos.every(drawn); k++) await new Promise((r) => setTimeout(r, 50));
  for (let i = 0; i < 4; i++) await bounded(new Promise((r) => requestAnimationFrame(() => r())), 1000);
  await bounded(document.fonts.ready, 10000);
  return true;
})()"""


def page_positions(page: Source, steps: str = "all") -> list[tuple[int, int]]:
    """The ``(slide, position)`` pairs ``pdf`` and ``pptx`` export: every position, or the last of each slide.

    Parameters
    ----------
    page : Source
        An opened source (:func:`~stagekit.export.shot.open_source`).
    steps : {"all", "last"}
        ``all``: one page per position (stops completed, ``0..N``); ``last``: one per slide.

    Returns
    -------
    list of (int, int)
        1-based slide index and position.
    """
    if steps not in STEPS:
        raise ValueError(f"steps must be one of {', '.join(STEPS)}; got {steps!r}")
    if steps == "all":
        return page.positions()
    return [(i, last) for i, last in enumerate(page.steps, start=1)]


def _out_path(path: str | Path, suffix: str) -> Path:
    path = Path(path)
    if path.suffix.lower() != suffix:
        raise ValueError(f"the output must be a {suffix} file; got {str(path)!r}")
    return path


def _print_page(tab: Tab, page: Source, wanted: list[tuple[int, int]], timeout: float) -> bytes:
    """Print the ``?print=1`` page of a static source, keeping the pages of ``wanted``."""
    url, token = tab.mode_url(page.url, "print")
    tab.goto(url)
    ready = f"location.search.includes('_sk={token}') && window.__stagekit_ready === true"
    tab.wait(ready, timeout, f"the print page of {page.url} was not ready (window.__stagekit_ready never became true)")
    labels = tab.evaluate("[...document.querySelectorAll('.sk-print-page')].map((e) => e.dataset.skPage || '')")
    expected = [f"{s}/{p}" for s, p in page.positions()]
    if labels != expected:
        raise RuntimeError(
            f"the runtime printed {len(labels)} pages but the document has {len(expected)} positions "
            f"(pages {', '.join(labels[:12])}{' ...' if len(labels) > 12 else ''}); the runtime "
            "(stagekit/runtime or STAGEKIT_RUNTIME) does not count stops as this version of stagekit does"
        )
    keep = [f"{s}/{p}" for s, p in wanted]
    if keep != expected:
        tab.evaluate(
            "((keep) => { for (const e of document.querySelectorAll('.sk-print-page')) "
            "if (!keep.includes(e.dataset.skPage)) e.style.display = 'none'; return true; })"
            f"({json.dumps(keep)})"
        )
    tab.evaluate(_DRAWN, timeout=timeout)
    width, height = page.size
    return tab.print_pdf(width, height, timeout=max(timeout, 60.0))


def pdf(
    source: Any,
    path: str | Path,
    steps: str = "all",
    scale: float = 1.0,
    *,
    bake: Mapping | None = None,
    object: str | None = None,
    timeout: float = DEFAULT_TIMEOUT,
) -> Path:
    """Write a PDF of a deck: one page per position (or per slide), page size = canvas, text kept as text.

    Parameters
    ----------
    source : Deck or App or path or str
        A deck, a deck script ``.py``, a document ``.json``, a page ``.html``, a folder export or the
        ``http(s)://`` URL of a live server (as for :func:`~stagekit.shot`).
    path : path
        The ``.pdf`` to write.
    steps : {"all", "last"}, optional
        ``all``: a page for every position of every slide (stops completed, ``0..N``); ``last``: a
        page for the last position of each slide.
    scale : float, optional
        Device pixels per logical px for what is drawn in pixels (viewers, canvases, videos); text,
        SVG, plots and shapes stay vectors whatever it is.
    bake : dict, optional
        Param name -> samples for ``$live`` values (default: the deck's own ``bake``). Without
        either, a deck with live values is served live and each position printed from shot mode.
    object : str, optional
        Name of the deck in a script.
    timeout : float, optional
        Seconds to wait for Chrome and for the pages to be ready.

    Returns
    -------
    Path
        ``path``.

    Examples
    --------
    >>> from stagekit import Deck, Text
    >>> deck = Deck("Talk")
    >>> _ = deck.slide("Hello").add(Text("World"))
    >>> pdf(deck, "talk.pdf")  # doctest: +SKIP
    PosixPath('talk.pdf')
    """
    path = _out_path(path, ".pdf")
    if not 0.1 <= scale <= 8:
        raise ValueError(f"scale must be within 0.1..8; got {scale!r}")
    if steps not in STEPS:
        raise ValueError(f"steps must be one of {', '.join(STEPS)}; got {steps!r}")
    with open_source(source, bake=bake, object=object) as page, Browser(timeout=timeout) as browser:
        wanted = page_positions(page, steps)
        width, height = page.size
        title = str(page.data.get("title") or "")
        tab = browser.tab()
        tab.viewport(width, height, scale)
        if page.live:  # the print page does not talk to Python: print each position from shot mode
            parts = []
            for index, position in wanted:
                tab.load(page.url, index, position, timeout)
                tab.evaluate(_DRAWN, timeout=timeout)
                parts.append(tab.print_pdf(width, height, ranges="1", timeout=max(timeout, 60.0)))
            data = join_pdfs(parts, width, height, title=title)
        else:
            data = fit_pages(_print_page(tab, page, wanted, timeout), width, height)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return path


# ----------------------------------------------------------------------------------------------
# a minimal reader and writer for the PDF files Chrome prints
# ----------------------------------------------------------------------------------------------

_OBJ = re.compile(rb"(\d+)\s+(\d+)\s+obj\b")
_REF = re.compile(rb"(\d+)\s+(\d+)\s+R(?![A-Za-z0-9_])")
_PAGE = re.compile(rb"/Type\s*/Page(?![A-Za-z0-9_])")
_PAGES = re.compile(rb"/Type\s*/Pages(?![A-Za-z0-9_])")
_MEDIABOX = re.compile(rb"/MediaBox\s*\[([^\]]*)\]")


def read_pdf(data: bytes) -> tuple[dict[int, bytes], dict[str, int]]:
    """The objects of a PDF with a classic cross-reference table (as Chrome writes them).

    Parameters
    ----------
    data : bytes
        The file.

    Returns
    -------
    objects : dict of int to bytes
        Object number -> its body (what lies between ``N G obj`` and ``endobj``).
    trailer : dict of str to int
        ``Root`` and, when present, ``Info``: object numbers.
    """
    if not data.startswith(b"%PDF-"):
        raise ValueError("not a PDF file")
    found = re.search(rb"startxref\s+(\d+)\s+%%EOF\s*$", data[-1024:])
    if found is None:
        raise ValueError("no startxref at the end of the PDF")
    xref = int(found.group(1))
    if not data.startswith(b"xref", xref):
        raise ValueError("the PDF has no classic cross-reference table (an xref stream is not supported)")
    lines = data[xref:].split(b"trailer", 1)
    offsets: dict[int, int] = {}
    rows = lines[0].split()[1:]  # after "xref": "start count" headers, then "offset generation n|f" entries
    i = 0
    while i < len(rows):
        start, count = int(rows[i]), int(rows[i + 1])
        i += 2
        for k in range(count):
            offset, kind = int(rows[i + 3 * k]), rows[i + 3 * k + 2]
            if kind == b"n":
                offsets[start + k] = offset
        i += 3 * count
    trailer_text = lines[1] if len(lines) > 1 else b""
    if b"/Prev" in trailer_text.split(b"startxref")[0]:
        raise ValueError("the PDF has incremental updates (not supported)")
    trailer: dict[str, int] = {}
    for key in ("Root", "Info"):
        ref = re.search(rb"/" + key.encode() + rb"\s+(\d+)\s+\d+\s+R", trailer_text)
        if ref:
            trailer[key] = int(ref.group(1))
    if "Root" not in trailer:
        raise ValueError("the PDF trailer has no /Root")
    ends = sorted([*offsets.values(), xref])
    following = dict(zip(ends, ends[1:]))
    objects: dict[int, bytes] = {}
    for number, offset in offsets.items():
        end = following[offset]
        chunk = data[offset:end]
        header = _OBJ.match(chunk)
        if header is None or int(header.group(1)) != number:
            raise ValueError(f"object {number} is not at its cross-reference offset {offset}")
        body = chunk[header.end() :].rstrip()
        if not body.endswith(b"endobj"):
            raise ValueError(f"object {number} does not end with endobj")
        objects[number] = body[: -len(b"endobj")].strip(b"\r\n \t") + b"\n"
    return objects, trailer


def _skip_string(body: bytes, i: int) -> int:
    """Index after the literal string that starts at ``body[i] == '('``."""
    depth = 0
    n = len(body)
    while i < n:
        c = body[i]
        if c == 0x5C:  # backslash: the next byte is escaped
            i += 2
            continue
        if c == 0x28:
            depth += 1
        elif c == 0x29:
            depth -= 1
            if depth == 0:
                return i + 1
        i += 1
    return n


def rewrite_refs(body: bytes, change: Callable[[int], int]) -> bytes:
    """``body`` with every indirect reference ``n g R`` (outside strings and stream data) made ``change(n) 0 R``."""
    out = bytearray()
    i, n, depth = 0, len(body), 0
    while i < n:
        c = body[i]
        if c == 0x28:  # ( literal string )
            j = _skip_string(body, i)
            out += body[i:j]
            i = j
        elif c == 0x3C and body[i + 1 : i + 2] == b"<":
            out += b"<<"
            depth += 1
            i += 2
        elif c == 0x3C:  # <hex string>
            j = body.find(b">", i) + 1 or n
            out += body[i:j]
            i = j
        elif c == 0x3E and body[i + 1 : i + 2] == b">":
            out += b">>"
            depth -= 1
            i += 2
            if depth == 0:
                rest = body[i:]
                if rest.lstrip().startswith(b"stream"):  # the stream data is copied as it is
                    out += rest
                    break
        elif 0x30 <= c <= 0x39 and (i == 0 or body[i - 1] in b" \t\r\n[]<>"):
            match = _REF.match(body, i)
            if match:
                out += b"%d 0 R" % change(int(match.group(1)))
                i = match.end()
            else:
                out.append(c)
                i += 1
        else:
            out.append(c)
            i += 1
    return bytes(out)


def _refs(body: bytes) -> list[int]:
    found: list[int] = []

    def note(number: int) -> int:
        found.append(number)
        return number

    rewrite_refs(body, note)
    return found


_STREAM = re.compile(rb">>\s*stream(?:\r\n|\n|\r)")


def _dictionary(body: bytes) -> bytes:
    """The part of an object before its stream data."""
    match = _STREAM.search(body)
    return body if match is None else body[: match.start() + 2]


def write_pdf(objects: dict[int, bytes], root: int, info: int | None = None) -> bytes:
    """A PDF file of ``objects`` (number -> body) with a classic cross-reference table.

    Parameters
    ----------
    objects : dict of int to bytes
        Object bodies (without ``N G obj`` / ``endobj``).
    root : int
        The catalog.
    info : int, optional
        The document information dictionary.

    Returns
    -------
    bytes
    """
    out = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets: dict[int, int] = {}
    for number in sorted(objects):
        offsets[number] = len(out)
        out += b"%d 0 obj\n" % number + objects[number].rstrip(b"\r\n") + b"\nendobj\n"
    size = max(objects) + 1
    xref = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % size
    for number in range(1, size):
        out += b"%010d 00000 n \n" % offsets[number] if number in offsets else b"0000000000 65535 f \n"
    out += b"trailer\n<</Size %d\n/Root %d 0 R" % (size, root)
    if info is not None:
        out += b"\n/Info %d 0 R" % info
    out += b">>\nstartxref\n%d\n%%%%EOF\n" % xref
    return bytes(out)


def _number(value: float) -> bytes:
    text = f"{value:.4f}".rstrip("0").rstrip(".")
    return (text if text not in ("", "-0") else "0").encode()


def _fit_box(body: bytes, width: int, height: int) -> bytes:
    """Correct a page's /MediaBox to the canvas (``width`` x ``height`` px) when Chrome rounded it.

    The content is drawn from the top of the box, so the box keeps its top edge and loses the
    rounding at the bottom (and at the right)."""
    match = _MEDIABOX.search(body)
    if match is None:
        return body
    try:
        x0, y0, x1, y1 = (float(v) for v in match.group(1).split())
    except ValueError:
        return body
    w, h = width * PT_PER_PX, height * PT_PER_PX
    if (x1 - x0, y1 - y0) == (w, h) or abs(x1 - x0 - w) > 2 or abs(y1 - y0 - h) > 2:
        return body
    box = b" ".join(_number(v) for v in (x0, y1 - h, x0 + w, y1))
    return body[: match.start()] + b"/MediaBox [" + box + b"]" + body[match.end() :]


def _is_page(body: bytes) -> bool:
    head = _dictionary(body)
    return bool(_PAGE.search(head)) and not _PAGES.search(head)


def fit_pages(data: bytes, width: int, height: int) -> bytes:
    """``data`` with the media box of every page set to the canvas, ``width`` x ``height`` px (see the module)."""
    objects, trailer = read_pdf(data)
    for number, body in objects.items():
        if _is_page(body):
            objects[number] = _fit_box(body, width, height)
    return write_pdf(objects, trailer["Root"], trailer.get("Info"))


def page_count(data: bytes) -> int:
    """The number of pages of a PDF (its page objects)."""
    objects, _ = read_pdf(data)
    return sum(1 for body in objects.values() if _is_page(body))


def _page_numbers(objects: dict[int, bytes], node: int) -> list[int]:
    head = _dictionary(objects[node])
    if not _PAGES.search(head):
        return [node]
    kids = re.search(rb"/Kids\s*\[([^\]]*)\]", head)
    out: list[int] = []
    for ref in _REF.finditer(kids.group(1) if kids else b""):
        out += _page_numbers(objects, int(ref.group(1)))
    return out


def _text_string(text: str) -> bytes:
    """A PDF text string: UTF-16BE with a byte order mark, as hex."""
    return b"<FEFF" + text.encode("utf-16-be").hex().upper().encode() + b">"


def join_pdfs(parts: list[bytes], width: int, height: int, title: str = "") -> bytes:
    """One PDF of the pages of ``parts`` in order, each page's box set to the canvas.

    Only what the pages use is kept (their content, resources, fonts and annotations); the
    documents' own catalogs, page trees, outlines and structure trees are dropped.

    Parameters
    ----------
    parts : list of bytes
        PDF files printed by Chrome.
    width, height : int
        The canvas in px.
    title : str, optional
        The document title.

    Returns
    -------
    bytes
    """
    if not parts:
        raise ValueError("join_pdfs needs at least one PDF")
    pages_id, catalog_id, info_id = 1, 2, 3
    joined: dict[int, bytes] = {}
    kids: list[int] = []
    following = 4
    for data in parts:
        objects, trailer = read_pdf(data)
        catalog = _dictionary(objects[trailer["Root"]])
        tree = re.search(rb"/Pages\s+(\d+)\s+\d+\s+R", catalog)
        if tree is None:
            raise ValueError("a PDF catalog has no /Pages")
        pages = _page_numbers(objects, int(tree.group(1)))
        for number in pages:  # every page points at the joined page tree (object 0 stands for it here)
            objects[number] = re.sub(rb"/Parent\s+\d+\s+\d+\s+R", b"/Parent 0 0 R", objects[number], count=1)
            objects[number] = _fit_box(objects[number], width, height)
        keep: list[int] = []
        seen = {0}
        todo = list(pages)
        while todo:  # what the pages use
            number = todo.pop()
            if number in seen or number not in objects:
                continue
            seen.add(number)
            keep.append(number)
            todo += _refs(objects[number])
        mapping = {0: pages_id}
        for number in sorted(keep):
            mapping[number] = following
            following += 1
        for number in keep:
            joined[mapping[number]] = rewrite_refs(objects[number], lambda n, m=mapping: m.get(n, 0))
        kids += [mapping[number] for number in pages]
    joined[pages_id] = (
        b"<</Type /Pages\n/Count %d\n/Kids [" % len(kids) + b" ".join(b"%d 0 R" % k for k in kids) + b"]>>\n"
    )
    joined[catalog_id] = b"<</Type /Catalog\n/Pages %d 0 R>>\n" % pages_id
    joined[info_id] = b"<</Title " + _text_string(title) + b"\n/Producer (stagekit)>>\n"
    return write_pdf(joined, catalog_id, info_id)
