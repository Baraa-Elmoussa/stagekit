"""``STAGEKIT_RUNTIME`` points every page at a runtime built elsewhere (DESIGN.md section 10.5)."""

import pytest

import stagekit as sk
from stagekit.export.html import RUNTIME_ENV
from stagekit.export.html import render_page
from stagekit.export.html import runtime_dir
from stagekit.export.html import runtime_files


def test_default_is_the_package_runtime(monkeypatch):
    monkeypatch.delenv(RUNTIME_ENV, raising=False)
    assert runtime_dir().name == "runtime" and runtime_dir().parent.name == "stagekit"
    monkeypatch.setenv(RUNTIME_ENV, "  ")
    assert runtime_dir().parent.name == "stagekit"  # empty: the package runtime


def test_the_variable_names_another_runtime(monkeypatch, tmp_path):
    (tmp_path / "index.js").write_text("window.stagekit = {marker: 'custom-runtime'};")
    (tmp_path / "index.css").write_text(".custom-runtime{}")
    monkeypatch.setenv(RUNTIME_ENV, str(tmp_path))
    assert runtime_dir() == tmp_path.resolve()
    js, css = runtime_files()
    assert "custom-runtime" in js and ".custom-runtime" in css
    deck = sk.Deck("t")
    deck.slide().add(sk.Text("x"))
    page = render_page(deck.document().to_dict())
    assert "custom-runtime" in page
    folder = deck.save(tmp_path / "out", single_file=False)
    assert "custom-runtime" in (folder.parent / "runtime" / "index.js").read_text()


def test_a_folder_without_the_runtime_says_so(monkeypatch, tmp_path):
    (tmp_path / "index.js").write_text("")
    monkeypatch.setenv(RUNTIME_ENV, str(tmp_path))
    with pytest.raises(FileNotFoundError, match=r"given by STAGEKIT_RUNTIME lacks index.css"):
        runtime_files()
