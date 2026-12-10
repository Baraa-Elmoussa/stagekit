# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

## [0.2.0] - 2026-12-10

Shapes, timing, presenter tools and exports. A 0.1 document is a valid 0.2 document and means the
same (every new field has a default that changes nothing; `stagekit: 1` stays the format version).

### Added

- Shapes (WP10, WP11): one wire element `shape` with a `kind`, from Python as `Shape(kind=...)` and
  the helpers `Box`, `Ellipse`, `Brace` (box kinds: a layout slot or `at`), `Line`, `Arrow`,
  `Polygon` (points in canvas px), `Callout(text, target, at=)` and `Highlight(around, pad=)`
  (canvas kinds: drawn over the slide, no layout space). Every visual prop is settable by steps and
  tweens (`at`, `points`, `fill`, `stroke`, `stroke_width`, `opacity`, `rotation`, `progress` for
  drawing an outline on); defaults come from theme tokens; shapes pair by name in a morph. `at` is
  settable and bindable on every element.
- Timing (WP10, WP12): `Slide.step(..., trigger="click" | "with" | "after", delay=)`; stops (a
  click step and the `with` / `after` steps after it) are what every position counts (URL hash,
  presenter view, `shot --step`, `sheet`, `check`, print); a stop plays as one timeline, backwards
  mirrored, and a click while it plays hurries or turns it around without a jump. `Deck.slide(...,
  advance=, time=)` and `Deck(..., loop=)`. Python: `slide_stops`, `last_stop`, `stop_steps`,
  `stop_schedule`, `hidden_elements` in `stagekit.document`.
- Effects (WP10, WP12): `element.enter(effect, side=)` and `element.exit(...)` with `fade`, `fly`,
  `zoom`, `wipe`; `element.emphasize("pulse" | "flash")`. An element whose first effect is an enter
  is hidden before it. Effects move only `transform`, `opacity` and `clip-path` of the wrapper and
  reverse exactly.
- The capture clock (WP12): `?capture=1` drives every animation from one manual clock;
  `window.__stagekit_capture` with `ready`, `goto`, `play`, `advance`, `idle`, `position`, `now`
  and (WP15) `playTime()`, which starts the Time playback of the Time params the current slide
  uses.
- Presenter tools (WP13): in the deck window `l` laser pointer, `p` pen, `e` and `c` remove
  strokes, `b` / `w` black or white screen, Escape leaves them; the notes window became a
  presenter view (pictures of the current and next states in picture mode, `?picture=1`; notes;
  slide and stop counters; elapsed time with pause and reset; the clock; time on the slide against
  its `time`; ahead or behind), pointing and drawing shared between both windows, and rehearsal
  (timings as JSON and as a snippet for `Deck.apply_timings(timings, advance=False)`). Theme tokens
  `pointer-color`, `pointer-size`, `pen-color`, `pen-width`.
- Exports (WP14): `python -m stagekit pdf | video | pptx` and `sk.pdf`, `sk.video`, `sk.pptx`: a
  PDF page per position with text kept as text; a video of the deck played on the capture clock
  (`.mp4`, `.webm`, `.gif` through ffmpeg, or PNG frames); a PowerPoint file of full-bleed pictures
  with the notes as speaker notes (optional extra `stagekit[pptx]`).
- `STAGEKIT_RUNTIME`: the runtime folder static pages, folder exports and the live server read
  (a contributor's own build).
- WP15: `examples/06_presenting.py`, a six-slide talk on how an arch stands that uses what 0.2
  adds, with its PDF, video and PowerPoint exports; `examples/build_all.py` counts positions by
  stops.
- WP15: the budgets measured again on 0.2.0 next to the 0.1.0 runtime, plus main-thread work while
  ten elements enter and the wall time of a video export (`docs/performance.md`).

### Changed

- A highlight around a whole element frames the box a connector attaches to (its content: a text's
  lines, an svg's drawing), not its layout cell; a callout to a whole element already pointed there.
- A callout whose text does not fit its box is an `overflow-x` / `overflow-y` problem of `check`
  (its text measured against `at`), not a `console` warning.
- A morph between boxes of different aspect ratio cross-fades: the old element stays drawn and
  fades out while the new one fades in on top, both moving together (0.1 hid the old one at once,
  so a viewer showed its new, narrower canvas cropped for the first part of the morph). Pairs of
  the same aspect ratio morph as before.
- A viewer frames the scene on the geometry of position 0 of its slide, whatever position the page
  arrives at: shots, print and PDF pages, presenter pictures, video `goto`, reloads and hashes all
  frame a position as the deck reached by clicking does (0.1 framed the first drawing, so a print
  page of a later position could frame differently).
- On a live page, the presenter view reloads itself when the script changes (new notes, slides,
  counters), keeping its clocks and rehearsal; it listens on the WebSocket without asking for live
  values.
- On a live page, a reload in the middle of a stop finishes the stop first, so the position's state
  is kept (0.1 kept the values of that moment; values set by hand are still kept).
- Under the capture clock, `ready`, `goto` and `advance` wait until no live request of the page is
  pending (15 s at most, then they reject with the error shot mode reports), so a video of a live
  deck shows the live values of every frame's time.
- `video --seconds` starts Time playback through `window.__stagekit_capture.playTime()` (the Time
  params a slide's `Controls` lists or its elements read) instead of clicking the Controls' play
  buttons, so a slide without a play button plays too.
- `tests/fixtures/frames/timings.json` is exactly what the presenter view writes
  (`JSON.stringify(timings, null, 1)`).
- The version is 0.2.0 (package, `pyproject.toml`, the runtime's `version`).

### Removed

- The unused `.sk-notes*` rules of the 0.1 notes window from the runtime stylesheet.

### Fixed (WP17, after review)

- `advance` is decided by the clock, not by frames: one capture `advance(1.5)` and
  `advance(0.6)` + `advance(0.9)` reach the same state, and `advance=0` no longer loops for ever
  under the capture clock. The wait counts from the end of everything `play()` counts, a video's
  cue playback included (in real time too), and does not run while a blank screen or the overview
  is shown (it starts again from zero when they are left).
- A page opened at the very start of the deck (no hash, or `#/1/0`) enters slide 1 forward: its
  stop 0 plays, without a transition. The capture clock's `goto(slide, 0, {enter: true})` enters a
  slide the same way, and the video export uses it, so the opening build of the first slide
  recorded is in the video. `window.__stagekit_capture.wraps()` counts wraps through `loop`; the
  video export stops at a wrap by it (a one-slide deck that loops finished no video before).
- A page that opens at a position (a load at a hash, `shot`, `sheet`, print and `pdf`, `pptx`,
  the presenter's pictures, the start of a video) gives every param the value a talk presented
  from the start has there: a param a step of slide 4 moved shows its new value on slide 5 in
  every export, as in the deck and the video.
- `Deck.apply_timings(advance=True)`: the first slide plays no transition and none is subtracted;
  a merged stop that would put two steps on one key at the same instant gets the smallest delay the
  overlap rule accepts (the document stays valid); every slide must have been rehearsed
  (`ValueError` naming the others); when `seconds` disagrees with the sum of `stops`, the stops win.
  A self-running deck's last position is recorded in a video for its rehearsed time (its
  `advance`), not cut to `--hold`.
- `wipe` cuts only the side opposite to the one it grows from: a rotated shape's corners and what
  an element draws beyond its wrapper on the other sides are no longer clipped.
- A morph between boxes of different aspect ratio no longer grows the old element past the new
  box (it covered the new box and could pass the canvas): the old element moves to its own box
  fitted inside the new one.
- `at` bound to a Track, a param or a computed value places the element (it was drawn at the top
  left with no size); the layout treats it as placed.
- A highlight draws no frame, and a callout no leader, while their anchor's element is hidden by
  presence or `visible: false`. A highlight around a viewer label frames the label's text, and
  around an object or a body the projected box of its bounding box, following camera and poses.
- A canvas shape (line, arrow, polygon, callout, highlight) inside a container placed with `at`
  is refused (Python and `validate_document`): it was offset and clipped by the container.
- `check` warns with `invisible-enter` about an element that enters while its own opacity is 0;
  under a software WebGL renderer it judges frame time only when `max_frame_ms` is given.
- The notes channel and the presenter pictures take window messages only from their peer window
  and their own origin, and post to their own origin (`"*"` only from file:// pages): another page
  framing the deck could drive it before.
- `shot --presenter` (`shot(..., presenter=True)`) pictures the presenter view; a `?notes=1&shot=1`
  page sets the ready flag once its pictures are drawn, and a `?notes=1` page goes to its own hash.
- `pptx`: control characters in titles and notes no longer kill the export after every picture is
  taken; speaker notes are plain text, not raw Markdown. `pdf`, `pptx` and `video` say "1 page",
  "1 slide", "1 frame".
- `api` lists `stagekit.scene.mesh_object` and its siblings and the stop helpers of
  `stagekit.document`; `api Shape` / `api Box` show `.set`; `fill` and `stroke` have their own
  descriptions; `head`'s default reads the same in the signature and the table; `api Deck` says
  the exports use `bake`; a Connector's `enter` / `exit` / `emphasize` say it takes no effects.
  The two anchors of `docs/reference/api.md` that clash by case (`#computed-function`,
  `#video-function`) are heading ids (`attr_list`).
- `examples/06_presenting.py` takes its fills and its figure's colours from the deck's theme (a
  dark theme gave white boxes with white text).

## [0.1.0]

### Added

- WP1: Python scaffold (`src/` layout, flat namespace), document model (`Deck`, `Slide`, `Step`,
  `Patch`, `App`, every element, `Slider`, `Toggle`, `Select`, `Time`, `Track`, `computed`),
  construction-time validation, JSON round trip, `validate_document`, `BufferStore`.
- WP1: wire contract version 1: `schema/document.schema.json`, `docs/contract.md`,
  `frontend/src/contract/{types,spec,protocol}.ts`, generated by `tools/gen_contract.py`.
- WP1: live protocol frame codec in Python (`stagekit.server.protocol`) and TypeScript.
- WP1: frontend scaffold (Vite, Vue 3, Pinia, TypeScript), element registry, buffer cache,
  dynamic value resolution, parameter store, placeholder engine, IIFE runtime build.
- WP1: fixtures generated from the Python API (`tests/make_fixtures.py`), pytest and vitest suites.
- WP6: static export (`Deck.save`, one self-contained file or a folder with sidecar buffers),
  live server (`Deck.serve`, `stagekit.server.app.LiveServer`: latest seq wins, thread pool, LRU
  result cache, hot reload of scripts), `show()`, notebook display (`_repr_html_`), headless
  Chrome over the DevTools protocol (`stagekit.export.shot`: `shot`, `shots`, `sheet`, `report`),
  `stagekit.export.check`, the command line (`python -m stagekit serve | build | check | shot |
  sheet | api | schema`, `docs/cli.md`) and the catalog (`stagekit.catalog.api`, `schema`).
- WP2: geometry conversion registry (`stagekit.scene.to_scene_objects`, `register_converter`,
  `styled`, `arrows`): COMPAS meshes, shapes, polyhedra, polygons, lines, polylines, points,
  point clouds, frames, (point, vector) pairs and models with `elements()` (COMPAS optional),
  `(vertices, faces)` tuples, numpy points and segments, nested lists and dicts.
- WP2: `stagekit.scene.mesh_arrays`: vertex welding, boundary/crease/non-manifold edges,
  fan and ear-clipping triangulation, vectorised (100k faces in about 0.1 s).
- WP2: rigid bodies with poses (`poses_array`, `screw_parameters`, `screw_interpolate`,
  `magnify` for `Viewer(scale=k)`), deforming meshes, scalar fields and colours per vertex or
  face, `tests/fixtures/frames/screw_cases.json` for the TypeScript screw interpolator.
- WP2: baking (`stagekit.export.bake.bake_document`): `$live` values to tracks over one or two
  params, shared topology with position tracks, step tracks when topology changes.

- WP7: examples `01_show.py` to `05_live_app.py` (show, an arch as a function of its rise, a
  four-hinge collapse mechanism, an eight-slide deck with every priority-1 element, a live app)
  and `examples/build_all.py` (static pages and contact sheets in `examples/out/`).
- WP7: `stagekit.label(text, point, align=...)` for viewer labels; `styled`, `arrows`, `label`,
  `register_converter`, `check`, `shot` and `sheet` are exported from the top-level namespace.
- WP7: a script that only calls `show(...)` works with every command (the loader uses the app that
  `show()` would have shown); `--bake NAME=true`, `NAME=a,b` and `NAME=0.5` give toggle values,
  select options and a single held value.

- WP9: `Deck(..., bake={...})` and `App(..., bake=...)`: a default bake grid used by `save()`,
  `build`, `check`, `shot`, `sheet` and the notebook display whenever no bake is given
  (`Document.bake` carries it); the error of a deck with live values and no bake lists every param
  to bake (`--bake a=21 --bake b=21`) with the script's name.
- WP9: `--param NAME=VALUE` (repeatable) on `shot`, `sheet` and `check`: the param's starting value,
  as if `value=` were changed in the script.
- WP9: the live server checks `Host` headers (400) and the `Origin` of WebSockets (403): it answers
  to `localhost`, `*.localhost`, `127.0.0.1`, `::1` and its own address; more with
  `allowed_hosts=[...]` (`Deck.serve`, `LiveServer`, `serve_deck`, `serve_script`) or
  `serve --allow-host NAME`.
- WP9: inline math in Markdown text (`$...$`, `$$...$$`, `\$` for a dollar), rendered with KaTeX.
- WP9: theme token `cursor` (the plot cursor line, halo and dot; follows `fg` unless set).
- WP9: `api` resolves every type its signatures name: document types (`api Camera`, `api Cursor`,
  `api ObjectStyle`, `api Anchor`), `stagekit.scene` names (`api BufferStore`, `api Styled`) and
  methods (`api Slide.step`); `api styled`, `api arrows`, `api label` list their options with
  meanings and units (`STYLE_OPTIONS`); `api Viewer` and `api Plot` expand the fields of `Camera`
  and `Cursor`; `api Document` shows its field types and descriptions; `*children`, `*params` and
  the common `name` keyword are described.
- WP9: overflow kind `zero-size` (an element whose box has no width or height).
- WP9: `tests/fixtures/frames/track_cases.json`: shared track sampling cases, Python's
  `Track.sample` against the browser's `sampleTrack`; a two-parameter baked fixture
  (`baked_two_params.json`) for the plot and the viewer.
- WP9: `.gitignore`.
- WP9: the performance budgets of the design, measured by the integration engineer in headless Chrome
  (`--headless=new --use-angle=metal --enable-gpu-rasterization --ignore-gpu-blocklist`, ANGLE
  Metal on an Apple M4 Pro, 1600x900): 200 rigid bodies with hidden edges scrubbed every frame for
  4 s: 60.0 fps, frame interval 16.7 ms (p95 16.7, max 16.8), main-thread work 1.9 ms per frame
  (p95 5.8), forced redraw with GPU sync 2.5 ms; under SwiftShader software rendering only 13 fps.
  `examples/04_deck.py` from disk to ready: 95 to 223 ms. Live mode with `examples/05_live_app.py`,
  a slider dragged for 3.3 s: 188 params messages, 24 computations in Python, slider to pixels
  median 14.5 ms overall and 81 ms (max 98) for freshly computed values. Recorded in `README.md`
  and `docs/performance.md`.

### Changed

- WP9: viewer framing: `zoom` multiplies the fit of the view, where the scene's bounding box,
  projected for the current view direction and viewer box, fills it with an 8 % margin and room
  for the labels (it was the bounding sphere along the smaller side, so a long thin object filled a
  third of the width). The fit tweens with camera steps and morphs and stays put while the user
  orbits. Zoom values tuned for the old fit now show less: remove them (the examples did).
- WP9: viewer labels: a label whose anchor projects outside the viewer box is hidden; otherwise its
  text is kept inside the box (it was clipped at the edge, or left a stray fragment).
- WP9: the default accent is a plain medium blue (`#1f62c4` light, `#6ea8ff` dark); the plot cursor
  no longer uses the accent but the new `cursor` token.
- WP9: element constructors and `Series()` refuse a misspelled keyword with the valid keywords and
  the closest one (`Equation() has no keyword 'fokus' (did you mean 'focus'?); valid keywords: ...`);
  `.set()` names the closest prop too.
- WP9: `Plot(cursor_series=...)` may name a series of a computed value: checked when baked, warned
  about (with the names) at run time in live mode; the error of a wrong name lists the names and
  how series are named. Unnamed series of a dynamic plot item `i` are `d<i>-series-<n>`.
- WP9: `Track.sample` returns exactly what the browser computes (wire dtypes, integers rounded half
  up, number lists of different lengths step, colours blended in sRGB); a screw `Track` accepts
  nested COMPAS `Transformation` objects and frames per sample.
- WP9: `Table(digits=)` leaves whole numbers as integers.
- WP9: `check`'s JSON gives the exception type and message and the script line of a failing script
  (the traceback still goes to stderr); `check --no-browser` says that no headless check ran.
- WP9: text, code, tables and equations are measured for overflow by what they draw: a code line
  wider than its box is reported; KaTeX's invisible spacing boxes and the font box of a heading no
  longer give phantom overflow.
- WP9: the same `computed(f, ...)` bound in several places is called once per distinct arguments
  (baking and live).
- WP9: the examples use the new framing and the arch example carries its bake grid.
- WP9: `ruff format` on every Python file.
- WP9: `README.md`, `docs/contract.md`, `docs/cli.md` and the guide pages describe the new framing,
  labels, deck bake grid, `--param`, `--allow-host`, inline math, the `cursor` token and the blue
  accent, the shot-mode wait for live values, and the new error messages; `docs/performance.md`
  records the measured budgets; `README.md` shows a mesh deformed in the browser by
  `styled(mesh, positions=Track(...))`.
- WP6: `Deck.save(path, *, bake=None, single_file=True)` replaces the stub's `embed=` keyword;
  `Deck.serve(port=None)` picks a free port.
- WP7: the default accent is a violet (`#6a3fb5` light, `#9b7bff` dark), clearly distinct from
  every plot series colour (the plot cursor was hard to tell from `series-1`). Replaced in WP9.
- WP7: a viewer, plot, custom element or nested layout fills the cross axis of a row, column or
  grid whatever its `align` (centred, it collapsed to nothing).
- WP7: `docs/amendments/wp3.md` and the constants chosen by WP4 are folded into
  `docs/contract.md`.

### Fixed

- WP9: content of hidden neighbour slides showed through the current slide (a second "springing"
  label and a stray plot-cursor mark on `04_deck` slide 6): viewer labels, the plot cursor and
  connectors set `visibility: visible` explicitly. They now leave it to inherit, the engine hides
  slides that are not shown whatever their content asks for (`.sk-layer-hidden`: `visibility:
  hidden !important` on every descendant, a clip, `inert`; the layout stays for morph), and shot
  mode reports elements that set `visibility: visible` (so `check` finds them).
- WP9: a hot reload during a running computation served the old function's result: results and
  frames of an older document generation are dropped, and the cache key holds the generation.
- WP9: live updates re-sent buffers the page held and rebuilt unchanged geometry: the server sends
  only buffers the connection does not hold, and `BufferCache.put` keeps the array of a known id.
- WP9: a plot series baked over two params drew nothing (nested tracks are resolved and both params
  redraw).
- WP9: SVG figures could run scripts (`foreignObject`/`iframe srcdoc`, `javascript:` hrefs,
  `set`/`animate` on `href`, event attributes), restyle the page with their `<style>`, or load from
  the network; Markdown kept `javascript:` links. Both are sanitised now.
- WP9: literal and computed series of one plot got the same names (bake failed).
- WP9: frozen (outgoing) slides picked up new live values; plots on neighbour slides redrew on
  every tick of a played param; step-track index buffers were rebuilt on every slider tick; a
  reload could delete a document buffer that had been pushed before.
- WP9: shot mode on a live page reported before the first live answer (empty elements in `shot`,
  `sheet` and `check`): it waits for it (15 s, then an error).
- WP9: a step setting `styles` for an unknown object name passed validation.
- WP9: `arrows()` and `Series` with arrays of different lengths passed.
- WP9: folder export did not URL-encode media names (`fig #1.png`).
- WP9: the `App` names `main`, `controls` and `app` clashed with "duplicate name": the error says App
  reserves them.
- WP9: `api Slide.step` printed a quote-less error; `--help` left out the `show()` fallback.
- WP9: `docs/contract.md` said Python sets params in live mode; it does not.

- WP7: the viewer sizes its canvas from the scale of the logical canvas (`canvasScale`), so it is
  no longer sized wrongly (and clipped going backward) in the middle of a morph.
- WP7: the outgoing slide of a transition looks frozen: its view of the param store keeps the
  values of the moment it left, instead of jumping to the new slide's state.
- WP7: an interrupted viewer `styles` tween continues from the look on screen, not from the
  previous target.
- WP7: a live reload keeps the param values the user had set, also when the kept slide and step
  mention them (the arrival used to overwrite them).
- WP7: `Deck.from_json` reads baked documents whose arrays change shape between samples (a `Track`
  of arrays of different shapes is a `step` track of one buffer per sample).
- WP7: the size printed by `save()` and `build` is checked against the real file in the tests
  (the runtime makes pages of about 1.5 MB, so the size is often in MB).

### Removed

- WP7: `docs/amendments/` (folded into the contract).
