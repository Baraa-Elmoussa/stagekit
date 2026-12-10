# stagekit

stagekit turns Python data and COMPAS geometry into interactive presentations that run in a web
browser: slide decks, slides that behave like small apps, rigid blocks that move, plots linked to
3D views, diagrams of shapes that build themselves step by step. You write a Python script;
stagekit writes one HTML file that works offline, or serves the page from your Python process when
its values come from your own functions. You present it from the browser, with a presenter view,
a laser pointer and a pen, and export it to PDF, to a video or to PowerPoint pictures.

It is for engineers and researchers who already compute their results in Python, often with
COMPAS, and want to show them as they are: a collapse mechanism played increment by increment, an
arch that changes with its rise, a load-displacement curve whose cursor moves the structure. No
web programming is needed, and nothing is installed or loaded from the network at view time.

## Install

```bash
pip install .                    # from a checkout; numpy is the only dependency
pip install ".[live,compas]"     # live mode (starlette, uvicorn, websockets) and COMPAS
```

Python 3.10 or newer. The checking, screenshot and export commands use the Chrome, Chromium, Edge
or Brave already installed on the machine; `video` also needs `ffmpeg` (or writes PNG frames
without it), and `pptx` the extra `pip install ".[pptx]"`.

## A first deck

```python
# first.py
"""A first deck: a tower of blocks whose lean is a slider, and a step that plays it."""

from compas.geometry import Box
from compas.geometry import Frame

import stagekit as sk


def tower(lean):
    """Five blocks of 1 x 1 x 0.5 m, each shifted by `lean` metres from the one below."""
    return [Box(1.0, 1.0, 0.5, frame=Frame([k * lean, 0, 0.25 + 0.5 * k])) for k in range(5)]


lean = sk.Slider("lean", 0.0, 0.25, value=0.0, step=0.01, label="Lean per block [m]")
viewer = sk.Viewer(sk.computed(tower, lean=lean), view="front")
caption = sk.Text(sk.computed(lambda lean: f"Overhang of the top block: **{4 * lean:.2f} m**", lean=lean))

deck = sk.Deck("First deck")
s = deck.slide("A leaning tower", notes="Click once and the tower leans. Then drag the slider.")
s.add(sk.Row(viewer, sk.Column(caption, sk.Controls(lean)), weights=[2, 1]))
s.step(lean=0.25, duration=2.0)
deck.save("first.html", bake={"lean": 26})
```

`python first.py` writes `first.html`. Open it: the right arrow key plays the step (the tower
leans over two seconds), the left arrow plays it back, and the slider sets the lean by hand.
`tower` ran 26 times when the page was saved, once per slider value; the browser interpolates
between them. `python -m stagekit serve first.py` runs the same script live instead: `tower` is
then called by Python each time the slider moves.

## Where to go next

- [Concepts](concepts.md): the model behind every page. Read it first; it is short.
- The guide, one task per page: [show geometry](guide/show-geometry.md),
  [parameters](guide/parameters.md), [rigid bodies](guide/rigid-bodies.md),
  [plots](guide/plots.md), [decks](guide/decks.md), [shapes](guide/shapes.md),
  [timing](guide/timing.md), [presenting](guide/presenting.md), [exporting](guide/exporting.md),
  [apps](guide/apps.md), [extending](guide/custom.md), [checking](guide/checking.md).
- [Command line](cli.md): `serve`, `build`, `check`, `shot`, `sheet`, `pdf`, `video`, `pptx`,
  `api`, `schema`.
- Reference, generated from the code: [API](reference/api.md), [elements](reference/elements.md),
  and the [wire contract](contract.md) between Python and the browser.
- [Performance](performance.md) and [limits](limits.md).
- [For AI agents](agents.md) that write stagekit scripts, and [llms.txt](llms.txt).

The scripts in `examples/` of the repository are complete talks and apps;
`examples/06_presenting.py` uses shapes, timed steps, effects and planned times.
`python examples/build_all.py` builds all of them with a contact sheet each.
