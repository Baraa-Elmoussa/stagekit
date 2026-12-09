# Rigid bodies

Blocks that move without deforming (voussoirs of an arch, stones of a wall, parts of a
mechanism) are *rigid bodies*. stagekit sends the geometry of each body once, in its rest
position, and then only its *pose*: a 4x4 matrix per body that maps rest coordinates to world
coordinates. A pose track over a `Time` parameter animates the bodies; nothing else is re-sent.

```python
# rocking.py
"""Rigid blocks moved by poses: screw against linear interpolation, and small rotations magnified."""

import numpy as np
from compas.geometry import Box
from compas.geometry import Frame
from compas.geometry import Rotation

import stagekit as sk


def pier(width=0.4, height=1.2):
    """A base slab and a block standing on it, as named bodies (rest coordinates, z up)."""
    return {
        "base": Box(2.0, 1.0, 0.2, frame=Frame([0, 0, -0.1])),
        "block": Box(width, 0.6, height, frame=Frame([0, 0, height / 2])),
    }


def tilted(angle, toe=(0.2, 0, 0)):
    """Poses [2, 4, 4] (base, block): the block turned by angle about the y axis through its toe."""
    turn = Rotation.from_axis_and_angle([0, 1, 0], angle, point=toe)
    return np.array([np.eye(4), np.asarray(turn.matrix)])


# 1. two samples only, seen halfway: screw keeps the block rigid, linear does not
u = sk.Slider("u", 0.0, 1.0, value=0.5, label="Between the two samples")
two = np.array([tilted(0.0), tilted(np.radians(70))])  # [S=2, N=2, 4, 4]
screw = sk.Viewer(pier(), poses=sk.Track(u, two, interp="screw"), view="front", name="screw")
linear = sk.Viewer(pier(), poses=sk.Track(u, two, interp="linear"), view="front", name="linear")

# 2. a rotation of half a degree, drawn as it is and magnified 40 times
t = sk.Time("t", frames=31, fps=15, label="Increment")
small = np.array([tilted(a) for a in np.radians(np.linspace(0.0, 0.5, t.frames))])  # [31, 2, 4, 4]
true_size = sk.Viewer(pier(), poses=sk.Track(t, small, interp="screw"), view="front", name="true_size")
magnified = sk.Viewer(
    pier(), poses=sk.Track(t, small, interp="screw"), scale=40, view="front",
    styles={"block": {"color": "#e69f00"}}, name="magnified",
)

deck = sk.Deck("Rigid bodies")
s = deck.slide("Halfway between two poses: screw (left), linear (right)")
s.add(sk.Column(sk.Row(screw, linear), sk.Controls(u), weights=[5, 1]))
s = deck.slide("Half a degree: true size (left), magnified 40 times (right)")
s.add(sk.Column(sk.Row(true_size, magnified), sk.Controls(t), weights=[5, 1]))
s.step(t=t.end, duration=2.0)

if __name__ == "__main__":
    deck.save("rocking.html")
```

## Bodies and poses

When a `Viewer` gets `poses=`, each of its objects is one body. With a single dict, as here, each
entry is a body named by its key (`base`, `block`); with a single list, each item is a body
(`body0`, `body1`, ...). A body may hold several objects, for example a block and a label that
moves with it: `{"v4": [block, sk.label("B", hinge)]}`.

`poses` is one of:

- an array `[N, 4, 4]`: one fixed pose per body;
- a dict body name -> pose (bodies left out keep the identity);
- a `Track` with values `[S, N, 4, 4]`: `S` samples of every pose, usually over a `Time`.

Matrices are row-major, as in numpy and COMPAS: the translation is the last column
(`pose[:3, 3]`), and the last row is `0 0 0 1`. A COMPAS `Transformation` or `Frame` works for a
fixed pose. For a track, stack plain arrays: `np.asarray(rotation.matrix)` per pose, or
`stagekit.scene.poses_array(nested_lists_of_transformations)`. Poses must be rigid (orthonormal
rotation); a pose that is not raises an error.

Do not move the bodies' geometry yourself: give it once in rest coordinates and let the poses move
it. A body's geometry cannot be a computed value; a computed *pose* can, through
`poses=sk.computed(f, ...)` returning `[N, 4, 4]`.

## Why screw interpolation

Between two samples the browser has to invent the poses in between. `interp="linear"` blends the
16 numbers of each matrix. The blend of two rotation matrices is not a rotation: the block
shrinks and its toe slides, as the right viewer of the first slide shows.

`interp="screw"` uses the fact that any rigid motion from pose A to pose B is a rotation about one
axis in space combined with a slide along that axis (a *screw* motion). Halfway between A and B
is half the rotation about the same axis and half the slide. A block rocking about its toe keeps
its toe still at every intermediate pose, and it stays rigid. When the rotation vanishes, the
screw is a pure translation, interpolated linearly.

So use `"screw"` for every pose track. With it, a few samples are enough for large rotations;
with `"linear"` you need samples close enough that the shrinking does not show.

## Magnifying small displacements

Real mechanisms often move by fractions of a degree. `Viewer(..., scale=k)` multiplies the screw
of each pose, measured from the rest pose, by `k`: the rotation angle and the slide grow `k`
times, about the same axis. A hinge stays a hinge. The magnification happens in Python when the
page is built; the page carries the magnified poses, and `scale` needs `poses=`.

Say so on the slide (as the title does here): a magnified mechanism is a picture, not the result.

## Styles of bodies

`styles={"block": {"color": "#e69f00"}}` overrides the colour, opacity or visibility of a body or
an object by name. `styles` is settable by a step, and colours and opacity tween:

```python
# fragment: fade every body but the block over one step
s.step(magnified.set(styles={"base": {"opacity": 0.2}}), duration=0.8)
```

## Morphing bodies between slides

On a slide with `transition="morph"`, a viewer with the same element name as one on the previous
slide is animated from it. If both have a bodies object with the same name and the same number
of bodies, their poses are tweened by screw too. See [decks](decks.md).

## Mechanisms from a solver

The pattern for results of an analysis (a limit analysis, a discrete element run, a kinematic
solver): one body per block, in rest coordinates; the solver's pose of every block at every
increment, stacked into `[increments, blocks, 4, 4]`; a `Time` with `frames=increments`;
`interp="screw"`. `examples/03_mechanism.py` does this for a four-hinge arch mechanism and links
the increment to a load-displacement plot ([plots](plots.md)).

This is much lighter than a deforming mesh: 200 blocks over 120 increments are 200 x 120 matrices
of 16 float32 numbers (1.5 MB, about 2 MB once base64-encoded in a single-file page), instead of
every vertex at every increment. See [performance](../performance.md).
