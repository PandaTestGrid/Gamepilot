"""会话管理 + RPC handler 聚合入口。

`SessionManager` 持有所有会话（每台设备一个）、当前工作区/工作流，并负责图读写广播；
各域 handler 已拆分到 `rpc/` 下的 `params` / `device_factory` / `recording` / `run` /
`inference` / `graph` / `recognizers` / `training`，由本模块的 `register(server)` 依次调用
`<domain>.register(server, manager)`（CONVENTIONS §11.3：实现放分域模块，勿堆 session.py）。

通知（`engine.frame` / `engine.event`）由 Session 的截图线程直接推给前端。
"""

from __future__ import annotations

import base64
import contextlib
import logging
import os
import threading
import time
from typing import TYPE_CHECKING, Any

import cv2

from .. import workflow_files, workspace
from ..core.flow.flow_engine import FlowEngine
from ..core.graph import GRAPH_WRITE_LOCK, Graph
from ..core.image_codec import read_image_file
from ..devices.adb_server import ADB_SERVER_LOCK
from ..devices.base import Controller, controller_for_scheme
from ..project import Project, resolve_project
from ..protocol import (
    NOTIFY_DEVICE_CONNECTED,
    NOTIFY_DEVICE_CONNECTING,
    NOTIFY_DEVICE_DISCONNECTED,
    NOTIFY_DEVICE_FAILED,
    NOTIFY_PROJECT_CHANGED,
)
from ..session import (
    DeviceSession,
    describe_graph_error,
)
from ..session import (
    _load_graph as load_session_graph,
)
from . import (
    action_model,
    adb,
    agent,
    ai,
    android_apk,
    android_app,
    android_virtual_display,
    annotation_projects,
    assist,
    automation_history,
    classifiers,
    dataset,
    depth,
    device_factory,
    extensions,
    graph,
    inference,
    jev,
    live_video,
    model_components,
    nav,
    policy,
    realtime_input,
    recognizers,
    recording,
    run,
    training,
    wireless,
)
from .dataset_media import DatasetMediaSession, resolve_recording_session
from .device_factory import device_id_for, parse_device_uri

if TYPE_CHECKING:  # 避免循环导入
    from .stdio import RpcServer

logger = logging.getLogger("gamepilot.rpc.session")


def _create_controller(
    scheme: str,
    device_id: str,
    options: dict[str, Any],
    *,
    sessions: dict[str, DeviceSession] | None = None,
) -> Controller:
    """建控制器：实现在 `device_factory.create_controller`（含 iOS 第二条会话换子进程）。

    这里保留同名薄包装是**刻意的**：`tests/test_connect_first_frame.py` 会
    monkeypatch `rpc.session._create_controller`，`tests/test_ios_worker.py` 会
    monkeypatch `rpc.session.controller_for_scheme`。把解析函数显式传进去，
    两个历史入口都继续生效，行为与拆分前一致。
    """
    return device_factory.create_controller(controller_for_scheme, scheme, device_id, options, sessions=sessions)


class SessionManager:
    def __init__(self, emit: Any) -> None:
        self.emit = emit
        # 工作区列表 + 当前工作区（持久化在 config.json；GAMEPILOT_WORKSPACE_DIR 时只在进程内）
        self.workspaces = workspace.Workspaces()
        # "没有当前工作流"是一等状态（契约 §2.4）：不伪造路径，也不偷偷建目录
        self.project = Project()
        self.sessions: dict[str, DeviceSession] = {}
        self.media_sessions: dict[str, DatasetMediaSession] = {}
        self._media_lock = threading.RLock()
        # 每台设备一把连接锁：并发/重试的 connect 只会有一次真正建会话，
        # 否则前端一个重试循环能叠加出几十个 scrcpy 会话
        self._connect_locks: dict[str, threading.Lock] = {}
        self._locks_guard = threading.Lock()
        self._restore()

    def _restore(self) -> None:
        """启动恢复：`GAMEPILOT_PROJECT_DIR`（逃生口）优先，否则当前工作区里第一个工作流。

        **启动不建任何东西**（不建工作流、也不建目录）：没有就保持"什么都没选"（一等状态）。
        这里不发通知 —— 服务还没 serve，前端此时还没订阅。
        """
        override = os.environ.get("GAMEPILOT_PROJECT_DIR")
        if override:
            self.project = resolve_project()  # 逃生口：只对显式指定的目录 ensure()
            return
        try:
            first = workspace.first_workflow()
        except Exception as error:
            # 列工作流本身出问题（权限、盘掉了、路径非法…）也不能让引擎起不来：
            # 退回"什么都没选"这一等状态，用户自己去右栏挑。
            logger.error("恢复工作区失败，保持「什么都没选」: %s", error)
            self.project = Project()
            return
        self.project = Project(root=first).ensure() if first else Project()

    def project_info(self) -> dict[str, Any]:
        """当前工作流的内容概览（界面顶栏显示、切换后回显）。

        没有当前工作流时是空串 + 全 0（一等状态），**绝不伪造磁盘上不存在的路径**。
        `type` 来自清单 `workflow.json`，界面据此直接打开对应编辑器；不要按文件名/内容猜。
        """
        project = self.project
        if not project.root:
            return {
                "root": "",
                "graphPath": "",
                "nodes": 0,
                "edges": 0,
                "recognizers": 0,
                "templates": 0,
                "type": "",
            }
        graph = load_session_graph(project)
        templates = (
            sorted(name for name in os.listdir(project.templates_dir)) if os.path.isdir(project.templates_dir) else []
        )
        try:
            workflow_type = workflow_files.read_type(project.root)
        except (OSError, ValueError) as error:
            # 清单坏了也要能回概览：类型未知交给界面按旧逻辑兜底，不让 project.get 整体失败。
            logger.warning("读取工作流类型失败（%s）: %s", project.root, error)
            workflow_type = ""
        return {
            "root": project.root,
            # 清单文件路径（workflow.json）：graphPath 是契约里的老字段名，语义现在是"工作流文件"
            "graphPath": project.workflow_path,
            "nodes": len(graph.nodes),
            "edges": len(graph.edges),
            "recognizers": len(graph.recognizers),
            "templates": len(templates),
            "type": workflow_type,
        }

    def _resolve_workflow(self, name: str) -> str:
        """工作流名 → 目录：先按名字找同一个工作区里的工作流，找不到就当成路径。"""
        if not self.project.root:
            return name
        candidate = os.path.join(os.path.dirname(self.project.root), name)
        if os.path.isdir(candidate):
            return candidate
        return name

    def _call_workflow(self, session: DeviceSession, name: str, caller_root: str | None = None) -> None:
        """「调用/运行子工作流」：后台跑目标链，**跑完回到调用方继续**。

        - `session.project` 始终是调用方这份图：画布、选中节点、模板列表不跳；
        - 目标 runner 用 `start_run(workflow_root=target)` 单开；
        - 如果调用方是 FlowEngine，把它挂起（`wait_for_subflow`）并登记父子关系，
          子链结束由 `_complete_run` 恢复父链；状态机调用则保持原有“调用后继续自己的边”；
        - caller_root 必须从**正在 tick 的 runner** 取，不能取 `project.root`：
          调用不跳画布后，嵌套调用 B→C 时 project 仍是 A。
        """
        caller = session._root_key(caller_root or session.project.root)
        target = self._resolve_workflow(name)
        target_key = session._root_key(target)
        if caller and caller == target_key:
            raise ValueError(f"不能调用当前正在运行的工作流「{name}」")
        with session._lifecycle_lock:
            if session._root_busy(target_key):
                raise ValueError(f"目标工作流「{name}」已经在运行，不能重复调用")
            parent = session.runners.get(caller)
            if parent is None or parent.cancelled or session._stop.is_set():
                raise ValueError("当前没有正在运行的工作流，不能调用子工作流")
            if session._ticking_engine is not None and parent.engine is not session._ticking_engine:
                raise ValueError("调用方已停止，不能启动子工作流")
            session.start_run(workflow_root=target)
            target_runner = session.runners.get(target_key)
            if target_runner is None or not isinstance(target_runner.engine, FlowEngine):
                if target_runner is not None:
                    session.stop_run(workflow_root=target_key)
                raise ValueError(f"工作流「{name}」没有步骤链，不能用「调用工作流」运行")
            if isinstance(parent.engine, FlowEngine):
                parent.engine.wait_for_subflow(target_key)
                with session.lock:
                    session.subflow_parent[target_key] = caller

    def _require_project(self) -> Project:
        if not self.project.root:
            raise ValueError("还没有选择脚本（工作流）")
        return self.project

    def project_graph(self) -> Graph:
        """当前脚本的图（真源 = 项目目录里的 graph.json）。"""
        project = self._require_project()
        try:
            return load_session_graph(project)
        except ValueError as error:
            # 读不回来时把"哪份文件、为什么"说清楚，界面直接就能显示出来，
            # 而不是只丢一句 invalid 让人猜
            raise ValueError(describe_graph_error(project, error)) from error

    def current_workflow_is_running(self) -> bool:
        """当前打开的这份工作流是否有设备在跑（改图会热重载，丢掉步骤指针）。"""
        root = self.project.root
        if not root:
            return False
        return any(session._root_busy(root) for session in list(self.sessions.values()))

    def reject_edit_if_running(self) -> None:
        if self.current_workflow_is_running():
            raise ValueError("运行中不能修改流程图，请先停止")

    def save_project_graph(self, payload: dict[str, Any]) -> dict[str, Any]:
        self.reject_edit_if_running()
        project = self._require_project()
        with GRAPH_WRITE_LOCK:
            # 现有工作流读不回来时**拒绝覆盖**：界面此时看到的是空画布，
            # 直接存会把那份打不开的图换成空的 —— 坏数据也是用户的数据，
            # 宁可让他先备份/删除，也不要悄悄替他"清空"。
            if workflow_files.has_workflow(project.root):
                try:
                    # 只做「能否读回」的校验：读失败要在覆盖前拦住，结果本身不参与后续逻辑
                    load_session_graph(project)
                except ValueError as error:
                    raise ValueError(
                        f"{describe_graph_error(project, error)}；"
                        "请先备份或删除这个工作流，或手动修好 workflow.json / graph.json 再编辑"
                    ) from error
            graph = Graph.from_dict(payload, base_dir=project.root, path=project.graph_path)
            graph.save()
        self.reload_graphs()
        return graph.to_dict()

    def mutate_project_graph(self, mutate: Any) -> dict[str, Any]:
        """改一下项目里的图并落盘，然后让所有会话热重载。"""
        self.reject_edit_if_running()
        graph = self.project_graph()
        result = mutate(graph)
        graph.save()
        self.reload_graphs()
        return dict(result)

    def reload_graphs(self) -> None:
        """让所有已连接设备重新读盘上的脚本（保留它们各自的当前节点与运行态）。"""
        for session in list(self.sessions.values()):
            session.reload_graph()

    def _set_project(self, project: Project) -> None:
        """真正切当前工作流：更新所有会话 + 广播 `project.changed`。

        正在跑的那份工作流执行器会保留（见 `DeviceSession.reload_graph`），
        切 Tab / 工作区只换界面当前这份图，不会把其它脚本停掉。
        """
        self.project = project
        logger.info("切换当前工作流: %s", project.root or "(无)")
        for session in list(self.sessions.values()):
            session.project = project
            try:
                session.reload_graph()
            except Exception as error:
                # reload_graph 自己已经吞了"读图失败"；这里是兜底 ——
                # 一台设备出意外不该让"切工作流"整体失败。
                logger.error("会话 %s 热重载失败: %s", session.device_id, error)
        self.emit(NOTIFY_PROJECT_CHANGED, self.project_info())

    def use_project(self, target: str, *, create: bool = True) -> None:
        """切换当前工作流目录：`create=False` 时要求工作流已存在（防止残留路径把已删目录建回来）。"""
        path = os.path.abspath(os.path.expanduser(target))
        if not create and not workflow_files.has_workflow(path):
            raise ValueError(f"工作流目录不存在: {path}")
        self._set_project(Project(root=path).ensure())

    def switch_workspace(self, root: str | None) -> None:
        """切到某个工作区：当前工作流 = 它里面第一个工作流；没有就清空（不建任何东西）。"""
        first = workspace.first_workflow(root) if root else None
        self._set_project(Project(root=first).ensure() if first else Project())

    def reselect_workflow(self) -> None:
        """树变了以后重新选当前工作流：当前工作区里第一个，一个都没有就清空。"""
        self.switch_workspace(self.workspaces.active)

    def template_image(
        self,
        label: str,
        *,
        grayscale: bool = False,
        workflow_root: str | None = None,
    ) -> dict[str, Any]:
        """取模板截图（PNG，base64）。黑白模式返回灰度图，方便界面直接看匹配用的样子。"""
        root = os.path.abspath(os.path.expanduser(workflow_root)) if workflow_root else self.project.root
        if not root:
            raise ValueError("还没有选择工作流")
        project = self.project if os.path.abspath(self.project.root or "") == root else Project(root=root)
        graph = load_session_graph(project) if workflow_files.has_workflow(root) else None
        spec = graph.specs.get(label) if graph is not None else None
        if spec is None:
            raise ValueError(f"没有这个识别器: {label}")
        template = spec.get("template")
        if not isinstance(template, str):
            # 颜色识别器没有模板图，返回它的目标色
            return {"label": label, "mode": str(spec.get("mode", spec.get("type", "color"))), "png": "", "colors": spec}
        path = template if os.path.isabs(template) else os.path.join(root, template)
        image = read_image_file(path, cv2.IMREAD_GRAYSCALE if grayscale else cv2.IMREAD_COLOR)
        if image is None:
            raise FileNotFoundError(f"模板文件不存在: {path}")
        ok, buffer = cv2.imencode(".png", image)
        if not ok:
            raise RuntimeError("模板编码失败")
        height, width = image.shape[:2]
        return {
            "label": label,
            "mode": "template",
            "width": int(width),
            "height": int(height),
            "png": base64.b64encode(buffer.tobytes()).decode("ascii"),
            "spec": {key: value for key, value in spec.items() if key != "template"},
        }

    def connect(self, uri: str) -> DeviceSession:
        scheme, options = parse_device_uri(uri)
        device_id = device_id_for(scheme, options)
        with self._locks_guard:
            lock = self._connect_locks.setdefault(device_id, threading.Lock())
        # Acquire lifecycle lock before the per-device lock: restart holds it while
        # disconnecting, and must not miss a connect which is still creating a session.
        guard = ADB_SERVER_LOCK if scheme == "android" else contextlib.nullcontext()
        with guard, lock:
            return self._connect_locked(device_id, uri, scheme, options)

    def _connect_locked(self, device_id: str, uri: str, scheme: str, options: dict[str, Any]) -> DeviceSession:
        existing = self.sessions.get(device_id)
        if existing is not None and existing.started:
            # URI 里有输入参数（`post=global|sync|message`、`cursor=1`）：同一个窗口换了
            # 输入方式再连，必须重建会话；直接复用会让用户以为"切了后台但没生效"。
            same_link = not existing.source_uri or existing.source_uri == uri
            if existing.capture_error is None and same_link:
                return existing
            # 点击「重试」/切换输入方式：都必须真正重建，不能返回旧对象。
            self.disconnect(device_id)

        self.emit(NOTIFY_DEVICE_CONNECTING, {"deviceId": device_id, "uri": uri, "phase": "adb 连接中…"})
        controller = _create_controller(scheme, device_id, options, sessions=self.sessions)
        try:
            controller.connect()
            self.emit(NOTIFY_DEVICE_CONNECTING, {"deviceId": device_id, "uri": uri, "phase": "读取分辨率…"})
            resolution = list(controller.resolution)
        except Exception as exc:
            with contextlib.suppress(Exception):
                controller.close()
            self.emit(NOTIFY_DEVICE_FAILED, {"deviceId": device_id, "uri": uri, "error": str(exc)})
            raise

        # 抓图很快的设备（Windows WGC 约 3ms/帧）自带更高的循环帧率；其它设备用默认 8fps。
        preferred_fps = float(getattr(controller, "preferred_fps", 0.0) or 0.0)
        session = DeviceSession(
            device_id,
            controller,
            self.project,
            self.emit,
            fps=preferred_fps if preferred_fps > 0 else 8.0,
        )
        session.source_uri = uri
        # 「运行子工作流」（图上的 call 动作）：后台启动目标工作流，不切当前画布；
        # caller_root 用正在 tick 的 runner（嵌套调用时不能拿 project.root）
        session.on_call_script = lambda name: self._call_workflow(
            session, name, session._ticking_root or session.project.root
        )
        try:
            session.start()
            # 等真实首帧；已绑定但最小化的窗口允许以「画面暂停」连上。
            deadline = time.monotonic() + 20.0
            while (
                session.last_frame is None
                and not session.capture_paused
                and session.capture_error is None
                and time.monotonic() < deadline
            ):
                time.sleep(0.05)
            if session.last_frame is None and not session.capture_paused:
                raise RuntimeError(
                    session.capture_error or "该窗口暂时没有画面；请确认 MuMu 标签页仍在，然后刷新后重试"
                )
        except Exception as exc:
            session.stop()
            self.emit(NOTIFY_DEVICE_FAILED, {"deviceId": device_id, "uri": uri, "error": str(exc)})
            raise
        self.sessions[device_id] = session
        self.emit(
            NOTIFY_DEVICE_CONNECTED,
            {
                "deviceId": device_id,
                "uri": uri,
                "resolution": resolution,
                "channel": getattr(controller, "channel", "unknown"),
                "capabilities": {
                    "multiTouch": getattr(controller, "max_touch_points", 0) > 1,
                    "maxTouchPoints": getattr(controller, "max_touch_points", 0),
                },
                "linkNote": getattr(controller, "link_note", ""),
                **({"capturePaused": True} if session.capture_paused else {}),
                "kind": getattr(controller, "kind", None),
                # 人类可读的名字（iOS 的"wisdom (iOS 26.6.2)"、macOS 的窗口标题），
                # 界面用它显示设备条目，而不是显示 ios:00008120-…
                "name": controller.display_name,
                "graph": session.graph.to_dict(),
            },
        )
        return session

    def disconnect(self, device_id: str) -> None:
        session = self.sessions.pop(device_id, None)
        if session is None:
            return
        session.stop()
        self.emit(NOTIFY_DEVICE_DISCONNECTED, {"deviceId": device_id})

    def get(self, device_id: str) -> DeviceSession:
        session = self.sessions.get(device_id)
        if session is None:
            raise ValueError(f"设备未连接: {device_id}")
        return session

    def create_media_session(self) -> DatasetMediaSession:
        session = DatasetMediaSession()
        with self._media_lock:
            self.media_sessions[session.media_session_id] = session
        return session

    def get_media_session(self, media_session_id: str) -> DatasetMediaSession:
        with self._media_lock:
            session = self.media_sessions.get(media_session_id)
        if session is None:
            raise ValueError(f"数据集媒体会话不存在: {media_session_id}")
        return session

    def close_media_session(self, media_session_id: str) -> None:
        with self._media_lock:
            session = self.media_sessions.pop(media_session_id, None)
        if session is not None:
            session.close()

    def resolve_recording_session(
        self,
        device_id: str,
        recording_id: str | None = None,
    ) -> DeviceSession | DatasetMediaSession:
        return resolve_recording_session(self, device_id, recording_id)

    def stop_all(self) -> None:
        from ..core.yolo.yolo import YOLO_ASSIST_POOL

        try:
            for device_id in list(self.sessions):
                self.disconnect(device_id)
        finally:
            try:
                for media_session_id in list(self.media_sessions):
                    self.close_media_session(media_session_id)
            finally:
                try:
                    YOLO_ASSIST_POOL.shutdown()
                finally:
                    _close_ios_tunnels()
                    from ..core.extensions import EXTENSIONS
                    from ..core.model_components import MODEL_COMPONENTS

                    try:
                        EXTENSIONS.shutdown()
                    finally:
                        MODEL_COMPONENTS.shutdown()


def _close_ios_tunnels() -> None:
    """引擎退出时把还握在手里的 iPhone 隧道干净关掉，别让手机一直占着开发隧道。"""
    try:
        from ..devices import ios

        ios.shutdown_tunnels()
    except Exception:
        logger.warning("退出时关闭 iOS 隧道失败", exc_info=True)


def register(server: RpcServer) -> SessionManager:
    manager = SessionManager(server.notify)
    # 各域 handler 在自己的模块里注册（CONVENTIONS §11.3）；这里只做聚合。
    device_factory.register(server, manager)
    android_virtual_display.register(server, manager)
    android_apk.register(server, manager)
    android_app.register(server, manager)
    adb.register(server, manager)
    wireless.register(server)
    realtime_input.register(server, manager)
    from . import mapping
    mapping.register(server, manager)
    recording.register(server, manager)
    dataset.register(server)
    annotation_projects.register(server, manager)
    run.register(server, manager)
    ai.register(server, manager)
    live_video.register(server, manager)
    automation_history.register(server, manager)
    action_model.register(server, manager)
    agent.register(server, manager)
    inference.register(server, manager)
    model_components.register(server)
    from ..core.extensions.deviceinput import DeviceInputService
    from ..core.extensions.newvision import VisionService

    extensions.register(server, manager, VisionService(manager), DeviceInputService(manager))
    assist.register(server, manager)
    depth.register(server, manager)
    from . import nav_route_preview, segmentation
    segmentation.register(server, manager)
    nav_route_preview.register(server, manager)
    nav.register(server, manager)
    graph.register(server, manager)
    policy.register(server, manager)
    jev.register(server, manager)
    recognizers.register(server, manager)
    training.register(server, manager)
    classifiers.register(server)

    return manager


__all__ = ["SessionManager", "device_id_for", "parse_device_uri", "register"]
