"""运行控制域 RPC：`run.*`、`breakpoint`、`timeline`、`run.evidence`、`evidence.image`。

这些 handler 只做「参数校验 → 转 `DeviceSession` 的 execution 服务」；`run.start`/`run.stop`
的**命令代际校验**（`server.run_command_current` / `take_run_stop_intent`）留在 RPC 层，
因为代际是 RpcServer 按请求排队时记下的（见 `rpc/stdio.py`），不属于会话执行域。

本模块对 `SessionManager` / `RpcServer` 只在 `TYPE_CHECKING` 下 import 注解，
运行期靠 `register(server, manager)` 的闭包参数，避免 rpc 包内循环 import。
"""

from __future__ import annotations

import base64
from typing import TYPE_CHECKING, Any

from ..core.flow.flow_engine import FlowEngine
from ..protocol import (
    METHOD_BREAKPOINT,
    METHOD_EVIDENCE_IMAGE,
    METHOD_RUN_EVIDENCE,
    METHOD_RUN_RESUME,
    METHOD_RUN_START,
    METHOD_RUN_STEP,
    METHOD_RUN_STOP,
    METHOD_TIMELINE,
)
from .params import optional_str, require_str

if TYPE_CHECKING:  # 避免循环导入
    from .session import SessionManager
    from .stdio import RpcServer

__all__ = ["register"]


def register(server: RpcServer, manager: SessionManager) -> None:
    """注册运行控制域 handler（显式接收 manager，不做隐式全局）。"""

    @server.method(METHOD_RUN_START)
    def _run_start(params: dict[str, Any]) -> dict[str, Any]:
        session = manager.get(require_str(params, "deviceId"))
        step_id = params.get("stepId")
        from_step = str(step_id).strip() if step_id is not None and str(step_id).strip() else None
        workflow_root = optional_str(params, "workflowRoot")
        # A priority stop may overtake a start waiting in the ordinary RPC pool.
        # Recheck while holding the same lifecycle lock used by stop/start so an
        # already superseded start cannot resurrect the stopped workflow.
        with session._lifecycle_lock:
            if not server.run_command_current():
                return {"ok": True, "running": False, "superseded": True}
            root = session._root_key(workflow_root or session.project.root)
            previous = session.runners.get(root)
            stop_intent = server.take_run_stop_intent()
            if previous is not None and (
                stop_intent or (isinstance(previous.engine, FlowEngine) and previous.engine._stop_requested.is_set())
            ):
                # A newer start may supersede stop after its cancellation signal.
                # Retire that exact cancelled generation before starting afresh.
                session.stop_run(workflow_root)
            session.start_run(from_step_id=from_step, workflow_root=workflow_root)
        return {"ok": True, "running": True, **({"stepId": from_step} if from_step else {})}

    @server.method(METHOD_RUN_RESUME)
    def _run_resume(params: dict[str, Any]) -> dict[str, Any]:
        """断点暂停后继续跑。"""
        session = manager.get(require_str(params, "deviceId"))
        session.engine.resume()
        session.emit("run.resumed", {"deviceId": session.device_id})
        return {"ok": True, "paused": session.engine.paused}

    @server.method(METHOD_RUN_STEP)
    def _run_step(params: dict[str, Any]) -> dict[str, Any]:
        """单步：执行完当前这一步，进入下一步之前再暂停。"""
        session = manager.get(require_str(params, "deviceId"))
        session.engine.step()
        session.emit("run.resumed", {"deviceId": session.device_id})
        return {"ok": True, "paused": session.engine.paused}

    @server.method(METHOD_BREAKPOINT)
    def _breakpoint(params: dict[str, Any]) -> dict[str, Any]:
        """给一条边设/清断点（调试用：走到这里暂停）。"""
        session = manager.get(require_str(params, "deviceId"))
        edge_id = require_str(params, "edgeId")
        enabled = bool(params.get("enabled", True))
        if enabled:
            session.engine.breakpoints.add(edge_id)
        else:
            session.engine.breakpoints.discard(edge_id)
        return {"edgeId": edge_id, "enabled": enabled, "breakpoints": sorted(session.engine.breakpoints)}

    @server.method(METHOD_RUN_STOP)
    def _run_stop(params: dict[str, Any]) -> dict[str, Any]:
        session = manager.get(require_str(params, "deviceId"))
        workflow_root = optional_str(params, "workflowRoot")
        root = session._root_key(workflow_root or session.project.root)
        # Snapshot identities before checking the command generation: an old stop
        # must never look up and cancel a new runner after its final token check.
        targets = [session.runners.get(key) for key in [root, *session._subflow_descendants(root)]]
        if not server.run_command_current():
            return {"ok": True, "running": session.running, "superseded": True}
        for runner in targets:
            if runner is not None and isinstance(runner.engine, FlowEngine):
                runner.engine.request_stop()
        with session._lifecycle_lock:
            if not server.run_command_current():
                return {"ok": True, "running": session.running, "superseded": True}
            session.stop_run(workflow_root)
        return {"ok": True, "running": session.running}

    @server.method(METHOD_TIMELINE)
    def _timeline(params: dict[str, Any]) -> dict[str, Any]:
        session = manager.get(require_str(params, "deviceId"))
        return session.timeline(int(params.get("limit", 60)))

    @server.method(METHOD_RUN_EVIDENCE)
    def _run_evidence(params: dict[str, Any]) -> dict[str, Any]:
        """最近一次运行的证据：目录 + 每一步的截图文件名（图另取 `evidence.image`）。"""
        session = manager.get(require_str(params, "deviceId"))
        bundle = session.evidence_bundle(optional_str(params, "workflowRoot"))
        return {"evidence": bundle}

    @server.method(METHOD_EVIDENCE_IMAGE)
    def _evidence_image(params: dict[str, Any]) -> dict[str, Any]:
        """按文件名取一张证据截图（base64 JPEG）。"""
        session = manager.get(require_str(params, "deviceId"))
        name = require_str(params, "name")
        data = session.evidence_image(name, optional_str(params, "workflowRoot"))
        if data is None:
            raise RuntimeError(f"找不到这张证据截图: {name}")
        return {"name": name, "jpeg": base64.b64encode(data).decode("ascii")}
