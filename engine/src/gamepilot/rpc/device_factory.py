"""设备与会话生命周期 RPC：URI 解析/会话 id/控制器工厂 + connect/touch/stream 等 handler。

`device.*` / `action.run` / `window.list` / `mac.windows` / `template.image` 都只做
「参数校验 → 转 `SessionManager` / `DeviceSession`」，不属于 `SessionManager` 的
会话/项目管理职责，因此从 `session.py` 拆到这里（CONVENTIONS §11.3）。

本模块对 `SessionManager` / `RpcServer` 只在 `TYPE_CHECKING` 下 import 注解，
运行期靠 `register(server, manager)` 传入的闭包参数，避免 rpc 包内循环 import。
"""

from __future__ import annotations

import re
import sys
from collections.abc import Callable
from typing import TYPE_CHECKING, Any
from urllib.parse import parse_qs, urlparse

from ..devices.base import Controller
from ..devices.ios import KIND_IOS
from ..protocol import (
    METHOD_ACTION_RUN,
    METHOD_DEVICE_CONNECT,
    METHOD_DEVICE_CONTROL_ACQUIRE,
    METHOD_DEVICE_CONTROL_CANCEL,
    METHOD_DEVICE_CONTROL_RELEASE,
    METHOD_DEVICE_DISCONNECT,
    METHOD_DEVICE_HELD_KEYS,
    METHOD_DEVICE_KEY,
    METHOD_DEVICE_KEYBOARD,
    METHOD_DEVICE_POINT,
    METHOD_DEVICE_POINTER_END,
    METHOD_DEVICE_SCROLL,
    METHOD_DEVICE_STATUS,
    METHOD_DEVICE_STREAM,
    METHOD_DEVICE_SWIPE,
    METHOD_DEVICE_TAP,
    METHOD_DEVICE_TEXT,
    METHOD_DEVICE_TOUCH,
    METHOD_DEVICE_UI_SNAPSHOT,
    METHOD_MAC_WINDOWS,
    METHOD_RUN_STATUS,
    METHOD_TEMPLATE_IMAGE,
    METHOD_WINDOW_LIST,
    METHOD_WINDOW_PICK,
)
from .params import coerce, require_float, require_str

if TYPE_CHECKING:  # 避免循环导入
    from ..session import DeviceSession
    from .session import SessionManager
    from .stdio import RpcServer

_SCHEME_RE = re.compile(r"^[a-z][a-z0-9+.-]*$")

__all__ = ["create_controller", "device_id_for", "parse_device_uri", "register"]


def device_id_for(scheme: str, options: dict[str, Any]) -> str:
    """会话 id：`<类型>:<唯一键>`。

    坑：原来只认 URI 里的 `serial`，而 iOS 用 `udid`、macOS 窗口用 `window`
    → 全落到 `ios:default` / `mac:default`，**两台 iPhone（或两个 Mac 窗口）会互相顶掉**。
    这里按设备类型取各自的唯一键。
    """
    kind = scheme.lower()
    if kind == "android" and options.get("virtual"):
        return f"android:{options.get('serial', '')}:virtual:{options['virtual']}"
    for key in ("serial", "udid", "window", "hwnd", "pid", "app"):
        value = options.get(key)
        if value:
            # 逻辑 display id 会随 MuMu 标签页重排；优先用物理 id 作稳定会话键。
            display = options.get("display")
            physical = options.get("physical") if kind == "android" else None
            screen = physical if physical not in (None, "", 0, "0") else display
            suffix = f":{screen}" if screen not in (None, "", 0, "0") else ""
            return f"{kind}:{value}{suffix}"
    return f"{kind}:default"


def create_controller(
    resolve: Callable[[str], type[Controller] | None],
    scheme: str,
    device_id: str,
    options: dict[str, Any],
    *,
    sessions: dict[str, DeviceSession] | None = None,
) -> Controller:
    """按 scheme 建控制器（iOS 第二条会话换子进程）。

    `resolve` 由调用方（`rpc/session.py::_create_controller`）传入，而不是在这里
    import `controller_for_scheme`：测试通过 monkeypatch `rpc.session.controller_for_scheme`
    注入假实现，显式传参让那个历史入口继续生效（行为与拆分前一致）。
    """
    cls = resolve(scheme)
    if cls is None:
        raise ValueError(f"暂不支持该设备类型: {scheme}（当前支持 Android / iOS / macOS 窗口 / Windows 窗口）")
    if _ios_slot_taken(device_id, sessions):
        # 引擎进程只能有一条用户态隧道（见 devices/ios.py）：第二台起换成子进程
        from ..devices.ios_worker import IosWorkerController

        cls = IosWorkerController
    return cls(device_id=device_id, **options)


def _ios_slot_taken(device_id: str, sessions: dict[str, DeviceSession] | None) -> bool:
    """进程内那条 iOS 隧道已经被别的 iPhone 占了？（只有 iOS 有这个限制）"""
    if sessions is None or not device_id.startswith(f"{KIND_IOS}:"):
        return False
    return any(
        key != device_id and key.startswith(f"{KIND_IOS}:") and session.started for key, session in sessions.items()
    )


def parse_device_uri(uri: str) -> tuple[str, dict[str, Any]]:
    """解析设备 URI。scheme 取自 scheme/netloc/path；serial 等标识参数保持字符串。"""
    parsed = urlparse(uri)
    raw = parsed.scheme or parsed.netloc or parsed.path.strip("/")
    scheme = raw.lower()
    # 校验成标准的 URI scheme，避免 `://` 这类垃圾输入被当成设备类型往下传
    if not _SCHEME_RE.match(scheme):
        raise ValueError(f"无法解析设备 URI: {uri!r}")
    query = {key: values[-1] for key, values in parse_qs(parsed.query).items()}
    options = {key: coerce(value) for key, value in query.items()}
    # 标识类参数必须保持**原始字符串**，不能经过 `coerce`：`0012` 会变成 12、`123456e789` 会被当成浮点，
    # 之后按 serial / udid 匹配设备就会找不到，或者匹配到别的设备。
    for key in ("serial", "udid", "virtual", "new_display", "start_app"):
        if key in query:
            options[key] = query[key]
    # 窗口句柄统一成十进制字符串：界面列表给的是十进制，手输允许 `0x1A2B`。
    # 不归一化的话同一个窗口会出 `windows:6700` 与 `windows:0x1a2b` 两个会话（互相顶不掉）。
    if "hwnd" in query:
        raw_handle = query["hwnd"].strip()
        try:
            options["hwnd"] = str(int(raw_handle, 0))
        except ValueError:
            options["hwnd"] = raw_handle
    return scheme, options


def register(server: RpcServer, manager: SessionManager) -> None:
    """注册设备/会话生命周期 handler（显式接收 manager，不做隐式全局）。"""

    @server.method(METHOD_TEMPLATE_IMAGE)
    def _template_image(params: dict[str, Any]) -> dict[str, Any]:
        """取识别器用的模板截图（界面里显示"我录的是什么"）。"""
        label = require_str(params, "label")
        grayscale = bool(params.get("grayscale", False))
        workflow_root = params.get("workflowRoot")
        return manager.template_image(
            label,
            grayscale=grayscale,
            workflow_root=workflow_root if isinstance(workflow_root, str) and workflow_root else None,
        )

    @server.method(METHOD_MAC_WINDOWS)
    def _mac_windows(params: dict[str, Any]) -> dict[str, Any]:
        """列出 macOS 上可以当设备用的窗口（界面上的选择器用它，也可手输句柄）。"""
        from ..devices import macos

        if not macos.available():
            return {"platform": sys.platform, "allowed": False, "windows": []}
        return {
            "platform": sys.platform,
            "allowed": macos.screen_capture_allowed(),
            "windows": [item.to_dict() for item in macos.list_windows()],
        }

    @server.method(METHOD_WINDOW_LIST)
    def _window_list(params: dict[str, Any]) -> dict[str, Any]:
        """列出本机可以**绑定**的窗口（统一入口：Windows / macOS）。

        返回的每一项都自带 `uri`（`Windows:///?hwnd=…` / `Mac:///?window=…`）与 `deviceId`，
        界面点一下就能直接连接；`hwnd` / `handle` 同时给出来，手输句柄也行。
        """
        from ..devices import macos, windows

        include_own = bool(params.get("includeOwn", False))
        if sys.platform == "win32":
            return windows.window_list_payload(include_own=include_own)
        if sys.platform == "darwin":
            return macos.window_list_payload(include_own=include_own)
        return {
            "platform": sys.platform,
            "allowed": False,
            "note": "本机窗口自动化只在 Windows / macOS 上可用",
            "windows": [],
        }

    @server.method(METHOD_WINDOW_PICK)
    def _window_pick(params: dict[str, Any]) -> dict[str, Any]:
        """在屏幕上直接点一个窗口来绑定（Windows）。

        阻塞等待用户点鼠标左键（最多 `timeoutMs`，默认 15s），返回 `window.list`
        同结构的窗口信息；超时返回 `window: null`，界面提示重试。
        """
        from ..devices import windows

        if sys.platform != "win32":
            return {
                "platform": sys.platform,
                "allowed": False,
                "window": None,
                "note": "「在屏幕上选窗口」目前只支持 Windows",
            }
        timeout_ms = float(params.get("timeoutMs", 15000) or 15000)
        timeout = max(1.0, min(60.0, timeout_ms / 1000.0))
        window = windows.pick_window(timeout=timeout)
        return {
            "platform": "win32",
            "allowed": True,
            "window": window,
            "note": "已选取窗口" if window else "没有点到窗口（超时/点到了 GamePilot 自己），再试一次",
        }

    @server.method(METHOD_DEVICE_CONNECT)
    def _connect(params: dict[str, Any]) -> dict[str, Any]:
        uri = require_str(params, "uri")
        session = manager.connect(uri)
        return {
            "deviceId": session.device_id,
            "resolution": list(session.controller.resolution),
            "channel": getattr(session.controller, "channel", "unknown"),
            "capabilities": {
                "multiTouch": session.controller.max_touch_points > 1,
                "maxTouchPoints": session.controller.max_touch_points,
            },
            # 界面用它显示设备条目（iOS 显示"wisdom (iOS 26.6.2)"、macOS 显示窗口标题）
            "name": session.controller.display_name,
            "kind": getattr(session.controller, "kind", None),
            "linkNote": getattr(session.controller, "link_note", ""),
            **({"capturePaused": True} if session.capture_paused else {}),
            "graph": session.graph.to_dict(),
        }

    @server.method(METHOD_ACTION_RUN)
    def _action_run(params: dict[str, Any]) -> dict[str, Any]:
        """单独执行一个动作（界面上的"立即执行这一步"）。"""
        session = manager.get(require_str(params, "deviceId"))
        action = params.get("action")
        if not isinstance(action, dict):
            raise ValueError("缺少 action 参数（对象，含 type 等）")
        described = session.run_action(action)
        return {"ok": True, "described": described}

    @server.method(METHOD_DEVICE_DISCONNECT)
    def _disconnect(params: dict[str, Any]) -> dict[str, Any]:
        manager.disconnect(require_str(params, "deviceId"))
        return {"ok": True}

    @server.method(METHOD_DEVICE_STATUS)
    def _status(params: dict[str, Any]) -> dict[str, Any]:
        return manager.get(require_str(params, "deviceId")).status()

    @server.method(METHOD_RUN_STATUS)
    def _run_status(params: dict[str, Any]) -> dict[str, Any]:
        """Authoritative lightweight run state; never wait for execution/lifecycle I/O."""
        session = manager.get(require_str(params, "deviceId"))
        with session.lock:
            roots = [runner.root for runner in session.runners.values() if session._runner_busy(runner)]
            return {
                "deviceId": session.device_id,
                "workflowRoot": session._root_key(session.project.root),
                "runningWorkflowRoots": roots,
                "runRevision": session._run_revision,
                "running": bool(roots),
            }

    @server.method(METHOD_DEVICE_TOUCH)
    def _touch(params: dict[str, Any]) -> dict[str, Any]:
        """实时触控：phase=down/move/up，坐标归一化。画面栏拖动就是靠它。"""
        session = manager.get(require_str(params, "deviceId"))
        owner = params.get("owner")
        if owner is not None and not isinstance(owner, str):
            raise ValueError("owner 必须是字符串")
        session.touch(
            require_str(params, "phase"), require_float(params, "x"), require_float(params, "y"), owner
        )
        return {"ok": True}

    @server.method(METHOD_DEVICE_TAP)
    def _tap(params: dict[str, Any]) -> dict[str, Any]:
        session = manager.get(require_str(params, "deviceId"))
        owner = params.get("owner")
        if owner is not None and not isinstance(owner, str):
            raise ValueError("owner 必须是字符串")
        button = params.get("button", "left")
        if button not in ("left", "right"):
            raise ValueError("button 只能是 left 或 right")
        session.tap(require_float(params, "x"), require_float(params, "y"), owner, button)
        return {"ok": True}

    @server.method(METHOD_DEVICE_SWIPE)
    def _swipe(params: dict[str, Any]) -> dict[str, Any]:
        session = manager.get(require_str(params, "deviceId"))
        duration = params.get("durationMs", 300)
        if not isinstance(duration, (int, float)):
            raise ValueError("durationMs 必须是数字")
        owner = params.get("owner")
        if owner is not None and not isinstance(owner, str):
            raise ValueError("owner 必须是字符串")
        session.swipe(
            require_float(params, "x1"),
            require_float(params, "y1"),
            require_float(params, "x2"),
            require_float(params, "y2"),
            max(0.02, float(duration) / 1000.0),
            owner,
        )
        return {"ok": True}

    @server.method(METHOD_DEVICE_SCROLL)
    def _scroll(params: dict[str, Any]) -> dict[str, Any]:
        session = manager.get(require_str(params, "deviceId"))
        owner = params.get("owner")
        if owner is not None and not isinstance(owner, str):
            raise ValueError("owner 必须是字符串")
        delta_x = params.get("deltaX", 0)
        if not isinstance(delta_x, (int, float)) or isinstance(delta_x, bool):
            raise ValueError("deltaX 必须是数字")
        session.scroll(
            require_float(params, "x"),
            require_float(params, "y"),
            float(delta_x),
            require_float(params, "deltaY"),
            owner,
        )
        return {"ok": True}

    @server.method(METHOD_DEVICE_KEY)
    def _key(params: dict[str, Any]) -> dict[str, Any]:
        session = manager.get(require_str(params, "deviceId"))
        owner = params.get("owner")
        if owner is not None and not isinstance(owner, str):
            raise ValueError("owner 必须是字符串")
        session.press(require_str(params, "key"), owner)
        return {"ok": True}

    @server.method(METHOD_DEVICE_HELD_KEYS)
    def _held_keys(params: dict[str, Any]) -> dict[str, Any]:
        op = require_str(params, "op")
        if op not in ("down", "up", "set", "heartbeat"):
            raise ValueError("不支持的持续按键操作")
        keys = params.get("keys")
        if not isinstance(keys, list) or len(keys) > 8 or not all(isinstance(key, str) and key.strip() for key in keys):
            raise ValueError("keys 必须是最多 8 个键名的数组")
        if (not keys and op in ("up", "down")) or (keys and op == "heartbeat"):
            raise ValueError("持续按键参数与操作不符")
        session = manager.get(require_str(params, "deviceId"))
        held = session.held_keys(require_str(params, "owner"), op, keys)
        return {"heldKeys": held}

    @server.method(METHOD_DEVICE_KEYBOARD)
    def _keyboard(params: dict[str, Any]) -> dict[str, Any]:
        session = manager.get(require_str(params, "deviceId"))
        owner = params.get("owner")
        if owner is not None and not isinstance(owner, str):
            raise ValueError("owner 必须是字符串")
        raw_events = params.get("events")
        if not isinstance(raw_events, list) or not 1 <= len(raw_events) <= 100:
            raise ValueError("events 必须包含 1..100 项")
        events: list[dict[str, Any]] = []
        previous = 0
        for index, raw in enumerate(raw_events):
            if not isinstance(raw, dict):
                raise ValueError(f"events[{index}] 必须是对象")
            at_ms = raw.get("atMs")
            phase = raw.get("phase")
            if type(at_ms) is not int or at_ms < previous or at_ms > 10_000:
                raise ValueError(f"events[{index}].atMs 必须是 0..10000 的非递减整数")
            if phase not in ("down", "up"):
                raise ValueError(f"events[{index}].phase 只能是 down/up")
            key = raw.get("key")
            keycode = raw.get("keycode")
            has_key = isinstance(key, str) and bool(key.strip())
            has_code = type(keycode) is int
            if has_key == has_code:
                raise ValueError(f"events[{index}] 必须且只能提供 key 或 keycode")
            if type(keycode) is int and not 0 <= keycode <= 2_147_483_647:
                raise ValueError(f"events[{index}].keycode 超出范围")
            event: dict[str, Any] = {"atMs": at_ms, "phase": phase}
            if isinstance(key, str):
                event["key"] = key
            else:
                event["keycode"] = keycode
            events.append(event)
            previous = at_ms
        session.keyboard(events, owner)
        return {"ok": True}

    @server.method(METHOD_DEVICE_POINT)
    def _point(params: dict[str, Any]) -> dict[str, Any]:
        session = manager.get(require_str(params, "deviceId"))
        return session.screen_point(require_float(params, "x"), require_float(params, "y"))

    @server.method(METHOD_DEVICE_TEXT)
    def _text(params: dict[str, Any]) -> dict[str, Any]:
        session = manager.get(require_str(params, "deviceId"))
        owner = params.get("owner")
        if owner is not None and not isinstance(owner, str):
            raise ValueError("owner 必须是字符串")
        session.text(require_str(params, "text"), owner)
        return {"ok": True}

    @server.method(METHOD_DEVICE_UI_SNAPSHOT)
    def _ui_snapshot(params: dict[str, Any]) -> dict[str, Any]:
        session = manager.get(require_str(params, "deviceId"))
        with session.lock:
            controller = session.controller
        reader = getattr(controller, "ui_snapshot", None)
        if not callable(reader):
            return {"supported": False, "elements": []}
        return {
            "supported": True,
            "strategy": str(getattr(controller, "strategy", "")),
            "elements": reader(),
        }

    @server.method(METHOD_DEVICE_CONTROL_ACQUIRE)
    def _control_acquire(params: dict[str, Any]) -> dict[str, Any]:
        if params.keys() - {"deviceId", "owner", "pointerSession"}:
            raise ValueError("device.control.acquire 参数无效")
        session = manager.get(require_str(params, "deviceId"))
        owner = require_str(params, "owner")
        if "pointerSession" in params:
            session.acquire_agent_input(owner, require_str(params, "pointerSession"))
        else:
            session.acquire_agent_input(owner)
        return {"ok": True}

    @server.method(METHOD_DEVICE_CONTROL_CANCEL)
    def _cancel_control(params: dict[str, Any]) -> dict[str, Any]:
        manager.get(require_str(params, "deviceId")).cancel_agent_input(require_str(params, "owner"))
        return {"ok": True}

    @server.method(METHOD_DEVICE_POINTER_END)
    def _end_pointer(params: dict[str, Any]) -> dict[str, Any]:
        manager.get(require_str(params, "deviceId")).end_agent_pointer(require_str(params, "owner"))
        return {"ok": True}

    @server.method(METHOD_DEVICE_CONTROL_RELEASE)
    def _control_release(params: dict[str, Any]) -> dict[str, Any]:
        if params.keys() != {"deviceId", "owner"}:
            raise ValueError("device.control.release 需要且仅接受 deviceId/owner")
        manager.get(require_str(params, "deviceId")).release_agent_input(require_str(params, "owner"))
        return {"ok": True}

    @server.method(METHOD_DEVICE_STREAM)
    def _stream(params: dict[str, Any]) -> dict[str, Any]:
        """界面告知引擎"这台设备我只看 N fps"（0 = 先别推帧）。

        识别与状态机不受影响：引擎照常按会话帧率截图、识别、跑状态机，
        只是不再编码 JPEG 推给界面 —— 多设备同时开时这是最大的一笔开销。
        """
        session = manager.get(require_str(params, "deviceId"))
        fps = params.get("fps", 15.0)
        if not isinstance(fps, (int, float)):
            raise ValueError("fps 必须是数字（0 表示暂停推帧）")
        session.set_stream_fps(float(fps))
        max_width = params.get("maxWidth", 0)
        quality = params.get("quality", 0)
        if not isinstance(max_width, (int, float)) or not isinstance(quality, (int, float)):
            raise ValueError("maxWidth / quality 必须是数字")
        session.set_stream_preview(int(max_width), int(quality))
        return {"ok": True, "streamFps": session.stream_fps}
