"""The live protocol: messages between the browser runtime and a serving Python process.

Pure functions and small dataclasses; the server itself is ``stagekit.server.app`` (WP6). The
TypeScript twin is ``frontend/src/contract/protocol.ts``; both are tested against the same frame
fixture (``tests/fixtures/frames/update.bin``).

Transport: one WebSocket at :data:`WS_PATH`.

- client -> server, text: ``{"type": "params", "seq": n, "values": {param: value, ...}}``
  (the full current value of every param any ``$live`` value depends on; ``seq`` strictly increases
  per connection, starting at 0 right after the socket opens);
- server -> client, binary: one update frame (see :func:`encode_update`) answering one params
  message, with the same ``seq``;
- server -> client, text: ``{"type": "reload"}`` (the script changed: fetch ``/document`` again) and
  ``{"type": "error", "seq": n | null, "message": "..."}`` (a ``$live`` function raised).

Latest seq wins: the server computes only the newest params message it has received (older queued
ones are dropped) and the client applies an update only when its ``seq`` is greater than the last
applied one.
"""

from __future__ import annotations

import json
import struct
from collections.abc import Iterable
from collections.abc import Mapping
from dataclasses import dataclass
from dataclasses import field
from typing import Any

import numpy as np

from .._contract import DTYPES
from ..scene.buffers import BufferStore
from ..scene.buffers import wire_array

__all__ = [
    "WS_PATH",
    "DOCUMENT_PATH",
    "RUNTIME_PATH",
    "BUFFERS_PATH",
    "HEADER_ALIGN",
    "ParamsMessage",
    "ReloadMessage",
    "ErrorMessage",
    "UpdateMessage",
    "encode_text",
    "decode_text",
    "encode_update",
    "decode_update",
    "buffer_refs",
]

WS_PATH = "/ws"
"""WebSocket endpoint of the live server."""
DOCUMENT_PATH = "/document"
"""The document as JSON (GET) in live mode."""
RUNTIME_PATH = "/runtime/"
"""Prefix of the runtime files (``index.js``, ``index.css``) in live mode."""
BUFFERS_PATH = "/buffers/"
"""Prefix of buffer files (``<id>.bin``) when the live document uses ``url`` buffers."""
HEADER_ALIGN = 8
"""Every buffer in an update frame starts at a multiple of this many bytes from the frame start."""


@dataclass
class ParamsMessage:
    """Client -> server: current param values.

    Attributes
    ----------
    seq : int
        Sequence number, strictly increasing per connection.
    values : dict
        Param name -> value.
    """

    seq: int
    values: dict[str, Any]
    type: str = field(default="params", init=False)


@dataclass
class ReloadMessage:
    """Server -> client: the document changed; fetch it again and re-render."""

    type: str = field(default="reload", init=False)


@dataclass
class ErrorMessage:
    """Server -> client: computing the values for ``seq`` failed.

    Attributes
    ----------
    seq : int or None
        The params message that failed, or None for an error outside a computation.
    message : str
        Human-readable error (the Python exception text).
    """

    seq: int | None
    message: str
    type: str = field(default="error", init=False)


@dataclass
class UpdateMessage:
    """Server -> client (binary): ``$live`` values for one params message.

    Attributes
    ----------
    seq : int
        The ``seq`` of the params message answered.
    values : dict
        ``$live`` id -> JSON value whose arrays are ``{"$ref": id}``.
    buffers : dict
        Buffer id -> array, for every ``$ref`` in ``values`` that is not in the document's buffers.
    """

    seq: int
    values: dict[str, Any]
    buffers: dict[str, np.ndarray]
    type: str = field(default="update", init=False)


def _check_seq(seq: Any) -> int:
    if isinstance(seq, bool) or not isinstance(seq, int) or seq < 0:
        raise ValueError(f"seq must be an integer >= 0; got {seq!r}")
    return seq


def encode_text(message: ParamsMessage | ReloadMessage | ErrorMessage) -> str:
    """Encode a text message as compact JSON.

    Examples
    --------
    >>> encode_text(ParamsMessage(3, {"rise": 1.5}))
    '{"type":"params","seq":3,"values":{"rise":1.5}}'
    """
    if isinstance(message, ParamsMessage):
        data: dict[str, Any] = {"type": "params", "seq": _check_seq(message.seq), "values": message.values}
    elif isinstance(message, ReloadMessage):
        data = {"type": "reload"}
    elif isinstance(message, ErrorMessage):
        data = {
            "type": "error",
            "seq": None if message.seq is None else _check_seq(message.seq),
            "message": str(message.message),
        }
    else:
        raise TypeError(f"not a text message: {message!r}")
    return json.dumps(data, separators=(",", ":"), allow_nan=False)


def decode_text(text: str | bytes) -> ParamsMessage | ReloadMessage | ErrorMessage:
    """Decode a text message; raise ``ValueError`` for anything malformed.

    Examples
    --------
    >>> decode_text('{"type":"params","seq":0,"values":{}}')
    ParamsMessage(seq=0, values={}, type='params')
    """
    try:
        data = json.loads(text)
    except json.JSONDecodeError as error:
        raise ValueError(f"message is not JSON: {error}") from None
    if not isinstance(data, dict):
        raise ValueError("message must be a JSON object")
    kind = data.get("type")
    if kind == "params":
        values = data.get("values")
        if not isinstance(values, dict):
            raise ValueError("params message needs a 'values' object")
        return ParamsMessage(_check_seq(data.get("seq")), values)
    if kind == "reload":
        return ReloadMessage()
    if kind == "error":
        seq = data.get("seq")
        return ErrorMessage(None if seq is None else _check_seq(seq), str(data.get("message", "")))
    raise ValueError(f"unknown message type {kind!r}; valid types: params, reload, error (update is binary)")


def buffer_refs(value: Any) -> list[str]:
    """Every ``$ref`` id inside a JSON value, in first-seen order.

    Examples
    --------
    >>> buffer_refs({"a": [{"$ref": "b1"}, {"$ref": "b2"}], "b": {"$ref": "b1"}})
    ['b1', 'b2']
    """
    found: list[str] = []
    stack = [value]
    while stack:
        item = stack.pop(0)
        if isinstance(item, dict):
            if len(item) == 1 and isinstance(item.get("$ref"), str):
                if item["$ref"] not in found:
                    found.append(item["$ref"])
                continue
            stack[0:0] = list(item.values())
        elif isinstance(item, list):
            stack[0:0] = list(item)
    return found


def _pad(n: int) -> int:
    return (-n) % HEADER_ALIGN


def encode_update(
    seq: int,
    values: dict[str, Any],
    buffers: BufferStore | Mapping[str, Any],
    skip: Iterable[str] = (),
) -> bytes:
    """Encode an update frame.

    Layout (all integers little-endian)::

        [uint32 n][n bytes: UTF-8 JSON header, padded with spaces so that 4 + n is a multiple of 8]
        [buffer section: each buffer's raw bytes, each starting at an offset that is a multiple of 8]

    The header is ``{"type": "update", "seq", "values", "buffers": {id: {"dtype", "shape",
    "offset", "length"}}}``; ``offset`` counts bytes from the start of the buffer section and
    ``length`` is the byte length.

    Parameters
    ----------
    seq : int
        The ``seq`` of the params message answered.
    values : dict
        ``$live`` id -> JSON value with ``{"$ref": id}`` for arrays.
    buffers : BufferStore or mapping
        Where the referenced arrays are found.
    skip : iterable of str, optional
        Ids the client already has (the document's buffers): not sent.

    Returns
    -------
    bytes
    """
    skip = set(skip)
    ids = [key for key in buffer_refs(values) if key not in skip]
    arrays: dict[str, np.ndarray] = {}
    for key in ids:
        if isinstance(buffers, BufferStore):
            if key not in buffers:
                raise KeyError(f"update references buffer {key!r}, which is neither in the store nor skipped")
            arrays[key] = buffers.get(key)
        else:
            if key not in buffers:
                raise KeyError(f"update references buffer {key!r}, which is neither given nor skipped")
            arrays[key] = wire_array(buffers[key])
    entries: dict[str, dict] = {}
    chunks: list[bytes] = []
    offset = 0
    for key, array in arrays.items():
        raw = array.tobytes()
        entries[key] = {
            "dtype": array.dtype.name,
            "shape": [int(n) for n in array.shape],
            "offset": offset,
            "length": len(raw),
        }
        chunks.append(raw)
        pad = _pad(len(raw))
        if pad:
            chunks.append(b"\0" * pad)
        offset += len(raw) + pad
    header = {"type": "update", "seq": _check_seq(seq), "values": values, "buffers": entries}
    text = json.dumps(header, separators=(",", ":"), allow_nan=False).encode("utf-8")
    text += b" " * _pad(4 + len(text))
    return struct.pack("<I", len(text)) + text + b"".join(chunks)


def decode_update(frame: bytes | bytearray | memoryview) -> UpdateMessage:
    """Decode an update frame (inverse of :func:`encode_update`).

    Returns
    -------
    UpdateMessage
        Arrays are read-only views into ``frame``.
    """
    frame = bytes(frame)
    if len(frame) < 4:
        raise ValueError("update frame is shorter than its 4-byte header length")
    (n,) = struct.unpack_from("<I", frame, 0)
    if 4 + n > len(frame):
        raise ValueError(f"update frame header length {n} exceeds the frame ({len(frame)} bytes)")
    header = json.loads(frame[4 : 4 + n].decode("utf-8"))
    if not isinstance(header, dict) or header.get("type") != "update":
        raise ValueError("update frame header must be a JSON object with type 'update'")
    start = 4 + n
    arrays = {}
    for key, entry in header.get("buffers", {}).items():
        if entry["dtype"] not in DTYPES:
            raise ValueError(f"buffer {key!r}: unknown dtype {entry['dtype']!r}")
        dtype = np.dtype(entry["dtype"]).newbyteorder("<")
        begin = start + entry["offset"]
        end = begin + entry["length"]
        if end > len(frame):
            raise ValueError(f"buffer {key!r} runs past the end of the frame")
        count = entry["length"] // dtype.itemsize
        arrays[key] = np.frombuffer(frame, dtype=dtype, count=count, offset=begin).reshape(entry["shape"])
    return UpdateMessage(_check_seq(header["seq"]), header["values"], arrays)
