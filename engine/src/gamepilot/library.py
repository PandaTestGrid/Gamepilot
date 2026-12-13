"""工作流目录：一个目录 = 一个工作流。

层级见 docs/WORKSPACE-CONTRACT.md v4：**工作区（= 用户选的一个文件夹）› 工作流**，
工作流是工作区根下的**直接子目录**。目录布局见 `gamepilot.workflow_files`：

    <工作区根>/
    ├── 斗技/                       ← 工作流
    │   ├── workflow.json           ← 清单（所有类型都有：type / recognizers / defaults / variables）
    │   ├── graph.json              ← 流程内容（行为树 / Jev 工作流没有这个文件）
    │   ├── policy.json             ← 行为树内容
    │   ├── jev.json                ← Jev 内容
    │   └── templates/              ← 识别器模板 PNG
    └── 御魂/
        └── ...

本模块是**纯文件系统逻辑**，不认识 RPC、不碰 stdout：

- 名称规则统一走 `validate_name`（长度 1~64、禁止 `/ \\ : * ? " < > |`、
  不以 `.` 开头或结尾），错误信息是中文、可直接显示给用户；
- 列举工作流时只认**直接子目录 + 有清单**（老布局认 `graph.json`，加载时自动迁移），
  隐藏目录（`.` 开头）一律不算；
- 删除是**真删除**（`remove_dir` → `shutil.rmtree`），删了就没了：风险由界面的二次确认兜
  （确认文案写明"删除后不可恢复"）。目录被占用（Windows 上运行中的 `.runs/trace.jsonl`）
  删不掉时：先删清单让它不再是工作流，能删的继续删、剩下的等占用解除，不留半截工作流。

工作流类型（新建时选定，列表项用 `type` 回给前端）：

- `policy`（行为树，内容写 `policy.json`）/ `jev`（Jev 自动，内容写 `jev.json`）/
  `flow`（流程，内容写 `graph.json` 的 `flow.steps`，**默认**）；
- 类型写在 `workflow.json` 清单的 `type`；老数据没有清单时，按 `policy.json` / `jev.json`
  是否存在推断（只影响列表展示与打开哪个编辑器，不写回文件）。

副作用：所有写操作都会在磁盘上建/改/移目录（老布局在**读取时**会被迁移成新布局）。
"""

from __future__ import annotations

import contextlib
import logging
import os
import shutil
from typing import Any

from . import workflow_files
from .core.flow.flow_model import validate_flow
from .core.graph import Graph
from .jev.store import JEV_FILE
from .policy.policy import POLICY_FILE
from .workflow_files import (
    DEFAULT_WORKFLOW_TYPE,
    GRAPH_FILE,
    MANIFEST_FILE,
    WORKFLOW_TYPES,
    validate_workflow_type,
)

logger = logging.getLogger(__name__)

MAX_NAME_LEN = 64

# Windows/macOS 上都非法的文件名字符（含路径分隔符，避免逃出工作区根）
_INVALID_CHARS = '/\\:*?"<>|'


def norm_path(path: str) -> str:
    """统一路径：展开 `~`、绝对化、**解析符号链接**。

    macOS 上 `/var/...` 是 `/private/var/...` 的软链：引擎回给前端的路径必须
    和 `Path.resolve()` 一致，否则前端拿它当 key 会对不上。
    """
    return os.path.realpath(os.path.abspath(os.path.expanduser(path)))


def _abs(path: str) -> str:
    return norm_path(path)


def _same_dir(left: str, right: str) -> bool:
    """两个路径是否指向同一个目录（大小写不敏感的文件系统上改名会命中这里）。"""
    try:
        return os.path.samefile(left, right)
    except OSError:
        return False


def _require_dir(path: str, what: str) -> str:
    resolved = _abs(path)
    if not os.path.isdir(resolved):
        raise ValueError(f"{what}不存在: {resolved}")
    return resolved


def validate_name(name: str, what: str = "工作流名") -> str:
    """校验名字（工作流名等），合法时原样返回；非法时抛中文 ValueError（可直接给用户看）。"""
    if not name:
        raise ValueError(f"{what}不能为空")
    if len(name) > MAX_NAME_LEN:
        raise ValueError(f"{what}太长：最多 {MAX_NAME_LEN} 个字符（当前 {len(name)} 个）")
    bad = sorted({char for char in name if char in _INVALID_CHARS})
    if bad:
        raise ValueError(f"{what}不能包含这些字符：{' '.join(bad)}")
    if name.startswith(".") or name.endswith("."):
        raise ValueError(f"{what}不能以 . 开头或结尾")
    return name


def has_workflow(root: str) -> bool:
    """目录是不是一个工作流（有清单；或只有老 `graph.json` 的旧布局，加载时迁移）。"""
    return workflow_files.has_workflow(root)


def _count_templates(root: str) -> int:
    templates = os.path.join(root, "templates")
    if not os.path.isdir(templates):
        return 0
    with os.scandir(templates) as entries:
        return sum(1 for entry in entries if entry.is_file())


def _trigger_of(graph: Graph) -> dict[str, Any] | None:
    """流程第一步的触发条件（`manual` / `schedule` / `interval`）。

    调用节点要显示“目标工作流什么时候触发”，但树/列表原本只回计数。这里只回
    类型和参数，不把整张图塞进列表；读图失败时由调用方给 `None`。
    """
    steps = list((graph.flow or {}).get("steps") or [])
    for step in steps:
        kind = step.get("type")
        if kind in ("manual", "schedule", "interval"):
            params = step.get("params")
            return {"type": kind, "params": params if isinstance(params, dict) else {}}
    return None


def _auto_trigger_of(graph: Graph) -> str | None:
    """Configured automatic trigger, independent of whether the flow can run yet."""
    if graph.workflow_type != "flow":
        return None
    steps = (graph.flow or {}).get("steps") or []
    if not steps:
        return None
    first = steps[0]
    if not isinstance(first, dict) or first.get("type") not in ("schedule", "interval"):
        return None
    params = first.get("params")
    if first.get("disabled") or (isinstance(params, dict) and params.get("auto") is False):
        return None
    return str(first["type"])


def _mtime(path: str) -> float:
    try:
        return os.path.getmtime(path)
    except OSError:
        return 0.0


def workflow_modified(root: str) -> int:
    """工作流最近一次改动（epoch 秒，整数）：目录与各文件的 mtime 取最大。

    面板里显示「10 分钟」这种相对时间就是拿它算的。
    """
    paths = [
        root,
        os.path.join(root, MANIFEST_FILE),
        os.path.join(root, GRAPH_FILE),
        os.path.join(root, POLICY_FILE),
        os.path.join(root, JEV_FILE),
    ]
    return int(max(_mtime(path) for path in paths))


def workflow_type_of(graph: Graph, root: str) -> str:
    """工作流类型：以加载进来的清单为准；老数据回落到只读推断。"""
    if graph.workflow_type in WORKFLOW_TYPES:
        return str(graph.workflow_type)
    return workflow_files.read_type(root)


def list_workflows(base: str) -> list[dict[str, Any]]:
    """列出**工作区根** `base` 下的工作流（有清单 / 老 graph.json 的直接子目录），按 name 排序。

    - 隐藏目录（`.` 开头，含 `.trash`）与没有清单的目录都不算工作流；
    - `base` 不是目录时返回空列表（列表接口不该因为工作区还没建就报错）；
    - 每项：`{name, root, nodes, edges, recognizers, templates, modified, trigger, type}`，
      其中 `templates` 是 `templates/` 里的**文件数**、`modified` 见 `workflow_modified`，
      `trigger` 是流程第一步的 `{type, params}`（没有触发步骤时 `None`），`type` 见
      `workflow_files`（读不到内容文件时按清单/文件推断）。
    - 可选 `autoTrigger: "schedule" | "interval"`：仅流程首步触发器未停用且
      `params.auto is not False` 时提供；仅表示配置，不要求后续已有可执行步骤。
    """
    root = _abs(base)
    if not os.path.isdir(root):
        return []
    with os.scandir(root) as entries:
        names = sorted(entry.name for entry in entries if entry.is_dir() and not entry.name.startswith("."))
    items: list[dict[str, Any]] = []
    for name in names:
        workflow_root = os.path.join(root, name)
        if not workflow_files.has_workflow(workflow_root):
            continue
        try:
            # 老布局会在这里自动迁移成 workflow.json + 内容文件
            graph = Graph.load_workflow(workflow_root)
        except Exception as error:
            # 一份读不回来的工作流不能让整个列表（以及"启动恢复工作区"）挂掉：
            # 以前这里直接抛，结果是**一个坏工作流把整个应用拖死**（引擎都起不来）。
            # 现在照旧列出它、计数为 0，把原因挂在 `error` 上，界面据此提示。
            items.append(
                {
                    "name": name,
                    "root": workflow_root,
                    "nodes": 0,
                    "edges": 0,
                    "recognizers": 0,
                    "templates": _count_templates(workflow_root),
                    "modified": workflow_modified(workflow_root),
                    "trigger": None,
                    "type": workflow_files.read_type(workflow_root),
                    "error": str(error) or error.__class__.__name__,
                }
            )
            continue
        auto_trigger = _auto_trigger_of(graph)
        items.append(
            {
                "name": name,
                "root": workflow_root,
                "nodes": len(graph.nodes),
                "edges": len(graph.edges),
                "recognizers": len(graph.recognizers),
                "templates": _count_templates(workflow_root),
                "modified": workflow_modified(workflow_root),
                "trigger": _trigger_of(graph),
                "type": workflow_type_of(graph, workflow_root),
                **({"autoTrigger": auto_trigger} if auto_trigger is not None else {}),
            }
        )
    return items


def create_workflow(base: str, name: str, workflow_type: str = DEFAULT_WORKFLOW_TYPE) -> str:
    """在工作区根 `base` 下新建工作流，返回新 root。

    - 清单 `workflow.json` 总是写；
    - **内容文件按类型总是写一个**，目录里一眼能看出是什么类型（不用打开清单猜）：
      - 流程 → `graph.json`（带默认的「定时触发」步骤）；
      - 行为树 → `policy.json`（暂时写 `{}` 占位：还没搭树；`policy.get` 会当成"空策略"，
        UI 照常显示模板入口）；
      - Jev → `jev.json`（同样 `{}` 占位，`jev.get` 返回"空配置"）。
    - 非法类型在**建目录之前**就报中文错，不留下半个工作流。
    """
    validate_name(name)
    workflow_type = validate_workflow_type(workflow_type)
    root = _require_dir(base, "工作区目录")
    target = os.path.join(root, name)
    if os.path.exists(target):
        raise ValueError(f"已经有叫「{name}」的工作流了")
    os.makedirs(os.path.join(target, "templates"))
    graph = Graph.empty(target)
    graph.workflow_type = workflow_type
    if workflow_type == "flow":
        # Automa 式流程：默认带「定时触发」块，执行顺序在 flow.steps
        graph.flow = validate_flow(
            {"steps": [{"id": "trigger", "type": "schedule", "params": {"at": "09:00"}}]},
            set(),
        )
    graph.save(workflow_files.graph_path(target))
    if workflow_type != "flow":
        # 类型占位文件：空对象 = "还没有内容"。加载/保存都把它当成空，不制造假数据。
        workflow_files.write_json_atomic(workflow_files.content_path(target, workflow_type), {})
    return target


def duplicate_workflow(src_root: str, base: str, name: str) -> str:
    """复制一个已有工作流（清单 + 各内容文件 + `templates/` + 训练标注）到新名字，返回新 root。"""
    validate_name(name)
    source = _abs(src_root)
    if not workflow_files.has_workflow(source):
        raise ValueError(f"工作流目录不存在: {source}")
    root = _require_dir(base, "工作区目录")
    target = os.path.join(root, name)
    if os.path.exists(target):
        raise ValueError(f"已经有叫「{name}」的工作流了")
    os.makedirs(target)
    # 清单（身份）+ 三种内容文件（存在哪种复制哪种）：复制出来的类型与内容保持一致
    for file_name in (MANIFEST_FILE, GRAPH_FILE, POLICY_FILE, JEV_FILE):
        source_file = os.path.join(source, file_name)
        if os.path.isfile(source_file):
            shutil.copy2(source_file, os.path.join(target, file_name))
    source_templates = os.path.join(source, "templates")
    target_templates = os.path.join(target, "templates")
    if os.path.isdir(source_templates):
        shutil.copytree(source_templates, target_templates)
    else:
        os.makedirs(target_templates)
    # 训练标注跟着工作流走，但不属于图引用（见 workflow_training_separation）
    annotations = os.path.join(source, "annotations.json")
    if os.path.isfile(annotations):
        shutil.copy2(annotations, os.path.join(target, "annotations.json"))
    annotation_images = os.path.join(source, "annotations")
    if os.path.isdir(annotation_images):
        shutil.copytree(annotation_images, os.path.join(target, "annotations"))
    return target


def rename_workflow(root: str, name: str) -> str:
    """重命名工作流目录（同工作区内改名），返回新 root。"""
    validate_name(name)
    source = _require_dir(root, "工作流目录")
    target = os.path.join(os.path.dirname(source), name)
    if os.path.exists(target) and not _same_dir(source, target):
        raise ValueError(f"已经有叫「{name}」的工作流了")
    os.rename(source, target)
    return target


def _best_effort_clear(source: str) -> None:
    """能删的都删掉（被占用的跳过），尽量少留东西。

    删不掉的多半是正在被另一个进程打开的文件（Windows 上典型是运行中的
    `.runs/<时间戳>/trace.jsonl`）：等那个程序放开后再删就干净了。
    """
    for current, dirs, files in os.walk(source, topdown=False):
        for name in files:
            try:
                os.unlink(os.path.join(current, name))
            except OSError:
                continue
        for name in dirs:
            try:
                os.rmdir(os.path.join(current, name))
            except OSError:
                continue
    with contextlib.suppress(OSError):
        os.rmdir(source)


def remove_dir(root: str, what: str = "目录") -> str:
    """删除一个目录（默认**真删除**，不可恢复），返回被删掉的路径。

    先删工作流清单（身份文件）：只要它没了，这个目录就不再算工作流 —— 即使后面的
    文件被占用删不掉，也不会在列表里留下一个点不开的"半截工作流"。
    `shutil.rmtree` 失败（Windows 上典型是运行中的 `.runs/.../trace.jsonl` 被
    另一个进程打开）时：能删的继续删，剩下的原地留着等占用解除（日志记一条），
    不把这种残留当成"删除失败"抛给界面。
    `what` 只影响日志/报错文案（工作流目录 / 工作区目录……）。
    """
    source = _require_dir(root, what)
    for identity in (workflow_files.manifest_path(source), workflow_files.graph_path(source)):
        if not os.path.isfile(identity):
            continue
        try:
            os.unlink(identity)
        except OSError as error:
            raise ValueError(
                f"删除失败：{what}里的 {os.path.basename(identity)} 正被占用，"
                f"先停止正在运行的工作流或关闭占用它的程序再删。（{source}）"
            ) from error
    try:
        shutil.rmtree(source)
    except OSError as error:
        _best_effort_clear(source)
        logger.warning("删除%s时有些文件被占用，留待占用解除后再清：%s（%s）", what, error, source)
    return source


__all__ = [
    "DEFAULT_WORKFLOW_TYPE",
    "GRAPH_FILE",
    "MANIFEST_FILE",
    "MAX_NAME_LEN",
    "WORKFLOW_TYPES",
    "create_workflow",
    "duplicate_workflow",
    "has_workflow",
    "list_workflows",
    "norm_path",
    "remove_dir",
    "rename_workflow",
    "validate_name",
    "validate_workflow_type",
    "workflow_modified",
    "workflow_type_of",
]
