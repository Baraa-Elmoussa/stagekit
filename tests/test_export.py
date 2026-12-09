"""Static export (WP6): single file, folder, media, live values, notebook display, show()."""

import base64
import html
import json
import re
import struct
import zlib

import numpy as np
import pytest

import make_fixtures
import stagekit as sk
from stagekit.export.html import embed_json
from stagekit.export.html import notebook_html
from stagekit.export.html import read_page_document
from stagekit.export.html import render_page
from stagekit.export.html import runtime_files
from stagekit.export.html import save_html
from stagekit.export.html import size_text
from stagekit.export.html import static_document
from stagekit.scene.buffers import BufferStore
from stagekit.server.script import loading_script
from stagekit.validate import validate_document


def tiny_png(path):
    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    raw = b"\0\x80\x80"
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 2, 1, 8, 0, 0, 0, 0))
    png += chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b"")
    path.write_bytes(png)
    return path


def live_app():
    rise = sk.Slider("rise", 0.5, 2.0, value=1.0)
    return sk.App(sk.Text(sk.computed(lambda rise: f"rise {rise}", rise=rise), name="caption"), controls=[rise])


def test_single_file_round_trip(tmp_path, capsys):
    deck = make_fixtures.rigid_bodies()
    path = save_html(deck, tmp_path / "talk.html")
    assert path == tmp_path / "talk.html"
    out = capsys.readouterr().out
    assert f"talk.html ({size_text(path.stat().st_size)})" in out  # the real size, in B, KB or MB
    text = path.read_text(encoding="utf-8")
    assert text.startswith("<!DOCTYPE html>")
    data = read_page_document(path)
    expected = deck.document().to_dict()
    assert data == expected
    assert validate_document(data) == []
    store = BufferStore.from_json(data["buffers"])
    assert len(store) == len(expected["buffers"])
    # runtime inlined: a <style> and a classic <script> after the document, nothing linked
    js, css = runtime_files()
    assert text.index('id="stagekit-document"') < text.index("<script>")
    assert "<link" not in text and "<script src=" not in text
    assert css[:200] in text


def test_embedded_json_escapes_closing_tags(tmp_path):
    deck = sk.Deck("a </script> title")
    deck.slide().add(sk.Text("</script><script>alert(1)</script> <!-- x", name="t"))
    path = save_html(deck, tmp_path / "x.html", quiet=True)
    text = path.read_text(encoding="utf-8")
    block = re.search(r'id="stagekit-document">(.*?)</script>', text, flags=re.DOTALL).group(1)
    assert "</" not in block and "<!--" not in block
    data = json.loads(block)
    assert data["slides"][0]["root"]["children"][0]["props"]["text"].startswith("</script>")
    assert "<title>a &lt;/script&gt; title</title>" in text
    assert json.loads(embed_json({"a": "</b>"})) == {"a": "</b>"}


def test_page_references_no_network(tmp_path):
    with pytest.warns(UserWarning, match="photo.png"):  # the fixture's relative image does not exist
        path = save_html(make_fixtures.element_image(), tmp_path / "img.html", quiet=True)
    text = path.read_text(encoding="utf-8")
    shell = re.sub(r"<script.*?</script>|<style>.*?</style>", "", text, flags=re.DOTALL)
    assert not re.search(r"(src|href)=[\"']?(https?:)?//", shell)
    assert not re.search(r"url\((?!data:)", runtime_files()[1])


def test_folder_export_writes_referenced_buffers(tmp_path, capsys):
    deck = make_fixtures.element_viewer()
    index = save_html(deck, tmp_path / "talk", single_file=False)
    assert index == tmp_path / "talk" / "index.html"
    assert str(tmp_path / "talk") in capsys.readouterr().out
    data = read_page_document(index)
    assert data["buffers"], "the fixture has buffers"
    for key, entry in data["buffers"].items():
        assert entry["url"] == f"buffers/{key}.bin"
        file = tmp_path / "talk" / entry["url"]
        assert file.is_file()
    store = BufferStore.from_json(data["buffers"], base_path=tmp_path / "talk")
    original = deck.document()
    for key in store:
        assert np.array_equal(store.get(key), original.buffers.get(key))
    assert (tmp_path / "talk" / "runtime" / "index.js").is_file()
    text = index.read_text(encoding="utf-8")
    assert 'href="runtime/index.css"' in text and 'src="runtime/index.js"' in text


def test_export_paths_are_checked(tmp_path):
    deck = make_fixtures.element_text()
    with pytest.raises(ValueError, match="single-file export is an .html file"):
        save_html(deck, tmp_path / "talk", quiet=True)
    with pytest.raises(ValueError, match="path is the folder"):
        save_html(deck, tmp_path / "talk.html", single_file=False, quiet=True)


def test_local_media_are_embedded_or_copied(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    tiny_png(tmp_path / "fig.png")
    deck = sk.Deck("media")
    deck.slide().add(sk.Image("fig.png", embed=False, name="fig"), sk.Image("missing.png", embed=False, name="gone"))
    with pytest.warns(UserWarning, match="missing.png"):
        page = save_html(deck, tmp_path / "one.html", quiet=True)
    props = {n["name"]: n["props"] for n in read_page_document(page)["slides"][0]["root"]["children"]}
    assert props["fig"]["src"].startswith("data:image/png;base64,")
    assert base64.b64decode(props["fig"]["src"].split(",", 1)[1]) == (tmp_path / "fig.png").read_bytes()
    assert props["gone"]["src"] == "missing.png"
    with pytest.warns(UserWarning):
        index = save_html(deck, tmp_path / "folder", single_file=False, quiet=True)
    props = {n["name"]: n["props"] for n in read_page_document(index)["slides"][0]["root"]["children"]}
    assert props["fig"]["src"].startswith("media/") and props["fig"]["src"].endswith("fig.png")
    assert (tmp_path / "folder" / props["fig"]["src"]).read_bytes() == (tmp_path / "fig.png").read_bytes()


def test_folder_media_names_are_urls(tmp_path, monkeypatch):
    import urllib.parse

    monkeypatch.chdir(tmp_path)
    tiny_png(tmp_path / "fig #1?.png")
    deck = sk.Deck("media")
    deck.slide().add(sk.Image("fig #1?.png", embed=False, name="fig"))
    index = save_html(deck, tmp_path / "folder", single_file=False, quiet=True)
    src = read_page_document(index)["slides"][0]["root"]["children"][0]["props"]["src"]
    assert "#" not in src and "?" not in src and " " not in src and src.endswith("fig%20%231%3F.png")
    copied = tmp_path / "folder" / urllib.parse.unquote(src)
    assert copied.read_bytes() == (tmp_path / "fig #1?.png").read_bytes()


def test_live_values_need_bake_or_serve(tmp_path):
    app = live_app()
    with pytest.raises(ValueError) as info:
        app.save(tmp_path / "app.html")
    message = str(info.value)
    assert "live-1" in message and "rise" in message and "bake=" in message and "serve" in message
    assert not (tmp_path / "app.html").exists()
    with pytest.raises(ValueError, match="rise"):  # WP2: every slider must be listed
        static_document(app, bake={})


def test_bake_goes_through_wp2(tmp_path):
    app = live_app()
    try:
        document = static_document(app, bake={"rise": 3})
    except NotImplementedError:
        pytest.skip("stagekit.export.bake (WP2) is not implemented yet")
    assert document.live == {}
    page = app.save(tmp_path / "baked.html", bake={"rise": 3})
    text = json.dumps(read_page_document(page))
    assert '"$live"' not in text and '"$track"' in text


def test_live_page_links_the_runtime():
    page = render_page(None, "T", live=True)
    assert 'href="/runtime/index.css"' in page and 'src="/runtime/index.js"' in page
    assert "stagekit-document" not in page and "<title>T</title>" in page
    with pytest.raises(ValueError, match="embeds no document"):
        render_page({"stagekit": 1}, live=True)


def test_deck_save_is_skipped_while_the_cli_loads_a_script(tmp_path, capsys):
    deck = make_fixtures.element_text()
    with loading_script(tmp_path / "deck.py"):
        assert deck.save(tmp_path / "x.html") == tmp_path / "x.html"
        assert deck.serve() is None
        assert sk.show(([[0, 0, 0], [1, 0, 0], [0, 1, 0]], [[0, 1, 2]])) is None
    assert not (tmp_path / "x.html").exists()
    assert capsys.readouterr().err.count("stagekit: skipped") == 3


def test_notebook_display_is_an_iframe_of_the_static_page():
    deck = make_fixtures.element_text()
    out = deck._repr_html_()
    assert out.startswith("<iframe srcdoc=") and "aspect-ratio:1600/900" in out
    srcdoc = html.unescape(re.search(r'srcdoc="(.*?)" style', out, flags=re.DOTALL).group(1))
    assert read_page_document(srcdoc) == deck.document().to_dict()
    viewer = sk.Viewer(([[0, 0, 0], [1, 0, 0], [0, 1, 0]], [[0, 1, 2]]), name="v")
    assert viewer._repr_html_().startswith("<iframe")


def test_notebook_display_of_live_values():
    out = notebook_html(live_app())
    try:
        static_document(live_app(), bake={"rise": 2})
    except NotImplementedError:
        assert "serve()" in out and "live-1" in out  # baking not available yet: explained, not raised
    else:
        assert out.startswith("<iframe")
    a, b, c = (sk.Slider(n, 0, 1) for n in "abc")
    many = sk.App(sk.Text(sk.computed(lambda a, b, c: "x", a=a, b=b, c=c)), controls=[a, b, c])
    assert "too many to bake" in notebook_html(many)


def test_show_writes_a_static_page(tmp_path):
    square = ([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], [[0, 1, 2, 3]])
    path = sk.show(square, view="top", path=tmp_path / "show.html", open=False)
    data = read_page_document(path)
    assert data["mode"] == "app"
    viewer = data["slides"][0]["root"]["children"][0]["children"][0]
    assert viewer["type"] == "viewer" and viewer["props"]["orbit"] is True
    path = sk.show(sk.Text("hi"), path=tmp_path / "text.html", open=False)
    assert read_page_document(path)["slides"][0]["root"]["children"][0]["children"][0]["type"] == "text"
    with pytest.raises(TypeError, match="needs something"):
        sk.show()


def test_a_deck_bake_is_the_default_of_every_static_output(tmp_path):
    from stagekit.export.shot import open_source

    rise = sk.Slider("rise", 0.5, 2.0, value=1.0)
    app = sk.App(sk.Text(sk.computed(lambda rise: f"{rise:.2f}", rise=rise)), controls=[rise], bake={rise: 4})
    assert app.bake == {"rise": 4} and app.document().bake == {"rise": 4}
    page = save_html(app, tmp_path / "a.html", quiet=True)
    assert '"$live"' not in json.dumps(read_page_document(page))
    with open_source(app) as source:  # shot and sheet: the baked static page, not a live server
        assert not source.live and source.url.startswith("file://")
    with pytest.raises(TypeError, match="bake must be a dict"):
        sk.Deck(bake=21)
    with pytest.raises(TypeError, match="number of samples or a list"):
        sk.Deck(bake={"rise": "many"})
