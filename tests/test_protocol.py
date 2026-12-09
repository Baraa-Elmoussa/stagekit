import json
import struct

import numpy as np
import pytest

from conftest import FIXTURES
from stagekit.scene.buffers import BufferStore
from stagekit.server.protocol import HEADER_ALIGN
from stagekit.server.protocol import ErrorMessage
from stagekit.server.protocol import ParamsMessage
from stagekit.server.protocol import ReloadMessage
from stagekit.server.protocol import buffer_refs
from stagekit.server.protocol import decode_text
from stagekit.server.protocol import decode_update
from stagekit.server.protocol import encode_text
from stagekit.server.protocol import encode_update


def test_text_messages_round_trip():
    for message in (
        ParamsMessage(4, {"rise": 1.5, "mode": "a"}),
        ReloadMessage(),
        ErrorMessage(3, "boom"),
        ErrorMessage(None, "x"),
    ):
        assert decode_text(encode_text(message)) == message
    assert json.loads(encode_text(ParamsMessage(0, {}))) == {"type": "params", "seq": 0, "values": {}}
    with pytest.raises(ValueError, match="unknown message type"):
        decode_text('{"type": "hello"}')
    with pytest.raises(ValueError, match="seq"):
        decode_text('{"type": "params", "seq": -1, "values": {}}')


def test_update_frame_layout_and_round_trip():
    store = BufferStore()
    a = store.add(np.arange(5, dtype=np.uint8))  # 5 bytes: padded to 8
    b = store.add(np.arange(6, dtype=np.float32).reshape(2, 3))
    known = store.add(np.ones(3, dtype=np.float32))
    values = {"live-1": {"x": {"$ref": a}, "y": [{"$ref": b}, {"$ref": known}]}, "live-2": "text"}
    frame = encode_update(7, values, store, skip=[known])
    (n,) = struct.unpack_from("<I", frame, 0)
    assert (4 + n) % HEADER_ALIGN == 0
    header = json.loads(frame[4 : 4 + n])
    assert header["type"] == "update" and header["seq"] == 7
    assert set(header["buffers"]) == {a, b}
    for entry in header["buffers"].values():
        assert entry["offset"] % HEADER_ALIGN == 0
    message = decode_update(frame)
    assert message.seq == 7 and message.values == values
    assert np.array_equal(message.buffers[a], np.arange(5, dtype=np.uint8))
    assert np.array_equal(message.buffers[b], np.arange(6, dtype=np.float32).reshape(2, 3))


def test_update_needs_every_buffer():
    with pytest.raises(KeyError, match="neither"):
        encode_update(0, {"live-1": {"$ref": "bmissing"}}, BufferStore())


def test_buffer_refs_order():
    assert buffer_refs([{"$ref": "a"}, {"k": {"$ref": "b"}}, {"$ref": "a"}]) == ["a", "b"]


def test_frame_fixture_matches_expected():
    frame = (FIXTURES / "frames" / "update.bin").read_bytes()
    expected = json.loads((FIXTURES / "frames" / "update.json").read_text())
    message = decode_update(frame)
    assert message.seq == expected["seq"]
    assert message.values == expected["values"]
    assert set(message.buffers) == set(expected["buffers"])
    for key, entry in expected["buffers"].items():
        array = message.buffers[key]
        assert array.dtype.name == entry["dtype"] and list(array.shape) == entry["shape"]
        assert np.allclose(array.reshape(-1), entry["values"])
