"""Optional Ed25519 publisher signatures for extension manifests."""

from __future__ import annotations

import base64
import json
from typing import Any

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from cryptography.hazmat.primitives.serialization import load_der_public_key

PREFIX = "ed25519:"


def canonical_manifest(manifest: dict[str, Any]) -> bytes:
    data = {key: value for key, value in manifest.items() if key != "signature"}
    return json.dumps(data, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")


def _decode(value: str) -> bytes:
    if not value:
        raise ValueError("empty signature component")
    try:
        return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))
    except (ValueError, TypeError) as exc:
        raise ValueError("invalid base64") from exc


def verify_signature(manifest: dict[str, Any]) -> bool:
    """Verify manifest.signature when present; return False for unsigned manifests.

    A malformed or non-matching signature raises ValueError so callers fail closed.
    """
    signature = manifest.get("signature")
    if signature is None:
        return False
    if not isinstance(signature, str) or not signature.startswith(PREFIX):
        raise ValueError("Invalid extension signature")
    parts = signature.split(":")
    if len(parts) != 3:
        raise ValueError("Invalid extension signature")
    try:
        public_der = _decode(parts[1])
        raw_signature = _decode(parts[2])
        public_key = load_der_public_key(public_der)
        if not isinstance(public_key, Ed25519PublicKey):
            raise ValueError("Unsupported signature key")
        public_key.verify(raw_signature, canonical_manifest(manifest))
    except (InvalidSignature, ValueError, TypeError) as exc:
        raise ValueError("Invalid extension signature") from exc
    return True
