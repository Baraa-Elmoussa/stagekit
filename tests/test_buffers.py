import base64

import numpy as np
import pytest

from stagekit.scene.buffers import BufferStore
from stagekit.scene.buffers import buffer_id
from stagekit.scene.buffers import wire_array


def test_dtype_conversions():
    assert wire_array([1.0, 2.0]).dtype == np.float32
    assert wire_array(np.array([1, 2], dtype=np.int64)).dtype == np.int32
    assert wire_array(np.array([1, 2], dtype=np.uint64)).dtype == np.uint32
    assert wire_array(np.array([True, False])).dtype == np.uint8
    with pytest.raises(ValueError, match="does not fit"):
        wire_array(np.array([2**40]))
    with pytest.raises(TypeError, match="cannot store"):
        wire_array(np.array(["a"]))


def test_little_endian_and_contiguous():
    big = np.arange(6, dtype=">f4").reshape(2, 3).T
    a = wire_array(big)
    assert a.dtype.byteorder in ("<", "=") and a.flags.c_contiguous
    assert a.tobytes() == np.ascontiguousarray(big.astype("<f4")).tobytes()


def test_dedupe_by_content():
    store = BufferStore()
    a = store.add(np.zeros((4, 3), dtype=np.float32))
    b = store.add(np.zeros((4, 3), dtype=np.float64))
    c = store.add(np.zeros((3, 4), dtype=np.float32))
    assert a == b != c
    assert len(store) == 2
    assert a.startswith("b") and len(a) == 17
    assert buffer_id(store.get(a)) == a
    assert not store.get(a).flags.writeable


def test_base64_round_trip_and_bytes():
    store = BufferStore()
    data = np.arange(12, dtype=np.uint32).reshape(4, 3)
    key = store.add(data)
    entry = store.to_json()[key]
    assert entry["dtype"] == "uint32" and entry["shape"] == [4, 3]
    raw = base64.b64decode(entry["data"])
    assert raw == data.astype("<u4").tobytes()
    again = BufferStore.from_json(store.to_json())
    assert np.array_equal(again.get(key), data)


def test_sidecar_files(tmp_path):
    store = BufferStore()
    key = store.add(np.linspace(0, 1, 5))
    entries = store.to_json(mode="url", url_prefix="talk_files/")
    assert entries[key]["url"] == f"talk_files/{key}.bin"
    paths = store.write(tmp_path / "talk_files")
    assert paths[0].read_bytes() == store.get(key).tobytes()
    again = BufferStore.from_json(entries, base_path=tmp_path)
    assert np.allclose(again.get(key), np.linspace(0, 1, 5))


def test_from_json_checks_length():
    entry = {"x": {"dtype": "float32", "shape": [3], "data": base64.b64encode(b"\0" * 8).decode()}}
    with pytest.raises(ValueError, match="8 bytes do not match"):
        BufferStore.from_json(entry)
