"""A masonry arch as a function of its rise: live in Python, or baked into a static page.

The voussoirs of a circular arch of fixed span are a plain function of the rise. A slider sets
the rise; ``computed()`` binds the functions that draw the blocks and their thrust line (in a
Viewer) and the current horizontal thrust (in a Plot of thrust against rise) to that slider. The
plot's cursor is the same parameter: dragging it changes the rise too.

The same script runs both ways. The app carries its bake grid (``bake={"rise": 29}``), so every
command that writes or checks a static page uses it without a ``--bake`` option:

    python 02_arch_rise.py                         # writes arch_rise.html, then serves live
    python -m stagekit serve 02_arch_rise.py       # live: Python computes every state
    python -m stagekit build 02_arch_rise.py       # static: 29 precomputed states
    python -m stagekit shot 02_arch_rise.py --param rise=2.0 -o highest.png
"""

import numpy as np
from compas.datastructures import Mesh
from compas.geometry import Polyline

import stagekit as sk

SPAN = 4.0  # m, between the springing points
THICKNESS = 0.3  # m
DEPTH = 1.0  # m
BLOCKS = 16
WEIGHT = 20.0  # kN/m3

# the six faces of a block whose eight corners are four (x, z) points at y = -DEPTH/2, then at +DEPTH/2
FACES = [[3, 2, 1, 0], [5, 6, 7, 4], [1, 5, 4, 0], [2, 6, 5, 1], [3, 7, 6, 2], [0, 4, 7, 3]]


def circle(rise):
    """Radius, centre height and half opening angle of the arch's centre line."""
    radius = (SPAN**2 / 4 + rise**2) / (2 * rise)
    return radius, rise - radius, np.arcsin(SPAN / (2 * radius))


def joint_angles(rise):
    radius, _, half = circle(rise)
    return np.linspace(np.pi / 2 + half, np.pi / 2 - half, BLOCKS + 1)  # left springing to right


def voussoirs(rise):
    """One COMPAS mesh per voussoir, in the x-z plane, from the left springing to the right."""
    radius, zc, _ = circle(rise)
    inner, outer = radius - THICKNESS / 2, radius + THICKNESS / 2
    angles = joint_angles(rise)
    blocks = []
    for a, b in zip(angles[:-1], angles[1:]):
        xz = [(r * np.cos(t), zc + r * np.sin(t)) for r, t in [(inner, a), (outer, a), (outer, b), (inner, b)]]
        vertices = [[x, -DEPTH / 2, z] for x, z in xz] + [[x, DEPTH / 2, z] for x, z in xz]
        blocks.append(Mesh.from_vertices_and_faces(vertices, FACES))
    return blocks


def weights_and_centroids(rise):
    """Weight [kN] and centroid (x, z) of every voussoir (annular sectors)."""
    radius, zc, _ = circle(rise)
    inner, outer = radius - THICKNESS / 2, radius + THICKNESS / 2
    angles = joint_angles(rise)
    step = angles[0] - angles[1]
    area = step / 2 * (outer**2 - inner**2)
    r = 2 / 3 * (outer**3 - inner**3) / (outer**2 - inner**2) * np.sin(step / 2) / (step / 2)
    mid = (angles[:-1] + angles[1:]) / 2
    return np.full(BLOCKS, WEIGHT * area * DEPTH), r * np.cos(mid), zc + r * np.sin(mid)


def thrust(rise):
    """Horizontal thrust [kN] of the thrust line through the middle of the crown and springing joints."""
    w, x, _ = weights_and_centroids(rise)
    right = x > 0
    return float(np.sum(w[right] * (SPAN / 2 - x[right])) / rise)


def thrust_line(rise):
    """The funicular polygon of the self-weight, from springing to springing, on the front face."""
    w, x, _ = weights_and_centroids(rise)
    h = thrust(rise)
    right = x > 0
    xs = np.concatenate([[0.0], x[right], [SPAN / 2]])
    moments = [np.sum(w[right] * np.clip(xi - x[right], 0, None)) for xi in xs]
    zs = rise - np.array(moments) / h
    half = [[xi, -DEPTH / 2 - 0.01, zi] for xi, zi in zip(xs, zs)]
    mirrored = [[-p[0], p[1], p[2]] for p in reversed(half[1:])]
    return Polyline(mirrored + half)


def arch(rise):
    """What the viewer shows: the blocks and the thrust line."""
    return {"blocks": voussoirs(rise), "thrust": sk.styled(thrust_line(rise), width=3)}


def thrust_point(rise):
    return sk.Series([rise], [thrust(rise)], kind="scatter", size=12, name="now")


def caption(rise):
    return f"rise {rise:.2f} m, span {SPAN:.0f} m: horizontal thrust **{thrust(rise):.1f} kN** per m of depth"


rise = sk.Slider("rise", 0.6, 2.0, value=1.2, step=0.05, label="Rise [m]")
rises = np.linspace(rise.min, rise.max, 57)
curve = sk.Series(rises, [thrust(f) for f in rises], name="thrust")

viewer = sk.Viewer(sk.computed(arch, rise=rise), view=(-90, 20), name="arch")
plot = sk.Plot(curve, sk.computed(thrust_point, rise=rise), x="rise [m]", y="horizontal thrust [kN]", cursor=rise)
text = sk.Text(sk.computed(caption, rise=rise), size=24)
app = sk.App(
    sk.Row(viewer, sk.Column(plot, text, weights=[5, 1]), weights=[3, 2]),
    controls=[rise],
    title="Arch rise",
    bake={"rise": 29},  # the static page: 29 precomputed states (save, build, check, shot, sheet)
)

if __name__ == "__main__":
    app.save("arch_rise.html")  # static: baked with the app's grid, no Python needed
    app.serve()  # live: Python computes each state as the slider moves
