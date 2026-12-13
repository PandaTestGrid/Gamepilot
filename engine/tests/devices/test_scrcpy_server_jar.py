"""scrcpy-server 版本校验：不匹配的系统 jar 不能拿去连设备。"""

import io
import zipfile
from pathlib import Path

import pytest

from gamepilot.devices import scrcpy


def _write_jar(path: Path, version: str, *, extra: str = "8.7.14") -> str:
    """造一个最小的 scrcpy-server：真正的 server 只认 zip 里的 classes.dex。"""
    dex = f"Launcher version={version}; also {version}; build-tool {extra}".encode()
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as bundle:
        bundle.writestr("classes.dex", dex)
    path.write_bytes(buffer.getvalue())
    return str(path)


def test_server_version_read_from_dex(tmp_path):
    jar = _write_jar(tmp_path / "scrcpy-server", "3.3.3")
    assert scrcpy._server_version_from_jar(Path(jar).read_bytes()) == "3.3.3"


def test_mismatched_server_is_rejected_with_actionable_error(tmp_path, monkeypatch):
    jar = _write_jar(tmp_path / "scrcpy-server", "3.3.3")
    monkeypatch.setattr(scrcpy, "_candidate_server_jars", lambda: [jar])
    with pytest.raises(RuntimeError, match="版本不匹配") as excinfo:
        scrcpy.find_server_jar()
    message = str(excinfo.value)
    assert scrcpy.SCRCPY_VERSION in message
    assert "3.3.3" in message
    assert jar in message


def test_matching_version_accepts_custom_build(tmp_path, monkeypatch):
    jar = _write_jar(tmp_path / "scrcpy-server", scrcpy.SCRCPY_VERSION)
    monkeypatch.setattr(scrcpy, "_candidate_server_jars", lambda: ["/nonexistent/scrcpy-server", jar])
    assert scrcpy.find_server_jar() == jar


def test_no_candidate_raises_with_hint(tmp_path, monkeypatch):
    monkeypatch.setattr(scrcpy, "_candidate_server_jars", lambda: [str(tmp_path / "missing")])
    with pytest.raises(RuntimeError, match="未找到 scrcpy-server"):
        scrcpy.find_server_jar()
