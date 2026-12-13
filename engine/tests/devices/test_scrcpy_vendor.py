"""Packaging verifies existing assets and fails closed on corrupt downloads."""

import hashlib
import io
import runpy
from pathlib import Path
from unittest.mock import Mock

import pytest


@pytest.fixture
def fetcher(tmp_path):
    module = runpy.run_path(str(Path(__file__).resolve().parents[2] / "packaging/fetch_release_assets.py"))
    ensure = module["ensure_scrcpy_server"]
    globals_ = ensure.__globals__
    globals_["VENDOR_SERVER"] = tmp_path / "scrcpy-server"
    return ensure, globals_


def test_stale_vendor_replaced_only_after_checksum(fetcher, monkeypatch):
    ensure, globals_ = fetcher
    target = globals_["VENDOR_SERVER"]
    target.write_bytes(b"old 3.3.4")
    payload = b"new official payload"
    globals_["SCRCPY_SERVER_SHA256"] = hashlib.sha256(payload).hexdigest()
    download = Mock(return_value=io.BytesIO(payload))
    monkeypatch.setattr("urllib.request.urlopen", download)
    ensure()
    assert target.read_bytes() == payload
    download.assert_called_once()
    ensure()
    download.assert_called_once()  # exact checksum skips downloading


def test_bad_download_preserves_vendor(fetcher, monkeypatch):
    ensure, globals_ = fetcher
    target = globals_["VENDOR_SERVER"]
    target.write_bytes(b"old")
    monkeypatch.setattr("urllib.request.urlopen", Mock(return_value=io.BytesIO(b"corrupted")))
    with pytest.raises(SystemExit, match="SHA-256"):
        ensure()
    assert target.read_bytes() == b"old"
