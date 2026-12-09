# Show geometry

A `Viewer` is the 3D element. It takes COMPAS objects, plain `(vertices, faces)` tuples and numpy
arrays, converts them to *scene objects* (meshes, lines, points, arrows, labels) when the page is
built, and draws them as a line drawing: flat faces plus their real edges. z is up, as in COMPAS.

## One call

```python
# dodecahedron.py
from compas.datastructures import Mesh

import stagekit as sk

sk.show(Mesh.from_polyhedron(12))
```

`show()` writes a self-contained page to a temporary file and opens it in the browser. The viewer
orbits: drag to turn, shift-drag or right-drag to pan, scroll to zoom, double-click to go back to
the first view. Give `path="mesh.html"` to choose the file, or `open=False` to only write it.
Any `Viewer` option works here too, for example `sk.show(mesh, view="top")`.

## A scene with many kinds of objects

```python
# portal.py
"""A portal frame: COMPAS shapes, a (vertices, faces) slab, numpy points and lines, arrows, labels."""

import numpy as np
from compas.geometry import Box
from compas.geometry import Frame
from compas.geometry import Polyline

import stagekit as sk

H, L, B = 3.0, 6.0, 4.0  # height, span and bay width [m]

columns = [Box(0.3, 0.3, H, frame=Frame([x, y, H / 2])) for x in (0, L) for y in (0, B)]
beams = [Box(L + 0.3, 0.3, 0.5, frame=Frame([L / 2, y, H + 0.25])) for y in (0, B)]

# the roof slab as a plain (vertices, faces) tuple: a 6 x 4 grid of quads at z = H + 0.5
i, j = np.meshgrid(np.arange(7), np.arange(5), indexing="ij")
vertices = np.stack([i.ravel() * L / 6, j.ravel() * B / 4, np.full(i.size, H + 0.5)], axis=1)
corner = (i[:-1, :-1] * 5 + j[:-1, :-1]).ravel()
faces = np.stack([corner, corner + 5, corner + 6, corner + 1], axis=1)

# the deflected beam, magnified, as a COMPAS polyline in front of the frame
x = np.linspace(0, L, 25)
sag = H + 0.25 - 0.4 * np.sin(np.pi * x / L)
deflected = Polyline(np.stack([x, np.full_like(x, -0.4), sag], axis=1).tolist())

supports = np.array([[x, y, 0.0] for x in (0, L) for y in (0, B)])  # numpy [P, 3]: points
grid = np.array([[[x, -1, 0], [x, B + 1, 0]] for x in (0, L)])  # numpy [P, 2, 3]: segments
tops = vertices[::3] + [0, 0, 1.0]  # one arrow per origin: vectors must have the same length
loads = sk.arrows(tops, np.tile([0, 0, -0.8], (len(tops), 1)), color="#d55e00")

scene = {
    "columns": columns,
    "beams": sk.styled(beams, color="#d9d9d9"),
    "slab": sk.styled((vertices, faces), mesh_edges=True, opacity=0.7),
    "deflected": sk.styled(deflected, width=2.5, dashed=True),
    "supports": sk.styled(supports, size=12),
    "grid": sk.styled(grid, width=1),
    "loads": loads,
    "A": sk.label("A", [0, 0, 0], align="below"),
    "B": sk.label("B", [L, 0, 0], align="below"),
}

iso = sk.Viewer(scene, view="iso", hidden_edges=True, name="iso")
front = sk.Viewer(scene, view="front", orbit=True, name="front")
deck = sk.Deck("Portal frame")
deck.slide("One scene, two views").add(sk.Row(iso, front, weights=[3, 2]))

if __name__ == "__main__":
    deck.save("portal.html")
```

Run it with `python portal.py`, or build and check it without running the `__main__` block:

```bash
python -m stagekit build portal.py -o portal.html
python -m stagekit check portal.py
```

### What converts to what

| you give | it becomes |
|---|---|
| COMPAS `Mesh`, `Polyhedron`, `Polygon`, shapes (`Box`, `Sphere`, `Cylinder`, `Cone`, `Capsule`, `Torus`), anything with `to_vertices_and_faces()` | a mesh |
| a `(vertices, faces)` tuple (lists or numpy; faces may be n-gons) | a mesh |
| numpy or nested lists of shape `[P, 3]` or `[3]`, COMPAS `Point`, `Pointcloud` | points |
| shape `[P, 2, 3]` (segments), COMPAS `Line`, `Polyline` | lines |
| `sk.arrows(origins, vectors)`, `(point, Vector)` pairs, COMPAS `Frame` (its three axes) | arrows |
| `sk.label(text, point)` | a text label at a 3D point |
| a COMPAS model (anything with `elements()`) | each element's geometry |
| a list or tuple | its items, flattened |
| a dict | its values, each named by its key |

A `Vector` alone raises a `TypeError`: it has no origin. Give `(point, vector)` or use `arrows()`.

### Names

Every scene object has a name, unique within its viewer. Dict keys are the names you choose
(`"slab"`, `"loads"`). The items of a list under a key are named after it and their type
(`columns-box0`, `columns-box1`, ...). Objects you do not name get `mesh0`, `points0`, and so
on. Names matter later: `styles` and steps address objects by name, and a morph between slides
pairs bodies by name. A name holds letters, digits, `_` and `-`, and no dots.

### Styling one object

`sk.styled(item, **options)` wraps any object with display options. The common ones:

| option | applies to | effect |
|---|---|---|
| `name`, `color`, `opacity`, `visible` | everything | name, main colour (`"#rrggbb"`), 0..1, shown or not |
| `edges`, `mesh_edges`, `feature_angle`, `edge_color` | meshes | feature edges on or off; every polygon edge thin; crease angle in degrees; edge colour |
| `scalars`, `colormap`, `range`, `colors` | meshes | a scalar field (one value per vertex or per face) on `"sequential"` or `"diverging"`; explicit colours |
| `width`, `dashed` | lines, arrows | width in logical px; dashed |
| `size` | points | dot diameter in logical px |
| `scale`, `head_size` | arrows | factor on the vectors; head length in px |
| `resolution` | COMPAS shapes | tessellation, for example `resolution=24` for a lighter sphere |

`python -m stagekit api styled` lists them all. Options that do not apply to an object are ignored.
Sizes and widths are in logical pixels of the slide, so they do not change with the zoom.

### Edges

The viewer draws faces flat and then the edges that matter: boundary edges (on one face) and
crease edges (where the faces meet at more than `feature_angle`, 30 degrees by default). Edges
between faces in one plane are not drawn, and the diagonals of triangulated polygons are never
drawn. `mesh_edges=True` adds every polygon edge as a thin line, which suits a slab or a net.
`hidden_edges=True` on the `Viewer` draws the edges hidden behind faces again, dashed and lighter.

Smooth curved surfaces have no crease edges, so a sphere is drawn as shaded faces with no outline:
silhouettes are not drawn (see [limits](../limits.md)).

### Views and the camera

`view` is a named view (`iso`, `front`, `back`, `left`, `right`, `top`) or `(azimuth, elevation)`
in degrees. The projection is orthographic unless `projection="perspective"`. `camera` overrides
parts of the view: `camera={"zoom": 1.5, "target": [3, 0, 2]}`. A zoom of 1 fits the scene: its
bounding box, projected for this view, fills the viewer with a small margin (8 %) and room for the
labels, so a long thin beam seen from the front fills the width. `zoom` multiplies that fit (2
shows half as much) and `target` moves the centre of the view without changing the scale
(`python -m stagekit api Camera` lists the fields). `orbit=True` lets the mouse turn, pan and zoom
(the scale stays as it was while you orbit); double-click returns to the camera the script set. A
step can move the camera (see [decks](decks.md)).

The scene bounds are measured once, on the first drawing. If a parameter makes the geometry grow
a lot, look at the largest state (`python -m stagekit shot deck.py --param p=...`) and set a zoom
below 1 if it leaves the frame.

### Labels and arrows

`sk.label(text, point, align="above", offset=(0, -10), size=20)` places plain text at a 3D point.
The text is HTML over the canvas, so it stays sharp and the same size at any zoom. `align` is one
of `center`, `left`, `right`, `above`, `below`. A label is never cut at the edge of the viewer: when
its point is inside the view, its text is moved just enough to stay inside; when the point leaves
the view (a camera zoomed into a detail), the label is hidden.

`sk.arrows(origins, vectors)` takes `[A, 3]` tails and `[A, 3]` vectors, or one tail `[3]` shared
by all vectors. Give one vector per origin: `vectors` is not repeated for you. `scale=` multiplies
the drawn vectors, which is how a force of 120 kN is drawn 1.2 m long (`scale=0.01`).

### Scalars on a mesh

```python
# fragment: colour a mesh by a value per vertex
heights = vertices[:, 2]
viewer = sk.Viewer(sk.styled((vertices, faces), scalars=heights, colormap="diverging", range=[-1, 1]))
```

One value per vertex or per face (stagekit tells them apart by count, and asks for
`scalars={"values": v, "on": "face"}` when both counts are equal). `range` defaults to the minimum
and maximum of the values.
