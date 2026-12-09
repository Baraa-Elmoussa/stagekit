# stagekit: design brief

Working name `stagekit`. A Python-first framework that turns Python data and COMPAS geometry into
interactive, web-based scientific presentations: slide decks, slides that behave like small web
apps, animated geometry, linked plots, orbitable 3D viewers, and mixes of these.

This file is the shared brief for everyone working on the project. Read all of it before writing
code. Where it leaves a detail open, the work package that owns that area decides, writes the
decision down in `docs/contract.md`, and keeps going.

## 1. Non-negotiable rules

1. **Style-neutral.** The framework carries mechanisms, never a house style. Do not import, copy
   or imitate any existing private library, template or presentation style. No institutional or
   project branding, palette, fonts, templates or slide conventions. The default theme is
   deliberately plain: system font stack, near-black on white, one neutral accent, a dark variant.
   Everything visual is a theme token that a user can override from outside the package.
2. **Python never writes HTML for content.** Python emits one versioned JSON document plus binary
   buffers. A prebuilt browser runtime is the only renderer.
3. **Smooth and fast are requirements.** See section 7. A feature that janks is not done.
4. **No Node for users.** The built runtime ships inside the Python package. Node is a
   contributor tool only. Nothing is loaded from a CDN: talks happen offline.
5. **Agent-friendly.** Small closed vocabulary, every element has a `name`, explicit and
   declarative API, errors raised at construction that list the valid choices, machine-readable
   catalog and schema, commands to check and screenshot a result.
6. **COMPAS conventions.** `src/` layout, flat public namespace re-exported from one
   `__init__.py`, plain functions first and thin classes on top, `__data__` / `__from_data__`
   round trip, numpydoc docstrings with short examples, type hints, mirrored tests in `tests/`,
   flat runnable scripts in `examples/`, a `CHANGELOG.md`.

## 2. One idea that covers every format

**Everything that moves is a named parameter.** A slider, a click to the next step, a play
button, dragging a plot cursor and a Python callback are five ways of setting a parameter.
Elements bind their properties to parameters. So a slide-based animation, a slider-driven
animation and an autoplay animation are the same mechanism: a parameter tween.

A bound property reaches the screen in one of three ways, behind one Python API:

- **Track**: values indexed by a parameter, interpolated in the browser (for example one rigid
  pose per body per increment). No Python at view time.
- **Baked computed**: a Python function of parameters, swept over a grid at build time and stored
  as a track. Static, offline, safe for a talk. Meant for one or two parameters.
- **Live computed**: the same function called in a running Python process over a WebSocket.

`save(..., bake=...)` and `serve()` choose between the last two; the user's code does not change.

## 3. Stack (decided)

- Python >= 3.10. Core depends on `numpy` only. COMPAS support is an optional import: geometry
  conversion registers COMPAS types when `compas` is importable. Live mode uses `starlette`,
  `uvicorn`, `websockets` (optional extra `stagekit[live]`).
- Frontend: TypeScript, Vite, Vue 3 with Pinia (one parameter store), three.js for 3D, KaTeX for
  equations, highlight.js (core plus a few languages) for code, `d3-scale` / `d3-shape` /
  `d3-array` for plots, a small Markdown renderer for text.
- The deck engine is our own (no reveal.js): steps here are parameter tweens with exact reverse
  playback, which a fragment model fights. It is small: a fixed logical canvas scaled to the
  window, keyboard and hash navigation, steps, transitions, full screen, a notes view, print CSS.
- Not used: Vuetify, axios, vue-router, any CDN.
- Headless checks and screenshots use the Chrome already installed on the machine through its
  command line (no Playwright or Puppeteer download).

## 4. Repository layout

```
stagekit/
  DESIGN.md  README.md  CHANGELOG.md  pyproject.toml
  src/stagekit/
    __init__.py        flat re-exports of the public API
    document.py        Deck, Slide, Step, Patch, base Node; to_json / from_json
    elements.py        Text, Svg, Image, Video, Code, Equation, Table, Viewer, Plot,
                       Row, Column, Grid, Stack, Controls, Connector, Custom
    params.py          Param, Slider, Toggle, Select, Time, Track, computed()
    theme.py           neutral default tokens, light and dark
    validate.py        schema and cross-reference checks
    catalog.py         api() and schema(): generated from signatures and docstrings
    scene/             objects.py, convert.py (type registry), edges.py, buffers.py, poses.py
    export/            html.py (static bundle), bake.py, shot.py (headless Chrome)
    server/            app.py, protocol.py (live mode, reload)
    __main__.py        CLI: serve | build | check | shot | sheet | api | schema
    runtime/           built frontend (index.js, index.css): package data
    schema/document.schema.json
  frontend/            package.json, vite.config.ts, src/...
  docs/contract.md     the exact wire contract (owned by WP1, amended by owners)
  tests/  examples/
```

## 5. The document (wire contract, version 1)

WP1 fixes the exact shapes in `schema/document.schema.json`, `docs/contract.md`,
`frontend/src/contract/types.ts` and fixtures in `tests/fixtures/`. The model:

```jsonc
{
  "stagekit": 1,
  "title": "...",
  "size": [1600, 900],              // logical canvas in px; the runtime scales it to the window
  "theme": { /* tokens */ },
  "params": { "rise": {"kind": "slider", "min": 0.5, "max": 2, "step": 0.05, "value": 1, "label": "..."},
              "t":    {"kind": "time", "frames": 120, "fps": 24, "loop": false, "value": 0} },
  "buffers": { "b0": {"dtype": "float32", "shape": [812, 3], "data": "<base64>"} },   // or "url"
  "slides": [ { "name": "s1", "title": "...", "notes": "...", "transition": "fade",
                "root": { /* node */ }, "steps": [ /* step */ ] } ]
}
```

- **Node**: `{"type": "viewer", "name": "mech", "props": {...}, "children": [...]}`. Every node has
  a unique `name` (auto-generated when the user gives none). Common props: `visible`, `opacity`,
  `at` (`[x, y, w, h]` on the logical canvas; optional, layouts are the default).
- **Dynamic values**: any prop value may be a literal or one of
  - `{"$ref": "b0"}`: a typed array from `buffers`;
  - `{"$param": "rise"}`: the current value of a parameter;
  - `{"$track": {"param": "t", "at": [...], "values": ..., "interp": "linear" | "step" | "screw"}}`:
    sampled at the parameter's value; `values` may be a buffer ref with a leading sample axis;
  - `{"$live": {"id": "c1", "params": ["rise"]}}`: asked from Python in live mode. Baking replaces
    a `$live` with a `$track`.
- **Step**: `{"set": {"rise": 2.0, "mech.camera": {...}, "eq.focus": "H"}, "duration": 1.2, "ease": "inOut"}`.
  Keys are parameter names or `element.prop` paths. The state after step k is the initial state
  plus the patches 1..k. Going forward tweens to state k, going back tweens to state k-1,
  arriving on a slide from elsewhere sets its state at once. Numbers, number arrays, colours,
  opacity and cameras tween; everything else switches.
- **Slide transition** `"morph"`: elements with the same `name` on consecutive slides tween from
  their old box and state to the new one (position, size, opacity; for a Viewer also camera and
  poses). This is the keyframe mechanism: stable names pair things across states.

### Elements (the closed vocabulary)

Priority 1 (must work in this run):

| Element | Content and notable props |
|---|---|
| `Text` | Markdown or plain text, `size`, `align` |
| `Svg` | any SVG (path or string); ids inside it are prefixed on load so two figures never clash; `show` / `hide` / `dim` lists of inner ids, settable by steps |
| `Image`, `Video` | file or URL; `Video` takes `cues` (times) and steps move between cues |
| `Code` | source, `language`, `highlight` (line ranges; other lines dim), settable by steps |
| `Equation` | LaTeX with named terms written `{{H}}`; `focus` (one term, the rest dim) and `colors` per term, settable by steps |
| `Viewer` | 3D scene, section 6 |
| `Plot` | section 6 |
| `Row`, `Column`, `Grid`, `Stack` | layouts with `gap` and per-child `weights`; `Stack` overlays |
| `Controls` | renders widgets for the given parameters: slider, toggle, select, and for `Time` a play/pause button with a scrubber |

Priority 2 (do if the package's core is solid): `Table`; `Connector` between named anchors
(an element, a line of a `Code` element, an id inside an `Svg`, an object or 3D point of a
`Viewer`); `Custom` (a user-supplied ES module exporting `render({model, el})`, where `model`
has `get`, `set`, `on`).

## 6. Geometry, viewer, plots: the mechanisms

**Conversion (Python).** A registry maps types to scene objects: COMPAS `Mesh`, shapes (`Box`,
`Sphere`, ...), `Polyhedron`, `Line`, `Polyline`, `Point`, `Vector`, `Frame`, lists of these,
anything with `to_vertices_and_faces()`, COMPAS models with `.elements()`, plus plain
`(vertices, faces)` tuples and numpy arrays. Users can register more types. Output objects:

- `mesh`: positions (float32), triangle indices (uint32), edge pairs, optional per-face or
  per-vertex colours or scalars. Faces stay n-gons until the last moment so triangulation
  diagonals are never drawn.
- `lines` (polylines), `points`, `arrows` (origins and vectors, for forces and displacements),
  `label` (text at a 3D anchor).

**Edge classification (Python, once per mesh).** Boundary edges belong to one face. Crease edges
have a dihedral angle above `feature_angle` (default 30 degrees). Smooth edges are not drawn.
Optionally all polygon edges as thin "mesh" lines. Coplanar face fans must not produce lines.

**Line-drawing look on the GPU.** Flat-shaded faces, then visible edges as constant-width lines
with a small depth offset, then optionally the same edges again with an inverted depth test,
dashed and lighter, for hidden edges. For convex blocks this gives a correct line drawing at
display rate with no per-frame CPU work. Silhouettes of smooth curved surfaces are out of scope.

**Views.** z is up (COMPAS convention). Orthographic by default. Named views (`iso`, `front`,
`back`, `left`, `right`, `top`) or `(azimuth, elevation)` in degrees. Orbit, pan and zoom when
`orbit=True`. The camera (`target`, `zoom`, `azimuth`, `elevation`) is a tweenable prop.

**Rigid bodies.** A scene of N rigid bodies sends each body's geometry once and then poses:
a 4x4 per body, or a track of shape `[samples, N, 4, 4]`. Python and COMPAS matrices are
row-major; the contract states the order explicitly. Interpolation `"screw"`: the relative motion
between two poses is a rotation about an axis in space plus a translation along it, so a block
rocking about an edge keeps that edge still; falls back to linear when the rotation vanishes.
`scale=` magnifies small displacements in Python by scaling the screw (angle and translation)
from the rest pose; the document carries the magnified poses.

**Deforming geometry.** A positions track `[samples, vertices, 3]` with fixed topology, or whole
objects swapped per sample when topology changes.

**Scalar fields.** Per-vertex or per-face scalars, optionally a track, with a colormap
(`sequential` and `diverging`, both neutral and perceptually ordered) and a range.

**Annotations.** Labels are HTML overlaid on the canvas, positioned by projecting their 3D
anchor every rendered frame. Arrows and dimension lines are scene geometry.

**Plot.** SVG, drawn in layers: axes and static series once, then only what changes. Series
kinds: `line`, `scatter`, `area`, `band`. Data are arrays, buffer refs or tracks. `cursor` binds
a vertical marker to a parameter; dragging it sets the parameter (two-way), which is how a
load-displacement curve drives the increment of a mechanism.

## 7. Performance rules

- Geometry is uploaded once. A parameter change moves numbers (poses, one vertex array, one
  uniform), never rebuilds meshes that did not change.
- Typed arrays everywhere. No lists of floats in JSON for anything large.
- Interpolation happens in the browser on `requestAnimationFrame`, with easing, independent of
  Python.
- The 3D canvas renders on demand, not in a free-running loop. One WebGL context is shared by all
  viewers (scissored viewports or one canvas moved between slides); viewers on hidden slides do
  no work.
- The logical canvas is scaled with a CSS transform. WebGL sizes itself from the real pixel box
  and device pixel ratio so it stays crisp, and pointer coordinates are mapped through the scale.
- Slide transitions and morphs animate `transform` and `opacity` only.
- Live mode: latest value wins. Stale requests are dropped on both sides, Python computes off the
  event loop, the previous state stays on screen until the result lands, results are cached by
  parameter values. Messages are one JSON header plus raw buffers in a single binary frame.
- Budgets to test against: 60 fps while scrubbing a 200-body pose track; a slider-to-pixels
  round trip under 100 ms in live mode for a light function; a static export of a 10-slide deck
  that opens in under 2 s from disk.

## 8. Public Python API (target)

```python
from stagekit import show
show(mesh)                                   # any supported object, in the browser

from stagekit import App, Viewer, Plot, Slider, Controls, computed
rise = Slider("rise", 0.5, 2.0, value=1.0, label="Rise [m]")
app = App(Viewer(computed(arch_blocks, rise=rise)),
          Plot(computed(thrust_curve, rise=rise), x="x [m]", y="H [kN]"),
          controls=[rise])
app.serve()                                  # live
app.save("arch.html", bake={"rise": 31})     # static: 31 precomputed states

from stagekit import Deck, Text, Equation, Time, Track
deck = Deck("Title", theme="light")
s = deck.slide("Collapse mechanism", notes="...")
t = Time("increment", frames=len(poses), fps=12)
mech = Viewer(blocks, poses=Track(t, poses, interp="screw"), view="front", name="mech")
eq = Equation(r"{{H}} = \frac{ {{w}} L^2 }{ 8 {{f}} }", name="eq")
s.add(Row(mech, Column(eq, Plot(curve, cursor=t))), Controls(t))
s.step(eq.set(focus="H"))                    # element patches
s.step(mech.set(camera={"zoom": 2.5, "target": hinge}), duration=1.5)
s.step(increment=t.end, duration=3)          # parameter targets; going back reverses it
deck.save("talk.html")                       # one self-contained file
deck.serve()                                 # live, reloads when the script changes
```

`App` is a one-slide deck with an app layout (main area plus a control panel). Objects display
in a notebook through `_repr_html_` (an iframe of the static export).

CLI (always `python -m stagekit ...`): `serve deck.py`, `build deck.py -o out.html`,
`check deck.py` (JSON list of problems: schema, dangling names, overflow, console errors,
payload size, frame time), `shot deck.py --slide 3 --step 1 -o s.png`, `sheet deck.py -o sheet.png`
(contact sheet of every slide and step), `api` (one line per public function), `schema`.

## 9. Working rules for this build

- Project root is the folder holding this file. Stay inside it. Temporary files go in the
  session scratchpad directory given in your brief, never `/tmp`.
- Call tools through the
  interpreter, not console scripts: `.venv/bin/python -m pip`, `-m pytest`, `-m stagekit`, and
  `npm --prefix frontend ...`.
- Python runs from the project's own `.venv` (created by WP1 from
  `/opt/miniconda3/envs/analysis/bin/python`, Python 3.12). Never install into a conda env.
- Frontend dependencies are installed once by WP1. If you need another one, add it and say so in
  your report. Do not write to `frontend/dist` or `src/stagekit/runtime` unless your brief says
  you own the build; type-check with `vue-tsc --noEmit`, unit-test with `vitest`, and build to
  your own directory in the scratchpad if you need a bundle.
- Touch only the files your brief gives you. If you need a change in a file you do not own
  (including the contract), make the smallest change, and list it in your report.
- No git commits. Do not create a git repository.
- Verify before you report: run the tests you wrote, and say plainly what you did not verify.
