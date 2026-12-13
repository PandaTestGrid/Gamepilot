"""工作流压缩包（`workflow.export` / `workflow.import`）的测试。

用户抱怨过「导出工作流只导出了 graph JSON，模板 / 标注全丢了」—— 这里守着新语义：
导出的是**整个工作流目录**（`workflow.json` + 内容文件 + `templates/` + 训练标注），
zip 顶层目录 = 工作流目录名，导入回来是一个完整的新工作流。

覆盖三层：

- 文件系统层（`gamepilot.workflow_archive`）：zip 结构、跳过 `.runs/` / `__pycache__` / `*.tmp`、
  符号链接不跟随、target 补 `.zip` 并建父目录、导入剥离唯一顶层目录、老布局只认 `graph.json`；
- 安全：绝对路径 / 盘符 / `..` / `\\` / 符号链接条目整包拒绝，失败清理不留半成品；
- RPC 层：`RpcServer` + `io.StringIO`（不拉子进程）跑通 export → import → 切当前 → `items`，
  以及没显式给名字时「-导入」自动命名、显式 name 的校验、中文错误。

全部在 `tmp_path` 上跑，**不碰仓库里的 `workspaces/`**。
"""

from __future__ import annotations

import io
import json
import zipfile
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest

from gamepilot import config, library, workflow_archive, workspace
from gamepilot.rpc.stdio import RpcServer

# --------------------------------------------------------------------------- #
# 工具
# --------------------------------------------------------------------------- #


def _make_workflow(base: Path, name: str, *, workflow_type: str = "flow") -> Path:
    """造一个完整的工作流目录：清单 + 内容文件 + templates/ + 训练标注 + 该被跳过的垃圾。"""
    root = base / name
    (root / "templates").mkdir(parents=True)
    manifest = {"version": 2, "type": workflow_type, "defaults": {}, "recognizers": {}, "variables": {}}
    (root / library.MANIFEST_FILE).write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")
    content = library.POLICY_FILE if workflow_type == "policy" else library.GRAPH_FILE
    (root / content).write_text(json.dumps({"version": 1, "flow": {"steps": []}}), encoding="utf-8")
    (root / "templates" / "logo.png").write_bytes(b"png-bytes")
    (root / "annotations.json").write_text('{"version": 1, "groups": {}}', encoding="utf-8")
    (root / "annotations").mkdir()
    (root / "annotations" / "frame-1.png").write_bytes(b"frame-bytes")
    # 不是工作流内容、导出时必须跳过的东西
    (root / ".runs" / "20260101-000000").mkdir(parents=True)
    (root / ".runs" / "20260101-000000" / "trace.jsonl").write_text("{}", encoding="utf-8")
    (root / "__pycache__").mkdir()
    (root / "__pycache__" / "x.pyc").write_bytes(b"pyc")
    (root / "templates" / ".ai-preview" / "frame-cache").mkdir(parents=True)
    (root / "templates" / ".ai-preview" / "frame-cache" / "preview.png").write_bytes(b"cache")
    (root / "workflow.json.tmp").write_text("{}", encoding="utf-8")
    return root


def _archive(source: Path, target: Path) -> dict[str, Any]:
    return workflow_archive.export_workflow(str(source), str(target))


def _write_archive(path: Path, entries: dict[str, bytes]) -> Path:
    """手写一个 zip（模拟别人发来的包 / 恶意包）。"""
    with zipfile.ZipFile(path, "w") as archive:
        for name, payload in entries.items():
            archive.writestr(name, payload)
    return path


def _call(server: RpcServer, out: io.StringIO, method: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
    """走一次真实 JSON-RPC 往返（handle_line），返回 result。"""
    out.seek(0)
    out.truncate(0)
    server.handle_line(json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}}))
    frames = [json.loads(line) for line in out.getvalue().splitlines() if line.strip()]
    assert frames, f"{method} 没有任何响应"
    response = frames[-1]
    assert "error" not in response, response
    result = response["result"]
    assert isinstance(result, dict), f"result 必须是对象: {result!r}"
    return result


def _call_error(
    server: RpcServer, out: io.StringIO, method: str, params: dict[str, Any] | None = None
) -> dict[str, Any]:
    out.seek(0)
    out.truncate(0)
    server.handle_line(json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}}))
    response = json.loads(out.getvalue().splitlines()[-1])
    assert "error" in response, response
    error = response["error"]
    assert isinstance(error, dict)
    return error


@pytest.fixture()
def rpc(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[tuple[RpcServer, io.StringIO, Path]]:
    """真实 RpcServer + StringIO（不拉子进程）；工作区、配置目录、当前工作流都在 tmp_path 下。"""
    ws = tmp_path / "workspace"
    monkeypatch.setenv(workspace.WORKSPACE_DIR_ENV, str(ws))
    monkeypatch.setenv(config.CONFIG_DIR_ENV, str(tmp_path / "config"))
    monkeypatch.setenv("GAMEPILOT_PROJECT_DIR", str(tmp_path / "当前工作流"))
    ws.mkdir()
    out = io.StringIO()
    server = RpcServer(io.StringIO(), out)
    yield server, out, ws


# --------------------------------------------------------------------------- #
# 导出（文件系统层）
# --------------------------------------------------------------------------- #


def test_export_packs_whole_directory_and_skips_run_evidence(tmp_path: Path) -> None:
    source = _make_workflow(tmp_path, "斗技")
    # 父目录不存在、也没写 .zip 后缀：导出要自己建目录 + 补后缀
    result = _archive(source, tmp_path / "backup" / "斗技备份")

    target = Path(result["target"])
    assert target == (tmp_path / "backup" / "斗技备份.zip").resolve()
    assert target.is_file()
    assert result["files"] == 5, "只数真实文件：清单 + 内容 + 模板 + annotations.json + 标注图"
    assert result["bytes"] == target.stat().st_size > 0

    with zipfile.ZipFile(target) as archive:
        names = set(archive.namelist())
        # 顶层目录 = 工作流目录名，目录内保持相对路径
        assert "斗技/" in names
        assert "斗技/templates/" in names, "空目录（还没录模板）也要能还原"
        assert "斗技/workflow.json" in names
        assert "斗技/graph.json" in names
        assert archive.read("斗技/templates/logo.png") == b"png-bytes"
        assert "斗技/annotations.json" in names
        assert archive.read("斗技/annotations/frame-1.png") == b"frame-bytes"
        # 执行证据 / 缓存 / 临时文件 / AI 预览截图缓存不进包
        assert not [
            name
            for name in names
            if ".runs" in name or "__pycache__" in name or ".ai-preview" in name or name.endswith(".tmp")
        ]


def test_export_does_not_swallow_an_older_archive_inside_the_workflow(tmp_path: Path) -> None:
    """把 zip 存进工作流目录里再导一次：旧包不能被当成"内容"打进去（自己套自己）。"""
    source = _make_workflow(tmp_path, "斗技")

    first = _archive(source, source / "斗技.zip")
    second = _archive(source, source / "斗技.zip")

    with zipfile.ZipFile(second["target"]) as archive:
        assert "斗技/斗技.zip" not in archive.namelist()
    assert second["files"] == first["files"]


def test_export_skips_symlinked_files(tmp_path: Path) -> None:
    """符号链接不跟随：不能把工作流目录**外面**的文件打进备份包。"""
    source = _make_workflow(tmp_path, "斗技")
    outside = tmp_path / "outside.png"
    outside.write_bytes(b"secret")
    link = source / "templates" / "outside.png"
    try:
        link.symlink_to(outside)
    except (OSError, NotImplementedError):
        pytest.skip("这台机器 / 当前权限不允许建符号链接")
    result = _archive(source, tmp_path / "斗技.zip")

    with zipfile.ZipFile(result["target"]) as archive:
        names = archive.namelist()
    assert "斗技/templates/outside.png" not in names
    assert result["files"] == 5


def test_export_skips_empty_foreign_content_documents(tmp_path: Path) -> None:
    """流程工作流里遗留的默认 jev.json / 空 policy.json 不是用户数据，不进备份包。

    用户原话：「怎么里面又有 jev.json」—— Jev 编辑器打开过就会落一份默认配置
    （goal 空、没有 actions），跟着导出只会让人以为流程工作流里真有 Jev 自动化。
    """
    source = _make_workflow(tmp_path, "斗技")
    (source / "jev.json").write_text(
        json.dumps(
            {
                "version": 1,
                "goal": "",
                "recognizers": [],
                "intervalMs": 800,
                "confidence": 0.55,
                "maxSteps": 200,
                "actions": [],
                "questions": [
                    {
                        "id": "jq_1",
                        "type": "choice",
                        "instructions": "要做什么？",
                        "options": {
                            "kind": "fixed",
                            "items": [
                                {"value": "option-1", "label": "选项 1"},
                                {"value": "option-2", "label": "选项 2"},
                            ],
                        },
                    }
                ],
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    (source / "policy.json").write_text("{}", encoding="utf-8")

    result = _archive(source, tmp_path / "斗技.zip")

    with zipfile.ZipFile(result["target"]) as archive:
        names = set(archive.namelist())
    assert "斗技/jev.json" not in names
    assert "斗技/policy.json" not in names
    assert "斗技/graph.json" in names, "本类型的内容文件必须保留"
    assert result["files"] == 5, "空的外来文档不算进 files"


def test_export_keeps_non_empty_foreign_content_documents(tmp_path: Path) -> None:
    """非空的外来文档是用户数据（历史实验 / 多文档工作流），必须照常打包。"""
    source = _make_workflow(tmp_path, "斗技")
    (source / "jev.json").write_text(json.dumps({"version": 1, "goal": "自动刷图", "actions": []}), encoding="utf-8")
    (source / "policy.json").write_text(json.dumps({"root": {"type": "sequence"}}), encoding="utf-8")

    result = _archive(source, tmp_path / "斗技.zip")

    with zipfile.ZipFile(result["target"]) as archive:
        names = set(archive.namelist())
    assert "斗技/jev.json" in names
    assert "斗技/policy.json" in names


def test_export_keeps_declared_content_and_drops_trivial_foreign_graph(tmp_path: Path) -> None:
    """声明类型的内容文件永远保留；其它类型里"自动补的触发块"不算数据，跳过。"""
    source = _make_workflow(tmp_path, "行为树甲", workflow_type="policy")
    (source / "policy.json").write_text("{}", encoding="utf-8")  # 类型占位也要保留（目录一眼看出类型）
    (source / "graph.json").write_text(
        json.dumps({"version": 1, "flow": {"steps": []}}), encoding="utf-8"
    )  # 空流程 / 自动补的触发块

    result = _archive(source, tmp_path / "行为树甲.zip")

    with zipfile.ZipFile(result["target"]) as archive:
        names = set(archive.namelist())
    assert "行为树甲/policy.json" in names, "声明类型的占位文件要保留"
    assert "行为树甲/graph.json" not in names, "空的外来 graph.json 不进包"


def test_export_keeps_unreadable_foreign_documents(tmp_path: Path) -> None:
    """读不出来的外来文档按"有内容"处理：坏数据也是用户的数据，不能悄悄丢。"""
    source = _make_workflow(tmp_path, "斗技")
    (source / "jev.json").write_text("这不是 JSON", encoding="utf-8")

    result = _archive(source, tmp_path / "斗技.zip")

    with zipfile.ZipFile(result["target"]) as archive:
        assert "斗技/jev.json" in archive.namelist()


def test_export_rejects_bad_source_and_relative_target(tmp_path: Path) -> None:
    with pytest.raises(ValueError, match="工作流目录不存在"):
        workflow_archive.export_workflow(str(tmp_path / "没有这个"), str(tmp_path / "x.zip"))

    source = _make_workflow(tmp_path, "斗技")
    with pytest.raises(ValueError, match="绝对路径"):
        workflow_archive.export_workflow(str(source), "relative.zip")
    with pytest.raises(ValueError, match="缺少导出路径"):
        workflow_archive.export_workflow(str(source), "   ")
    assert not (tmp_path / "relative.zip").exists()


# --------------------------------------------------------------------------- #
# 导入（文件系统层）
# --------------------------------------------------------------------------- #


def test_import_restores_whole_workflow_under_new_name(tmp_path: Path) -> None:
    source = _make_workflow(tmp_path / "old", "斗技")
    exported = _archive(source, tmp_path / "斗技.zip")
    base = tmp_path / "new-ws"
    base.mkdir()

    created = Path(workflow_archive.import_workflow(str(exported["target"]), str(base), "斗技"))

    assert created == (base / "斗技").resolve()
    assert (created / library.MANIFEST_FILE).is_file()
    assert (created / "templates" / "logo.png").read_bytes() == b"png-bytes"
    assert (created / "annotations" / "frame-1.png").read_bytes() == b"frame-bytes"
    assert not (created / ".runs").exists(), "执行证据不进包、也不该被导入"
    assert not (created / "斗技").exists(), "唯一顶层目录被剥掉，不能套成 斗技/斗技"
    assert [item["name"] for item in library.list_workflows(str(base))] == ["斗技"]


def test_import_strips_the_single_top_level_directory(tmp_path: Path) -> None:
    """我们导出的包顶层是旧目录名；导入按新名字落盘，不能多套一层。"""
    archive = _write_archive(
        tmp_path / "别人发来的.zip",
        {
            "别人的名字/workflow.json": b'{"version": 2, "type": "flow"}',
            "别人的名字/graph.json": b'{"version": 1, "flow": {"steps": []}}',
        },
    )
    base = tmp_path / "ws"
    base.mkdir()

    created = Path(workflow_archive.import_workflow(str(archive), str(base), "新名字"))

    assert (created / library.MANIFEST_FILE).is_file()
    assert not (created / "别人的名字").exists()


def test_import_handles_redundant_separators_in_entries(tmp_path: Path) -> None:
    """别人压的包可能带 `./`、`//` 写法：归一化后照样导入（读取时仍用原始条目名）。"""
    archive = _write_archive(tmp_path / "冗余写法.zip", {"./斗技//workflow.json": b'{"version": 2, "type": "flow"}'})
    base = tmp_path / "ws"
    base.mkdir()

    created = Path(workflow_archive.import_workflow(str(archive), str(base), "斗技"))

    assert (created / library.MANIFEST_FILE).read_bytes() == b'{"version": 2, "type": "flow"}'


def test_import_accepts_legacy_layout_with_graph_json(tmp_path: Path) -> None:
    """老布局（只有 graph.json，没有清单）允许导入：加载时会自动迁移。"""
    archive = _write_archive(
        tmp_path / "老布局.zip",
        {"graph.json": b'{"version": 1, "nodes": [], "edges": []}', "templates/t.png": b"png"},
    )
    base = tmp_path / "ws"
    base.mkdir()

    created = Path(workflow_archive.import_workflow(str(archive), str(base), "老布局"))

    assert (created / library.GRAPH_FILE).is_file()
    assert (created / "templates" / "t.png").read_bytes() == b"png"
    assert library.has_workflow(str(created))


def test_import_refuses_to_overwrite_an_existing_workflow(tmp_path: Path) -> None:
    source = _make_workflow(tmp_path / "old", "斗技")
    exported = _archive(source, tmp_path / "斗技.zip")
    base = tmp_path / "ws"
    base.mkdir()
    existing = _make_workflow(base, "斗技")

    with pytest.raises(ValueError, match="已经有叫「斗技」的工作流了"):
        workflow_archive.import_workflow(str(exported["target"]), str(base), "斗技")

    assert (existing / "templates" / "logo.png").read_bytes() == b"png-bytes", "原工作流一个字节不动"


def test_import_rejects_missing_or_broken_archive(tmp_path: Path) -> None:
    base = tmp_path / "ws"
    base.mkdir()
    with pytest.raises(ValueError, match="压缩包不存在"):
        workflow_archive.import_workflow(str(tmp_path / "没有.zip"), str(base), "新工作流")

    broken = tmp_path / "坏.zip"
    broken.write_text("这不是 zip", encoding="utf-8")
    with pytest.raises(ValueError, match="不是有效的 zip 压缩包"):
        workflow_archive.import_workflow(str(broken), str(base), "新工作流")
    assert list(base.iterdir()) == [], "失败要清理干净，不留半个工作流"


def test_import_rejects_archive_without_workflow(tmp_path: Path) -> None:
    archive = _write_archive(tmp_path / "空包.zip", {"readme.txt": b"nothing here"})
    base = tmp_path / "ws"
    base.mkdir()

    with pytest.raises(ValueError, match="压缩包里没有工作流"):
        workflow_archive.import_workflow(str(archive), str(base), "新工作流")

    assert list(base.iterdir()) == [], "解压前就拒绝：磁盘上不能留下任何东西"


# --------------------------------------------------------------------------- #
# 安全：zip slip / 符号链接
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize(
    ("entry", "match"),
    [
        ("../evil.txt", "越级"),
        ("斗技/../../evil.txt", "越级"),
        ("/abs/evil.txt", "绝对路径"),
        ("C:/evil.txt", "绝对路径"),
        ("斗技\\..\\evil.txt", "越级"),
    ],
)
def test_import_rejects_zip_slip_entries(tmp_path: Path, entry: str, match: str) -> None:
    archive = _write_archive(
        tmp_path / "坏包.zip",
        {"斗技/workflow.json": b'{"version": 2, "type": "flow"}', entry: b"x"},
    )
    base = tmp_path / "ws"
    base.mkdir()

    with pytest.raises(ValueError, match=match):
        workflow_archive.import_workflow(str(archive), str(base), "坏包")

    assert not (tmp_path / "evil.txt").exists(), "绝不能让条目逃出工作区"
    assert list(base.iterdir()) == [], "失败要清理干净"


def test_import_rejects_symlink_entries(tmp_path: Path) -> None:
    archive_path = tmp_path / "链接.zip"
    with zipfile.ZipFile(archive_path, "w") as archive:
        archive.writestr("斗技/workflow.json", b'{"version": 2, "type": "flow"}')
        link = zipfile.ZipInfo("斗技/templates/outside.png")
        link.external_attr = 0o120777 << 16  # Unix 符号链接模式位
        archive.writestr(link, b"/etc/passwd")
    base = tmp_path / "ws"
    base.mkdir()

    with pytest.raises(ValueError, match="符号链接"):
        workflow_archive.import_workflow(str(archive_path), str(base), "链接")

    assert list(base.iterdir()) == []


def test_import_rejects_names_that_escape_the_workspace(tmp_path: Path) -> None:
    """兜底护栏：就算调用方漏了 validate_name，名字也不能把目录建到工作区根外面去。"""
    archive = _write_archive(tmp_path / "包.zip", {"workflow.json": b'{"version": 2, "type": "flow"}'})
    base = tmp_path / "ws"
    base.mkdir()

    with pytest.raises(ValueError, match="工作流名不合法"):
        workflow_archive.import_workflow(str(archive), str(base), "../逃出去")

    assert not (tmp_path / "逃出去").exists()
    assert list(base.iterdir()) == []


# --------------------------------------------------------------------------- #
# RPC 层：workflow.export / workflow.import
# --------------------------------------------------------------------------- #


def test_workflow_export_then_import_over_rpc(rpc: tuple[RpcServer, io.StringIO, Path]) -> None:
    server, out, ws = rpc
    created = _call(server, out, "workflow.create", {"name": "斗技"})
    source = Path(created["created"])
    (source / "templates" / "logo.png").write_bytes(b"png-bytes")
    (source / "annotations.json").write_text('{"version": 1, "groups": {}}', encoding="utf-8")

    exported = _call(server, out, "workflow.export", {"dir": str(source), "target": str(ws.parent / "backup" / "斗技")})
    assert Path(exported["target"]) == (ws.parent / "backup" / "斗技.zip").resolve()
    assert exported["files"] >= 3 and exported["bytes"] > 0
    with zipfile.ZipFile(exported["target"]) as archive:
        names = set(archive.namelist())
    assert "斗技/templates/logo.png" in names and "斗技/workflow.json" in names

    # 同名工作流已存在 → 自动「斗技-导入」，导入后切过去
    imported = _call(server, out, "workflow.import", {"path": exported["target"]})
    assert Path(imported["created"]) == (ws / "斗技-导入").resolve()
    assert imported["current"] == imported["created"]
    assert (ws / "斗技-导入" / "templates" / "logo.png").read_bytes() == b"png-bytes"
    assert server.sessions.project_info()["root"] == imported["created"]
    assert {item["name"] for item in imported["items"]} == {"斗技", "斗技-导入"}

    # 再导一次 → 「斗技-导入2」（不是「斗技22」那种认不出来历的名字）
    twice = _call(server, out, "workflow.import", {"path": exported["target"]})
    assert Path(twice["created"]) == (ws / "斗技-导入2").resolve()
    assert twice["current"] == twice["created"]


def test_workflow_import_accepts_explicit_name_and_validates_it(rpc: tuple[RpcServer, io.StringIO, Path]) -> None:
    server, out, ws = rpc
    source = Path(_call(server, out, "workflow.create", {"name": "斗技"})["created"])
    exported = _call(server, out, "workflow.export", {"dir": str(source), "target": str(ws.parent / "斗技.zip")})

    imported = _call(server, out, "workflow.import", {"path": exported["target"], "name": "我的备份"})
    assert Path(imported["created"]) == (ws / "我的备份").resolve()
    assert imported["current"] == imported["created"]

    bad = _call_error(server, out, "workflow.import", {"path": exported["target"], "name": "坏/名字"})
    assert "工作流名不能包含" in bad["message"]


def test_workflow_export_import_errors_are_user_facing(rpc: tuple[RpcServer, io.StringIO, Path]) -> None:
    server, out, ws = rpc
    source = Path(_call(server, out, "workflow.create", {"name": "斗技"})["created"])

    missing_dir = _call_error(
        server, out, "workflow.export", {"dir": str(ws / "没有这个工作流"), "target": str(ws / "x.zip")}
    )
    assert missing_dir["code"] == -32603
    assert "工作流目录不存在" in missing_dir["message"]

    missing_target = _call_error(server, out, "workflow.export", {"dir": str(source)})
    assert "缺少参数 target" in missing_target["message"]

    missing_path = _call_error(server, out, "workflow.import", {})
    assert "缺少参数 path" in missing_path["message"]

    missing_archive = _call_error(server, out, "workflow.import", {"path": str(ws / "没有.zip")})
    assert "压缩包不存在" in missing_archive["message"]

    not_workflow = _call_error(server, out, "workflow.import", {"path": str(ws / "x.zip")})
    assert "压缩包不存在" in not_workflow["message"], "不存在的路径先报不存在"

    archive = _write_archive(ws.parent / "空包.zip", {"readme.txt": b"hi"})
    no_workflow = _call_error(server, out, "workflow.import", {"path": str(archive)})
    assert "压缩包里没有工作流" in no_workflow["message"]
