"""Generate the contract fixtures in tests/fixtures/ from the Python API (never hand-written).

Run from the project root::

    .venv/bin/python tests/make_fixtures.py

Writes one small document per element type, documents exercising tracks, rigid bodies, morph,
steps and live values, and one live update frame (``frames/update.bin`` plus the expected decoding
``frames/update.json``). ``tests/test_fixtures.py`` fails while the files are out of date.
"""

from __future__ import annotations

import json
import struct
import sys
import zlib
from pathlib import Path

import numpy as np

import stagekit as sk
from stagekit.export.bake import bake_document
from stagekit.scene import arrows_object
from stagekit.scene import label_object
from stagekit.scene import lines_object
from stagekit.scene import mesh_object
from stagekit.scene import points_object
from stagekit.scene.buffers import BufferStore
from stagekit.server.protocol import encode_update

FIXTURES = Path(__file__).resolve().parent / "fixtures"
FRAMES = FIXTURES / "frames"


# ----------------------------------------------------------------------------------------------
# helpers
# ----------------------------------------------------------------------------------------------


def box(origin=(0.0, 0.0, 0.0), size=(1.0, 1.0, 1.0)):
    """A box as (vertices, faces) with quad faces."""
    x, y, z = origin
    a, b, c = size
    vertices = [
        [x, y, z],
        [x + a, y, z],
        [x + a, y + b, z],
        [x, y + b, z],
        [x, y, z + c],
        [x + a, y, z + c],
        [x + a, y + b, z + c],
        [x, y + b, z + c],
    ]
    faces = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]]
    return vertices, faces


def rotation_about_axis(point, axis, angle):
    """4x4 row-major matrix rotating by ``angle`` about the line through ``point`` along ``axis``."""
    axis = np.asarray(axis, dtype=float)
    axis = axis / np.linalg.norm(axis)
    k = np.array([[0, -axis[2], axis[1]], [axis[2], 0, -axis[0]], [-axis[1], axis[0], 0]])
    r = np.eye(3) + np.sin(angle) * k + (1 - np.cos(angle)) * (k @ k)
    m = np.eye(4)
    m[:3, :3] = r
    p = np.asarray(point, dtype=float)
    m[:3, 3] = p - r @ p
    return m


def png_data_uri(width=2, height=2):
    """A tiny grey checker PNG as a data URI (generated, no file)."""
    rows = b""
    for j in range(height):
        rows += b"\0" + bytes(((i + j) % 2) * 200 + 30 for i in range(width))

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 0, 0, 0, 0))
    png += chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")
    import base64

    return "data:image/png;base64," + base64.b64encode(png).decode("ascii")


SVG = (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100">'
    '<defs><marker id="tip" markerWidth="6" markerHeight="6" refX="3" refY="3">'
    '<path d="M0,0 L6,3 L0,6 z"/></marker></defs>'
    '<rect id="support" x="10" y="80" width="180" height="10"/>'
    '<path id="arch" d="M20,80 Q100,0 180,80" fill="none" stroke="black" marker-end="url(#tip)"/>'
    '<circle id="hinge" cx="100" cy="40" r="4" style="display:none"/>'
    "</svg>"
)


def deck(title):
    return sk.Deck(title)


# ----------------------------------------------------------------------------------------------
# documents
# ----------------------------------------------------------------------------------------------


def element_text():
    d = deck("text")
    s = d.slide("Text")
    s.add(
        sk.Text("# Heading\n\nSome *emphasis*, `code` and a list:\n\n- one\n- two", name="body"),
        sk.Text("plain text", format="plain", size=24, align="center", color="#d55e00", name="note"),
    )
    s.step(s["note"].set(color="#0072b2", size=40))
    return d


def element_svg():
    d = deck("svg")
    s = d.slide("Svg")
    figure = sk.Svg(SVG, show=["hinge"], hide=["arch"], dim=["support"], name="figure")
    s.add(figure)
    s.step(figure.set(hide=[]))
    s.step(figure.set(dim=[], show=[]))
    return d


def element_image():
    d = deck("image")
    s = d.slide("Image")
    s.add(
        sk.Row(
            sk.Image(png_data_uri(), alt="checker", name="checker"),
            sk.Image("figures/photo.png", fit="cover", embed=False, name="photo"),
        )
    )
    return d


def element_video():
    d = deck("video")
    s = d.slide("Video")
    clip = sk.Video("media/clip.mp4", embed=False, cues=[0, 2.5, 5.0], name="clip")
    s.add(clip)
    s.step(clip.set(cue=1))
    s.step(clip.set(cue=2))
    return d


def element_code():
    d = deck("code")
    s = d.slide("Code")
    code = sk.Code(
        "import numpy as np\n\nx = np.linspace(0, 1, 11)\ny = x**2\nprint(y.max())", highlight="3-4", name="src"
    )
    s.add(code)
    s.step(code.set(highlight=[5]))
    s.step(code.set(highlight=[]))
    return d


def element_equation():
    d = deck("equation")
    s = d.slide("Equation")
    eq = sk.Equation(r"{{H}} = \frac{ {{w}} L^2 }{ 8 {{f:f_0}} }", colors={"w": "#0072b2"}, name="eq")
    s.add(eq)
    s.step(eq.set(focus="H"))
    s.step(eq.set(focus=None, colors={"w": "#0072b2", "f": "#d55e00"}), duration=1.0, ease="out")
    return d


def element_table():
    d = deck("table")
    s = d.slide("Table")
    table = sk.Table(
        [["arch", 1.25, 3], ["vault", 2.5, None], ["dome", np.float64(3.75), True]],
        columns=["structure", "rise [m]", "hinges"],
        digits=2,
        name="results",
    )
    s.add(table)
    s.step(table.set(highlight=[1]))
    return d


def element_viewer():
    d = deck("viewer")
    s = d.slide("Viewer")
    vertices, faces = box()
    v = np.asarray(vertices, dtype=np.float32)
    tri = np.array([[0, 1, 2], [0, 2, 3]], dtype=np.uint32)
    plate = mesh_object(
        "plate",
        np.array([[2, 0, 0], [3, 0, 0], [3, 1, 0], [2, 1, 0]], dtype=np.float32),
        tri,
        triangle_faces=np.array([0, 0], dtype=np.uint32),
        edges=np.array([[0, 1], [1, 2], [2, 3], [3, 0]], dtype=np.uint32),
        scalars={"on": "vertex", "values": [0.0, 0.5, 1.0, 0.25], "colormap": "diverging", "range": [0.0, 1.0]},
    )
    painted = mesh_object(
        "painted",
        v + np.float32([0, 2, 0]),
        np.array([[0, 3, 2], [0, 2, 1]], dtype=np.uint32),
        triangle_faces=np.array([0, 0], dtype=np.uint32),
        colors={"on": "face", "values": np.array([[213, 94, 0]], dtype=np.uint8)},
    )
    axis = lines_object("axis", [[0, 0, 0], [0, 0, 2]], [[0, 1]], width=2, dashed=True)
    corners = points_object("corners", v, size=8, color="#0072b2")
    loads = arrows_object("loads", [[0.5, 0.5, 2.0]], [[0, 0, -1]], scale=0.8, color="#d55e00")
    tag = label_object("tag", [0.5, 0.5, 1.2], "block", align="above")
    viewer = sk.Viewer(
        (vertices, faces),
        plate,
        painted,
        axis,
        corners,
        loads,
        tag,
        view="iso",
        camera={"zoom": 1.0},  # the default fit: the projected box fills the viewer (contract section 7)
        hidden_edges=True,
        styles={"mesh0": {"color": "#cccccc"}},
        name="scene",
    )
    s.add(viewer)
    s.step(viewer.set(camera={"zoom": 2.0, "target": [0.5, 0.5, 0.5]}), duration=1.5)
    s.step(viewer.set(styles={"mesh0": {"color": "#d55e00", "opacity": 0.5}, "plate": {"visible": False}}))
    return d


def element_plot():
    d = deck("plot")
    s = d.slide("Plot")
    x = np.linspace(0, 1, 21)
    plot = sk.Plot(
        sk.Series(x, x**2, name="curve", label="x^2"),
        sk.Series(x[::4], (x**2)[::4], kind="scatter", size=8, label="samples"),
        sk.Series(x, 0.5 * x, kind="area", color="#009e73"),
        sk.Series(x, x**2 - 0.1, kind="band", y2=x**2 + 0.1, dashed=True),
        x="x [m]",
        y="y [m]",
        yrange=(0, 1.2),
        legend=True,
        name="plot",
    )
    s.add(plot)
    s.step(plot.set(xrange=[0.5, 1.0], yrange=[0.2, 1.2]))
    return d


def element_layouts():
    d = deck("layouts")
    s = d.slide("Layouts")
    s.add(
        sk.Row(
            sk.Column(sk.Text("a"), sk.Text("b"), gap=8, weights=[1, 2], align="center"),
            sk.Grid(*[sk.Text(str(i)) for i in range(4)], columns=2, weights=[2, 1]),
            sk.Stack(sk.Text("back"), sk.Text("front", align="right")),
            weights=[1, 1, 1],
            gap=32,
            name="row",
        ),
        sk.Text("pinned", at=(1300, 800, 240, 60), name="pinned"),
    )
    s.step(s["row"].set(weights=[2, 1, 1]), s["pinned"].set(at=[1200, 780, 300, 80], opacity=0.5))
    return d


def element_controls():
    d = deck("controls")
    s = d.slide("Controls")
    rise = sk.Slider("rise", 0.5, 2.0, value=1.0, step=0.05, label="Rise [m]")
    hidden = sk.Toggle("hidden", value=False, label="Hidden edges")
    mode = sk.Select("mode", ["stress", "strain"], label="Field")
    t = sk.Time("t", frames=50, fps=25, loop=True, label="Time")
    s.add(sk.Controls(rise, hidden, mode, t, name="panel"), sk.Controls(t, direction="row"))
    return d


def element_connector():
    d = deck("connector")
    s = d.slide("Connector")
    note = sk.Text("this line", name="note")
    code = sk.Code("a = 1\nb = a + 1", name="src")
    fig = sk.Svg(SVG, name="fig")
    eq = sk.Equation("{{H}} = {{w}} L", name="eq")
    s.add(
        sk.Row(sk.Column(note, eq), code, fig),
        sk.Connector(note, (code, 2), label="defines b"),
        sk.Connector(
            {"element": "eq", "part": "H", "side": "bottom"}, (fig, "hinge"), arrow="both", dashed=True, color="#d55e00"
        ),
    )
    return d


def element_custom():
    d = deck("custom")
    s = d.slide("Custom")
    level = sk.Slider("level", 0, 10, value=3)
    source = (
        "export function render({ model, el }) {\n"
        "  el.textContent = `${model.get('greeting')} ${model.get('level')}`;\n"
        "  return model.on('level', (v) => { el.textContent = `${model.get('greeting')} ${v}`; });\n"
        "}\n"
    )
    s.add(sk.Custom(source, data={"greeting": "level"}, params=[level], name="widget"), sk.Controls(level))
    return d


def slider_track_cursor():
    d = deck("slider, track and plot cursor")
    s = d.slide("Load-displacement")
    t = sk.Time("increment", frames=11, fps=5, label="Increment")
    load = sk.Slider("load", 0.0, 10.0, value=2.0, label="Load [kN]")
    u = np.linspace(0, 0.05, 11) ** 1.2
    p = 10 * np.sqrt(np.linspace(0, 1, 11))
    curve = sk.Series(u, p, name="lp", label="P(u)")
    s.add(
        sk.Row(
            sk.Plot(curve, x="u [m]", y="P [kN]", cursor=t, cursor_x=sk.Track(t, u), cursor_series="lp", name="plot"),
            sk.Column(
                sk.Text(load, format="plain", name="load-value"),
                sk.Text(sk.Track(t, [f"increment {i}" for i in range(11)], interp="step"), name="caption"),
                sk.Text("fades with the load", opacity=sk.Track(load, [0.2, 1.0]), name="fading"),
            ),
        ),
        sk.Controls(t, load),
    )
    s.step(increment=t.end, duration=2.0, ease="linear")
    return d


def rigid_bodies():
    d = deck("rigid bodies")
    s = d.slide("Rocking blocks")
    n, samples = 12, 24
    blocks = [box((1.1 * i, 0.0, 0.0), (1.0, 1.0, 2.0)) for i in range(n)]
    poses = np.zeros((samples, n, 4, 4))
    for k in range(samples):
        for i in range(n):
            angle = 0.25 * k / (samples - 1) * (1 if i % 2 == 0 else -1)
            edge = (1.1 * i + (1.0 if angle > 0 else 0.0), 0.0, 0.0)
            poses[k, i] = rotation_about_axis(edge, (0.0, 1.0, 0.0), -angle)
    t = sk.Time("increment", frames=samples, fps=12, label="Increment")
    mech = sk.Viewer(blocks, poses=sk.Track(t, poses, interp="screw"), view="front", name="mech")
    s.add(mech, sk.Controls(t))
    s.step(increment=t.end, duration=3.0)
    return d


def morph():
    d = deck("morph")
    blocks = [box((1.1 * i, 0.0, 0.0)) for i in range(3)]
    a = d.slide("Overview")
    a.add(
        sk.Text("Three blocks", at=(64, 64, 800, 80), name="title"),
        sk.Viewer(blocks, view="iso", name="mech"),
    )
    b = d.slide("Detail", transition="morph")
    b.add(
        sk.Text("Three blocks", size=24, at=(64, 800, 400, 40), name="title"),
        sk.Viewer(blocks, view="front", camera={"zoom": 2.5, "target": [1.0, 0.5, 0.5]}, name="mech"),
        sk.Text("only here", name="extra"),
    )
    return d


def steps():
    d = deck("steps")
    t = sk.Time("t", frames=5, fps=5)
    scale = sk.Slider("scale", 1.0, 100.0, value=1.0)
    show = sk.Toggle("show", value=False)
    s = d.slide("Steps", params={t: 0, "scale": 10.0})
    eq = sk.Equation("{{a}} + {{b}}", name="eq")
    label = sk.Text("before", name="label")
    s.add(sk.Controls(t, scale, show), eq, label)
    s.step(eq.set(focus="a"), label.set(text="after"), duration=0.4, ease="in")
    s.step(t=4, scale=50.0, duration=2.0, ease="linear")
    s.step(show.set(True), eq.set(focus="b"), label.set(opacity=0.5, align="right"))
    second = d.slide("Next", transition="slide")
    second.add(sk.Text("next slide"))
    second.step(t.set(2), duration=0)
    return d


def _arch(rise, n=6):
    """Live function: n blocks along a parabola of the given rise."""
    blocks = []
    for i in range(n):
        x = i / (n - 1)
        z = 4 * rise * x * (1 - x)
        blocks.append(box((2 * x, 0.0, z), (0.3, 1.0, 0.3)))
    return blocks


def _thrust(rise):
    x = np.linspace(0, 1, 11)
    return x, 1.0 / (8 * rise) * np.ones_like(x) + 0.1 * x


def _caption(rise):
    return f"rise = {rise:.2f} m"


def live():
    rise = sk.Slider("rise", 0.5, 2.0, value=1.0, label="Rise [m]")
    app = sk.App(
        sk.Viewer(sk.computed(_arch, rise=rise), view="front", name="arch"),
        sk.Plot(sk.computed(_thrust, rise=rise), x="x [m]", y="H [kN]", name="thrust"),
        sk.Text(sk.computed(_caption, rise=rise), name="caption"),
        controls=[rise],
        title="live arch",
    )
    return app


def _line_ab(a, b):
    """Baked fixture: y = a x + b on five points (a two-parameter plot series)."""
    x = np.linspace(0.0, 1.0, 5)
    return sk.Series(x, a * x + b, name="H")


def _quad_ab(a, b):
    """Baked fixture: a quad whose two far corners rise to a and b (a two-parameter mesh)."""
    return ([[0, 0, 0], [1, 0, 0], [1, 1, a], [0, 1, b]], [[0, 1, 2, 3]])


def baked_two_params():
    """A plot series and a viewer mesh computed over two sliders, baked on a 3 x 3 grid: nested tracks."""
    a = sk.Slider("a", 0.0, 1.0, value=0.5)
    b = sk.Slider("b", 0.0, 1.0, value=0.5)
    app = sk.App(
        sk.Plot(sk.computed(_line_ab, a=a, b=b), cursor=b, name="plot"),
        sk.Viewer(sk.computed(_quad_ab, a=a, b=b), name="view"),
        controls=[a, b],
        title="baked over two params",
    )
    return bake_document(app.document(), {"a": 3, "b": 3})


DOCUMENTS = {
    "element_text": element_text,
    "element_svg": element_svg,
    "element_image": element_image,
    "element_video": element_video,
    "element_code": element_code,
    "element_equation": element_equation,
    "element_table": element_table,
    "element_viewer": element_viewer,
    "element_plot": element_plot,
    "element_layouts": element_layouts,
    "element_controls": element_controls,
    "element_connector": element_connector,
    "element_custom": element_custom,
    "slider_track_cursor": slider_track_cursor,
    "rigid_bodies": rigid_bodies,
    "morph": morph,
    "steps": steps,
    "live": live,
    "baked_two_params": baked_two_params,
}


def build_documents() -> dict[str, dict]:
    """Fixture name -> complete document dict."""
    out = {}
    for name, func in DOCUMENTS.items():
        built = func()
        out[name] = (built if isinstance(built, sk.Document) else built.document()).to_dict()
    return out


def build_frame() -> tuple[bytes, dict]:
    """A live update frame for the ``live`` fixture (rise = 1.5, seq = 1) and its expected decoding."""
    document = live().document()
    store = BufferStore()
    values = {key: binding.encode({"rise": 1.5}, store) for key, binding in document.live.items()}
    frame = encode_update(1, values, store, skip=document.buffers.ids())
    expected = {
        "seq": 1,
        "values": values,
        "buffers": {
            key: {
                "dtype": store.get(key).dtype.name,
                "shape": list(store.get(key).shape),
                "values": store.get(key).reshape(-1).tolist(),
            }
            for key in store.ids()
            if key not in set(document.buffers.ids())
        },
    }
    return frame, expected


def text_of(data: dict) -> str:
    """The canonical file content of a fixture."""
    return json.dumps(data, indent=1) + "\n"


def main() -> int:
    FIXTURES.mkdir(parents=True, exist_ok=True)
    for old in FIXTURES.glob("*.json"):
        old.unlink()
    for name, data in build_documents().items():
        (FIXTURES / f"{name}.json").write_text(text_of(data), encoding="utf-8")
    frame, expected = build_frame()
    FRAMES.mkdir(parents=True, exist_ok=True)
    (FRAMES / "update.bin").write_bytes(frame)
    (FRAMES / "update.json").write_text(text_of(expected), encoding="utf-8")
    print(f"wrote {len(DOCUMENTS)} documents and 1 frame to {FIXTURES}")
    write_screw_cases()  # WP2
    write_track_cases()
    return 0


# ----------------------------------------------------------------------------------------------
# WP2: screw interpolation cases, to check the TypeScript "screw" interpolator against Python
# ----------------------------------------------------------------------------------------------

SCREW_CASES = FRAMES / "screw_cases.json"


def build_screw_cases() -> dict:
    """Pose pairs A, B, a parameter u and ``screw_interpolate(A, B, u)``: 4x4 row-major, flattened."""
    from stagekit.scene.poses import screw_interpolate

    rng = np.random.default_rng(7)

    def screw(axis, angle, point=(0.0, 0.0, 0.0), slide=0.0):
        m = rotation_about_axis(point, axis, angle)
        m[:3, 3] += slide * np.asarray(axis, dtype=float) / np.linalg.norm(axis)
        return m

    def random_pose():
        return screw(rng.normal(size=3), rng.uniform(0.0, np.pi), rng.normal(size=3), rng.normal())

    eye = np.eye(4)
    rock = screw((0, 1, 0), np.pi / 2, (1, 0, 0))
    tilted = screw((1, 2, 0.5), 0.4, (0.5, -1, 2), 0.3)
    general = screw((1, 1, 1), np.pi / 3, (1, 2, 3), 0.5)
    tiny = screw((0, 0, 1), 1e-12) @ tilted @ screw((1, 0, 0), 0.0, slide=1.0)
    almost_half_turn = screw(rng.normal(size=3), np.radians(179.9), rng.normal(size=3), 0.2)
    rounded = [random_pose().astype(np.float32).astype(float) for _ in range(2)]
    cases = [
        ("identity", eye, eye, 0.5),
        ("translation", eye, screw((1, 0, 0), 0.0, slide=2.0), 0.25),
        ("translation, extrapolated", eye, screw((1, 1, 0), 0.0, slide=1.0), 1.5),
        ("90 degrees about an edge through (1, 0, 0) along y", eye, rock, 0.5),
        ("90 degrees about an edge, u = 0", eye, rock, 0.0),
        ("90 degrees about an edge, u = 1", eye, rock, 1.0),
        ("90 degrees about an edge, magnified 3x", eye, rock, 3.0),
        ("screw: 60 degrees about (1, 1, 1) through (1, 2, 3), slide 0.5", eye, general, 0.3),
        ("screw, extrapolated backwards", eye, screw((0, 0, 1), 1.0, (2, 0, 0), 1.0), -0.5),
        ("rotation below the tolerance (1e-12): linear", tilted, tiny, 0.5),
        ("small rotation (1e-6) about z through (5, 0, 0)", eye, screw((0, 0, 1), 1e-6, (5, 0, 0)), 0.5),
        ("near pi (pi - 1e-6) about y through (1, 0, 0)", eye, screw((0, 1, 0), np.pi - 1e-6, (1, 0, 0)), 0.5),
        ("179.9 degrees about a random axis", eye, almost_half_turn, 0.7),
        ("exactly pi about x (diag(1, -1, -1)): Shepperd branch x, w = 0", eye, np.diag([1.0, -1, -1, 1]), 0.5),
        ("rocking from a tilted start", tilted, screw((0, 1, 0), 0.3, (1, 0, 0)) @ tilted, 0.4),
        ("float32-rounded poses", rounded[0], rounded[1], 0.6),
    ]
    for k in range(6):
        cases.append((f"random {k + 1}", random_pose(), random_pose(), float(rng.uniform(-0.25, 1.25))))
    return {
        "description": (
            "screw_interpolate(A, B, u) of stagekit.scene.poses (docs/contract.md section 7): 4x4 row-major "
            "matrices flattened (element (i, j) at 4 * i + j); compare with an absolute tolerance of about 1e-9"
        ),
        "cases": [
            {
                "name": name,
                "A": a.reshape(-1).tolist(),
                "B": b.reshape(-1).tolist(),
                "u": u,
                "expected": screw_interpolate(a, b, u).reshape(-1).tolist(),
            }
            for name, a, b, u in cases
        ],
    }


def write_screw_cases() -> None:
    FRAMES.mkdir(parents=True, exist_ok=True)
    SCREW_CASES.write_text(text_of(build_screw_cases()), encoding="utf-8")


# ----------------------------------------------------------------------------------------------
# track sampling cases: Python's Track.sample is the reference of the browser's sampleTrack
# ----------------------------------------------------------------------------------------------

TRACK_CASES = FRAMES / "track_cases.json"


def build_track_cases() -> dict:
    """Tracks (wire bodies), a param value and ``Track.sample`` of it; arrays as {dtype, shape, data}."""
    from stagekit.document import Encoder
    from stagekit.scene.buffers import BufferStore

    r = sk.Slider("r", 0.0, 4.0, value=0.0)
    at3 = [0.0, 1.0, 4.0]
    tracks = [
        ("float32 buffer", sk.Track(r, np.array([[0.0, 1.0], [2.0, -3.0], [4.0, 5.0]], np.float32), at=at3)),
        ("float64 buffer (float32 on the wire)", sk.Track(r, np.array([0.1, 0.7, 0.3]), at=at3)),
        ("int32 buffer, rounded half up", sk.Track(r, np.array([[0, 1, -3], [3, 4, -2], [9, 9, 9]], np.int32), at=at3)),
        ("uint8 buffer", sk.Track(r, np.array([[0, 255], [255, 0], [7, 7]], np.uint8), at=at3)),
        ("int64 buffer (int32 on the wire)", sk.Track(r, np.array([1, 2, 10], np.int64), at=at3)),
        ("bool buffer (uint8 on the wire)", sk.Track(r, np.array([True, False, True]), at=at3)),
        ("step buffer", sk.Track(r, np.array([[1.0, 2.0], [3.0, 4.0], [5.0, 6.0]], np.float32), at=at3, interp="step")),
        ("numbers", sk.Track(r, [0, 10, -4], at=at3)),
        ("number lists of one length", sk.Track(r, [[0, 1], [10, 11], [4, 4]], at=at3)),
        ("number lists of different lengths: step", sk.Track(r, [[0, 1], [10, 11, 12], [4]], at=at3)),
        ("colours", sk.Track(r, ["#000000", "#ff8000", "#0000ff80"], at=at3)),
        ("strings: step", sk.Track(r, ["a", "b", "c"], at=at3, interp="step")),
        ("booleans: step", sk.Track(r, [True, False, True], at=at3, interp="step")),
        ("one sample", sk.Track(r, [3.5], at=[1.0])),
    ]
    values = [0.0, 0.25, 0.5, 1.0, 1.75, 2.5, 4.0]

    def plain(value):
        if isinstance(value, np.ndarray):
            return {"dtype": str(value.dtype), "shape": list(value.shape), "data": value.reshape(-1).tolist()}
        assert not isinstance(value, np.generic), "array samples are arrays"
        if isinstance(value, np.generic):
            return value.item()
        return value

    store = BufferStore()
    encoder = Encoder(store)
    cases = []
    for name, track in tracks:
        body = encoder.track(track)
        for x in values:
            cases.append({"name": name, "track": body, "x": x, "expected": plain(track.sample(x))})
    return {
        "description": (
            "stagekit.Track.sample (Python, the reference) at param value x, for the browser's sampleTrack "
            "(docs/contract.md section 2); arrays as {dtype, shape, data}; float32 results agree to 1e-6"
        ),
        "buffers": store.to_json(),
        "cases": cases,
    }


def write_track_cases() -> None:
    FRAMES.mkdir(parents=True, exist_ok=True)
    TRACK_CASES.write_text(text_of(build_track_cases()), encoding="utf-8")


if __name__ == "__main__":
    sys.exit(main())
