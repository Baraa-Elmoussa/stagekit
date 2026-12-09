"""The generated contract files must match the Python specs."""

import json

from conftest import ROOT
from stagekit import _generate
from stagekit import document_schema


def test_generated_files_are_up_to_date():
    stale = _generate.outdated(ROOT)
    assert not stale, (
        f"run .venv/bin/python tools/gen_contract.py; out of date: {[str(p.relative_to(ROOT)) for p in stale]}"
    )


def test_schema_file_is_the_schema():
    on_disk = json.loads((ROOT / "src" / "stagekit" / "schema" / "document.schema.json").read_text())
    assert on_disk == document_schema()


def test_schema_is_valid_draft_2020_12():
    from jsonschema import Draft202012Validator

    Draft202012Validator.check_schema(document_schema())


def test_every_element_and_param_documented():
    text = (ROOT / "docs" / "contract.md").read_text()
    from stagekit.elements import ELEMENT_CLASSES
    from stagekit.params import PARAM_KINDS

    for cls in ELEMENT_CLASSES:
        assert f"#### `{cls.type}`" in text
    for kind in PARAM_KINDS:
        assert f"#### `{kind}`" in text
