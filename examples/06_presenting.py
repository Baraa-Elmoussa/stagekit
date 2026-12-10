"""What 0.2 adds to a talk: shapes, timed builds, effects, and the presenter's tools.

Six slides on how a masonry arch carries its weight. A diagram of boxes and arrows builds itself
by ``with`` / ``after`` chains: boxes fly, zoom and wipe in, arrows draw on (their ``progress``),
and one box pulses (an emphasis). Highlights frame a term of an equation and a line of code; a
callout points at a label of a 3D viewer and follows it while the camera moves. One slide plays
by itself and goes on (``advance``). Every slide has a planned ``time`` (the presenter view shows
how far ahead or behind the talk is) and speaker notes.

    python 06_presenting.py                     # writes presenting.html; n opens the presenter view
    python -m stagekit video 06_presenting.py   # the talk as it plays, to presenting.mp4

Keys: right / left step, n presenter view, l laser, p pen, b / w blank screen, Escape leaves them.
"""

import numpy as np

import stagekit as sk

FACES = [[3, 2, 1, 0], [5, 6, 7, 4], [1, 5, 4, 0], [2, 6, 5, 1], [3, 7, 6, 2], [0, 4, 7, 3]]


def voussoirs(blocks=9, radius=2.0, thickness=0.35, depth=0.8):
    """The blocks of a semicircular arch as ``(vertices, faces)``, named v0, v1, ... from the left."""
    angles = np.linspace(np.pi, 0, blocks + 1)
    inner, outer = radius - thickness / 2, radius + thickness / 2
    out = {}
    for i, (a, b) in enumerate(zip(angles[:-1], angles[1:])):
        xz = [(r * np.cos(t), r * np.sin(t)) for r, t in [(inner, a), (outer, a), (outer, b), (inner, b)]]
        vertices = [[x, -depth / 2, z] for x, z in xz] + [[x, depth / 2, z] for x, z in xz]
        out[f"v{i}"] = (vertices, FACES)
    return out


deck = sk.Deck("How an arch stands")
# colours come from the deck's theme (a dark theme gives dark fills): nothing is hard-coded here
colour = deck.theme.tokens

# 1. title: stop 0 plays when the slide is entered ----------------------------------------------
s = deck.slide(time=20, notes="Welcome. The title builds itself: nothing to click yet.")
heading = sk.Text("# How an arch stands", align="center", size=56, at=[200, 300, 1200, 120], name="heading")
sub = sk.Text(
    "Load, thrust and reactions, told with shapes and timed steps.",
    align="center",
    size=32,
    at=[200, 440, 1200, 60],
    name="sub",
)
s.add(heading, sub)
s.step(heading.enter("fade"), trigger="with", duration=0.8)
s.step(sub.enter("fly", side="bottom"), trigger="after", duration=0.6)

# 2. a diagram that builds: boxes enter, arrows draw on ------------------------------------------
s = deck.slide(
    "From load to support",
    time=60,
    notes="Self-weight first. Each click adds one link of the chain; the arrows draw themselves.",
)
weight = sk.Box("Self-weight $w$", at=[100, 330, 320, 130], radius=10, name="weight")
thrust = sk.Box("Line of thrust", at=[640, 330, 320, 130], radius=10, name="thrust")
geometry = sk.Box("Span $L$, rise $f$", at=[640, 630, 320, 120], radius=10, dashed=True, name="geometry")
support = sk.Box("Reactions at the abutments", at=[1180, 330, 320, 130], radius=10, name="support")
to_thrust = sk.Arrow([(430, 395), (630, 395)], progress=0, name="to_thrust")
shapes = sk.Arrow([(800, 620), (800, 470)], progress=0, name="shapes")
to_support = sk.Arrow([(970, 395), (1170, 395)], progress=0, name="to_support")
s.add(weight, thrust, geometry, support, to_thrust, shapes, to_support)
s.step(weight.enter("fly", side="left"), trigger="with", duration=0.7)
s.step(to_thrust.set(progress=1), duration=0.5, ease="linear")
s.step(thrust.enter("zoom"), trigger="after", duration=0.5)
s.step(geometry.enter("wipe", side="bottom"), duration=0.6)
s.step(shapes.set(progress=1), trigger="after", duration=0.4, ease="linear")
s.step(to_support.set(progress=1), duration=0.5, ease="linear")
s.step(support.enter("fade"), trigger="after", duration=0.5)
s.step(thrust.emphasize("pulse"), trigger="after", delay=0.2, duration=0.8)

# 3. highlights on an equation term and on a line of code ---------------------------------------
s = deck.slide(
    "The thrust of a parabolic arch",
    time=75,
    notes="The thrust grows with the square of the span and falls with the rise. "
    "Point at H, then at the line that computes it.",
)
eq = sk.Equation(r"{{H}} = \frac{ {{w}} \, {{L}}^2 }{ 8 \, {{f}} }", size=60, name="eq")
CODE = """\
def thrust(w, span, rise):
    \"\"\"Horizontal thrust of a parabolic arch [kN].\"\"\"
    return w * span**2 / (8 * rise)

H = thrust(w=25.0, span=12.0, rise=3.0)   # 150 kN
"""
code = sk.Code(CODE, language="python", line_numbers=True, size=28, name="code")
result = sk.Box("$H = 150$ kN", at=[1180, 700, 300, 90], radius=10, name="result")
on_term = sk.Highlight(("eq", "H"), pad=10, radius=6, progress=0, name="on_term")
on_line = sk.Highlight(("code", "3"), pad=4, radius=4, name="on_line")
s.add(sk.Column(eq, code, weights=[2, 3]), result, on_term, on_line)
s.step(on_term.set(progress=1), duration=0.6, ease="linear")
s.step(on_line.enter("wipe", side="left"), duration=0.5)
s.step(on_term.exit("fade"), trigger="with", duration=0.5)
s.step(result.enter("zoom"), duration=0.5)
s.step(result.emphasize("flash"), trigger="after", duration=0.6)

# 4. a callout to a viewer label, following it while the camera moves ----------------------------
s = deck.slide(
    "Nine voussoirs",
    time=60,
    notes="The keystone is the last block set. The callout stays on it while the camera closes in.",
)
keystone = sk.label("keystone", [0.0, -0.4, 2.45], align="left", size=24, name="keystone")
view = sk.Viewer(voussoirs(), keystone, view=(-90, 12), at=[80, 180, 860, 600], name="view")
callout = sk.Callout(
    "The keystone closes the arch",
    ("view", "keystone"),
    at=[1120, 220, 400, 100],
    radius=8,
    fill=colour["bg"],  # the slide's background: the box hides what its text crosses
    name="callout",
)
note = sk.Text(
    "Nine blocks, cut so that their joints point at the centre.", size=30, at=[1120, 560, 400, 160], name="note"
)
s.add(view, callout, note)
s.step(callout.enter("fade"), duration=0.5)
s.step(view.set(camera={"target": [0.0, 0.0, 1.9], "zoom": 2.2}), duration=1.2)
s.step(view.set(camera={"target": None, "zoom": 1.0}), duration=1.2)

# 5. a slide that plays by itself and goes on ----------------------------------------------------
s = deck.slide(
    "Four hinges make a mechanism",
    time=20,
    advance=2.0,
    notes="Nothing to press: the hinges appear one after another, then the deck goes on by itself.",
)
ARCH = f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 460">
  <path d="M 100 360 A 300 300 0 0 1 700 360 L 640 360 A 240 240 0 0 0 160 360 Z"
        fill="{colour["viewer-face"]}" stroke="{colour["fg"]}" stroke-width="3"/>
  <rect x="60" y="360" width="140" height="40" fill="{colour["border"]}" stroke="{colour["fg"]}" stroke-width="2"/>
  <rect x="600" y="360" width="140" height="40" fill="{colour["border"]}" stroke="{colour["fg"]}" stroke-width="2"/>
</svg>"""
caption = sk.Text(
    "An arch fails when four hinges open, alternately at the extrados and the intrados: "
    "it becomes a mechanism of three blocks.",
    size=30,
    at=[100, 170, 1400, 100],
    name="caption",
)
s.add(caption, sk.Svg(ARCH, at=[400, 300, 800, 460], name="ring"))
# hinge points on the ring (viewBox px + the figure's corner): extrados, intrados, extrados, intrados
hinges = []
for k, (x, y) in enumerate([(100, 360), (230, 190), (550, 100), (640, 360)]):
    hinge = sk.Ellipse(
        str(k + 1), at=[400 + x - 28, 300 + y - 28, 56, 56], fill=colour["bg"], size=24, name=f"hinge{k + 1}"
    )
    hinges.append(hinge)
    s.add(hinge)
s.step(hinges[0].enter("zoom"), trigger="with", delay=0.3, duration=0.4)
for hinge in hinges[1:]:
    s.step(hinge.enter("zoom"), trigger="after", delay=0.2, duration=0.4)

# 6. summary -----------------------------------------------------------------------------------
s = deck.slide(
    "What changed in this talk",
    time=40,
    notes="Everything here is a step on a prop or an effect: the script stays declarative.",
)
points = [
    "Shapes: boxes, arrows, callouts and highlights, drawn as SVG.",
    "Timing: `with` and `after` steps play as one stop; slides can go on by themselves.",
    "Effects: fly, zoom, wipe, fade; pulse and flash for emphasis.",
    "Presenting: laser, pen, blank screen, planned times, rehearsal.",
]
lines = [
    sk.Text(f"- {text}", size=34, at=[120, 220 + 110 * k, 1360, 80], name=f"point{k}") for k, text in enumerate(points)
]
s.add(*lines)
s.step(lines[0].enter("fade"), trigger="with", duration=0.4)
for line in lines[1:]:
    s.step(line.enter("fade"), trigger="after", delay=0.1, duration=0.4)

if __name__ == "__main__":
    deck.save("presenting.html")
