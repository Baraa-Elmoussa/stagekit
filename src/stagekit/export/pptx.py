"""PowerPoint export (WP14): one full-bleed picture per position (or per slide).

Each position is opened in the runtime's shot mode (``?shot=1#/<slide>/<position>``, as ``shot``
does) and screenshotted at ``scale`` device pixels per logical px. Every picture becomes one
PowerPoint slide: the picture fills it, the slide size has the canvas's aspect ratio (13.333 in
wide, PowerPoint's widescreen width, unless that makes it taller than PowerPoint allows), the
stagekit slide's notes become the speaker notes, and its title becomes the picture's alt text. The
file is written with ``python-pptx``, the optional extra ``stagekit[pptx]``; it is imported only
when a file is written, so the core still needs numpy only.
"""

from __future__ import annotations

import io
import re
from collections.abc import Mapping
from pathlib import Path
from typing import Any

from .pdf import STEPS
from .pdf import _out_path
from .pdf import page_positions
from .shot import DEFAULT_TIMEOUT
from .shot import Browser
from .shot import open_source

__all__ = ["pptx", "slide_size", "notes_text", "xml_text"]

PPTX_INSTALL = 'python -m pip install "stagekit[pptx]"'
"""How to install what the PowerPoint export needs."""

EMU_PER_INCH = 914400
WIDE = 12192000
"""PowerPoint's widescreen slide width (13.333 in) in EMU."""
_MIN, _MAX = EMU_PER_INCH, 56 * EMU_PER_INCH  # PowerPoint's limits on a slide side: 1 to 56 in


def _module() -> Any:
    try:
        import pptx as module
    except ImportError:
        raise ImportError(
            f"the PowerPoint export needs python-pptx, the optional extra stagekit[pptx]: {PPTX_INSTALL}"
        ) from None
    return module


_XML_ILLEGAL = re.compile("[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff\ud800-\udfff]")


def xml_text(text: str) -> str:
    r"""``text`` without the characters XML 1.0 cannot hold (control characters other than tab, line feed
    and carriage return; a form feed pasted from a PDF, for one), which would make the file unwritable.

    Examples
    --------
    >>> xml_text("Results\x0c(page 2)")
    'Results(page 2)'
    """
    return _XML_ILLEGAL.sub("", text)


def notes_text(markdown: str) -> str:
    r"""Speaker notes as plain text: the Markdown of a slide's notes without its markup.

    Emphasis markers (``**``, ``*``, ``__``, ``_``, ``~~``), code backticks, heading and quote
    markers are removed, links become ``text (url)``, list items stay one per line with their
    ``-`` or number; math (``$...$``, ``$$...$$``) is left as written, and so are characters
    XML cannot hold (removed, :func:`xml_text`).

    Examples
    --------
    >>> notes_text("Say **hello** to $x_1$:\n\n- one\n- `two`")
    'Say hello to $x_1$:\n\n- one\n- two'
    """
    kept: list[str] = []

    def keep(match: re.Match) -> str:
        kept.append(match.group(0))
        return f"\x00{len(kept) - 1}\x00"

    text = xml_text(markdown).replace("\r\n", "\n")
    # math and escapes are left as written: set them aside while the markup goes
    text = re.sub(r"\$\$.+?\$\$|(?<![\\$])\$(?!\s)[^$\n]+?(?<!\s)\$|\\[\\`*_{}\[\]()#+\-.!~$]", keep, text, flags=re.S)
    text = re.sub(r"`+([^`]*?)`+", lambda m: m.group(1), text)  # code spans: their text
    text = re.sub(
        r"!?\[([^\]]*)\]\(([^)\s]*)[^)]*\)",
        lambda m: f"{m.group(1)} ({m.group(2)})" if m.group(2) else m.group(1),
        text,
    )
    text = re.sub(r"^[ \t]{0,3}#{1,6}[ \t]+(.*?)[ \t]*#*[ \t]*$", r"\1", text, flags=re.M)  # headings
    text = re.sub(r"^[ \t]{0,3}>[ \t]?", "", text, flags=re.M)  # quotes
    text = re.sub(r"^[ \t]{0,3}([-*_])([ \t]*\1){2,}[ \t]*$", "", text, flags=re.M)  # rules
    text = re.sub(r"(\*\*|__)(?=\S)(.+?)(?<=\S)\1", r"\2", text)  # strong
    text = re.sub(r"~~(?=\S)(.+?)(?<=\S)~~", r"\1", text)  # strikethrough
    text = re.sub(r"(?<![\w*])\*(?=\S)([^*\n]+?)(?<=\S)\*(?![\w*])", r"\1", text)  # *emphasis*
    text = re.sub(r"(?<![\w_])_(?=\S)([^_\n]+?)(?<=\S)_(?![\w_])", r"\1", text)  # _emphasis_

    def restore(match: re.Match) -> str:
        piece = kept[int(match.group(1))]
        return piece[1:] if piece.startswith("\\") and len(piece) == 2 else piece  # an escape: its character

    return re.sub(r"\x00(\d+)\x00", restore, text).strip()


def slide_size(width: int, height: int) -> tuple[int, int]:
    """The PowerPoint slide size, in EMU, of a ``width`` x ``height`` px canvas.

    13.333 in wide (PowerPoint's widescreen width) with the canvas's aspect ratio, scaled down when
    a side would be longer than PowerPoint's 56 in, and up when it would be shorter than 1 in.

    Examples
    --------
    >>> slide_size(1600, 900)
    (12192000, 6858000)
    >>> slide_size(1000, 1000)
    (12192000, 12192000)
    """
    w, h = float(WIDE), WIDE * height / width
    if max(w, h) > _MAX:
        factor = _MAX / max(w, h)
    elif min(w, h) < _MIN:
        factor = _MIN / min(w, h)
    else:
        factor = 1.0
    return round(w * factor), round(h * factor)


def _blank_layout(presentation: Any) -> Any:
    for layout in presentation.slide_layouts:
        if layout.name == "Blank":
            return layout
    return presentation.slide_layouts[len(presentation.slide_layouts) - 1]


def _list_notes_master(presentation: Any) -> None:
    """List the notes master in ``presentation.xml`` (``<p:notesMasterIdLst>``, after the slide masters).

    python-pptx relates the notes master to the presentation when it makes the first notes slide but
    does not list it; PowerPoint does not mind, the schema wants the list, and macOS Quick Look hangs
    on a file without it.
    """
    from lxml import etree
    from pptx.opc.constants import RELATIONSHIP_TYPE
    from pptx.oxml.ns import qn

    root = presentation._element
    rid = next((k for k, rel in presentation.part.rels.items() if rel.reltype == RELATIONSHIP_TYPE.NOTES_MASTER), None)
    masters = root.find(qn("p:sldMasterIdLst"))
    if rid is None or masters is None or root.find(qn("p:notesMasterIdLst")) is not None:
        return
    listed = etree.Element(qn("p:notesMasterIdLst"))
    etree.SubElement(listed, qn("p:notesMasterId")).set(qn("r:id"), rid)
    masters.addnext(listed)


def pptx(
    source: Any,
    path: str | Path,
    steps: str = "all",
    scale: float = 2.0,
    *,
    bake: Mapping | None = None,
    object: str | None = None,
    timeout: float = DEFAULT_TIMEOUT,
) -> Path:
    """Write a PowerPoint file: one full-bleed picture per position (or per slide), notes as speaker notes.

    Needs ``python-pptx``: ``python -m pip install "stagekit[pptx]"``. The pictures are screenshots
    of the runtime's shot mode, so what PowerPoint shows is exactly what ``shot`` gives; nothing is
    editable or animated in PowerPoint. Each picture's alt text is its slide's title (for a slide
    without one: the deck's title and the slide number).

    Parameters
    ----------
    source : Deck or App or path or str
        A deck, a deck script ``.py``, a document ``.json``, a page ``.html``, a folder export or the
        ``http(s)://`` URL of a live server (as for :func:`~stagekit.shot`).
    path : path
        The ``.pptx`` to write.
    steps : {"all", "last"}, optional
        ``all``: a picture for every position of every slide (stops completed, ``0..N``);
        ``last``: one for the last position of each slide.
    scale : float, optional
        Device pixels per logical px of the pictures (2: a 1600 x 900 canvas gives 3200 x 1800).
    bake : dict, optional
        Param name -> samples for ``$live`` values (default: the deck's own ``bake``; without
        either, a deck with live values is served live).
    object : str, optional
        Name of the deck in a script.
    timeout : float, optional
        Seconds to wait for Chrome and for each position to be ready.

    Returns
    -------
    Path
        ``path``.

    Examples
    --------
    >>> from stagekit import Deck, Text
    >>> deck = Deck("Talk")
    >>> _ = deck.slide("Hello", notes="Say hello.").add(Text("World"))
    >>> pptx(deck, "talk.pptx")  # doctest: +SKIP
    PosixPath('talk.pptx')
    """
    path = _out_path(path, ".pptx")
    if steps not in STEPS:
        raise ValueError(f"steps must be one of {', '.join(STEPS)}; got {steps!r}")
    if not 0.1 <= scale <= 8:
        raise ValueError(f"scale must be within 0.1..8; got {scale!r}")
    module = _module()  # before Chrome starts: a missing extra is the first thing said
    from pptx.util import Emu

    presentation = module.Presentation()
    with open_source(source, bake=bake, object=object) as page, Browser(timeout=timeout) as browser:
        width, height = page.size
        slide_w, slide_h = slide_size(width, height)
        presentation.slide_width = Emu(slide_w)
        presentation.slide_height = Emu(slide_h)
        title = xml_text(str(page.data.get("title") or ""))
        presentation.core_properties.title = title
        layout = _blank_layout(presentation)
        tab = browser.tab()
        tab.viewport(width, height, scale)
        for index, position in page_positions(page, steps):
            tab.load(page.url, index, position, timeout)
            picture = tab.capture(width, height)
            data = page.data["slides"][index - 1]
            slide = presentation.slides.add_slide(layout)
            for placeholder in list(slide.placeholders):
                placeholder.element.getparent().remove(placeholder.element)
            shape = slide.shapes.add_picture(io.BytesIO(picture), 0, 0, Emu(slide_w), Emu(slide_h))
            shape.name = xml_text(f"{data['name']} {position}")
            alt = xml_text(str(data.get("title") or "")) or (f"{title}, slide {index}" if title else f"Slide {index}")
            shape._element.nvPicPr.cNvPr.set("descr", alt)
            notes = notes_text(str(data.get("notes") or ""))
            if notes:
                slide.notes_slide.notes_text_frame.text = notes
    _list_notes_master(presentation)
    path.parent.mkdir(parents=True, exist_ok=True)
    presentation.save(str(path))
    return path
