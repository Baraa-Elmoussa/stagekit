"""The examples folder and the package version (0.2)."""

import re
import runpy
from pathlib import Path

import stagekit as sk
from stagekit.document import last_stop

ROOT = Path(__file__).parent.parent


def test_version_is_0_2_0_in_the_package_and_in_pyproject():
    text = (ROOT / "pyproject.toml").read_text(encoding="utf-8")
    assert sk.__version__ == "0.2.0"
    assert re.search(r'^version = "([^"]+)"$', text, re.MULTILINE).group(1) == sk.__version__


def test_build_all_counts_positions_by_stops_not_steps():
    # loaded without running its loop (the loop runs under __main__ only)
    positions = runpy.run_path(str(ROOT / "examples" / "build_all.py"), run_name="examples")["positions"]
    deck = sk.Deck("t")
    s = deck.slide("one")
    a, b, c = sk.Text("a", name="a"), sk.Text("b", name="b"), sk.Text("c", name="c")
    s.add(a, b, c)
    s.step(a.enter("fade"))
    s.step(b.enter("fade"), trigger="after")
    s.step(c.enter("fade"), trigger="with")
    deck.slide("two").add(sk.Text("x"))
    assert [len(slide.steps) for slide in deck.slides] == [3, 0]
    assert positions(deck) == sum(last_stop(slide) + 1 for slide in deck.slides) == 3
