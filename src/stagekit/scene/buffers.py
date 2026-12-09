"""Binary buffers of a document: typed arrays stored once, referenced by id.

A buffer is a C-contiguous (row-major), little-endian numpy array of one of the contract dtypes
(``int8``, ``uint8``, ``int16``, ``uint16``, ``int32``, ``uint32``, ``float32``). Its id is
``"b"`` plus 16 hex digits of a BLAKE2b hash of dtype, shape and bytes, so equal arrays share
one id and an id always denotes the same bytes (across documents and live frames).

Part of the WP1 seam: every array an element or scene object holds reaches the wire through
:meth:`BufferStore.add`.
"""

from __future__ import annotations

import base64
import hashlib
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import numpy as np

from .._contract import DTYPES

__all__ = ["BufferStore", "wire_array", "buffer_id"]


def wire_array(array: Any) -> np.ndarray:
    """Convert an array-like to a contract array: allowed dtype, little-endian, C-contiguous.

    Conversion rules: ``bool`` becomes ``uint8``; ``float16`` and ``float64`` become ``float32``;
    ``int64`` / ``uint64`` become ``int32`` / ``uint32`` when every value fits, else an error.

    Parameters
    ----------
    array : array_like
        Numeric data.

    Returns
    -------
    numpy.ndarray

    Examples
    --------
    >>> wire_array([[0.0, 1.0, 2.0]]).dtype
    dtype('float32')
    """
    a = np.asarray(array)
    kind = a.dtype.kind
    if kind == "b":
        a = a.astype(np.uint8)
    elif kind == "f":
        if a.dtype != np.float32:
            a = a.astype(np.float32)
    elif kind in "iu":
        name = a.dtype.name
        if name in ("int64", "uint64"):
            target = np.int32 if kind == "i" else np.uint32
            info = np.iinfo(target)
            if a.size and (a.min() < info.min or a.max() > info.max):
                raise ValueError(f"{name} array does not fit in {np.dtype(target).name}")
            a = a.astype(target)
    else:
        raise TypeError(f"cannot store an array of dtype {a.dtype} in a buffer; use one of {', '.join(DTYPES)}")
    if a.dtype.name not in DTYPES:
        raise TypeError(f"cannot store dtype {a.dtype}; use one of {', '.join(DTYPES)}")
    a = a.astype(a.dtype.newbyteorder("<"), copy=False)
    return np.ascontiguousarray(a)


def buffer_id(array: np.ndarray) -> str:
    """Content id of a contract array (see module docstring)."""
    h = hashlib.blake2b(digest_size=8)
    h.update(array.dtype.name.encode())
    h.update(repr(tuple(int(n) for n in array.shape)).encode())
    h.update(array.tobytes())
    return "b" + h.hexdigest()


class BufferStore:
    """Typed arrays of one document, deduplicated by content.

    Examples
    --------
    >>> store = BufferStore()
    >>> a = store.add(np.zeros((4, 3), dtype=np.float32))
    >>> b = store.add(np.zeros((4, 3), dtype=np.float32))
    >>> a == b, len(store)
    (True, 1)
    >>> store.to_json()[a]["shape"]
    [4, 3]
    """

    def __init__(self) -> None:
        self._arrays: dict[str, np.ndarray] = {}

    # -- adding and getting -------------------------------------------------------------------

    def add(self, array: Any) -> str:
        """Store an array (converted with :func:`wire_array`) and return its id."""
        a = wire_array(array)
        key = buffer_id(a)
        if key not in self._arrays:
            a = a.copy()
            a.setflags(write=False)
            self._arrays[key] = a
        return key

    def get(self, key: str) -> np.ndarray:
        """The (read-only) array stored under ``key``."""
        try:
            return self._arrays[key]
        except KeyError:
            raise KeyError(f"no buffer {key!r} in this store") from None

    def put(self, key: str, array: np.ndarray) -> None:
        """Store an already-converted array under a given id (used when decoding)."""
        a = np.ascontiguousarray(array)
        a.setflags(write=False)
        self._arrays[key] = a

    def descriptor(self, key: str) -> dict:
        """``{"dtype", "shape"}`` of a buffer."""
        a = self.get(key)
        return {"dtype": a.dtype.name, "shape": [int(n) for n in a.shape]}

    def update(self, other: BufferStore) -> None:
        """Copy every buffer of ``other`` into this store."""
        self._arrays.update(other._arrays)

    def ids(self) -> list[str]:
        """Buffer ids in insertion order."""
        return list(self._arrays)

    def __contains__(self, key: object) -> bool:
        return key in self._arrays

    def __len__(self) -> int:
        return len(self._arrays)

    def __iter__(self) -> Iterator[str]:
        return iter(self._arrays)

    @property
    def nbytes(self) -> int:
        """Total size of all buffers in bytes."""
        return sum(a.nbytes for a in self._arrays.values())

    # -- serialisation ------------------------------------------------------------------------

    def to_json(self, mode: str = "base64", url_prefix: str = "", ids: list[str] | None = None) -> dict:
        """The ``buffers`` object of a document.

        Parameters
        ----------
        mode : {"base64", "url"}, optional
            ``"base64"`` embeds the bytes (``"data"``); ``"url"`` writes ``"url": url_prefix + id + ".bin"``
            and expects the files to be written with :meth:`write`.
        url_prefix : str, optional
            Prefix of sidecar URLs, relative to the HTML page (for example ``"talk_files/"``).
        ids : list of str, optional
            Only these buffers (default: all).
        """
        if mode not in ("base64", "url"):
            raise ValueError(f"mode must be 'base64' or 'url'; got {mode!r}")
        out = {}
        for key in self._arrays if ids is None else ids:
            entry = self.descriptor(key)
            if mode == "base64":
                entry["data"] = base64.b64encode(self._arrays[key].tobytes()).decode("ascii")
            else:
                entry["url"] = f"{url_prefix}{key}.bin"
            out[key] = entry
        return out

    def write(self, directory: str | Path, ids: list[str] | None = None) -> list[Path]:
        """Write sidecar files ``<directory>/<id>.bin`` (raw little-endian bytes) and return their paths."""
        directory = Path(directory)
        directory.mkdir(parents=True, exist_ok=True)
        paths = []
        for key in self._arrays if ids is None else ids:
            path = directory / f"{key}.bin"
            path.write_bytes(self._arrays[key].tobytes())
            paths.append(path)
        return paths

    @classmethod
    def from_json(cls, entries: dict, base_path: str | Path | None = None) -> BufferStore:
        """Decode the ``buffers`` object of a document.

        Parameters
        ----------
        entries : dict
            ``{id: {"dtype", "shape", "data" | "url"}}``.
        base_path : path, optional
            Directory that ``url`` entries are relative to.
        """
        store = cls()
        for key, entry in entries.items():
            if entry.get("dtype") not in DTYPES:
                raise ValueError(
                    f"buffer {key!r}: dtype must be one of {', '.join(DTYPES)}; got {entry.get('dtype')!r}"
                )
            dtype = np.dtype(entry["dtype"]).newbyteorder("<")
            if "data" in entry:
                raw = base64.b64decode(entry["data"])
            else:
                if base_path is None:
                    raise ValueError(f"buffer {key!r} has a url; pass base_path to read it")
                raw = (Path(base_path) / entry["url"]).read_bytes()
            shape = [int(n) for n in entry["shape"]]
            expected = int(np.prod(shape, dtype=np.int64)) * dtype.itemsize
            if len(raw) != expected:
                raise ValueError(f"buffer {key!r}: {len(raw)} bytes do not match dtype {dtype.name} and shape {shape}")
            array = np.frombuffer(raw, dtype=dtype).reshape(shape)
            store.put(key, array.astype(dtype.newbyteorder("="), copy=False))
        return store

    def __repr__(self) -> str:
        return f"BufferStore({len(self)} buffers, {self.nbytes} bytes)"
