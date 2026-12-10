# Command line

Always invoked through the interpreter: `python -m stagekit <command> ...`. Every command has
`--help` with an example.

| command | what it does |
|---|---|
| `serve deck.py` | serve the deck live (computed values run in Python), hot reload on changes |
| `build deck.py -o talk.html` | write a static page (one self-contained file, or a folder with `--folder`) |
| `check deck.py` | JSON list of problems on stdout; exit code 1 when one is an error |
| `shot deck.py --slide 3 --step 1 -o s.png` | screenshot one slide and position (`--all`: every one; `--presenter`: the presenter view there) |
| `sheet deck.py -o sheet.png` | contact sheet of every slide and position |
| `pdf deck.py -o talk.pdf` | print the deck: a page per position (or per slide), page size = canvas, text kept as text |
| `video deck.py -o talk.mp4` | play the deck on the capture clock and record it (`.mp4`, `.webm`, `.gif`, or PNG frames) |
| `pptx deck.py -o talk.pptx` | a PowerPoint file: a full-bleed picture per position, notes as speaker notes |
| `api [Name] [--json]` | the public API: one line per name, the detail of one (a public name, `Class.method`, or a document type such as `Camera` or `Cursor`), or all as JSON |
| `schema [-o file]` | the JSON Schema of the document |

## How the deck is found in a script

1. The script runs with `runpy.run_path` in a fresh namespace under `__name__ == "__stagekit__"`,
   with its own folder first on `sys.path` (as `python deck.py` would). Code under
   `if __name__ == "__main__":` does not run.
2. While it runs, `save()`, `serve()` and `show()` do nothing (they print
   `stagekit: skipped ...` on stderr), so a script that ends with `deck.save("talk.html")` is
   harmless to load. `show()` still records the app it would have shown.
3. The deck is the module-level object named by `--object NAME` (a `Deck` or `App`, or a function
   taking no arguments that returns one); without `--object`, the first module-level `Deck` or
   `App`, in order of assignment; without one, the app of the first `show()` call (so a script
   that only does `show(mesh)` works with every command). Nothing found is an error that lists what
   was found.

Relative paths in the script (images, data files) resolve against the working directory, as with
`python deck.py`. The same rule is `stagekit.server.script.load_script(path, object)`.

```python
# talk.py
import stagekit as sk

deck = sk.Deck("Talk")
deck.slide("Intro").add(sk.Text("Hello"))

if __name__ == "__main__":
    deck.serve()          # python talk.py: serve and reload when talk.py changes
```

`python talk.py` and `python -m stagekit serve talk.py` do the same thing.

## serve

```
python -m stagekit serve talk.py [--object NAME] [--host 127.0.0.1] [--port N] [--no-open] [--no-reload]
                                 [--allow-host NAME ...]
```

The port defaults to the first free one of 8000-8019 (else any free port). The browser opens
unless `--no-open`. The server answers only to its own host names: `localhost`, `*.localhost`,
`127.0.0.1`, `::1` and the `--host` address (unless it is `0.0.0.0` or `::`). A request with
another `Host` header gets 400, and a WebSocket opened by a page of another origin (another host
or port) is refused with 403, so other web pages open in the browser cannot reach the server.
`--allow-host NAME` (repeatable; `*.domain` patterns, `*` for any) adds names, for example the
machine's name when serving to the network with `--host 0.0.0.0`; in Python,
`deck.serve(allowed_hosts=[...])`. Ctrl-C shuts down cleanly. Hot reload polls the modification times of the
script and of every module it imported from its own folder (or below); on a change the script is
run again in a fresh namespace and every open page gets `{"type": "reload"}`. When the script
fails, the traceback is printed in the terminal, the page shows the error (an `error` message),
and the last good document keeps being served. A script that fails at start serves a slide with
its traceback until it is fixed.

Live values follow the performance rules: per browser connection only the newest params message
is computed (older ones are dropped), functions run in a thread pool, results are cached by the
values of each function's own params (moving an unrelated slider recomputes nothing), the same
function with the same arguments bound in two places is called once, and buffers the page already
holds are not sent again. A result still being computed when the script reloads is dropped.

## build

```
python -m stagekit build talk.py -o talk.html
python -m stagekit build arch.py -o arch.html --bake rise=31          # 31 samples over the slider
python -m stagekit build arch.py --bake rise=0.5,1,1.5 --bake n=4     # explicit values, two params
python -m stagekit build app.py --bake load=5 --bake lift=7 --bake fixed=true   # hold a toggle at one value
python -m stagekit build talk.py -o talk --folder
```

The input is a script or a document `.json`. A single file holds the runtime, the document,
every buffer (base64) and local images and videos (as `data:` URIs); nothing is loaded from the
network. `--folder` writes `index.html`, `runtime/`, `buffers/<id>.bin` and `media/`; browsers
refuse `fetch` from `file://`, so open a folder through any HTTP server
(`python -m http.server -d talk`). A deck with live values needs a bake grid: `--bake`, or a
default carried by the deck, `Deck(..., bake={"rise": 31})` / `App(..., bake=...)`, which `build`,
`check`, `shot` and `sheet` use whenever no `--bake` is given (an explicit `--bake` wins). Without
either, the error names the live values and gives the command with a `--bake` for every param
that needs one. Time, select and toggle params bake every value when not listed. `NAME=N` (a whole number)
is a number of samples; anything else is a list of values: numbers, `true` / `false` for a toggle,
option names for a select. A single value holds the param there (baking sweeps at most two params,
so a function of three needs one held).

## check

```
python -m stagekit check talk.py [--no-browser] [--bake rise=21] [--param rise=2.0] [--timeout 30]
                                 [--max-total-mb 50] [--max-slide-mb 20] [--max-track-mb 10]
                                 [--max-frame-ms 16.7] [--max-ready-ms 3000]
```

Prints a JSON list; each problem is
`{"level": "error" | "warn", "slide": 1-based | null, "step": int | null, "element": name | null, "kind": ..., "message": ...}`.
Kinds: `script` (the script raised: the message is
`deck.py failed (deck.py, line 12): ValueError: ...`, the exception's type and message and the
script line where it was raised; the full traceback goes to stderr), `param` (a bad `--param`),
`schema` and `reference` (document validation), `build`, `bake`, `live` (live values a static page
would need to bake; the message says whether the headless checks ran against a live server, or
that none ran with `--no-browser`), `payload` (total and per slide), `track-size`, `bake-grid`,
`buffer-file` (folder exports), `invisible-enter` (a warning: an element that an `enter` shows while
its own `opacity` is 0, and no later step raises it before it leaves, so it never shows; an element
whose first effect is an enter is hidden before it by itself, without `opacity=0`), and from
headless Chrome `overflow-x`, `overflow-y` (text, code,
tables and equations are measured by what they draw, so a code line wider than its box is found),
`zero-size` (an element whose box has no width or height), `outside-canvas`, `console`,
`frame-time`, `ready-time`, `timeout`, `webgl`, `browser`. Thresholds are warnings. Headless
Chrome draws WebGL in software (SwiftShader) on most machines: its frame times are CPU times, so
when the page reports a software renderer `frame-time` is judged only when `--max-frame-ms` is
given (in Python, `check(..., thresholds={"max_frame_ms": ...})`); with a hardware renderer the
default 16.7 ms applies. The exit code is 1 when any problem is an error. Without Chrome, or without the `websockets` package that talks
to it (part of the `live` extra), the headless part is skipped with a `browser` warning. A deck
with live values and no bake grid (`--bake` or `Deck(bake=)`) is checked against an in-process
live server; the report of each slide waits for the server's first answer (15 s at most, then an
error), so slow functions are on the picture.

## shot and sheet

```
python -m stagekit shot talk.py --slide 2 --step 1 -o s.png [--scale 2]
python -m stagekit shot arch.py --param rise=2.0 -o highest.png
python -m stagekit shot talk.html --all -o shots/
python -m stagekit shot talk.py --slide 3 --step 1 --presenter -o presenter.png
python -m stagekit sheet talk.py -o sheet.png --columns 5 --width 320 [--param rise=2.0]
```

`--param NAME=VALUE` (repeatable; `shot`, `sheet`, `check`, `pdf`, `video` and `pptx`) starts a
param at another value, as if its `value=` were changed in the script: a number, `true` / `false`
for a toggle, an option for a select. It is checked like `value=` (a value outside a slider's
range is an error). Slide `params` and steps still set the param where they mention it. It needs
a script or a document `.json` (a page has its values built in).

The input may also be a static page, a folder export or an `http(s)://` URL (a running live
server). Screenshots are taken at the document's logical size (`--scale` multiplies the pixels)
in the runtime's shot mode (`?shot=1#/<slide>/<step>`); `shot` prints the report JSON on stdout.
A page that opens at a position shows the params a talk presented from the start has there (a
param a step of slide 4 moved keeps its new value on slide 5), as the deck, print and video do.

`--presenter` (`shot(..., presenter=True)` in Python) pictures the presenter view at that position
instead, at the same size (`?notes=1&shot=1`): the pictures of the current and the next state, the
notes, the slide and stop counters, the planned time; the clocks read 0. It is taken once both
pictures are drawn; the report is `{"presenter": true, "slide", "step", "counters"}`.

`--step` is a position: the number of stops completed on the slide, `0..N` (a stop is a click step
and the `with` / `after` steps that follow it; with click steps only, the steps applied). `sheet`,
`check` and the exports below count positions the same way.

Chrome is the one installed on the machine (no download): Google Chrome, Chromium, Edge or Brave
in the usual places on macOS, Linux and Windows; `STAGEKIT_CHROME=/path/to/chrome` overrides. It
runs headless on a temporary profile with software WebGL (SwiftShader) and is always terminated.

## pdf

```
python -m stagekit pdf talk.py -o talk.pdf
python -m stagekit pdf talk.py -o handout.pdf --steps last
python -m stagekit pdf arch.py --param rise=2.0 -o highest.pdf [--scale 2] [--bake rise=21]
```

Headless Chrome prints the runtime's print page (`?print=1`): one page per position of every
slide (`--steps all`, the default) or one per slide at its last position (`--steps last`). The
page is the canvas (1600 x 900 px = 1200 x 675 pt), with no margins; text, equations, code, SVG,
plots and shapes stay vectors (text can be selected and searched); viewers and videos are
pictures, at `--scale` device pixels per px (default 1). The pages are printed once fonts, images,
videos and viewers are drawn. A deck with live values and no bake grid is served live (as for
`shot`) and each position is printed from shot mode, then the pages are joined into one file.
The output defaults to `<stem>.pdf`.

## video

```
python -m stagekit video talk.py -o talk.mp4
python -m stagekit video talk.py -o slide3.webm --slide 3 --hold 2
python -m stagekit video talk.py -o part.mp4 --from 2 --to 4.1 --fps 60 --scale 2
python -m stagekit video mechanism.py -o mechanism.gif --seconds 4 --scale 0.5
python -m stagekit video talk.py --frames frames/
```

The deck is played on the runtime's capture clock (`?capture=1`): nothing reads real time, so
every frame is exact however long it takes to draw. The first position is opened: position 0 of a
slide is entered (its stop 0, the opening build, plays without a transition), any other position
is arrived at; then each next position is played as the key would play it (transitions, tweens,
effects, Time params, videos, a slide's `advance`) and recorded at `--fps` frames per second
(default 30) until it has finished, then held `--hold` seconds (default 1). The last position of a
deck that plays by itself (a last slide with `advance`, no `loop`) is held its `advance` when that
is longer, the time rehearsed there; a deck that loops stops where it wraps around. `--slide S` records one slide;
`--from` and `--to` take a slide (`3` or its name: from its position 0, to its last) or a slide
and position (`3.1`). `--scale` multiplies the pixels of the canvas. `--seconds N` is for a slide
that plays a Time param: at least N seconds are recorded at each position, and on entering a slide
the export starts the Time playback of every Time param the slide uses (one its `Controls` lists or
one of its elements reads) that is not playing yet, as its play button would
(`window.__stagekit_capture.playTime()`, contract section 10).

`.mp4` (H.264, yuv420p; an odd last row or column is cropped), `.webm` (VP9) and `.gif` (with a
palette pass) are written by `ffmpeg`: the one on `PATH`, or `STAGEKIT_FFMPEG=/path/to/ffmpeg`.
Frames are piped to it as they are taken. Without ffmpeg the command says how to install it;
`--frames DIR` writes `DIR/frame-000001.png`, ... and needs no ffmpeg (with `-o` too, both are
written). The output defaults to `<stem>.mp4` unless `--frames` is given. The page needs a
runtime with the capture clock (version 0.2).

## pptx

```
python -m stagekit pptx talk.py -o talk.pptx
python -m stagekit pptx talk.py -o handout.pptx --steps last --scale 1
```

Each position (`--steps all`, default) or each slide's last position (`--steps last`) becomes one
PowerPoint slide holding one picture that fills it: a shot-mode screenshot at `--scale` device
pixels per px (default 2). The slide size has the canvas's aspect ratio (13.333 in wide for a
16:9 canvas), the stagekit slide's notes are the speaker notes as plain text (the Markdown's
emphasis, code and heading marks removed, links as `text (url)`, list items one per line, math as
written), and its title is the picture's alt text. Characters XML cannot hold (a form feed pasted
from a PDF, for one) are left out of titles and notes. Nothing in the file is editable or animated in PowerPoint. Needs `python-pptx`, the
optional extra: `python -m pip install "stagekit[pptx]"`.
