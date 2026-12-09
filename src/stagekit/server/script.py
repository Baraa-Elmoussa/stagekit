"""Loading a deck from a script: the rule the command line uses (``python -m stagekit ... deck.py``).

The rule:

1. The script runs with :func:`runpy.run_path` in a fresh namespace under ``__name__ ==
   "__stagekit__"``, with its own folder first on ``sys.path`` (as ``python deck.py`` would), so
   ``if __name__ == "__main__":`` blocks do not run.
2. While it runs, ``save()``, ``serve()`` and ``show()`` do nothing (they print a note): a script
   that ends with ``deck.save("talk.html")`` can be loaded by the command line harmlessly.
   ``show()`` still records the app it would show.
3. The deck is the module-level object named by ``--object NAME`` (a ``Deck`` or ``App``, or a
   function taking no arguments that returns one); without ``--object``, the first module-level
   ``Deck`` or ``App`` in order of assignment, else the app of the first ``show()`` call (so a
   script that only calls ``show(mesh)`` works with every command). Anything else is an error.

Relative paths inside the script (images, data files) resolve against the working directory, as
with ``python deck.py``. For hot reload, :func:`watched_files` lists the script and every module it
imported from its own folder (or below).
"""

from __future__ import annotations

import runpy
import sys
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

__all__ = [
    "SCRIPT_NAME",
    "load_script",
    "run_script",
    "find_deck",
    "is_loading_script",
    "loading_script",
    "skipped",
    "watched_files",
    "main_script_of",
    "record_shown",
    "script_error",
    "SHOWN_KEY",
]

SCRIPT_NAME = "__stagekit__"
"""``__name__`` of a script loaded by the command line."""

SHOWN_KEY = "__stagekit_shown__"
"""Key of the namespace returned by :func:`run_script` holding the apps ``show()`` was called with."""

_state = threading.local()


def is_loading_script() -> bool:
    """True while this thread runs a script for the command line (``save``/``serve``/``show`` are skipped)."""
    return getattr(_state, "depth", 0) > 0


@contextmanager
def loading_script(path: Path) -> Iterator[None]:
    """Mark this thread as loading ``path`` (and set ``sys.argv`` to ``[path]``) for the duration."""
    _state.depth = getattr(_state, "depth", 0) + 1
    argv = sys.argv
    sys.argv = [str(path)]
    try:
        yield
    finally:
        sys.argv = argv
        _state.depth -= 1


def record_shown(deck: Any) -> None:
    """Remember the app a ``show()`` call made while a script loads (rule 3 of the module docstring)."""
    shown = getattr(_state, "shown", None)
    if shown is not None:
        shown.append(deck)


def skipped(call: str) -> None:
    """Print that ``call`` was skipped because the command line is loading the script."""
    print(f"stagekit: skipped {call} while the command line loads this script", file=sys.stderr)


def _is_local(file: Any, folder: Path) -> bool:
    if not isinstance(file, str):
        return False
    try:
        path = Path(file).resolve()
    except OSError:
        return False
    if folder not in path.parents:
        return False
    for prefix in {sys.prefix, sys.base_prefix, sys.exec_prefix}:
        if Path(prefix).resolve() in path.parents:
            return False
    return "site-packages" not in path.parts


def _local_modules(folder: Path) -> dict[str, Path]:
    found = {}
    for name, module in list(sys.modules.items()):
        if name == "stagekit" or name.startswith("stagekit.") or module is None:
            continue
        try:
            file = getattr(module, "__file__", None)
        except Exception:  # lazy modules may raise on attribute access
            continue
        if _is_local(file, folder):
            found[name] = Path(file).resolve()
    return found


def watched_files(path: str | Path) -> list[Path]:
    """The script and the files of every loaded module from its folder (or below): what hot reload polls.

    Examples
    --------
    >>> watched_files(__file__)[0].name
    'script.py'
    """
    path = Path(path).resolve()
    files = [path]
    for file in _local_modules(path.parent).values():
        if file not in files and file.suffix == ".py":
            files.append(file)
    return files


def find_deck(namespace: dict, object: str | None = None, path: str | Path = "script") -> Any:
    """Pick the deck from a script's namespace (rule 3 of the module docstring).

    Parameters
    ----------
    namespace : dict
        The script's globals after it ran.
    object : str, optional
        Name of the deck (or of a function returning one).
    path : path, optional
        The script, for error messages.

    Returns
    -------
    Deck

    Examples
    --------
    >>> from stagekit import Deck
    >>> a, b = Deck("a"), Deck("b")
    >>> find_deck({"x": 1, "a": a, "b": b}).title, find_deck({"a": a, "b": b}, "b").title
    ('a', 'b')
    """
    from ..document import Deck

    name = Path(path).name
    decks = [key for key, value in namespace.items() if isinstance(value, Deck)]
    shown = namespace.get(SHOWN_KEY) or []
    if object is not None:
        if object not in namespace:
            raise LookupError(
                f"{name} defines no {object!r}; module-level Deck/App objects: {', '.join(decks) or 'none'}"
            )
        value = namespace[object]
        if callable(value) and not isinstance(value, Deck):
            value = value()
        if not isinstance(value, Deck):
            raise TypeError(
                f"{name}: {object!r} is a {type(value).__name__}, not a Deck or App "
                f"(or a function returning one); module-level Deck/App objects: {', '.join(decks) or 'none'}"
            )
        return value
    if not decks:
        if shown:
            return shown[0]
        raise LookupError(
            f"{name} defines no module-level Deck or App and calls no show(): assign one to a name at module "
            "level (deck = Deck(...)), or name it (or a function returning it) with --object"
        )
    return namespace[decks[0]]


def run_script(path: str | Path) -> dict:
    """Run a deck script in a fresh namespace (rules 1 and 2 of the module docstring) and return its globals.

    Modules imported from the script's folder are imported afresh (so hot reload sees their
    changes); ``stagekit`` itself and installed packages are not.

    Parameters
    ----------
    path : path
        The script.

    Returns
    -------
    dict
    """
    path = Path(path).resolve()
    if not path.is_file():
        raise FileNotFoundError(f"no script {str(path)!r}")
    if path.suffix != ".py":
        raise ValueError(f"a deck script is a .py file; got {path.name!r}")
    folder = path.parent
    if str(folder) not in sys.path:
        sys.path.insert(0, str(folder))
    for name in _local_modules(folder):
        del sys.modules[name]
    shown: list = []
    _state.shown = shown
    try:
        with loading_script(path):
            namespace = runpy.run_path(str(path), run_name=SCRIPT_NAME)
    finally:
        _state.shown = None
    if shown:
        namespace[SHOWN_KEY] = shown
    return namespace


def script_error(error: BaseException, script: str | Path) -> str:
    """One line for a script that raised: ``"deck.py failed (deck.py, line 12): ValueError: ..."``.

    The place is the innermost frame in the script's folder (the script or a module next to it).

    Examples
    --------
    >>> script_error(ValueError("bad rise"), "talk.py")
    'talk.py failed: ValueError: bad rise'
    """
    import traceback

    script = Path(script)
    message = "".join(traceback.format_exception_only(type(error), error)).strip()
    where = ""
    for frame in reversed(traceback.extract_tb(error.__traceback__)):
        if Path(frame.filename).resolve().parent == script.resolve().parent:
            where = f" ({Path(frame.filename).name}, line {frame.lineno})"
            break
    return f"{script.name} failed{where}: {message}"


def load_script(path: str | Path, object: str | None = None) -> Any:
    """Run a deck script and return its deck: the command line rule (module docstring).

    Parameters
    ----------
    path : path
        The script.
    object : str, optional
        Name of the deck (``--object``); default: the first module-level Deck or App.

    Returns
    -------
    Deck
    """
    return find_deck(run_script(path), object, path)


def main_script_of(deck: Any) -> tuple[Path, str] | None:
    """``(script, name)`` when ``deck`` is a global of the running ``__main__`` script, else None.

    ``Deck.serve()`` uses it to reload the script that called it.
    """
    main = sys.modules.get("__main__")
    file = getattr(main, "__file__", None)
    if not isinstance(file, str) or not file.endswith(".py") or not Path(file).is_file():
        return None
    for key, value in vars(main).items():
        if value is deck:
            return Path(file).resolve(), key
    return None
