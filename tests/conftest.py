import json
import sys
from pathlib import Path

import pytest

TESTS = Path(__file__).resolve().parent
ROOT = TESTS.parent
FIXTURES = TESTS / "fixtures"

sys.path.insert(0, str(TESTS))


def fixture_paths():
    return sorted(FIXTURES.glob("*.json"))


@pytest.fixture(params=[p.stem for p in fixture_paths()])
def fixture_document(request):
    """(name, document dict) of every fixture."""
    path = FIXTURES / f"{request.param}.json"
    return request.param, json.loads(path.read_text(encoding="utf-8"))
