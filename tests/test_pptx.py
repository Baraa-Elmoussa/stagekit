"""PowerPoint export (WP14): one full-bleed picture per position, notes, alt text; python-pptx is optional."""

import os
import subprocess
import sys
import textwrap
import zipfile

import pytest

import stagekit as sk
from stagekit.export.pptx import pptx
from stagekit.export.pptx import slide_size
from stagekit.export.shot import chrome_available

headless = pytest.mark.skipif(not chrome_available(), reason="no Chrome or Chromium found (set STAGEKIT_CHROME)")


def talk():
    deck = sk.Deck("Talk")
    s = deck.slide("Intro", notes="Say hello.\nThen wait.")
    s.add(sk.Text("Hello", name="hello"))
    s.step(s["hello"].set(opacity=0.3))
    s.step(s["hello"].set(opacity=0.6), trigger="after")  # same stop: positions count stops
    deck.slide("", notes="").add(sk.Text("untitled"))
    return deck


def test_slide_size():
    assert slide_size(1600, 900) == (12192000, 6858000)  # 13.333 x 7.5 in
    assert slide_size(1280, 720) == slide_size(1600, 900)
    w, h = slide_size(400, 4000)  # 10:1 would be 133 in tall: scaled down to 56 in
    assert h == 56 * 914400 and w == round(56 * 914400 / 10)
    w, h = slide_size(4000, 100)  # 0.33 in tall: scaled up to 1 in
    assert h == 914400 and w == 40 * 914400


def test_without_python_pptx_one_clear_error(tmp_path, monkeypatch):
    monkeypatch.setitem(sys.modules, "pptx", None)
    with pytest.raises(ImportError, match=r'python-pptx.*stagekit\[pptx\].*pip install "stagekit\[pptx\]"'):
        pptx(talk(), tmp_path / "talk.pptx")
    with pytest.raises(ValueError, match=r"\.pptx"):
        pptx(talk(), tmp_path / "talk.ppt")


def test_the_core_does_not_import_pptx():
    code = "import sys, stagekit, stagekit.export.pptx; print('pptx' in sys.modules, 'lxml' in sys.modules)"
    result = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=60)
    assert result.returncode == 0, result.stderr
    assert result.stdout.split() == ["False", "False"]


@headless
def test_pictures_notes_and_alt_text(tmp_path):
    module = pytest.importorskip("pptx")
    out = pptx(talk(), tmp_path / "talk.pptx")
    presentation = module.Presentation(str(out))
    assert (presentation.slide_width, presentation.slide_height) == (12192000, 6858000)
    assert presentation.core_properties.title == "Talk"
    slides = list(presentation.slides)
    assert len(slides) == 3  # Intro: positions 0 and 1 (two steps, one stop); the untitled slide: 0
    for slide, alt in zip(slides, ["Intro", "Intro", "Talk, slide 2"]):
        (shape,) = list(slide.shapes)
        assert shape.shape_type == module.enum.shapes.MSO_SHAPE_TYPE.PICTURE
        assert (shape.left, shape.top, shape.width, shape.height) == (0, 0, 12192000, 6858000)
        assert shape._element.nvPicPr.cNvPr.get("descr") == alt
        assert shape.image.size == (3200, 1800)  # scale 2
    assert [s.notes_slide.notes_text_frame.text for s in slides[:2]] == ["Say hello.\nThen wait."] * 2  # plain text
    assert not slides[2].has_notes_slide
    with zipfile.ZipFile(out) as archive:  # the notes master is listed (Quick Look hangs otherwise)
        listed = archive.read("ppt/presentation.xml").decode()
    assert "<p:sldMasterIdLst>" in listed and listed.index("<p:notesMasterIdLst>") > listed.index("<p:sldMasterIdLst>")
    assert slides[0].shapes[0].image.blob != slides[1].shapes[0].image.blob  # the step is visible
    last = module.Presentation(str(pptx(talk(), tmp_path / "last.pptx", steps="last", scale=1)))
    assert len(last.slides) == 2 and last.slides[0].shapes[0].image.size == (1600, 900)


def test_notes_are_plain_text_and_xml_safe():
    from stagekit.export.pptx import notes_text
    from stagekit.export.pptx import xml_text

    assert xml_text("Results\x0c(page)\x00 tab\tand\nline\ufffe") == "Results(page) tab\tand\nline"
    markdown = (
        "# The point\n\nSay **hello** and *wait*; then __stress__ ~~this~~.\n\n"
        "- first item with `code`\n- second, see [the paper](https://example.org)\n1. numbered\n\n"
        "> quoted\n\nKeep $x_1 * x_2$ and $$\\sum_{k} a_k$$ as written, snake_case_names too, and 2*3."
    )
    assert notes_text(markdown) == (
        "The point\n\nSay hello and wait; then stress this.\n\n"
        "- first item with code\n- second, see the paper (https://example.org)\n1. numbered\n\n"
        "quoted\n\nKeep $x_1 * x_2$ and $$\\sum_{k} a_k$$ as written, snake_case_names too, and 2*3."
    )


@headless
def test_control_characters_and_markdown_notes(tmp_path):
    module = pytest.importorskip("pptx")
    deck = sk.Deck("Ctrl\x0b deck")
    s = deck.slide("Results\x0c(page break pasted from a PDF)", notes="Say **this**\x07 first:\n\n- one\n- two")
    s.add(sk.Text("x", name="x"))
    out = pptx(deck, tmp_path / "ctrl.pptx", scale=0.5)
    presentation = module.Presentation(str(out))
    (slide,) = presentation.slides
    assert slide.shapes[0]._element.nvPicPr.cNvPr.get("descr") == "Results(page break pasted from a PDF)"
    assert slide.notes_slide.notes_text_frame.text == "Say this first:\n\n- one\n- two"
    assert presentation.core_properties.title == "Ctrl deck"


@headless
def test_cli_pptx(tmp_path):
    pytest.importorskip("pptx")
    script = """
    import stagekit as sk
    deck = sk.Deck("cli pptx", size=(800, 600))
    s = deck.slide("Square-ish", notes="notes here")
    s.add(sk.Text("one", name="one"))
    s.step(s["one"].set(opacity=0.3))
    """
    (tmp_path / "deck.py").write_text(textwrap.dedent(script), encoding="utf-8")
    result = subprocess.run(
        [sys.executable, "-m", "stagekit", "pptx", "deck.py", "--scale", "1"],
        cwd=tmp_path,
        capture_output=True,
        text=True,
        timeout=180,
        env={**os.environ},
    )
    assert result.returncode == 0, result.stderr
    assert "wrote deck.pptx" in result.stderr and "2 slides" in result.stderr
    import pptx as module

    presentation = module.Presentation(str(tmp_path / "deck.pptx"))
    assert presentation.slide_width * 600 == presentation.slide_height * 800
    assert len(presentation.slides) == 2
