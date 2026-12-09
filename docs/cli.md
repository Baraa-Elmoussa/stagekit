# Command line

Always invoked through the interpreter: `python -m stagekit <command> ...`. Every command has
`--help` with an example.

| command | what it does |
|---|---|
| `serve deck.py` | serve the deck live (computed values run in Python), hot reload on changes |
| `build deck.py -o talk.html` | write a static page (one self-contained file, or a folder with `--folder`) |
| `check deck.py` | JSON list of problems on stdout; exit code 1 when one is an error |
| `shot deck.py --slide 3 --step 1 -o s.png` | screenshot one slide and step (`--all`: every one) |
| `sheet deck.py -o sheet.png` | contact sheet of every slide and step |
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
`buffer-file` (folder exports), and from headless Chrome `overflow-x`, `overflow-y` (text, code,
tables and equations are measured by what they draw, so a code line wider than its box is found),
`zero-size` (an element whose box has no width or height), `outside-canvas`, `console`,
`frame-time`, `ready-time`, `timeout`, `webgl`, `browser`. Thresholds are warnings. The exit code
is 1 when any problem is an error. Without Chrome, or without the `websockets` package that talks
to it (part of the `live` extra), the headless part is skipped with a `browser` warning. A deck
with live values and no bake grid (`--bake` or `Deck(bake=)`) is checked against an in-process
live server; the report of each slide waits for the server's first answer (15 s at most, then an
error), so slow functions are on the picture.

## shot and sheet

```
python -m stagekit shot talk.py --slide 2 --step 1 -o s.png [--scale 2]
python -m stagekit shot arch.py --param rise=2.0 -o highest.png
python -m stagekit shot talk.html --all -o shots/
python -m stagekit sheet talk.py -o sheet.png --columns 5 --width 320 [--param rise=2.0]
```

`--param NAME=VALUE` (repeatable; `shot`, `sheet` and `check`) starts a param at another value,
as if its `value=` were changed in the script: a number, `true` / `false` for a toggle, an option
for a select. It is checked like `value=` (a value outside a slider's range is an error). Slide
`params` and steps still set the param where they mention it. It needs a script or a document
`.json` (a page has its values built in).

The input may also be a static page, a folder export or an `http(s)://` URL (a running live
server). Screenshots are taken at the document's logical size (`--scale` multiplies the pixels)
in the runtime's shot mode (`?shot=1#/<slide>/<step>`); `shot` prints the report JSON on stdout.

Chrome is the one installed on the machine (no download): Google Chrome, Chromium, Edge or Brave
in the usual places on macOS, Linux and Windows; `STAGEKIT_CHROME=/path/to/chrome` overrides. It
runs headless on a temporary profile with software WebGL (SwiftShader) and is always terminated.
