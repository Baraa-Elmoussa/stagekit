"""Build every example to ``out/<name>.html`` and a contact sheet of its slides to ``out/<name>.png``.

The arch carries its own bake grid (``App(..., bake={"rise": 29})``); the live app is baked here
(``save(bake=...)``) over 5 x 7 states of the net, with its toggle held at "fixed edges" (baking
sweeps at most two parameters, so the static page of the live app cannot switch the toggle).

    python build_all.py
"""

from pathlib import Path

import stagekit as sk
from stagekit.document import last_stop
from stagekit.server.script import load_script

HERE = Path(__file__).parent
OUT = HERE / "out"
BAKE = {
    "05_live_app": {"load": 5, "lift": 7, "edges_fixed": [True]},
}


def positions(deck):
    """The number of slide states a sheet shows: positions 0..N of every slide (N counts stops)."""
    return sum(last_stop(slide) + 1 for slide in deck.slides)


if __name__ == "__main__":
    for script in sorted(HERE.glob("[0-9][0-9]_*.py")):
        deck = load_script(script)  # the deck of the script, as the command line finds it
        page = deck.save(OUT / f"{script.stem}.html", bake=BAKE.get(script.stem))
        states = positions(deck)
        columns, width = (4, 400) if states > 1 else (1, 1000)
        sheet = sk.sheet(page, OUT / f"{script.stem}.png", columns=columns, width=width)
        print(f"{script.name}: {states} slide states, sheet {sheet.relative_to(HERE)}")
