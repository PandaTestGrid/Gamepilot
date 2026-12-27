"""Cross-target Frida plugin backend (Windows local windows + Android via frida-server)."""

from __future__ import annotations

import json
import re
import shutil
import socket
import subprocess
import sys
import threading
import traceback
from pathlib import Path
from typing import Any

from gamepilot_extension import Extension

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / "libs"))
import frida  # noqa: E402

ext = Extension()
CREATE_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)


class State:
    def __init__(self) -> None:
        self.lock = threading.RLock()
        self.connect_lock = threading.Lock()
        self.device: Any = None
        self.session: Any = None
        self.script: Any = None
        self.script_id = 0
        self.script_running = False
        self.target: dict[str, Any] = {}
        self.logs: list[dict[str, Any]] = []
        self.next_log = 0
        self.remote_addr: str = ""
        self.adb_serial: str = ""
        self.adb_port = 0
        self.jobs_lock = threading.Lock()
        self.jobs: dict[str, dict[str, Any]] = {}
        self.next_job = 0


state = State()


def _adb_path() -> str:
    adb = shutil.which("adb")
    if not adb:
        raise RuntimeError("找不到 adb，请确认 adb 在系统 PATH 中")
    return adb


def _run(args: list[str], timeout: float = 20.0) -> subprocess.CompletedProcess[str]:
    try:
        return subprocess.run(
            args,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            creationflags=CREATE_NO_WINDOW,
        )
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError(f"命令超时: {' '.join(args[:4])}") from exc


def _adb(serial: str, args: list[str], timeout: float = 20.0) -> subprocess.CompletedProcess[str]:
    return _run([_adb_path(), "-s", serial, *args], timeout=timeout)


def _append_log(level: str, text: str) -> None:
    text = str(text)
    if len(text) > 8000:
        text = text[:8000] + "…"
    with state.lock:
        state.next_log += 1
        state.logs.append({"id": state.next_log, "level": level, "text": text})
        if len(state.logs) > 3000:
            state.logs = state.logs[-3000:]


def _clear_logs() -> None:
    with state.lock:
        state.logs = []
        state.next_log = 0


def _message_text(value: Any) -> str:
    if isinstance(value, str):
        return value
    try:
        return json.dumps(value, ensure_ascii=False, default=str)
    except Exception:
        return str(value)


def _on_message(script_id: int, message: Any, data: Any) -> None:
    if not isinstance(message, dict):
        _append_log("info", _message_text(message))
        return
    with state.lock:
        if script_id != state.script_id:
            return
    kind = str(message.get("type") or "")
    if kind == "error":
        text = str(message.get("description") or message.get("stack") or _message_text(message))
        _append_log("error", text)
        return
    payload = message.get("payload")
    if kind == "log":
        _append_log(str(message.get("level") or "info"), _message_text(payload))
        return
    if kind == "send":
        if isinstance(payload, dict) and payload.get("type") == "log":
            _append_log(str(payload.get("level") or "info"), _message_text(payload.get("payload")))
        else:
            _append_log("info", _message_text(payload))
        return
    _append_log("info", _message_text(message))


def _on_log(script_id: int, level: Any, text: Any) -> None:
    with state.lock:
        if script_id != state.script_id:
            return
    _append_log(str(level or "info"), _message_text(text))


def _probe(session: Any) -> dict[str, Any]:
    probe = session.create_script(
        "rpc.exports = { info() { return { arch: Process.arch, platform: Process.platform, id: Process.id }; } };"
    )
    try:
        probe.load()
        result = probe.exports_sync.info()
        return result if isinstance(result, dict) else {}
    finally:
        try:
            probe.unload()
        except Exception:
            pass


def _attach_error(pid: int, exc: Exception) -> RuntimeError:
    name = type(exc).__name__
    text = str(exc)
    if name == "ProcessNotRespondingError" or "refused to load frida-agent" in text:
        return RuntimeError(
            f"无法向进程 {pid} 注入 Frida：目标进程拒绝加载 frida-agent。"
            "这通常出现在带反作弊/受保护的游戏进程，或权限不足时；"
            "请换用没有反作弊保护的测试进程，或在允许调试的环境中调试。"
        )
    if name == "ProcessNotFoundError" or "unable to find process" in text.lower():
        return RuntimeError(f"目标进程 {pid} 已退出或无法访问")
    if name in {"PermissionDeniedError", "InvalidArgumentError"}:
        return RuntimeError(f"附加进程 {pid} 失败：{text}")
    return RuntimeError(f"附加进程 {pid} 失败：{name}: {text}")


def _drop_script(script: Any) -> None:
    if script is not None:
        try:
            script.unload()
        except Exception:
            pass


def _take_connection() -> tuple[Any, Any, str, str, int]:
    with state.lock:
        script = state.script
        state.script = None
        state.script_running = False
        state.script_id += 1
        session = state.session
        state.session = None
        state.target = {}
        remote_addr = state.remote_addr
        state.remote_addr = ""
        adb_serial = state.adb_serial
        adb_port = state.adb_port
        state.adb_serial = ""
        state.adb_port = 0
        state.device = None
        return script, session, remote_addr, adb_serial, adb_port


def _cleanup_connection(script: Any, session: Any, remote_addr: str, adb_serial: str, adb_port: int) -> None:
    _drop_script(script)
    if session is not None:
        try:
            session.detach()
        except Exception:
            pass
    if remote_addr:
        try:
            frida.get_device_manager().remove_remote_device(remote_addr)
        except Exception:
            pass
    if adb_serial and adb_port:
        try:
            _adb(adb_serial, ["forward", "--remove", f"tcp:{adb_port}"], timeout=8)
        except Exception:
            pass


def _disconnect() -> None:
    _cleanup_connection(*_take_connection())


def _windows_target(ctx: Any, device_id: str) -> tuple[int, str, str]:
    payload = ctx.engine("window.list", {"includeOwn": False})
    windows = payload.get("windows") if isinstance(payload, dict) else None
    window = next(
        (item for item in windows or [] if str(item.get("deviceId") or "") == device_id),
        None,
    )
    if window is None:
        raise ValueError("当前画面窗口不在窗口列表里，请重新选择画面窗口")
    pid = int(window.get("pid") or 0)
    if pid <= 0:
        raise ValueError("当前画面窗口没有可用的进程 ID")
    name = str(window.get("process") or window.get("app") or window.get("title") or f"pid {pid}")
    return pid, name, str(window.get("title") or "")


def _android_serial(device_id: str) -> str:
    prefix, sep, serial = device_id.partition(":")
    if not sep or prefix.lower() not in {"android", "emulator"} or not serial:
        raise ValueError("无效的 Android 设备 ID")
    return serial


def _android_foreground_package(serial: str) -> str:
    patterns = (
        r"ResumedActivity: ActivityRecord\{[^}]*\s([A-Za-z0-9_.]+)/",
        r"mResumedActivity: ActivityRecord\{[^}]*\s([A-Za-z0-9_.]+)/",
        r"mCurrentFocus=Window\{[^}]*\s([A-Za-z0-9_.]+)/",
        r"mFocusedApp=.*?\s([A-Za-z0-9_.]+)/",
    )
    for args in (
        ["shell", "dumpsys", "activity", "activities"],
        ["shell", "dumpsys", "window", "windows"],
    ):
        result = _adb(serial, args)
        if result.returncode != 0:
            continue
        for pattern in patterns:
            match = re.search(pattern, result.stdout)
            if match:
                return match.group(1)
    raise RuntimeError("无法确定当前 Android 前台应用，请先让目标游戏在前台")


def _android_pid(serial: str, package: str) -> int:
    result = _adb(serial, ["shell", "pidof", package])
    if result.returncode == 0:
        for token in result.stdout.split():
            if token.isdigit():
                return int(token)
    raise RuntimeError(f"找不到当前前台应用的进程: {package}")


def _android_require_server(serial: str) -> None:
    for args in (["shell", "ps", "-A"], ["shell", "ps"]):
        result = _adb(serial, args)
        if result.returncode == 0 and "frida" in result.stdout.lower():
            return
    raise RuntimeError(
        "当前 Android 设备未检测到 frida-server。Frida 需要设备已 root 并运行 frida-server，"
        "或使用 frida-gadget 重打包目标应用。"
    )


def _connect(ctx: Any, data: dict[str, Any]) -> dict[str, Any]:
    device_id = str(data.get("deviceId") or "").strip()
    if not device_id:
        raise ValueError("当前画面未选择窗口或设备")
    with state.connect_lock:
        _disconnect()
        if device_id.startswith("windows:"):
            pid, name, title = _windows_target(ctx, device_id)
            device = frida.get_local_device()
            session = None
            try:
                session = device.attach(pid)
                info = _probe(session)
            except Exception as exc:
                if session is not None:
                    try:
                        session.detach()
                    except Exception:
                        pass
                raise _attach_error(pid, exc) from exc
            target = {
                "platform": "windows",
                "pid": pid,
                "name": name,
                "windowTitle": title,
                "arch": info.get("arch"),
            }
            with state.lock:
                state.device = device
                state.session = session
                state.target = target
            return target
        if device_id.startswith("android:") or device_id.startswith("emulator:"):
            serial = _android_serial(device_id)
            state_result = _adb(serial, ["get-state"])
            if state_result.returncode != 0 or state_result.stdout.strip() != "device":
                raise RuntimeError(f"Android 设备未连接: {serial}")
            _android_require_server(serial)
            package = _android_foreground_package(serial)
            pid = _android_pid(serial, package)
            sock = socket.socket()
            try:
                sock.bind(("127.0.0.1", 0))
                port = int(sock.getsockname()[1])
            finally:
                sock.close()
            forward = _adb(serial, ["forward", f"tcp:{port}", "tcp:27042"])
            if forward.returncode != 0:
                raise RuntimeError(f"adb forward 失败: {forward.stderr.strip() or forward.stdout.strip()}")
            remote_addr = f"127.0.0.1:{port}"
            manager = frida.get_device_manager()
            device = manager.add_remote_device(remote_addr)
            session = None
            try:
                session = device.attach(pid)
                info = _probe(session)
            except Exception as exc:
                if session is not None:
                    try:
                        session.detach()
                    except Exception:
                        pass
                try:
                    manager.remove_remote_device(remote_addr)
                except Exception:
                    pass
                try:
                    _adb(serial, ["forward", "--remove", f"tcp:{port}"], timeout=8)
                except Exception:
                    pass
                raise _attach_error(pid, exc) from exc
            target = {
                "platform": "android",
                "pid": pid,
                "name": package,
                "package": package,
                "serial": serial,
                "arch": info.get("arch"),
            }
            with state.lock:
                state.device = device
                state.session = session
                state.remote_addr = remote_addr
                state.adb_serial = serial
                state.adb_port = port
                state.target = target
            return target
        raise RuntimeError("Frida 插件只支持当前画面选中的 Windows 窗口或 Android 设备")


def _start_job(kind: str, work: Any) -> dict[str, Any]:
    with state.jobs_lock:
        state.next_job += 1
        job_id = f"frida-job-{state.next_job}"
        job = {"id": job_id, "kind": kind, "state": "running", "result": None, "error": None}
        state.jobs[job_id] = job
        if len(state.jobs) > 40:
            for key in list(state.jobs):
                if state.jobs[key]["state"] != "running" and key != job_id:
                    state.jobs.pop(key, None)
                    if len(state.jobs) <= 20:
                        break

    def runner() -> None:
        try:
            result = work(job)
        except Exception as exc:
            with state.jobs_lock:
                job["state"] = "error"
                job["error"] = f"{type(exc).__name__}: {exc}"
        else:
            with state.jobs_lock:
                job["state"] = "done"
                job["result"] = result

    threading.Thread(target=runner, name=f"gamepilot-frida-{kind}", daemon=True).start()
    return {"jobId": job_id}


def h_job_status(_ctx: Any, data: dict[str, Any]) -> Any:
    job_id = str(data.get("jobId") or "")
    with state.jobs_lock:
        job = state.jobs.get(job_id)
        if job is None:
            raise ValueError("任务不存在或已过期")
        return {
            "jobId": job_id,
            "kind": job["kind"],
            "state": job["state"],
            "result": job["result"],
            "error": job["error"],
        }


def h_connect(ctx: Any, data: dict[str, Any]) -> Any:
    if data.get("async"):
        return _start_job("frida.connect", lambda _job: _connect(ctx, data))
    return _connect(ctx, data)


def h_status(_ctx: Any, _data: dict[str, Any]) -> Any:
    with state.lock:
        return {
            "connected": state.session is not None,
            "target": dict(state.target),
            "scriptRunning": state.script_running,
            "logCount": len(state.logs),
        }


def h_disconnect(_ctx: Any, _data: dict[str, Any]) -> Any:
    _disconnect()
    return {"connected": False}


def h_script_start(_ctx: Any, data: dict[str, Any]) -> Any:
    code = str(data.get("code") or "")
    if not code.strip():
        raise ValueError("脚本不能为空")
    if len(code) > 500_000:
        raise ValueError("脚本过大（最多 500KB）")
    with state.lock:
        if state.session is None:
            raise RuntimeError("尚未连接目标进程")
        old_script = state.script
        state.script = None
        state.script_running = False
        state.script_id += 1
        _clear_logs()
        script_id = state.script_id
        try:
            script = state.session.create_script(code)
        except Exception as exc:
            raise RuntimeError(f"脚本创建失败: {exc}") from exc
        script.on("message", lambda message, payload: _on_message(script_id, message, payload))
        script.set_log_handler(lambda level, text: _on_log(script_id, level, text))
        state.script = script
        state.script_running = True
        session_target = dict(state.target)
    _drop_script(old_script)
    try:
        script.load()
    except Exception:
        with state.lock:
            if state.script is script:
                state.script = None
                state.script_running = False
        raise
    return {"scriptId": script_id, "target": session_target}


def h_script_stop(_ctx: Any, _data: dict[str, Any]) -> Any:
    with state.lock:
        script = state.script
        state.script = None
        state.script_running = False
        state.script_id += 1
    _drop_script(script)
    return {"stopped": True}


def h_poll(_ctx: Any, data: dict[str, Any]) -> Any:
    cursor = data.get("cursor", 0)
    if not isinstance(cursor, int) or isinstance(cursor, bool) or cursor < 0:
        raise ValueError("cursor 必须是非负整数")
    with state.lock:
        logs = [item for item in state.logs if item["id"] > cursor]
        return {
            "logs": logs,
            "nextCursor": state.next_log,
            "scriptRunning": state.script_running,
            "target": dict(state.target),
        }


HANDLERS = {
    "connect": h_connect,
    "status": h_status,
    "disconnect": h_disconnect,
    "script.start": h_script_start,
    "script.stop": h_script_stop,
    "poll": h_poll,
    "job.status": h_job_status,
}


@ext.rpc("invoke")
def invoke(ctx: Any, params: dict[str, Any]) -> Any:
    method = str(params.get("method") or "")
    payload = params.get("params") or {}
    if not isinstance(payload, dict):
        raise ValueError("参数必须是对象")
    handler = HANDLERS.get(method)
    if handler is None:
        raise ValueError(f"未知 Frida 方法: {method}")
    return handler(ctx, payload)


@ext.on_deactivate
def deactivate(_ctx: Any) -> None:
    _disconnect()


if __name__ == "__main__":
    ext.run()
