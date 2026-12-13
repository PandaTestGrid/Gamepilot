"""Jev 自动化域 RPC：`jev.get/save/test` 与 `jev.run.start/stop/status`。

`jev.json` 属于**工作流**（不是设备）：`deviceId` 对读写可选 —— 传了已连接的设备就用
那台设备当前打开的工作流目录，否则用界面当前工作流（`SessionManager.project`），
与 `graph.*` / `policy.*` 的解析口径一致。

`jev.run.*` 属于**设备**（`deviceId` 必填）：Jev 与策略运行、步骤链/状态机 run 互斥，
一台设备同一时刻只跑一份 Jev。`workflowRoot` 可选：不传 = 该设备当前打开的工作流。
`status` 返回**真正在运行的那份 root**（前端据此锁住整台设备的控制权）。

**provider（baseUrl/model/apiKey）只在内存里用**：随 `jev.test` / `jev.run.start` 传入，
不落盘、不写日志、不在 status/事件/响应里回传；`jev.run.start` 用它构造客户端后交给
运行器，停止即释放。

本域只做协议参数校验与转发；生命周期/事件/安全取消都在 `sessions/jev_runtime.py`，
HTTP 在 `jev_client.py`。
"""

from __future__ import annotations

import os
from typing import TYPE_CHECKING, Any

from .. import workflow_files
from ..jev import store as jev_store
from ..jev.client import JevClient, test_provider
from ..protocol import (
    METHOD_JEV_GET,
    METHOD_JEV_RUN_START,
    METHOD_JEV_RUN_STATUS,
    METHOD_JEV_RUN_STOP,
    METHOD_JEV_SAVE,
    METHOD_JEV_TEST,
)
from .params import optional_str, require_str

if TYPE_CHECKING:  # 避免循环导入
    from .session import SessionManager
    from .stdio import RpcServer

__all__ = ["register"]


def _require_provider(params: dict[str, Any]) -> dict[str, Any]:
    provider = params.get("provider")
    if not isinstance(provider, dict):
        raise ValueError("缺少 provider 参数（需要对象）")
    return provider


def register(server: RpcServer, manager: SessionManager) -> None:
    """注册 jev 域 handler（显式接收 manager，不做隐式全局）。"""

    def _root(params: dict[str, Any]) -> str:
        """优先级：显式 `workflowRoot`（切目录后迟到的保存也只写原目录）→
        已连接设备的当前工作流 → 界面当前工作流。"""
        explicit = optional_str(params, "workflowRoot")
        if explicit:
            root = os.path.abspath(os.path.expanduser(explicit))
            if not workflow_files.has_workflow(root):
                raise ValueError(f"工作流目录不存在: {root}")
            return root
        device_id = params.get("deviceId")
        if isinstance(device_id, str) and device_id and device_id in manager.sessions:
            return manager.sessions[device_id].project.root
        return manager.project.root

    @server.method(METHOD_JEV_GET)
    def _get(params: dict[str, Any]) -> dict[str, Any]:
        """读 `jev.json`：`{exists, path, automation}`；没选工作流时 path 为空。"""
        root = _root(params)
        if not root:
            return {"exists": False, "path": "", "automation": None}
        return {
            "exists": jev_store.has_jev(root),
            "path": jev_store.jev_path(root),
            "automation": jev_store.load_jev(root),
        }

    @server.method(METHOD_JEV_SAVE)
    def _save(params: dict[str, Any]) -> dict[str, Any]:
        """校验并落盘：`{ok, path, automation}`；不合法时报错，旧文件保留。

        类型绑在文件上：**流程 / 行为树工作流不能保存 Jev 配置**（老版本 Jev 编辑器对
        所有工作流开放，才会在流程目录里留下 `jev.json`；现在从入口就拒绝，从源头断掉）。
        """
        payload = params.get("automation")
        if not isinstance(payload, dict):
            raise ValueError("缺少 automation 参数（需要对象）")
        root = _root(params)
        if not root:
            raise ValueError("还没有选择脚本（工作流）")
        declared = workflow_files.existing_type(root)
        if declared is not None and declared != "jev":
            label = workflow_files.WORKFLOW_TYPE_LABELS.get(declared, declared)
            raise ValueError(f"这个工作流是「{label}」类型，不能保存 Jev 配置（Jev 文档只属于 Jev 类型的工作流）")
        saved = jev_store.save_jev(root, payload)
        return {"ok": True, "path": jev_store.jev_path(root), "automation": saved}

    @server.method(METHOD_JEV_TEST)
    def _test(params: dict[str, Any]) -> dict[str, Any]:
        """连通性测试：`{provider}` → `{ok, model, inputTokens, outputTokens}`。"""
        return test_provider(_require_provider(params))

    # ------------------------------------------------------------------ #
    # 运行（设备级）
    # ------------------------------------------------------------------ #

    @server.method(METHOD_JEV_RUN_START)
    def _run_start(params: dict[str, Any]) -> dict[str, Any]:
        """开始跑该设备当前工作流保存的 Jev 自动化；返回 status 形状。"""
        from .agent import active_task_for  # 运行（后台动作任务）与 Jev 互斥；延迟导入避免环

        device_id = require_str(params, "deviceId")
        workflow_root = optional_str(params, "workflowRoot")
        provider = _require_provider(params)
        session = manager.get(device_id)
        root = session._root_key(workflow_root or session.project.root)
        with session._lifecycle_lock:
            # 与 run.start/stop 同一套命令代际：排队中的旧 start 不能复活已被 stop 的运行。
            if not server.run_command_current():
                return {**session.jev.status(workflow_root), "superseded": True}
            if server.take_run_stop_intent():
                return {**session.jev.status(workflow_root), "superseded": True}
            task = active_task_for(device_id)
            if task is not None:
                raise RuntimeError(
                    f"这台设备有后台动作任务在跑/排队（{task.get('taskId') or task.get('id')}），请先取消"
                )
            if not root:
                raise RuntimeError("还没有选择脚本（工作流）")
            automation = jev_store.load_jev(root)
            if automation is None:
                raise RuntimeError("该工作流还没有 Jev 自动化：先保存一份 jev.json")
            client = JevClient(provider)
            return session.jev.start(root, automation, client)

    @server.method(METHOD_JEV_RUN_STOP)
    def _run_stop(params: dict[str, Any]) -> dict[str, Any]:
        """停止 Jev：先校验命令代际，再按 root/runId 精确停（stale stop 不能取消新 run）。"""
        device_id = require_str(params, "deviceId")
        workflow_root = optional_str(params, "workflowRoot")
        run_id = optional_str(params, "runId")
        session = manager.get(device_id)
        with session._lifecycle_lock:
            if not server.run_command_current():
                return {**session.jev.status(workflow_root), "superseded": True}
            return session.jev.stop(workflow_root, run_id=run_id)

    @server.method(METHOD_JEV_RUN_STATUS)
    def _run_status(params: dict[str, Any]) -> dict[str, Any]:
        """`{running, workflowRoot, runId, status, step, error}`（不阻塞执行锁）。"""
        device_id = require_str(params, "deviceId")
        workflow_root = optional_str(params, "workflowRoot")
        return manager.get(device_id).jev.status(workflow_root)
