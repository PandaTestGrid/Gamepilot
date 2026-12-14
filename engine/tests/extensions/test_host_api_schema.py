from __future__ import annotations

import json
from pathlib import Path

from gamepilot.core.extensions import errors
from gamepilot.core.extensions.api import METHOD_PERMISSIONS, PERMISSIONS

ROOT = Path(__file__).resolve().parents[3]
SCHEMA_PATH = ROOT / "schemas" / "extension-api-v1.json"


def schema():
    return json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))


def test_schema_lists_the_exact_method_table_and_permissions():
    data = schema()
    assert data["schemaVersion"] == 1
    assert data["apiVersion"] == 1
    assert set(data["methods"]) == set(METHOD_PERMISSIONS)
    permissions = set()
    for method, permission in METHOD_PERMISSIONS.items():
        assert data["methods"][method]["permission"] == permission
        permissions.add(permission)
    assert permissions == set(PERMISSIONS)


def test_schema_lists_the_exact_error_codes():
    data = schema()
    expected = {
        "MethodNotFound": errors.METHOD_NOT_FOUND,
        "InvalidParams": errors.INVALID_PARAMS,
        "InternalError": errors.INTERNAL_ERROR,
        "PermissionDenied": errors.PERMISSION_DENIED,
        "NotActive": errors.NOT_ACTIVE,
        "Timeout": errors.TIMEOUT,
        "Cancelled": errors.CANCELLED,
        "MessageTooLarge": errors.MESSAGE_TOO_LARGE,
        "Busy": errors.BUSY,
        "NotAvailable": errors.NOT_AVAILABLE,
    }
    assert set(data["errors"]) == set(expected)
    for name, code in expected.items():
        entry = data["errors"][name]
        assert entry["code"] == code
        assert entry["description"]


def test_every_schema_ref_resolves_to_an_object_definition():
    data = schema()
    refs = []

    def collect(value):
        if isinstance(value, dict):
            for key, item in value.items():
                if key == "$ref" and isinstance(item, str):
                    refs.append(item)
                else:
                    collect(item)
        elif isinstance(value, list):
            for item in value:
                collect(item)

    collect(data)
    assert refs
    for ref in refs:
        assert ref.startswith("#/$defs/"), ref
        definition = data["$defs"][ref.rsplit("/", 1)[1]]
        if ref.rsplit("/", 1)[1] not in {"DeviceId", "FrameId"}:
            assert definition["type"] == "object"
    for method in METHOD_PERMISSIONS:
        entry = data["methods"][method]
        for kind in ("request", "response"):
            ref = entry[kind]["$ref"]
            assert ref.startswith("#/$defs/")
            assert data["$defs"][ref.rsplit("/", 1)[1]]["type"] == "object"
