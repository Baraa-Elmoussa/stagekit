# Presenting

A saved deck is presented from the browser: open the page, press `f` for full screen, and step
with the arrow keys. This page lists the keys, the presenter's tools, the presenter view, planned
times and rehearsal.

## Keys

| key | does |
|---|---|
| right, down, page down, space | next position, or the next slide |
| left, up, page up, shift + space | previous |
| Home, End | first, last state of the deck |
| `f` | full screen |
| `o` or Escape | overview of all slides (arrows move, Enter jumps, Escape closes) |
| `n` | opens the presenter view in a new window |
| `l` | laser pointer on / off |
| `p` | pen on / off |
| `e` | removes the last stroke of the slide |
| `c` | clears the strokes of the slide |
| `b` | black screen on / off |
| `w` | white screen on / off |
| Escape, with a tool or a blank screen on | leaves the laser or the pen and the blank screen, in one press |

A click in the outer 15 % of the window, or a horizontal swipe, also steps, except while the laser
or the pen is on (then the mouse points or draws). Keys typed into a control (a slider, a select)
are left to it. A position is the number of stops completed on the slide ([timing](timing.md)).

The URL ends in `#/<slide>/<position>` (`talk.html#/3/1` is slide 3 after its first stop) and
follows you; reloading keeps the position.

## Laser, pen and blank screens

- **Laser** (`l`): a dot follows the mouse over the canvas, and the mouse cursor is hidden there.
- **Pen** (`p`): press and drag with the mouse, a pen or a finger to draw on the slide. Strokes
  belong to their slide: they stay when you step, disappear when you leave the slide and come
  back with it. `e` removes the last one, `c` all of them. They live in memory only: a reload
  clears them, and no export contains them. The laser and the pen exclude each other.
- **Blank screens** (`b`, `w`): the whole window turns black or white, above everything. The
  navigation keys still work underneath, so you can move on while the screen is blank; `b`, `w`
  or Escape bring the slide back.

The dot and the strokes take the theme tokens `pointer-color`, `pointer-size`, `pen-color` and
`pen-width`: `Theme("light", pen_color="#0072b2", pen_width=6)` ([extending](custom.md)).

## The presenter view

`n` opens the presenter view, a second window that shows:

- at the top: the slide counter (`Slide 2 / 3`), the stop counter (`Stop 0 / 1`: the position on
  the slide and its last position), the elapsed time with **Pause** and **Reset**, and the clock;
- a live picture of the current position, with the laser dot and the strokes;
- a picture of what comes next: the next position on the slide, or the next slide, or "End of the
  deck", with a line that says which;
- the slide's title (or its name, for a slide without a title) and its notes, as Markdown;
- at the bottom: the time spent on the slide against its planned `time`, how far ahead or behind
  the talk is, and buttons for the laser, the pen, removing and clearing strokes, the black and
  white screens, and **Rehearse**.

The two windows follow each other. The navigation keys and the keys of the tools (`l`, `p`, `e`,
`c`, `b`, `w`, Escape) work in the presenter view too and act on the deck; while the deck's screen
is blank, the presenter view says so above its picture. With the laser or the pen on in the
presenter view, pointing or drawing on its
current picture shows in the deck window, and pointing or drawing in the deck window shows on
the picture. The pictures are drawn by the presenter view itself, so they cost the deck window
nothing; a parameter moved by hand in the deck window (a slider) is not mirrored in them.

The elapsed time starts when the presenter view opens. **Reset** sets it to zero.

## Planned time and pace

```python
# rehearsed.py
"""A three-slide talk with notes and planned times, for the presenter view and a rehearsal."""

from compas.geometry import Box
from compas.geometry import Frame

import stagekit as sk

deck = sk.Deck("Leaning blocks")

s = deck.slide(time=20, notes="Introduce the question. Press **n** for the presenter view.")
s.add(sk.Text("# Leaning blocks\n\nHow far can a stack overhang?", align="center", at=[200, 300, 1200, 300]))

s = deck.slide("Two blocks", time=45, notes="The top block can overhang by half its length.")
blocks = [Box(1.0, 0.6, 0.3, frame=Frame([x, 0, 0.15 + 0.3 * k])) for k, x in enumerate([0.0, 0.5])]
view = sk.Viewer(blocks, view="front", name="view")
rule = sk.Text("Overhang **L / 2**", size=40, name="rule")
s.add(sk.Row(view, rule, weights=[2, 1]))
s.step(rule.enter("fade"))
s.step(rule.emphasize("pulse"), trigger="after")

s = deck.slide("Many blocks", time=60, notes="The harmonic series: unbounded, but slowly.")
s.add(sk.Equation(r"{{d}} = \sum_{k=1}^{ {{n}} } \frac{L}{2k}", size=64, name="eq"))
s.step(s["eq"].set(focus="d"))

if __name__ == "__main__":
    deck.save("rehearsed.html")
```

`deck.slide(..., time=45)` is the planned number of seconds on the slide. The presenter view
shows `This slide 0:22 / 0:45` and the pace of the talk: `on time`, `ahead 0:49` or
`behind 1:05`. The pace compares the elapsed time with the plan up to where you are: the planned
times of the slides before the current one, plus the time spent on the current slide up to its
own plan. Time on a slide adds up over every visit. The pace is shown when at least one slide has
a `time`; a slide without one counts as 0.

## Rehearsal

A rehearsal records how long you stay at each position and gives the times back to Python.

1. Open the presenter view and press **Rehearse**. The deck goes to its first position, the
   elapsed time starts again from zero, and the view says *Rehearsing*.
2. Give the talk as you would. Pausing the elapsed time pauses the recording.
3. Press **Stop rehearsal**. The view shows the seconds per slide and per position, the timings
   as JSON (**Copy JSON**, **Save timings.json**) and as one line of Python (**Copy Python**).

The line of Python is a call of `deck.apply_timings` with the timings written out:

```python
# timed.py
"""The talk of rehearsed.py with the times of a rehearsal: as a plan, and as a deck that plays by itself."""

from rehearsed import deck

# what the presenter view gave at the end of the rehearsal (its "Python" box)
TIMINGS = {
    "stagekit": "timings",
    "version": 1,
    "title": "Leaning blocks",
    "slides": [
        {"name": "slide-1", "seconds": 8.7, "stops": [8.7]},
        {"name": "slide-2", "seconds": 7, "stops": [4, 3]},
        {"name": "slide-3", "seconds": 7.7, "stops": [2, 5.7]},
    ],
}
deck.apply_timings(TIMINGS)  # each slide's time = its rehearsed seconds

if __name__ == "__main__":
    deck.save("timed.html")
    deck.apply_timings(TIMINGS, advance=True)  # and now every stop follows the last by itself
    deck.save("self-running.html")
```

- **`deck.apply_timings(timings)`** takes the dict, or the path of a saved `timings.json`, and
  sets the `time` of every slide you visited to the seconds you spent on it. The presenter view
  then measures the next talk against the rehearsal. Slides you did not visit keep their `time`.
- **`deck.apply_timings(timings, advance=True)`** also makes the deck play by itself at the pace
  of the rehearsal. Each click step becomes an `after` step whose delay makes its stop start when
  you clicked, and each slide gets an `advance` for the time you stayed at its last position (an
  `advance` it had is replaced); the slide then has a single stop. In `self-running.html` the
  first slide stays 8.7 s, as rehearsed (opened at the start of the deck, it plays no
  transition), and the second slide's text starts to fade in 4 s after the slide comes on, as in
  the rehearsal (a delay of 3.6 s after the 0.4 s of the fade transition), pulses, and the deck
  goes on 1.8 s later (3 s at position 1, less the 1.2 s the two steps take). Every slide must
  have been rehearsed: a slide missing from the timings, or not visited, raises a `ValueError`
  that names it (a deck that plays by itself would stop there). Add `Deck(..., loop=True)` for a
  deck that runs for ever. `python -m stagekit api Deck.apply_timings` gives the arithmetic.
- **Slides are matched by name** (`slide-1`, `slide-2`, ... unless you named them). A slide name
  the deck does not have, or a slide whose number of stops has changed, raises a `ValueError`
  that ends with "rehearse again". Rehearse after the last change of the slides' steps.

## Two screens

Put the deck window on the projector and the presenter view on your own screen:

1. Open the page and press `n`: the presenter view opens in a new window.
2. Move the deck window to the projector and press `f` in it.
3. Present from either window: they follow each other.

The two windows find each other by the page's path and title, in one browser. When a browser
blocks the new window, open the same page with `?notes=1` at the end of its address
(`talk.html?notes=1`) in another window of the same browser: it connects in the same way. The
windows take messages from each other only: another page, even one that frames the deck, cannot
drive it.

## A picture of the presenter view

`python -m stagekit shot talk.py --slide 3 --step 1 --presenter -o presenter.png` (in Python,
`sk.shot(deck, 3, 1, "presenter.png", presenter=True)`) pictures the presenter view at that
position, with its two pictures drawn: to check the notes and what comes next without opening a
browser. The clocks read 0. A `?notes=1` page also goes to the position in its own address
(`talk.html?notes=1#/3/1`) until the deck window tells it where the deck is. On a
page served live (`python -m stagekit serve`), the presenter view reloads with the deck when the
script changes and keeps its elapsed time and a rehearsal in progress.
