# Shapes

A *shape* is a box, an ellipse, a brace, a line, an arrow, a polygon, a callout or a highlight,
drawn as SVG in the colours of the theme. Shapes are for diagrams on a slide: a load path, a
beam with its supports, a frame around the term of an equation you are talking about. They are
one element, `Shape(kind, ...)`, with a helper per kind:

| helper | kind | placed by | takes layout space |
|---|---|---|---|
| `Box(text, at=, radius=)` | `rect` | a layout slot, or `at=[x, y, w, h]` | yes, unless `at` is given |
| `Ellipse(text, at=)` | `ellipse` | a layout slot, or `at` | yes, unless `at` is given |
| `Brace(text, direction=, at=)` | `brace` | a layout slot, or `at` | yes, unless `at` is given |
| `Line(points, head=)` | `line` | its points, in canvas px | no |
| `Arrow(points, head=)` | `arrow` | its points, in canvas px | no |
| `Polygon(points)` | `polygon` | its corners, in canvas px | no |
| `Callout(text, target, at=)` | `callout` | `at`, the box of its text (required) | no |
| `Highlight(around, pad=)` | `highlight` | the box of what it frames | no |

The first three are *box kinds*: they fill a box like any element. The others are *canvas kinds*:
they are drawn over the slide, in canvas coordinates, and the layout does not see them.

## Drawing a diagram

```python
# shapes.py
"""A beam drawn with shapes placed in canvas px, and a chain of shapes placed by a layout."""

import stagekit as sk

deck = sk.Deck("Shapes")

# 1. shapes placed by hand: box kinds take at=[x, y, w, h], canvas kinds take points
s = deck.slide("A simply supported beam")
beam = sk.Box(at=[300, 420, 1000, 60], fill="#ececec", name="beam")
pin = sk.Polygon([(330, 480), (290, 550), (370, 550)], fill="#ffffff", name="pin")
roller = sk.Polygon([(1270, 480), (1230, 550), (1310, 550)], fill="#ffffff", name="roller")
ground = sk.Line([(240, 556), (1360, 556)], dashed=True, name="ground")
loads = [sk.Arrow([(x, 280), (x, 410)], name=f"load{k}") for k, x in enumerate(range(340, 1261, 115))]
top = sk.Line([(340, 280), (1260, 280)], name="top")
span = sk.Brace("$L = 6$ m", direction="down", at=[300, 580, 1000, 110], name="span")
w = sk.Ellipse("$w$", at=[1340, 230, 100, 100], name="w")
s.add(beam, pin, roller, ground, *loads, top, span, w)

# 2. box kinds fill layout slots; a Connector joins them wherever the layout puts them
s = deck.slide("From load to support")
load = sk.Box("Self-weight $w$", radius=12, name="load")
member = sk.Ellipse("Beam", name="member")
support = sk.Box("Reactions $R_A$, $R_B$", radius=12, dashed=True, name="support")
note = sk.Text("The connectors follow the boxes: change the gap or the weights and they still meet.", size=28)
s.add(sk.Column(sk.Row(load, member, support, gap=160), note, weights=[2, 1]))
s.add(sk.Connector(load, member), sk.Connector(member, support))

if __name__ == "__main__":
    deck.save("shapes.html")
```

The first slide is a beam on a pin and a roller under a uniform load, with a brace under the
span; the second is three shapes in a row joined by two arrows.

What to notice:

- **Canvas coordinates.** `points` and `at` are logical px from the top left corner of the
  canvas (1600 x 900 by default), y down: the same coordinates as `at` on any element. They are
  not measured from the slide box, so a title bar does not move them.
- **Box kinds in a layout.** A `Box`, `Ellipse` or `Brace` without `at` fills its layout slot,
  across the row or column too, as a viewer does. Shapes in a layout do not know where they will
  be, so join them with a `Connector`, which follows the boxes; an `Arrow` has fixed points.
- **Canvas kinds belong to the slide.** A line, an arrow, a polygon, a callout or a highlight is
  drawn in canvas coordinates wherever it is added; inside a `Row` or `Column` placed with `at`
  it would be offset by the container's box, so Python refuses it there
  (`ValueError: Arrow('a') is a canvas shape ... add it to the slide itself`).
- **Text.** `text` is Markdown with inline math, centred in the box (in the rectangle inscribed
  in an ellipse). `size` and `color` default to the theme's `font-size` and `fg`. A brace draws
  its curl along the edge opposite to `direction` and puts the text beyond its tip. Text that does
  not fit is clipped, and `check` reports it as `overflow-x` or `overflow-y`.
- **Colours.** The outline is the theme's `fg`, its width the theme's `line-width`, and there is
  no fill, unless you give `stroke`, `stroke_width` or `fill`. Colours are `#rrggbb` or
  `#rrggbbaa`. A highlight is outlined in the theme's `accent`.
- **Heads.** An `Arrow` has a head at its last point (`head="end"`); `head` may be `start`,
  `both` or `none`. A `Line` takes the same props, with `head="none"` by default.
- **What is on top.** Canvas shapes are drawn above the content laid out by the slide; among
  canvas shapes and elements placed with `at`, the one added later is on top; connectors are drawn
  above all of them.

Each kind takes only the props that make sense for it:

| prop | kinds | meaning |
|---|---|---|
| `text`, `size`, `color` | rect, ellipse, brace, callout | Markdown text, its size in px, its colour |
| `fill` | rect, ellipse, polygon, callout, highlight | fill colour; `None`: no fill |
| `stroke`, `stroke_width`, `dashed` | all | outline colour, width in px, dashes |
| `progress` | all | fraction of the outline drawn, 0 to 1 (a callout: of its leader) |
| `rotation` | rect, ellipse, brace, line, arrow, polygon | degrees, clockwise, about the centre of the box or of the points |
| `radius` | rect, callout, highlight | corner radius in px |
| `head` | line, arrow | `end`, `start`, `both`, `none` |
| `direction` | brace | where the tip points: `down`, `up`, `left`, `right` |
| `target` | callout | what the leader points at |
| `around`, `pad` | highlight | what the frame surrounds, and the gap in px |

Another prop is refused with the list of the right ones:
`Shape("line", points=..., radius=4)` raises
`ValueError: Line: 'radius' does not apply to a line; props of a line: points, stroke, ...`, and
`Brace(fill=...)` is a `TypeError` that lists the keywords of a brace. `python -m stagekit api Box`
(or `Arrow`, `Callout`, ...) gives each helper's arguments.

## Callouts and highlights

A callout and a highlight point at something else on the slide. They take an *anchor*, the same
anchors a `Connector` takes: an element, an element's name, `(element, part)` for a part of it
(a line number of a `Code`, an id inside an `Svg`, a term of an `Equation`, the name of an object,
a body or a label of a `Viewer`), or a dict `{"element": ..., "point": [x, y, z]}` for a 3D point
of a viewer. A callout's target may also be a point `(x, y)` of the canvas.

```python
# anchors.py
"""Callouts and highlights anchored to an equation term, a code line, a text, a viewer label and a point."""

from compas.geometry import Box
from compas.geometry import Frame

import stagekit as sk

deck = sk.Deck("Anchors")

# 1. parts of elements: a term of an Equation, a line of a Code, a whole Text
s = deck.slide("The thrust of a parabolic arch")
eq = sk.Equation(r"{{H}} = \frac{ {{w}} \, {{L}}^2 }{ 8 \, {{f}} }", size=60, name="eq")
code = sk.Code(
    "def thrust(w, span, rise):\n    return w * span**2 / (8 * rise)\n\nH = thrust(25.0, 12.0, 3.0)  # 150 kN",
    line_numbers=True,
    size=28,
    name="code",
)
remark = sk.Text("Halve the rise and the thrust doubles.", size=32, name="remark")
s.add(sk.Column(eq, code, remark, weights=[2, 2, 1]))
on_h = sk.Highlight((eq, "H"), pad=10, radius=6, name="on_h")
on_line = sk.Highlight((code, 2), pad=4, name="on_line")
on_remark = sk.Highlight(remark, dashed=True, name="on_remark")
rise = sk.Callout("the rise of the arch", (eq, "f"), at=[1120, 150, 360, 80], radius=8, name="rise")
s.add(on_h, on_line, on_remark, rise)

# 2. a label of a viewer and a point of the canvas; the callout follows the label as the camera moves
blocks = {f"b{k}": Box(1.0, 0.6, 0.4, frame=Frame([0.15 * k, 0, 0.2 + 0.4 * k])) for k in range(5)}
top = sk.label("top block", [0.6, 0.0, 2.0], name="top")
view = sk.Viewer(blocks, top, view="front", at=[100, 160, 800, 680], name="view")
s = deck.slide("A stack of five blocks")
to_label = sk.Callout("Its centre of mass", (view, "top"), at=[1100, 220, 360, 90], radius=8, name="to_label")
to_point = sk.Callout("The toe of the base", (500, 780), at=[1100, 640, 360, 90], radius=8, name="to_point")
s.add(view, to_label, to_point)
s.step(view.set(camera={"target": [0.6, 0.0, 1.8], "zoom": 2.0}), duration=1.2)

if __name__ == "__main__":
    deck.save("anchors.html")
```

- **A callout** is a box at `at` with its text, and a leader, a straight line without a head,
  from the middle of the side of the box that faces the target to the target. `at` is required:
  a callout takes no layout space, so it must be told where its text goes
  (`Callout: a callout needs at=[x, y, w, h], ...` otherwise). Its box has no fill unless you give
  one; give it the slide's background, `fill=deck.theme.tokens["bg"]` (`"#ffffff"` in the light
  theme), when the leader or the box crosses other content.
- **A highlight** is a rectangle around the box of its anchor, `pad` px out on every side, rounded
  by `radius`. Around a whole `Text` it frames the lines of text, not the layout cell; around a
  part of a `Code`, an `Equation` or an `Svg` it frames that part (the term `H`, line 2 of the
  code). Around a label of a `Viewer` it frames the label's text; around an object or a body, the
  box of its bounding box as the camera shows it (posed, cut to the viewer). A 3D point is a
  point: the highlight is then a square of side `2 * pad` centred on it.
- **Hidden targets.** While the element a highlight frames, or the element a callout points at,
  is hidden (before its `enter`, after its `exit`, or `visible=False`), the highlight draws no
  frame and the callout no leader (its box and text stay).
- **They follow.** Both measure their anchor again whenever the slide changes: a step, an effect,
  a layout change, a morph, and the camera of a viewer. On the second slide the first callout stays
  on the label while the camera zooms in, and the second stays on its canvas point, which the
  zoom has moved away from the toe: point at the viewer, not at the canvas, when the camera moves.
- **Checking.** A callout's text is checked like a text in the box `at`. The other canvas shapes
  are not checked: a line drawn off the canvas is not reported.

## Moving shapes

Every prop of a shape that is drawn can be set by a step and bound to a parameter. Numbers,
colours, `at` and `points` tween; `text`, `dashed` and `head` switch. `kind`, `direction`,
`target` and `around` are fixed.

```python
# moving.py
"""Shapes that move: steps on their props, an outline drawn on, and points bound to a slider."""

import numpy as np

import stagekit as sk

deck = sk.Deck("Moving shapes")

# 1. steps on shape props: draw an arrow on, move and recolour a block
s = deck.slide("A block on a slope")
slope = sk.Polygon([(200, 760), (1400, 760), (200, 160)], fill="#f4f4f4", name="slope")
block = sk.Box(at=[422, 205, 160, 100], rotation=26.57, fill="#ffffff", name="block")  # on the slope
push = sk.Arrow([(623, 215), (863, 335)], stroke_width=4, progress=0, name="push")
s.add(slope, block, push)
s.step(push.set(progress=1), duration=0.6, ease="linear")  # draws the arrow from its tail to its head
s.step(block.set(at=[1002, 495, 160, 100], fill="#d55e00"), push.set(opacity=0), duration=1.5)

# 2. points bound to a parameter: a cantilever deflects as the load grows
load = sk.Slider("load", 0.0, 10.0, value=0.0, step=0.5, label="Tip load [kN]")
x = np.linspace(0.0, 1.0, 21)
loads = np.linspace(0.0, 10.0, 11)
# the deflected axis in canvas px, drawn 12 px down per kN at the tip: one [21, 2] polyline per load
axes = np.array([np.column_stack([300 + 1000 * x, 450 + 6 * q * x**2 * (3 - x)]) for q in loads])  # [11, 21, 2]
arrows = np.array([[[tx, ty - 60 - 12 * q], [tx, ty - 6]] for (tx, ty), q in zip(axes[:, -1], loads)])  # [11, 2, 2]
s = deck.slide("A cantilever under a tip load")
beam = sk.Line(sk.Track(load, axes), stroke_width=6, name="beam")
force = sk.Arrow(sk.Track(load, arrows), stroke_width=3, name="force")
wall = sk.Box(at=[240, 330, 60, 240], fill="#d4d4d4", name="wall")
s.add(wall, beam, force, sk.Controls(load, at=[300, 720, 600, 100]))
s.step(load=10.0, duration=2.0)

if __name__ == "__main__":
    deck.save("moving.html")
```

- **Drawing on.** `progress` is the fraction of the outline that is drawn. Start a shape at
  `progress=0` and step it to 1: the arrow above grows from its tail, and its head rides on the
  end of the drawn part. A rect and a highlight start at the top left corner and run clockwise, an
  ellipse starts at its top, a brace runs from one end to the other, a line or an arrow from its
  first point, a polygon from its first corner round to it again; a callout draws its box at once
  and its leader from the box towards the target. Fill and text do not wait for the outline: give
  the shape an enter effect, or its `opacity`, when they should ([timing](timing.md)).
- **Moving.** A step on `at` moves a box kind (here the block slides along the slope, keeping its
  `rotation`); a step on `points` moves a line, an arrow or a polygon. `at` may also be a `Track`
  of boxes, a parameter or a computed value, on any element: it is then placed where the value
  says and moves with it. A list of points tweens
  point by point when both lists have the same length, and switches otherwise; `at` switches
  when one side is `None` (an element leaving its layout slot jumps).
- **Colours.** `fill` and `stroke` tween in sRGB. A fill from `None` to a colour switches at the
  start of the step: to fade a fill in, start from the same colour with alpha `00`
  (`fill="#d55e0000"`).
- **Bound to a parameter.** `points`, `at`, `text`, `fill`, `stroke`, `stroke_width`, `rotation`,
  `progress`, `opacity` and `visible` take a parameter, a `Track` or a computed value, as other
  element props do ([parameters](parameters.md)). Points over a parameter are a `Track` of shape
  `[S, P, 2]`: one polyline of `P` points per sample. The slider moves the cantilever by hand,
  and the step plays the same parameter from 0 to 10 kN over two seconds.
- **Morph.** Shapes pair by name across slides like any element: their box moves and fades. Their
  own props (points, colours, progress) do not tween across slides; a highlight is not moved by
  the morph but follows its anchor by itself.

Effects (`fade`, `fly`, `zoom`, `wipe`, `pulse`, `flash`) work on shapes as on other elements;
see [timing](timing.md), and [limits](../limits.md) for what they do to callouts and highlights.
