# stagekit wire contract, version 1

Version 0.2 of the package extends the format without changing its version number: shapes
(section 6), stops, effects, `advance`, `loop` and `time` (section 5), presenter tools, the rehearsal
timings and the capture clock (section 10). A 0.1 document is a valid 0.2 document and means the
same.

This is the exact contract between Python (which writes one JSON document plus binary buffers) and
the browser runtime (the only renderer). Four places must agree and are tested against each other:

| place | what | how it stays in sync |
|---|---|---|
| `src/stagekit/schema/document.schema.json` | JSON Schema (draft 2020-12) | generated from the Python specs |
| `frontend/src/contract/types.ts`, `spec.ts` | TypeScript types and constants | generated from the Python specs |
| this file | prose plus generated tables | tables generated between `BEGIN/END GENERATED` markers |
| `src/stagekit/server/protocol.py`, `frontend/src/contract/protocol.ts` | live protocol | both tested on `tests/fixtures/frames/update.bin` |

The specs live next to the classes: element props in `stagekit/elements.py` (`fields` of each class,
common props in `stagekit/document.py`), params in `stagekit/params.py`, scene objects in
`stagekit/scene/objects.py`, theme tokens in `stagekit/theme.py`, shared definitions in
`stagekit/_contract.py`, the document skeleton in `stagekit/validate.py`.

**Amending the contract** (owners of an area may): edit the spec, run
`.venv/bin/python tools/gen_contract.py`, then `.venv/bin/python tests/make_fixtures.py`, edit the
prose here, run both test suites. `tests/test_contract_files.py` fails while a generated file is out
of date. List the change in your report.

## 1. Document

```jsonc
{
  "stagekit": 1,                       // format version (integer); the runtime refuses other versions
  "title": "Talk",                     // page title
  "mode": "deck",                      // "deck" | "app" (app: one slide, no deck navigation chrome)
  "size": [1600, 900],                 // logical canvas in px; the runtime scales it to the window
  "theme": {"base": "light", "tokens": { /* every token, section 8 */ }},
  "params": {"rise": {"kind": "slider", "label": "Rise [m]", "value": 1, "min": 0.5, "max": 2, "step": 0.015}},
  "buffers": {"b1f2...": {"dtype": "float32", "shape": [812, 3], "data": "<base64>"}},
  "slides": [{"name": "slide-1", "title": "...", "notes": "...", "transition": "fade",
              "params": {}, "root": { /* node */ }, "steps": [ /* step */ ]}],
  "loop": true                         // optional (0.2), below
}
```

Every key shown is required, except the keys added in 0.2 to the document (`loop`), to slides
(`advance`, `time`) and to steps (`trigger`, `delay`, `effects`): Python writes those only when
they differ from their default (`loop: false`, no `advance`, no `time`, `trigger: "click"`,
`delay: 0`, `effects: []`), so a deck that uses none of them writes exactly the document of 0.1;
readers treat a missing one as its default (the TypeScript types mark them optional). Otherwise
Python always writes complete objects: every prop of every node, every field of every scene object,
series and param, every theme token (0.2 added four tokens, section 8, so every 0.2 document holds
them), with defaults filled in. The runtime never needs a default for those; `spec.ts` still exports
`PROP_DEFAULTS` for tests and tooling.

**Names.** Element, slide, scene object, body and series names match `^[A-Za-z_][A-Za-z0-9_-]*$`
(no dots). Param names are identifiers `^[A-Za-z_][A-Za-z0-9_]*$`. Element names are unique on a
slide; the same name on two slides denotes the same logical element (morph pairing). Names the user
does not give are generated when the document is built: elements `"<type>-<n>"` (unique in the whole
document, numbered per type in document order, skipping names the user took), slides `"slide-<n>"`,
scene objects `"<stem><n>"` (`mesh0`, `body0`, ...; unique in their viewer), series `"series-<n>"`
(unique in their plot), live ids `"live-<n>"`. The same Python element object added to two slides
keeps one name. Scene object and body names share one namespace per viewer.

**Nodes.** `{"type": "<element type>", "name": "...", "props": {...}, "children": [...]}`.
`children` is `[]` for every type except `row`, `column`, `grid`, `stack`.

## 2. Dynamic values

Any prop marked *dynamic* in section 6 (and every buffer field of a scene object or series) may
hold one of four objects instead of a literal. Each is an object with exactly one key:

| form | meaning | resolves to |
|---|---|---|
| `{"$ref": "<buffer id>"}` | a typed array | an `NDArray` `{data, shape, dtype}` (section 3) |
| `{"$param": "<name>"}` | a parameter's current value | number, boolean or string |
| `{"$track": {"param", "at", "values", "interp"}}` | values sampled at a param's value | one sample (below) |
| `{"$live": {"id", "params"}}` | computed by Python in live mode | the latest value pushed for `id` (with its own `$ref`s resolved), or `undefined` before the first update |

Resolution is deep: a resolved value may itself contain dynamic values (for example a `$live` list
of scene objects holding `$ref`s), which are resolved too. A literal JSON value never contains a key
starting with `$`.

**Track sampling.** `at` holds `S` strictly increasing coordinates (a number list, or a float32
`[S]` buffer); `values` holds `S` samples: a JSON list of `S` values, or a buffer whose leading axis
is the sample axis (`[S, ...]`; a sample is the sub-array `[...]`). The coordinate `x` of the param
is its value for `slider` and `time`, `0`/`1` for `toggle`, and the option index for `select`.
Then: `x <= at[0]` gives sample 0; `x >= at[S-1]` gives sample `S-1`; otherwise `i` is the largest
index with `at[i] <= x` and `u = (x - at[i]) / (at[i+1] - at[i])`.

| interp | result |
|---|---|
| `step` | sample `i` (for buffers: a view, no copy) |
| `linear` | `(1-u) * a + u * b`: element-wise for buffers (same dtype as the source; integer dtypes are rounded) and for equal-length number lists, per channel in sRGB for colours `#rrggbb[aa]`; other literal values (and number lists of different lengths) fall back to `step` |
| `screw` | rigid poses, buffers `[S, 4, 4]` or `[S, N, 4, 4]`: per matrix, the screw motion from `a` to `b` scaled by `u` (section 5); the viewer plugs it in through `registerInterpolator("screw", fn)`; without it `screw` falls back to `linear` |

When `u` is exactly 0 the result equals sample `i` (no interpolation). Python's reference for
`step`/`linear` is `stagekit.Track.sample`, which returns exactly what the browser holds: a buffer
sample is an array in the wire dtype (float64 values become float32; a `[S]` buffer gives a 0-d
array), integer dtypes are rounded half up (`Math.round`), booleans, strings and number lists of
different lengths step. `tests/fixtures/frames/track_cases.json` holds cases written by Python
and checked against `sampleTrack` in TypeScript. In Python a `Track` given a list of arrays of one
shape stacks them into one buffer; arrays of different shapes are kept as a list (one `$ref` per
sample) and need `interp="step"` (a `ValueError` says so otherwise), which is also what a baked
document holds when an array changes shape between samples, so `Deck.from_json` reads it back.

**Live values** are documented in section 12. A static page never contains `$live`: `save()` bakes
every `$live` into a `$track` (WP2) or refuses. A static runtime meeting a `$live` resolves it to
`undefined` and records an error in the report.

**Baked values** (WP2, `stagekit.export.bake`). The function is evaluated over a grid of param
values; what does not change is written once (buffers are shared by content id), what changes
becomes tracks. A prop becomes a `$track` over the swept param (`linear` for numbers, number lists,
colours and float buffers, else `step`). A `$live` item of a viewer's `objects` (or a plot's
`series`) whose objects keep their names, kinds, vertex counts and non-buffer fields over the grid
is replaced **in place** by those objects, with `$track`s in the fields that change (`positions`,
`origins`, `vectors`, colour and scalar `values`, `x`/`y`/`y2` linear; `poses` screw; index buffers
`step`; a scalar `range` becomes the union of the ranges); otherwise it becomes one `step`
`$track` over whole object lists. A `$track` with list `values` may hold `$ref`s of different
shapes (`step`). Two swept params give **nested tracks**: a `step` `$track` over one param (a
`select` or `toggle` when there is one) whose list samples are `$track`s over the other; list
samples are resolved deeply, so this needs nothing new in the runtime. Baking supports at most two
swept params.

## 3. Buffers

```jsonc
"buffers": {"b6a1f0c2d3e4f5a6b": {"dtype": "float32", "shape": [812, 3], "data": "<base64>"}}   // or "url": "talk_files/b6a1....bin"
```

- `dtype` is one of `int8 uint8 int16 uint16 int32 uint32 float32` (no float64: Python converts
  float64 to float32, int64/uint64 to int32/uint32 when the values fit, bool to uint8).
- Bytes are the array in C order (row-major: the last index varies fastest), **little-endian**.
  `byteLength = product(shape) * itemsize`. An empty shape `[]` is a scalar.
- Exactly one of `data` (standard base64 with padding) and `url` (a file of the raw bytes, relative
  to the page; the runtime fetches every `url` buffer before the first render).
- Ids match `^[A-Za-z0-9_-]+$`. Python writes `"b"` + 16 hex digits of a BLAKE2b-64 hash of dtype,
  shape and bytes, so equal arrays share one id and an id always means the same bytes (also across
  live frames). Readers must accept any id.
- The runtime decodes each buffer once, on first use, into the matching typed array
  (`Float32Array`, `Uint32Array`, ...) and caches it by id.

## 4. Params

A param is a named value in the browser's one parameter store. Sliders, steps, play buttons and plot
cursor drags set params; tweens are params moving over time. Python does not set params: in live
mode it receives their values and sends back the `$live` values computed from them (section 12 has
no message that sets a param).

<!-- BEGIN GENERATED: params -->

#### `slider` (Slider)

| field | type | description |
|---|---|---|
| `kind` | `"slider"` | |
| `label` | string | Widget label. |
| `value` | number | Initial value. |
| `min` | number | Lower bound. |
| `max` | number | Upper bound. |
| `step` | number | Widget increment. |

#### `toggle` (Toggle)

| field | type | description |
|---|---|---|
| `kind` | `"toggle"` | |
| `label` | string | Widget label. |
| `value` | boolean | Initial value. |

#### `select` (Select)

| field | type | description |
|---|---|---|
| `kind` | `"select"` | |
| `label` | string | Widget label. |
| `value` | string or number | Initial value, one of options. |
| `options` | (string or number)[] | Choices. |

#### `time` (Time)

| field | type | description |
|---|---|---|
| `kind` | `"time"` | |
| `label` | string | Widget label. |
| `value` | number | Initial frame. |
| `frames` | integer | Number of frames; value runs 0..frames-1. |
| `fps` | number | Playback rate in frames per second. |
| `loop` | boolean | Wrap around at the end when playing. |

<!-- END GENERATED: params -->

Store rules: a `slider` value is clamped to `[min, max]` (not snapped to `step`: the widget snaps,
tweens do not); a `time` value is clamped to `[0, frames - 1]` and may be fractional (tracks
interpolate between frames); playback advances `fps` frames per second and wraps when `loop`; a
`toggle` holds a boolean; a `select` value must be one of `options`.

Time playback with `loop`: the value runs over `[0, frames)` and wraps modulo `frames`; the store
clamps `[frames - 1, frames)` to the last frame, so every frame, the last included, is shown for
one frame period. Without `loop` it stops at `frames - 1`; play at the end restarts from 0. A param
set by anyone else (a slider, a plot cursor drag, an arrival) cancels its tween and pauses its
playback: the latest hand wins.

## 5. Slides, layout, steps, transitions

**Slide.** `title` (empty = no title bar), `notes` (Markdown, shown in the notes view),
`transition`, `params` (param name -> value set when the slide is entered, before its steps),
`root` (always a `column` node holding what was added to the slide), `steps`, and the optional
`advance` (seconds >= 0; "Advance and loop" below; missing = wait for a click) and `time` (planned
seconds > 0 on the slide, for the presenter view, section 10; missing = no plan). The document's
optional `loop` (missing = false) is described with `advance` below.

**Canvas and layout.** The slide is drawn on a fixed logical canvas `size` scaled to the window with
a CSS transform (letterboxed, centred). The slide box is the canvas minus the theme `padding` on
every side. When `title` is not empty, a title bar of height `title-size * line-height` sits at the
top of the slide box, followed by one `gap`; the root fills the rest. Layouts:

- `row` / `column`: children side by side / stacked, separated by `gap` (null = theme `gap`), the
  main-axis sizes split in proportion to `weights` (null = equal); `align` places children on the
  cross axis (`stretch` fills it). Elements without a size of their own (`viewer`, `plot`,
  `custom`, `shape` and the layouts) always fill the cross axis of a `row`, `column` or `grid`, whatever its
  `align` (placed at their content size they would collapse to nothing).
- `grid`: `columns` columns (widths by `weights`), rows of equal height, filled row by row.
- `stack`: every child gets the whole box; later children are drawn on top.
- An element whose `at` is not null is taken out of the layout and placed at `at = [x, y, w, h]` in
  canvas coordinates (origin top-left of the canvas, not of the slide box; y down). An `at` bound
  to a dynamic value (a `$track` of boxes, a `$param`, a `$live`) places the element too, at the
  box it resolves to (a number list, or a typed array of 4: a sample of a buffer track), on every
  element type; while it has no value (a live value before its first answer) the element is placed
  at `[0, 0, 0, 0]` and not drawn. Elements inside a container placed with `at` are laid out in it;
  a **canvas shape** cannot be: Python refuses one inside a container whose `at` is not null in the
  node or set by a step (it would be offset by the container's box and clipped to it), and
  `validate_document` reports it; add it to the slide itself.
- `connector` nodes take no layout space; they are drawn in an overlay above the slide.
- **Canvas shapes** (`shape` nodes of kind `line`, `arrow`, `polygon`, `callout`, `highlight`;
  `isCanvasNode(node)` in `spec.ts`) take no layout space either: the node view places their
  wrapper over the whole canvas, at `[0, 0, w, h]` with `pointer-events: none`, whatever their
  `at`, and they draw inside it in canvas coordinates (section 6). Grids do not count them (nor
  `at` elements) when they count rows.
- `visible: false` hides an element but keeps its layout space; `opacity` multiplies down the tree.
- Content that does not fit its box is clipped and reported as overflow in shot mode.

**Steps.** `{"set": {key: value, ...}, "duration": seconds, "ease": "linear" | "in" | "out" | "inOut",
"trigger": "click" | "with" | "after", "delay": seconds, "effects": [effect, ...]}`. `trigger`,
`delay` and `effects` are optional (missing: `"click"`, `0`, `[]`). Keys of `set` are param names or
`"<element>.<prop>"` for an element **on the same slide** whose prop is settable (section 6; for a
`shape`, only the props of its kind). Values are literals (never dynamic values); element props a
step sets must be literal in the node. Camera values are always complete (Python merges partial
cameras). A step sets at least one key or has at least one effect.

**Stops.** The steps `1..K` of a slide (in order) form stops. A stop is a `click` step and the
`with` / `after` steps that follow it, up to the next `click` step. The steps before the first
`click` step form **stop 0** (empty when step 1 is a click step); stops `1..N` start with the `N`
click steps. The **positions** of a slide are `0..N`: at position `p` the steps of stops `0..p` are
applied, that is the first `last(p)` steps, `last(p)` being the number of steps in stops `0..p`. A
slide whose steps are all click steps has `N = K` and `last(p) = p`: its positions are its steps,
as in 0.1. **Every position in the system counts stops**: the URL hash, the `step` of the notes
channel messages and of the shot report, `shot --step`, `sheet`, `check`, the print pages, the
capture clock (section 10). Python: `stagekit.document.slide_stops(slide)` (the 0-based step
indices of each stop, stop 0 first), `last_stop(slide)` (= `N`) and `stop_steps(slide, p)`
(= `last(p)`), on a `Slide` or a document slide; the rest of the package counts positions with
them.

**The timeline of a stop.** A stop is played as one timeline; `t = 0` is its start (the click, or
for stop 0 the end of the slide transition). For its steps `s_1 .. s_m` in order, with delay `d_j`
and duration `D_j`:

- `start_1 = d_1`, whatever the trigger of `s_1` (stop 0 may begin with a `with` or `after` step);
- `s_j` with `trigger: "with"`: `start_j = start_(j-1) + d_j`; with `"after"`:
  `start_j = end_(j-1) + d_j`; `end_j = start_j + D_j`. "Previous" is always the step just before
  in the list, whatever its trigger and whatever ends last;
- the duration of the stop is `T = max_j end_j` (`0` for an empty stop).

Python: `stop_schedule(steps)`. `tests/fixtures/frames/timeline_cases.json` gives, for every slide
of every fixture, its stops, the `[start, end]` of each step of each stop, each stop's `T`, the
steps applied at each position and the elements hidden by effects (below) at each position.

**No two steps of a stop play one key at once.** Two steps of the same stop that set the same key
(a param or an `element.prop`) or give an effect to the same element conflict when they start at
the same time or their intervals `[start, end]` overlap by more than an instant (one starting
exactly when the other ends does not conflict). Python refuses such a step (`Slide.step` raises,
naming both steps and the delay that would fix it) and `validate_document` reports it; the runtime
may assume there is none.

**State semantics.** For slide `s` with steps `1..K`, `state(0)` maps every key used by the slide
(params in `slide.params` or any step, element props in any step) to: the slide's `params` entry,
else the param's document value, and for element props the node's prop value; it also gives every
element named by an effect of the slide its **presence** (shown or hidden; "Effects" below).
`state(k)` is `state(k-1)` with the values of step `k` and the presence changes of its effects.
The state at position `p` is `state(last(p))`. Then:

- **next** within a slide (position `p-1` to `p`) plays stop `p` forward: at `start_j` every key of
  step `s_j` starts tweening from its value on screen to its `state(k_j)` value (`k_j` = the index
  of `s_j`) over `D_j` with the step's `ease`, a `switch` key taking its new value at `start_j`,
  and the step's effects play over `[start_j, end_j]`;
- **previous** within a slide (`p` to `p-1`) plays stop `p` mirrored: step `s_j` plays backwards
  over `[T - end_j, T - start_j]`: its keys tween from their value on screen to `state(k_j - 1)`
  with the mirrored curve (the value at time `t` into the step is the forward value at `D_j - t`),
  a `switch` key taking its old value at `T - start_j` (the end of the step played back), and its
  effects play backwards. The stop ends at `state(last(p-1))`. Since no two steps of a stop play
  one key at once, the value of every key at time `t` is its forward value at `T - t`;
- **entering a slide forward** (next from the last position of the previous slide, also by
  `advance` and through `loop`) sets `state(0)` at once, runs the slide transition, and plays
  stop 0 forward (when it has steps) from the moment the transition has ended. The position is 0
  from the moment of the navigation. **A page opened at the very start of the deck** (0.2.0: a
  load at slide 1, position 0, with no hash or `#/1/0`, in normal mode: not shot, print, picture or
  capture mode, and not the remount of a live reload) enters slide 1 forward the same way, without
  a transition: `state(0)`, then stop 0 plays from the load. The capture clock enters a slide this
  way on `goto(slide, 0, {enter: true})` (section 10);
- **arriving** on a slide in any other way sets `state(last(p))` at once, presence included, and
  plays nothing, stop 0 included: previous from position 0 of the next slide (`p = N`), the hash,
  a jump (overview, Home / End, the notes `go` with `how: "jump"`), page load and reload at any
  other position (`p` from the hash). Params no step or `params` entry of the slide mentions keep
  their current values within a running session (a slider moved on one slide stays moved); a page
  that opens at a position gives them the values below.
- A user changing a param by hand does not change `state`; the next step tweens from the current
  value.
- **Opening at a position** (0.2.0). A page that opens at a position (a page load at a hash, shot
  mode, each print page, picture mode at its hash and at every position its parent posts, the
  capture clock's `goto`) gives every param the value a talk presented from the start has there:
  its document value, then, for each earlier slide in order, that slide's `params` entries and
  the values its steps set (the last one of each param wins); then the slide's own `state` at the
  position applies as above. So a param a step of slide 4 moves shows its new value on slide 5 in
  a shot, a print page, a presenter picture and a video started on slide 5, as in the deck
  presented from slide 1. Navigation within a running session (keys, clicks, the hash changed
  while the page is open, the notes `go`, `advance`, a live reload) keeps the rule above: a value
  moved by hand or by an earlier slide stays. TypeScript: `carriedParams(doc, slide)`
  (`core/deck.ts`).
- Every tween starts from the value on screen, so a step interrupted by another step (or played
  back halfway) continues from where it is; this holds for element props, params, cameras and
  viewer `styles` alike.
- **A click while a stop is still playing** (next or previous while a step of the stop played last
  on the slide still waits or runs) never cuts anything short. In the **same direction** (next
  while it plays forward, previous while it plays backward) the playing stop **hurries**: its
  running steps go on to their ends at their own pace, its waiting steps start at the click (their
  delays dropped), and the clicked stop starts at the click. A key that a step of the new stop sets
  is taken over from its value on screen when that step starts (the older tween on it stops
  there); an effect on an element that already plays one starts from what the element shows, the
  difference fading out linearly over the new effect. In the **other direction** (previous while
  stop `p` plays forward, next while it plays backward) the playing stop **turns around**: it plays
  in the other direction from where it is, `τ` seconds into its timeline, and ends `τ` seconds
  after the click. A step running at the click plays back from its current point (`s` seconds
  after the click it shows what it showed `s` seconds before), a step that had finished plays back
  over its mirrored window `[τ - end_j, τ - start_j]`, a step that had not started has nothing to
  undo. Turned around again, the stop resumes where it was, its steps not started yet included. A
  step whose keys started from their state values retraces its own path exactly; a key that had
  started from another value (taken over mid-tween after a hurry) heads from its value on screen
  for its state value along the step's curve. So nothing moving jumps (switches and steps of
  duration 0 change at once, as always), and once nothing plays the slide shows exactly the state
  of its position, presence included.
- Leaving a slide finishes its running tweens and effects (they jump to their ends) and pauses Time
  playback. A forward `switch` applies at once and starts no frame task.

**Effects.** A step's `effects` are `{"element", "kind", "effect", "side"}` (schema definition
`Effect`): `kind` is `enter`, `exit` or `emphasis`; `effect` is `fade`, `fly`, `zoom` or `wipe`
for `enter` and `exit`, `pulse` or `flash` for `emphasis`; `side` is one of `left`, `right`,
`top`, `bottom` for `fly` and `wipe` (Python's default: `bottom` for fly, `left` for wipe) and
null for the others. Several elements may have effects in one step; one element has at most one
effect per step. Python: `element.enter(effect, side=)`, `element.exit(effect, side=)`,
`element.emphasize(effect)` give `Effect` patches for `slide.step`. An effect plays over its step's
`[start, end]` with the step's `ease`, and backwards when the stop is played back.

- **Presence.** An element named by an effect of the slide is **hidden** in `state(0)` when its
  first effect that is not an emphasis is an `enter`, and **shown** otherwise; an `enter` makes it
  shown, an `exit` hidden, an `emphasis` changes nothing. Python refuses (and `validate_document`
  reports) an `enter` on a shown element and an `exit` or `emphasis` on a hidden one. Elements no
  effect names are always shown. Presence is separate from `visible`: an element is drawn when
  `visible` is true and it is shown; a hidden one keeps its layout space and is drawn as
  `visibility: hidden` (as `visible: false`). Python: `hidden_elements(slide, k)` (names hidden at
  `state(k)`). Forward, an `enter` shows the element at the start of its step and an `exit` hides
  it at the end of its step; backward, an `enter` hides it at the end of its step played back
  (`T - start`) and an `exit` shows it at the start of its step played back (`T - end`). Arrivals,
  shot mode and print set presence at once.
- **What moves.** Only `transform`, `opacity` and `clip-path` of the element's `.sk-el` wrapper,
  which holds everything the element draws (a canvas shape too: its wrapper covers the canvas).
  An effect on a container moves its wrapper and so its children with it; Python refuses `fly`,
  `zoom` and `pulse` on a container holding an element placed with `at` or a canvas shape (they
  are positioned in canvas coordinates and would not follow), and `validate_document` reports
  it. Connectors take no effects.
- **Geometry.** `B = [bx, by, bw, bh]` is the element's box in canvas px (`ElementInstance.box()`,
  else its wrapper's box), measured when the effect starts; `W, H` is the canvas size; `u` is the
  eased progress of the step, `ease(t / D)` (`1` when `D = 0`). An `enter` at `u`:

  | effect | at `u` (`0` = out, `1` = in place) |
  |---|---|
  | `fade` | opacity multiplied by `u` |
  | `fly` | translated by `(1 - u) * (dx, dy)`, with `left`: `dx = -(bx + bw)`, `right`: `dx = W - bx`, `top`: `dy = -(by + bh)`, `bottom`: `dy = H - by` (it starts just outside the canvas on that side) |
  | `zoom` | scaled by `u` about the centre of `B`, opacity multiplied by `u` |
  | `wipe` | clipped to the part of `B` within `u * bw` of its `left` (or `right`) edge, or `u * bh` of its `top` (or `bottom`) edge; the clip (`clip-path: inset(...)` of the wrapper) cuts only the side opposite to `side` (its inset, wrapper-local, may be negative); the three other sides are not clipped (their insets are `-(W + H)`), so what the element draws beyond its wrapper there (above and below a left wipe, or the corners of a rotated shape behind the side it grows from) stays visible |

  An `exit` at `u` is its enter at `1 - u` with the same side (`fly` `left` leaves by the left;
  `wipe` `left` shrinks towards the left edge). `pulse` scales by
  `1 + (PULSE_SCALE - 1) * sin(pi * u)` about the centre of `B` (`PULSE_SCALE = 1.1`, `spec.ts`);
  `flash` multiplies opacity by `(1 + cos(2 * pi * u)) / 2`. Opacity factors multiply the
  element's own `opacity`; outside a running effect the wrapper has no effect transform, opacity
  factor or clip. While a `fly`, `zoom` or `pulse` plays, the `.sk-el` wrappers of the element's
  ancestors (up to the slide layer) do not clip it: they get the class `sk-unclip`
  (`overflow: visible; display: flow-root`, so nothing is laid out again), counted per running
  effect and removed when the last one ends, so an element flies in from outside the canvas, not
  from the edge of its container. `fade` and `wipe` lift nothing.
- **Drawing on** a shape is not an effect: it is a step on its `progress` (0 to 1).

**Advance and loop.** A slide whose `advance` is not null goes on by itself: once the deck is at
its last position `N` and nothing of stop `N` is playing any more (after playing it, or from
arriving at `N`), the deck waits `advance` seconds and then goes next exactly as a key press would
(the next slide is entered forward). "Playing" is everything the capture clock's `play()` counts:
the steps and effects of the slide (their scheduled ends), the slide transition, and a video's
cue playback (its end: the time the cue is due, moved on while the video lags in real time). It is
decided by the clock, not by frames: when the wait is due, what was to play has ended by its
scheduled time whether or not a frame has drawn its end yet (so `advance: 0` goes on as the stop
ends, and one capture `advance(1.5)` and `advance(0.6)` + `advance(0.9)` give the same state);
something that ends later than planned (a step a click hurried in, a cue playback still running)
moves the wait to `advance` seconds after its end. Any navigation cancels the wait. While a blank
screen or the overview is shown the wait does not run; when both are gone it starts again from
zero (the whole `advance`, counted from then). A deck with `loop: true`
wraps: next from the last position of the last slide enters the first slide forward, and previous
from position 0 of the first slide arrives at the last slide's last position; the transition of
that pair is `slides[0].transition` in both directions (next: forward). Without `loop`, next at the
end and previous at the start do nothing (and an `advance` there does nothing). Shot mode, print
and the presenter's pictures never advance; under the capture clock the wait counts capture time
(section 10).

Tween kinds (the `step` column of section 6 says which a prop uses):

| kind | how it tweens |
|---|---|
| `number` | linear interpolation; `null` on either side switches |
| `numbers` | element-wise for equal-length arrays; otherwise (or `null`) switches |
| `color` | per channel in sRGB (`#rrggbb[aa]`); `null` stands for the theme colour it means |
| `colors` | an object key -> colour: each key as `color`; a key missing on one side stands for its default colour |
| `camera` | `target` linearly (a `null` target stands for the scene centre), `zoom` geometrically (`z0^(1-u) z1^u`), `azimuth` along the shorter arc, `elevation` linearly |
| `styles` | per object: `color` as `color`, `opacity` as `number`, `visible` switches; a missing key stands for the object's own value |
| `switch` | the new value applies at the start of a forward step, i.e. at the end of the same step played back |

Easing of the normalised time `u` in `[0, 1]`: `linear` = `u`; `in` = `u^3`; `out` =
`1 - (1-u)^3`; `inOut` = `4u^3` for `u < 0.5`, else `1 - (-2u + 2)^3 / 2`. Params step the same
way (a `time` param stepping to its end over 3 s plays the tracks bound to it).

What null and missing values stand for in the engine's generic tweens: `color` null = theme `fg`
(`viewer.background` null = theme `viewer-bg`; `shape.stroke` null = theme `fg`, of a highlight
theme `accent`; `shape.fill` null = no fill, so a tween between null and a colour switches: fade a
fill in from the same colour with alpha `00`); `colors` missing key = theme `fg`; `styles` missing
key = the object's own value, looked up in the node's literal scene objects (meshes and bodies
default to `viewer-face`, others to `fg`, opacity to the object's opacity). `numbers` between a
null and a list (an `at` leaving the layout, `points` of different lengths) switches.

An element may handle a patch itself (section 13): `svg` `show`/`hide`/`dim` cross-fade the ids'
opacity over the step; `code` `highlight`, `equation` `focus` and `table` `highlight` are CSS
transitions with the step's duration and easing (a backward step uses the mirrored curve); `video`
`cue` plays or seeks; the `viewer` animates `camera` and `styles` itself (a camera whose target is
null on either side tweens towards or from the scene centre, which only the viewer knows).

**Transitions.** The transition between slides `i` and `i+1` is `slides[i+1].transition`, in both
directions; a jump between non-adjacent slides `a` and `b` (hash, overview, Home/End) uses
`slides[max(a, b)].transition`. `none` cuts; `fade` cross-fades over theme `transition-duration`; `slide` translates
horizontally (forward: the new slide enters from the right); `morph` (over `morph-duration`):

- elements with the same `name` on both slides **pair**: the new element is drawn at once in its
  new state and animated from the old element's box (`transform: translate + scale`) and opacity to
  its own; a paired `viewer` also tweens its camera, and the poses of `bodies` objects with the same
  name and body count, from the old viewer's current state (screw interpolation); other paired
  elements tween only box and opacity;
- unpaired old elements fade out, unpaired new elements fade in;
- only `transform` and `opacity` are animated, on the `.sk-el` wrappers (`transform-origin: 0 0`,
  `translate(...) scale(...)`); containers (`row`, `column`, `grid`, `stack`) are not animated
  themselves (their children are);
- when a paired element's box changes aspect ratio (the two scale ratios differ by more than 1 %:
  `|ln(sx / sy)| > 0.01`) it scales **uniformly**, by the smaller of the two ratios `s` (the new box
  fitted inside the old one), centres aligned, so its content is never stretched; and it
  **cross-fades** (0.2.0): the old element is not hidden but stays drawn under the new one and fades
  out (`o_old * (1 - u)`) while the new one fades in on top of it (`o_new * u`). Their centres move
  together from the old box's centre to the new box's; the new element's scale goes from `s` to 1
  (`s(u) = s + (1 - s) u`), the old element's uniform scale about its wrapper's origin from 1 to
  `k1 = min(bw / aw, bh / ah)` (the old box fitted inside the new one): `k(u) = 1 + (k1 - 1) u`.
  Each is thus at every moment no larger than the larger of the two boxes, and, with both boxes on
  the canvas, nothing grows past it. (Drawn at once in its new box, a viewer's new canvas would
  show the old view cropped or padded until the morph is well along.) A pair whose aspect ratio
  does not change morphs exactly as in 0.1: the old element is hidden at once and the new one tweens
  its opacity from the old element's to its own;
- slide titles pair only when their text is the same; different titles cross-fade;
- for a paired element with morph hooks: the old element's `snapshot()` is taken before the new
  slide's state is applied, then the new slide is entered, then `morphFrom(snapshot, duration,
  ease)` runs.

**The outgoing slide looks frozen.** The param store is global, so arriving on a slide (which sets
its state at once) would also move what the outgoing slide shows while the transition still draws
it. The engine therefore freezes the outgoing slide's view of the store before it applies the new
state, and thaws it when the transition ends: while frozen, the slide's elements read the param and
live values of the moment of freezing (freezing snapshots every param and every live value, so a
live update landing during the transition does not reach the outgoing slide) and hear no param
changes; on thaw they re-read everything and their listeners hear what changed meanwhile.

**Slides that are not shown.** The engine mounts the neighbours of the current slide (for
transitions and morph) but does not show them: their layer has the class `sk-layer-hidden`
(`visibility: hidden !important` on the layer and every descendant, and `clip-path: inset(50%)`)
and the `inert` attribute, so nothing in them draws or takes input, whatever an element, a Custom
module or an SVG asks for; their layout stays, so their boxes can be measured. Elements never set
`visibility: visible` explicitly (shown is the inherited value: an empty inline style or
`visibility="inherit"` in SVG); shot mode reports any that do (section 10).

Shot mode (section 10) disables all transitions, tweens, effects and `advance`.

## 6. Elements

Common props (every element): `visible`, `opacity`, `at`. "dynamic" = the prop may hold a dynamic
value; "step" = a step may set it, and how it tweens. `at` is settable by steps and (0.2) may be
bound to a dynamic value on every element (a `$track` of boxes moves an element; the layout treats
an element whose `at` is not null in the node, literal or dynamic, as taken out of the layout).

<!-- BEGIN GENERATED: elements -->

#### `text` (Text)

Markdown or plain text.

| prop | type | default | dynamic | step | description |
|---|---|---|---|---|---|
| `text` | string | required | yes | yes (switch) | The text. |
| `format` | one of "markdown", "plain" | `"markdown"` | no | no | How text is read. |
| `size` | number or null | `null` | no | yes (number) | Font size in logical px; null = theme font-size. |
| `align` | one of "left", "center", "right" | `"left"` | no | yes (switch) | Horizontal alignment. |
| `color` | colour '#rrggbb' or null | `null` | no | yes (color) | Text colour; null = theme fg. |
| `visible` | boolean | `true` | yes | yes (switch) | Drawn or not (a hidden element keeps its layout space). |
| `opacity` | number | `1.0` | yes | yes (number) | 0..1. |
| `at` | [x, y, w, h] or null | `null` | yes | yes (numbers) | [x, y, w, h] on the logical canvas: taken out of the layout and placed there; null = layout. |

#### `svg` (Svg)

An SVG figure. Ids inside it are prefixed on load so two figures never clash.

| prop | type | default | dynamic | step | description |
|---|---|---|---|---|---|
| `svg` | string | required | yes | no | SVG markup. |
| `fit` | one of "contain", "cover", "fill" | `"contain"` | no | no | How the figure fills its box. |
| `show` | string[] | `[]` | no | yes (switch) | Inner ids made visible. |
| `hide` | string[] | `[]` | no | yes (switch) | Inner ids hidden (wins over show). |
| `dim` | string[] | `[]` | no | yes (switch) | Inner ids drawn at theme dim-opacity. |
| `visible` | boolean | `true` | yes | yes (switch) | Drawn or not (a hidden element keeps its layout space). |
| `opacity` | number | `1.0` | yes | yes (number) | 0..1. |
| `at` | [x, y, w, h] or null | `null` | yes | yes (numbers) | [x, y, w, h] on the logical canvas: taken out of the layout and placed there; null = layout. |

#### `image` (Image)

A raster or vector image.

| prop | type | default | dynamic | step | description |
|---|---|---|---|---|---|
| `src` | string | required | no | no | URL: data:, http(s): or relative to the page. |
| `fit` | one of "contain", "cover", "fill" | `"contain"` | no | no | How the image fills its box. |
| `alt` | string | `""` | no | no | Alternative text. |
| `visible` | boolean | `true` | yes | yes (switch) | Drawn or not (a hidden element keeps its layout space). |
| `opacity` | number | `1.0` | yes | yes (number) | 0..1. |
| `at` | [x, y, w, h] or null | `null` | yes | yes (numbers) | [x, y, w, h] on the logical canvas: taken out of the layout and placed there; null = layout. |

#### `video` (Video)

A video; steps move between cue times.

| prop | type | default | dynamic | step | description |
|---|---|---|---|---|---|
| `src` | string | required | no | no | URL: data:, http(s): or relative to the page. |
| `fit` | one of "contain", "cover", "fill" | `"contain"` | no | no | How the video fills its box. |
| `cues` | number[] | `[]` | no | no | Increasing cue times in seconds. |
| `cue` | integer | `0` | no | yes (switch) | Current cue index. |
| `autoplay` | boolean | `false` | no | no | Play on slide enter (no cues only). |
| `loop` | boolean | `false` | no | no | Loop playback (no cues only). |
| `muted` | boolean | `true` | no | no | Muted. |
| `controls` | boolean | `false` | no | no | Show the browser's video controls. |
| `visible` | boolean | `true` | yes | yes (switch) | Drawn or not (a hidden element keeps its layout space). |
| `opacity` | number | `1.0` | yes | yes (number) | 0..1. |
| `at` | [x, y, w, h] or null | `null` | yes | yes (numbers) | [x, y, w, h] on the logical canvas: taken out of the layout and placed there; null = layout. |

#### `code` (Code)

Source code, syntax highlighted.

| prop | type | default | dynamic | step | description |
|---|---|---|---|---|---|
| `code` | string | required | yes | no | The source. |
| `language` | one of "python", "javascript", "typescript", "json", "bash", "cpp", "c", "yaml", "xml", "plaintext" | `"python"` | no | no | Highlighting language. |
| `highlight` | [integer, integer][] | `[]` | no | yes (switch) | Highlighted line ranges [start, end], 1-based inclusive; others dim; [] = none dimmed. |
| `size` | number or null | `null` | no | yes (number) | Font size in logical px; null = theme code-size. |
| `line_numbers` | boolean | `false` | no | no | Show line numbers. |
| `visible` | boolean | `true` | yes | yes (switch) | Drawn or not (a hidden element keeps its layout space). |
| `opacity` | number | `1.0` | yes | yes (number) | 0..1. |
| `at` | [x, y, w, h] or null | `null` | yes | yes (numbers) | [x, y, w, h] on the logical canvas: taken out of the layout and placed there; null = layout. |

#### `equation` (Equation)

LaTeX with named terms ``{{H}}`` (or ``{{H:H_0}}`` to show other LaTeX for the term ``H``).

| prop | type | default | dynamic | step | description |
|---|---|---|---|---|---|
| `latex` | string | required | no | no | LaTeX with terms {{name}} or {{name:latex}}. |
| `focus` | string or null | `null` | no | yes (switch) | Focused term; others dim. |
| `colors` | {name: colour '#rrggbb'} | `{}` | no | yes (colors) | Term -> colour. |
| `size` | number or null | `null` | no | yes (number) | Font size in logical px; null = theme font-size. |
| `display` | boolean | `true` | no | no | Display (block) style. |
| `visible` | boolean | `true` | yes | yes (switch) | Drawn or not (a hidden element keeps its layout space). |
| `opacity` | number | `1.0` | yes | yes (number) | 0..1. |
| `at` | [x, y, w, h] or null | `null` | yes | yes (numbers) | [x, y, w, h] on the logical canvas: taken out of the layout and placed there; null = layout. |

#### `table` (Table)

A table of numbers and text.

| prop | type | default | dynamic | step | description |
|---|---|---|---|---|---|
| `columns` | string[] | `[]` | no | no | Header cells; [] = no header. |
| `rows` | ((string or number or boolean or null)[])[] | required | no | no | Body cells, row by row. |
| `digits` | integer or null | `null` | no | no | Decimals for numbers that are not whole (whole numbers stay integers); null = as given. |
| `size` | number or null | `null` | no | yes (number) | Font size in logical px; null = theme font-size. |
| `highlight` | integer[] | `[]` | no | yes (switch) | Highlighted row indices. |
| `visible` | boolean | `true` | yes | yes (switch) | Drawn or not (a hidden element keeps its layout space). |
| `opacity` | number | `1.0` | yes | yes (number) | 0..1. |
| `at` | [x, y, w, h] or null | `null` | yes | yes (numbers) | [x, y, w, h] on the logical canvas: taken out of the layout and placed there; null = layout. |

#### `viewer` (Viewer)

A 3D scene: geometry, rigid bodies, labels; an orbit camera; z up.

| prop | type | default | dynamic | step | description |
|---|---|---|---|---|---|
| `objects` | (SceneObject or dynamic value ($ref, $param, $track, $live))[] | `[]` | no | no | Scene objects; a dynamic item resolves to a list of scene objects. |
| `camera` | Camera | required | no | yes (camera) | Camera state. |
| `projection` | one of "orthographic", "perspective" | `"orthographic"` | no | yes (switch) | Projection. |
| `orbit` | boolean | `false` | no | yes (switch) | Mouse orbit, pan and zoom. |
| `hidden_edges` | boolean | `false` | no | yes (switch) | Draw hidden edges dashed. |
| `background` | colour '#rrggbb' or null | `null` | no | yes (color) | Background; null = theme viewer-bg. |
| `styles` | {name: ObjectStyle} | `{}` | no | yes (styles) | Object or body name -> style overrides. |
| `visible` | boolean | `true` | yes | yes (switch) | Drawn or not (a hidden element keeps its layout space). |
| `opacity` | number | `1.0` | yes | yes (number) | 0..1. |
| `at` | [x, y, w, h] or null | `null` | yes | yes (numbers) | [x, y, w, h] on the logical canvas: taken out of the layout and placed there; null = layout. |

#### `plot` (Plot)

A 2D plot of series, with an optional cursor bound to a parameter.

| prop | type | default | dynamic | step | description |
|---|---|---|---|---|---|
| `series` | (Series or dynamic value ($ref, $param, $track, $live))[] | `[]` | no | no | Series; a dynamic item resolves to a list of series. |
| `x` | string | `""` | no | yes (switch) | x axis label. |
| `y` | string | `""` | no | yes (switch) | y axis label. |
| `xrange` | [number, number] or null | `null` | no | yes (numbers) | x axis range; null = extent of the data. |
| `yrange` | [number, number] or null | `null` | no | yes (numbers) | y axis range; null = extent of the data. |
| `xscale` | one of "linear", "log" | `"linear"` | no | no | x axis scale. |
| `yscale` | one of "linear", "log" | `"linear"` | no | no | y axis scale. |
| `cursor` | Cursor or null | `null` | no | no | Vertical marker bound to a param (two-way). |
| `legend` | boolean | `false` | no | yes (switch) | Show a legend. |
| `visible` | boolean | `true` | yes | yes (switch) | Drawn or not (a hidden element keeps its layout space). |
| `opacity` | number | `1.0` | yes | yes (number) | 0..1. |
| `at` | [x, y, w, h] or null | `null` | yes | yes (numbers) | [x, y, w, h] on the logical canvas: taken out of the layout and placed there; null = layout. |

#### `row` (Row)

Children side by side, left to right. Holds children.

| prop | type | default | dynamic | step | description |
|---|---|---|---|---|---|
| `gap` | number or null | `null` | no | yes (number) | Gap in logical px; null = theme gap. |
| `weights` | number[] or null | `null` | no | yes (numbers) | Relative sizes, one per child (per column for Grid); null = equal. |
| `align` | one of "start", "center", "end", "stretch" | `"stretch"` | no | no | Cross-axis alignment of children. |
| `visible` | boolean | `true` | yes | yes (switch) | Drawn or not (a hidden element keeps its layout space). |
| `opacity` | number | `1.0` | yes | yes (number) | 0..1. |
| `at` | [x, y, w, h] or null | `null` | yes | yes (numbers) | [x, y, w, h] on the logical canvas: taken out of the layout and placed there; null = layout. |

#### `column` (Column)

Children stacked top to bottom (see :class:`Row` for the parameters). Holds children.

| prop | type | default | dynamic | step | description |
|---|---|---|---|---|---|
| `gap` | number or null | `null` | no | yes (number) | Gap in logical px; null = theme gap. |
| `weights` | number[] or null | `null` | no | yes (numbers) | Relative sizes, one per child (per column for Grid); null = equal. |
| `align` | one of "start", "center", "end", "stretch" | `"stretch"` | no | no | Cross-axis alignment of children. |
| `visible` | boolean | `true` | yes | yes (switch) | Drawn or not (a hidden element keeps its layout space). |
| `opacity` | number | `1.0` | yes | yes (number) | 0..1. |
| `at` | [x, y, w, h] or null | `null` | yes | yes (numbers) | [x, y, w, h] on the logical canvas: taken out of the layout and placed there; null = layout. |

#### `grid` (Grid)

Children in a grid, row by row. Holds children.

| prop | type | default | dynamic | step | description |
|---|---|---|---|---|---|
| `columns` | integer | `2` | no | no | Number of columns. |
| `gap` | number or null | `null` | no | yes (number) | Gap in logical px; null = theme gap. |
| `weights` | number[] or null | `null` | no | yes (numbers) | Relative sizes, one per child (per column for Grid); null = equal. |
| `align` | one of "start", "center", "end", "stretch" | `"stretch"` | no | no | Cross-axis alignment of children. |
| `visible` | boolean | `true` | yes | yes (switch) | Drawn or not (a hidden element keeps its layout space). |
| `opacity` | number | `1.0` | yes | yes (number) | 0..1. |
| `at` | [x, y, w, h] or null | `null` | yes | yes (numbers) | [x, y, w, h] on the logical canvas: taken out of the layout and placed there; null = layout. |

#### `stack` (Stack)

Children overlaid in the same box, first child at the back. Holds children.

| prop | type | default | dynamic | step | description |
|---|---|---|---|---|---|
| `visible` | boolean | `true` | yes | yes (switch) | Drawn or not (a hidden element keeps its layout space). |
| `opacity` | number | `1.0` | yes | yes (number) | 0..1. |
| `at` | [x, y, w, h] or null | `null` | yes | yes (numbers) | [x, y, w, h] on the logical canvas: taken out of the layout and placed there; null = layout. |

#### `controls` (Controls)

Widgets for parameters: slider, toggle, select, and play/pause with a scrubber for Time.

| prop | type | default | dynamic | step | description |
|---|---|---|---|---|---|
| `params` | param name[] | required | no | no | Params shown, in order. |
| `direction` | one of "column", "row" | `"column"` | no | no | Stacked or side by side. |
| `visible` | boolean | `true` | yes | yes (switch) | Drawn or not (a hidden element keeps its layout space). |
| `opacity` | number | `1.0` | yes | yes (number) | 0..1. |
| `at` | [x, y, w, h] or null | `null` | yes | yes (numbers) | [x, y, w, h] on the logical canvas: taken out of the layout and placed there; null = layout. |

#### `connector` (Connector)

A line or arrow between two anchors on the same slide; drawn over the slide, takes no layout space.

| prop | type | default | dynamic | step | description |
|---|---|---|---|---|---|
| `source` | Anchor | required | no | no | Start anchor. |
| `target` | Anchor | required | no | no | End anchor. |
| `label` | string or null | `null` | no | no | Text at the middle. |
| `color` | colour '#rrggbb' or null | `null` | no | yes (color) | null = theme fg. |
| `width` | number or null | `null` | no | no | Logical px; null = theme line-width. |
| `dashed` | boolean | `false` | no | no | Dashed line. |
| `arrow` | one of "none", "start", "end", "both" | `"end"` | no | no | Arrow heads. |
| `visible` | boolean | `true` | yes | yes (switch) | Drawn or not (a hidden element keeps its layout space). |
| `opacity` | number | `1.0` | yes | yes (number) | 0..1. |
| `at` | [x, y, w, h] or null | `null` | yes | yes (numbers) | [x, y, w, h] on the logical canvas: taken out of the layout and placed there; null = layout. |

#### `custom` (Custom)

A user-supplied ES module that renders into a box.

| prop | type | default | dynamic | step | description |
|---|---|---|---|---|---|
| `source` | string | required | no | no | ES module source exporting render({model, el}). |
| `data` | object | `{}` | no | no | JSON data for the module. |
| `params` | param name[] | `[]` | no | no | Params the module may get and set. |
| `visible` | boolean | `true` | yes | yes (switch) | Drawn or not (a hidden element keeps its layout space). |
| `opacity` | number | `1.0` | yes | yes (number) | 0..1. |
| `at` | [x, y, w, h] or null | `null` | yes | yes (numbers) | [x, y, w, h] on the logical canvas: taken out of the layout and placed there; null = layout. |

#### `shape` (Shape)

A drawn shape: a box kind (rect, ellipse, brace) or a canvas kind (line, arrow, polygon, callout, highlight).

| prop | type | default | dynamic | step | description |
|---|---|---|---|---|---|
| `kind` | one of "rect", "ellipse", "brace", "line", "arrow", "polygon", "callout", "highlight" | required | no | no | What is drawn: rect, ellipse, brace, line, arrow, polygon, callout, highlight. |
| `points` | number[] or null | `null` | yes | yes (numbers) | Line, arrow, polygon: [x0, y0, x1, y1, ...] in canvas px (2 points or more, a polygon 3); else null. |
| `text` | string | `""` | yes | yes (switch) | Rect, ellipse, brace, callout: Markdown with inline math, centred in the box. |
| `size` | number or null | `null` | no | yes (number) | Font size of the text in logical px; null = theme font-size. |
| `color` | colour '#rrggbb' or null | `null` | no | yes (color) | Text colour; null = theme fg. |
| `fill` | colour '#rrggbb' or null | `null` | yes | yes (color) | Fill colour; null = no fill (rect, ellipse, polygon, callout, highlight). |
| `stroke` | colour '#rrggbb' or null | `null` | yes | yes (color) | Outline colour; null = theme fg (a highlight: theme accent). |
| `stroke_width` | number or null | `null` | yes | yes (number) | Outline width in logical px; null = theme line-width. |
| `dashed` | boolean | `false` | no | yes (switch) | Dashed outline. |
| `rotation` | number | `0.0` | yes | yes (number) | Degrees, clockwise, about the centre of the box (line, arrow, polygon: of the points' bounding box). |
| `progress` | number | `1.0` | yes | yes (number) | Fraction of the outline drawn, 0..1 (a callout: of its leader). |
| `radius` | number | `0.0` | no | yes (number) | Rect, callout, highlight: corner radius in logical px. |
| `head` | one of "end", "start", "both", "none" | `"none"` | no | yes (switch) | Line, arrow: arrow heads (an arrow defaults to end). |
| `direction` | one of "down", "up", "left", "right" | `"down"` | no | no | Brace: where its tip points. |
| `target` | Anchor or [number, number] or null | `null` | no | no | Callout: what its leader points at: an anchor or [x, y] in canvas px. |
| `around` | Anchor or null | `null` | no | no | Highlight: the anchor whose box it frames. |
| `pad` | number | `8.0` | no | yes (number) | Highlight: gap in logical px between the anchor's box and the frame. |
| `visible` | boolean | `true` | yes | yes (switch) | Drawn or not (a hidden element keeps its layout space). |
| `opacity` | number | `1.0` | yes | yes (number) | 0..1. |
| `at` | [x, y, w, h] or null | `null` | yes | yes (numbers) | [x, y, w, h] on the logical canvas: taken out of the layout and placed there; null = layout. |

<!-- END GENERATED: elements -->

### Element semantics not visible in the tables

- **text**: `format: "markdown"` is CommonMark (tables, code spans, emphasis, lists, links,
  headings; raw HTML is not rendered). Links keep their target only when it is `http(s):`,
  `mailto:`, relative or `#...`; any other link (`javascript:`, `data:`, ...) shows its text, any
  other image its alt text. Inline math: `$...$` is rendered inline and `$$...$$` as a display
  formula with KaTeX (the Markdown of `Text` and of speaker notes; not in code spans or blocks).
  An opening `$` is not followed by a space and a closing one is not preceded by a space nor
  followed by a digit, so "$5 and $10" stays text; `\$` writes a dollar. A formula KaTeX cannot
  parse is shown in place in theme `muted`. A resolved value that is not a string is shown as text:
  numbers with at most 4 significant digits and no trailing zeros, booleans as `true`/`false`.
- **svg**: on load every `id` inside the markup (and every reference to it: `url(#id)`,
  `href="#id"`) is prefixed with `sk-<element name>-` so two figures never clash; `show`, `hide`,
  `dim` use the original ids. `hide` wins over `show`; `dim` draws at theme `dim-opacity`. The
  markup is sanitised so a figure cannot run code, restyle the page or load anything: elements
  outside the SVG namespace, `script` and `foreignObject` (and `iframe`, `object`, `embed`) are
  removed; every `on*` attribute is removed; `href` / `xlink:href` survive only as a same-document
  `#id`, or a `data:image/` URI on `image` and `feImage`; `set` and `animate*` elements that target
  `href` or an `on*` attribute are removed; a `url(...)` in an attribute or style that is not `#id`
  or `data:image/` becomes `none`. Inner `<style>` sheets are scoped: their class names and ids are
  prefixed like ids (the `class` attributes too), every selector is scoped to the figure's root
  (which carries `data-sk-scope="sk-<name>-"`), and `@import` and `@font-face` are dropped.
  Anything removed is reported as a warning.
- **image / video**: `src` is a `data:` URI (Python embeds local files by default), an `http(s):`
  URL (needs a network at view time) or a path relative to the page. Video with `cues`: arriving
  seeks to `cues[cue]` and pauses; a step to a higher cue plays from the current time to that cue and
  pauses; a step to a lower cue seeks at once.
- **code**: `highlight` ranges are 1-based inclusive line numbers; when non-empty, the other lines
  are drawn at `dim-opacity`. Highlighting uses highlight.js with exactly the languages listed in
  `CODE_LANGUAGES`.
- **equation**: KaTeX. A term is `{{name}}` (renders `name` as LaTeX) or `{{name:latex}}` (renders
  the brace-balanced `latex`); a name is a letter followed by letters, digits or `_`. `{{` not
  followed by a valid name and `}}` or `:` is ordinary LaTeX: write `\frac{ {{w}} }{2}` with spaces.
  Each occurrence of a term becomes a span with class `sk-term-<name>`; `focus` dims everything but
  that term, `colors` colours terms. Python's reference parser is `stagekit.elements.equation_terms`.
- **table**: numbers that are not whole are shown with `digits` decimals when it is not null;
  whole numbers stay integers (JSON does not tell `2` from `2.0`, so a whole float is shown as an
  integer too); `highlight` rows get the accent background.
- **viewer**: section 7.
- **plot**: section 9.
- **controls**: one widget per param, in order: `slider` (range input with `step`), `toggle`
  (checkbox), `select` (dropdown), `time` (play/pause button and a scrubber over frames).
- **connector**: from `source` to `target` anchors on the same slide; `part` is a Code line number
  (as a string), an Svg inner id, an Equation term, or a Viewer object or body name; `point` a world
  point of a Viewer (projected every frame); `side` picks the attachment side of the box (`auto`:
  the side facing the other end).
- **shape**: see "Shapes" below.
- **custom**: `source` is an ES module (loaded from a Blob URL) exporting
  `render({model, el}) -> void | (() => void)`; `model.get(key)`, `model.set(key, value)` and
  `model.on(key, callback) -> unsubscribe` work on the listed `params` (through the param store) and
  on the keys of `data` (local). The module runs with full page access: it is the author's code.
  It should not set `visibility: visible` (leave it to inherit): the engine hides it on slides
  that are not shown anyway, and `check` reports it.

### Shapes

A `shape` has a `kind`. **Box kinds** (`rect`, `ellipse`, `brace`) fill their box like any element:
a layout slot (they have no size of their own, so they fill the cross axis of a row, column or
grid, like a viewer), or `at`. **Canvas kinds** (`line`, `arrow`, `polygon`, `callout`,
`highlight`) take no layout space: the node view places their wrapper over the whole canvas
(section 5) and they draw inside it in canvas coordinates, logical px from the top left corner of
the canvas, y down. Canvas shapes are drawn above the slide's laid-out content; among canvas shapes
and elements placed with `at`, a later one in document order is drawn on top; connectors are drawn
above all of them. Python: `Shape(kind, ...)` and the helpers `Box` (rect), `Ellipse`, `Brace`,
`Line`, `Arrow`, `Polygon`, `Callout`, `Highlight`.

Props that apply to each kind (`SHAPE_PROPS` in Python and `spec.ts`; `kind`, `visible` and
`opacity` apply to all):

<!-- BEGIN GENERATED: shapes -->

| kind | props that apply (besides `kind`, `visible`, `opacity`) |
|---|---|
| `rect` | `text`, `size`, `color`, `fill`, `stroke`, `stroke_width`, `dashed`, `rotation`, `progress`, `radius`, `at` |
| `ellipse` | `text`, `size`, `color`, `fill`, `stroke`, `stroke_width`, `dashed`, `rotation`, `progress`, `at` |
| `brace` | `text`, `size`, `color`, `stroke`, `stroke_width`, `dashed`, `rotation`, `progress`, `direction`, `at` |
| `line` | `points`, `stroke`, `stroke_width`, `dashed`, `rotation`, `progress`, `head` |
| `arrow` | `points`, `stroke`, `stroke_width`, `dashed`, `rotation`, `progress`, `head` |
| `polygon` | `points`, `fill`, `stroke`, `stroke_width`, `dashed`, `rotation`, `progress` |
| `callout` | `text`, `size`, `color`, `fill`, `stroke`, `stroke_width`, `dashed`, `progress`, `radius`, `target`, `at` |
| `highlight` | `fill`, `stroke`, `stroke_width`, `dashed`, `progress`, `radius`, `around`, `pad` |

<!-- END GENERATED: shapes -->

A prop that does not apply to a kind keeps its default: Python refuses another value (and a step
on it), `validate_document` reports one. Required by kind: `points` for `line` and `arrow` (2 points
or more) and `polygon` (3 or more); `at` and `target` for `callout`; `around` for `highlight`.

Drawing (SVG; every colour, width and size comes from the props or the theme):

- **Outline**: colour `stroke` (null = theme `fg`; a highlight: theme `accent`), width
  `stroke_width` (null = theme `line-width`), round caps and joins; `dashed`: dashes `3 w` on and
  `2.5 w` off (`w` = the width), as connectors. **Fill**: `fill`, null = none. `opacity` applies
  to the whole shape.
- **rect**: the box, corners rounded by `radius` (at most half the shorter side). **ellipse**:
  the ellipse inscribed in the box. **brace**: a curly brace drawn in a band of the box, its two
  ends on the band's edge opposite to `direction` and its tip at the middle of the band's edge
  towards `direction` (`down`: ends on the top edge, tip at the middle of the bottom edge). Without
  text the band is the whole box. With text the band runs along the box's edge opposite to
  `direction` and is as deep as the text's font size (at most the whole box), and the text is
  centred in the rest of the box, beyond the tip.
- **Text** (rect, ellipse, brace, callout): Markdown with inline math (the renderer of `text`
  elements), centred horizontally and vertically in the box inset by `SHAPE_TEXT_INSET` (0.3)
  times the font size on every side (an ellipse: in the rectangle `w / sqrt(2)` by
  `h / sqrt(2)` centred in it), font size `size` (null = theme `font-size`), colour `color`
  (null = theme `fg`); text that does not fit is clipped.
- **line**, **arrow**: the polyline through `points` (`[x0, y0, x1, y1, ...]`); **polygon**: the
  closed polygon. Heads (`head`, line and arrow): filled triangles of length `L = max(10, 4.5 w)`
  and half-width `0.45 L` at the ends named, pointing along the first or last segment, the line
  shortened by `0.8 L` under each head (as connectors).
- **callout**: a box at `at` (rounded by `radius`, filled, outlined) with its text, and a leader:
  a straight segment, no head, from the midpoint of the side of the box that faces the target
  point (`facingSide` of the box centre and the target point) to the target point. The target
  point is `target` itself when it is `[x, y]`; for an anchor it is found as a connector end
  (section 6, connector; side `auto`: the centre of the part, then the side facing the box): for a
  whole element, on its content when its provider answers (a text's lines, an svg's drawing), else
  on its box.
- **highlight**: the box of the anchor `around` grown by `pad` on every side, as a rectangle
  rounded by `radius`. The box of an anchor is, first, the box the element provides for the part
  (`providePartBox`, section 13): a viewer gives a **label** its text box as drawn, and an
  **object** or a **body** (or a part of a body) the box of its bounding box, posed, projected on
  the screen with the current camera and cut to the viewer box (0.2.0). Otherwise it is the box a
  connector attaches to: the anchor provider is asked with sides `left`, `top`, `right`, `bottom`
  (points `l`, `t`, `r`, `b`) for the anchor's `part` or `point`, or for the whole element when it
  has neither (a provider answers for the whole element with its content: a `text` the box of its
  text lines, an `svg` its drawing; section 13, "Anchors"), and the box is
  `[l.x, t.y, r.x - l.x, b.y - t.y]` (a 3D point gives a zero-size box: the frame is `2 pad`
  square). When the provider answers null (no provider, a part that is not drawn, a text with no
  text), the element's box (`box()`, else its wrapper's). So a highlight around a text in a column
  frames its words, not its layout cell. A highlight re-measures after every render that bumps its
  slide's `layoutTick` (section 13), so it follows its anchor through layout changes, steps,
  effects, morphs and camera moves.
- **A hidden anchor** (0.2.0): while the element of a highlight's `around`, or of a callout's
  `target` anchor, is hidden (by presence or by `visible: false`, on itself or on a container
  holding it), the highlight draws no frame and the callout no leader (its box and text stay).
  An `exit` hides its element at the end of the step: during the exit the frame follows what the
  element shows.
- **rotation**: degrees, clockwise on screen, about the centre of the box (box kinds) or of the
  bounding box of the points (line, arrow, polygon); outline, fill and text rotate together.
  Callouts and highlights do not rotate (the prop does not apply).
- **progress** `p` in `[0, 1]`: only the first fraction `p` of the outline's length is drawn; fill
  and text are drawn whatever `p`. The outline starts and runs: rect and highlight from the top
  left corner, clockwise on screen; ellipse from its top point, clockwise; brace from its left end
  to its right end (`direction` down or up) or from its top end to its bottom end (left or right);
  line and arrow from the first point; polygon from the first point round and back to it; a
  callout draws its box in full and its leader from the box towards the target. Heads sit at the
  ends of the drawn part (none at `p = 0`).
- **Dynamic values**: `points` resolves to a number list or an `NDArray` of shape `[2P]` (Python
  writes a points track as float32 `[S, 2P]`); colours to `#rrggbb[aa]`; the others to numbers.
- **Box** (`provideBox`, used by morphs and effects): box kinds their box; line, arrow, polygon
  the bounding box of their points; a callout its text box; a highlight provides none (its box is
  its wrapper's, the whole canvas), so a morph never moves it (it follows its anchor by itself)
  and its effects take the canvas as `B`.
- **Morph**: shapes pair by name like any element: box and opacity (section 5); their props do not
  tween across slides.
- **Anchors**: a shape answers anchor requests with its box (no parts).

## 7. Viewer and scene objects

**Coordinates.** World coordinates, z up (COMPAS). Lengths in the scene are world units; sizes of
points, line widths, arrow shafts and heads, label sizes and offsets are logical canvas px (they
scale with the slide, not with the zoom).

**Camera.** `{"target": [x, y, z] | null, "zoom": z > 0, "azimuth": deg, "elevation": deg}`. The
camera looks at `target` (null = centre of the scene bounds) from direction
`d = (cos(el) cos(az), cos(el) sin(az), sin(el))`; screen-up is
`(-sin(el) cos(az), -sin(el) sin(az), cos(el))`, which is +z for `el = 0` and stays defined at
`el = +-90` (the top view `(-90, 90)` shows +x right, +y up). The scene bounds are the axis-aligned
box of every object, computed once (animation does not change it), `R` is half its diagonal (it
sets the depth range only).

**Framing on position 0** (0.2.0). The scene bounds are measured on the geometry of **position 0 of
the viewer's slide** (its initial state: the slide's `params` entries and the document values of
the params its steps set, `slideState(doc, slide, 0).params`), whatever position the page arrives
at: a shot, a print page, a presenter picture, a capture `goto`, a reload or a hash at a later
position frames the scene exactly as the deck reached by clicking from position 0 does. When the
param values the viewer is mounted with differ from those, its objects are read at the initial
values in scratch scene objects (`viewer/frame.ts`: `boundsAt`; nothing is drawn and no param is
set) and the bounds come from them; when they hold no geometry there, from the objects as they are.
Params the slide does not set keep their current values; a `$live` value is the latest one received
(the client does not know a live value at other param values). (In 0.1 the bounds were those of
the first drawing, so a page that arrived at a later position with the params already set, a print
page for one, framed that position's geometry.)

**Fit.** `zoom` is a multiplier on the fit of the view. The fit is computed for the current view
direction and the viewer's box: the scene's bounding box (its 8 corners), projected on the view
plane and centred on the viewport, fits it with a margin of 8 % (`FIT_MARGIN`: the box spans
`1 / 1.08` of the viewport along its tighter side), and so does the text box of every visible label
around its projected anchor (labels are logical px, so the fit leaves them room). Orthographic: the
view's half-height at zoom 1 is that fit (`h / 2 / s`, with `s` the largest px per world unit that
fits), and `zoom` divides it. Perspective: vertical field of view 30 degrees; the eye is placed at
the smallest distance from the box centre at which every projected corner fits (then moved back in
proportion when labels need more room), divided by `zoom`. The target only translates the view: a
target away from the centre does not change the scale. While a step or a morph tweens the camera,
the fit tweens geometrically from the fit on screen to the fit of the new camera (a morph starts
from the old viewer's fit); after the user orbits, pans or zooms, the fit stays as it was until the
deck sets the camera again. Named views (`spec.ts` `VIEWS`, Python `stagekit.VIEWS`):

| view | azimuth | elevation |
|---|---|---|
| `iso` | -45 | 35.264 |
| `front` | -90 | 0 |
| `back` | 90 | 0 |
| `left` | 180 | 0 |
| `right` | 0 | 0 |
| `top` | -90 | 90 |

`orbit: true` enables orbit (drag), pan (shift-drag or right-drag) and zoom (wheel); user changes
are view state, not step state.

**Drawing.** Meshes are flat shaded in `color` (null = theme `viewer-face`); `edges` are drawn as
constant-width lines (theme `viewer-edge-width`, `edge_color` or theme `viewer-edge`) with a small
depth offset; `mesh_edges` at half that width; `hidden_edges: true` draws the `edges` again with an
inverted depth test, dashed, in theme `viewer-hidden-edge`. Dashes (dashed lines, hidden edges)
are 6 logical px on and 4 off, measured on screen. A `styles` colour recolours a mesh drawn in its
`color`, but not one coloured by `scalars` or `colors` (opacity and visibility still apply). A
label whose `align` is not `center` keeps a gap of 0.3 x its size between the anchor and the text.
A label whose anchor projects outside the viewer box is hidden; when the anchor is inside, the text
box is moved just enough to stay inside the viewer box (it is never clipped at the edge).
The canvas sizes itself from the scale of the logical canvas (`canvasScale`, section 13) times the
device pixel ratio, not from its own box, so transforms put on it during transitions do not change
its resolution. Triangulation diagonals are never drawn because
only `edges` / `mesh_edges` are. Labels are HTML over the canvas, positioned by projecting their
anchor every rendered frame. The canvas renders on demand. `styles` override `color`, `opacity`,
`visible` of objects and bodies by name.

**Objects.** `objects` is a list whose items are scene objects or dynamic values; a dynamic item
resolves to a **list** of scene objects (flattened in place). Objects with the same name and kind
across updates are updated in place (buffers re-uploaded only when their id changes).

<!-- BEGIN GENERATED: scene -->

Common to every scene object:

| field | type | default | description |
|---|---|---|---|
| `kind` | the kind | required | |
| `name` | name | required | Unique within the Viewer; anchor and morph pairing key. |
| `visible` | boolean | `true` | Drawn or not. |
| `opacity` | number | `1.0` | 0..1. |
| `color` | colour '#rrggbb' or null | `null` | Main colour; null = theme (viewer-face for meshes, fg otherwise). |

#### `mesh`

| field | type | default | description |
|---|---|---|---|
| `positions` | dynamic value ($ref, $param, $track, $live) | required | float32 [V, 3] vertex positions; a track [S, V, 3] deforms. |
| `triangles` | dynamic value ($ref, $param, $track, $live) | required | uint32 [T, 3] triangle vertex indices (n-gons triangulated in Python). |
| `triangle_faces` | dynamic value ($ref, $param, $track, $live) or null | `null` | uint32 [T] polygon index of each triangle (needed for per-face data). |
| `edges` | dynamic value ($ref, $param, $track, $live) or null | `null` | uint32 [E, 2] visible edges (boundary + crease), never diagonals. |
| `mesh_edges` | dynamic value ($ref, $param, $track, $live) or null | `null` | uint32 [M, 2] all polygon edges, drawn thin. |
| `edge_color` | colour '#rrggbb' or null | `null` | null = theme viewer-edge. |
| `colors` | ColorField or null | `null` | Per-vertex or per-face colours. |
| `scalars` | Scalars or null | `null` | Per-vertex or per-face scalar field with a colormap. |

#### `lines`

| field | type | default | description |
|---|---|---|---|
| `positions` | dynamic value ($ref, $param, $track, $live) | required | float32 [P, 3] points. |
| `segments` | dynamic value ($ref, $param, $track, $live) | required | uint32 [E, 2] index pairs into positions (polylines as consecutive pairs). |
| `width` | number | `1.5` | Logical px (scales with the slide). |
| `dashed` | boolean | `false` | Dashed lines. |

#### `points`

| field | type | default | description |
|---|---|---|---|
| `positions` | dynamic value ($ref, $param, $track, $live) | required | float32 [P, 3]. |
| `size` | number | `6.0` | Diameter in logical px. |
| `colors` | dynamic value ($ref, $param, $track, $live) or null | `null` | uint8 [P, 3] per-point colours. |

#### `arrows`

| field | type | default | description |
|---|---|---|---|
| `origins` | dynamic value ($ref, $param, $track, $live) | required | float32 [A, 3] tails. |
| `vectors` | dynamic value ($ref, $param, $track, $live) | required | float32 [A, 3] tail-to-tip vectors (before scale). |
| `scale` | number | `1.0` | Vectors are drawn multiplied by this. |
| `width` | number | `2.0` | Shaft width in logical px. |
| `head_size` | number | `12.0` | Head length in logical px. |

#### `label`

| field | type | default | description |
|---|---|---|---|
| `position` | [x, y, z] or dynamic value ($ref, $param, $track, $live) | required | 3D anchor (world coordinates). |
| `text` | string | required | Plain text (rendered as HTML text, not Markdown). |
| `size` | number or null | `null` | Logical px; null = 0.6 x theme font-size. |
| `align` | one of "center", "left", "right", "above", "below" | `"center"` | Placement relative to the projected anchor. |
| `offset` | [number, number] | `[0.0, 0.0]` | Offset [dx, dy] in logical px, y down. |

#### `bodies`

| field | type | default | description |
|---|---|---|---|
| `bodies` | Body[] | required | N rigid bodies, each drawn with its pose. |
| `poses` | dynamic value ($ref, $param, $track, $live) or null | `null` | float32 [N, 4, 4] row-major rest-to-world matrices, or a track [S, N, 4, 4]; null = identity. |

<!-- END GENERATED: scene -->

Mesh data: `triangles` index `positions`; `triangle_faces[t]` is the polygon of triangle `t` (needed
when `colors.on` or `scalars.on` is `"face"`, which then index polygons); `colors.values` are sRGB
`uint8` triples; `scalars.values` are mapped linearly from `range` onto the colormap (clamped).
A deforming mesh has `positions` as a `$track` with float32 values `[S, V, 3]` (fixed topology);
changing topology swaps whole objects (a `$track` with `interp: "step"` over lists of objects, as a
dynamic item of `objects`).

**Rigid bodies.** A `bodies` object holds `N` bodies, each a name and its objects in **rest
coordinates**, sent once, and `poses`: float32 `[N, 4, 4]`, or a `$track` with float32 values
`[S, N, 4, 4]` (usually over a `time` param, `interp: "screw"`), or null (identity). Pose `P` maps
rest to world: `x_world = P @ [x_rest, 1]`. Container `visible` and `opacity` apply to every body;
container `color` is used by parts whose own `color` is null.

**Matrix order.** Every 4x4 matrix on the wire is **row-major**, as in numpy and COMPAS: element
`(i, j)` (row `i`, column `j`) of body `n` in sample `s` is at flat index
`((s * N + n) * 4 + i) * 4 + j`; the translation is `(P[0][3], P[1][3], P[2][3])` and the last row
is `0 0 0 1`. three.js stores `Matrix4.elements` column-major: the conversion happens in the
browser, in `src/viewer` (WP4), when a pose is applied to an `Object3D`
(`matrix.set(...16 row-major values)` or `fromArray(values).transpose()`). Screw interpolation and
every other pose computation in TypeScript works on row-major arrays.

**Screw interpolation** of poses `A` to `B` at `u`: the relative motion `M = B A^-1` is a rotation by
angle `theta` about an axis through a point plus a translation `d` along it; the result is
`M(u) A` where `M(u)` rotates by `u theta` about the same axis and translates by `u d`. When
`theta < 1e-9` it is the linear interpolation of the translation with `A`'s rotation. A block
rocking about an edge keeps that edge still. Python: `stagekit.scene.poses.screw_interpolate`
(WP2); TypeScript: the `screw` interpolator registered by WP4. Python's `Viewer(scale=k)`
magnifies the screw of each pose from the rest pose by `k`; the document carries magnified poses.
The exact steps (rigid inverse `[R^T, -R^T t]`; axis and angle from the unit quaternion of `R` by
Shepperd's method, the largest of `trace, R00, R11, R22` picking the branch, first on ties, sign
flipped so `w >= 0`; Rodrigues' formula; a translation formula that does not cancel for small
angles) are in the docstring of `stagekit/scene/poses.py`. `tests/fixtures/frames/screw_cases.json`
holds 22 cases (`A`, `B`, `u`, `expected`, row-major, flattened) for checking the TypeScript port.

**Colormaps** (`spec.ts` `COLORMAPS`): 9 stops evenly spaced on `[0, 1]`, interpolated linearly in
sRGB between stops. `sequential` is viridis; `diverging` is Moreland's cool-warm with a neutral
grey centre.

## 8. Theme

The document carries every token. The runtime sets `--sk-<token>` on the deck root: `length`
tokens as `<n>px`, `duration` tokens as `<n>s`, `number` tokens unitless, `color` and `font` as
given. Element `null` sizes and colours mean "the theme token". The presenter tools (section 10)
draw with `pointer-color`, `pointer-size`, `pen-color` and `pen-width` (added in 0.2).

<!-- BEGIN GENERATED: theme -->

| token | kind | light | dark | description |
|---|---|---|---|---|
| `font-body` | font | `system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif` | `system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif` | Font stack for text, titles, tables, labels, plots. |
| `font-mono` | font | `ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace` | `ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace` | Font stack for code. |
| `font-size` | length | `32` | `32` | Body text size (Text.size = null). |
| `title-size` | length | `52` | `52` | Slide title size. |
| `code-size` | length | `24` | `24` | Code text size (Code.size = null). |
| `line-height` | number | `1.35` | `1.35` | Line height of text. |
| `fg` | color | `#111111` | `#ededed` | Text and line colour. |
| `bg` | color | `#ffffff` | `#121212` | Slide background. |
| `muted` | color | `#6b6b6b` | `#a0a0a0` | Secondary text (captions, axis ticks, slide number). |
| `accent` | color | `#1f62c4` | `#6ea8ff` | The one accent colour (links, focus rings, code highlight bar, highlighted table rows, controls). |
| `cursor` | color | `#111111` | `#ededed` | Plot cursor line and dot; follows fg unless set, so it differs from every series colour. |
| `surface` | color | `#f4f4f4` | `#1e1e1e` | Background of code blocks, tables and control panels. |
| `border` | color | `#d4d4d4` | `#3a3a3a` | Thin rules and panel borders. |
| `dim-opacity` | number | `0.25` | `0.25` | Opacity of dimmed things (code lines, equation terms, Svg dim ids). |
| `padding` | length | `64` | `64` | Slide padding. |
| `gap` | length | `24` | `24` | Default layout gap. |
| `radius` | length | `4` | `4` | Corner radius of panels. |
| `line-width` | length | `2` | `2` | Default stroke width of plot series and connectors. |
| `transition-duration` | duration | `0.4` | `0.4` | Duration of fade and slide transitions. |
| `morph-duration` | duration | `0.8` | `0.8` | Duration of morph transitions. |
| `viewer-bg` | color | `#ffffff` | `#121212` | 3D viewer background. |
| `viewer-face` | color | `#ececec` | `#2a2a2a` | Default face colour of meshes. |
| `viewer-edge` | color | `#111111` | `#ededed` | Visible edge colour. |
| `viewer-hidden-edge` | color | `#9a9a9a` | `#777777` | Hidden (dashed) edge colour. |
| `viewer-edge-width` | length | `1.5` | `1.5` | Visible edge width. |
| `series-1` | color | `#0072b2` | `#56b4e9` | Plot series colour 1 (series without a colour cycle through series-1..6). |
| `series-2` | color | `#d55e00` | `#e69f00` | Plot series colour 2. |
| `series-3` | color | `#009e73` | `#009e73` | Plot series colour 3. |
| `series-4` | color | `#cc79a7` | `#cc79a7` | Plot series colour 4. |
| `series-5` | color | `#e69f00` | `#f0e442` | Plot series colour 5. |
| `series-6` | color | `#56b4e9` | `#d55e00` | Plot series colour 6. |
| `pointer-color` | color | `#e0241b` | `#e0241b` | Laser pointer dot (presenter tool, key l). |
| `pointer-size` | length | `16` | `16` | Laser pointer dot diameter. |
| `pen-color` | color | `#e0241b` | `#e0241b` | Pen strokes (presenter tool, key p). |
| `pen-width` | length | `4` | `4` | Pen stroke width. |

<!-- END GENERATED: theme -->

## 9. Plot

`series` items are series objects or dynamic values resolving to **lists** of series. Data `x`,
`y`, `y2` are float32 `[n]` buffers (Python always writes buffers), number lists, or `$track`s with
values `[S, n]` (curves that change with a param). `area` fills between `y` and 0, `band` between
`y` and `y2`. A null `color` takes theme `series-k` where `k` is the series' index in the plot
(1-based, cycling through 1..6). Axis ranges null = the extent of all data, every track sample
included (so axes do not jump during an animation), padded by 5 %, computed once per data change.
SVG drawn in layers: axes and static series once, then only what changes.

The `cursor` draws a vertical line at `x` = the param value (when `cursor.x` is null) or the value of
the `cursor.x` track at the param (for example displacement as a function of increment).
Dragging the line sets the param: directly, or to the coordinate `at[i]` of the sample `i` whose
`x` value is nearest to the pointer. With `cursor.series`, a dot marks that series at the cursor.
The line, its focus halo and the dot are drawn in theme `cursor` (the foreground colour unless
set), so the cursor is never mistaken for a series. `cursor.series` may name a series produced by
a `$live` item (its name is known once the value is there: the runtime warns, with the names it
has, when it is still missing after every live value arrived; a baked document is validated like
a literal one). Unnamed series are `series-<n>`; inside the result of item `i` of `series` that is
dynamic, `d<i>-series-<n>` (as a viewer names the objects of a dynamic item).

A `$track` item whose samples are `$track`s (a value baked over two params, section 2) is read
with the outer param choosing the sample and the inner one interpolating it; both params redraw
the plot. A plot does no work until its slide is entered (a neighbour slide mounted for a
transition does not redraw on every tick of a played param).

Details decided by WP5 (`frontend/src/plot`): the y extent of an `area` includes its baseline 0; a
`log` axis takes the extent of the positive values (others are not drawn) and pads by 5 % of its
span in decades; a dynamic `$track` item (a baked list of series) contributes every sample to the
extent. The cursor dot sits on the series point interpolated like the `cursor.x` track when the
series has one point per track sample (exact on curves that turn back), otherwise at y(x) on the
first segment spanning x; it is hidden when no segment does. Pressing on the plot area or the line
drags; a drag does not take keyboard focus (Tab does), so arrow keys keep navigating the deck after
a drag; left/right arrows (shift: x10) and Home/End step the param when the cursor has focus.
Shot mode draws the plot cursor ("no cursor" in section 10 is the mouse pointer).

<!-- BEGIN GENERATED: series -->

| field | type | default | description |
|---|---|---|---|
| `kind` | one of "line", "scatter", "area", "band" | `"line"` | line, scatter, area (to y = 0) or band (y to y2). |
| `name` | name | required | Unique in the plot. |
| `x` | number[] or dynamic value ($ref, $param, $track, $live) | required | x data: float32 [n] buffer, a list or a track [S, n]. |
| `y` | number[] or dynamic value ($ref, $param, $track, $live) | required | y data, same length as x. |
| `y2` | number[] or null or dynamic value ($ref, $param, $track, $live) | `null` | Second y of a band; null otherwise. |
| `label` | string or null | `null` | Legend text; null = not in the legend. |
| `color` | colour '#rrggbb' or null | `null` | null = theme series-k (k = index in the plot, cycling 1..6). |
| `width` | number or null | `null` | Stroke width in logical px; null = theme line-width. |
| `dashed` | boolean | `false` | Dashed stroke. |
| `size` | number or null | `null` | Marker diameter in logical px (scatter); null = 6. |

<!-- END GENERATED: series -->

## 10. Page, URL, shot mode

**Static page.** One HTML file: the runtime CSS in a `<style>`, the document in
`<script type="application/json" id="stagekit-document">...</script>` (the JSON with every `</`
written as `<\/`), then the runtime JS in a classic `<script>` (an IIFE that defines
`window.stagekit` = `{boot, readEmbeddedDocument, registerElement, getElement, registeredTypes,
registerInterpolator, DOCUMENT_VERSION, version}`). It boots by itself when the DOM is ready unless
`window.__stagekit_manual = true` was set before it (then call `stagekit.boot({document})`). The
runtime mounts into `<div id="stagekit-app">` if present, else appends one to `<body>`. Nothing is
loaded from the network. `<!--` inside the document is written `<\u0021--` as well (still valid
JSON). Local images and videos are embedded as `data:` URIs (WP6, `Deck.save`).

**Folder export** (`save(path, single_file=False)`, CLI `build --folder`): `index.html` embeds the
document (so it is still a static page) with every buffer as `"url": "buffers/<id>.bin"` and links
`runtime/index.css` and `runtime/index.js`; local images and videos are copied to
`media/<hash>-<name>`. Browsers refuse `fetch` from `file://`, so a folder is opened through an
HTTP server.

**Live page.** Served by `python -m stagekit serve` (WP6) at `/`: links `/runtime/index.css` and
`/runtime/index.js` and has **no** `stagekit-document` element. The runtime then fetches
`GET /document` (the same JSON, with `$live` values unbaked; buffers up to 64 KiB inline as
`data`, larger ones as `"url": "buffers/<id>.bin"`, served at `/buffers/<id>.bin`) and opens the
WebSocket `/ws` (section 12). The presence of `#stagekit-document` is how the runtime tells static
from live.

**URL hash** `#/<slide>/<step>`: `<slide>` is the 1-based slide index (a slide name is accepted
too); `<step>` is the position on the slide, `0..N`: the number of stops completed (section 5;
the number of steps applied when every step is a click step). Missing parts mean 1 and 0; a
position above `N` means `N`. The runtime updates the hash (with `history.replaceState`) on every
navigation; reloading keeps the position (it is arrived at: nothing plays, except at slide 1,
position 0, which is entered: its stop 0 plays, section 5), with the params a talk from the start
has there (section 5, "Opening at a position").

**Query flags.** `?shot=1` is the headless mode used by `check`, `shot` and `sheet`:

- no transitions, no tweens, no effects, no autoplay, no `advance`, no cursor, no navigation
  chrome, no presenter tools; the slide and the position come from the hash and are set at once
  (the state at that position, presence included);
- when everything on the slide is drawn (fonts loaded, KaTeX and highlight done, images decoded,
  videos seeked, every viewer and plot rendered at least once), the runtime writes the report and
  then sets `window.__stagekit_ready = true`; a live page first waits for the answer to its first
  params message (an update, or an `error` for seq 0), at most 15 s (`LIVE_ANSWER_TIMEOUT`), after
  which it reports an error and goes on; live `error` messages are reported as errors;
- the report is JSON in `<script type="application/json" id="stagekit-report">` (created by the
  runtime, appended to `<body>`):

```jsonc
{
  "stagekit": 1,
  "slide": 3,                   // 1-based index shown
  "step": 1,                    // the position: stops completed (0..N)
  "ready_ms": 412.5,            // from runtime start to ready
  "frame_ms": 3.1,              // median of 20 forced redraws of the slide's viewers and plots; null if none
  "overflow": [                 // content larger than its box, a box of no area, a box outside the canvas
    {"element": "eq", "kind": "overflow-x" | "overflow-y" | "zero-size" | "outside-canvas",
     "box": [x, y, w, h], "content": [w, h]}        // logical px
  ],
  "errors": [                   // console.error/console.warn calls, uncaught exceptions, runtime problems
    {"level": "error" | "warn", "message": "..."}
  ]
}
```

Report details: the title bar is checked for overflow like an element and reported as element
`"__title"` (not a valid element name, so it cannot clash); elements with `visibility: hidden` are
not checked. A `callout` is checked like a text element in its own box (`at`): its text
(`.sk-shape-body`, measured by what it draws) against `at`, `zero-size` and `outside-canvas` on
`at` (its wrapper covers the whole canvas, so the wrapper says nothing); the other canvas shapes
(line, arrow, polygon, highlight) are not checked. `text`, `code`, `table` and `equation` are measured by what they draw: the boxes of
their descendants and the line boxes of their text, clipped content included (a code line wider
than its box), with inline text measured inside the lines of its block (the font box of a heading
at a small line-height is not content); KaTeX by its `.base` boxes (TeX's height and depth, not the
glyph spans that reach beyond them). Content may overflow on any side. Other elements are measured
by their scroll sizes. A box narrower or lower than 0.5 logical px is `zero-size`
(`content` is then its scroll size). Messages of the runtime itself read `"<element>: <message>"`.
The report also has an error for every slide with elements that set `visibility: visible`
explicitly and so would draw through a hidden slide (section 5): measured on each mounted slide
that is not shown, with the guard lifted for the measurement, and on the current slide as if it
were hidden (shot mode mounts the current slide only). Before the report, every
`viewer` and `plot` is drawn once through its `redraw` (section 13), then 20 more times to measure
`frame_ms` (null when no viewer or plot provides one). Under headless Chrome's
`--virtual-time-budget`, `requestAnimationFrame` never fires and `performance.now()` stands still
during synchronous work, so the tools wait for `__stagekit_ready` in real time instead (and an
element that drew only from animation frames would be blank).

Other flags:

- `?notes=1`: the same page renders the **presenter view** ("Presenter view" below). With
  `?shot=1` as well (`shot --presenter`, 0.2.0) it sets `window.__stagekit_ready = true` once both
  of its pictures report they are fully drawn at the positions they show; it writes no report.
- `?print=1`: one page per slide position (`p = 0..N` for every slide), each with its own param
  store set to the state at that position (presence included; nothing plays),
  `@page { size: <w>px <h>px; margin: 0 }`; the pages are scaled to the window on screen and
  printed at 1:1. `window.__stagekit_ready` is set once they are mounted.
- `?capture=1`: the capture clock ("Capture clock" below).
- `?picture=1`: picture mode, a picture of the presenter view ("Picture mode" below).

The runtime ignores query parameters it does not know: the headless tools add `_sk=<token>` so that
every shot is a full page load (`location.search` then tells the new page from the previous one).

**Navigation** (`mode: "deck"`): right, down, page down, space = next; left, up, page up,
shift+space = previous; Home / End = first / last state; `f` full screen; Escape or `o` overview
(arrows move, Enter jumps, Escape closes); `n` opens the presenter view (the `?notes=1` window).
Next and previous move by one position (one stop), across slides as section 5 says (with `loop`
they wrap). Keys typed in inputs, selects and sliders are left to them. A click or tap in the
outer 15 % of the window is previous / next; a horizontal swipe on touch is next / previous; both
ignore presses that start on interactive elements (viewer, plot, controls, custom, video, inputs,
buttons, links), and neither navigates while a presenter tool (laser, pen) is on. `mode: "app"`
has no navigation (only `f`), no presenter tools and no `advance`.

**Presenter tools** (WP13; the deck window in `mode: "deck"`; never in shot, print or capture
mode):

| key | tool |
|---|---|
| `l` | laser pointer on / off: a dot of diameter `pointer-size` in `pointer-color` (theme tokens) at the pointer while it is over the canvas, the mouse cursor hidden there |
| `p` | pen on / off: pressing and dragging (mouse button, pen or touch) on the canvas draws a stroke on the current slide |
| `e` | removes the current slide's last stroke |
| `c` | clears the current slide's strokes |
| `b` | black screen on / off (while white: switches to black) |
| `w` | white screen on / off (while black: switches to white) |
| Escape | leaves the active tool (laser or pen) and the blank screen, both with one press (a tool and a blank screen on together are both left); with neither on it opens the overview as before |

`l` and `p` exclude each other (one tool at a time). Strokes belong to a slide (by index), live in
memory (a reload clears them), are lists of points in canvas px, and are drawn above everything on
the slide (connectors included) with width `pen-width` and colour `pen-color`, round caps and
joins, in the deck window and on the current-state picture of the presenter view; they reappear
when the deck comes back to their slide. The blank screen covers the whole window in `#000000`
(black) or `#ffffff` (white), above everything; navigation keys still work underneath and the
screen stays blank until `b`, `w` or Escape. The same keys work in the presenter view and act on
the deck through the channel below; there, pointing and drawing happen on the current-state
picture.

**Presenter view** (`?notes=1`, WP13): a live picture of the deck's current state and one of the
next state (the next position on the slide, else position 0 of the next slide, else "End of the
deck"), the slide's notes (Markdown), the slide counter (`<slide> / <slides>`) and the stop counter
(`<position> / <N>`), the elapsed time with pause and reset, the clock, the time spent on the
current slide against its `time`, and how far ahead or behind the talk is. It starts at the
position of its own hash (and goes to the hash's position when the hash changes), then follows
the deck's `position` messages. The pictures are the presenter view's own: each is an `<iframe>` of the same page in **picture mode** (`?picture=1`,
below), so the deck window does no work for them. Params moved by hand in the deck are not
mirrored. Ahead or behind is shown when at least
one slide has a `time`: `elapsed - (sum of planned(i) over the slides before the current one +
min(time on the current slide, planned(current)))`, with `planned(i)` = slide `i`'s `time` or 0;
positive = behind by that much, negative = ahead.

**Picture mode** (`?picture=1`, the presenter view's pictures): the page boots as a deck in shot
mode's way (no transitions, tweens, effects or `advance`, no cursor, navigation chrome, keys or
presenter tools) but writes no report and sets no `__stagekit_ready`; it shows the position of its
hash, then goes to every position its parent window posts, `{stagekit: "picture", slide, step}`
(`slide` 0-based, `step` a position; opened as a page opens it: nothing plays, the params carried
from the slides before, section 5), and to the hash when it changes. Each time it is fully drawn
(the conditions of shot mode) at a position it posts `{stagekit: "picture", ready: true, slide,
step}` to its parent; the presenter view posts positions to a picture only after its first
`ready`, and again whenever a `ready` names another position than the one it wants (a live
picture that reloaded starts from its URL). `?shot=1`, `?notes=1` and `?print=1` win over `?picture=1`. On a live
page a picture is a live client of its own (it sends params messages and reloads itself on
`reload`).

**Live pages** (0.2.0): on a page served live, the presenter view opens the WebSocket `/ws` too but
only listens (section 12: it sends no params message, so the server computes nothing for it). On
`reload` it fetches `/document` again and shows the new document (notes, titles, slide and stop
counts, plans) at the position it was at, keeping its elapsed time (paused or not), the time per
slide and a rehearsal in progress (whose timings are then given for the new document's slides); it
says `hello` again, so the deck (which reloads too) answers with its state.

**Notes channel.** The deck and the presenter view talk through
`BroadcastChannel("stagekit:<location.pathname>:<document title>")` and, when one window opened the
other, `postMessage`. Window messages (0.2.0) are taken only from the peer window (the window this
page opened with `n`, or the window that opened it) and only when `event.origin` is the page's own
`location.origin`; a file:// page has an opaque origin (Chrome: `"file://"` in `location.origin`,
`"null"` in `event.origin`; other browsers `"null"` in both), so there either is taken and the
source window is the check. Messages are posted with the page's own origin as the target origin,
never `"*"`, except from a file:// page, whose origin `postMessage` cannot name. The picture
messages follow the same rules (a picture takes them only from its parent window, the presenter
view only from its own pictures). Messages are `{stagekit: "notes", channel, message}`, `message`
one of:

| message | from | meaning |
|---|---|---|
| `{type: "position", slide, step}` | deck | the deck's position: `slide` 0-based, `step` = the position on it (stops completed, `0..N`); sent after every navigation and in answer to `hello` |
| `{type: "hello"}` | presenter | asks for the deck's state; the deck answers `position`, then `blank`, then one `strokes` per slide that has strokes |
| `{type: "go", id, slide, step, how}` | presenter | navigate; `how` is `"next"`, `"previous"` or `"jump"`, `step` a position; `id` makes a duplicate harmless (it is applied once) |
| `{type: "pointer", slide, x, y}` | both | the laser pointer on `slide` (0-based) at `(x, y)` in canvas px; `x: null, y: null` hides it. Sent at most once per animation frame while it moves, and with nulls when the laser is turned off or the pointer leaves the canvas. The receiver draws it only while it shows that slide (the deck: its current slide; the presenter view: its current-state picture), and forgets it when it changes slide (a pointer of the slide it comes back to is drawn again only once a new `pointer` message names it) |
| `{type: "strokes", slide, strokes}` | both | `strokes` = `[{points: [x0, y0, x1, y1, ...]}, ...]`, every stroke of one slide (canvas px), replacing the receiver's strokes of that slide; sent after each change: while drawing (at most once per animation frame), at the end of a stroke, after `e` and after `c` |
| `{type: "blank", mode}` | both | `mode` is `"black"`, `"white"` or null (none): the deck window's blank screen; the deck applies it and then sends its own state back as a `blank` message, after every `blank` it receives (the deck owns the blank screen: the presenter view shows what the deck says); the presenter view shows it |

Every message but `go` carries the whole state it describes, so a duplicate or a lost message does
no harm. Rehearsal has no message of its own (below). Arrow keys, page keys and space in the
presenter view drive the deck (`go`).

**Rehearsal** (WP13): a mode of the presenter view. Starting it clears its record, resets and
resumes the elapsed time, sends `{type: "go", id, how: "jump", slide: 0, step: 0}` (with an `id`
like every `go`) and starts timing at once at slide 1, position 0: the first position counts from
the start, without waiting for a `position` message (a deck already there sends none for the
jump). Then it attributes the time between receiving one `position` message and the next to the
position the first one named, summed over visits, and counts no time while the presenter's timer
is paused. Stopping it shows the timings as
JSON and as a Python snippet. The JSON (`tests/fixtures/frames/timings.json` is an example, exactly
as the presenter view writes it: `JSON.stringify(timings, null, 1)`, whole numbers without `.0`, no
newline at the end):

```jsonc
{
  "stagekit": "timings",               // the kind of file
  "version": 1,
  "title": "Talk",                     // the document's title
  "slides": [                          // every slide of the document, in order
    {"name": "slide-1",                // the slide's name
     "seconds": 23.4,                  // the sum of its stops (summed before rounding)
     "stops": [5.0, 12.4, 6.0]}        // seconds at each position 0..N; 0 when not visited
  ]
}
```

Numbers are rounded to one decimal (`Math.round(x * 10) / 10`). The JSON text is
`JSON.stringify(timings, null, 1)`; the Python snippet is exactly `deck.apply_timings(`, then
`JSON.stringify(timings)`, then `)` (a JSON object of strings, numbers and lists is a Python
literal). `Deck.apply_timings(timings, advance=False)` (section 11) sets each visited slide's
`time`; with `advance=True` it also makes the deck play by itself at the rehearsed pace.

**Capture clock** (`?capture=1`; WP12 implements it, WP14 drives it to export video). The page
boots as a deck (a static page, or a live page: "Live values" below) and looks like shot mode: no cursor, caret or navigation chrome, no presenter tools, and keyboard,
mouse and touch do not navigate. Everything else behaves as when presenting (transitions, tweens,
effects, stop 0 on forward entry, Time playback, videos, `advance`, `loop`), except that **nothing
reads real time**: one manual clock, in seconds, starting at 0 at boot, drives every frame task;
`requestAnimationFrame`, `performance.now()` and `Date` are not used for animation. Before `ready`
resolves, the runtime defines:

```ts
window.__stagekit_capture = {
  ready: Promise<void>,
  goto(slide: number | string, stop: number, options?: { enter?: boolean }): Promise<void>,
  play(what: "next" | "previous"): number,
  advance(dt: number): Promise<void>,
  idle(): boolean,
  playTime(): string[],
  position(): { slide: number; stop: number },
  now(): number,
  wraps(): number,
};
```

- `ready` resolves once the position of the hash (default slide 1, position 0) has been arrived at
  (under the capture clock even slide 1, position 0 is arrived at: `goto` with `enter` plays its
  stop 0) and the page is **fully drawn**: fonts loaded, KaTeX and highlighting done, images decoded,
  videos seeked, every viewer and plot of the slide rendered for the current state (the conditions
  of shot mode).
- `goto(slide, stop, options)`: `slide` is the 1-based index or the slide's name, `stop` a position
  `0..N`. It finishes whatever plays (tweens and effects jump to their ends, a transition ends, a
  pending `advance` wait is cancelled), gives the params the values a talk from the start has at
  that slide (section 5, "Opening at a position"), arrives at that position at once (nothing plays,
  stop 0 included) and resolves when the page is fully drawn. With `{enter: true}` (0.2.0; only for
  `stop` 0) the slide is instead **entered forward without a transition**: `state(0)` at once and
  stop 0 starts at the current clock time, as on a forward entry (its `advance` wait follows as
  usual); the video export uses it whenever it starts at position 0 of a slide. The clock does not
  move. It rejects (with an `Error` naming the valid range) for a slide or position that does not
  exist, and for `enter` with a position other than 0.
- `play(what)`: starts, at the current clock time, exactly what that key would (next or previous)
  and returns its duration in seconds: the capture time from now until everything it started has
  finished: within a slide the stop's `T`; into another slide the transition's duration (0 for
  `none`), plus stop 0's `T` when the slide is entered forward. It returns 0 when the key would do
  nothing (the end of a deck without `loop`). An `advance` wait is not part of it. Called while
  something plays, it does what a click then does (section 5) and returns the capture time from now
  until everything then playing on the slide has finished: what it started and what goes on from
  before (a hurried stop's running steps), so that `idle()` is true after `advance` by it unless
  an `advance` wait or Time playback runs.
- `advance(dt)`: `dt >= 0` seconds. Moves the clock to `now() + dt` and resolves once the page is
  fully drawn at that time. Every timer due in between (the start of a `with` / `after` step or of
  a delayed step, an `advance` wait, the end of a transition that starts stop 0) fires at its own
  due time, in order, so what it starts is `now() + dt - due` seconds along at the new time; every
  running tween, effect, transition and Time playback shows its value at the new time. Videos never
  play on their own clock: a video that would be playing (a cue playback, autoplay) is paused and
  seeked to the time the clock gives it (where it started, plus the capture seconds since, wrapping
  when it loops), and `advance` waits for its `seeked`. A playing `time` param advances `fps * dt`
  frames (wrapping when it loops). `advance(0)` redraws at the same time.
- `idle()`: true when nothing is left to play: no tween, effect or transition running, no step of a
  stop waiting to start, no `advance` wait pending, no cue playback and no Time playback without
  `loop` running (an `advance` wait is pending at the last position of a slide with `advance` until
  it fires, whatever drew last: it is decided by the clock, section 5). Looping Time playback and autoplaying videos do not count (they never end).
- `playTime()`: starts, at the current clock time, the Time playback of every `time` param the
  current slide uses that is not playing yet, exactly as its play button would (from its value; at
  its last frame without `loop`, from 0), and returns their names (document order: a param a
  `controls` element of the slide lists, or one a prop of one of its elements reads through a
  `$param`, a `$track` or a `$live`); `[]` when there is none. Nothing is drawn until the next
  `advance` (`advance(0)` draws at the same time). The video export calls it on entering a slide
  with `--seconds` (0.2.0; it replaces pressing the `Controls` play buttons).
- `position()`: the current slide (1-based index) and position. `now()`: the clock, in seconds.
- `wraps()` (0.2.0): how many times next has gone from the last slide to the first through `loop`
  since the page booted. A deck of one slide that loops stays at the same position when it wraps:
  the video export stops at a wrap by this count, not by the position.
- **Live values** (a live page, 0.2.0): `ready`, `goto` and `advance` resolve only once no live
  request of the page is pending: the answer to the connection's first params message has landed,
  no param change waits to be sent (the wait sends it at once), and the newest params message
  sent has its answer (an update, or an `error` for its seq; the server answers only the newest
  message, so that answer settles the older ones). Then the answers are rendered and the page is
  drawn. So every frame shows the live values of the param values at its own time, however long
  the functions take. The limit is shot mode's, `LIVE_ANSWER_TIMEOUT` (15 s) per wait: past it the
  error `no answer from the live server after 15 s: live values are missing from this frame` is
  reported on the console and `ready`, `goto` or `advance` rejects with it.

## 11. Python seam (for WP2, WP6 and the 0.2 packages)

- `Viewer(*objects, poses=..., feature_angle=..., mesh_edges=..., scale=...)` stores what it was
  given. Building the document calls `stagekit.scene.to_scene_objects(items, poses=, feature_angle=,
  mesh_edges=, scale=)` once per viewer (and `to_scene_objects(result, prefix="d<i>-", ...)` on each
  result of a dynamic item `i`). It returns a list of scene-object dicts (from the factories in
  `stagekit.scene.objects`: numpy arrays, Tracks or Computed in buffer fields) and passes
  `Computed` / `Track` items through. What converts to what is the table in
  `stagekit/scene/convert.py`; the public helpers are `styled`, `arrows`, `label` and
  `register_converter` (all re-exported from `stagekit`).
- Every numpy array reaches the wire through `stagekit.scene.buffers.BufferStore.add(array) -> id`
  (dedupe by content hash; `to_json(mode="base64" | "url", url_prefix=)`, `write(directory)`,
  `from_json(entries, base_path=)`).
- `Deck.document() -> Document(data, buffers, live, bake)`: `data` with buffer descriptors only,
  `buffers` the `BufferStore`, `live` maps `$live` ids to `LiveBinding(id, computed, convert)`,
  `bake` the deck's default bake grid (`Deck(..., bake=)`, not part of the JSON);
  `LiveBinding.encode(values, store, calls=None)` returns the JSON value of a result (arrays added
  to `store`; `calls` shares results between bindings of the same function and arguments, keyed
  by `Computed.call_key(values)`).
  `Document.to_dict(buffers="base64" | "url", url_prefix="")` gives the complete document.
- `Deck.to_json()`, `Deck.from_json()`, `to_jsonstring()`, `from_jsonstring()`, `__data__` and
  `__from_data__` round trip everything that is data; a `$live` comes back as a `Computed` without
  its function. A baked document round trips too, step tracks of arrays that change shape between
  samples included (section 2).
- `stagekit.validate.validate_document(data) -> list[str]` checks the schema and cross references.
- Delivery (WP6): `Deck.save(path, *, bake=None, single_file=True)` builds the document, calls
  `stagekit.export.bake.bake_document(document, bake)` when it has `$live` values (`bake` default:
  the deck's own; none at all -> `ValueError` naming them and every param to bake), and writes the
  page (section 10). Baking calls each distinct function with the same arguments once, whatever
  binds it. `Deck.serve(*, host, port=None, open=True, reload=True, background=None,
  allowed_hosts=None)` runs `stagekit.server.app.LiveServer`. `show(*objects,
  live=False, ...)` writes and opens a static page of a one-viewer `App` (live with `live=True`).
  `_repr_html_` of decks, apps and elements is an `<iframe srcdoc>` of the static page (`$live`
  values baked over 9 samples per slider, or a message to use `serve()`).
- Scripts (WP6, `stagekit.server.script`): the command line runs a deck script under
  `__name__ == "__stagekit__"`, and `save()` / `serve()` / `show()` do nothing while it runs
  (`is_loading_script()`); the deck is the module-level object named by `--object`, else the first
  module-level `Deck` or `App`, else the app of the first `show()` call, which records it while the
  script loads (`docs/cli.md`).
- **Stops in Python** (0.2, `stagekit.document`; every part of the package that counts positions
  uses these, on a `Slide` or a document slide): `slide_stops(slide) -> list[list[int]]` (0-based
  step indices of each stop, stop 0 first, possibly empty), `last_stop(slide) -> int` (`N`: the
  last position; replaces `len(slide["steps"])`), `stop_steps(slide, p) -> int` (steps applied at
  position `p`), `stop_schedule(steps) -> [(start, end)]` (the timeline of one stop),
  `schedule_conflicts(schedule, keys)`, `presence_problems(effects, label)` and
  `hidden_elements(slide, k) -> list[str]` (document slide: elements hidden by effects at
  `state(k)`).
- **Effects and timing in Python**: `Element.enter(effect="fade", side=None)`,
  `Element.exit(effect="fade", side=None)`, `Element.emphasize(effect="pulse")` return `Effect`
  (a `Patch` subclass: `target`, `kind`, `effect`, `side`) for `Slide.step(*patches, duration=0.6,
  ease="inOut", trigger="click", delay=0.0, **params)`; `Step(patches, duration, ease, trigger,
  delay)` has `.effects`. `Deck.slide(..., advance=None, time=None)`, `Slide(..., advance=None,
  time=None)`, `Deck(..., loop=False)`.
- **Rehearsal**: `Deck.apply_timings(timings, advance=False) -> Deck` takes the rehearsal JSON
  (section 10; a dict, or the path of a file) and changes the deck in place. Slides are matched by
  name (generated names `slide-<n>` included); a name the deck does not have, a slide whose number
  of stops differs, a time that is not finite and >= 0, or a `stagekit` / `version` other than
  `"timings"` / `1` raises `ValueError`. A slide's time is `seconds`, unless it differs from the
  sum of `stops` by more than their rounding (0.05 s per stop): then the sum (the stops win). Each
  slide with a time > 0 gets `time` = it; slides not in the timings, or with time 0 (not visited),
  are left as they are (a partial file is fine). With `advance=True` every slide of the deck must
  have a time > 0 (else `ValueError` naming the slides missing or not visited), and each is made to
  play by itself: let `R[p]` be the rehearsed seconds at position `p`, `X` the slide's transition
  time (`none`: 0, `morph`: theme `morph-duration`, else theme `transition-duration`) for every
  slide but the first, and 0 for the first (a page opened at the start enters it without a
  transition, section 5), and for stop `p`, `L[p]` the end of its last step (in list order) and
  `T[p]` its duration (0 for an empty stop); then for `p = 0 .. N-1` the click step that starts
  stop `p+1` becomes `trigger="after"` with
  `delay += max(0, max(R[p] - (X if p == 0 else 0), T[p]) - L[p])`, and
  `advance = max(0, R[N] - (X if N == 0 else 0) - T[N])` (an existing `advance` is overwritten);
  delays and advance are rounded to 0.001 s. When a click step then starts together with, or
  overlaps, a step of the stop before it on the same key (the "no two steps of a stop" rule:
  a switch at the end of a stop and the click step after it, for example), its delay is raised by
  0.001 s until the rule accepts it, keeping the order of the steps. The slide then has one stop.
  (With `loop`, the first slide entered again after the last one plays its transition first, so
  that round lasts `X` longer than rehearsed.)
- **Runtime folder**: `stagekit.export.html.runtime_dir()` is `$STAGEKIT_RUNTIME` when that
  environment variable is set and not empty (a folder holding `index.js` and `index.css`, for
  example a contributor's `npm --prefix frontend run build -- --outDir <folder> --emptyOutDir`),
  else the package's `stagekit/runtime`; static pages, folder exports and the live server all read
  the runtime from it, and a folder lacking a file raises `FileNotFoundError` naming the variable.

## 12. Live protocol

WebSocket at `/ws` (constants in `protocol.py` / `protocol.ts`).

1. Client -> server, **text**: `{"type": "params", "seq": n, "values": {"<param>": value, ...}}`.
   `values` holds the current value of **every** param that any `$live` value depends on (the full
   state, not a diff). `seq` starts at 0 (sent right after the socket opens) and strictly
   increases per connection. The client sends at most one message per animation frame.
2. Server -> client, **binary**: one update frame answering one params message:

   ```
   [uint32 little-endian n][n bytes UTF-8 JSON header, padded with spaces so 4 + n is a multiple of 8][buffer section]
   header = {"type": "update", "seq": n,
             "values":  {"<live id>": <JSON value, arrays as {"$ref": id}>, ...},
             "buffers": {"<id>": {"dtype", "shape", "offset", "length"}, ...}}
   ```

   `offset` counts bytes from the start of the buffer section and is a multiple of 8 (buffers are
   zero-padded), so typed arrays can view the frame without copying; `length` is the byte length.
   A `$ref` in `values` resolves to the frame's buffers first, then to the document's buffers. The
   server never sends a buffer the client holds: a document buffer, or a buffer that a value last
   sent on this connection refers to (the client keeps exactly those, see the client transport
   below). `values` holds every live id whose value differs from
   what this connection last received (recomputed, or taken from the cache): a live id none of whose
   own params changed is neither recomputed nor sent. The answer to `seq` 0, and the first answer
   after a `reload`, hold every live id. When some functions raise, the update carries the others
   and an `error` message follows; when all raise, only the `error` is sent.
3. Server -> client, **text**: `{"type": "reload"}` when the script changed (the client fetches
   `/document` again, re-renders, and keeps slide, step and the values of params that still exist
   with the same kind, then sends a params message with the next `seq`);
   `{"type": "error", "seq": n | null, "message": "..."}` when a `$live` function raised or a param
   value is invalid (`seq` of that message), and with `seq: null` for a malformed message or a script
   that failed to reload (the server keeps serving the last good document). The client keeps the
   previous values and shows the message.
4. A client may **listen only** (0.2.0; the presenter view, section 10): it opens `/ws` and never
   sends a params message, so the server computes and sends it no update; it still receives every
   `reload` (and the `error` messages sent to every connection).

**Latest seq wins.** The server computes only the newest params message it has received (older
ones still queued are dropped; a message whose `seq` is not greater than the last one received is
ignored), computes off the event loop (a thread pool), and caches results by document generation,
live id and the values of that id's own params (bounded LRU, cleared on reload; live ids repeat
across reloads, so the generation is part of the key). A computation that was running when the
script reloaded is dropped: its result is neither cached nor sent. Bindings of the same function
with the same arguments are computed once per message.

**Hosts and origins.** The server answers only to its own host names (`localhost`, `*.localhost`,
`127.0.0.1`, `::1`, the address it listens on unless that is `0.0.0.0` or `::`, and the names given
with `allowed_hosts` / `--allow-host`; `*.domain` patterns, `*` for any): another `Host` header gets
400. A WebSocket whose `Origin` header is not `http(s)://` with an allowed host and the port of the
request's `Host` is refused (403) before it is accepted. Clients that send no `Origin` (not a
browser) are not checked for it. The client applies an update only if its
`seq` is greater than the last applied `seq`; the previous state stays on screen until a result
lands.

**Client transport** (`frontend/src/core/transport.ts`): `createTransport(store, buffers | () =>
buffers, onReload, options?)` with options `params` (every param a `$live` depends on;
`liveParams(doc.slides)` computes them), `url`, `createSocket`, `requestFrame`,
`setTimer`/`clearTimer`, `onError`, `onUpdate`, `onStatus`, and (0.2.0) `listen` (listen only).
Besides `connect`, `close`, `restart` and `liveValues`, it has (0.2.0) `pending()` (seq 0 of the
connection not answered yet, a param change waiting for its frame, or the newest seq sent not
answered by an update or an `error` for that seq), `flush()` (send a waiting change now) and
`answered(limit)` (flushes, then resolves once nothing is pending; rejects after `limit` ms with
`no answer from the live server after <s> s`), which the capture clock uses (section 10). It reconnects with a backoff of 0.5 s
doubling to 10 s; every connection starts at seq 0. Buffers pushed by frames are dropped from the
cache once no live value refers to them, never a buffer that the (new) document holds itself. On `reload` the runtime keeps the latest live values (and
the pushed buffers they use) on screen until the new connection's seq 0 answer lands, and arrives
on the kept slide and step first and then sets the kept param values, so a value the user had set
by hand survives the reload even when the slide's state mentions that param. Before it reads the
values to keep it finishes what plays (0.2.0: the transition ends; running tweens and effects and
the steps of the stop still waiting jump to their ends), so a reload in the middle of a stop keeps
the state of the position, not the values of that moment.

## 13. Frontend element interface

Code: `frontend/src/core/` (`registry.ts`, `resolve.ts`, `buffers.ts`, `store.ts`, and the deck
engine: `boot.ts`, `stage.ts`, `slide.ts`, `steps.ts`, `transitions.ts`, `animate.ts`, `tween.ts`,
`freeze.ts`, `transport.ts`, `shot.ts`, `notes.ts`, `print.ts`). The element packages register
their components from their own `index.ts` (`src/elements`, `src/viewer`, `src/plot`), which
`main.ts` imports; unregistered types render as a placeholder box.

**Registration.**

```ts
import { registerElement } from "@/core/registry";
registerElement({ type: "text", component: TextElement });               // replace: true to override
registerElement({ type: "viewer", component: ViewerElement, raw: ["objects"] });
```

`type` must be one of `ELEMENT_TYPES`. Unregistered types render as a placeholder box. `raw` lists
props the component receives unresolved (it resolves them itself, e.g. the viewer keeps buffer
identity and resolves per object).

The engine creates one `ElementInstance` per element of a mounted slide (it implements
`ElementContext` and adds the engine side: `overrides`, `props`, `applyPatch(patch) -> handled`,
`setOverride`, `clearOverrides`, `enter`, `leave`, `anchor(part, point, side)`, `box()`, `morph`).

**Component props** (`ElementComponentProps<T>`): `node` (the raw node, never mutated), `props`
(the resolved props: node props with step overrides applied, every dynamic value resolved; reactive,
recomputed when a param, a live value or an override it reads changes), `ctx` (an `ElementContext`).
Container types also receive their children as nodes in `node.children` and render them with the
`NodeView` component the engine provides (`ctx.renderChild`).

**`ElementContext`** (one per mounted element on a slide):

| member | purpose |
|---|---|
| `name`, `type`, `slide` | identity (slide = 0-based index) |
| `params` | the `ParamStore`: `get`, `set`, `subscribe`, `coordinate`, `spec`, `values` |
| `buffers` | the `BufferCache` (`get(id)` -> `NDArray`) |
| `resolve(value)` | resolve any value now with the current params (`resolve.ts` rules) |
| `onPatch(handler)` | handler(`PropPatch`) -> `true` if the component animates the change itself; otherwise the engine tweens the prop generically by writing intermediate values into the overrides |
| `onSlideEnter(cb)`, `onSlideLeave(cb)` | lifecycle: called when the slide becomes current (also on first load) and when it stops being current; viewers stop rendering on leave |
| `provideAnchors(fn)` | `fn(part, point, side) -> {x, y}` in logical canvas px or null (Connector) |
| `provideBox(fn)` | `fn() -> [x, y, w, h]` when the visual box differs from the wrapper box (morph) |
| `providePartBox?(fn)` | (0.2.0, optional) `fn(part, point) -> [x, y, w, h]` or null: the box of a part a highlight frames when it is not the box of its anchors on the four sides (a viewer: a label's text box, an object's or a body's projected bounding box) |
| `provideMorph({snapshot, morphFrom})` | element state for `morph` transitions (viewer camera and poses) |
| `report(level, message)` | add an entry to the shot-mode report |
| `provideRedraw?(fn)` | `fn()` draws the element now, synchronously (a WebGL render, an SVG update); shot mode calls it once before the report and 20 times for `frame_ms` (only `viewer` and `plot` count) |
| `waitFor?(promise)` | shot mode waits for every promise given (an image decoding, a video seeking, a module loading) before it reports; after 10 s it reports a warning and goes on |
| `anchorsMoved?()` | the element's anchors moved without a prop or param change (a viewer orbited by the mouse): connectors on the slide re-measure after the next render |

`providePartBox` and the last three are optional members of the interface (so fakes of
`ElementContext` stay valid); `ElementInstance` implements them, so call them as
`ctx.provideRedraw?.(fn)`. Its engine side adds `redraw` (the provided function or null),
`partBox(part, point)` and `settled()` (resolves when every `waitFor` promise so far has settled).

`ctx.params` is the slide's view of the one store (`freezableStore` in `core/freeze.ts`): it reads
and writes the store, and is frozen while its slide is the outgoing one of a transition (section 5).
`paramAnimator(ctx.params)` is the store's one animator. Size canvases from `canvasScale(element)`
(window px per logical px, from the scale of the `.sk-canvas`), never from
`element.getBoundingClientRect().width / clientWidth`, which includes the transforms the engine
puts on `.sk-el` wrappers and `.sk-layer`s during transitions.

**Anchors** (connectors). The provider is asked for the whole element too (`part` and `point` both
null); return null to let the engine use the element's box (`provideBox()`, else the `.sk-el`
wrapper). `text` returns the box of its text lines, `svg` the box of its drawing (the fitted
viewBox). For side `"auto"` the engine first asks with `"auto"` (answer the **centre** of the part),
then picks the side facing the other end and asks again with that side; providers whose point does
not depend on the side (a projected 3D point) can ignore `side`. A part that is not rendered
(`display: none`) answers null; the connector then attaches to the element's box and reports a
warning. Points are logical canvas px; `useSlide().box(el)` converts any DOM element, range or
client rect to a logical box.

`PropPatch = {prop, from, to, duration, ease, direction: "forward" | "backward" | "set"}` (`set` =
arrival, duration 0). The engine wraps every element in
`<div class="sk-el" data-sk-type data-sk-name>`; its box (in logical px) is the default anchor
and morph box.

**Resolution** (`resolve.ts`): `resolve(value, ctx)` deep-resolves the four forms; `$ref` gives an
`NDArray {data, shape, dtype}` (the same object for the same id); `$track` samples as in section 2
(`sampleTrack`); `$live` reads `params.getLive(id)` (`undefined` until received).
`registerInterpolator("screw", fn)` is the hook WP4 fills: `fn(values, sampleSize, i, u, out)`
writes the interpolation of samples `i` and `i+1` of a float32 buffer into `out`.

**Param store** (`store.ts`, Pinia store `useParamStore`): `init(params)`, `has`, `names`, `spec`,
`get`, `set(name, value) -> stored value` (normalised: clamped, validated), `setMany`,
`subscribe(name | names | "*", cb) -> unsubscribe` (synchronous, after the value changed),
`coordinate(name, value?)`, `values()` (snapshot), `reset()`, and live values `getLive(id)`,
`setLive(id, value)`. Reads through `get` and `getLive` are reactive in Vue.

**Tweening** (`animate.ts`): `paramAnimator(store)` gives the animator of a store (one per store):
`tweenTo(name, value, duration, ease?, direction?) -> Promise<void>`, `cancel(name)`, `cancelAll()`,
`finishAll()`, `isTweening(name)`, and Time playback `play`, `pause`, `toggle`, `isPlaying`,
`playing` (reactive record), `pauseAll()`; shortcuts `tweenParam(store, name, value, duration,
ease)` and `cancelParamTween(store, name)`.

**Other exports of `@/core`**: `useSlide()` and `SlideContext` (the slide an element is mounted on:
its instances, wrappers, `box(el)`), `canvasScale`, `canvasBoxOf`, `sidePoint`, `facingSide`,
`StepEngine`, `stateAt`, `elementState`, `slideState`, `nextPosition`, `previousPosition`,
`Scheduler`, `scheduler`, `Tween`, `tweenValue`, `ease`, `easeBackward`, `freezableStore`,
`baseStore`.

**Buffers** (`buffers.ts`): `BufferCache` built from the document's `buffers`
(`await cache.load()` fetches `url` buffers), `put(id, dtype, shape, data) -> NDArray` for pushed
buffers (an id it already holds keeps and returns its array: an id means the same bytes, so the
viewer sees no change and rebuilds nothing), `inDocument(id)`, `get(id) -> NDArray` decoding base64
once.

**Frames** (`contract/protocol.ts`): `decodeFrame(arrayBuffer) -> {header, buffers}` with typed
array views into the frame, `encodeFrame(...)` (tests and tools), message types and path constants.

**Version 0.2 in the runtime** (what the stage B packages rely on from each other):

- **Shapes** (WP11) register `shape` from `elements/index.ts`; until then a shape renders as the
  placeholder box. `spec.ts` exports `SHAPE_KINDS`, `BOX_SHAPE_KINDS`, `CANVAS_SHAPE_KINDS`,
  `SHAPE_PROPS`, `ARROW_HEADS`, `BRACE_DIRECTIONS`, `SHAPE_TEXT_INSET` and `isCanvasNode(node)`;
  `types.ts` exports `ShapeNode` and `ShapeProps`. A shape draws inside its own wrapper: box kinds
  in their box; canvas kinds in an `<svg>` of the canvas size (`viewBox="0 0 <w> <h>"`, canvas
  coordinates) filling their wrapper. A callout or highlight finds its anchor as a connector does
  (`slide.instances.get(name).anchor(part, point, side)`, `.box()`, `slide.box(wrapper)`; section 6,
  connector and shapes) and re-measures in a post-render watcher of `slide.layoutTick`. A shape
  provides its box with `provideBox` as section 6 says and no anchors.
- **Node view** (WP12, `core/slide.ts`): the wrapper of a node with `isCanvasNode(node)` gets
  `position: absolute; left: 0; top: 0; width: <w>px; height: <h>px; pointer-events: none`
  whatever its `at` (and no `sk-at` class); everything else as in 0.1. **Grid** (`elements/layout.ts`,
  `GridElement`): the in-flow count leaves out canvas nodes as it leaves out connectors and `at`
  elements. **CSS** (`style.css`): `shape` joins the types without a size of their own (the
  `align-self: stretch` rule of `.sk-layout > .sk-el`).
- **`layoutTick`**: the engine (WP12) bumps a slide's `layoutTick` after every frame in which a
  step tween, an effect, a morph or a slide transition changes the position, size or transform of
  an element wrapper of that slide, besides what bumps it in 0.1; connectors, callouts and
  highlights re-measure after the render of that frame.
- **Effects** (WP12, `core/effects.ts`): the engine writes `transform`, `opacity` and `clip-path`
  of `.sk-el` wrappers for effects, combined with what the node view writes (wrapper opacity =
  the element's `opacity` times the effect's factor; `visibility: hidden` while the element is
  hidden by presence or `visible` is false). Element components never style their wrapper. `B` is
  `instance.box() ?? slide.box(wrapper)` (section 5); how the transform origin is expressed is
  WP12's choice as long as the result is section 5's.
- **Morph with a provided box**: with `transform-origin: 0 0` on the wrapper, mapping the new box
  `b` (provided, else the wrapper's) onto the old box `a` at scale `s` needs, per axis,
  `d = a.x - w.x - s * (b.x - w.x)` with `w` the new wrapper's box (0.1 used `a.x - b.x`, exact
  only when `b` is the wrapper's box or `s = 1`); a canvas shape's wrapper is the whole canvas, so
  WP12 applies this formula.
- **Tween defaults** (`tweenDefaults` in `core/steps.ts`): `shape.fill` has no stand-in colour
  (null on either side switches); `shape.stroke` null stands for theme `fg`, or `accent` for a
  highlight (section 5).
- **Stops** (WP12, WP13): positions, the hash, `nextPosition` / `previousPosition`, print pages,
  the overview's counts and the notes counters count stops (section 5); `stateAt(doc, slide, k)`
  keeps taking a number of steps (`state(k)`), the state at position `p` being
  `stateAt(doc, slide, last(p))`.
