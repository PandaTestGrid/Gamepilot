"""图编辑域 RPC：`graph.*`、`node.*`/`edge.*` 相关 handler、`variable.set`、`recognizer.remove/rename`。

设计：`deviceId` 有值就改那台设备会话里的图，没有就改项目里的 `graph.json`
（`_graph_device`）；项目级修改统一走 `SessionManager.mutate_project_graph`
（加锁 → 读 → 改 → 落盘 → 广播热重载）。

`recognizer.rename` 会改图里的引用（节点进入条件 / 边条件 / 动作目标 / `$score`），
所以归图编辑域；它与识别器域共用 `recognizer_edit_lock`（见 `rpc/recognizers.py`），
保证「改名 / 改 spec」不会并发改同一张图（行为与拆分前的一把锁一致）。

本模块对 `SessionManager` / `RpcServer` 只在 `TYPE_CHECKING` 下 import 注解，
运行期靠 `register(server, manager)` 的闭包参数，避免 rpc 包内循环 import。
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from ..core.graph import Graph
from ..protocol import (
    METHOD_GRAPH_EDGE_ADD,
    METHOD_GRAPH_GET,
    METHOD_GRAPH_NODE_ADD,
    METHOD_GRAPH_NODE_REMOVE,
    METHOD_GRAPH_NODE_UPDATE,
    METHOD_GRAPH_SAVE,
    METHOD_RECOGNIZER_REMOVE,
    METHOD_RECOGNIZER_RENAME,
    METHOD_VARIABLE_SET,
)
from ..session import (
    graph_edge_add,
    graph_node_add,
    graph_node_remove,
    graph_node_update,
    graph_remove_recognizer,
    graph_rename_recognizer,
)
from .params import require_str
from .recognizers import recognizer_edit_lock

if TYPE_CHECKING:  # 避免循环导入
    from .session import SessionManager
    from .stdio import RpcServer

__all__ = ["register"]


def register(server: RpcServer, manager: SessionManager) -> None:
    """注册图编辑域 handler（显式接收 manager，不做隐式全局）。"""

    # ---- 图编辑（legacy nodes/edges）：`flow.steps` 非空时会拒绝，见 session.reject_legacy_graph_edit ----

    def _graph_device(params: dict[str, Any]) -> str:
        """`deviceId`：有就用那台设备会话的图，没有就改项目里的 `graph.json`。"""
        device_id = params.get("deviceId")
        return device_id if isinstance(device_id, str) and device_id else ""

    @server.method(METHOD_GRAPH_NODE_ADD)
    def _node_add(params: dict[str, Any]) -> dict[str, Any]:
        enter = params.get("enter")
        args = (
            str(params["nodeId"]) if params.get("nodeId") else None,
            str(params["name"]) if params.get("name") else None,
            [str(item) for item in enter] if isinstance(enter, list) else None,
        )
        device_id = _graph_device(params)
        if device_id:
            return manager.get(device_id).graph_node_add(*args)
        return manager.mutate_project_graph(lambda graph: graph_node_add(graph, *args))

    @server.method(METHOD_GRAPH_NODE_UPDATE)
    def _node_update(params: dict[str, Any]) -> dict[str, Any]:
        patch = params.get("patch")
        if not isinstance(patch, dict):
            raise ValueError("缺少 patch 参数")
        node_id = require_str(params, "nodeId")
        device_id = _graph_device(params)
        if device_id:
            return manager.get(device_id).graph_node_update(node_id, patch)
        return manager.mutate_project_graph(lambda graph: graph_node_update(graph, node_id, patch))

    @server.method(METHOD_GRAPH_NODE_REMOVE)
    def _node_remove(params: dict[str, Any]) -> dict[str, Any]:
        node_id = require_str(params, "nodeId")
        device_id = _graph_device(params)
        if device_id:
            return manager.get(device_id).graph_node_remove(node_id)
        return manager.mutate_project_graph(lambda graph: graph_node_remove(graph, node_id))

    @server.method(METHOD_GRAPH_EDGE_ADD)
    def _edge_add(params: dict[str, Any]) -> dict[str, Any]:
        action = params.get("action")
        args: dict[str, Any] = {
            "src": str(params["from"]) if params.get("from") else None,
            "dst": str(params["to"]) if params.get("to") else None,
            "when": str(params["when"]) if params.get("when") else None,
            "action": action if isinstance(action, dict) else None,
            "condition": params.get("condition") if isinstance(params.get("condition"), dict) else None,
        }
        device_id = _graph_device(params)
        if device_id:
            return manager.get(device_id).graph_edge_add(**args)
        return manager.mutate_project_graph(lambda graph: graph_edge_add(graph, **args))

    @server.method(METHOD_VARIABLE_SET)
    def _variable_set(params: dict[str, Any]) -> dict[str, Any]:
        """改运行期变量值（黑板面板上直接试参数用；不写回工作流）。"""
        session = manager.get(require_str(params, "deviceId"))
        name = require_str(params, "name")
        value = params.get("value")
        with session.lock:
            session.engine.variables.set(name, value if isinstance(value, (int, float, str, bool)) else str(value))
            return {"name": name, "value": session.engine.variables.get(name)}

    @server.method(METHOD_RECOGNIZER_REMOVE)
    def _recognizer_remove(params: dict[str, Any]) -> dict[str, Any]:
        label = require_str(params, "label")
        device_id = params.get("deviceId")
        if isinstance(device_id, str) and device_id and device_id in manager.sessions:
            result: dict[str, Any] = manager.get(device_id).remove_recognizer(label)
            return result
        project = manager._require_project()
        return manager.mutate_project_graph(
            lambda graph: graph_remove_recognizer(graph, label, project_root=project.root)
        )

    @server.method(METHOD_RECOGNIZER_RENAME)
    def _recognizer_rename(params: dict[str, Any]) -> dict[str, Any]:
        with recognizer_edit_lock:
            return _rename_recognizer(params)

    def _rename_recognizer(params: dict[str, Any]) -> dict[str, Any]:
        """识别器改名：`{deviceId, label, to}` → `{from, to, refs, graph}`。

        引用会一起改（节点进入条件 / 边条件 / 动作目标 / 动作里的 $score），
        所以改名不像删除那样需要考虑"被引用"。
        """
        old = require_str(params, "label")
        to = require_str(params, "to")
        device_id = params.get("deviceId")
        if isinstance(device_id, str) and device_id and device_id in manager.sessions:
            selected = manager.get(device_id)
            result: dict[str, Any] = selected.rename_recognizer(old, to)
            updated = Graph.from_dict(result["graph"], selected.project.root, path=selected.project.graph_path)
            from ..sessions.yolo import sync_recognizer_update

            for current in list(manager.sessions.values()):
                sync_recognizer_update(current, updated, old, result["to"])
            return result
        return manager.mutate_project_graph(lambda graph: graph_rename_recognizer(graph, old, to))

    @server.method(METHOD_GRAPH_GET)
    def _graph_get(params: dict[str, Any]) -> dict[str, Any]:
        """读当前脚本的图。

        `deviceId` **可选**：传了 = 那台设备会话里的那份（带它的运行态），
        不传 = 直接读项目里的 `graph.json` —— 没连设备也能看脚本（状态图属于项目，不属于设备）。

        **还没选脚本时给一张空图**（一等状态，不是错误）：界面刚起来还没选工作流是常态，
        这里报错只会在日志里刷红字，画布那边什么也拿不到。
        """
        device_id = params.get("deviceId")
        if isinstance(device_id, str) and device_id:
            return manager.get(device_id).graph.to_dict()
        if not manager.project.root:
            return Graph.empty("", path="").to_dict()
        return manager.project_graph().to_dict()

    @server.method(METHOD_GRAPH_SAVE)
    def _graph_save(params: dict[str, Any]) -> dict[str, Any]:
        payload = params.get("graph")
        if not isinstance(payload, dict):
            raise ValueError("缺少 graph 参数")
        device_id = params.get("deviceId")
        if isinstance(device_id, str) and device_id:
            return manager.get(device_id).save_graph(payload)
        # 项目级：落盘 + 让所有已连接会话热重载（连着的设备立刻拿到新脚本）
        return manager.save_project_graph(payload)
