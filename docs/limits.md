# Limits and non-goals

What stagekit does not do, or does only within limits. Most of these follow from its design:
Python describes, a fixed runtime draws, and a static page must work with no Python behind it.

## Computed values and baking

- **At most two swept parameters per baked function.** A static page of a function of three
  parameters holds one of them at a single value (its control then does nothing). Live mode has
  no such limit.
- **Two swept parameters interpolate along one only.** The page stores a track over one
  parameter for each value of the other: between baked values of the outer parameter the picture
  jumps.
- **Between baked samples the browser interpolates.** Positions, numbers and colours blend
  linearly; text and other values step. A function with a sharp change between two samples is
  smoothed or stepped there. Bake more samples, or give the values (`bake={"p": [...]}`).
- **A baked scalar field uses one colour range** for all samples (the union of their ranges),
  unless you give `range=`; live, each result uses its own.
- **Live mode needs the Python process running**, on the same machine by default
  (`127.0.0.1`). The live server has no authentication. It answers only to its own host names and
  refuses WebSockets opened by pages of other origins, so other web pages cannot reach it, but
  anyone who can open its address can use it: do not expose it on a shared network
  (`--host 0.0.0.0` with `--allow-host` names).

## Drawing

- **Only boundary and crease edges are drawn.** Silhouettes of smooth curved surfaces are not: a
  sphere or a cylinder has no outline where it turns away from the eye. This is a design choice
  (the line drawing is computed once per mesh, not per frame).
- **The viewer frames the scene once**, from the bounding box of everything in it at position 0 of
  its slide (the slide's initial state). Every way of reaching a position (clicking, a URL, `shot`,
  `pdf` pages, the presenter's pictures, `video`, a live reload) frames it the same way. Geometry
  that grows a lot as a parameter moves, by a step or by a slider, can leave the frame; set
  `camera={"zoom": ...}` below 1 for the largest state. A computed value served live is framed on
  its first answer (the page cannot ask Python for position 0's geometry). The box is fitted, not
  the shape: a round object fills less of the viewer than its box does.
- **Arrays travel as float32.** float64 is converted, which keeps about seven significant
  digits: details of 1 mm vanish on coordinates of 1000 km. Translate geometry near the origin
  first (survey coordinates, for example).
- **A `lines` object has one colour.** Colour per segment means one lines object per colour.
  Points and meshes take per-point, per-vertex or per-face colours.
- **Viewer labels are plain text**, not Markdown or LaTeX.
- **Plots have four series kinds**: line, scatter, area, band, on linear or logarithmic axes. No
  bar charts, contours or 3D plots; a log axis drops values that are not positive.
- **Markdown in `Text` does not render raw HTML.** Code is highlighted in ten languages only
  (`python`, `javascript`, `typescript`, `json`, `bash`, `cpp`, `c`, `yaml`, `xml`, `plaintext`).

## Pages

- **A static page carries the runtime: about 1.65 MB** before any content (version 0.2.0;
  [performance](performance.md)).
- **A folder export** (`build --folder`) loads its arrays with `fetch`, which browsers refuse for
  `file://` pages: open it through an HTTP server (`python -m http.server -d talk`). A single-file
  page has no such restriction.
- **Images and videos given as `http(s)` URLs** need a network at view time. Local files are
  embedded by default.
- **A morph animates box and opacity.** A paired viewer also moves its camera and its bodies; other
  paired elements (a plot, an equation) move and fade, but their content does not tween. An element
  whose box changes shape scales uniformly, so its content is never stretched, and cross-fades:
  the old picture shrinks or grows towards the new box and fades out while the new one grows from
  the old box and fades in, so for a moment both are seen (a viewer: the old view and the turning
  new one); neither is ever larger than the larger of the two boxes.
- **`Custom` modules run with full access to the page.** They are the author's code; a deck from
  someone else is as trustworthy as any web page from them.
- **The vocabulary is closed.** New element types cannot be added from Python; `Custom` is the
  way to draw what the seventeen elements do not.

## Shapes

- **Callouts and highlights do not rotate**, and a callout's leader is one straight segment
  without a head. Fill a callout (with the slide's background, `fill=deck.theme.tokens["bg"]`)
  when its box or leader crosses other content: it has no fill by default.
- **A highlight frames boxes.** Around a 3D point of a `Viewer`, whose anchor is a point, it is a
  square of side `2 * pad` on that point. Around an object or a body it frames the screen box of
  its bounding box, so a round or slanted object leaves room in the frame.
- **Canvas shapes go on the slide itself.** A line, arrow, polygon, callout or highlight cannot be
  put inside a container placed with `at` (Python refuses it): they are drawn in canvas
  coordinates.
- **Some changes switch instead of tweening**: a fill from none to a colour (start from the colour
  with alpha `00`), lists of points of different lengths, and `at` between a layout slot and a
  placed box. In a morph, shapes move and fade like other elements; their own props do not tween
  across slides.
- **Lines, arrows, polygons and highlights are not checked**: `check` reports neither a shape off
  the canvas nor one that covers another. Box kinds and callouts are checked for text overflow.

## Timing and effects

- **Effects move the element's wrapper only** (transform, opacity, clip), so an effect on a
  container moves its children with it. Python refuses `fly`, `zoom` and `pulse` on a container
  holding an element placed with `at` or a canvas shape, which would not follow. A `Connector`
  takes no effects. One element takes at most one effect per step.
- **A `wipe` cuts one side only**, the one opposite to the side it grows from, measured on the
  element's box: what the element draws beyond its box on the three other sides (a rotated
  shape's corners, a callout's leader) is not clipped.
- **Two steps of one stop may not play the same key at overlapping times**; the error names the
  delay that separates them.
- **Pictures show positions.** `shot`, `sheet`, `check`, print, `pdf`, `pptx` and the presenter
  view's pictures show the state once a stop has finished; what happens within a stop is seen
  only in the browser or in a video.

## Presenting

- **Pen strokes live in the page's memory.** A reload clears them, and no export contains them.
- **The presenter view's pictures are pages of their own.** A parameter moved by hand in the deck
  window (a slider) is not mirrored in them.
- **The presenter view is a second window of the same browser**, found by the page's path and
  title. A browser that blocks the window opened by `n` needs `?notes=1` opened by hand.
- **Rehearsal timings are matched to slides by name**, and a slide whose number of stops has
  changed since the rehearsal is refused. Times are rounded to 0.1 s.
  `apply_timings(..., advance=True)` turns every slide into a single stop and needs every slide
  rehearsed. With `loop`, the first slide played again after the last one plays its transition
  first, so each round after the first lasts that much longer than the rehearsal.

## Exports

- **`pdf` keeps text as text, but viewers and videos are pictures**, and speaker notes are not
  printed.
- **`pptx` is pictures only**: one screenshot per slide, nothing editable or animated in
  PowerPoint. The speaker notes are plain text: the Markdown's marks are removed, math is left as
  written (PowerPoint shows `$x_1$`). It needs the extra `stagekit[pptx]` (`python-pptx`).
- **`video` needs `ffmpeg`** for `.mp4`, `.webm` and `.gif` (`--frames` writes PNGs without it).
  A recording that starts at position 0 of a slide enters it without the transition from the
  slide before (start on the slide before to record that). A video takes longer to record than it
  lasts (1.3 to 1.4 s per second of video for `examples/06_presenting.py` on the machine of
  [performance](performance.md)).
- **A deck with computed values and no bake grid is exported live**: each page, picture or frame
  waits for its values, at most 15 s, then the export fails.

## Checking

- **`check`, `shot`, `sheet` and the exports render with software WebGL** (SwiftShader) so they
  run anywhere. Their frame times are those of the CPU, not of a graphics card: `check` judges
  them only when `--max-frame-ms` is given.
- **They need a local Chrome, Chromium, Edge or Brave** and the `websockets` package. Without
  them, `check` runs its static checks only.
- **A deck with computed values and no bake grid is pictured through a live server.** Each picture
  waits for the server's first answer, at most 15 s; a function slower than that is reported as an
  error and its element is empty.
- **Overflow of `Custom` elements is measured on the boxes the browser lays out.** Default margins
  of HTML inside a `Custom` element count, so a `<p>` with its default margin can be reported as
  overflowing. Text, code, tables and equations are measured by what they draw.

## Non-goals

- **No house style.** The default theme is plain on purpose: system fonts, near-black on white,
  one accent, a dark variant. A look belongs in a `Theme` kept in your own project.
- **No HTML from Python, and no web toolchain for users.** Python writes data; the prebuilt
  runtime inside the package is the only renderer. Node is needed only to develop stagekit
  itself.
- **Nothing from the network.** No CDN; the runtime, its fonts and every array are in the page or
  in the package: talks happen offline.
- **Not a modeller and not an analysis tool.** stagekit shows the results of your own code; it
  does not compute structures, edit geometry or replace a CAD viewer.
- **Not a general slide tool.** There is no visual editor and no import from presentation
  formats. The exports to PDF, video and PowerPoint write the deck as it looks and plays; they do
  not make files to edit further (a PowerPoint file holds one picture per slide).

## Known issues in version 0.2.0

Seen while integrating 0.2.0; the behaviour follows the contract, which may change:

- **Effects on a highlight take the whole canvas as the element's box** (a highlight provides no
  box of its own, so that a morph never moves it). A `zoom` or `pulse` on a highlight scales it
  about the centre of the canvas, not of its frame, and a `fly` starts as far out as for an
  element that covers the canvas. `fade`, `flash` and `wipe` look as expected.
- **A `wipe` on a callout cuts one side of the callout's text box only.** The leader runs outside
  that box, so with `wipe` from the side the leader leaves (`left` for a leader going left, ...)
  the leader is drawn whole from the start while the box is wiped in. Draw the leader on with
  `progress` instead, or use `fade`.
