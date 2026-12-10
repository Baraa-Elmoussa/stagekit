# Parameters

A *parameter* is a named value that lives in the browser: a `Slider` (a number in a range), a
`Toggle` (true or false), a `Select` (one of a list of options) or a `Time` (a frame number with a
play button). Controls, steps, the play button and a dragged plot cursor all set parameters.
Element properties bind to them, so the page changes when a parameter changes.

There are three ways to bind:

- the parameter itself: `sk.Text(load)` shows the current value;
- a `Track`: values you computed beforehand, one per *sample* of the parameter, interpolated in
  the browser;
- `sk.computed(f, load=load)`: a Python function of parameters, either baked into tracks when the
  page is saved, or called live by a running Python process.

## Tracks: everything precomputed

```python
# bindings.py
"""Parameters bound to element props directly: tracks over a slider and over time, no Python at view time."""

import numpy as np

import stagekit as sk

N = 13  # nodes per side of a square plate
i, j = np.meshgrid(np.arange(N), np.arange(N), indexing="ij")
x, y = i.ravel() / (N - 1), j.ravel() / (N - 1)
corner = (i[:-1, :-1] * N + j[:-1, :-1]).ravel()
faces = np.stack([corner, corner + N, corner + N + 1, corner + 1], axis=1)
shape = np.sin(np.pi * x) * np.sin(np.pi * y)  # the first mode of a simply supported plate


def positions(amplitudes):
    """One vertex array [V, 3] per amplitude: a float32 array [S, V, 3]."""
    return np.array([np.stack([x, y, a * shape], axis=1) for a in amplitudes], dtype=np.float32)


load = sk.Slider("load", 0.0, 10.0, value=4.0, step=0.5, label="Load [kN/m2]")
t = sk.Time("t", frames=40, fps=20, loop=True, label="Vibration")
note = sk.Toggle("note", value=True, label="Show the note")

static = positions(np.linspace(0.0, -0.4, 11))  # 11 samples, spread evenly over the slider's range
moving = positions(0.25 * np.cos(2 * np.pi * np.arange(t.frames) / t.frames))  # one sample per frame

bent = sk.Viewer(sk.styled((sk.Track(load, static), faces), mesh_edges=True), view=(-60, 25), name="bent")
vibrating = sk.Viewer(sk.styled((sk.Track(t, moving), faces), mesh_edges=True), view=(-60, 25), name="vibrating")
readout = sk.Text(load, size=40, align="center")  # shows the value as it moves
remark = sk.Text("Both plates move without Python: the page holds every sample.", visible=note, size=24)

deck = sk.Deck("Bindings")
s = deck.slide("A track over a slider, a track over time")
panel = sk.Row(sk.Column(readout, remark), sk.Controls(load, t, note), weights=[1, 2])
s.add(sk.Column(sk.Row(bent, vibrating), panel, weights=[2, 1]))

if __name__ == "__main__":
    deck.save("bindings.html")
```

What to notice:

- **A track has a leading sample axis.** `static` has shape `[11, V, 3]`: 11 vertex arrays. A
  `(Track, faces)` tuple is a mesh whose vertices move and whose faces stay the same.
- **Where the samples sit.** Over a `Slider`, `S` samples are spread evenly from `min` to `max`
  unless you give `at=[...]`. Over a `Time`, one sample per frame (`frames` samples), unless you
  give `at=`. Over a `Toggle`, two samples (false, true). Over a `Select`, one per option.
- **Interpolation.** `interp="linear"` (the default) blends numbers, arrays and colours between
  neighbouring samples; `"step"` holds the nearest sample below (for text and other values);
  `"screw"` is for rigid poses ([rigid bodies](rigid-bodies.md)). A `Time` value can be
  fractional while it plays, so a track over time is smooth even with few frames.
- **Direct bindings.** `sk.Text(load)` shows the number (at most 4 significant digits). The
  common props `visible` and `opacity` of every element accept a parameter, a track or a computed
  value: `visible=note` hides the remark when the toggle is off.
- **Controls.** `sk.Controls(load, t, note)` draws a slider, a play button with a scrubber, and a
  switch. The slider snaps to `step`; `loop=True` makes the time line wrap around.

## Computed values: a Python function of parameters

```python
# beam.py
"""A beam under a uniform load: one slider, one select and one toggle drive two computed values."""

import numpy as np

import stagekit as sk

SPAN, EI = 6.0, 20000.0  # m, kN m2


def deflection(load, support):
    """Deflection w(x) [m] at 41 points for a simply supported or a fixed-ended beam."""
    x = np.linspace(0, SPAN, 41)
    if support == "simple":
        return x, load * x * (SPAN**3 - 2 * SPAN * x**2 + x**3) / (24 * EI)
    return x, load * x**2 * (SPAN - x) ** 2 / (24 * EI)


def scene(load, support, exaggerate):
    """What the viewer shows: the deflected axis as segments and the two supports."""
    x, w = deflection(load, support)
    points = np.stack([x, np.zeros_like(x), -w * (100 if exaggerate else 1)], axis=1)
    return {
        "axis": sk.styled(np.stack([points[:-1], points[1:]], axis=1), width=3),  # [P, 2, 3] segments
        "supports": sk.styled([[0, 0, 0], [SPAN, 0, 0]], size=14),
    }


def caption(load, support):
    _, w = deflection(load, support)
    return f"{support} supports, q = {load:.1f} kN/m: largest deflection **{1000 * w.max():.2f} mm**"


load = sk.Slider("load", 0.0, 20.0, value=10.0, step=1.0, label="Load q [kN/m]")
support = sk.Select("support", ["simple", "fixed"], label="Supports")
exaggerate = sk.Toggle("exaggerate", value=True, label="Exaggerate x100")

viewer = sk.Viewer(sk.computed(scene, load=load, support=support, exaggerate=exaggerate), view="front")
text = sk.Text(sk.computed(caption, load=load, support=support), size=28)
app = sk.App(sk.Column(viewer, text, weights=[5, 1]), controls=[load, support, exaggerate], title="Beam")

if __name__ == "__main__":
    app.save("beam.html", bake={"load": 21, "exaggerate": [True]})
```

`sk.computed(f, **arguments)` does not call `f`. It records which arguments are parameters (bound
by keyword) and which are constants. Every argument without a default must be bound. The function
returns what the element shows: geometry for a `Viewer`, series for a `Plot`, a string for a
`Text`.

The same script runs two ways, and nothing in it changes:

```bash
python -m stagekit serve beam.py                                            # live
python -m stagekit build beam.py -o beam.html --bake load=21 --bake exaggerate=true   # static
```

**Live** (`serve`): the browser sends parameter values to the Python process, which calls `scene`
and `caption` and sends the results back. Every combination of the three controls works. See
[apps](apps.md).

**Baked** (`save(bake=...)` or `build --bake`): the functions are called over a grid of parameter
values when the page is written, and the results become tracks. The page then works offline,
with no Python. Give the grid to the deck once, `App(..., bake={"load": 21, "exaggerate": [True]})`
or `Deck(..., bake=...)`, and `save()`, `build`, `check`, `shot`, `sheet`, `pdf`, `video` and
`pptx` all use it whenever they get no bake of their own (`serve` ignores it). A function bound in
two places with the same parameters is called once per grid point. The bake specification says
how to sample each parameter:

| you write | meaning |
|---|---|
| `{"load": 21}` | 21 values spread evenly over the slider (a slider must always be listed) |
| `{"load": [0, 5, 10, 20]}` | exactly these values |
| `{"exaggerate": [True]}` | one value: the parameter is held there, and its control does nothing |
| nothing for a `Select`, `Toggle` or `Time` | every option, both values, every frame |

## What bake costs

- **Function calls.** Each computed value is called once per point of its own grid. `caption`
  depends on `load` (21 values) and `support` (2 options): 42 calls. `scene` also depends on
  `exaggerate`, held at one value: 42 calls too.
- **At most two swept parameters per function.** A function of three swept parameters is an
  error that names it; hold one at a single value, as above, or serve the deck live.
- **Two sliders interpolate along one only.** With two swept parameters the page stores nested
  tracks: interpolated along one parameter, stepped along the other (a `Select` or `Toggle` is
  chosen as the stepped one when there is one). Between two baked values of the stepped slider,
  the picture jumps.
- **Page size.** Every sample's arrays are stored. Arrays that do not change (the faces of a mesh
  whose vertices move) are stored once, because buffers are shared by content. When the objects
  keep their names and vertex counts over the grid, only the changing fields become tracks; when
  the topology changes, every sample is a whole set of objects. `save()` prints the page size, and
  `check` warns when one track holds more than 10 MB or a grid has more than 1000 samples.
- **Between samples, the browser interpolates.** Vertex positions, numbers and colours blend
  linearly; text and other values step. 20 to 30 samples over a slider are usually enough for a
  smooth picture; a curve that bends sharply needs more, or a track you compute yourself at the
  values that matter (`bake={"load": [...]}`).

## Choosing

| the value | use |
|---|---|
| you computed it already, one sample per increment or load level | a `Track` |
| a function of one or two parameters, and the talk must work offline | `computed`, baked |
| a function of three or more parameters, or too expensive to sweep | `computed`, served live |

A deck can mix all three. A deck with computed values must be baked or served: `save()` with no
bake grid (neither `bake=` nor one on the deck) raises an error that names the values and the
command to bake them, with a `--bake` for every parameter that needs one.
