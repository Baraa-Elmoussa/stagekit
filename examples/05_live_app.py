"""A live app: two sliders and a toggle drive a form finding that takes tens of milliseconds.

A square net of 48 x 48 nodes is form-found by the force density method, one dense linear solve
of 2304 unknowns (some tens of ms): every node carries the same upward load (the net is the form
of a shell), the bars have force density 1 and the edge cables 10, and two opposite corners are
lifted while the other two are lowered. The toggle fixes the whole boundary on straight lines
between the corners, or only the four corners.

``serve()`` calls the function in this Python process whenever a control moves. Moving a slider
fast sends many requests, but only the newest is computed (older ones are dropped) and the last
picture stays on screen until the next one lands: the net follows the hand without a backlog.

    python 05_live_app.py                       # serve live and open the browser
    python -m stagekit serve 05_live_app.py     # the same, with hot reload when this file changes
"""

import numpy as np

import stagekit as sk

N = 48  # nodes per side
SIZE = 10.0  # m


def grid():
    """Plan positions [N*N, 2], bars [E, 2], force densities [E] and quad faces of the net."""
    i, j = np.meshgrid(np.arange(N), np.arange(N), indexing="ij")
    index = i * N + j
    plan = np.stack([i.ravel(), j.ravel()], axis=1) * SIZE / (N - 1) - SIZE / 2
    bars = np.concatenate(
        [
            np.stack([index[:-1, :].ravel(), index[1:, :].ravel()], axis=1),
            np.stack([index[:, :-1].ravel(), index[:, 1:].ravel()], axis=1),
        ]
    )
    on_edge = np.concatenate([(j[:-1, :] % (N - 1) == 0).ravel(), (i[:, :-1] % (N - 1) == 0).ravel()])
    faces = np.stack([index[:-1, :-1], index[1:, :-1], index[1:, 1:], index[:-1, 1:]], axis=-1).reshape(-1, 4)
    return plan, bars, np.where(on_edge, 10.0, 1.0), faces


PLAN, BARS, DENSITY, FACES = grid()


def form_find(load, lift, edges_fixed):
    """Node positions [N*N, 3] in equilibrium under ``load`` per node (upwards)."""
    i, j = np.divmod(np.arange(N * N), N)
    boundary = (i % (N - 1) == 0) | (j % (N - 1) == 0)
    fixed = boundary if edges_fixed else boundary & (i % (N - 1) == 0) & (j % (N - 1) == 0)
    x = np.zeros((N * N, 3))
    x[:, :2] = PLAN
    x[:, 2] = lift * PLAN[:, 0] * PLAN[:, 1] / (SIZE / 2) ** 2  # straight edges between corners at +-lift
    a, b = BARS[:, 0], BARS[:, 1]
    stiffness = np.zeros((N * N, N * N))
    np.add.at(stiffness, (a, b), -DENSITY)
    np.add.at(stiffness, (b, a), -DENSITY)
    np.add.at(stiffness, (a, a), DENSITY)
    np.add.at(stiffness, (b, b), DENSITY)
    free = ~fixed
    loads = np.zeros((free.sum(), 3))
    loads[:, 2] = load
    rhs = loads - stiffness[np.ix_(free, fixed)] @ x[fixed]
    x[free] = np.linalg.solve(stiffness[np.ix_(free, free)], rhs)
    return x


def net(load, lift, edges_fixed):
    """The net as a mesh coloured by height, with every bar drawn."""
    x = form_find(load, lift, edges_fixed)
    return sk.styled((x, FACES), name="net", scalars=x[:, 2], mesh_edges=True)


load = sk.Slider("load", 0.0, 0.02, value=0.015, step=0.001, label="Load")
lift = sk.Slider("lift", -3.0, 3.0, value=2.5, step=0.1, label="Lift [m]")
edges = sk.Toggle("edges_fixed", value=True, label="Fixed edges")

shape = sk.computed(net, load=load, lift=lift, edges_fixed=edges)
viewer = sk.Viewer(shape, view="iso", orbit=True, name="net")
note = sk.Text("Force density method, 48 x 48 nodes, one dense solve per change. Drag to orbit.", size=22)
app = sk.App(sk.Column(viewer, note, weights=[9, 1]), controls=[load, lift, edges], title="Form finding")

if __name__ == "__main__":
    app.serve()
