"""PDF export (WP14): the print page printed by headless Chrome; the small PDF reader and joiner."""

import os
import subprocess
import sys
import textwrap
import zlib

import pytest

import make_fixtures
import pdftext
import stagekit as sk
from conftest import FIXTURES
from stagekit.export.pdf import fit_pages
from stagekit.export.pdf import join_pdfs
from stagekit.export.pdf import pdf
from stagekit.export.pdf import read_pdf
from stagekit.export.pdf import rewrite_refs
from stagekit.export.pdf import write_pdf
from stagekit.export.shot import chrome_available

headless = pytest.mark.skipif(not chrome_available(), reason="no Chrome or Chromium found (set STAGEKIT_CHROME)")


def one_page_pdf(text: str, height: float = 675.12) -> bytes:
    """A PDF like Chrome's: a catalog, a page tree, a page with a font (a ToUnicode map) and a content stream."""
    codes = bytes(range(1, len(text) + 1))
    cmap = b"beginbfchar\n" + b"".join(b"<%02X> <%04X>\n" % (c, ord(ch)) for c, ch in zip(codes, text)) + b"endbfchar"
    content = zlib.compress(b"BT\n/F1 24 Tf\n<" + codes.hex().upper().encode() + b"> Tj\nET")
    stream = lambda data: b"<</Filter /FlateDecode\n/Length %d>> stream\n" % len(data) + data + b"\nendstream"  # noqa: E731
    objects = {
        1: b"<</Title (a title with 9 0 R inside)>>",
        2: b"<</Type /Page\n/Resources <</Font <</F1 5 0 R>>>>\n/MediaBox [0 0 1200 %s]\n" % str(height).encode()
        + b"/Contents 4 0 R\n/Parent 3 0 R>>",
        3: b"<</Type /Pages\n/Count 1\n/Kids [2 0 R]>>",
        4: stream(content),
        5: b"<</Type /Font\n/Subtype /Type3\n/ToUnicode 6 0 R>>",
        6: stream(zlib.compress(cmap)),
        7: b"<</Type /Catalog\n/Pages 3 0 R>>",
    }
    return write_pdf(objects, root=7, info=1)


def test_rewrite_refs_leaves_strings_and_streams_alone():
    body = b"<</A 1 0 R\n/S (1 0 R \\) 2 0 R)\n/H <0102>\n/K [2 0 R 3 0 R]\n/F12 4 0 R>> stream\n1 0 R\nendstream"
    out = rewrite_refs(body, lambda n: n + 10)
    assert out == (
        b"<</A 11 0 R\n/S (1 0 R \\) 2 0 R)\n/H <0102>\n/K [12 0 R 13 0 R]\n/F12 14 0 R>> stream\n1 0 R\nendstream"
    )


def test_read_write_fit_and_join():
    one, two = one_page_pdf("First"), one_page_pdf("Second")
    objects, trailer = read_pdf(one)
    assert trailer == {"Root": 7, "Info": 1} and set(objects) == set(range(1, 8))
    assert pdftext.page_sizes(one) == [(1200.0, 675.12)]
    fitted = fit_pages(one, 1600, 900)  # Chrome's rounding of 900 px to 1/300 in is undone, the top kept
    assert pdftext.page_sizes(fitted) == [(1200.0, 675.0)] and b"/MediaBox [0 0.12 1200 675.12]" in fitted
    assert pdftext.page_texts(fitted) == ["First"]
    assert fit_pages(one_page_pdf("x", height=500), 1600, 900).count(b"/MediaBox [0 0 1200 500]") == 1  # not ours
    joined = join_pdfs([one, two, one], 1600, 900, title="Talk é")
    assert pdftext.page_texts(joined) == ["First", "Second", "First"]
    assert pdftext.page_sizes(joined) == [(1200.0, 675.0)] * 3
    objects, trailer = read_pdf(joined)
    assert "Talk é".encode("utf-16-be").hex().upper().encode() in objects[trailer["Info"]]
    assert not any(b"a title with" in body for body in objects.values())  # the parts' own info dictionaries
    with pytest.raises(ValueError, match="not a PDF"):
        read_pdf(b"hello")


def test_arguments_are_checked_before_chrome(tmp_path):
    deck = sk.Deck()
    deck.slide().add(sk.Text("x"))
    with pytest.raises(ValueError, match=r"\.pdf"):
        pdf(deck, tmp_path / "x.png")
    with pytest.raises(ValueError, match="steps must be one of all, last"):
        pdf(deck, tmp_path / "x.pdf", steps="first")


@headless
def test_one_page_per_position_canvas_sized_with_text(tmp_path):
    deck = make_fixtures.steps()
    out = pdf(deck, tmp_path / "steps.pdf")
    data = out.read_bytes()
    positions = [(i + 1, k) for i, slide in enumerate(deck.slides) for k in range(len(slide.steps) + 1)]
    assert len(positions) == 6
    assert pdftext.page_sizes(data) == [(1200.0, 675.0)] * 6  # 1600 x 900 px = 1200 x 675 pt
    texts = pdftext.page_texts(data)
    assert all(t.startswith("Steps") for t in texts[:4]) and all(t.startswith("Next") for t in texts[4:])
    last = pdf(deck, tmp_path / "last.pdf", steps="last").read_bytes()
    assert pdftext.page_texts(last) == [texts[3], texts[5]]


@headless
def test_stops_are_pages(tmp_path):
    """timing.json: 11 steps on three slides, but 7 positions (stops), so 7 pages."""
    try:
        data = pdf(FIXTURES / "timing.json", tmp_path / "timing.pdf").read_bytes()
    except RuntimeError as error:
        if "does not count stops" in str(error):
            pytest.skip("the runtime in use predates stops (rebuild it, or set STAGEKIT_RUNTIME)")
        raise
    assert len(pdftext.page_sizes(data)) == 7
    assert pdftext.page_texts(data)[0].startswith("Chains")


@headless
def test_viewers_are_drawn_and_scale(tmp_path):
    data = pdf(make_fixtures.element_viewer(), tmp_path / "viewer.pdf", steps="last").read_bytes()
    (image,) = [i for i in pdftext.images(data) if len(i[2]) == i[0] * i[1] * 3]  # the viewer, RGB
    width, height, pixels = image
    assert len(set(pixels)) > 20, "the viewer was printed blank"
    sharp = pdf(make_fixtures.element_viewer(), tmp_path / "sharp.pdf", steps="last", scale=2).read_bytes()
    (big,) = [i for i in pdftext.images(sharp) if len(i[2]) == i[0] * i[1] * 3]
    assert abs(big[0] - 2 * width) <= 2 and abs(big[1] - 2 * height) <= 2  # device pixels, rounded


@headless
def test_live_values_through_a_live_server(tmp_path):
    rise = sk.Slider("rise", 0.5, 2.0, value=1.0)
    app = sk.App(sk.Text(sk.computed(lambda rise: f"rise is {rise}", rise=rise), name="t"), controls=[rise])
    data = pdf(app, tmp_path / "live.pdf").read_bytes()
    (text,) = pdftext.page_texts(data)
    assert "riseis1.0" in text.replace(" ", "")
    assert pdftext.page_sizes(data) == [(1200.0, 675.0)]


@headless
def test_pypdf_reads_it(tmp_path):
    pypdf = pytest.importorskip("pypdf")
    out = pdf(make_fixtures.steps(), tmp_path / "steps.pdf")
    reader = pypdf.PdfReader(str(out))
    assert len(reader.pages) == 6
    assert float(reader.pages[0].mediabox.width) == 1200 and float(reader.pages[0].mediabox.height) == 675
    assert "Steps" in reader.pages[0].extract_text()


@headless
def test_cli_pdf(tmp_path):
    script = """
    import stagekit as sk
    rise = sk.Slider("rise", 0.5, 2.0, value=1.0)
    deck = sk.Deck("cli pdf", bake={"rise": 4})
    s = deck.slide("First")
    s.add(sk.Text(sk.computed(lambda rise: f"rise {rise:.2f}", rise=rise), name="t"), sk.Controls(rise))
    s.step(s["t"].set(opacity=0.3))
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

    result = run("pdf", "deck.py", "-o", "deck.pdf", "--param", "rise=1.5")
    assert result.returncode == 0, result.stderr
    assert "wrote deck.pdf" in result.stderr and "3 pages" in result.stderr
    texts = pdftext.page_texts((tmp_path / "deck.pdf").read_bytes())
    assert len(texts) == 3 and "rise1.50" in texts[0].replace(" ", "")
    result = run("pdf", "deck.py", "--steps", "last")
    assert result.returncode == 0, result.stderr
    assert len(pdftext.page_sizes((tmp_path / "deck.pdf").read_bytes())) == 2  # default output: <stem>.pdf
    result = run("pdf", "deck.py", "-o", "x.pdf", "--param", "nope=1")
    assert result.returncode == 1 and "no param 'nope'" in result.stderr
