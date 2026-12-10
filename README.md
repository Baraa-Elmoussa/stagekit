# stagekit

stagekit turns Python data and COMPAS geometry into interactive web presentations: slide decks,
slides that behave like small apps, animated rigid blocks, linked plots and orbitable 3D viewers.
Python writes one versioned JSON document plus binary buffers, and a browser runtime shipped inside
the package is the only renderer: no Node, no CDN, no network at view time. A deck is saved as one
self-contained HTML file, or served live from Python when its values come from your own functions.

- **Diagrams**: boxes, ellipses, braces, lines, arrows, polygons, callouts and highlights, drawn as
  SVG, placed by a layout or in canvas coordinates, moved and drawn on by steps or parameters.
- **Timed builds**: steps that start on a click, with the step before or after it, with a delay;
  enter, exit and emphasis effects; slides that go on by themselves, decks that loop.
- **Presenting**: a presenter view with the current and next states, notes, counters, elapsed time
  and pace against planned times; a laser pointer, a pen, black and white screens; rehearsal, whose
  timings Python applies to the deck.
- **Exports**: PDF (text kept as text), video (`.mp4`, `.webm`, `.gif`, frames) and PowerPoint
  (a picture per position, notes as speaker notes).

## Install

```bash
pip install .                    # from a checkout: numpy is the only dependency
pip install ".[live,compas]"     # optional: live mode (starlette, uvicorn, websockets) and COMPAS
```

Python 3.10 or newer. COMPAS is optional: without it, meshes are `(vertices, faces)` tuples and
numpy arrays. The headless commands (`check`, `shot`, `sheet`, `pdf`, `video`, `pptx`) use the
Chrome, Chromium or Edge already installed on the machine, driven through `websockets` (part of the
`live` extra). `video` encodes with `ffmpeg` (or writes PNG frames without it); `pptx` needs the
extra `pip install ".[pptx]"` (python-pptx).

## Five-minute tour

The scripts in `examples/` are short and run as they are (`python examples/01_show.py`);
`python examples/build_all.py` writes every one to `examples/out/` with a contact sheet.

| script | what it shows |
|---|---|
| `01_show.py` | `show(mesh)`: one call, a self-contained page with an orbitable viewer |
| `02_arch_rise.py` | an arch of voussoirs as a function of its rise; a slider, a viewer and a plot of the thrust through `computed()`; live with `serve()` or baked with `save(bake=...)` from the same script |
| `03_mechanism.py` | a four-hinge collapse mechanism solved as a four-bar linkage: a `Time` parameter, a pose `Track` with screw interpolation, and a load-displacement plot whose cursor drives the blocks |
| `04_deck.py` | an eight-slide talk with every element: text, an equation focused term by term, code with line highlights, an SVG shown in parts, a camera zooming into a detail, a morph between two slides sharing a viewer, a step that plays a parameter, an image and a video moved between cues, speaker notes |
| `05_live_app.py` | an `App` whose sliders and toggle drive a form finding of some tens of milliseconds: the newest request wins |
| `06_presenting.py` | what 0.2 adds, on how an arch stands: a diagram of boxes and arrows that builds by `with` / `after` steps (boxes fly, zoom and wipe in, arrows draw on, one pulses), highlights on an equation term and a code line, a callout to a viewer label that follows the camera, a slide that goes on by itself (`advance`), a planned `time` and notes on every slide; `python -m stagekit pdf`, `video` and `pptx` export it |

The smallest deck:

```python
import stagekit as sk

deck = sk.Deck("Talk")
s = deck.slide("A thrust line", notes="Each step focuses one term.")
eq = sk.Equation(r"{{H}} = \frac{ {{w}} L^2 }{ 8 {{f}} }", name="eq")
s.add(eq)
s.step(eq.set(focus="H"))
s.step(eq.set(focus="f"))
deck.save("talk.html")      # one file; open it, press n for the presenter view
```

A diagram that builds itself from one click, with a planned time for the presenter view:

```python
import stagekit as sk

deck = sk.Deck("Load path")
s = deck.slide("From load to support", time=60, notes="One click builds the chain.")
load = sk.Box("Load", at=[200, 380, 340, 140], radius=10, name="load")
support = sk.Box("Support", at=[1060, 380, 340, 140], radius=10, name="support")
path = sk.Arrow([(550, 450), (1050, 450)], progress=0, name="path")
s.add(load, support, path)
s.step(load.enter("fly", side="left"))  # a click
s.step(path.set(progress=1), trigger="after", ease="linear")  # then the arrow draws itself
s.step(support.enter("zoom"), trigger="after")  # then the support zooms in
deck.save("path.html")  # n opens the presenter view; python -m stagekit pdf | video | pptx exports it
```

## The one idea: everything that moves is a parameter

A slider, a step, a play button and a dragged plot cursor all set named parameters (`Slider`,
`Toggle`, `Select`, `Time`), elements bind their properties to them, and Python functions compute
values from them. A step that tweens a parameter, a slider that moves it and a play button that
runs it are the same mechanism. A bound value reaches the screen in one of three ways, behind one API:

- **Track**: values indexed by a parameter and interpolated in the browser, for example one rigid
  pose per block per increment (`Track(t, poses, interp="screw")`). No Python at view time.
- **Baked**: `computed(f, rise=rise)` swept over a grid when the page is saved
  (`save(bake={"rise": 29})`) and stored as tracks. Static and offline: safe for a talk.
- **Live**: the same `computed` value called in a running Python process over a WebSocket
  (`serve()`). Only the newest request is computed, results are cached, and the previous picture
  stays until the next one lands.

`save(bake=...)` and `serve()` choose between the last two; the script does not change.

```python
rise = sk.Slider("rise", 0.6, 2.0, value=1.2)
app = sk.App(sk.Viewer(sk.computed(arch, rise=rise)), sk.Plot(sk.computed(thrust, rise=rise), cursor=rise),
             controls=[rise], bake={"rise": 29})   # the bake grid of every static output
app.save("arch.html")                       # static: 29 states
app.serve()                                 # live, reloads when the script changes
```

The `bake` given to the deck is used by `save()` and by `build`, `check`, `shot`, `sheet` and the
exports when they get none of their own. A mesh can also deform in the browser with no Python and
no baking: give its vertex positions per sample as a `Track` (fixed topology).

```python
import numpy as np
import stagekit as sk

t = sk.Time("t", frames=31)
vertices = np.array([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], float)
bulge = np.sin(np.linspace(0, np.pi, t.frames))[:, None] * [0, 0, 0.5, 0.5]   # z of two corners
positions = np.repeat(vertices[None], t.frames, axis=0)
positions[:, :, 2] = bulge
plate = sk.styled((vertices, [[0, 1, 2, 3]]), positions=sk.Track(t, positions))   # [S, V, 3]
app = sk.App(sk.Viewer(plate, view="iso"), controls=[t])
app.save("plate.html")
```

Display options of scene objects go through `styled(obj, color=..., mesh_edges=True, ...)`,
`arrows(origins, vectors)` and `label(text, point)` (`python -m stagekit api styled` lists every
option with its meaning and unit); new geometry types through `register_converter`. A viewer's
camera `zoom` multiplies its fit: at 1 the scene's bounding box, projected for the view, fills the
viewer with a small margin and room for the labels. Everything visual is a theme token
(`Theme(base="dark", accent=...)`; the default accent is a plain blue, the plot cursor takes the
`cursor` token, the foreground colour by default). `Text` renders Markdown with inline math
(`$...$`, `$$...$$`).

## Command line

Always through the interpreter (`python -m stagekit ...`); every command has `--help`.

| command | what it does |
|---|---|
| `serve deck.py` | serve live (computed values run in Python), hot reload keeping slide, position and params; answers only to localhost names (`--allow-host` for more) |
| `build deck.py -o talk.html [--bake rise=29] [--folder]` | write a static page |
| `check deck.py [--param rise=2]` | JSON list of problems: schema, references, payload, overflow, console errors, frame time |
| `shot deck.py --slide 3 --step 1 -o s.png [--param rise=2]` | screenshot one slide and position (`--step` counts stops) |
| `sheet deck.py -o sheet.png [--param rise=2]` | contact sheet of every slide and position |
| `pdf deck.py -o talk.pdf [--steps last]` | a PDF page per position (or per slide), the canvas as the page, text kept as text |
| `video deck.py -o talk.mp4 [--slide 3] [--from 2 --to 4.1]` | the deck played and recorded: `.mp4`, `.webm`, `.gif` (ffmpeg), or `--frames DIR` |
| `pptx deck.py -o talk.pptx` | a PowerPoint file: one full-bleed picture per position, notes as speaker notes |
| `api [Name]`, `schema` | the public API (one line per name, or the detail of one: a name, `Class.method` or a type such as `Camera`) and the JSON Schema |

The deck of a script is the first module-level `Deck` or `App` (or `--object NAME`, or the app of
a `show()` call). Details: `docs/cli.md`. The wire format: `docs/contract.md`.

## Limits

- A computed value is baked over at most two parameters; a static page of a function of three
  holds one of them at a single value. Live mode has no such limit.
- Only boundary and crease edges are drawn: silhouettes of smooth curved surfaces are not.
- The scene bounds of a viewer are measured once, on the geometry of position 0 of its slide:
  geometry that grows a lot as a parameter moves can leave the frame (set `camera={"zoom": ...}`
  below 1 for the largest state, or check that state with `shot --param`).
- `check`, `shot` and `sheet` render with software WebGL (SwiftShader) so they run anywhere; their
  frame times are those of the CPU, not of a GPU.
- A static page carries the runtime: about 1.65 MB before any content.
- The PowerPoint export is pictures: nothing in it is editable or animated. Pen strokes are not
  saved or exported.
- `Table`, `Connector` and `Custom` exist and are tested, but no example uses them yet.

## Performance

The budgets of the design, measured for 0.1.0 in headless Chrome
(`--headless=new --use-angle=metal --enable-gpu-rasterization --ignore-gpu-blocklist`, ANGLE Metal
on an Apple M4 Pro, a 1600x900 canvas); `docs/performance.md` has them measured again for 0.2.0,
next to the 0.1.0 runtime on the same harness:

| budget | measured |
|---|---|
| 60 fps scrubbing a 200-body pose track | 200 rigid bodies with hidden edges scrubbed every frame for 4 s: 60.0 fps, frame interval 16.7 ms (p95 16.7, max 16.8), main-thread work 1.9 ms per frame (p95 5.8), forced redraw with GPU sync 2.5 ms; under SwiftShader software rendering only 13 fps |
| a static 10-slide deck opens from disk in under 2 s | `examples/04_deck.py` from disk to ready: 95 to 223 ms |
| slider to pixels under 100 ms live, for a light function | `examples/05_live_app.py`, a slider dragged for 3.3 s: 188 params messages, 24 computations in Python, slider to pixels median 14.5 ms overall and 81 ms (max 98) for freshly computed values |

## Development

```bash
python -m venv .venv && .venv/bin/python -m pip install -e ".[live,compas,dev]"
.venv/bin/python -m pytest -q && .venv/bin/python -m ruff check src tests
.venv/bin/python tools/gen_contract.py --check     # schema, TS types and contract tables from the specs
npm --prefix frontend ci && npm --prefix frontend run test && npm --prefix frontend exec vue-tsc -- --noEmit
npm --prefix frontend run build:runtime            # rebuild src/stagekit/runtime/index.{js,css}
```

After changing a spec (element `fields`, params, scene objects, theme tokens), run
`tools/gen_contract.py` and `tests/make_fixtures.py`.
