# Timing

A step of a slide starts on a click by default. It may also start together with the step before
it, or after it has ended, with a delay; and it may carry *effects* that bring an element in, take
it out or draw attention to it. Steps chained this way play one after the other from a single
click, which is how a diagram builds itself.

## Triggers and delays

`slide.step(..., trigger=, delay=)`:

| `trigger` | the step starts |
|---|---|
| `"click"` (default) | on the next click |
| `"with"` | when the step before it in the list starts, plus `delay` |
| `"after"` | when the step before it in the list ends, plus `delay` |

`delay` is in seconds (default 0); for a click step it counts from the click. "The step before"
is always the previous step of the list, whatever its own trigger.

```python
# timing.py
"""Stops built from click, with and after steps; enter, exit and emphasis effects."""

import stagekit as sk

deck = sk.Deck("Timing")

s = deck.slide("Load, member, support", notes="Stop 0 plays by itself. Then three clicks.")
a = sk.Box("Load", at=[160, 380, 340, 150], radius=10, name="a")
b = sk.Box("Member", at=[630, 380, 340, 150], radius=10, name="b")
c = sk.Box("Support", at=[1100, 380, 340, 150], radius=10, name="c")
ab = sk.Arrow([(510, 455), (620, 455)], progress=0, name="ab")
bc = sk.Arrow([(980, 455), (1090, 455)], progress=0, name="bc")
hint = sk.Text("Each click adds one link.", size=30, at=[160, 640, 1280, 60], name="hint")
s.add(a, b, c, ab, bc, hint)

# stop 0: the steps before the first click step play when the slide is entered
s.step(a.enter("fly", side="left"), trigger="with", duration=0.8)
s.step(hint.enter("fade"), trigger="after", delay=0.3, duration=0.5)
# stop 1: draw the first arrow, then the member zooms in
s.step(ab.set(progress=1), duration=0.5, ease="linear")
s.step(b.enter("zoom"), trigger="after", duration=0.5)
# stop 2: the second arrow and a pulse together, the support wipes in 0.3 s later
s.step(bc.set(progress=1), b.emphasize("pulse"), duration=0.6)
s.step(c.enter("wipe", side="left"), trigger="with", delay=0.3, duration=0.6)
# stop 3: the hint leaves
s.step(hint.exit("fade"), duration=0.4)

if __name__ == "__main__":
    deck.save("timing.html")
```

## Stops

A *stop* is a click step and the `with` and `after` steps that follow it, up to the next click
step. The steps before the first click step form **stop 0**, which plays by itself when the slide
is entered going forward. The seven steps above make four stops:

| stop | steps | each step, in seconds from the start of the stop | plays |
|---|---|---|---|
| 0 | `a` flies in, `hint` fades in | 0 to 0.8; 1.1 to 1.6 | on entering the slide |
| 1 | `ab` is drawn, `b` zooms in | 0 to 0.5; 0.5 to 1.0 | on the first click |
| 2 | `bc` is drawn and `b` pulses, `c` wipes in | 0 to 0.6; 0.3 to 0.9 | on the second click |
| 3 | `hint` fades out | 0 to 0.4 | on the third click |

A stop plays as one timeline: one click starts every step of it at its own time.

## Positions

A *position* on a slide is the number of stops completed after stop 0: `0` to `N`, `N` being the
number of click steps. Position 0 is the slide once stop 0 has played; the slide above has the
positions 0, 1, 2 and 3. Every place in stagekit that names a state of a slide counts positions:

| where | how a position appears |
|---|---|
| the URL | `timing.html#/1/2`: slide 1, position 2 |
| the presenter view | "Stop 2 / 3" |
| `shot --step`, `sk.shot(step=)` | `--step 2` |
| `sheet` | the label `1.2` under the picture |
| `check` | the `step` field of a problem |
| print (`?print=1`), `pdf`, `pptx` | one page or picture per position |
| `video --from`, `--to` | `--from 1.2` |

A slide whose steps are all click steps has one stop per step, so its positions are its steps,
as in version 0.1.

## Effects

`element.enter(effect, side=)`, `element.exit(effect, side=)` and `element.emphasize(effect)` give
effects that a step takes like a patch. A step may hold patches, parameter targets and effects
together, and effects on several elements, but one effect per element.

| effect | `enter` (`exit` is the same played backwards) | `side` |
|---|---|---|
| `fade` | the opacity goes from 0 to 1 | |
| `fly` | moves in from just outside the canvas | the side it comes from (default `bottom`); an exit leaves by it |
| `zoom` | grows from its centre while it fades in | |
| `wipe` | the visible part grows from one side | the side it grows from (default `left`) |

| emphasis | does |
|---|---|
| `pulse` | grows to 1.1 times its size about its centre and back |
| `flash` | fades out and back in once |

Effects play over their step's duration with its `ease`. They move only the element's own
wrapper (its transform, its opacity, its clip), so they cost no layout, and an effect on a
`Row` or `Column` moves everything in it.

**An element whose first effect is an enter is hidden before it.** You do not write
`opacity=0` or `visible=False` for it: in the sample, `a` and `hint` are hidden until stop 0
brings them in, `b` until stop 1 and `c` until stop 2. An exit hides an element, an enter shows
it again, an emphasis changes nothing. Being hidden by effects is separate from `visible`: an
element with `visible=False` stays undrawn after an enter. A hidden element keeps its layout
space.

Drawing a shape on is not an effect but a step on its `progress` ([shapes](shapes.md)).

## Going back, clicking early, arriving

- **Forward**, a click plays the next stop.
- **Back**, a click plays the current stop backwards, mirrored in time: what happened last is
  undone first, and the slide ends exactly in the state of the position before.
- **Entering** a slide going forward sets its starting state, plays the transition, and then
  stop 0. Opening the page at the very start of the deck (no `#/...` in its address, or `#/1/0`)
  enters the first slide the same way, without a transition: its stop 0 plays as the page opens.
- **Arriving** in any other way sets the state of the position at once and plays nothing, stop 0
  included: going back from the next slide (you arrive at the last position), the overview, Home
  and End, a URL at any other position, a reload there.
- **Opening a page at a position** (a URL, a reload, `shot`, `sheet`, print, `pdf`, `pptx`, the
  presenter view's pictures, the start of a `video`) shows the parameters as the talk presented
  from its first slide would have them there: a slider that a step of slide 4 moves shows its new
  value on slide 5. Within a running page, a value you move by hand stays moved.
- **A click while a stop still plays** never cuts anything short and never makes anything jump.
  In the same direction, the playing stop *hurries*: what runs goes on to its end at its own pace,
  steps still waiting start at once, and the next stop starts at the click. In the other
  direction, the stop *turns around* from where it is and plays back what it had played, taking
  as long as it had played. Once nothing plays, the slide shows exactly the state of its
  position.
- **Leaving** a slide finishes what was playing on it.

## Slides that go on by themselves

```python
# kiosk.py
"""A deck that runs by itself and starts again: every slide builds on entry and goes on after 4 s."""

import stagekit as sk

deck = sk.Deck("Three arches", loop=True)
for k, (name, rise) in enumerate([("Flat", "L/10"), ("Parabolic", "L/4"), ("Semicircular", "L/2")]):
    s = deck.slide(f"{name} arch", advance=4.0)
    title = sk.Text(f"Rise {rise}", size=48, at=[200, 360, 1200, 80], name="title")
    note = sk.Text("The thrust falls as the rise grows.", size=32, at=[200, 480, 1200, 60], name="note")
    s.add(title, note)
    s.step(title.enter("fly", side="left"), trigger="with", duration=0.8)  # stop 0: plays on entry
    s.step(note.enter("fade"), trigger="after", duration=0.6)

if __name__ == "__main__":
    deck.save("kiosk.html")
```

`deck.slide(..., advance=4.0)`: once the deck is at the slide's last position and nothing plays
any more (after playing the last stop, or after arriving there; a video playing to its cue
counts), it waits `advance` seconds and goes on as a click would, so the next slide is entered
forward and plays its stop 0. Any navigation cancels the wait. While the screen is blank (`b`,
`w`) or the overview is open, the wait stops; it starts again from zero when you leave them. `Deck(..., loop=True)` wraps the deck: after the last slide comes the first
(entered with the first slide's transition), and going back from the start of the first slide
arrives at the end of the last. Without `loop`, an `advance` on the last slide does nothing. With
both, the deck above runs for ever, for a screen in an exhibition hall.

Pictures never advance: `shot`, `sheet`, `check`, print, `pdf`, `pptx` and the presenter view's
pictures show positions. A video export plays through the waits ([exporting](exporting.md)).
A rehearsal can write the `advance` of every slide for you ([presenting](presenting.md)).

## What is refused

Python refuses a timeline that could not play back exactly, when the step is added:

```python
# refused.py
"""Timelines that stagekit refuses, and the messages it gives."""

import stagekit as sk

deck = sk.Deck("Refused")
s = deck.slide("Refused")
a = sk.Text("a", name="a")
b = sk.Text("b", name="b")
c = sk.Text("c", name="c")
placed = sk.Text("placed", at=[900, 600, 400, 80], name="placed")
group = sk.Column(b, placed, name="group")
s.add(a, c, group)


def attempt(label, add_step):
    try:
        add_step()
    except (ValueError, TypeError) as error:
        print(f"{label}: {type(error).__name__}: {error}")


# two steps of one stop play the same prop at overlapping times
s.step(a.set(opacity=0.5), duration=1.0)
attempt("overlap", lambda: s.step(a.set(opacity=1.0), trigger="with", delay=0.5))
# a fly on a container that holds an element placed in canvas coordinates
attempt("container", lambda: s.step(group.enter("fly")))
# an emphasis before the element's first enter, which hides it until then
s.step(b.emphasize("pulse"))
attempt("hidden", lambda: s.step(b.enter("fade")))
# an enter of an element that is already shown
s.step(c.enter("fade"))
attempt("shown", lambda: s.step(c.enter("zoom")))
```

prints:

```
overlap: ValueError: steps 1 and 2 of slide 'Refused' both play Text('a') prop 'opacity' at overlapping times (0-1 s and 0.5-1.1 s from the start of their stop); give step 2 trigger='after' or a delay of at least 1 s
container: ValueError: Column('group'): a fly would move Text('placed'), which is placed in canvas coordinates (at=, or a line, arrow, polygon, callout or highlight); give the effect to the children instead, or use fade or wipe
hidden: ValueError: step 2 emphasizes Text('b'), which is hidden then (before its first enter, in step 3); emphasize it after it entered
shown: ValueError: step 4 enters Text('c'), which is already shown (entered in step 3); exit it first
```

- **Two steps of one stop may not play the same thing at once**: the same parameter, the same
  prop of an element, or effects on the same element, at the same start or over overlapping
  times. Played backwards, the two would fight over the value. One may start exactly when the
  other ends. The message says which steps and the delay that separates them.
- **`fly`, `zoom` and `pulse` on a container holding an element placed with `at` or a canvas
  shape** are refused: those are positioned in canvas coordinates and would not move with the
  container. Give the effect to the children, or use `fade` or `wipe`, which move nothing.
- **Presence**: an enter of an element already shown, and an exit or an emphasis of a hidden one.
  The rule looks at the whole slide, so a step that is fine when added can be refused later: here
  the emphasis is accepted, and the enter added after it is refused, because that enter hides `b`
  until step 3.
- **A `Connector` takes no effects** (`TypeError: Connector('c'): a Connector takes no effects ...`):
  give it `opacity=0` and a step `connector.set(opacity=1)`, or draw an `Arrow` instead.

`validate_document` and `check` report the same problems in a document written by other means.
