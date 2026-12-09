"""The live server (WP6): serves the page, the document, the runtime, and the WebSocket.

Routes (``docs/contract.md`` sections 10 and 12):

- ``GET /`` -> an HTML page that loads ``/runtime/index.css`` and ``/runtime/index.js`` and
  embeds no document (the runtime then fetches ``/document``);
- ``GET /document`` -> the document JSON (``$live`` values unbaked; buffers up to
  :data:`INLINE_LIMIT` bytes inline, larger ones as ``url`` ``buffers/<id>.bin``);
- ``GET /runtime/index.js``, ``/runtime/index.css`` -> the built runtime;
- ``GET /buffers/<id>.bin`` -> raw buffer bytes;
- ``WS /ws`` -> the live protocol of :mod:`stagekit.server.protocol`.

Live computation follows the performance rules of the design: per connection only the newest
pending params message is computed (older ones are dropped), functions run in a thread pool off
the event loop, results are cached by binding and by the values of that binding's own params (an
unrelated slider recomputes nothing and resends nothing), one binary update frame answers each
computed message, and a raising function produces an ``error`` message while the server keeps
serving. Buffers the document already holds are never re-sent.

Needs the ``live`` extra: ``pip install "stagekit[live]"`` (starlette, uvicorn, websockets).
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import socket
import sys
import threading
import time
import traceback
import webbrowser
from collections import OrderedDict
from collections.abc import Mapping
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

import numpy as np

from ..scene.buffers import BufferStore
from .protocol import BUFFERS_PATH
from .protocol import DOCUMENT_PATH
from .protocol import RUNTIME_PATH
from .protocol import WS_PATH
from .protocol import ErrorMessage
from .protocol import ParamsMessage
from .protocol import ReloadMessage
from .protocol import buffer_refs
from .protocol import decode_text
from .protocol import encode_text
from .protocol import encode_update

__all__ = [
    "INLINE_LIMIT",
    "LOCAL_HOSTS",
    "HostGuard",
    "host_allowed",
    "ResultCache",
    "Session",
    "LiveServer",
    "create_app",
    "serve_deck",
    "serve_script",
    "free_port",
]

INLINE_LIMIT = 64 * 1024
"""Buffers up to this many bytes are inlined (base64) in ``/document``; larger ones are ``url`` files."""
DEFAULT_PORTS = range(8000, 8020)
"""Ports tried in order when no port is given (then any free port)."""


def _require_live() -> None:
    missing = []
    for name in ("starlette", "uvicorn", "websockets"):
        try:
            __import__(name)
        except ImportError:
            missing.append(name)
    if missing:
        raise ImportError(
            f"live mode needs {', '.join(missing)}: install the live extra with "
            '`python -m pip install "stagekit[live]"` (or save a static page with deck.save(...))'
        )


def _log(text: str) -> None:
    print(f"stagekit: {text}", file=sys.stderr, flush=True)


# ----------------------------------------------------------------------------------------------
# results
# ----------------------------------------------------------------------------------------------


class ResultCache:
    """A bounded least-recently-used cache of computed live results.

    Parameters
    ----------
    max_entries : int, optional
        Most results kept.
    max_bytes : int, optional
        Most buffer bytes kept (the least recently used results are evicted first).

    Examples
    --------
    >>> cache = ResultCache(max_entries=2)
    >>> cache.put("a", 1); cache.put("b", 2); cache.put("c", 3)
    >>> cache.get("a") is None, cache.get("c")
    (True, 3)
    """

    def __init__(self, max_entries: int = 256, max_bytes: int = 512 * 1024**2) -> None:
        self.max_entries = int(max_entries)
        self.max_bytes = int(max_bytes)
        self._items: OrderedDict[Any, tuple[Any, int]] = OrderedDict()
        self.nbytes = 0
        self.hits = 0
        self.misses = 0

    def get(self, key: Any) -> Any:
        """The cached value of ``key`` (now the most recently used), or None."""
        item = self._items.get(key)
        if item is None:
            self.misses += 1
            return None
        self.hits += 1
        self._items.move_to_end(key)
        return item[0]

    def put(self, key: Any, value: Any, nbytes: int = 0) -> None:
        """Store ``value`` under ``key`` and evict the least recently used entries beyond the bounds."""
        old = self._items.pop(key, None)
        if old is not None:
            self.nbytes -= old[1]
        self._items[key] = (value, nbytes)
        self.nbytes += nbytes
        while self._items and (len(self._items) > self.max_entries or self.nbytes > self.max_bytes):
            if len(self._items) == 1 and len(self._items) <= self.max_entries:
                break  # keep the newest result even when it alone is larger than max_bytes
            _, (_, size) = self._items.popitem(last=False)
            self.nbytes -= size

    def clear(self) -> None:
        """Forget everything."""
        self._items.clear()
        self.nbytes = 0

    def __len__(self) -> int:
        return len(self._items)


class _Failure:
    """A live function that raised: its message and its traceback without stagekit's own frames."""

    def __init__(self, error: BaseException) -> None:
        self.message = f"{type(error).__name__}: {error}"
        package = Path(__file__).resolve().parent.parent
        tb = traceback.TracebackException.from_exception(error)
        frames = [f for f in tb.stack if package not in Path(f.filename).resolve().parents]
        tb.stack = traceback.StackSummary.from_list(frames or list(tb.stack))
        self.traceback = "".join(tb.format())


def _compute(binding: Any, values: dict, calls: dict | None = None) -> tuple[Any, dict[str, np.ndarray], int]:
    store = BufferStore()
    value = binding.encode(values, store, calls)
    arrays = {key: store.get(key) for key in buffer_refs(value) if key in store}
    return value, arrays, sum(a.nbytes for a in arrays.values())


def _live_document(document: Any, inline_limit: int = INLINE_LIMIT) -> dict:
    """The complete document for ``/document``: small buffers inline, large ones as ``url`` files."""
    ids = list(document.data["buffers"])
    store = document.buffers
    small = [key for key in ids if store.get(key).nbytes <= inline_limit]
    large = [key for key in ids if key not in set(small)]
    entries = store.to_json(mode="base64", ids=small)
    entries.update(store.to_json(mode="url", url_prefix=BUFFERS_PATH.lstrip("/"), ids=large))
    data = dict(document.data)
    data["buffers"] = {key: entries[key] for key in ids}
    return data


# ----------------------------------------------------------------------------------------------
# session and connections
# ----------------------------------------------------------------------------------------------


class Session:
    """What a live server serves: the current document, a result cache, the open connections.

    Parameters
    ----------
    document : stagekit.Document
        From ``Deck.document()``.
    cache_size : int, optional
        Most cached results (see :class:`ResultCache`).
    workers : int, optional
        Threads computing live values.
    inline_limit : int, optional
        Largest buffer inlined in ``/document``.
    """

    def __init__(self, document: Any, cache_size: int = 256, workers: int = 4, inline_limit: int = INLINE_LIMIT):
        self.document = document
        self.generation = 0
        self.cache = ResultCache(cache_size)
        self.executor = ThreadPoolExecutor(max_workers=workers, thread_name_prefix="stagekit-live")
        self.inline_limit = inline_limit
        self.connections: set[_Connection] = set()
        self.loop: asyncio.AbstractEventLoop | None = None
        self.started = threading.Event()
        self.stats = {"messages": 0, "dropped": 0, "answered": 0, "computed": 0, "errors": 0}
        self._document_bytes: tuple[int, bytes] | None = None
        self._reported: set[tuple[str, str]] = set()

    # -- document ---------------------------------------------------------------------------------

    def document_bytes(self) -> bytes:
        """The ``/document`` response body (built once per document version)."""
        if self._document_bytes is None or self._document_bytes[0] != self.generation:
            data = _live_document(self.document, self.inline_limit)
            body = json.dumps(data, separators=(",", ":"), allow_nan=False).encode("utf-8")
            self._document_bytes = (self.generation, body)
        return self._document_bytes[1]

    async def replace(self, document: Any) -> None:
        """Serve a new document (hot reload): forget cached results and tell every client to reload."""
        self.document = document
        self.generation += 1
        self.cache.clear()
        self._reported.clear()
        await self.broadcast(encode_text(ReloadMessage()))

    async def broadcast(self, text: str) -> None:
        """Send a text message to every open connection."""
        for connection in list(self.connections):
            with contextlib.suppress(Exception):
                await connection.send_text(text)

    # -- computing --------------------------------------------------------------------------------

    def key(self, binding: Any, values: Mapping[str, Any]) -> tuple:
        """Cache key of a binding for the given param values.

        The document generation, the binding's id and its own params' values only: live ids repeat
        across reloads, so a result of an older generation never answers for a newer one.
        """
        params = {p.name: p for p in binding.computed.params.values()}
        parts = []
        for name in binding.param_names:
            param = params[name]
            value = param.check_value(values[name]) if name in values else param.value
            parts.append((name, json.dumps(value, sort_keys=True)))
        return (self.generation, binding.id, tuple(parts))

    def compute_many(self, todo: list[tuple[Any, tuple]], values: dict) -> list[Any]:
        """Compute bindings (in a worker thread); a raising binding gives a failure, not an exception."""
        out: list[Any] = []
        calls: dict = {}  # bindings of the same function and arguments call it once
        for binding, _ in todo:
            try:
                out.append(_compute(binding, values, calls))
                self.stats["computed"] += 1
            except Exception as error:  # user code: report and keep serving
                out.append(_Failure(error))
        return out

    def report_failure(self, binding: Any, failure: _Failure) -> None:
        """Print a failing live function's traceback to the terminal (once per distinct error)."""
        key = (binding.id, failure.message)
        if key in self._reported:
            return
        self._reported.add(key)
        func = getattr(binding.computed.func, "__name__", "?")
        _log(f"live value {binding.id} ({func}) raised:\n{failure.traceback.rstrip()}")

    def close(self) -> None:
        """Stop the worker threads (running computations finish in the background)."""
        self.executor.shutdown(wait=False, cancel_futures=True)


class _Connection:
    """One WebSocket client: keeps only its newest pending params message (latest seq wins)."""

    def __init__(self, websocket: Any, session: Session) -> None:
        self.websocket = websocket
        self.session = session
        self.pending: ParamsMessage | None = None
        self.wake = asyncio.Event()
        self.lock = asyncio.Lock()
        self.last_seq = -1
        self.generation = session.generation
        self.sent: dict[str, tuple] = {}
        # the value last sent per live id: the client keeps exactly the pushed buffers these refer to
        self.values: dict[str, Any] = {}

    async def send_text(self, text: str) -> None:
        async with self.lock:
            await self.websocket.send_text(text)

    async def send_bytes(self, data: bytes) -> None:
        async with self.lock:
            await self.websocket.send_bytes(data)

    def receive(self, message: ParamsMessage) -> None:
        """Queue a params message, dropping an older pending one."""
        self.session.stats["messages"] += 1
        if message.seq <= self.last_seq or (self.pending is not None and message.seq <= self.pending.seq):
            self.session.stats["dropped"] += 1
            return
        if self.pending is not None:
            self.session.stats["dropped"] += 1
        self.pending = message
        self.wake.set()

    async def work(self) -> None:
        while True:
            await self.wake.wait()
            self.wake.clear()
            message, self.pending = self.pending, None
            if message is None:
                continue
            self.last_seq = message.seq
            try:
                await self.answer(message)
            except asyncio.CancelledError:
                raise
            except Exception as error:  # a bug or a closed socket: report, keep the loop alive
                with contextlib.suppress(Exception):
                    await self.send_text(encode_text(ErrorMessage(message.seq, f"server error: {error}")))

    async def answer(self, message: ParamsMessage) -> None:
        session = self.session
        document = session.document
        generation = session.generation
        if generation != self.generation:
            self.generation = generation
            self.sent.clear()
            self.values.clear()
        errors: list[str] = []
        todo: list[tuple[Any, tuple]] = []
        for binding in document.live.values():
            try:
                key = session.key(binding, message.values)
            except (TypeError, ValueError, KeyError) as error:
                errors.append(f"{binding.id}: {error}")
                continue
            if message.seq != 0 and self.sent.get(binding.id) == key:
                continue  # unchanged for this client: nothing to compute or send
            todo.append((binding, key))
        results: dict[str, tuple[tuple, Any]] = {}
        missing = []
        for binding, key in todo:
            hit = session.cache.get(key)
            if hit is None:
                missing.append((binding, key))
            else:
                results[binding.id] = (key, hit)
        if missing:
            loop = asyncio.get_running_loop()
            outcomes = await loop.run_in_executor(session.executor, session.compute_many, missing, message.values)
            if session.generation != generation:
                return  # the script was reloaded meanwhile: these are the old functions' results
            for (binding, key), outcome in zip(missing, outcomes):
                if isinstance(outcome, _Failure):
                    session.stats["errors"] += 1
                    session.report_failure(binding, outcome)
                    func = getattr(binding.computed.func, "__name__", "?")
                    errors.append(f"{binding.id} ({func}) raised {outcome.message}")
                else:
                    session.cache.put(key, outcome, outcome[2])
                    results[binding.id] = (key, outcome)
        values: dict[str, Any] = {}
        arrays: dict[str, np.ndarray] = {}
        # what the client holds: the document's buffers and those its current live values use
        held = set(document.data["buffers"]).union(buffer_refs(list(self.values.values())))
        for live_id in document.live:
            if live_id in results:
                key, (value, buffers, _) = results[live_id]
                values[live_id] = value
                arrays.update(buffers)
                self.sent[live_id] = key
                self.values[live_id] = value
        if values or not errors:
            frame = encode_update(message.seq, values, arrays, skip=held)
            await self.send_bytes(frame)
            session.stats["answered"] += 1
        if errors:
            await self.send_text(encode_text(ErrorMessage(message.seq, "; ".join(errors))))


# ----------------------------------------------------------------------------------------------
# hosts and origins
# ----------------------------------------------------------------------------------------------

LOCAL_HOSTS = ("localhost", "*.localhost", "127.0.0.1", "::1")
"""Host names a live server always answers to (more with ``allowed_hosts``)."""
_ANY_ADDRESS = ("", "0.0.0.0", "::")


def _split_host(value: str) -> tuple[str, int | None]:
    """``"Example.com:8000"`` -> ``("example.com", 8000)``; ``"[::1]:80"`` -> ``("::1", 80)``."""
    value = value.strip().lower()
    port: str | None = None
    if value.startswith("["):
        name, _, rest = value[1:].partition("]")
        port = rest[1:] if rest.startswith(":") else None
    elif value.count(":") == 1:
        name, _, port = value.partition(":")
    else:
        name = value
    try:
        return name, None if not port else int(port)
    except ValueError:
        return name, -1


def host_allowed(name: str, allowed: Any) -> bool:
    """Whether a host name matches one of the ``allowed`` patterns (``"*"``, ``"*.domain"``, or a name).

    Examples
    --------
    >>> host_allowed("talk.localhost", LOCAL_HOSTS), host_allowed("evil.example", LOCAL_HOSTS)
    (True, False)
    """
    name = name.lower()
    for pattern in allowed:
        pattern = pattern.lower().strip("[]")
        if pattern == "*" or name == pattern or (pattern.startswith("*.") and name.endswith(pattern[1:])):
            return True
    return False


def allowed_hosts_for(host: str, extra: Any = None) -> tuple[str, ...]:
    """The host names a server listening on ``host`` answers to: localhost names, ``host``, ``extra``."""
    names = list(LOCAL_HOSTS)
    if host not in _ANY_ADDRESS:
        names.append(host.strip("[]"))
    if extra is not None:
        names.extend([extra] if isinstance(extra, str) else list(extra))
    return tuple(dict.fromkeys(names))


def request_problem(scope: dict, allowed: Any) -> str | None:
    """Why a request must be refused (a foreign ``Host``, or a WebSocket from another origin), or None.

    A browser always sends ``Origin`` with a WebSocket: it must be ``http(s)://`` with an allowed host
    and the same port as the ``Host`` the request was sent to (the page this server served).
    Clients that are not browsers send no ``Origin`` and are not checked for it.
    """
    from urllib.parse import urlsplit

    headers = {key.decode("latin-1").lower(): value.decode("latin-1") for key, value in scope.get("headers", [])}
    host = headers.get("host", "")
    name, port = _split_host(host)
    if not host_allowed(name, allowed):
        return (
            f"host {host!r} is not allowed (allowed: {', '.join(allowed)}); "
            "pass allowed_hosts=[...] (serve --allow-host NAME) to answer to it"
        )
    origin = headers.get("origin")
    if scope["type"] != "websocket" or origin is None:
        return None
    parts = urlsplit(origin)
    default = {"http": 80, "https": 443}.get(parts.scheme)
    try:
        origin_port = parts.port or default
    except ValueError:
        origin_port = -1
    if default is None or not host_allowed(parts.hostname or "", allowed) or origin_port != (port or default):
        return f"WebSocket origin {origin!r} is not this server ({host})"
    return None


class HostGuard:
    """ASGI middleware refusing foreign ``Host`` headers (400) and cross-origin WebSockets (403).

    Parameters
    ----------
    app : ASGI application
        The application guarded.
    allowed : sequence of str
        Allowed host patterns (see :func:`host_allowed`).
    """

    def __init__(self, app: Any, allowed: Any = LOCAL_HOSTS) -> None:
        self.app = app
        self.allowed = tuple(allowed)

    async def __call__(self, scope: dict, receive: Any, send: Any) -> None:
        if scope["type"] in ("http", "websocket"):
            problem = request_problem(scope, self.allowed)
            if problem is not None:
                if scope["type"] == "websocket":
                    await send({"type": "websocket.close", "code": 1008, "reason": problem[:120]})
                    return
                from starlette.responses import PlainTextResponse

                await PlainTextResponse(problem, status_code=400)(scope, receive, send)
                return
        await self.app(scope, receive, send)


# ----------------------------------------------------------------------------------------------
# the application
# ----------------------------------------------------------------------------------------------


def _as_document(source: Any) -> Any:
    from ..document import Deck
    from ..document import Document

    if isinstance(source, Document):
        return source
    if isinstance(source, Deck):
        return source.document()
    raise TypeError(f"expected a Deck, an App or a Document; got {type(source).__name__}")


def create_app(deck: Any, allowed_hosts: Any = LOCAL_HOSTS) -> Any:
    """Build the Starlette application serving ``deck``.

    Parameters
    ----------
    deck : Deck or App or Document or Session
        What to serve.
    allowed_hosts : sequence of str, optional
        Host names (``"*.domain"`` patterns, ``"*"`` for any) the server answers to; requests with
        another ``Host`` get 400, WebSockets from another origin are refused (see :class:`HostGuard`).

    Returns
    -------
    starlette.applications.Starlette
        With the :class:`Session` in ``app.state.session``.
    """
    _require_live()
    from starlette.applications import Starlette
    from starlette.middleware import Middleware
    from starlette.responses import HTMLResponse
    from starlette.responses import Response
    from starlette.routing import Mount
    from starlette.routing import Route
    from starlette.routing import WebSocketRoute
    from starlette.staticfiles import StaticFiles
    from starlette.websockets import WebSocketDisconnect

    from ..export.html import render_page
    from ..export.html import runtime_dir

    session = deck if isinstance(deck, Session) else Session(_as_document(deck))
    no_store = {"Cache-Control": "no-store"}

    async def page(request: Any) -> Any:
        return HTMLResponse(render_page(None, session.document.data["title"], live=True), headers=no_store)

    async def document(request: Any) -> Any:
        return Response(session.document_bytes(), media_type="application/json", headers=no_store)

    async def buffer(request: Any) -> Any:
        name = request.path_params["name"]
        key = name[:-4] if name.endswith(".bin") else None
        store = session.document.buffers
        if key is None or key not in store:
            return Response(f"no buffer {name!r}", status_code=404, media_type="text/plain")
        return Response(
            store.get(key).tobytes(),
            media_type="application/octet-stream",
            headers={"Cache-Control": "public, max-age=31536000, immutable"},
        )

    async def favicon(request: Any) -> Any:
        return Response(status_code=204)

    async def ws(websocket: Any) -> None:
        await websocket.accept()
        connection = _Connection(websocket, session)
        session.connections.add(connection)
        worker = asyncio.create_task(connection.work())
        try:
            while True:
                message = await websocket.receive()
                if message["type"] == "websocket.disconnect":
                    break
                text = message.get("text")
                if text is None:
                    text = (message.get("bytes") or b"").decode("utf-8", errors="replace")
                try:
                    decoded = decode_text(text)
                except ValueError as error:
                    await connection.send_text(encode_text(ErrorMessage(None, f"bad message: {error}")))
                    continue
                if not isinstance(decoded, ParamsMessage):
                    await connection.send_text(
                        encode_text(ErrorMessage(None, f"clients send params messages only; got {decoded.type!r}"))
                    )
                    continue
                connection.receive(decoded)
        except WebSocketDisconnect:
            pass
        finally:
            session.connections.discard(connection)
            worker.cancel()
            with contextlib.suppress(BaseException):
                await worker

    @contextlib.asynccontextmanager
    async def lifespan(app: Any) -> Any:
        session.loop = asyncio.get_running_loop()
        session.started.set()
        try:
            yield
        finally:
            session.started.clear()

    app = Starlette(
        routes=[
            Route("/", page),
            Route(DOCUMENT_PATH, document),
            Route(BUFFERS_PATH + "{name}", buffer),
            Route("/favicon.ico", favicon),
            WebSocketRoute(WS_PATH, ws),
            Mount(RUNTIME_PATH.rstrip("/"), app=StaticFiles(directory=runtime_dir())),
        ],
        middleware=[Middleware(HostGuard, allowed=tuple(allowed_hosts))],
        lifespan=lifespan,
    )
    app.state.session = session
    return app


# ----------------------------------------------------------------------------------------------
# running
# ----------------------------------------------------------------------------------------------


def _try_bind(host: str, port: int) -> socket.socket | None:
    family = socket.AF_INET6 if ":" in host else socket.AF_INET
    sock = socket.socket(family, socket.SOCK_STREAM)
    try:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.bind((host, port))
    except OSError:
        sock.close()
        return None
    return sock


def free_port(host: str = "127.0.0.1", port: int | None = None) -> socket.socket:
    """A bound socket on ``port``, or (when None) the first free port of 8000-8019, else any free port.

    Parameters
    ----------
    host : str, optional
        Address.
    port : int, optional
        A fixed port (an error when taken).

    Returns
    -------
    socket.socket
        Bound, not listening (the server listens on it).
    """
    if port is not None:
        sock = _try_bind(host, int(port))
        if sock is None:
            raise OSError(f"port {port} on {host} is taken; pass another port, or port=None for a free one")
        return sock
    for candidate in [*DEFAULT_PORTS, 0]:
        sock = _try_bind(host, candidate)
        if sock is not None:
            return sock
    raise OSError(f"no free port on {host}")  # pragma: no cover


def _error_deck(script: Path, text: str) -> Any:
    from ..document import Deck
    from ..elements import Code

    deck = Deck(f"error in {script.name}")
    deck.slide(f"{script.name} failed").add(
        Code(text, language="plaintext", size=16, name="error"),
    )
    return deck


def _short_error(error: BaseException, script: Path) -> str:
    from .script import script_error

    return script_error(error, script)


class LiveServer:
    """A running (or ready to run) live server for a deck or a deck script.

    Parameters
    ----------
    deck : Deck or App or Document, optional
        What to serve. Optional when ``script`` is given (then the script is loaded).
    script : path, optional
        A deck script (the command line rule, :mod:`stagekit.server.script`); with ``reload`` it is
        watched and rebuilt when it or a local module it imports changes.
    object : str, optional
        Name of the deck in the script (``--object``).
    host : str, optional
        Address to listen on.
    port : int, optional
        Port; default: the first free one of 8000-8019 (else any free port).
    reload : bool, optional
        Watch the script (polling modification times) and hot reload.
    poll_interval : float, optional
        Seconds between polls of the watched files.
    allowed_hosts : sequence of str, optional
        More host names the server answers to (``"*.domain"`` patterns, ``"*"`` for any). Always
        allowed: ``localhost``, ``*.localhost``, ``127.0.0.1``, ``::1`` and ``host`` itself (unless it
        is ``0.0.0.0`` or ``::``). Requests with another ``Host`` header get 400 and WebSockets opened
        by a page of another origin are refused, so other web pages cannot reach the server.

    Examples
    --------
    >>> from stagekit import App, Slider, Text, computed
    >>> rise = Slider("rise", 0.5, 2.0, value=1.0)
    >>> app = App(Text(computed(lambda rise: f"rise = {rise}", rise=rise)), controls=[rise])
    >>> with LiveServer(app).start() as server:  # doctest: +SKIP
    ...     print(server.url)
    http://127.0.0.1:8000/
    """

    def __init__(
        self,
        deck: Any = None,
        *,
        script: str | Path | None = None,
        object: str | None = None,
        host: str = "127.0.0.1",
        port: int | None = None,
        reload: bool = True,
        poll_interval: float = 0.25,
        allowed_hosts: Any = None,
    ) -> None:
        _require_live()
        if deck is None and script is None:
            raise TypeError("LiveServer needs a deck or a script")
        self.script = None if script is None else Path(script).resolve()
        self.object = object
        self.reload = bool(reload and self.script is not None)
        self.poll_interval = float(poll_interval)
        self._files: dict[Path, int | None] = {}
        before = self._snapshot()
        if deck is None:
            deck = self._load_initial()
        self._remember(before)
        self.session = Session(_as_document(deck))
        self.allowed_hosts = allowed_hosts_for(host, allowed_hosts)
        self.app = create_app(self.session, self.allowed_hosts)
        self.socket = free_port(host, port)
        self.host = host
        self.port = self.socket.getsockname()[1]
        shown = {"0.0.0.0": "127.0.0.1", "::": "::1", "": "127.0.0.1"}.get(host, host)
        shown = f"[{shown}]" if ":" in shown else shown
        self.url = f"http://{shown}:{self.port}/"
        self._server: Any = None
        self._thread: threading.Thread | None = None
        self._watcher: threading.Thread | None = None
        self._stop = threading.Event()

    # -- loading ----------------------------------------------------------------------------------

    def _load_initial(self) -> Any:
        from .script import load_script

        assert self.script is not None
        try:
            return load_script(self.script, self.object).document()
        except Exception as error:
            if not self.reload:
                raise
            text = traceback.format_exc()
            _log(f"{self.script.name} failed; serving the error until it is fixed:\n{text.rstrip()}")
            return _error_deck(self.script, f"{_short_error(error, self.script)}\n\n{text}").document()

    def rebuild(self) -> bool:
        """Re-run the script and serve the new document; on failure keep the last good one.

        Returns
        -------
        bool
            Whether the new document is served.
        """
        from .script import load_script

        assert self.script is not None
        before = self._snapshot()
        try:
            document = load_script(self.script, self.object).document()
        except Exception as error:
            self._remember(before)
            message = _short_error(error, self.script)
            _log(f"{message}; still serving the last good version\n{traceback.format_exc().rstrip()}")
            self._call(self.session.broadcast(encode_text(ErrorMessage(None, message))))
            return False
        self._remember(before)
        self._call(self.session.replace(document))
        count = len(document.data["slides"])
        _log(f"reloaded {self.script.name} ({count} slide{'s' if count != 1 else ''})")
        return True

    def _snapshot(self) -> dict[Path, int | None]:
        """Modification times of the files watched now (taken before a load, so no change is missed)."""
        if self.script is None:
            return {}
        files = list(self._files) or [self.script]
        return {file: _mtime(file) for file in files}

    def _remember(self, before: dict[Path, int | None]) -> None:
        """Watch ``before`` plus every local module the script imported (at their current times)."""
        from .script import watched_files

        if self.script is None:
            return
        state = dict(before)
        try:
            files = watched_files(self.script)
        except Exception:  # never let a strange module break the watcher
            files = [self.script]
        for file in files:
            state.setdefault(file, _mtime(file))
        self._files = state

    def _call(self, coroutine: Any) -> None:
        loop = self.session.loop
        if loop is None or not self.session.started.is_set():
            coroutine.close()
            return
        future = asyncio.run_coroutine_threadsafe(coroutine, loop)
        with contextlib.suppress(Exception):
            future.result(timeout=10)

    def _watch(self) -> None:
        self.session.started.wait()
        while not self._stop.wait(self.poll_interval):
            try:
                current = {file: _mtime(file) for file in self._files}
                if current == self._files:
                    continue
                time.sleep(min(0.05, self.poll_interval))  # let the editor finish writing
                self.rebuild()
            except Exception:  # keep watching whatever happens
                _log(f"hot reload failed:\n{traceback.format_exc().rstrip()}")

    # -- running ----------------------------------------------------------------------------------

    def _config(self) -> Any:
        import uvicorn

        return uvicorn.Config(
            self.app,
            log_level="warning",
            access_log=False,
            lifespan="on",
            timeout_graceful_shutdown=2,
        )

    def _announce(self) -> None:
        title = self.session.document.data["title"]
        _log(f"serving {title!r} at {self.url} (Ctrl-C to stop)")
        if self.reload and self.script is not None:
            from .script import watched_files

            extra = len(watched_files(self.script)) - 1
            more = f" and {extra} local module{'s' if extra != 1 else ''}" if extra else ""
            _log(f"watching {self.script.name}{more} for changes")

    def _start_watcher(self) -> None:
        if self.reload and self._watcher is None:
            self._watcher = threading.Thread(target=self._watch, name="stagekit-watch", daemon=True)
            self._watcher.start()

    def start(self, open: bool = False, quiet: bool = False) -> LiveServer:
        """Run the server in a background thread and return once it accepts connections.

        Parameters
        ----------
        open : bool, optional
            Open the page in the default browser.
        quiet : bool, optional
            Do not print the address.
        """
        import uvicorn

        if self._thread is not None:
            raise RuntimeError("this server is already running")
        self._server = uvicorn.Server(self._config())
        self._thread = threading.Thread(
            target=self._server.run, kwargs={"sockets": [self.socket]}, name="stagekit-server", daemon=True
        )
        self._thread.start()
        deadline = time.monotonic() + 15
        while not (self._server.started and self.session.started.is_set()):
            if not self._thread.is_alive() or time.monotonic() > deadline:
                self.stop()
                raise RuntimeError(f"the live server did not start on {self.url}")
            time.sleep(0.01)
        self._start_watcher()
        if not quiet:
            self._announce()
        if open:
            webbrowser.open(self.url)
        return self

    def run(self, open: bool = True) -> None:
        """Serve until Ctrl-C (blocking), then shut down cleanly.

        Parameters
        ----------
        open : bool, optional
            Open the page in the default browser once the server is up.
        """
        import uvicorn

        self._server = uvicorn.Server(self._config())
        server = self._server

        def when_started() -> None:
            while not (server.started and self.session.started.is_set()):
                if self._stop.wait(0.02) or server.should_exit:
                    return
            self._announce()
            if open:
                webbrowser.open(self.url)

        threading.Thread(target=when_started, name="stagekit-open", daemon=True).start()
        self._start_watcher()
        try:
            server.run(sockets=[self.socket])
        except KeyboardInterrupt:
            pass
        finally:
            self._cleanup()
            _log("stopped")

    def stop(self) -> None:
        """Stop a server started with :meth:`start` (idempotent)."""
        if self._server is not None:
            self._server.should_exit = True
        if self._thread is not None:
            self._thread.join(timeout=10)
            self._thread = None
        self._cleanup()

    def _cleanup(self) -> None:
        self._stop.set()
        if self._watcher is not None and self._watcher is not threading.current_thread():
            self._watcher.join(timeout=5)
        self.session.close()
        with contextlib.suppress(OSError):
            self.socket.close()

    def __enter__(self) -> LiveServer:
        return self

    def __exit__(self, *exc: Any) -> None:
        self.stop()

    def __repr__(self) -> str:
        return f"LiveServer({self.url!r})"


def _mtime(file: Path) -> int | None:
    try:
        return file.stat().st_mtime_ns
    except OSError:
        return None


def serve_deck(
    deck: Any, host: str = "127.0.0.1", port: int | None = None, open: bool = True, allowed_hosts: Any = None
) -> None:
    """Serve a deck until interrupted (no reload).

    Parameters
    ----------
    deck : Deck
        The deck to serve.
    host, port : optional
        Address to listen on (default port: the first free one from 8000).
    open : bool, optional
        Open the page in the default browser.
    allowed_hosts : sequence of str, optional
        More host names to answer to (see :class:`LiveServer`).
    """
    LiveServer(deck, host=host, port=port, reload=False, allowed_hosts=allowed_hosts).run(open=open)


def serve_script(
    path: str | Path,
    host: str = "127.0.0.1",
    port: int | None = None,
    open: bool = True,
    object: str | None = None,
    reload: bool = True,
    allowed_hosts: Any = None,
) -> None:
    """Run a deck script, serve the deck it builds, and reload when the script changes.

    Parameters
    ----------
    path : path
        A Python script that builds a deck (the CLI ``serve deck.py``; see
        :mod:`stagekit.server.script` for how the deck is found).
    host, port, open : optional
        See :func:`serve_deck`.
    object : str, optional
        Name of the deck in the script.
    reload : bool, optional
        Hot reload on changes.
    allowed_hosts : sequence of str, optional
        More host names to answer to (see :class:`LiveServer`).
    """
    LiveServer(script=path, object=object, host=host, port=port, reload=reload, allowed_hosts=allowed_hosts).run(
        open=open
    )
