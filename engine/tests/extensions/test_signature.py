from __future__ import annotations

import base64
import hashlib
import json
import zipfile

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from gamepilot.core.extensions.archive import extract
from gamepilot.core.extensions.signature import canonical_manifest, verify_signature


def _b64(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).rstrip(b"=").decode("ascii")


def _manifest(checksum: str) -> dict:
    return {
        "schemaVersion": 2,
        "id": "signed.demo",
        "name": "Signed Demo",
        "version": "1.0.0",
        "apiVersion": 1,
        "permissions": ["storage"],
        "panels": [
            {
                "id": "main",
                "title": "Main",
                "renderer": "web",
                "entry": "ui/index.html",
                "location": "center",
            }
        ],
        "commands": [{"id": "open", "title": "Open", "panel": "main"}],
        "checksums": {"ui/index.html": checksum},
    }


def _sign(manifest: dict, key: Ed25519PrivateKey) -> dict:
    public = key.public_key().public_bytes(
        serialization.Encoding.DER,
        serialization.PublicFormat.SubjectPublicKeyInfo,
    )
    signature = key.sign(canonical_manifest(manifest))
    return {**manifest, "signature": f"ed25519:{_b64(public)}:{_b64(signature)}"}


def _write_package(path, manifest: dict, html: bytes) -> None:
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr("extension.json", json.dumps(manifest))
        archive.writestr("ui/index.html", html)


def test_valid_signature_is_extracted(tmp_path) -> None:
    key = Ed25519PrivateKey.generate()
    html = b"<html><body>ok</body></html>"
    manifest = _sign(_manifest(hashlib.sha256(html).hexdigest()), key)
    assert verify_signature(manifest) is True
    source = tmp_path / "signed.zip"
    _write_package(source, manifest, html)
    assert extract(source, tmp_path / "stage")["id"] == "signed.demo"


def test_modified_manifest_is_rejected(tmp_path) -> None:
    key = Ed25519PrivateKey.generate()
    html = b"<html></html>"
    manifest = _sign(_manifest(hashlib.sha256(html).hexdigest()), key)
    manifest["version"] = "1.0.1"
    source = tmp_path / "tampered.zip"
    _write_package(source, manifest, html)
    with pytest.raises(ValueError, match="Invalid extension signature"):
        extract(source, tmp_path / "stage")


def test_malformed_signature_is_rejected() -> None:
    manifest = _manifest("0" * 64)
    manifest["signature"] = "ed25519:not-base64"
    with pytest.raises(ValueError, match="Invalid extension signature"):
        verify_signature(manifest)


def test_unsigned_manifest_skips_signature_check(tmp_path) -> None:
    html = b"<html></html>"
    manifest = _manifest(hashlib.sha256(html).hexdigest())
    assert verify_signature(manifest) is False
    source = tmp_path / "unsigned.zip"
    _write_package(source, manifest, html)
    assert extract(source, tmp_path / "stage")["id"] == "signed.demo"
