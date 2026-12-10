# Apps

An `App` is a deck of one slide with an app layout: a main area on the left and a panel of
controls on the right. Served *live*, its computed values are recomputed by your Python process
each time a control moves, so the function can be anything you can run: a solver, a form finding,
a call into your own package.

```python
# plate.py
"""A live app: a simply supported plate under a uniform load, solved by finite differences on each change."""

import numpy as np

import stagekit as sk

N = 33  # grid nodes per side, edges included
D = 30e6 * 0.2**3 / (12 * (1 - 0.2**2))  # plate stiffness [kN m] (E = 30 GPa, t = 0.2 m)


def laplacian(n, h):
    """The second-difference matrix of n interior nodes spaced h, with zero values at both ends."""
    return (np.eye(n, k=1) + np.eye(n, k=-1) - 2 * np.eye(n)) / h**2


def deflection(load, aspect):
    """Grid points [N*N, 2] and deflection [N*N] of an a x b plate (Marcus: two Poisson solves)."""
    a, b = 4.0, 4.0 * aspect
    n = N - 2
    lap = np.kron(laplacian(n, a / (N - 1)), np.eye(n)) + np.kron(np.eye(n), laplacian(n, b / (N - 1)))
    moment = np.linalg.solve(lap, -load * np.ones(n * n))  # lap M = -q, M = 0 on the edges
    inner = np.linalg.solve(lap, -moment / D)  # lap w = -M / D, w = 0 on the edges
    w = np.zeros((N, N))
    w[1:-1, 1:-1] = inner.reshape(n, n)
    x, y = np.meshgrid(np.linspace(0, a, N), np.linspace(0, b, N), indexing="ij")
    return np.stack([x.ravel(), y.ravel()], axis=1), w.ravel()


ROW, COL = np.meshgrid(np.arange(N - 1), np.arange(N - 1), indexing="ij")
CORNER = (ROW * N + COL).ravel()
FACES = np.stack([CORNER, CORNER + N, CORNER + N + 1, CORNER + 1], axis=1)


def plate(load, aspect, grid):
    plan, w = deflection(load, aspect)
    vertices = np.column_stack([plan, -200.0 * w])  # deflection drawn 200 times larger
    return sk.styled((vertices, FACES), name="plate", scalars=1000 * w, range=[0.0, 3.0], mesh_edges=grid)


def summary(load, aspect):
    _, w = deflection(load, aspect)
    return f"q = {load:.0f} kN/m2 on 4.0 x {4 * aspect:.1f} m: largest deflection **{1000 * w.max():.2f} mm**"


load = sk.Slider("load", 0.0, 20.0, value=10.0, step=1.0, label="Load q [kN/m2]")
aspect = sk.Slider("aspect", 1.0, 3.0, value=1.5, step=0.1, label="Aspect b / a")
grid = sk.Toggle("grid", value=True, label="Grid lines")

viewer = sk.Viewer(sk.computed(plate, load=load, aspect=aspect, grid=grid), view="iso", orbit=True, name="view")
text = sk.Text(sk.computed(summary, load=load, aspect=aspect), size=26, name="summary")
app = sk.App(sk.Column(viewer, text, weights=[8, 1]), controls=[load, aspect, grid], title="Plate")

if __name__ == "__main__":
    app.serve()
```

`python plate.py` starts a local server, opens the page in the browser and blocks until Ctrl-C.
`python -m stagekit serve plate.py` does the same from the command line, with `--port`,
`--no-open` and `--no-reload`. Live mode needs the `live` extra (`pip install "stagekit[live]"`).

## The layout

`App(*elements, controls=[...], title=...)` stacks `elements` in a column (the main area, three
quarters of the width) and draws one widget per parameter in `controls` in a panel on the right.
`title` is the browser tab's title; an app has no title bar. The app uses the element names
`main`, `controls` and `app` for its own layout, so do not give these names to your elements.
For another arrangement, build the slide yourself: a `Deck` with one slide and `sk.Controls(...)`
where you want them.

## What happens when a slider moves

1. The browser sends the values of every parameter the live values depend on, at most once per
   animation frame, numbered in sequence.
2. The server computes only the newest request it has received. Requests still waiting when a
   newer one arrives are dropped, so a fast drag never builds up a queue. This is *latest wins*.
3. The function runs in a thread pool, away from the server's event loop, so the page stays
   responsive while it computes.
4. Results are cached by function and by the values of that function's own parameters: moving
   `grid` recomputes `plate` but not `summary`, and going back to a value already seen costs
   nothing (up to 256 cached results).
5. The answer is one binary message: a small JSON header plus the raw arrays. The browser applies
   it only if it is newer than what it shows. Until then the previous picture stays on screen.

So the page follows the hand as fast as the function allows. Each call here solves two dense
systems of 961 unknowns. A function that takes seconds still works, but the picture updates
less often. If a function raises, the traceback is printed in the terminal, the page shows the
message, and the last good picture stays.

## Hot reload

While the server runs, it watches the script and the modules it imports from its own folder.
Save a change and the script runs again; every open page reloads and keeps its slide, its position
and the parameter values you had set. If the new script fails, the error is shown and the last
good version keeps being served. `--no-reload` (or `serve(reload=False)`) turns this off.

This works for decks too: `python -m stagekit serve talk.py` while you write a talk.

## The same app, static

A static copy needs every computed value baked ([parameters](parameters.md)): at most two swept
parameters per function, the others held at one value.

```bash
python -m stagekit build plate.py -o plate.html --bake load=11 --bake aspect=11 --bake grid=true
```

This calls `plate` and `summary` 121 times each, and the page works offline. The toggle is held
at `true`, so its switch does nothing there. When a scalar field is baked, its colour range
becomes the union of the ranges of all samples; giving `range=` (as above) keeps the colours the
same live and baked.

## In a notebook

In Jupyter, a deck, an app or a single element displays itself as an inline static page. Its
computed values are baked over 9 samples per parameter when they depend on one or two
parameters; otherwise the cell says to use `serve()`. `app.serve()` in a notebook runs the server
in the background and returns it; call `.stop()` on it to end it.

## Choosing live or baked

| | live (`serve`) | baked (`save(bake=...)`) |
|---|---|---|
| needs at view time | this Python process | a browser |
| parameters per function | any number | at most two swept |
| cost | one call per change | one call per grid point, at build time |
| between grid points | the exact value | interpolated or stepped |
| for | exploring, a lab meeting, a function too slow to sweep | a talk, a shared file, an archive |

`check` and the screenshot tools run a live app against a server of their own. Bake it for the
pictures you rely on: a slow function may not have answered when the screenshot is taken (see
[checking](checking.md)).
