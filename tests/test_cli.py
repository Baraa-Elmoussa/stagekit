"""Command line (WP6), run as ``python -m stagekit`` in a subprocess."""

import json
import os
import signal
import subprocess
import sys
import textwrap
import threading
import time
import urllib.request

import pytest

from stagekit.__main__ import parse_bake
from stagekit.export.html import read_page_document
from stagekit.export.html import size_text

DECK = """
import stagekit as sk

deck = sk.Deck("cli deck")
s = deck.slide("One")
s.add(sk.Text("hello", name="hello"))
s.step(s["hello"].set(opacity=0.5))
deck.slide("Two").add(sk.Text("two"))
deck.save("from-script.html")
other = sk.Deck("other")
other.slide().add(sk.Text("other"))

def make():
    d = sk.Deck("made")
    d.slide().add(sk.Text("made"))
    return d

if __name__ == "__main__":
    raise SystemExit("the main block must not run")
"""

LIVE = """
import stagekit as sk

rise = sk.Slider("rise", 0.5, 2.0, value=1.0)
app = sk.App(sk.Text(sk.computed(lambda rise: f"rise {rise}", rise=rise)), controls=[rise], title="live")
"""


def run(*args, cwd, timeout=120):
    env = {**os.environ, "PYTHONIOENCODING": "utf-8"}
    return subprocess.run(
        [sys.executable, "-m", "stagekit", *args], cwd=cwd, capture_output=True, text=True, timeout=timeout, env=env
    )


@pytest.fixture
def project(tmp_path):
    (tmp_path / "deck.py").write_text(textwrap.dedent(DECK), encoding="utf-8")
    (tmp_path / "live.py").write_text(textwrap.dedent(LIVE), encoding="utf-8")
    return tmp_path


def test_help_explains_the_deck_rule(tmp_path):
    result = run("--help", cwd=tmp_path)
    assert result.returncode == 0
    for command in ("serve", "build", "check", "shot", "sheet", "api", "schema"):
        assert command in result.stdout
    assert "__stagekit__" in result.stdout and "--object" in result.stdout
    assert "first show(...) call" in result.stdout  # the fallback of docs/cli.md
    result = run("build", "--help", cwd=tmp_path)
    assert "python -m stagekit build talk.py -o talk.html" in result.stdout
    assert run(cwd=tmp_path).returncode == 2


def test_build(project):
    result = run("build", "deck.py", "-o", "out.html", cwd=project)
    assert result.returncode == 0, result.stderr
    size = size_text((project / "out.html").stat().st_size)
    assert f"out.html ({size})" in result.stdout  # the real size, in B, KB or MB
    data = read_page_document(project / "out.html")
    assert data["title"] == "cli deck" and len(data["slides"]) == 2
    assert not (project / "from-script.html").exists()  # save() in the script is skipped
    assert "skipped save('from-script.html')" in result.stderr
    result = run("build", "deck.py", cwd=project)
    assert result.returncode == 0 and (project / "deck.html").is_file()


def test_build_object_and_folder(project):
    result = run("build", "deck.py", "--object", "other", "-o", "other.html", cwd=project)
    assert result.returncode == 0, result.stderr
    assert read_page_document(project / "other.html")["title"] == "other"
    result = run("build", "deck.py", "--object", "make", "-o", "site", "--folder", cwd=project)
    assert result.returncode == 0, result.stderr
    assert read_page_document(project / "site" / "index.html")["title"] == "made"
    assert (project / "site" / "runtime" / "index.js").is_file()
    result = run("build", "deck.py", "--object", "nope", cwd=project)
    assert result.returncode == 1 and "defines no 'nope'" in result.stderr and "deck, other" in result.stderr


def test_build_from_json(project):
    import stagekit as sk

    deck = sk.Deck("json deck")
    deck.slide().add(sk.Text("x"))
    deck.to_json(project / "doc.json")
    result = run("build", "doc.json", "-o", "doc.html", cwd=project)
    assert result.returncode == 0, result.stderr
    assert read_page_document(project / "doc.html")["title"] == "json deck"


def test_build_live_without_bake_fails_clearly(project):
    result = run("build", "live.py", "-o", "live.html", cwd=project)
    assert result.returncode == 1
    assert "live-1" in result.stderr and "--bake rise=" in result.stderr and "serve" in result.stderr
    assert not (project / "live.html").exists()
    result = run("build", "live.py", "--bake", "rise", cwd=project)
    assert result.returncode == 1 and "NAME=SAMPLES" in result.stderr


def test_build_with_bake(project):
    result = run("build", "live.py", "-o", "baked.html", "--bake", "rise=5", cwd=project)
    assert result.returncode == 0, result.stderr
    data = read_page_document(project / "baked.html")
    text = json.dumps(data)
    assert '"$live"' not in text and '"$track"' in text
    result = run("check", "live.py", "--no-browser", "--bake", "rise=5", cwd=project)
    assert result.returncode == 0 and json.loads(result.stdout) == []
    result = run("check", "live.py", "--no-browser", "--bake", "rise=2000", cwd=project)
    assert [p["kind"] for p in json.loads(result.stdout)] == ["bake-grid"]


def test_script_errors_show_the_traceback(project):
    (project / "bad.py").write_text("import stagekit\n\nx = 1\nraise ValueError('broken here')\n", encoding="utf-8")
    result = run("build", "bad.py", cwd=project)
    assert result.returncode == 1
    assert "bad.py" in result.stderr and "line 4" in result.stderr and "broken here" in result.stderr
    assert "runpy" not in result.stderr
    (project / "empty.py").write_text("x = 1\n", encoding="utf-8")
    result = run("build", "empty.py", cwd=project)
    assert result.returncode == 1 and "no module-level Deck or App" in result.stderr


def test_a_script_that_only_calls_show(project):
    """show(geometry) at the end of a script: the command line uses the app it would show."""
    script = "import stagekit as sk\n\nsk.show(([[0, 0, 0], [1, 0, 0], [0, 1, 0]], [[0, 1, 2]]), view='top')\n"
    (project / "only_show.py").write_text(script, encoding="utf-8")
    result = run("build", "only_show.py", "-o", "shown.html", cwd=project)
    assert result.returncode == 0, result.stderr
    assert "skipped show()" in result.stderr
    data = read_page_document(project / "shown.html")
    main = data["slides"][0]["root"]["children"][0]
    assert data["mode"] == "app" and [c["type"] for c in main["children"]] == ["viewer"]


def test_check_without_browser(project):
    result = run("check", "deck.py", "--no-browser", cwd=project)
    assert result.returncode == 0, result.stderr
    assert json.loads(result.stdout) == []
    result = run("check", "live.py", "--no-browser", cwd=project)
    problems = json.loads(result.stdout)
    assert result.returncode == 0 and [p["kind"] for p in problems] == ["live"]
    assert set(problems[0]) == {"level", "slide", "step", "element", "kind", "message"}
    assert "no headless check ran" in problems[0]["message"]  # --no-browser: nothing ran
    assert "headless checks ran" not in problems[0]["message"]
    (project / "bad.py").write_text("raise RuntimeError('nope')\n", encoding="utf-8")
    result = run("check", "bad.py", "--no-browser", cwd=project)
    assert result.returncode == 1
    problems = json.loads(result.stdout)
    assert problems[0]["level"] == "error" and problems[0]["kind"] == "script"


def test_check_json_names_the_error_of_a_failing_script(project):
    script = "import stagekit as sk\n\ndeck = sk.Deck()\ndeck.slide().add(sk.Equation('x', fokus='x'))\n"
    (project / "typo.py").write_text(script, encoding="utf-8")
    result = run("check", "typo.py", "--no-browser", cwd=project)
    assert result.returncode == 1
    (message,) = [p["message"] for p in json.loads(result.stdout)]
    assert message.startswith("typo.py failed (typo.py, line 4): TypeError: Equation() has no keyword 'fokus'")
    assert "did you mean 'focus'" in message and "traceback above" not in message


def test_the_deck_carries_its_bake(project):
    two = """
import stagekit as sk

w = sk.Slider("w", 0, 1, value=0.5)
x = sk.Slider("x", 0, 1, value=0.5)
app = sk.App(sk.Text(sk.computed(lambda w, x: f"{w} {x}", w=w, x=x)), controls=[w, x], bake={BAKE})
"""
    (project / "two.py").write_text(two.replace("{BAKE}", "None"), encoding="utf-8")
    result = run("build", "two.py", cwd=project)
    assert result.returncode == 1  # the hint lists every param to bake, with the script's name
    assert "build two.py --bake w=21 --bake x=21" in result.stderr and "bake={'w': 21, 'x': 21}" in result.stderr
    (project / "two.py").write_text(two.replace("{BAKE}", '{"w": 3, x: 2}'), encoding="utf-8")
    result = run("build", "two.py", cwd=project)
    assert result.returncode == 0, result.stderr
    assert '"$live"' not in json.dumps(read_page_document(project / "two.html"))
    result = run("check", "two.py", "--no-browser", cwd=project)
    assert result.returncode == 0 and json.loads(result.stdout) == []  # checked as the baked page
    result = run("check", "two.py", "--no-browser", "--bake", "w=3000", "--bake", "x=2", cwd=project)
    assert [p["kind"] for p in json.loads(result.stdout)] == ["bake-grid"]  # an explicit bake wins


def test_check_reports_invalid_documents(project):
    import stagekit as sk

    deck = sk.Deck("bad doc")
    deck.slide().add(sk.Text("x", name="x"))
    data = deck.document().to_dict()
    data["slides"][0]["steps"].append({"set": {"nobody.opacity": 0.5}, "duration": 1, "ease": "linear"})
    (project / "bad.json").write_text(json.dumps(data), encoding="utf-8")
    result = run("check", "bad.json", "--no-browser", cwd=project)
    assert result.returncode == 1
    problems = json.loads(result.stdout)
    assert problems[0]["kind"] == "reference" and problems[0]["slide"] == 1 and "nobody" in problems[0]["message"]
    data["stagekit"] = 7
    (project / "bad.json").write_text(json.dumps(data), encoding="utf-8")
    problems = json.loads(run("check", "bad.json", "--no-browser", cwd=project).stdout)
    assert problems[0]["kind"] == "schema"


def test_check_payload_thresholds(project):
    script = "import numpy as np\nimport stagekit as sk\ndeck = sk.Deck('big')\n"
    script += "deck.slide().add(sk.Viewer(sk.scene.points_object('p', np.random.rand(200000, 3))))\n"
    (project / "big.py").write_text(script, encoding="utf-8")
    result = run("check", "big.py", "--no-browser", "--max-total-mb", "1", "--max-slide-mb", "1", cwd=project)
    problems = json.loads(result.stdout)
    assert result.returncode == 0  # thresholds are warnings
    assert [p["kind"] for p in problems] == ["payload", "payload"]
    assert problems[1]["slide"] == 1


def test_api_and_schema(tmp_path):
    result = run("api", cwd=tmp_path)
    assert result.returncode == 0
    lines = result.stdout.strip().splitlines()
    import stagekit
    from stagekit.catalog import MODULE_NAMES

    extra = [f"{module}.{name}" for module, names in MODULE_NAMES.items() for name in names]
    assert len(lines) == len(stagekit.__all__) + len(extra)  # and the scene and stop helpers of submodules
    assert any(line.startswith("Deck(") for line in lines)
    assert any(line.startswith("stagekit.scene.mesh_object(") for line in lines)
    detail = run("api", "Viewer", cwd=tmp_path).stdout
    assert "projection" in detail and '"orthographic", "perspective"' in detail and "Example:" in detail
    entries = json.loads(run("api", "--json", cwd=tmp_path).stdout)
    assert [e["name"] for e in entries] == [*stagekit.__all__, *extra]
    one = json.loads(run("api", "Slider", "--json", cwd=tmp_path).stdout)
    assert one["name"] == "Slider" and one["kind"] == "class"
    result = run("api", "Sliderr", cwd=tmp_path)
    assert result.returncode == 1 and "Slider" in result.stderr
    schema = json.loads(run("schema", cwd=tmp_path).stdout)
    assert schema["$schema"].startswith("https://json-schema.org/") and "Node" in schema["$defs"]
    assert run("schema", "-o", "s.json", cwd=tmp_path).returncode == 0
    assert json.loads((tmp_path / "s.json").read_text()) == schema


def test_parse_bake():
    assert parse_bake(None) is None
    assert parse_bake(["a=3", "b=0,0.5"]) == {"a": 3, "b": [0.0, 0.5]}
    with pytest.raises(ValueError, match="NAME=SAMPLES"):
        parse_bake(["a"])
    assert parse_bake(["t=true", "s=a,b", "x=1.5"]) == {"t": [True], "s": ["a", "b"], "x": [1.5]}


def _read_lines(stream, lines):
    for line in iter(stream.readline, ""):
        lines.append(line)


@pytest.mark.skipif(sys.platform.startswith("win"), reason="SIGINT delivery differs on Windows")
def test_serve_and_ctrl_c(project):
    process = subprocess.Popen(
        [sys.executable, "-m", "stagekit", "serve", "live.py", "--no-open"],
        cwd=project,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    lines: list[str] = []
    reader = threading.Thread(target=_read_lines, args=(process.stderr, lines), daemon=True)
    reader.start()
    try:
        deadline = time.monotonic() + 60
        while not any("serving" in line for line in lines):
            assert process.poll() is None, "".join(lines)
            assert time.monotonic() < deadline, "the server did not start"
            time.sleep(0.05)
        url = next(line for line in lines if "serving" in line).split(" at ")[1].split()[0]
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(url + "document", timeout=10) as response:
            assert json.loads(response.read())["title"] == "live"
        process.send_signal(signal.SIGINT)
        assert process.wait(timeout=20) == 0
        reader.join(timeout=5)
        assert any("stopped" in line for line in lines)
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()


def test_param_sets_a_starting_value(project):
    from stagekit.__main__ import apply_params
    from stagekit.server.script import load_script

    deck = load_script(project / "live.py")
    apply_params(deck, {"rise": "1.75"})
    assert deck.document().data["params"]["rise"]["value"] == 1.75
    with pytest.raises(ValueError, match=r"no param 'ris'; params: rise"):
        apply_params(deck, {"ris": "1"})
    with pytest.raises(ValueError, match=r"must be in \[0.5, 2.0\]"):
        apply_params(deck, {"rise": "9"})
    result = run("check", "live.py", "--no-browser", "--param", "rise=9", cwd=project)
    problems = json.loads(result.stdout)
    assert result.returncode == 1 and problems[0]["kind"] == "param" and "[0.5, 2.0]" in problems[0]["message"]
    result = run("check", "live.py", "--no-browser", "--param", "rise=1.5", "--bake", "rise=3", cwd=project)
    assert result.returncode == 0 and json.loads(result.stdout) == []
    for command in ("shot", "sheet"):
        assert "--param NAME=VALUE" in run(command, "--help", cwd=project).stdout


def test_counts_are_singular_for_one():
    from stagekit.__main__ import counted

    assert [counted(1, "page"), counted(3, "page"), counted(0, "slide"), counted(1, "frame")] == [
        "1 page",
        "3 pages",
        "0 slides",
        "1 frame",
    ]
