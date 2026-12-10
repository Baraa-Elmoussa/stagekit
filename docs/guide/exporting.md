# Exporting

The page written by `save()` or `build` is the presentation itself: everything works in it. For
the cases where a page is not what is needed (a handout, a talk recorded for a website, a file
for a conference's slide computer), three exports turn a deck into other files:

| export | gives | keeps | loses |
|---|---|---|---|
| `pdf` | one page per position, or per slide | text, equations, code, SVG, plots and shapes as vectors (text can be selected and searched); viewers and videos as pictures | motion, interaction, notes |
| `video` | `.mp4`, `.webm`, `.gif`, or PNG frames | everything that plays: transitions, steps, effects, Time parameters, videos, `advance` | interaction, notes |
| `pptx` | one PowerPoint slide per position, or per slide | the look, as one picture per slide; the notes as speaker notes; the title as the picture's alt text | text as text, motion, interaction; nothing is editable in PowerPoint |

All three open the deck in the Chrome installed on the machine, as `shot` does
([checking](checking.md)), and take the same inputs: a script, a document `.json`, a static page,
a folder export or the URL of a live server.

## From the command line

```bash
python -m stagekit pdf timing.py -o timing.pdf                     # a page per position
python -m stagekit pdf timing.py -o handout.pdf --steps last       # a page per slide
python -m stagekit video timing.py -o timing.mp4                   # needs ffmpeg
python -m stagekit video timing.py -o slide1.gif --slide 1 --fps 15 --scale 0.5
python -m stagekit pptx timing.py -o timing.pptx                   # needs the pptx extra
```

`timing.py` is the deck of [timing](timing.md). The output defaults to the script's name with the
right extension. Each command takes `--bake` and `--param NAME=VALUE`, as `shot` does, and uses
the deck's own bake grid when it has one. The [command line](../cli.md) page lists every option.

## From Python

```python
# export.py
"""The deck of timing.py as PDF, video and PowerPoint files, written from Python."""

from timing import deck

import stagekit as sk

if __name__ == "__main__":
    sk.pdf(deck, "timing.pdf")  # a page per position
    sk.pdf(deck, "timing-handout.pdf", steps="last")  # a page per slide, at its last position
    sk.video(deck, "timing.mp4")  # needs ffmpeg
    sk.video(deck, "timing.gif", fps=15, scale=0.5)
    sk.pptx(deck, "timing.pptx")  # needs the pptx extra
```

`sk.pdf`, `sk.video` and `sk.pptx` take a `Deck` or an `App` (or any input the commands take)
and return the path written. `--from` and `--to` are `start=` and `end=` in Python. There is no
`param=`: to export another state of a parameter from Python, change its `value=`.

## PDF

`pdf` prints the runtime's print page: one page for every position of every slide
(`--steps all`, the default), or one per slide at its last position (`--steps last`), for a
handout. The page is the canvas, 1600 x 900 px = 1200 x 675 pt by default, without margins. Each
page shows the state of its position, elements hidden by their effects included. Text stays text;
viewers and videos are pictures, at `--scale` device pixels per px (default 1: raise it for sharper
3D views in a printed handout). Speaker notes are not printed. The deck above gives four pages,
one per position of its one slide.

## Video

`video` plays the deck as a presenter would, on a clock of its own: the page is driven frame by
frame, so every frame shows exactly the state at its time, however long it takes to draw. The
recording:

1. opens the first position as the deck does when it is opened there: position 0 of a slide is
   entered, so its stop 0 (the slide's opening build) plays, without a transition; a later
   position is shown finished. It then holds it for `--hold` seconds (default 1);
2. then plays each next position as the key would (the transition, the stop, effects, Time
   parameters, videos, and an `advance` wait with the next slide when a slide goes on by itself),
   at `--fps` frames per second (default 30), until it has finished;
3. and holds each position `--hold` seconds. The last position of a deck that plays by itself
   (its last slide has an `advance`, as `apply_timings(..., advance=True)` gives) is held that long
   instead when it is longer: the time rehearsed there. A deck that loops stops where it wraps.

The timing deck gives a video of about 8 s: its stop 0 of 1.6 s played on entering the slide,
four holds of one second, and its stops of 1.0, 0.9 and 0.4 s.

| option | does |
|---|---|
| `--slide S` | only slide `S` (its number or its name), from its position 0 to its last |
| `--from P`, `--to P` | the first and last position: a slide (`3`, or its name) or a slide and position (`3.1`) |
| `--fps`, `--scale` | frames per second; device pixels per px (`--scale 0.5` gives 800 x 450 frames) |
| `--hold` | seconds held at each position once it has played |
| `--seconds N` | for a slide that plays a Time parameter: at least `N` seconds at each position, and the Time parameters of each slide are started on entering it, as their play buttons would |
| `--frames DIR` | PNG frames `DIR/frame-000001.png`, ...; needs no ffmpeg |

`--slide S` and a `--from` at a slide's position 0 record that slide's entrance (its stop 0),
without the transition from the slide before; start on the slide before (`--from 2.3`) to record
the transition too.

The format follows the extension: `.mp4` (H.264), `.webm` (VP9), `.gif` (with a palette of its
own). They are written by `ffmpeg`, the one on `PATH` or the one `STAGEKIT_FFMPEG` points at.
Without it the command stops and says how to install it (`brew install ffmpeg`,
`sudo apt install ffmpeg`, `winget install ffmpeg`), or to use `--frames`.

For an animation of a mechanism on a `Time` parameter (`examples/03_mechanism.py`), `--seconds`
sets how long it plays:

```bash
python -m stagekit video examples/03_mechanism.py -o mechanism.gif --seconds 4 --scale 0.5 --fps 15
```

## PowerPoint

`pptx` writes one PowerPoint slide per position (`--steps all`) or per slide (`--steps last`),
each holding one picture that fills it: a screenshot of the position at `--scale` device pixels
per px (default 2, so a 1600 x 900 canvas gives 3200 x 1800 pictures). The PowerPoint slide has
the canvas's proportions (13.333 x 7.5 in for 16:9). The stagekit slide's notes become the
speaker notes as plain text (the Markdown's emphasis and code marks go, links become
`text (url)`, list items stay one per line, math stays as written), and its title the picture's
alternative text ("Talk, slide 1" for a slide without a title). The file is for presenting from a computer
that has only PowerPoint: nothing in it moves or can be edited.

It needs `python-pptx`, the optional extra: `python -m pip install "stagekit[pptx]"`. Without
it, the command says so.

## Decks with computed values

A deck with a bake grid (`Deck(..., bake=...)` or `--bake`) is baked as for a static page. A deck
with computed values and no bake grid is served live from your script while it is exported, as for
`shot`: every page, picture and frame waits for the values of its own parameter values (15 s at
most, then an error), so a video of a step that moves a slider shows the function's answer in
every frame.

## Sizes and times

The numbers measured for 0.2.0 ([performance](../performance.md)):

- A video takes longer than it plays: `python -m stagekit video examples/06_presenting.py`,
  32.4 s of video at 30 fps (973 frames of 1600 x 900, H.264), took 42 to 45 s for the whole
  command, 1.3 to 1.4 wall seconds per second of video, on an Apple M4 Pro. Viewers are drawn by
  software WebGL in the headless Chrome, so a deck with large 3D scenes takes longer per frame.
- `pdf` prints a static deck from one page load, every position at once (a live deck: one load
  per position). `pptx` loads each position on its own and takes a screenshot, as `sheet` does,
  and its pictures are PNG files of 3200 x 1800 px at the default scale; `--scale 1` gives a
  quarter of the pixels.
- For comparison, a static page carries the runtime: 1.65 MB with one empty slide.
