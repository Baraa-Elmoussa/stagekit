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
   labels where they belong. `--param name=value` (on `sheet`, `shot` and `check`) starts a
   parameter at another value, for the extreme states.
4. Fix and repeat until `check` prints `[]` (or only warnings you have judged) and the sheet is
   right. For one state at full size: `python -m stagekit shot deck.py --slide 3 --step 1 -o s.png`.

`check` exits with 1 when a problem is an error. `frame-time` warnings come from software
rendering in headless Chrome; they are not proof of a slow deck (see [performance](performance.md)).

## Discovering the API without reading the source

| command | gives |
|---|---|
| `python -m stagekit api` | one line per public name: signature and summary |
| `python -m stagekit api Viewer` | parameters with types, defaults, choices (and the fields of types such as `Camera`); methods; an example |
| `python -m stagekit api Camera`, `api Slide.step` | a document type's fields; one method |
| `python -m stagekit api styled` | the display options with their meanings and units |
| `python -m stagekit api --json` | everything as JSON (`name`, `kind`, `signature`, `parameters`, `example`, `methods`) |
| `python -m stagekit schema` | the JSON Schema of the document |

The same content as pages: [API reference](reference/api.md), [elements](reference/elements.md).
Errors raised at construction name the bad value and list the valid ones; read them before
guessing.

## The closed vocabulary

| family | names |
|---|---|
| deck | `Deck(title, theme=, size=, bake=)`, `deck.slide(title, notes=, transition=, name=, params=)`, `App(*elements, controls=, title=, bake=)` |
| elements | `Text`, `Svg`, `Image`, `Video`, `Code`, `Equation`, `Table`, `Viewer`, `Plot`, `Row`, `Column`, `Grid`, `Stack`, `Controls`, `Connector`, `Custom` |
| plot data | `Series(x, y, kind=)`; kinds `line`, `scatter`, `area`, `band` |
| parameters | `Slider(name, min, max, value=, step=)`, `Toggle(name, value=)`, `Select(name, options, value=)`, `Time(name, frames, fps=, loop=)` |
| values | `Track(param, values, at=, interp=)`; interps `linear`, `step`, `screw`; `computed(f, **arguments)` |
| scene helpers | `styled(item, **options)`, `arrows(origins, vectors)`, `label(text, point)`, `register_converter(type, func)` |
| steps | `slide.step(*element.set(...), duration=, ease=, **param_targets)`; eases `linear`, `in`, `out`, `inOut` |
| transitions | `none`, `fade`, `slide`, `morph` |
| views | `iso`, `front`, `back`, `left`, `right`, `top`, or `(azimuth, elevation)` |
| tools | `show`, `check`, `shot`, `sheet`; `Theme(base, **tokens)` |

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

Close runners-up: `computed(f, rise=1.0)` with no parameter (`TypeError: ... bind at least one
argument to a Param`), an argument left unbound (`... missing: n`), `s.step(rise=2)` for a
parameter no element uses (`unknown param 'rise' in step ...`), `Track(..., ["a", "b"])` with the
default `linear` interpolation (use `interp="step"`), `styled(x, colour=...)` (lists the valid
options), `arrows(origins, vectors)` or `Series(x, y)` with arrays of different lengths, a step's
`styles={"wrong-name": ...}`.

Mistakes that raise nothing:

- `sk.arrows(origins [A, 3], one vector [3])` draws one arrow, not A. Give `[A, 3]` vectors.
- `slide.add(a, b, c)` gives each element an equal share of the height; a `Controls` or a short
  `Text` then wastes space or overflows. Use `Column(a, b, weights=[6, 1])`.
- The viewer frames the scene once, on its first drawing: at zoom 1 its bounding box, projected
  for the view, fills the viewer. Geometry that grows with a parameter can leave the frame: look
  at the largest state with `shot --param` and set `camera={"zoom": ...}` below 1 if needed.
- A label whose anchor leaves the viewer box is hidden (it is not clipped).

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
