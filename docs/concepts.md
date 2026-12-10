# Concepts

This page explains how stagekit thinks, in the order the ideas build on each other. Each idea
is one paragraph and, where it helps, one small piece of code.

## 1. The document: Python describes, the browser draws

Your script builds a description of the presentation: which slides, which elements, which values.
stagekit turns it into a *document*: one JSON text plus binary arrays (*buffers*) for everything
large, such as vertex positions and poses. A *runtime*, a program written in JavaScript that ships
inside the Python package, reads the document and draws it in the browser. Python never writes
the HTML of your content.

```
  your script  ──▶  document (JSON + buffers)  ──▶  runtime in the browser
  (Python)            save(): one .html file          draws, animates, interpolates
                      serve(): a local server  ◀──▶   asks Python for live values
```

Because the document is data, the same document can be saved as one self-contained file (the
runtime, the JSON and the arrays together), served live from Python, checked by a program, or
written as JSON (`deck.to_json("talk.json")`) and read back. The exact format is the
[wire contract](contract.md); you do not need it to use stagekit.

## 2. Elements and names

A slide is a tree of *elements*. There are seventeen kinds, and only seventeen: `Text`, `Svg`,
`Image`, `Video`, `Code`, `Equation`, `Table`, `Viewer` (3D), `Plot` (2D), the layouts `Row`,
`Column`, `Grid`, `Stack`, `Controls` (widgets), `Connector` (a line between two elements),
`Shape` (a box, an ellipse, a brace, a line, an arrow, a polygon, a callout or a highlight, with
the helpers `Box`, `Arrow`, `Callout`, ...) and `Custom` (your own JavaScript). Each element has
*props*: its text, its size, its camera.

Every element has a *name*. You give it (`name="arch"`) or stagekit makes one (`viewer-2`). Names
are how the rest of the system refers to things: a step changes `arch.camera`, a connector joins
`eq` to `plot`, the check report says which element overflows. Two rules: a name is unique on its
slide, and the same name on two slides means the same element. The second rule is what lets a
transition move an element from its place on one slide to its place on the next (section 6).
Objects inside a viewer (a mesh, a body, a label) and series inside a plot have names too, unique
within their element.

## 3. Parameters

A *parameter* is a named value held by the browser: a `Slider` (a number in a range), a `Toggle`
(true or false), a `Select` (one of several options) or a `Time` (a frame number that a play
button advances). Many things set parameters: a control, a click to the next step, the play
button, dragging a plot's cursor, a slide being entered, the script of a `Custom` element.
Element props *bind* to parameters, so the elements follow.

This is the one idea of stagekit: **everything that moves is a parameter.** A slider that bends a
beam, a step that bends it, and a play button that bends it over time differ only in who sets the
parameter.

```python
# fragment: one parameter, three hands on it
load = sk.Slider("load", 0.0, 10.0)
s.add(sk.Text(load), sk.Controls(load))  # 1. the slider sets it; the text shows it
s.step(load=10.0, duration=2.0)          # 2. a step tweens it to 10 over 2 s
plot = sk.Plot(curve, cursor=load)       # 3. dragging the plot's cursor sets it
```

## 4. Three ways a value reaches the screen

A prop bound to a parameter gets its value in one of three ways. The script looks the same in all
three; what differs is when the value is computed.

| way | you write | computed | at view time |
|---|---|---|---|
| **track** | `sk.Track(t, poses)` | by you, beforehand: one sample per increment or per value | the browser interpolates between samples |
| **baked** | `sk.computed(f, rise=rise)` and `save(..., bake={"rise": 29})` (or `Deck(..., bake=...)`) | by stagekit, when the page is saved: `f` is called over a grid of values | as a track |
| **live** | the same `sk.computed(f, rise=rise)` and `serve()` | by your Python process, each time the parameter changes | the browser shows the newest answer |

A track is the result of an analysis you already have: poses of blocks at each increment, a
curve at each load level. A computed value is a function: give it to a `Viewer`, a `Plot` or a
`Text`, and choose at the end whether to bake it into the page (static, offline, safe for a
talk; one or two parameters) or serve it live (any number of parameters, needs Python running).
`save(bake=...)` and `serve()` make that choice; the rest of the script does not change. A grid
given to the deck, `Deck(..., bake=...)`, is the one every static output uses.

## 5. Steps: parameter tweens that play back exactly

A slide has a list of *steps*. A step sets parameters and element props to new values, over a
duration, and may carry *effects* that bring an element in, take it out or draw attention to it:

```python
# fragment: steps on one slide
s.step(eq.set(focus="H"))                          # an element prop, on a click
s.step(t=t.end, duration=3.0)                       # a parameter: plays the time line over 3 s
s.step(note.enter("fade"), trigger="after")         # an effect, when the step before has ended
```

A step starts on a click (`trigger="click"`, the default), with the step before it (`"with"`) or
after it (`"after"`), after an optional `delay`. A click step and the `with` and `after` steps
that follow it form a *stop*, played by one click as one timeline; steps before the first click
step form stop 0, which plays when the slide is entered. A *position* of a slide is the number of
stops completed, and every place in stagekit that names a state counts positions: the URL, the
presenter view, `shot --step`, the sheet, the exports. With click steps only, positions are steps.

The state at position p is the starting state of the slide with the steps of stops 0 to p
applied. Going forward animates (*tweens*) from the state on screen to that state. Going back
plays the same stop mirrored in time and ends exactly at position p - 1. Arriving on a slide from
elsewhere sets its state at once. A click while a stop still plays hurries it or turns it around,
without a jump. So the presenter can go back and forth freely, and every position always looks
the same. Numbers, colours, opacities and cameras tween; text and other values switch. An element
whose first effect is an enter is hidden until it enters ([timing](guide/timing.md)).

A step that tweens a `Time` parameter plays every track bound to it: a collapse mechanism, a
deflected shape, a moving plot cursor. That is the same mechanism as the play button.

## 6. Morph: continuity by stable names

A slide can enter with the *morph* transition. Then every element whose name is also on the
previous slide is animated from its old box to its new one; a viewer also turns its camera and
moves its bodies to their new poses. Elements without a partner fade. This is how a viewer can
fill one slide and then move into a corner of the next, or how a detail can zoom out into the
whole structure: give the element the same name on both slides.

## 7. What is static and what needs Python

| feature | static page (`save`, `build`) | needs a running Python (`serve`) |
|---|---|---|
| text, equations, code, images, video, SVG, tables | yes | |
| viewers, plots, labels, rigid bodies | yes | |
| parameters, controls, steps, transitions, morph, notes, printing | yes | |
| shapes, effects, timed steps, slides that go on by themselves | yes | |
| the presenter view, laser, pen, rehearsal | yes | |
| PDF, video and PowerPoint exports | yes | or served live while they are made |
| tracks over any parameter | yes | |
| computed values of one or two parameters | yes, baked | or live |
| computed values of three or more swept parameters | hold the others at one value | yes |
| functions too slow or too large to sweep in advance | | yes |
| hot reload while you edit the script | | yes |

A static page holds everything it shows. Open it from disk, put it on a USB stick, present it
offline. A served page is only as available as the Python process behind it.

Next: [show geometry](guide/show-geometry.md), or [parameters](guide/parameters.md) for section 4
in practice.
