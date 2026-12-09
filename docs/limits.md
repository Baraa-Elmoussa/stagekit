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
- **The viewer frames the scene once**, on its first drawing, from the bounding box of everything
  in it. Geometry that grows a lot as a parameter moves can leave the frame; set
  `camera={"zoom": ...}` below 1 for the largest state. A page opened directly at a later step (from
  a URL or in `shot`) is framed on that step's geometry, so it can look different from the same
  step reached by clicking. The box is fitted, not the shape: a round object fills less of the
  viewer than its box does.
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

- **A static page carries the runtime: about 1.5 MB** before any content.
- **A folder export** (`build --folder`) loads its arrays with `fetch`, which browsers refuse for
  `file://` pages: open it through an HTTP server (`python -m http.server -d talk`). A single-file
  page has no such restriction.
- **Images and videos given as `http(s)` URLs** need a network at view time. Local files are
  embedded by default.
- **A morph animates box and opacity.** A paired viewer also moves its camera and its bodies; other
  paired elements (a plot, an equation) move and fade, but their content does not tween. An element
  whose box changes shape scales uniformly, so its content is never stretched.
- **`Custom` modules run with full access to the page.** They are the author's code; a deck from
  someone else is as trustworthy as any web page from them.
- **The vocabulary is closed.** New element types cannot be added from Python; `Custom` is the
  way to draw what the sixteen elements do not.

## Checking

- **`check`, `shot` and `sheet` render with software WebGL** (SwiftShader) so they run anywhere.
  Their frame times are those of the CPU, not of a graphics card.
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
- **Not a general slide tool.** There is no visual editor, no import from or export to
  presentation formats other than printing to PDF from the browser.

## Known issues in version 0.1.0

Behaviour observed while writing these pages, which may change:

- `sk.arrows(origins, vectors)` with `[A, 3]` origins and a single vector draws one arrow, with no
  error. Give one vector per origin.
