"""策略树域 RPC：`policy.get/save/validate` 与 `policy.run.start/stop/status`。

`policy.json` 属于**工作流**（不是设备）：`deviceId` 对读写/校验可选 —— 传了已连接的
设备就用那台设备当前打开的工作流目录，否则用界面当前工作流（`SessionManager.project`）；
与 `graph.*` 的解析口径一致。

`policy.run.*` 属于**设备**（`deviceId` 必填）：策略与步骤链/状态机 run 互斥，一台设备
同一时刻只跑一份策略。`workflowRoot` 可选：不传 = 该设备当前打开的工作流。
`status` 返回**真正在运行的那份 root**（前端据此锁住整台设备的控制权）。

本域只做协议参数校验与转发；生命周期/事件/安全取消都在
`sessions/policy_runtime.py` 与 `core/policy_execution.py`。
"""

from __future__ import annotations

import os
from typing import TYPE_CHECKING, Any

from .. import workflow_files
from ..policy import store as policy_store
from ..policy.policy import policy_errors
from ..protocol import (
    METHOD_POLICY_GET,
    METHOD_POLICY_RUN_START,
    METHOD_POLICY_RUN_STATUS,
    METHOD_POLICY_RUN_STOP,
    METHOD_POLICY_SAVE,
    METHOD_POLICY_VALIDATE,
)
from .params import optional_str, require_str

if TYPE_CHECKING:  # 避免循环导入
    from .session import SessionManager
    from .stdio import RpcServer

__all__ = ["register"]


def register(server: RpcServer, manager: SessionManager) -> None:
    """注册 policy 域 handler（显式接收 manager，不做隐式全局）。"""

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

    @server.method(METHOD_POLICY_GET)
    def _get(params: dict[str, Any]) -> dict[str, Any]:
        """读 `policy.json`：`{exists, path, policy}`；没选工作流时 `exists=false, path=""`；允许是草稿。"""
        root = _root(params)
        if not root:
            return {"exists": False, "path": "", "policy": None}
        try:
            workflow_type = workflow_files.read_type(root)
        except (OSError, ValueError):
            workflow_type = ""
        return {
            "exists": policy_store.has_policy(root),
            "path": policy_store.policy_path(root),
            "policy": policy_store.load_policy(root),
            "workflowType": workflow_type,
        }

    @server.method(METHOD_POLICY_SAVE)
    def _save(params: dict[str, Any]) -> dict[str, Any]:
        """规范化并落盘：`{ok, path, policy}`；只拦数据本身损坏（草稿允许结构没搭完），旧文件保留。

        类型绑在文件上：**流程 / Jev 工作流不能保存行为树配置**（从写入入口断掉混类型目录）。
        """
        payload = params.get("policy")
        if not isinstance(payload, dict):
            raise ValueError("缺少 policy 参数（需要对象）")
        root = _root(params)
        if not root:
            raise ValueError("还没有选择脚本（工作流）")
        declared = workflow_files.existing_type(root)
        if declared is not None and declared != "policy":
            label = workflow_files.WORKFLOW_TYPE_LABELS.get(declared, declared)
            raise ValueError(f"这个工作流是「{label}」类型，不能保存行为树配置（行为树文档只属于行为树类型的工作流）")
        saved = policy_store.save_policy(root, payload)
        return {"ok": True, "path": policy_store.policy_path(root), "policy": saved}

    @server.method(METHOD_POLICY_VALIDATE)
    def _validate(params: dict[str, Any]) -> dict[str, Any]:
        """纯校验（不落盘）：`{ok, errors}`；`errors` 是给人看的中文原因列表。"""
        payload = params.get("policy")
        if not isinstance(payload, dict):
            raise ValueError("缺少 policy 参数（需要对象）")
        errors = policy_errors(payload)
        return {"ok": not errors, "errors": errors}

    # ------------------------------------------------------------------ #
    # 运行（设备级）
    # ------------------------------------------------------------------ #

    @server.method(METHOD_POLICY_RUN_START)
    def _run_start(params: dict[str, Any]) -> dict[str, Any]:
        """开始跑该设备保存的策略；返回 status 形状（`superseded=true` = 已被更晚的命令取代）。"""
        from .agent import active_task_for  # 运行（后台动作任务）与策略互斥；延迟导入避免环

        device_id = require_str(params, "deviceId")
        workflow_root = optional_str(params, "workflowRoot")
        session = manager.get(device_id)
        with session._lifecycle_lock:
            # 与 run.start/stop 同一套命令代际：排队中的旧 start 不能复活已被 stop 的运行。
            if not server.run_command_current():
                return {**session.policy.status(workflow_root), "superseded": True}
            if server.take_run_stop_intent():
                return {**session.policy.status(workflow_root), "superseded": True}
            task = active_task_for(device_id)
            if task is not None:
                raise RuntimeError(
                    f"这台设备有后台动作任务在跑/排队（{task.get('taskId') or task.get('id')}），请先取消"
                )
            return session.policy.start(workflow_root)

    @server.method(METHOD_POLICY_RUN_STOP)
    def _run_stop(params: dict[str, Any]) -> dict[str, Any]:
        """停止策略：**先校验命令代际**，再按 root/runId 精确停（stale stop 不能取消新 run）。"""
        device_id = require_str(params, "deviceId")
        workflow_root = optional_str(params, "workflowRoot")
        run_id = optional_str(params, "runId")
        session = manager.get(device_id)
        with session._lifecycle_lock:
            # 时序：先确认这条 stop 还是最新命令，再发取消信号（旧 stop 不能先杀掉新 run）。
            if not server.run_command_current():
                return {**session.policy.status(workflow_root), "superseded": True}
            return session.policy.stop(workflow_root, run_id=run_id)

    @server.method(METHOD_POLICY_RUN_STATUS)
    def _run_status(params: dict[str, Any]) -> dict[str, Any]:
        """`{running, workflowRoot, runId, status, error, blackboard, nodes}`（不阻塞执行锁）。"""
        device_id = require_str(params, "deviceId")
        workflow_root = optional_str(params, "workflowRoot")
        return manager.get(device_id).policy.status(workflow_root)
