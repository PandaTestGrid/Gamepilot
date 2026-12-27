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
    assert "permissions" not in result["extensions"][0]


def test_parse_index_accepts_platform_assets():
    mac = b"mac-zip"
    win = b"win-zip"
    index = _index(
        mac,
        platforms=["macos-arm64", "windows-x64"],
        assets=[
            {"platform": "macos-arm64", "download": "https://github.com/PandaTestGrid/gamepilot-extensions/releases/download/v1/demo-mac.zip", "sha256": hashlib.sha256(mac).hexdigest(), "size": len(mac)},
            {"platform": "windows-x64", "download": "https://github.com/PandaTestGrid/gamepilot-extensions/releases/download/v1/demo-win.zip", "sha256": hashlib.sha256(win).hexdigest(), "size": len(win)},
        ],
    )
    entry = registry.parse_index(index)["extensions"][0]
    assert [item["platform"] for item in entry["assets"]] == ["macos-arm64", "windows-x64"]


def test_parse_index_rejects_asset_platform_mismatch():
    index = _index(b"x", assets=[{"platform": "windows-x64", "download": "https://github.com/demo.zip", "sha256": "0" * 64, "size": 1}])
    with pytest.raises(ValueError, match="平台包"):
        registry.parse_index(index)


def test_install_selects_asset_for_current_platform(monkeypatch, tmp_path: Path):
    data = b"zip-bytes"
    index = registry.parse_index(_index(
        data,
        platforms=["macos-arm64", "windows-x64"],
        assets=[
            {"platform": "macos-arm64", "download": "https://github.com/demo-mac.zip", "sha256": hashlib.sha256(data).hexdigest(), "size": len(data)},
            {"platform": "windows-x64", "download": "https://github.com/demo-win.zip", "sha256": hashlib.sha256(data).hexdigest(), "size": len(data)},
        ],
    ))
    selected = []
    monkeypatch.setattr(registry, "current_platform", lambda: "windows-x64")
    monkeypatch.setattr(registry, "download", lambda entry, destination: selected.append(entry["download"]))
    class _Manager:
        def install(self, archive, callback=None):
            assert archive.name == "extension.zip"
    registry.install("gamepilot.demo", index=index, manager=_Manager())
    assert selected == ["https://github.com/demo-win.zip"]


def test_install_rejects_unsupported_platform(monkeypatch):
    data = b"zip-bytes"
    index = registry.parse_index(_index(data))
    monkeypatch.setattr(registry, "current_platform", lambda: "linux-x64")
    with pytest.raises(ValueError, match="当前平台"):
        registry.install("gamepilot.demo", index=index, manager=object())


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
