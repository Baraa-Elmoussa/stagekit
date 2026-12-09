"""Live server (WP6): routes, the WebSocket protocol over a real uvicorn server, cache, hot reload."""

import json
import os
import textwrap
import threading
import time
import urllib.error
import urllib.request

import numpy as np
import pytest

pytest.importorskip("starlette")
pytest.importorskip("uvicorn")
websockets_sync = pytest.importorskip("websockets.sync.client")

import stagekit as sk  # noqa: E402
from stagekit.server.app import LiveServer  # noqa: E402
from stagekit.server.app import ResultCache  # noqa: E402
from stagekit.server.protocol import decode_update  # noqa: E402

OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def get(url):
    with OPENER.open(url, timeout=10) as response:
        return response.status, response.headers, response.read()


def connect(server):
    return websockets_sync.connect(server.url.replace("http://", "ws://") + "ws", proxy=None, open_timeout=10)


def params(ws, seq, **values):
    ws.send(json.dumps({"type": "params", "seq": seq, "values": values}))


def receive(ws, timeout=10):
    """The next message: ("update", UpdateMessage) or ("text", dict)."""
    message = ws.recv(timeout=timeout)
    if isinstance(message, str):
        return "text", json.loads(message)
    return "update", decode_update(message)


class Counter:
    def __init__(self):
        self.calls = 0
        self.lock = threading.Lock()

    def hit(self):
        with self.lock:
            self.calls += 1


@pytest.fixture
def live():
    """An app with two independent live values (a slow array of `a`, a text of `b`) on a running server."""
    counts = {"a": Counter(), "b": Counter()}
    delay = {"a": 0.0}

    def wave(a):
        counts["a"].hit()
        time.sleep(delay["a"])
        if a > 90:
            raise ValueError(f"a = {a} is too large")
        x = np.linspace(0, a, 1000).astype(np.float32)
        return x, x

    def caption(b):
        counts["b"].hit()
        return f"b = {b:g}"

    a = sk.Slider("a", 0, 100, value=1)
    b = sk.Slider("b", 0, 10, value=1)
    fixed = np.linspace(0, 5, 1000).astype(np.float32)  # what wave(5) returns: a document buffer
    app = sk.App(
        sk.Viewer(([[0, 0, 0], [1, 0, 0], [0, 1, 0]], [[0, 1, 2]]), name="v"),
        sk.Plot(sk.Series(fixed, fixed), name="p"),
        sk.Text(sk.computed(caption, b=b), name="caption"),
        sk.Plot(sk.computed(wave, a=a), name="wave"),
        controls=[a, b],
        title="live test",
    )
    server = LiveServer(app, reload=False).start(quiet=True)
    try:
        yield server, counts, delay
    finally:
        server.stop()


def test_routes(live):
    server, _, _ = live
    status, headers, body = get(server.url)
    page = body.decode()
    assert status == 200 and 'src="/runtime/index.js"' in page and "stagekit-document" not in page
    status, headers, body = get(server.url + "document")
    document = json.loads(body)
    assert document["title"] == "live test" and document["mode"] == "app"
    assert '"$live"' in body.decode()
    assert headers["Cache-Control"] == "no-store"
    status, headers, body = get(server.url + "runtime/index.js")
    assert status == 200 and b"stagekit" in body
    status, _, _ = get(server.url + "runtime/index.css")
    assert status == 200
    for key, entry in document["buffers"].items():
        status, _, body = get(server.url + f"buffers/{key}.bin")
        assert status == 200 and len(body) == int(np.prod(entry["shape"])) * 4
    with pytest.raises(urllib.error.HTTPError) as info:
        get(server.url + "buffers/nope.bin")
    assert info.value.code == 404


def test_large_buffers_are_sidecar_files():
    big = np.zeros((20000, 3), dtype=np.float32)
    deck = sk.Deck("big")
    deck.slide().add(sk.Viewer(sk.scene.points_object("cloud", big), name="v"))
    with LiveServer(deck, reload=False).start(quiet=True) as server:
        document = json.loads(get(server.url + "document")[2])
        urls = [e for e in document["buffers"].values() if "url" in e]
        assert urls and all(e["url"].startswith("buffers/") for e in urls)
        status, _, body = get(server.url + urls[0]["url"])
        assert status == 200 and len(body) == big.nbytes


def test_params_message_gets_a_binary_update(live):
    server, counts, _ = live
    document = json.loads(get(server.url + "document")[2])
    with connect(server) as ws:
        params(ws, 0, a=5, b=2)
        kind, update = receive(ws)
        assert kind == "update" and update.seq == 0
        assert set(update.values) == {"live-1", "live-2"}  # seq 0 answers every live id
        assert update.values["live-1"] == "b = 2"
        series = update.values["live-2"][0]
        assert series["x"]["$ref"] in document["buffers"]  # wave(5) equals the static series
        assert not set(update.buffers) & set(document["buffers"])  # never re-send a document buffer
        params(ws, 1, a=6, b=2)
        kind, update = receive(ws)
        assert set(update.values) == {"live-2"}
        x = update.buffers[update.values["live-2"][0]["x"]["$ref"]]
        assert x.dtype == np.float32 and x.shape == (1000,) and x[-1] == pytest.approx(6.0)


def test_unrelated_slider_recomputes_nothing_and_cache_is_used(live):
    server, counts, _ = live
    with connect(server) as ws:
        params(ws, 0, a=5, b=2)
        receive(ws)
        a0, b0 = counts["a"].calls, counts["b"].calls
        params(ws, 1, a=5, b=3)  # only b moved
        kind, update = receive(ws)
        assert update.seq == 1 and set(update.values) == {"live-1"}
        assert counts["a"].calls == a0 and counts["b"].calls == b0 + 1
        params(ws, 2, a=5, b=2)  # back to a value computed before: cached
        kind, update = receive(ws)
        assert update.values == {"live-1": "b = 2"}
        assert counts["b"].calls == b0 + 1
        assert server.session.cache.hits >= 1
    with connect(server) as ws:  # a new client gets everything, from the cache
        params(ws, 0, a=5, b=2)
        kind, update = receive(ws)
        assert set(update.values) == {"live-1", "live-2"}
        assert counts["a"].calls == a0 and counts["b"].calls == b0 + 1


def test_flood_keeps_only_the_latest_message(live):
    server, counts, delay = live
    delay["a"] = 0.05
    with connect(server) as ws:
        params(ws, 0, a=1, b=1)
        receive(ws)
        before = counts["a"].calls
        for seq in range(1, 51):
            params(ws, seq, a=seq / 2, b=1)
        answered = []
        while not answered or answered[-1] != 50:
            kind, update = receive(ws)
            assert kind == "update"
            answered.append(update.seq)
        assert answered == sorted(answered)
        computations = counts["a"].calls - before
        assert computations <= 6  # far fewer than 50
        assert len(answered) < 10
        series = update.values["live-2"][0]
        assert update.buffers[series["x"]["$ref"]][-1] == pytest.approx(25.0)
    assert server.session.stats["dropped"] >= 40


def test_raising_function_reports_error_and_keeps_serving(live, capsys):
    server, counts, _ = live
    with connect(server) as ws:
        params(ws, 0, a=1, b=1)
        receive(ws)
        params(ws, 1, a=95, b=1)
        kind, message = receive(ws)
        assert kind == "text" and message["type"] == "error" and message["seq"] == 1
        assert "too large" in message["message"] and "live-2" in message["message"]
        params(ws, 2, a=3, b=1)
        kind, update = receive(ws)
        assert kind == "update" and update.seq == 2 and "live-2" in update.values
        ws.send("not json")
        kind, message = receive(ws)
        assert message["type"] == "error" and message["seq"] is None and "not JSON" in message["message"]
        params(ws, 3, a=200, b=1)  # outside the slider: a clear error, not a crash
        kind, message = receive(ws)
        assert message["type"] == "error" and "[0.0, 100.0]" in message["message"]
    assert "too large" in capsys.readouterr().err


def test_result_cache_is_bounded():
    cache = ResultCache(max_entries=3, max_bytes=100)
    for i in range(5):
        cache.put(i, i, nbytes=10)
    assert len(cache) == 3 and cache.get(0) is None and cache.get(4) == 4
    cache.put("big", "x", nbytes=80)
    assert cache.nbytes <= 100 and cache.get("big") == "x"


# ----------------------------------------------------------------------------------------------
# hot reload
# ----------------------------------------------------------------------------------------------

SCRIPT = """
import stagekit as sk
from helper import caption

rise = sk.Slider("rise", 0, 2, value=1)
deck = sk.App(sk.Text(sk.computed(caption, rise=rise), name="t"), controls=[rise], title={title!r})
deck.save("should-not-exist.html")
if __name__ == "__main__":
    deck.serve()
"""


def write(path, text):
    path.write_text(textwrap.dedent(text), encoding="utf-8")
    later = time.time() + 2 + (getattr(write, "n", 0))
    write.n = getattr(write, "n", 0) + 1
    os.utime(path, (later, later))


def wait_for(ws, kind, timeout=10):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        got, message = receive(ws, timeout=deadline - time.monotonic())
        if got == "text" and message["type"] == kind:
            return message
    raise AssertionError(f"no {kind} message")


def test_hot_reload(tmp_path, monkeypatch, capsys):
    monkeypatch.chdir(tmp_path)
    write(tmp_path / "helper.py", "def caption(rise):\n    return f'one {rise}'\n")
    script = tmp_path / "deck.py"
    write(script, SCRIPT.format(title="first"))
    server = LiveServer(script=script, reload=True, poll_interval=0.05).start(quiet=True)
    try:
        assert json.loads(get(server.url + "document")[2])["title"] == "first"
        assert not (tmp_path / "should-not-exist.html").exists()
        with connect(server) as ws:
            params(ws, 0, rise=1)
            assert receive(ws)[1].values == {"live-1": "one 1.0"}
            write(script, SCRIPT.format(title="second"))
            wait_for(ws, "reload")
            assert json.loads(get(server.url + "document")[2])["title"] == "second"
            params(ws, 1, rise=1)
            assert receive(ws)[1].values == {"live-1": "one 1.0"}  # after a reload every live id is sent
            write(tmp_path / "helper.py", "def caption(rise):\n    return f'two {rise}'\n")
            wait_for(ws, "reload")
            params(ws, 2, rise=1)
            assert receive(ws)[1].values == {"live-1": "two 1.0"}  # a local module change reloads too
            write(script, "import stagekit as sk\nraise RuntimeError('broken on purpose')\n")
            error = wait_for(ws, "error")
            assert "broken on purpose" in error["message"] and error["seq"] is None
            assert json.loads(get(server.url + "document")[2])["title"] == "second"  # last good document
        assert "broken on purpose" in capsys.readouterr().err
    finally:
        server.stop()


def test_script_that_fails_at_start_serves_its_error(tmp_path):
    script = tmp_path / "bad.py"
    write(script, "x = 1 / 0\n")
    with LiveServer(script=script, reload=True, poll_interval=0.05).start(quiet=True) as server:
        document = json.loads(get(server.url + "document")[2])
        code = document["slides"][0]["root"]["children"][0]["props"]["code"]
        assert "ZeroDivisionError" in code
        write(script, "import stagekit as sk\ndeck = sk.Deck('fixed')\ndeck.slide().add(sk.Text('ok'))\n")
        deadline = time.monotonic() + 10
        while json.loads(get(server.url + "document")[2])["title"] != "fixed":
            assert time.monotonic() < deadline, "the fixed script was not reloaded"
            time.sleep(0.05)


# ----------------------------------------------------------------------------------------------
# reload in mid-computation, buffers already held, stale seqs, several clients, hosts and origins
# ----------------------------------------------------------------------------------------------


class FakeSocket:
    def __init__(self):
        self.out = []

    async def send_text(self, text):
        self.out.append(("text", text))

    async def send_bytes(self, data):
        self.out.append(("bytes", data))

    def updates(self):
        return [decode_update(data) for kind, data in self.out if kind == "bytes"]


def test_reload_during_a_computation_drops_the_old_result():
    import asyncio

    from stagekit.server.app import Session
    from stagekit.server.app import _Connection
    from stagekit.server.protocol import ParamsMessage

    gate = threading.Event()

    def old(rise):
        gate.wait(5)  # still running when the script is reloaded
        return f"OLD {rise}"

    def new(rise):
        return f"NEW {rise}"

    def document(f):
        rise = sk.Slider("rise", 0.0, 1.0, value=0.5)
        return sk.App(sk.Text(sk.computed(f, rise=rise)), controls=[rise]).document()

    async def main():
        session = Session(document(old))
        a = _Connection(FakeSocket(), session)
        worker_a = asyncio.create_task(a.work())
        a.receive(ParamsMessage(0, {"rise": 0.5}))
        await asyncio.sleep(0.1)  # old() is computing in the pool
        await session.replace(document(new))  # hot reload: same live id "live-1", same values
        gate.set()
        await asyncio.sleep(0.3)  # the old computation lands
        assert all(value[0] != "OLD 0.5" for value, _ in session.cache._items.values())
        assert a.websocket.updates() == []  # its frame is dropped too (the client reloads)
        b = _Connection(FakeSocket(), session)  # the reloaded page
        worker_b = asyncio.create_task(b.work())
        b.receive(ParamsMessage(0, {"rise": 0.5}))
        await asyncio.sleep(0.3)
        assert [u.values for u in b.websocket.updates()] == [{"live-1": "NEW 0.5"}]
        worker_a.cancel()
        worker_b.cancel()
        session.close()

    asyncio.run(main())


def test_buffers_the_client_holds_are_not_sent_again():
    def arch(rise):
        vertices = np.array([[0, 0, 0], [1, 0, 0], [1, 1, rise], [0, 1, rise]], float)
        return vertices, [[0, 1, 2, 3]]

    rise = sk.Slider("rise", 0.5, 2.0, value=1.0)
    app = sk.App(sk.Viewer(sk.computed(arch, rise=rise), name="v"), controls=[rise])
    with LiveServer(app, reload=False).start(quiet=True) as server, connect(server) as ws:
        frames = []
        for seq, r in enumerate([1.0, 1.5, 1.0, 1.0001]):
            params(ws, seq, rise=r)
            frames.append(receive(ws)[1])
        first, second, back, _ = frames
        assert len(first.buffers) == 4  # positions, triangles, edges and the face index of the first answer
        assert len(second.buffers) == 1  # only the new positions: the topology is held by the client
        positions = second.values["live-1"][0]["positions"]["$ref"]
        assert set(second.buffers) == {positions}
        # back to rise = 1: the client dropped those positions when they stopped being used: sent again
        assert set(back.buffers) == {back.values["live-1"][0]["positions"]["$ref"]}
        assert back.values["live-1"][0]["positions"] == first.values["live-1"][0]["positions"]


def test_a_stale_seq_is_ignored(live):
    server, counts, _ = live
    with connect(server) as ws:
        params(ws, 0, a=1, b=1)
        receive(ws)
        params(ws, 5, a=1, b=5)
        assert receive(ws)[1].seq == 5
        params(ws, 3, a=1, b=3)  # older than the last one received: never answered
        params(ws, 6, a=1, b=6)
        kind, update = receive(ws)
        assert update.seq == 6 and update.values == {"live-1": "b = 6"}
    assert server.session.stats["dropped"] >= 1


def test_two_clients_at_once(live):
    server, counts, delay = live
    delay["a"] = 0.05
    with connect(server) as one, connect(server) as two:
        params(one, 0, a=2, b=1)
        params(two, 0, a=3, b=7)
        params(one, 1, a=4, b=1)
        got_one = [receive(one)[1], receive(one)[1]]
        got_two = receive(two)[1]
        assert [u.seq for u in got_one] == [0, 1] and got_two.seq == 0
        assert got_two.values["live-1"] == "b = 7" and got_one[0].values["live-1"] == "b = 1"
        x_one = got_one[1].buffers[got_one[1].values["live-2"][0]["x"]["$ref"]]
        x_two = got_two.buffers[got_two.values["live-2"][0]["x"]["$ref"]]
        assert x_one[-1] == pytest.approx(4.0) and x_two[-1] == pytest.approx(3.0)


def test_foreign_hosts_and_origins_are_refused():
    from websockets.exceptions import InvalidStatus

    app = sk.App(sk.Text("hi"), title="hosts")
    with LiveServer(app, reload=False).start(quiet=True) as server:
        url = server.url
        port = server.port
        for host in (f"localhost:{port}", f"127.0.0.1:{port}", f"talk.localhost:{port}"):
            request = urllib.request.Request(url + "document", headers={"Host": host})
            assert OPENER.open(request, timeout=10).status == 200
        request = urllib.request.Request(url + "document", headers={"Host": f"evil.example:{port}"})
        with pytest.raises(urllib.error.HTTPError) as info:
            OPENER.open(request, timeout=10)
        assert info.value.code == 400 and b"allowed_hosts" in info.value.read()
        ws_url = url.replace("http://", "ws://") + "ws"
        with websockets_sync.connect(ws_url, proxy=None, origin=url.rstrip("/"), open_timeout=10) as ws:
            params(ws, 0)
            assert receive(ws)[0] == "update"
        for origin in ("http://evil.example", f"http://evil.example:{port}", "http://127.0.0.1:1", "null"):
            with pytest.raises(InvalidStatus) as info:
                websockets_sync.connect(ws_url, proxy=None, origin=origin, open_timeout=10)
            assert info.value.response.status_code == 403
    with LiveServer(app, reload=False, allowed_hosts=["talk.example"]).start(quiet=True) as server:
        request = urllib.request.Request(server.url + "document", headers={"Host": "talk.example"})
        assert OPENER.open(request, timeout=10).status == 200


def test_one_call_serves_two_places_of_the_same_function():
    counter = Counter()

    def deformed(w):
        counter.hit()
        return ([[0, 0, 0], [1, 0, 0], [0, 1, w]], [[0, 1, 2]])

    w = sk.Slider("w", 0.0, 1.0, value=0.5)
    app = sk.App(
        sk.Viewer(sk.computed(deformed, w=w), name="a"), sk.Viewer(sk.computed(deformed, w=w), name="b"), controls=[w]
    )
    with LiveServer(app, reload=False).start(quiet=True) as server, connect(server) as ws:
        params(ws, 0, w=0.5)
        assert set(receive(ws)[1].values) == {"live-1", "live-2"}
        params(ws, 1, w=0.25)
        assert set(receive(ws)[1].values) == {"live-1", "live-2"}
    assert counter.calls == 2
