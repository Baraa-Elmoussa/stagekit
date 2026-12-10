"""The presenter view's rehearsal output (WP13) is what ``Deck.apply_timings`` takes (docs/contract.md section 10).

``frontend/tests/data/rehearsal_timings.json`` and ``rehearsal_snippet.txt`` are the exact output of
a scripted rehearsal of the ``timing`` fixture (``frontend/tests/rehearse.test.ts`` checks that the
runtime writes them byte for byte).
"""

import json

import pytest

from conftest import ROOT
from stagekit import validate_document
from stagekit.document import last_stop

DATA = ROOT / "frontend" / "tests" / "data"


def _timing_deck():
    import make_fixtures

    return make_fixtures.timing()


def test_apply_timings_takes_the_rehearsal_json():
    deck = _timing_deck()
    path = DATA / "rehearsal_timings.json"
    assert deck.apply_timings(path) is deck
    assert [s.time for s in deck.slides] == [23.5, 10, None]  # slide-3 was not visited: unchanged
    assert validate_document(deck.document().to_dict()) == []


def test_apply_timings_takes_the_rehearsal_json_as_advance():
    deck = _timing_deck()
    timings = json.loads((DATA / "rehearsal_timings.json").read_text(encoding="utf-8"))
    # this rehearsal did not reach slide 3: a deck that plays by itself would stop there
    with pytest.raises(ValueError, match=r"missing: slide-3 \(not visited\)"):
        deck.apply_timings(timings, advance=True)
    timings["slides"][2] = {"name": "slide-3", "seconds": 4, "stops": [4]}
    deck.apply_timings(timings, advance=True)
    assert [last_stop(s) for s in deck.slides] == [0, 0, 0]
    assert all(s.advance is not None for s in deck.slides)
    assert validate_document(deck.document().to_dict()) == []


def test_the_python_snippet_runs_as_python():
    deck = _timing_deck()
    snippet = (DATA / "rehearsal_snippet.txt").read_text(encoding="utf-8")
    assert snippet.startswith("deck.apply_timings({") and snippet.endswith("})")
    exec(snippet, {"deck": deck})  # noqa: S102 - the snippet the presenter view gives, run as a user would
    assert [s.time for s in deck.slides] == [23.5, 10, None]
