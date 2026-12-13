from __future__ import annotations

import hashlib
import json
from pathlib import Path

import pytest

from gamepilot.core.extensions import registry


class _Response:
    def __init__(self, data: bytes, url: str = "https://github.com/demo.zip") -> None:
        self._data = data
        self._url = url

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def geturl(self) -> str:
        return self._url

    def read(self, _size: int = -1) -> bytes:
        data, self._data = self._data, b""
        return data


def _entry(data: bytes, **overrides):
    base = {
        "id": "gamepilot.demo",
        "name": "Demo",
        "version": "1.0.0",
        "apiVersion": 1,
        "platforms": ["macos-arm64"],
        "permissions": ["storage"],
        "download": "https://github.com/PandaTestGrid/gamepilot-extensions/releases/download/v1/demo.zip",
        "sha256": hashlib.sha256(data).hexdigest(),
        "size": len(data),
    }
    base.update(overrides)
    return base


def _index(data: bytes, **overrides) -> bytes:
    return json.dumps({"schemaVersion": 1, "extensions": [_entry(data, **overrides)]}).encode()


def test_parse_index_normalizes_entry():
    data = b"zip-bytes"
    result = registry.parse_index(_index(data))
    assert result["extensions"][0]["id"] == "gamepilot.demo"
    assert result["extensions"][0]["permissions"] == ["storage"]


def test_parse_index_allows_empty_registry():
    assert registry.parse_index(b'{"schemaVersion":1,"extensions":[]}')["extensions"] == []


def test_parse_index_rejects_bad_envelope():
    value = {"schemaVersion": 2, "extensions": [_entry(b"x")]}
    with pytest.raises(ValueError, match="版本不受支持"):
        registry.parse_index(json.dumps(value).encode())


def test_parse_index_allows_loopback_only_in_dev_mode(monkeypatch):
    local = _index(b"x", download="http://127.0.0.1:17890/demo.zip")
    monkeypatch.delenv("GAMEPILOT_EXTENSION_DEV", raising=False)
    with pytest.raises(ValueError, match="HTTPS"):
        registry.parse_index(local)
    monkeypatch.setenv("GAMEPILOT_EXTENSION_DEV", "1")
    entry = registry.parse_index(local)["extensions"][0]
    assert entry["download"] == "http://127.0.0.1:17890/demo.zip"


@pytest.mark.parametrize(
    "overrides",
    [
        {"download": "http://github.com/demo.zip"},
        {"download": "https://evil.example.com/demo.zip"},
        {"sha256": "0" * 63},
        {"size": 0},
        {"platforms": []},
        {"apiVersion": 2},
        {"id": "../escape"},
    ],
)
def test_parse_index_rejects_bad_entry(overrides):
    with pytest.raises(ValueError):
        registry.parse_index(_index(b"x", **overrides))


def test_parse_index_rejects_duplicate_ids():
    value = {"schemaVersion": 1, "extensions": [_entry(b"x"), _entry(b"x")]}
    with pytest.raises(ValueError, match="重复"):
        registry.parse_index(json.dumps(value).encode())


def test_download_verifies_size_and_hash(monkeypatch, tmp_path: Path):
    data = b"zip-bytes"
    entry = registry.parse_index(_index(data))["extensions"][0]
    monkeypatch.setattr(registry, "_open", lambda _url: _Response(data))
    destination = tmp_path / "demo.zip"
    registry.download(entry, destination)
    assert destination.read_bytes() == data


def test_download_rejects_tampered_bytes(monkeypatch, tmp_path: Path):
    data = b"zip-bytes"
    entry = registry.parse_index(_index(data))["extensions"][0]
    monkeypatch.setattr(registry, "_open", lambda _url: _Response(b"zip-bytez"))
    with pytest.raises(ValueError, match="校验失败"):
        registry.download(entry, tmp_path / "demo.zip")


def test_download_rejects_redirect_to_unknown_host(monkeypatch, tmp_path: Path):
    data = b"zip-bytes"
    entry = registry.parse_index(_index(data))["extensions"][0]
    monkeypatch.setattr(registry, "_open", lambda _url: _Response(data, "https://evil.example.com/demo.zip"))
    with pytest.raises(ValueError, match="域名"):
        registry.download(entry, tmp_path / "demo.zip")
