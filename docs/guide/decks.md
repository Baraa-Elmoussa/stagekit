# Decks

A `Deck` is a talk: a list of slides on a fixed *logical canvas* (1600 x 900 px by default) that
the browser scales to the window. Each slide holds a tree of elements and a list of *steps*: the
clicks of the slide.

```python
# talk.py
"""A five-slide talk: a placed title, layouts, steps on elements and the camera, a morph, a connector, notes."""

import numpy as np
from compas.geometry import Box
from compas.geometry import Frame

import stagekit as sk

# a harmonic stack: block k from the top overhangs the one below it by L / (2k)
L, H, N = 1.0, 0.25, 6
shifts = np.cumsum([L / (2 * k) for k in range(N - 1, 0, -1)])  # from the bottom block up
centres = np.concatenate([[0.0], shifts])
stack = {f"b{k}": Box(L, 0.6, H, frame=Frame([x, 0, H / 2 + k * H])) for k, x in enumerate(centres)}
top = [centres[-1], 0.0, (N - 0.5) * H]

deck = sk.Deck("Leaning stacks")

# 1. a title placed by hand on the 1600 x 900 canvas
s = deck.slide(notes="Welcome. Press **n** for this window, **f** for full screen.")
s.add(sk.Text("# Leaning stacks\n\nHow far can blocks overhang?", align="center", size=44, at=[200, 280, 1200, 340]))

# 2. a layout, and steps that reveal lines and focus terms
eq = sk.Equation(r"{{d}} = \sum_{k=1}^{ {{n}} } \frac{ {{L}} }{2k}", size=64, name="eq")
lines = [
    "Each block overhangs the one below by **L / 2k**.",
    "The sum grows without bound.",
    "But slowly: it takes five blocks to overhang one length.",
]
items = [sk.Text(text, size=30, opacity=0.0, name=f"line{i}") for i, text in enumerate(lines)]
s = deck.slide("The harmonic stack", notes="Three clicks reveal the lines, two more focus terms.")
s.add(sk.Row(eq, sk.Column(*items), weights=[3, 2]))
for item in items:
    s.step(item.set(opacity=1.0), duration=0.4)
s.step(eq.set(focus="n"))
s.step(eq.set(focus="d", colors={"d": "#d55e00"}))

# 3. a viewer and two camera moves
view = sk.Viewer(stack, view="front", name="stack")
s = deck.slide("Six blocks", notes="Zoom onto the top block, then back.")
s.add(view)
s.step(view.set(camera={"target": top, "zoom": 3.0}), duration=1.2)
s.step(view.set(camera={"target": None, "zoom": 1.0}), duration=1.2)

# 4. the same viewer name on the next slide: the morph moves it into the new layout
turned = sk.Viewer(stack, view="iso", name="stack")
note = sk.Text("The viewer named `stack` is on both slides, so it moves and turns instead of cutting.", size=30)
s = deck.slide("The same stack, turned", transition="morph", notes="Elements pair by name across slides.")
s.add(sk.Row(turned, note, weights=[3, 2]))
s.step(turned.set(styles={"b5": {"color": "#d55e00"}}))

# 5. a table, and a connector from a caption to one block of a viewer
overhang = [[n, round(sum(L / (2 * k) for k in range(1, n)), 3)] for n in range(2, N + 1)]
table = sk.Table(overhang, columns=["blocks", "overhang [m]"], name="table")
caption = sk.Text("The top block overhangs the bottom one by 1.142 m.", size=28, name="caption")
small = sk.Viewer(stack, view="front", name="small")
s = deck.slide("Overhang by number of blocks", notes="The last row is the stack on the right.")
s.add(sk.Row(sk.Column(table, caption, weights=[3, 1]), small, weights=[1, 2]))
s.add(sk.Connector(caption, (small, "b5"), dashed=True))
s.step(table.set(highlight=[N - 2]))

if __name__ == "__main__":
    deck.save("talk.html")
```

`python talk.py` writes one HTML file that holds everything: the runtime, the document, every
array, and local images and videos. Open it from disk; nothing is loaded from the network.
Boxes, arrows, callouts and highlights for diagrams on a slide are [shapes](shapes.md).

## Slides

`deck.slide(title, notes=..., transition=..., name=..., params=..., advance=..., time=...)` adds a
slide and returns it. An empty title draws no title bar. `notes` is Markdown for the speaker.
`name` (default `slide-1`, `slide-2`, ...) can be used in the URL. `params={t: 30}` sets
parameters when the slide is entered. `advance=4.0` makes the deck go on by itself 4 s after the
slide's last step ([timing](timing.md)); `time=60` is the planned time on the slide, which the
presenter view compares with the time spent ([presenting](presenting.md)). `Deck(..., loop=True)`
comes back to the first slide after the last.

`Text` is Markdown (headings, lists, emphasis, code spans, tables, links) with inline math:
`$v(x) = \frac{w x}{24 EI}$` is typeset in the line and `$$M = \frac{w L^2}{8}$$` as a formula of
its own, with the KaTeX the page already carries; `\$` writes a dollar sign, and "$5 and $10"
stays text. Links work only to `http(s):`, `mailto:` and relative targets. For a formula whose
terms steps focus or colour, use an `Equation`.

## Layouts

`slide.add(a, b, ...)` stacks elements top to bottom, each with an equal share of the height.
Layouts nest:

| layout | places its children |
|---|---|
| `Row(*children, weights=, gap=, align=)` | side by side; widths in proportion to `weights` |
| `Column(*children, weights=, gap=, align=)` | top to bottom; heights in proportion to `weights` |
| `Grid(*children, columns=2, weights=)` | row by row; `weights` are column widths |
| `Stack(*children)` | on top of each other in one box, the first at the back |

`gap` is in logical px (default: the theme's `gap`). `align` places children across the layout
(`start`, `center`, `end`, `stretch`); viewers, plots and nested layouts always fill it.
`at=[x, y, w, h]` takes an element out of the layout and places it on the canvas, measured from
the top-left corner of the canvas (not of the slide), y down. Text that does not fit its box is
clipped, and `check` reports it (see [checking](checking.md)).

## Steps

`s.step(...)` adds one step, by default one click. It takes *patches* from
`element.set(prop=value)`, parameter targets as keywords (`s.step(increment=t.end)`), effects
(`element.enter("fade")`, `element.exit(...)`, `element.emphasize(...)`), `duration` in seconds
(default 0.6) and `ease` (`linear`, `in`, `out`, `inOut`, the default). One step may change several
elements and parameters at once. With `trigger="with"` or `trigger="after"` (and a `delay`) a step
plays together with the step before it or after it, from the same click; effects bring elements
in and take them out. Both are in [timing](timing.md).

Only some props can be set by a step: `python -m stagekit api Viewer` marks them, and the
[elements reference](../reference/elements.md) has a `step` column. Numbers, number lists,
colours, opacity, axis ranges, viewer styles and cameras *tween* (move smoothly); everything else
switches at once.

The state after step k is the slide's starting state plus steps 1 to k. With click steps only,
each click is one *position* of the slide. Going forward tweens to state k. Going back plays the
same tween in reverse and ends exactly at state k - 1. Arriving on a slide from another slide
sets its state at once (position 0 going forward, the last position going back). So a deck never
drifts: any position can be reached from any other, and the result is the same.

A camera patch is partial: `camera={"zoom": 3}` keeps the target and the angles. `target=None`
is the centre of the scene. `zoom` multiplies the fit of the view (at 1 the scene's box fills the
viewer); while the camera tweens to another view direction, the fit follows smoothly.

## Transitions

`transition=` says how the deck enters a slide, from either direction: `"fade"` (default),
`"none"`, `"slide"` (a horizontal move), or `"morph"`.

**Morph** pairs elements by name. An element on the new slide with the same name as one on the
previous slide is drawn in its new place and animated from the old box and opacity. A paired
viewer also tweens its camera, and the poses of bodies with the same name. Elements without a
partner fade out or in. Here the viewer `stack` moves from the full slide to the left of a row and
turns from the front view to the iso view. Use the same Python element on both slides, or a new
element with the same `name`. When the box changes proportions, as here, the element scales
evenly and the old picture fades out under the new one while both move.

Names are what make this work. Give a name to every element you want to pair or to address in a
step; names hold letters, digits, `_` and `-`, are unique on a slide, and the same name on two
slides means the same thing.

## Tables and connectors

The last slide shows two more elements. A `Table` takes rows of numbers and text, an optional
header (`columns=`), a number of decimals (`digits=`, applied to numbers that are not whole;
integers stay integers) and `highlight`, a list of row indices that a step can set.

A `Connector` draws a line or an arrow between two *anchors* on the same slide, over everything,
and takes no layout space. An anchor is an element (its box; for a `Text`, the box of its lines),
or an element and a *part*: a line number of a `Code`, an id inside an `Svg`, a term of an
`Equation`, or an object or body name of a `Viewer`, as here (`(small, "b5")`, the centre of the
top block, followed as the camera moves). `{"element": viewer, "point": [x, y, z]}` anchors to a
3D point. A `Callout` and a `Highlight` take the same anchors ([shapes](shapes.md)).

## Other elements

`examples/04_deck.py` uses the remaining elements with steps: `Svg` with `show`, `hide` and `dim`
lists of the ids inside the figure; `Code` with `highlight` line ranges (`"3-5,8"`); `Video` with
`cues` (times in seconds) that steps play between; `Image`; `Equation` with `focus` and `colors`
on named terms written `{{H}}` in the LaTeX. Inside braces, leave spaces around a term:
`\frac{ {{w}} }{2}`.

## Presenting

Open the page and step with the arrow keys; `f` is full screen, `o` the overview, `n` the
presenter view with the notes, the next position and the time. The keys, the laser pointer, the
pen, blank screens, planned times and rehearsal are in [presenting](presenting.md).

## Printing

Open `talk.html?print=1`: the page shows one page per position of every slide. Print it to PDF
from the browser; the page sets the paper to the canvas size, without margins. The talk above
gives 14 pages. `python -m stagekit pdf talk.py` does the same without a browser window, and
`video` and `pptx` make a video and a PowerPoint file of the deck ([exporting](exporting.md)).

## Serving while you write

`python -m stagekit serve talk.py` serves the deck and reloads the page each time you save the
script, keeping the slide and position. See [apps](apps.md).
