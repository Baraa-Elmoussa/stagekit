"""Regenerate the contract files from the Python specs.

Usage::

    .venv/bin/python tools/gen_contract.py          # write out-of-date files
    .venv/bin/python tools/gen_contract.py --check  # exit 1 if any file is out of date
"""

import sys
from pathlib import Path

from stagekit import _generate

ROOT = Path(__file__).resolve().parents[1]

if __name__ == "__main__":
    if "--check" in sys.argv[1:]:
        stale = _generate.outdated(ROOT)
        for path in stale:
            print(f"out of date: {path.relative_to(ROOT)}")
        sys.exit(1 if stale else 0)
    for path in _generate.write(ROOT):
        print(f"wrote {path.relative_to(ROOT)}")
