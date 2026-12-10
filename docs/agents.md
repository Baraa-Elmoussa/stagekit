# For AI agents writing stagekit scripts

This page is operational. It assumes you can run shell commands and read PNG images.

## The loop

1. Write the script. End it with `deck.save("out.html")` (or `app.serve()`) under
   `if __name__ == "__main__":`. The command line loads the first module-level `Deck` or `App`
   (`--object NAME` picks another) and skips `save`, `serve` and `show` while it loads.
2. `python -m stagekit check deck.py`. When the deck has computed values, give it its bake grid
   once in the script, `Deck(..., bake={"rise": 21})` (or `App(..., bake=...)`): every command
   then uses it, with no `--bake` to repeat. Fix every `error`; fix `overflow-*`, `zero-size`,
   `console` and `outside-canvas` warnings too. When the script raises, the `script` problem
   gives the exception and the line.
3. `python -m stagekit sheet deck.py -o sheet.png`. Read the image. Check that each slide state
   shows what the script intends: geometry in frame, nothing clipped, the step effects visible,
   labels where they belong, shapes and arrows meeting what they point at. `--param name=value`
   (on `sheet`, `shot`, `check` and the exports) starts a parameter at another value, for the
   extreme states.
4. Fix and repeat until `check` prints `[]` (or only warnings you have judged) and the sheet is
   right. For one state at full size: `python -m stagekit shot deck.py --slide 3 --step 1 -o s.png`.
5. When a slide builds itself (`with` / `after` steps, effects, arrows drawn on), the sheet shows
   only the end of each stop. Record the slide as frames and read a few:
   `python -m stagekit video deck.py --slide 3 --frames frames/ --fps 10 --scale 0.5`.
6. Export only once the sheet is right: `pdf`, `video`, `pptx` ([exporting](guide/exporting.md)).

Positions: `--step`, the sheet's labels `<slide>.<position>`, the `step` of a `check` problem and
the URL hash count *stops* (a click step and the `with` / `after` steps after it), `0..N`, where
`N` is the number of click steps of the slide. Steps before the first click step are stop 0 and
play by themselves when the slide is entered.

`check` exits with 1 when a problem is an error. Headless Chrome renders WebGL in software, so
`check` does not judge frame time there unless `--max-frame-ms` is given; a `frame-time` warning
you asked for that way is still a CPU time, not proof of a slow deck (see
[performance](performance.md)). For the presenter view at a position (notes, the next state):
`python -m stagekit shot deck.py --slide 3 --step 1 --presenter -o p.png`.

## Discovering the API without reading the source

| command | gives |
|---|---|
| `python -m stagekit api` | one line per public name: signature and summary |
| `python -m stagekit api Viewer` | parameters with types, defaults, choices (and the fields of types such as `Camera`); methods; an example |
| `python -m stagekit api Camera`, `api Slide.step` | a document type's fields; one method |
| `python -m stagekit api Box`, `api Callout`, `api Element.enter`, `api video` | a shape helper and its props; the effects; an export |
| `python -m stagekit api styled` | the display options with their meanings and units |
| `python -m stagekit api --json` | everything as JSON (`name`, `kind`, `signature`, `parameters`, `example`, `methods`) |
| `python -m stagekit schema` | the JSON Schema of the document |

The same content as pages: [API reference](reference/api.md), [elements](reference/elements.md).
Errors raised at construction name the bad value and list the valid ones; read them before
guessing.

## The closed vocabulary

| family | names |
|---|---|
| deck | `Deck(title, theme=, size=, bake=, loop=)`, `deck.slide(title, notes=, transition=, name=, params=, advance=, time=)`, `App(*elements, controls=, title=, bake=)`, `deck.apply_timings(timings, advance=)` |
| elements | `Text`, `Svg`, `Image`, `Video`, `Code`, `Equation`, `Table`, `Viewer`, `Plot`, `Row`, `Column`, `Grid`, `Stack`, `Controls`, `Connector`, `Custom`, `Shape` |
| shapes | `Box(text, at=, radius=)`, `Ellipse(text, at=)`, `Brace(text, direction=, at=)` (a layout slot or `at`); `Line(points, head=)`, `Arrow(points, head=)`, `Polygon(points)` (points in canvas px), `Callout(text, target, at=)`, `Highlight(around, pad=)` (over the slide, no layout space); `Shape(kind, ...)` with kinds `rect`, `ellipse`, `brace`, `line`, `arrow`, `polygon`, `callout`, `highlight`; heads `end`, `start`, `both`, `none`; directions `down`, `up`, `left`, `right` |
| plot data | `Series(x, y, kind=)`; kinds `line`, `scatter`, `area`, `band` |
| parameters | `Slider(name, min, max, value=, step=)`, `Toggle(name, value=)`, `Select(name, options, value=)`, `Time(name, frames, fps=, loop=)` |
| values | `Track(param, values, at=, interp=)`; interps `linear`, `step`, `screw`; `computed(f, **arguments)` |
| scene helpers | `styled(item, **options)`, `arrows(origins, vectors)`, `label(text, point)`, `register_converter(type, func)` |
| steps | `slide.step(*element.set(...), *effects, duration=, ease=, trigger=, delay=, **param_targets)`; eases `linear`, `in`, `out`, `inOut`; triggers `click` (a new stop), `with`, `after` |
| effects | `element.enter(effect, side=)`, `element.exit(effect, side=)` with `fade`, `fly`, `zoom`, `wipe`; `element.emphasize(effect)` with `pulse`, `flash`; sides `left`, `right`, `top`, `bottom` |
| transitions | `none`, `fade`, `slide`, `morph` |
| views | `iso`, `front`, `back`, `left`, `right`, `top`, or `(azimuth, elevation)` |
| tools | `show`, `check`, `shot`, `sheet`, `pdf`, `video`, `pptx`; `Theme(base, **tokens)` |
| presenter keys | `n` presenter view, `l` laser, `p` pen, `e` / `c` remove strokes, `b` / `w` blank screen, `f` full screen, `o` overview |

Nothing else exists. There is no `Image3D`, no `Slider.on_change`, no callback API: behaviour
comes from binding props to parameters.

## Naming rules

- Element, slide, scene object, body and series names: `^[A-Za-z_][A-Za-z0-9_-]*$`. Letters,
  digits, `_`, `-`; no dots, no spaces.
- Parameter names are Python identifiers (`^[A-Za-z_][A-Za-z0-9_]*$`): no `-`.
- Element names are unique on a slide. The same name on two slides is the same element (morph
  pairs it). One Python element object may be added to two slides.
- Scene object and body names are unique within their viewer; dict keys become names.
- Two different `Param` objects must not share a name. Create each parameter once and reuse it.
- `App` uses the element names `main`, `controls` and `app` itself (using one raises an error that
  says so).
- Equation terms are written `{{H}}` or `{{H:H_0}}`; inside braces leave spaces: `\frac{ {{w}} }{2}`.
- Name every element that a step, a connector, a morph or a check message will refer to.

## Likely mistakes and what they raise

| mistake | error (start of the message) | fix |
|---|---|---|
| a dot in a name, `name="fig.1"` | `ValueError: Text name must match ^[A-Za-z_][A-Za-z0-9_-]*$ ...` | `fig-1` |
| a hyphen in a parameter name | `ValueError: parameter name must be an identifier ...` | `my_rise` |
| two elements with one name on a slide | `ValueError: duplicate name 't' on slide ...` | rename one |
| saving computed values without baking | `ValueError: this deck has live values a static page cannot compute: ...` | `Deck(..., bake={"rise": 21})` or `save(path, bake=...)`, or `serve()` |
| baking a function of three sliders | `ValueError: bake: f() (live-1) depends on 3 swept params ...` | hold one: `bake={"c": [0.5]}` |
| not listing a slider in `bake` | `ValueError: bake: say how to sample Slider 'a' ...` | `bake={"a": 21}` |
| a track whose length is not the number of frames | `ValueError: Track has 12 samples but Time 't' has 10 frames ...` | `Time(frames=len(values))` |
| a pose array `[S, N, 4, 4]` given directly as `poses=` | `ValueError: poses of shape [5, 2, 4, 4] have a sample axis; wrap them in a Track ...` | `poses=Track(t, poses, interp="screw")` |
| a step on a prop that is not settable, or does not exist | `ValueError: Code: prop 'language' cannot be set by a step; settable props: ...` or `TypeError: Viewer has no prop 'zoom'; settable props: ...` | `viewer.set(camera={"zoom": 2})` |
| a misspelled keyword in a constructor | `TypeError: Equation() has no keyword 'fokus' (did you mean 'focus'?); valid keywords: ...` | the keyword it suggests |
| a step on an element of another slide | `ValueError: step 1 of slide ... sets Text, which is not on this slide` | put the element on this slide (or a copy with the same name) |
| a prop of another shape kind, `Shape("line", ..., radius=4)` | `ValueError: Line: 'radius' does not apply to a line; props of a line: points, ...` | use the props it lists (`api Line`) |
| a callout without a box | `ValueError: Callout: a callout needs at=[x, y, w, h], the box of its text ...` | `Callout(text, target, at=[x, y, w, h])` |
| entering an element that is already shown | `ValueError: step 2 enters Text('a'), which is already shown (...); exit it first` | drop the second `enter`, or `exit` it in between |
| emphasizing an element before its first enter | `ValueError: step 1 emphasizes Text('a'), which is hidden then (before its first enter, in step 2) ...` | move the emphasis after the enter |
| two steps of one stop on the same prop at once | `ValueError: steps 1 and 2 of slide ... both play Text('a') prop 'opacity' at overlapping times ...` | `trigger="after"`, or the delay it names |
| an effect on a Connector | `TypeError: Connector: a Connector takes no effects ...` | `opacity=0` and `connector.set(opacity=1)`, or an `Arrow` with effects |
| a line, arrow, polygon, callout or highlight inside a container placed with `at` | `ValueError: Arrow('a') is a canvas shape (drawn in canvas coordinates wherever it is added) inside Column('c'), which is placed with at= ...` | `slide.add(...)` the shape itself, not the container |
| `fly`, `zoom` or `pulse` on a container holding `at` elements or canvas shapes | `ValueError: Column('c'): a fly would move Text, which is placed in canvas coordinates ...` | give the effect to the children, or use `fade` / `wipe` |
| an effect on an element of another slide | `ValueError: step 1 of slide 'a' gives an effect to Text('zz'), which is not on this slide` (when the document is built) | add the element to the slide |
| a prop that the helper does not take, `Brace("x", fill=...)` | `TypeError: Brace() has no keyword 'fill'; valid keywords: ...` | the keywords it lists |
| rehearsal timings after the slides changed | `ValueError: timings: slide 'slide-2' has 2 stops in the deck but 1 in the timings; rehearse again` | rehearse again |
| `video` to `.mp4` without ffmpeg | `FileNotFoundError: the video export needs ffmpeg, which was not found on PATH: install it ...` | install ffmpeg, set `STAGEKIT_FFMPEG`, or `--frames DIR` |
| `pptx` without python-pptx | `ImportError: the PowerPoint export needs python-pptx, the optional extra stagekit[pptx]: ...` | `python -m pip install "stagekit[pptx]"` |

Close runners-up: `computed(f, rise=1.0)` with no parameter (`TypeError: ... bind at least one
argument to a Param`), an argument left unbound (`... missing: n`), `s.step(rise=2)` for a
parameter no element uses (`unknown param 'rise' in step ...`), `Track(..., ["a", "b"])` with the
default `linear` interpolation (use `interp="step"`), `styled(x, colour=...)` (lists the valid
options), `arrows(origins, vectors)` or `Series(x, y)` with arrays of different lengths, a step's
`styles={"wrong-name": ...}`.

Mistakes that raise nothing:

- `slide.add(a, b, c)` gives each element an equal share of the height; a `Controls` or a short
  `Text` then wastes space or overflows. Use `Column(a, b, weights=[6, 1])`.
- The viewer frames the scene once, on the geometry of position 0 of its slide: at zoom 1 its
  bounding box, projected for the view, fills the viewer. Geometry that grows with a parameter can
  leave the frame: look at the largest state with `shot --param` and set `camera={"zoom": ...}`
  below 1 if needed.
- A label whose anchor leaves the viewer box is hidden (it is not clipped).
- A first step with `trigger="with"` or `"after"` is stop 0: it plays when the slide is entered,
  not on a click. Make the first step a click step if the slide should wait.
- `Arrow(..., progress=0)` is invisible until a step sets `progress`; an element whose first
  effect is an enter is hidden until that step. Both are on purpose, but a sheet of position 0
  then shows less than the script lists.
- `Highlight((viewer, "label"))` frames the label's text and `Highlight((viewer, "object"))` the
  object's bounding box as seen; around a 3D point it is a small square (`2 * pad`) on the point.
- An element with `opacity=0` and an `enter` effect never shows (the enter shows it at opacity 0):
  `check` warns with `invisible-enter`. Leave `opacity` alone; the enter hides it before by itself.
- A `Callout` to a canvas point `(x, y)` stays there while a viewer's camera moves; a callout to
  `(viewer, "name")` follows. A callout has no fill unless given one.
- Lines, arrows and polygons off the canvas, or crossing other content, are not reported by
  `check`: look at the sheet.
- A param that a step moves keeps its value on the next slides (in the deck, a video, and in
  `shot`, `sheet`, `pdf`, `pptx` and the presenter's pictures alike); give a later slide
  `params={...}` to start it elsewhere.

## Track, baked or live

1. You already have the values (poses per increment, a curve per load level): **track**.
2. A function of one or two parameters, and the result must work offline: **computed, baked**.
   Give the grid to the deck (`Deck(bake=...)`), so `check`, `sheet` and `build` bake the same way.
3. A function of three or more parameters, or one too slow to call hundreds of times, or the
   user explores interactively with Python at hand: **computed, live** (`serve()`).

A deck can mix them. A `Time` parameter with a track is always better than a computed value of
time: the samples are exact and nothing is called at view time.

## Performance rules of thumb

- Rigid motion: give each block once and move it with `poses=Track(t, [S, N, 4, 4],
  interp="screw")`. A pose is 64 bytes per body per sample; a deforming mesh is 12 bytes per
  vertex per sample. Never animate rigid blocks by recomputing their meshes.
- Screw interpolation is smooth between distant samples: 20 to 60 samples are enough for most
  mechanisms; more only where the motion turns sharply.
- Bake 20 to 30 values per slider. Two sliders multiply: 25 x 25 = 625 calls and samples. `check`
  warns above 1000 samples in a grid and above 10 MB in one track.
- Stay under 50 MB for a page (base64 in a single file adds a third). Lower the tessellation of
  COMPAS shapes with `styled(sphere, resolution=24)`; decimate big meshes before giving them.
- Do not put many large viewers on one slide: each one is drawn every time it changes.

## Shapes, timing and presenting: rules of thumb

- Diagrams in canvas px: compute the boxes' `at` and the arrows' points from the same numbers, so
  an arrow ends where a box starts. Shapes placed by a layout cannot be reached by `Arrow` points:
  join them with a `Connector`.
- To make an element appear, give it an `enter` effect rather than `opacity=0` and a step: the
  element is hidden before it with no extra code, and it reverses exactly. Use `exit` to take it
  away.
- Draw arrows and outlines on with `progress=0` and a step `set(progress=1)`, `ease="linear"`.
- One idea per stop: a click step, then the rest of the build as `after` steps (with a `delay`
  for breathing space) or `with` steps for things that move together. Two steps of one stop must
  not play the same prop or element at overlapping times; the error gives the delay that fixes it.
- `fly`, `zoom` and `pulse` go on leaves or on containers of laid-out elements only; on a
  container of `at` elements or canvas shapes, use `fade` or `wipe`, or the effect per child.
- Give a callout `fill` (the background colour) when it crosses other content, and its own
  `enter` when its target enters later.
- Put `time=` on every slide of a talk with a time limit, and notes on every slide; the presenter
  view shows them. After a rehearsal, paste the snippet it gives (`deck.apply_timings({...})`)
  into the script; `advance=True` only for a deck meant to play unattended (it removes the
  clicks).
- Before exporting a talk with slides that build, read the frames of one `video --frames`
  recording: the sheet does not show the order of a build. `pdf --steps last` makes a handout of
  one page per slide.

## What not to do

- Do not write HTML, CSS or JavaScript for content; elements and props cover it. `Custom` is for
  what they cannot do.
- Do not load anything from the network (CDN fonts, remote images): talks happen offline.
- Do not edit the generated document JSON, `docs/reference/*` or `docs/contract.md` tables by
  hand.
- Do not invent API names, props or options. If `api <Name>` does not list it, it does not exist.
- Do not hard-code a visual style into shared code: colours and fonts belong to a `Theme` kept in
  the user's project ([extending](guide/custom.md)).
- Do not call `serve()` at module level outside `if __name__ == "__main__":` in a script that
  others will import.
- Do not report a deck as done before `check` is clean and you have looked at the sheet.
