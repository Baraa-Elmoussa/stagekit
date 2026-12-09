"""A short talk on blocks that uses every element: text, equation, code, SVG, 3D, plot, image, video.

Eight slides. Steps focus the terms of an equation one by one, highlight lines of code, show and
dim the parts of an SVG figure, zoom the camera of a 3D viewer into a detail and back, move a
video from cue to cue, and play a parameter (a block rocking on its toe, with a plot whose cursor
follows). Two slides share a viewer named ``arch``: the ``morph`` transition between them moves
and turns it instead of cutting. Every slide has speaker notes.

    python 04_deck.py                       # writes deck.html (open it; n opens the notes window)
    python -m stagekit serve 04_deck.py     # the same deck served, reloading when this file changes

Keys: right / left (or click the edges) step, f full screen, o overview, n notes.
"""

from pathlib import Path

import numpy as np
from compas.datastructures import Mesh

import stagekit as sk

MEDIA = Path(__file__).parent / "media"
FACES = [[3, 2, 1, 0], [5, 6, 7, 4], [1, 5, 4, 0], [2, 6, 5, 1], [3, 7, 6, 2], [0, 4, 7, 3]]


def prism(xz, depth=1.0):
    """A block of the given depth (along y) on four (x, z) corners, clockwise from the lower left."""
    vertices = [[x, -depth / 2, z] for x, z in xz] + [[x, depth / 2, z] for x, z in xz]
    return Mesh.from_vertices_and_faces(vertices, FACES)


def arch(blocks=11, radius=2.0, thickness=0.3):
    """The voussoirs of a semicircular arch, named v0, v1, ... from the left springing."""
    angles = np.linspace(np.pi, 0, blocks + 1)
    inner, outer = radius - thickness / 2, radius + thickness / 2
    corners = lambda a, b: [(r * np.cos(t), r * np.sin(t)) for r, t in [(inner, a), (outer, a), (outer, b), (inner, b)]]  # noqa: E731
    return {f"v{i}": prism(corners(a, b)) for i, (a, b) in enumerate(zip(angles[:-1], angles[1:]))}


def rocking(angles, width=0.6, height=1.8):
    """A block on a base turning about its right toe: the bodies and their poses [S, 2, 4, 4]."""
    bodies = {
        "base": prism([(-1.2, -0.3), (-1.2, 0.0), (1.2, 0.0), (1.2, -0.3)], depth=1.2),
        "block": prism([(-width / 2, 0), (-width / 2, height), (width / 2, height), (width / 2, 0)], depth=0.6),
    }
    toe = np.array([width / 2, 0.0, 0.0])
    poses = []
    for a in angles:
        c, s = np.cos(a), np.sin(a)
        r = np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]])  # turns +x towards -z: the block tips to the right
        pose = np.eye(4)
        pose[:3, :3], pose[:3, 3] = r, toe - r @ toe
        poses.append([np.eye(4), pose])
    return bodies, np.array(poses)


deck = sk.Deck("Blocks that move")

# 1. title --------------------------------------------------------------------------------------
s = deck.slide(notes="Welcome. This deck is one Python script; every slide below is a few lines of it.")
title = "# Blocks that move\n\nRigid blocks, thrust and collapse, in a deck written in Python."
s.add(sk.Text(title, align="center", size=48, at=[200, 280, 1200, 300]))
hint = "*Arrow keys step through the deck; n opens the speaker notes.*"
s.add(sk.Text(hint, align="center", size=26, at=[200, 700, 1200, 60]))

# 2. an equation, term by term ---------------------------------------------------------------------
eq = sk.Equation(r"{{H}} = \frac{ {{w}} \, {{L}}^2 }{ 8 \, {{f}} }", size=64, name="thrust")
legend = sk.Text("**H** horizontal thrust, **w** load per unit length, **L** span, **f** rise", size=32, align="center")
s = deck.slide("The thrust of a parabolic arch", notes="Each step focuses one term; the last step shows them all.")
s.add(sk.Column(eq, legend, weights=[4, 1]))
for term in ["H", "w", "L", "f"]:
    s.step(eq.set(focus=term))
s.step(eq.set(focus=None))

# 3. code with highlighted lines ---------------------------------------------------------------
CODE = """\
import stagekit as sk

rise = sk.Slider("rise", 0.6, 2.0, value=1.2)
viewer = sk.Viewer(sk.computed(arch, rise=rise))
plot = sk.Plot(sk.computed(thrust, rise=rise), cursor=rise)

app = sk.App(viewer, plot, controls=[rise])
app.save("arch.html", bake={"rise": 29})
app.serve()
"""
code = sk.Code(CODE, language="python", line_numbers=True, size=30, name="code")
s = deck.slide("One parameter, two ways to run", notes="A slider, two computed values, then static or live.")
s.add(code)
s.step(code.set(highlight=[[3, 3]]))
s.step(code.set(highlight=[[4, 5]]))
s.step(code.set(highlight=[[8, 8]]))
s.step(code.set(highlight=[[9, 9]]))

# 4. an SVG figure in parts --------------------------------------------------------------------
SVG = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 460">
  <g id="arch" fill="none" stroke="#111" stroke-width="3">
    <path d="M 100 360 A 300 300 0 0 1 700 360"/><path d="M 160 360 A 240 240 0 0 1 640 360"/>
    <line x1="100" y1="360" x2="160" y2="360"/><line x1="640" y1="360" x2="700" y2="360"/>
  </g>
  <g id="supports" fill="#d4d4d4" stroke="#111" stroke-width="2">
    <rect x="70" y="360" width="120" height="40"/><rect x="610" y="360" width="120" height="40"/>
  </g>
  <path id="thrust" d="M 130 360 C 175 200 250 92 400 92 C 550 92 625 200 670 360" fill="none" stroke="#111"
        stroke-width="3" stroke-dasharray="10 8"/>
  <g id="reactions" stroke="#111" stroke-width="3" fill="#111" font-family="sans-serif" font-size="28">
    <line x1="111" y1="427" x2="125" y2="378"/><polygon points="130,360 132,383 116,379"/>
    <line x1="689" y1="427" x2="675" y2="378"/><polygon points="670,360 668,383 684,379"/>
    <text x="78" y="452" stroke="none">R</text><text x="704" y="452" stroke="none">R</text>
  </g>
</svg>"""
figure = sk.Svg(SVG, hide=["thrust", "reactions"], name="figure")
s = deck.slide("A line of thrust inside the arch", notes="The thrust line first, then the reactions it needs.")
s.add(figure)
s.step(figure.set(hide=["reactions"]))
s.step(figure.set(hide=[], dim=["arch", "supports"]))

# 5. a viewer zooming into a detail and back ---------------------------------------------------
blocks = arch()
springing = sk.label("springing", [1.85, -0.5, 0.0], align="left", name="springing")
viewer = sk.Viewer(blocks, springing, view=(-90, 15), name="arch")  # zoom 1: the arch fills the viewer
s = deck.slide("Eleven voussoirs", notes="The camera zooms into the right springing and back.")
s.add(viewer)
s.step(viewer.set(camera={"target": [1.85, 0.0, 0.35], "zoom": 2.5}), duration=1.2)
s.step(viewer.set(camera={"target": None, "zoom": 1.0}), duration=1.2)

# 6. the same viewer, morphed into a new layout --------------------------------------------------
again = sk.Viewer(blocks, springing, view="iso", name="arch")
points = sk.Text(
    "The viewer named `arch` is on both slides, so the **morph** transition moves it and turns its "
    "camera instead of cutting.\n\nElements without a partner fade.",
    size=30,
)
s = deck.slide("The same arch, another view", transition="morph", notes="Morph pairs elements by name.")
s.add(sk.Row(again, points, weights=[3, 2], align="center"))

# 7. a step plays a parameter --------------------------------------------------------------------
tilt = sk.Time("tilt", frames=41, fps=16, label="Tilt")
angles = np.radians(np.linspace(0, 30, tilt.frames))
critical = np.degrees(np.arctan(0.6 / 1.8))
bodies, poses = rocking(angles)
moment = np.cos(angles) - np.sin(angles) / np.tan(np.radians(critical))  # restoring moment / its value at rest
rock = sk.Viewer(bodies, poses=sk.Track(tilt, poses, interp="screw"), view=(-90, 10), name="rocking")
curve = sk.Plot(
    sk.Series(np.degrees(angles), moment, name="moment"),
    x="rotation [deg]",
    y="restoring moment / at rest",
    cursor=tilt,
    cursor_x=sk.Track(tilt, np.degrees(angles).astype(np.float32)),
    cursor_series="moment",
    name="moment",
)
s = deck.slide(
    "A step plays a parameter",
    notes=f"The step tweens the time parameter to its end; the block passes its critical tilt "
    f"({critical:.1f} degrees) where the restoring moment vanishes. Going back plays it in reverse. "
    "The play button and the scrubber, or dragging the plot cursor, set the same parameter.",
)
s.add(sk.Row(rock, sk.Column(curve, sk.Controls(tilt), weights=[5, 1]), weights=[1, 1]))
s.step(tilt=tilt.end, duration=2.5)

# 8. an image and a video moved between cues ----------------------------------------------------
clip = sk.Video(str(MEDIA / "clip.webm"), cues=[0.0, 1.0, 2.0, 3.0], name="clip")
still = sk.Image(str(MEDIA / "still.png"), alt="a frame of the clip", name="still")
caption = sk.Text("A still (left) and the clip (right): each step plays the clip to its next cue.", size=26)
s = deck.slide("Images and video", notes="Steps move the video from cue to cue; going back seeks at once.")
s.add(sk.Column(sk.Row(still, clip), caption, weights=[6, 1]))
for cue in (1, 2, 3):
    s.step(clip.set(cue=cue))

if __name__ == "__main__":
    deck.save("deck.html")
