# Extending stagekit

Three ways to go beyond the built-in elements, from the lightest to the heaviest:

1. a **theme**: every colour, font, size and duration is a token you can override;
2. a **converter**: teach the `Viewer` to draw your own Python type;
3. a **`Custom` element**: your own JavaScript, running in a box on the slide.

None of them needs a change to stagekit or a Node toolchain.

## Your own geometry type: `register_converter`

```python
# mytheme.py
"""A private theme, kept in your own project, not in stagekit."""

import stagekit as sk

THEME = sk.Theme(
    "dark",
    font_body="Georgia, 'Times New Roman', serif",
    accent="#e0a030",
    title_size=48,
    viewer_face="#3a3f44",
    series_1="#e0a030",
)
```

```python
# truss.py
"""Your own geometry type drawn by a Viewer through register_converter, in a theme kept outside stagekit."""

from dataclasses import dataclass

import numpy as np
from mytheme import THEME  # mytheme.py sits next to this script

import stagekit as sk
from stagekit.scene import lines_object
from stagekit.scene import points_object


@dataclass
class Truss:
    """Nodes [n, 3], bars [m, 2] (node indices) and the sign of each bar's axial force (tension > 0)."""

    nodes: np.ndarray
    bars: np.ndarray
    forces: np.ndarray


def truss_objects(truss, name, **options):
    """Scene objects of a truss: bars in tension, bars in compression, and the nodes."""
    tension = truss.forces > 0
    return [
        lines_object(f"{name}-tension", truss.nodes, truss.bars[tension], color="#d55e00", width=3),
        lines_object(f"{name}-compression", truss.nodes, truss.bars[~tension], color="#56b4e9", width=3),
        points_object(f"{name}-nodes", truss.nodes, size=8),
    ]


sk.register_converter(Truss, truss_objects)

# a Pratt truss of six panels under gravity loads
n = 6
nodes = np.array([[i, 0, 0] for i in range(n + 1)] + [[i, 0, 1] for i in range(1, n)], dtype=float)
bars, forces = [], []


def top(i):
    return n + i  # the top node above bottom node i


def bar(a, b, sign):
    bars.append([a, b])
    forces.append(sign)


for i in range(n):
    bar(i, i + 1, +1)  # bottom chord
for i in range(1, n - 1):
    bar(top(i), top(i + 1), -1)  # top chord
for i in range(1, n):
    bar(i, top(i), -1)  # verticals
bar(0, top(1), -1)  # end posts
bar(n, top(n - 1), -1)
for i in range(1, n // 2):
    bar(top(i), i + 1, +1)  # diagonals, sloping down towards midspan
for i in range(n // 2 + 1, n):
    bar(top(i), i - 1, +1)

truss = Truss(nodes, np.array(bars), np.array(forces))
note = sk.Text("Bottom chord and diagonals in tension; top chord, end posts and verticals in compression.", size=28)
deck = sk.Deck("Truss", theme=THEME)
deck.slide("A Pratt truss").add(sk.Row(sk.Viewer(truss, view="front", name="truss"), note, weights=[3, 1]))

if __name__ == "__main__":
    deck.save("truss.html")
```

`register_converter(match, func)` takes a class (matched with `isinstance`) or a predicate
`match(item) -> bool`, and a function `func(item, name, **options)` that returns a list of
scene objects. Later registrations win, so you can also replace how a COMPAS type is drawn.

- `name` is a unique name for the item in its viewer; derive the names of several objects from it
  (`f"{name}-tension"`), so that two trusses in one viewer do not clash.
- `options` holds the viewer's conversion options (`feature_angle`, `mesh_edges`) and whatever
  `sk.styled(truss, ...)` gave. `color`, `opacity` and `visible` given with `styled` are applied
  to the returned objects afterwards.
- The scene-object factories are in `stagekit.scene`: `mesh_object`, `lines_object`,
  `points_object`, `arrows_object`, `label_object`, `bodies_object`. For a mesh it is simpler to
  return `stagekit.scene.to_scene_objects([sk.styled((vertices, faces), name=name)])`, which welds
  vertices, triangulates n-gons and classifies the edges for you.
- Register the converter before the deck is built (`save`, `build`, `check`). A converter for a
  type with `to_vertices_and_faces()` or `elements()` is not needed: those are drawn already.

## Themes

A *theme* is a complete set of tokens: two fonts, text sizes, the foreground, background, muted,
accent (a plain blue by default), plot cursor, surface and border colours, the opacity of dimmed
things, paddings and gaps, the two transition durations, the viewer colours and edge width, six
plot series colours, and the colour and size of the presenter's laser pointer and pen. The plot cursor (`cursor`) follows the foreground colour unless you set it. The full
list, with both default values, is in section 8 of the [contract](../contract.md#8-theme).

`sk.Theme(base, **tokens)` starts from `"light"` or `"dark"` and overrides tokens. Keyword names
use `_` for the `-` of token names (`font_body` sets `font-body`). Colours are `"#rrggbb"`,
lengths are logical px, durations are seconds. An unknown token is an error that lists the valid
ones. `Deck(theme=...)` and `App(theme=...)` take a `Theme`, `"light"`, `"dark"`, or a dict
`{"base": "dark", "accent": "#e0a030", ...}`.

**Keep a private theme outside the package.** stagekit ships a plain default on purpose. Put your
group's or your conference's look in your own project: a module like `mytheme.py` above, or a
JSON file of tokens loaded with `sk.Deck(theme={"base": "light", **json.load(open("theme.json"))})`.
Nothing in stagekit has to change, and the page carries the resolved tokens, so a deck looks the
same on every machine.

Element props that are `null` by default mean "the theme token": `Text(size=None)` is the theme's
`font-size`, `Series(color=None)` is `series-k`, a mesh without `color` is `viewer-face`, a shape
without `stroke` is `fg` (a highlight: `accent`). Set them only where one element must differ from
the rest.

## Your own element: `Custom`

```python
# gauge.py
"""A Custom element: a small ES module that reads and sets a parameter."""

import stagekit as sk

MODULE = """
export function render({ model, el }) {
  el.style.fontFamily = "var(--sk-font-body)";
  const label = document.createElement("div");
  label.style.cssText = "margin-bottom: 16px; font-size: 32px; color: var(--sk-fg)";
  const track = document.createElement("div");
  track.style.cssText = "height: 40px; background: var(--sk-surface); border: 1px solid var(--sk-border)";
  const bar = document.createElement("div");
  bar.style.height = "100%";
  const reset = document.createElement("button");
  reset.textContent = "Back to the design value";
  reset.style.cssText = "margin-top: 16px; font-size: 24px";
  reset.onclick = () => model.set("ratio", model.get("design"));
  track.append(bar);
  el.append(label, track, reset);

  const draw = (ratio) => {
    bar.style.width = `${100 * Math.min(ratio, 1)}%`;
    bar.style.background = ratio > 1 ? "#d55e00" : "var(--sk-accent)";
    label.textContent = `${model.get("member")}: utilisation ${ratio.toFixed(2)}`;
  };
  draw(model.get("ratio"));
  return model.on("ratio", draw);  // the unsubscribe function doubles as the cleanup
}
"""

ratio = sk.Slider("ratio", 0.0, 1.5, value=0.8, step=0.01, label="Utilisation")
gauge = sk.Custom(MODULE, data={"member": "Column C3", "design": 0.8}, params=[ratio], name="gauge")
deck = sk.Deck("Custom element")
deck.slide("A gauge written in JavaScript").add(sk.Column(gauge, sk.Controls(ratio), weights=[3, 1]))

if __name__ == "__main__":
    deck.save("gauge.html")
```

The module is ES module source (a string, or a `pathlib.Path` to a `.js` file). It exports
`render({model, el})`: `el` is the element's box, and `model` has three methods:

| method | does |
|---|---|
| `model.get(key)` | the current value of a listed parameter, or of a key of `data` |
| `model.set(key, value)` | sets a listed parameter (everything bound to it follows) or a `data` key |
| `model.on(key, callback)` | calls `callback(value)` on each change; returns a function that unsubscribes |

`render` may return a cleanup function, called when the element is removed from the page. The
module may only use
the parameters listed in `params=` and the keys of `data`; any other key is an error that names
the valid ones. Use the `--sk-<token>` CSS variables (`var(--sk-accent)`) to follow the theme.

The module runs with full access to the page: it is your code, loaded from the page itself, with
nothing fetched from the network unless it fetches it. Errors it throws appear in the `check`
report. Keep browser default margins in mind: a `<p>` or `<h1>` with its default margin can make
`check` report an overflow of the box; set `margin: 0` or use `<div>`. To show something again
after hiding it, clear the style (`el.style.visibility = ""`) instead of writing `visible`: an
explicit `visible` would draw through a slide that is not shown (the engine prevents it, and
`check` reports it as an error).

A `Custom` element cannot be set by steps (only `visible`, `opacity` and `at` can), but a step can
set one of its parameters, and the module hears it through `model.on`.
