# Plots

A `Plot` draws 2D *series* (lines, markers, filled areas) on linear or logarithmic axes. A series
can change with a parameter, and a plot can carry a *cursor*: a vertical line bound to a parameter
that moves when the parameter moves and sets the parameter when you drag it.

```python
# curves.py
"""A load-displacement curve whose cursor drives a second plot: the deflected shape at that increment."""

import numpy as np

import stagekit as sk

SPAN = 6.0  # m
P = np.linspace(0.0, 120.0, 41)  # load at each increment [kN]
u = P / 40.0 / (1.0 - P / 150.0)  # midspan deflection [mm], a softening response (made up)
rng = np.random.default_rng(3)
tests_u = np.linspace(2, 10, 9)
tests_P = 150 * tests_u / (tests_u + 3.75) + rng.normal(0.0, 3.0, tests_u.size)  # the same law, with scatter

x = np.linspace(0.0, SPAN, 61)
shapes = np.array([-ui * np.sin(np.pi * x / SPAN) for ui in u], dtype=np.float32)  # [S = 41, n = 61]

t = sk.Time("increment", frames=P.size, fps=10, label="Increment")
response = sk.Plot(
    sk.Series(u, 0.9 * P, kind="band", y2=1.1 * P, color="#dddddd", label="model +- 10 %"),
    sk.Series(u, P, name="model", label="model"),
    sk.Series(tests_u, tests_P, kind="scatter", size=10, name="tests", label="tests"),
    x="midspan deflection [mm]", y="load P [kN]", legend=True,
    cursor=t, cursor_x=sk.Track(t, u.astype(np.float32)), cursor_series="model", name="response",
)
shape = sk.Plot(
    sk.Series(x, sk.Track(t, shapes), kind="area", name="shape"),
    x="x [m]", y="deflection [mm]", yrange=(-12.0, 1.0), name="shape",
)

deck = sk.Deck("Linked plots")
s = deck.slide("Drag the cursor on the left", params={t: 30})
s.add(sk.Column(sk.Row(response, shape), sk.Controls(t), weights=[6, 1]))

if __name__ == "__main__":
    deck.save("curves.html")
```

## Series

`sk.Series(x, y, kind=...)` holds one data set. The four kinds:

| kind | draws | needs |
|---|---|---|
| `line` | a polyline through the points | `x`, `y` |
| `scatter` | a marker at each point (`size` in px, default 6) | `x`, `y` |
| `area` | a line filled down to `y = 0` | `x`, `y` |
| `band` | the region between `y` and `y2` | `x`, `y`, `y2` |

`x`, `y` and `y2` are arrays of the same length (stored as float32), or tracks. Other options:
`name` (unique in the plot; the cursor refers to it), `label` (shown in the legend when
`legend=True`; a series without a label is left out), `color`, `width`, `dashed`.

A series without `color` takes the theme colour `series-k`, where `k` is its position in the plot
(1 to 6, then again from 1). The band above comes first, so the model line is `series-2`. Give
colours when the order of series would otherwise decide them.

A plot also accepts shorter forms: an `(x, y)` tuple or an `[n, 2]` array (a line series), a
dict of `Series` arguments, or a list of these.

## Axes

`x=` and `y=` are the axis labels. Without `xrange`/`yrange`, an axis spans the extent of all the
data, with 5 % padding; for a series with a track, every sample counts, so the axes do not jump
while it plays. Fix a range when the extent is not what you want to show, as for the deflected
shape here. `xscale="log"` and `yscale="log"` give logarithmic axes (only positive values are
drawn on them).

## Series that change

A track as `x`, `y` or `y2` holds one array per sample: `shapes` above has shape `[41, 61]`, one
deflected shape per increment. The plot draws the sample at the current value of the parameter,
interpolated between samples. A computed value can also return series (see
[parameters](parameters.md)): `sk.Plot(sk.computed(curve, rise=rise))`, where `curve` returns a
`Series` or a list of them.

## The cursor

`cursor=t` draws a vertical line at the current value of `t`. On its own, the line sits at
`x = t`, which suits a plot whose x axis *is* the parameter (load against increment, thrust
against rise).

When the x axis is something else, give `cursor_x`: a track over the same parameter that says
where the line is at each sample. Here it is the deflection at each increment, so the line runs
along the deflection axis while `t` counts increments. `cursor_series="model"` draws a dot where
the line meets that series. The line and the dot are drawn in the theme's `cursor` colour (the
foreground colour unless you set it), so they never look like one of the series. `cursor_series`
may also name a series that a computed value returns, `Series(..., name="M")`: the name is checked
when the page is baked (and, live, the page warns if it never appears). An unnamed series of a
computed item is called `d<i>-series-<n>` (`i` its position among the plot's items, from 0), so
name the ones the cursor follows.

The cursor works both ways. Dragging it sets the parameter: directly when `cursor_x` is not given,
otherwise to the increment whose `cursor_x` value is nearest to the pointer. Everything bound to
the parameter follows: the deflected shape on the right, a play button, and a viewer of rigid
bodies if the deck has one (`examples/03_mechanism.py` drives a collapse mechanism this way).
When the cursor has keyboard focus (Tab to it), the left and right arrows step the parameter
(shift: ten at a time) and Home and End go to its ends.

## Where a slide starts

`deck.slide(..., params={t: 30})` sets parameters when the slide is entered, before its steps.
Here the deck opens at increment 30 rather than at 0. A step can then move the parameter:
`s.step(increment=t.end, duration=3)` plays the remaining increments over three seconds, and going
back plays them in reverse.

## Plots and steps

These plot props can be set by a step: `x`, `y` (axis labels), `xrange`, `yrange` (they tween),
and `legend`. The series themselves change through parameters, not through steps.

```python
# fragment: zoom the axes of the response plot onto the first part of the curve
s.step(response.set(xrange=(0.0, 4.0), yrange=(0.0, 80.0)), duration=1.0)
```
