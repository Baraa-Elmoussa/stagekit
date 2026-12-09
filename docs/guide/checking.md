# Checking a deck

A deck can be wrong in ways Python cannot see: a paragraph too long for its box, an equation that
KaTeX cannot parse, a viewer that takes too long to draw. Three commands open the deck in a
headless Chrome and tell you:

| command | gives |
|---|---|
| `python -m stagekit check deck.py` | a JSON list of problems; exit code 1 when one is an error |
| `python -m stagekit shot deck.py --slide 2 --step 1 -o s.png` | a PNG of one slide state, and its report on stdout |
| `python -m stagekit sheet deck.py -o sheet.png` | one PNG with every slide and step, labelled `<slide>.<step>` |

They use the Chrome, Chromium, Edge or Brave already installed (`STAGEKIT_CHROME=/path` to choose
one), with software WebGL, and the `websockets` package of the `live` extra. Without them, `check`
still runs its static checks and says the headless part was skipped.

```python
# checked.py
"""A deck with one problem on purpose, checked and pictured from Python."""

import numpy as np

import stagekit as sk

deck = sk.Deck("Checked")
s = deck.slide("Too much text")
words = " ".join(["The thrust line must stay inside the arch."] * 14)
s.add(sk.Row(sk.Text(words, size=40, name="wordy"), sk.Plot((np.arange(5), np.arange(5) ** 2), name="curve")))
s = deck.slide("Fine")
s.add(sk.Text("This slide fits.", size=40, name="short"))

if __name__ == "__main__":
    problems = sk.check(deck)  # the same as: python -m stagekit check checked.py
    for p in problems:
        print(p["level"], p["kind"], f"slide {p['slide']}", p["element"], p["message"], sep=" | ")
    sk.sheet(deck, "checked-sheet.png", columns=2)  # every slide and step in one picture
    report = sk.shot(deck, slide=1, out="checked-1.png")  # one slide; the report of that slide
    print("ready in", report["ready_ms"], "ms; median redraw", report["frame_ms"], "ms")
```

`python -m stagekit check checked.py` prints:

```json
[
  {
    "level": "warn",
    "slide": 1,
    "step": 0,
    "element": "wordy",
    "kind": "overflow-y",
    "message": "content 724x756 px does not fit its box 724x678 px"
  }
]
```

The sheet shows the same thing: the last lines of `wordy` are cut off. Fix it (fewer words, a
smaller `size`, a larger weight for the text in the row) and check again until the list is empty.

## Reading the report

Each problem has a `level`, the `slide` (1-based) and `step` where it was seen, the `element`
name, a `kind` and a `message`. An `error` means the deck is broken; a `warn` means it works but
something is off. The same problem on several steps of a slide is reported once, at the first.

| kind | means | what to do |
|---|---|---|
| `source`, `script`, `build`, `schema`, `reference` | the file is missing, the script raised (the message gives the exception and the line: `deck.py failed (deck.py, line 12): TypeError: ...`), or the document is invalid (a dangling name, a bad value) | read the message: it names the element and lists valid values |
| `param` | a `--param` value is not valid for its parameter | the message gives the valid range or options |
| `live` | the deck has computed values; the check ran against a live server (or no headless check ran, with `--no-browser`) | give the deck its bake grid (`Deck(bake=...)`) or add `--bake` to check the static page |
| `bake` | baking failed (a function raised at some grid point) | the message gives the parameter values |
| `overflow-x`, `overflow-y` | content larger than its box; it is clipped (text, code, tables and equations are measured by what they draw, so a code line wider than its box is found) | shorten, resize, or give the element more room |
| `zero-size` | an element whose box has no width or height (it shows nothing) | give it room in the layout, or check its `at` |
| `outside-canvas` | a box placed with `at=` leaves the canvas | fix `at` |
| `console` | an error or warning in the page (KaTeX, a custom module, a missing file) | read the message |
| `payload`, `track-size`, `bake-grid` | the page is heavy | see [performance](../performance.md) |
| `frame-time`, `ready-time` | a redraw or the first drawing was slow | see below |
| `timeout`, `browser`, `webgl` | Chrome could not open the slide, or has no WebGL | check the Chrome install; raise `--timeout` |

Titles are checked too, as the element `__title`.

Elements need names to be found in the report. Unnamed elements get names like `text-3`, which
are stable but hard to trace: name the ones that matter.

## Decks with computed values

`check deck.py` on a deck with computed values and no bake grid runs them against a live server
started for the check, and warns with `live`. Each slide's report waits for the server's first
answer (at most 15 s, then an error), so slow functions are on the picture. To check the page you
will present, give the deck the grid you will build it with, once, in the script:
`Deck(..., bake={"rise": 29})` or `App(..., bake=...)`. `check`, `shot`, `sheet` and `build` then
all bake it the same way; `--bake rise=29` on the command line overrides it.

To look at another state of a parameter (its largest value, where geometry may leave the frame),
start it there: `python -m stagekit shot deck.py --param rise=2.0 -o high.png`; `--param` works on
`check` and `sheet` too.

## Shot mode

The tools open the page with `?shot=1#/<slide>/<step>`: no transitions, no tweens, no autoplay, the
state set at once. When everything on the slide has drawn (fonts, equations, images, every viewer
and plot), the page writes its report, which `shot` prints:

```json
{"stagekit": 1, "slide": 1, "step": 0, "ready_ms": 114.7, "frame_ms": 0.2, "overflow": [], "errors": []}
```

`ready_ms` is the time from the start of the runtime to that point. `frame_ms` is the median time
of 20 forced redraws of the slide's viewers and plots (`null` when the slide has none).

## Budgets

The design sets three budgets. `check` measures what it can and warns above its thresholds;
every threshold has a flag.

| budget | how stagekit measures it | default warning |
|---|---|---|
| 60 fps while scrubbing a 200-body pose track | `frame_ms` of each slide state | `--max-frame-ms 16.7` |
| a 10-slide static deck opens from disk in under 2 s | `ready_ms` of each slide state | `--max-ready-ms 3000` |
| a slider-to-pixels round trip under 100 ms in live mode | not measured by the tools | |
| page weight | base64 size of the document | `--max-total-mb 50`, `--max-slide-mb 20` |
| one track | its size | `--max-track-mb 10` |
| a bake grid | its number of samples | 1000 |

Two cautions. The headless Chrome renders with SwiftShader, on the CPU: its `frame_ms` is an
upper bound for a machine with a GPU, and a slow `frame_ms` there does not prove the deck is slow
on a laptop. And `ready_ms` is measured per slide from a fresh load, not for the whole deck.

To measure on the machine you present from, open the page in a normal browser, start the
performance recorder of its developer tools, and scrub the slider or play the time line. For the
live round trip, time your function in Python (it is usually most of it) and watch the WebSocket
frames in the developer tools' network panel.

## In a test suite

```bash
python -m stagekit check talk.py > problems.json || echo "talk.py has errors"
```

`check` exits with 1 only for errors. To fail on warnings too, read the JSON:
`sk.check(deck)` returns the same list in Python.
