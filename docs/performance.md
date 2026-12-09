# Performance

A presentation that stutters is a broken presentation. This page lists the rules the runtime
follows, the budgets the design sets, the numbers that have been measured so far, and what you can
do to keep a deck fast.

## What the runtime does

- **Geometry is sent once.** Meshes, edges and the rest geometry of rigid bodies reach the browser
  once and are uploaded to the graphics card once. A parameter change moves numbers: the poses of
  bodies, one vertex array of a deforming mesh, a camera. Meshes that did not change are not
  rebuilt: in live mode the server does not send again an array the page already holds, and an
  array the page receives again under the same id keeps its identity, so the viewer re-uploads
  nothing.
- **Arrays are binary.** Every large array is a typed buffer (float32, uint32, ...), never a JSON
  list of numbers. Equal arrays are stored once: buffers are identified by a hash of their
  content, so the faces of a mesh whose vertices move over 100 samples are stored one time.
- **Interpolation happens in the browser.** Tracks are sampled and interpolated on each animation
  frame, with easing, without Python. A baked page needs no Python at all.
- **Drawing is on demand.** A viewer draws a frame only when something it shows changed; nothing
  runs while the slide is still. One WebGL context serves every viewer of the page: each viewer's
  picture is drawn there and copied into its own canvas on the slide. Viewers on slides that are
  not shown do no work.
- **The canvas is scaled, not redrawn.** The slide is laid out once at its logical size (1600 x
  900 by default) and scaled to the window with a CSS transform. Viewers size their drawing buffer
  from the real pixel size and the device pixel ratio, so they stay sharp.
- **Transitions animate `transform` and `opacity` only**, which browsers do without re-laying out
  the page.
- **Plots draw in layers.** Axes and static series are drawn once; only what changes (a series
  with a track, the cursor) is redrawn.
- **Live mode: latest wins.** The browser sends at most one request per animation frame; the
  server computes only the newest request, in a thread pool, and caches results by the values of
  each function's own parameters. The same function bound in two places is called once. The
  previous picture stays until the new one lands. Each answer is one binary message: a JSON header
  and the raw arrays. See [apps](guide/apps.md).
- **Slides that are not shown do no work.** Viewers and plots start drawing when their slide is
  entered: a neighbour slide mounted for a transition does not redraw on every tick of a played
  parameter, and step tracks of index buffers are rebuilt only when their sample changes.

## Budgets

The design sets three targets. The integration engineer measured them in headless Chrome started
with `--headless=new --use-angle=metal --enable-gpu-rasterization --ignore-gpu-blocklist`
(WebGL through ANGLE on Metal), on an Apple M4 Pro, with a 1600x900 canvas:

| target | measured |
|---|---|
| 60 frames per second while scrubbing a pose track of 200 bodies | 200 rigid bodies with hidden edges, scrubbed every frame for 4 s: 60.0 fps; frame interval 16.7 ms (p95 16.7, max 16.8); main-thread work 1.9 ms per frame (p95 5.8); a forced redraw with GPU sync 2.5 ms. Under SwiftShader software rendering (what `check` uses): only 13 fps |
| a static 10-slide deck opens from disk in under 2 s | `examples/04_deck.py` from disk to ready: 95 to 223 ms |
| under 100 ms from moving a slider to new pixels, in live mode, for a light function | `examples/05_live_app.py`, a slider dragged for 3.3 s: 188 params messages, 24 computations in Python; slider to pixels median 14.5 ms overall, and 81 ms (max 98) for freshly computed values |

These are single measurements on one machine, not guarantees. The headless `check` measures two
related numbers per slide state, under software rendering (see below), and warns above its
thresholds: `frame_ms` above 16.7 ms and `ready_ms` above 3000 ms.

## Numbers recorded so far

Other numbers stated in `README.md` and `CHANGELOG.md`, with their conditions as given there:

| quantity | recorded value | where, and conditions |
|---|---|---|
| size of a static page before any content | about 1.5 MB | `README.md`, limits: the runtime that every single-file page carries |
| edge classification and triangulation of a mesh (`stagekit.scene.mesh_arrays`) | 100k faces in about 0.1 s | `CHANGELOG.md`, WP2: vectorised vertex welding, edge classification and triangulation; machine not stated |
| a live form finding in `examples/05_live_app.py` | some tens of milliseconds per change | `README.md`; the example's docstring gives the size: a 48 x 48 net, one dense linear solve of 2304 unknowns; machine not stated |

The test suite also enforces two upper bounds, which are limits rather than measurements: 100k
faces through `mesh_arrays` in under 1.5 s (`tests/test_edges.py`), and 200 bodies over 120
samples converted and serialised in under 1.0 s (`tests/test_scene.py`).

## Measuring your own deck

`python -m stagekit shot deck.py --slide 3` prints the report of one slide state:

- `ready_ms`: from the start of the runtime to the moment everything on the slide has drawn
  (fonts, equations, images, every viewer and plot), on a fresh load of the page;
- `frame_ms`: the median time of 20 forced redraws of the slide's viewers and plots.

`check` collects both for every slide state. The headless Chrome renders WebGL with SwiftShader,
on the CPU, so these times are an upper bound for a machine with a graphics card; a deck that
passes headless is fast enough, and one that does not may still be fast on a laptop. For the
numbers that matter, open the page in your browser on the machine you present from, record a
performance profile in the developer tools, and scrub the slider or play the time line. For live
mode, time your function in Python first: it is usually most of the round trip.

## Keeping a deck fast

1. **Move rigid things with poses.** A block is sent once; each sample adds 64 bytes per body
   (a 4x4 float32 matrix). Recomputing a mesh per increment costs 12 bytes per vertex per sample
   and a new upload per frame. 200 blocks over 120 increments are 1.5 MB of poses.
2. **Keep deforming meshes moderate.** A positions track holds every vertex at every sample: 10k
   vertices over 100 samples are 12 MB. Fewer samples interpolate well for smooth motion.
3. **Bake on small grids.** 20 to 30 values per slider are usually enough. Two baked sliders
   multiply. `check` warns above 1000 samples in a grid and above 10 MB in one track.
4. **Mind the page size.** `check` warns above 50 MB in total and 20 MB on one slide. A single
   file stores arrays in base64, a third larger than the arrays; `build --folder` writes them as
   binary files instead (open the folder through an HTTP server).
5. **Lower the resolution of smooth shapes.** A COMPAS sphere is 64 x 64 by default:
   `styled(sphere, resolution=24)` is lighter and looks the same at slide size. Decimate large
   meshes before you give them; only boundary and crease edges are drawn anyway.
6. **Prefer tracks to live values for a talk.** Interpolation in the browser does not wait for
   anything; a live value waits for Python.
7. **Keep live functions fast, or let them be slow knowingly.** Latest-wins keeps the page
   responsive whatever the function costs, but the picture updates only as often as the
   function returns. Results are cached, so going back to a value already seen is instant.
8. **Few large viewers per slide.** Each viewer is redrawn when its own scene changes; two viewers
   bound to the same time line both redraw on every frame of playback.
