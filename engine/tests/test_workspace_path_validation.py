"""工作区目录与 APK 文件路径的边界；所有文件及配置均隔离到 tmp_path。"""

from __future__ import annotations

import io
import json
from pathlib import Path
from typing import Any

import pytest

from gamepilot import config, workspace
from gamepilot.devices.android_apk import validate_apk_path
from gamepilot.rpc.stdio import RpcServer


@pytest.fixture()
def isolated_config(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setenv(config.CONFIG_DIR_ENV, str(tmp_path / "config"))
    monkeypatch.delenv(config.WORKSPACE_DIR_ENV, raising=False)
    monkeypatch.delenv("GAMEPILOT_PROJECT_DIR", raising=False)
    return Path(config.config_path())


@pytest.mark.parametrize("create", [True, False])
@pytest.mark.parametrize("filename", ["游戏 安装包.apk", "ordinary.txt"])
def test_file_rejection_preserves_registered_workspace_and_file(
    tmp_path: Path, isolated_config: Path, filename: str, create: bool
) -> None:
    store = workspace.Workspaces()
    original = store.add(str(tmp_path / "原工作区"), name="原名称")
    before = isolated_config.read_bytes()
    candidate = tmp_path / filename
    candidate.write_bytes(b"unchanged payload")

    with pytest.raises(ValueError, match="这个路径不是目录"):
        store.add(str(candidate), name="不能登记", create=create)

    assert isolated_config.read_bytes() == before
    assert store.active == original
    assert store.items() == [{"name": "原名称", "root": original, "active": True, "exists": True}]
    assert candidate.read_bytes() == b"unchanged payload"
    assert not (tmp_path / ".trash").exists()


@pytest.mark.parametrize("create", [True, False])
def test_workspace_add_rpc_rejects_apk_without_creating_config(
    tmp_path: Path, isolated_config: Path, create: bool
) -> None:
    apk = tmp_path / "游戏 安装包.apk"
    apk.write_bytes(b"test APK")
    # 同一个现存文件是合法 APK 路径，但绝不是工作区；不应偷偷改为其父目录。
    assert validate_apk_path(str(apk)) == apk.resolve()
    output = io.StringIO()
    server = RpcServer(io.StringIO(), output)
    request: dict[str, Any] = {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "workspace.add",
        "params": {"dir": str(apk), "create": create},
    }

    server.handle_line(json.dumps(request))

    responses = [json.loads(line) for line in output.getvalue().splitlines() if line.strip()]
    response = next(frame for frame in responses if frame.get("id") == 1)
    assert "result" not in response
    assert response["error"]["code"] == -32603
    assert "这个路径不是目录" in response["error"]["message"]
    assert not isolated_config.exists()
    assert workspace.Workspaces().items() == []
    assert workspace.active_root() == ""
    assert apk.read_bytes() == b"test APK"


def test_apk_suffix_directory_is_workspace_not_installable_file(
    tmp_path: Path, isolated_config: Path
) -> None:
    directory = tmp_path / "目录.apk"
    directory.mkdir()

    with pytest.raises(ValueError, match="普通文件"):
        validate_apk_path(str(directory))

    root = workspace.Workspaces().add(str(directory), create=False)
    assert root == str(directory.resolve())
    assert isolated_config.is_file()
    assert list(directory.iterdir()) == []
    assert workspace.tree() == {"root": root, "workflows": []}
