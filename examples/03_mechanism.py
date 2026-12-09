"""A four-hinge collapse mechanism of a masonry arch: rigid blocks played and scrubbed in the browser.

A semicircular arch of voussoirs under a point load fails by opening four hinges A, B, C, D (at
the intrados and extrados in turn), which cut it into three rigid parts: with the ground, a planar
four-bar linkage. The script turns the first part about A by a growing angle, solves the linkage
for the other two, and gives every block its 4x4 pose at each increment (the blocks of a part
share its pose). By virtual work it also finds the load the arch carries at each increment.

In the browser the poses are one Track over a Time parameter, interpolated by screw motion, so a
block rocking about a hinge keeps the hinge still between samples. The plot's cursor is the same
parameter: dragging it along the load-displacement curve moves the blocks.
"""

import numpy as np
from compas.datastructures import Mesh

import stagekit as sk

RADIUS, THICKNESS, DEPTH = 2.0, 0.3, 1.0  # m, centre line of a semicircle
INNER, OUTER = RADIUS - THICKNESS / 2, RADIUS + THICKNESS / 2
BLOCKS = 13
WEIGHT = 20.0  # kN/m3
ANGLES = np.pi - np.arange(BLOCKS + 1) * np.pi / BLOCKS  # joint j, from the left springing (j = 0)
HINGES = {"A": (0, INNER), "B": (4, OUTER), "C": (10, INNER), "D": (BLOCKS, OUTER)}  # joint, radius
PART = np.searchsorted([HINGES["B"][0], HINGES["C"][0]], np.arange(BLOCKS), side="right")  # 0, 1, 2
INCREMENTS = 61
CRANK = np.radians(np.linspace(0.0, -10.0, INCREMENTS))  # rotation of the first part about A

FACES = [[3, 2, 1, 0], [5, 6, 7, 4], [1, 5, 4, 0], [2, 6, 5, 1], [3, 7, 6, 2], [0, 4, 7, 3]]


def block(xz):
    """A prism of depth DEPTH (along y) on four (x, z) corners, clockwise from the lower left."""
    vertices = [[x, -DEPTH / 2, z] for x, z in xz] + [[x, DEPTH / 2, z] for x, z in xz]
    return Mesh.from_vertices_and_faces(vertices, FACES)


def joint_point(joint, radius):
    return np.array([radius * np.cos(ANGLES[joint]), radius * np.sin(ANGLES[joint])])


def bodies():
    """The voussoirs v0..v12, then the two abutments (which do not move), each a list of objects."""
    out = {}
    for i in range(BLOCKS):
        corners = [joint_point(i, INNER), joint_point(i, OUTER), joint_point(i + 1, OUTER), joint_point(i + 1, INNER)]
        out[f"v{i}"] = [block(corners)]
    for name, x0, x1 in [("left", -OUTER - 0.3, -INNER + 0.3), ("right", INNER - 0.3, OUTER + 0.3)]:
        out[name] = [block([(x0, -0.6), (x0, 0.0), (x1, 0.0), (x1, -0.6)])]
    # each hinge is labelled on a block it moves with: (body, align, offset)
    places = {"A": ("left", "right", (0, -12)), "B": ("v4", "left", (0, 0))}
    places.update({"C": ("v10", "left", (0, 0)), "D": ("right", "right", (0, -12))})
    for key, (joint, radius) in HINGES.items():
        body, align, offset = places[key]
        x, z = joint_point(joint, radius)
        out[body].append(sk.label(key, [x, -DEPTH / 2, z], align=align, offset=offset, size=24, name=f"hinge-{key}"))
    return out


def rotation(angle):
    c, s = np.cos(angle), np.sin(angle)
    return np.array([[c, -s], [s, c]])


def linkage(crank, previous_c):
    """(rotation, translation) in the x-z plane of the three parts, and the new position of hinge C."""
    a, b, c, d = (joint_point(*HINGES[k]) for k in "ABCD")
    b1 = a + rotation(crank) @ (b - a)
    r1, r2, gap = np.linalg.norm(c - b), np.linalg.norm(c - d), np.linalg.norm(d - b1)
    along = (r1**2 - r2**2 + gap**2) / (2 * gap)
    e = (d - b1) / gap
    across = np.sqrt(r1**2 - along**2) * np.array([-e[1], e[0]])
    c1 = min(b1 + along * e + across, b1 + along * e - across, key=lambda p: np.linalg.norm(p - previous_c))
    turn = lambda u, v: np.arctan2(v[1], v[0]) - np.arctan2(u[1], u[0])  # noqa: E731
    parts = []
    for angle, pivot, moved in [(crank, a, a), (turn(c - b, c1 - b1), b, b1), (turn(c - d, c1 - d), d, d)]:
        r = rotation(angle)
        parts.append((r, moved - r @ pivot))
    return parts, c1


def pose(r, t):
    """The 4x4 pose (row-major, rest to world) of a motion in the x-z plane."""
    return np.array([[r[0, 0], 0, r[0, 1], t[0]], [0, 1, 0, 0], [r[1, 0], 0, r[1, 1], t[1]], [0, 0, 0, 1]])


def mechanism():
    """Poses [INCREMENTS, BODIES, 4, 4] and the motions of the three parts at every increment."""
    c = joint_point(*HINGES["C"])
    motions, poses = [], []
    for crank in CRANK:
        parts, c = linkage(crank, c)
        motions.append(parts)
        poses.append([pose(*parts[PART[i]]) for i in range(BLOCKS)] + [np.eye(4), np.eye(4)])
    return np.array(poses), motions


def check_hinges_open(motions):
    """Every hinge joint opens on its far side: the blocks never overlap."""
    ground = (np.eye(2), np.zeros(2))
    for parts in motions:
        sides = [(ground, parts[0]), (parts[0], parts[1]), (parts[1], parts[2]), (parts[2], ground)]
        for (joint, radius), (left, right) in zip(HINGES.values(), sides):
            far = joint_point(joint, INNER + OUTER - radius)
            normal = left[0] @ np.array([np.sin(ANGLES[joint]), -np.cos(ANGLES[joint])])
            gap = np.dot((right[0] @ far + right[1]) - (left[0] @ far + left[1]), normal)
            assert gap > -1e-9, f"joint {joint} closes by {-gap:.2e} m"


def load_curve(motions):
    """The downward displacement [mm] of hinge B, and the load there [kN] in equilibrium (virtual work)."""
    step = CRANK[1] - CRANK[0]
    mid = (ANGLES[:-1] + ANGLES[1:]) / 2
    half = (ANGLES[0] - ANGLES[1]) / 2
    r = 2 / 3 * (OUTER**3 - INNER**3) / (OUTER**2 - INNER**2) * np.sin(half) / half
    centres = np.stack([r * np.cos(mid), r * np.sin(mid)], axis=1)
    weight = WEIGHT * half * (OUTER**2 - INNER**2) * DEPTH
    b = joint_point(*HINGES["B"])
    heights = np.array([[(p[PART[i]][0] @ centres[i] + p[PART[i]][1])[1] for i in range(BLOCKS)] for p in motions])
    load_z = np.array([(p[0][0] @ b + p[0][1])[1] for p in motions])
    rise = np.gradient(weight * heights.sum(axis=1), step)  # rate of work of the self-weight
    fall = -np.gradient(load_z, step)  # rate of descent of the load
    return (b[1] - load_z) * 1000, rise / fall


poses, motions = mechanism()
check_hinges_open(motions)
displacement, load = load_curve(motions)

t = sk.Time("increment", frames=INCREMENTS, fps=20, label="Increment")
viewer = sk.Viewer(bodies(), poses=sk.Track(t, poses, interp="screw"), view="front", name="arch")
plot = sk.Plot(
    sk.Series(displacement, load, name="load"),
    x="displacement under the load [mm]",
    y="load P [kN]",
    cursor=t,
    cursor_x=sk.Track(t, displacement.astype(np.float32)),
    cursor_series="load",
)
app = sk.App(sk.Row(viewer, plot, weights=[3, 2]), controls=[t], title="Arch mechanism")

if __name__ == "__main__":
    app.save("mechanism.html")
