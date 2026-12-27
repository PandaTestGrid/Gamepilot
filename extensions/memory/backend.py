"""GamePilot memory modifier extension backend (Windows, pymem)."""

from __future__ import annotations

import json
import math
import os
import re
import sys
import threading
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from gamepilot_extension import Extension

import ai_assistant
import memory_ops

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / "libs"))
import pymem  # noqa: E402

try:
    import numpy as _numpy  # noqa: F401, E402
except Exception:
    _numpy = None

ext = Extension()
SAFE_INT = 9_007_199_254_740_991


def _clamp_int(value: Any, default: int, low: int, high: int) -> int:
    try:
        number = int(value)
    except (TypeError, ValueError):
        number = default
    return max(low, min(high, number))


def _parse_number(value: Any, what: str) -> int:
    if isinstance(value, bool):
        raise ValueError(f"{what} 无效")
    if isinstance(value, int):
        return value
    text = str(value or "").strip()
    if not text:
        raise ValueError(f"{what} 不能为空")
    try:
        return int(text, 0)
    except ValueError as exc:
        raise ValueError(f"{what} 不是有效数字: {text}") from exc


def _parse_address(value: Any) -> int:
    number = _parse_number(value, "地址")
    if number < 0 or number > 0xFFFFFFFFFFFFFFFF:
        raise ValueError("地址超出范围")
    return number


def _json_value(kind: str, value: Any) -> Any:
    if kind == "bytes":
        return bytes(value).hex(" ")
    if kind in {"string", "wstring"}:
        return str(value)
    if kind in {"float", "double"}:
        try:
            if not math.isfinite(float(value)):
                return str(float(value))
        except (TypeError, ValueError):
            pass
    if kind in {"int64", "uint64"} and abs(int(value)) > SAFE_INT:
        return str(value)
    return value


class State:
    def __init__(self) -> None:
        self.lock = threading.RLock()
        self.process: Any = None
        self.pid: int | None = None
        self.name = ""
        self.modules: list[dict[str, Any]] = []
        self.scan_handle: int | None = None
        self.scan_state: dict[str, Any] | None = None
        self.unknown: dict[str, Any] | None = None
        self.scan_history: list[dict[str, Any]] = []
        self.frozen: dict[str, dict[str, Any]] = {}
        self.freeze_stop = threading.Event()
        self.freeze_thread: threading.Thread | None = None
        self.jobs_lock = threading.Lock()
        self.jobs: dict[str, dict[str, Any]] = {}
        self.next_job = 0
        self.ai_lock = threading.Lock()
        self.ai_pending: dict[str, dict[str, Any]] = {}
        self.scan_lock = threading.RLock()
        self.generation = 0

    def require_process(self) -> Any:
        if self.process is None or self.scan_handle is None:
            raise RuntimeError("尚未附加到进程")
        return self.process

    def stop_freeze(self) -> None:
        self.freeze_stop.set()
        thread = self.freeze_thread
        self.freeze_thread = None
        if thread is not None and thread is not threading.current_thread():
            thread.join(timeout=1.0)

    def detach(self) -> None:
        self.generation += 1
        with self.jobs_lock:
            for job in self.jobs.values():
                if job.get("state") == "running" and job.get("kind") in {
                    "scan.first",
                    "scan.next",
                    "scan.unknown",
                    "aob.scan",
                    "pointer.scan",
                }:
                    job["cancel"].set()
        self.stop_freeze()
        self.frozen.clear()
        _drop_unknown(self)
        if self.process is not None:
            try:
                self.process.close_process()
            except Exception:
                pass
        memory_ops.close_handle(self.scan_handle)
        self.process = None
        self.pid = None
        self.name = ""
        self.modules = []
        self.scan_handle = None
        self.scan_state = None
        self.unknown = None
        self.scan_history = []

    def sync_freeze(self) -> None:
        with self.lock:
            self.stop_freeze()
            if not self.frozen or self.process is None:
                return
            self.freeze_stop = threading.Event()
            thread = threading.Thread(
                target=_freeze_loop,
                args=(self, self.freeze_stop),
                name="gamepilot-memory-freeze",
                daemon=True,
            )
            self.freeze_thread = thread
            thread.start()


state = State()


def _drop_unknown(state_: State) -> None:
    unknown = state_.unknown
    if isinstance(unknown, dict):
        file = unknown.get("file")
        if file is not None:
            try:
                file.close()
            except Exception:
                pass
    state_.unknown = None


def _start_job(kind: str, work: Any) -> dict[str, Any]:
    with state.jobs_lock:
        state.next_job += 1
        job_id = f"job-{state.next_job}"
        job = {
            "id": job_id,
            "kind": kind,
            "state": "running",
            "result": None,
            "error": None,
            "cancel": threading.Event(),
            "progress": {"processed": 0, "total": 0},
            "partial": [],
        }
        state.jobs[job_id] = job
        if len(state.jobs) > 120:
            for key in list(state.jobs):
                if state.jobs[key]["state"] != "running" and key != job_id:
                    state.jobs.pop(key, None)
                    if len(state.jobs) <= 80:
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

    threading.Thread(target=runner, name=f"gamepilot-memory-{kind}", daemon=True).start()
    return {"jobId": job_id}


def h_job_status(_ctx: Any, data: dict[str, Any]) -> dict[str, Any]:
    job_id = str(data.get("jobId") or "")
    with state.jobs_lock:
        job = state.jobs.get(job_id)
        if job is None:
            raise ValueError("任务不存在或已过期")
        cursor_value = data.get("cursor", 0)
        if not isinstance(cursor_value, int) or isinstance(cursor_value, bool) or cursor_value < 0:
            raise ValueError("cursor 必须是非负整数")
        partial = job.get("partial") or []
        response = {
            "jobId": job_id,
            "kind": job["kind"],
            "state": job["state"],
            "result": job.get("result"),
            "error": job.get("error"),
            "progress": dict(job.get("progress") or {"processed": 0, "total": 0}),
            "nextCursor": len(partial),
            "results": partial[cursor_value:] if cursor_value < len(partial) else [],
        }
        return response


def h_job_cancel(_ctx: Any, data: dict[str, Any]) -> dict[str, Any]:
    job_id = str(data.get("jobId") or "")
    with state.jobs_lock:
        job = state.jobs.get(job_id)
        if job is None:
            raise ValueError("任务不存在或已过期")
        cancel = job.get("cancel")
        if cancel is not None:
            cancel.set()
        return {"jobId": job_id, "cancelled": True}


def _resolve(state_: State, params: dict[str, Any]) -> int:
    state_.require_process()
    address_value = params.get("address")
    if address_value not in (None, ""):
        return _parse_address(address_value)
    module_name = str(params.get("module") or "").strip()
    if not module_name:
        raise ValueError("需要地址或模块")
    module = next(
        (
            item
            for item in state_.modules
            if str(item["name"]).lower() == module_name.lower()
            or str(item["name"]).lower().endswith("\\" + module_name.lower())
        ),
        None,
    )
    if module is None:
        raise ValueError(f"找不到模块: {module_name}")
    base = _parse_address(module["base"])
    address = base + _parse_address(params.get("offset", 0))
    offsets = params.get("offsets") or []
    if not isinstance(offsets, list):
        raise ValueError("offsets 必须是数组")
    for offset in offsets:
        pointer = _read_bytes(state_, address, 8)
        address = memory_ops.struct.unpack("<Q", pointer)[0] + _parse_address(offset)
    if address == 0:
        raise RuntimeError("指针链解析到了空地址")
    return address


def _read_bytes(state_: State, address: int, size: int) -> bytes:
    state_.require_process()
    if size <= 0:
        raise ValueError("读取长度必须大于 0")
    data = memory_ops.read_chunk(state_.scan_handle or 0, address, size)
    if len(data) < size:
        raise RuntimeError(f"无法读取地址 0x{address:X}")
    return data


def _write_bytes(state_: State, address: int, data: bytes, kind: str) -> None:
    process = state_.require_process()
    if not data and kind != "bytes":
        raise ValueError("写入内容为空")
    try:
        process.write_bytes(address, data, len(data))
    except Exception as exc:
        raise RuntimeError(f"无法写入地址 0x{address:X}: {exc}") from exc


def _payload_for_type(state_: State, params: dict[str, Any], kind: str, value: Any) -> bytes:
    _ = state_, params
    if kind == "bytes":
        return memory_ops.coerce_value(kind, value)
    if kind == "string":
        return memory_ops.coerce_value(kind, value).encode("utf-8")
    if kind == "wstring":
        return memory_ops.coerce_value(kind, value).encode("utf-16le")
    return memory_ops.pack_value(kind, value)


def _read_value(state_: State, address: int, kind: str, length: int | None) -> Any:
    kind = memory_ops.normalize_type(kind)
    if kind in memory_ops.NUMERIC_TYPES:
        _fmt, size = memory_ops.NUMERIC_TYPES[kind]
        return memory_ops.unpack_value(kind, _read_bytes(state_, address, size))
    size = int(length or 0)
    if size <= 0:
        raise ValueError("读取字节/字符串需要 length")
    raw = _read_bytes(state_, address, size)
    if kind == "bytes":
        return bytes(raw)
    if kind == "string":
        return raw.decode("utf-8", errors="replace").rstrip("\x00")
    return raw.decode("utf-16le", errors="replace").rstrip("\x00")


def _write_value(state_: State, address: int, kind: str, value: Any, length: int | None) -> None:
    kind = memory_ops.normalize_type(kind)
    data = _payload_for_type(state_, {}, kind, value)
    if length is not None:
        size = _clamp_int(length, 0, 0, 16 * 1024 * 1024)
        if kind == "bytes":
            data = data[:size].ljust(size, b"\x00")
        elif kind == "string":
            data = data[:size].ljust(size, b"\x00")
        elif kind == "wstring":
            data = data[: size * 2].ljust(size * 2, b"\x00")
    _write_bytes(state_, address, data, kind)


def _region_filters(params: dict[str, Any]) -> dict[str, Any]:
    options: dict[str, Any] = {}
    if any(key in params for key in ("writable", "executable", "copyOnWrite")):
        options["writable"] = bool(params.get("writable"))
        options["executable"] = bool(params.get("executable"))
        options["copy_on_write"] = bool(params.get("copyOnWrite"))
    if params.get("start") not in (None, ""):
        options["start"] = _parse_address(params.get("start"))
    if params.get("stop") not in (None, ""):
        options["stop"] = _parse_address(params.get("stop"))
    return options


def _regions(
    state_: State,
    params: dict[str, Any],
    *,
    writable_only: bool = False,
    handle: int | None = None,
):
    module_name = str(params.get("module") or "").strip()
    if module_name:
        module = next(
            (item for item in state_.modules if str(item["name"]).lower() == module_name.lower()),
            None,
        )
        if module is None:
            raise ValueError(f"找不到模块: {module_name}")
        base = _parse_address(module["base"])
        return [(base, int(module["size"]), True)]
    return memory_ops.query_regions(
        handle if handle is not None else (state_.scan_handle or 0),
        writable_only=writable_only,
        **_region_filters(params),
    )


@contextmanager
def _paused_pid(pid: int, params: dict[str, Any]):
    if not params.get("pauseGame") or pid <= 0:
        yield
        return
    suspend_handle = memory_ops.suspend_process(pid)
    try:
        yield
    finally:
        memory_ops.resume_process(suspend_handle)


def _freeze_loop(state_: State, stop: threading.Event) -> None:
    while not stop.wait(0.15):
        with state_.lock:
            if state_.process is None or stop.is_set():
                return
            for entry in list(state_.frozen.values()):
                try:
                    address = _resolve(state_, entry["target"])
                    _write_value(state_, address, entry["type"], entry["value"], entry.get("length"))
                except Exception:
                    continue


def _table_path(ctx: Any) -> Path:
    directory = Path(ctx.data_dir) / "tables"
    directory.mkdir(parents=True, exist_ok=True)
    name = Path(state.name).name if state.name else "default"
    safe = re.sub(r"[^A-Za-z0-9._-]+", "_", name)[:120] or "default"
    return directory / f"{safe}.json"


def h_process_list(_ctx: Any, _data: dict[str, Any]) -> Any:
    return {"processes": memory_ops.list_processes()}


def h_target_list(ctx: Any, _data: dict[str, Any]) -> Any:
    windows: list[dict[str, Any]] = []
    try:
        payload = ctx.engine("window.list", {"includeOwn": False})
        items = payload.get("windows") if isinstance(payload, dict) else None
        for item in items or []:
            pid = int(item.get("pid") or 0)
            if pid <= 0:
                continue
            windows.append(
                {
                    "pid": pid,
                    "title": str(item.get("title") or ""),
                    "process": str(item.get("process") or item.get("app") or ""),
                    "deviceId": str(item.get("deviceId") or ""),
                }
            )
    except Exception:
        windows = []
    return {"windows": windows, "processes": memory_ops.list_processes()}


def _attach_process(pid_value: Any, name_value: Any = None) -> Any:
    with state.lock:
        state.detach()
        if pid_value not in (None, ""):
            pid = _clamp_int(pid_value, 0, 1, 0xFFFFFFFF)
            process = pymem.Pymem(process_name=pid)
        elif isinstance(name_value, str) and name_value.strip():
            process = pymem.Pymem(process_name=name_value.strip(), exact_match=True, ignore_case=True)
            pid = int(process.process_id)
        else:
            raise ValueError("需要 pid 或进程名")
        handle = memory_ops.open_scan_handle(int(process.process_id))
        modules = [
            {
                "name": str(item.name),
                "base": hex(int(item.lpBaseOfDll)),
                "size": int(item.SizeOfImage),
            }
            for item in process.list_modules()
        ]
        if not modules:
            memory_ops.close_handle(handle)
            process.close_process()
            raise RuntimeError("进程没有可读取的模块")
        state.process = process
        state.pid = int(process.process_id)
        state.name = str(name_value or modules[0]["name"])
        state.modules = modules
        state.scan_handle = handle
        state.scan_state = None
        return {"pid": state.pid, "name": state.name, "modules": modules}


def h_process_attach(_ctx: Any, data: dict[str, Any]) -> Any:
    return _attach_process(data.get("pid"), data.get("name"))


def h_process_follow(ctx: Any, data: dict[str, Any]) -> Any:
    device_id = str(data.get("deviceId") or "").strip()
    if not device_id.startswith("windows:"):
        raise RuntimeError("当前画面不是 Windows 窗口；内存修改器只支持本机 Windows 窗口进程")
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
    name = str(
        window.get("process")
        or window.get("app")
        or data.get("name")
        or window.get("title")
        or f"pid {pid}"
    )
    with state.lock:
        if state.pid == pid and state.process is not None:
            info: dict[str, Any] = {"pid": state.pid, "name": state.name, "modules": state.modules}
        else:
            info = _attach_process(pid, name)
    info["windowTitle"] = str(window.get("title") or "")
    return info


def h_process_detach(_ctx: Any, _data: dict[str, Any]) -> Any:
    with state.lock:
        state.detach()
    return {"detached": True}


def h_process_info(_ctx: Any, _data: dict[str, Any]) -> Any:
    with state.lock:
        state.require_process()
        modules = list(state.modules)
    filter_text = str(_data.get("filter") or "").strip().lower()
    if filter_text:
        modules = [item for item in modules if filter_text in str(item.get("name", "")).lower()]
    limit = _clamp_int(_data.get("limit", len(modules)), len(modules), 1, 500)
    return {
        "pid": state.pid,
        "name": state.name,
        "moduleCount": len(modules),
        "modules": modules[:limit],
    }


def _scan_items(
    kind: str,
    batch: list[tuple[int, Any]],
    *,
    previous_by_address: dict[int, Any] | None = None,
    previous_same: bool = False,
) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    for address, current in batch:
        item: dict[str, Any] = {"address": hex(address), "value": _json_value(kind, current)}
        if previous_same:
            item["previous"] = item["value"]
        elif previous_by_address is not None and address in previous_by_address:
            item["previous"] = _json_value(kind, previous_by_address[address])
        items.append(item)
    return items


def _scan_response(
    kind: str,
    results: list[tuple[int, Any]],
    truncated: bool,
    can_undo: bool,
    *,
    previous_by_address: dict[int, Any] | None = None,
    previous_same: bool = False,
) -> Any:
    return {
        "results": _scan_items(
            kind,
            results,
            previous_by_address=previous_by_address,
            previous_same=previous_same,
        ),
        "count": len(results),
        "truncated": truncated,
        "canUndo": can_undo,
    }


def h_memory_read(_ctx: Any, data: dict[str, Any]) -> Any:
    with state.lock:
        state.require_process()
        address = _resolve(state, data)
        kind = memory_ops.normalize_type(data.get("type"))
        value = _read_value(state, address, kind, data.get("length"))
        return {"address": hex(address), "value": _json_value(kind, value)}


def h_memory_write(_ctx: Any, data: dict[str, Any]) -> Any:
    with state.lock:
        state.require_process()
        address = _resolve(state, data)
        kind = memory_ops.normalize_type(data.get("type"))
        _write_value(state, address, kind, data.get("value"), data.get("length"))
        result: dict[str, Any] = {"address": hex(address), "written": True}
        if kind in memory_ops.NUMERIC_TYPES or data.get("length"):
            try:
                current = _read_value(state, address, kind, data.get("length"))
                result["value"] = _json_value(kind, current)
            except Exception:
                pass
        return result


def _fake_job(kind: str) -> dict[str, Any]:
    return {
        "id": "sync",
        "kind": kind,
        "state": "running",
        "result": None,
        "error": None,
        "cancel": threading.Event(),
        "progress": {"processed": 0, "total": 0},
        "partial": [],
    }


def _scan_first_sync(data: dict[str, Any]) -> Any:
    job = _fake_job("scan.first")
    summary = _scan_first_job(data, job)
    return {
        "results": job["partial"],
        "count": summary.get("count", len(job["partial"])),
        "truncated": summary.get("truncated", False),
        "canUndo": False,
    }


def _emit_results(
    job: dict[str, Any],
    kind: str,
    batch: list[tuple[int, Any]],
    *,
    previous_by_address: dict[int, Any] | None = None,
    previous_same: bool = False,
) -> None:
    converted = _scan_items(
        kind,
        batch,
        previous_by_address=previous_by_address,
        previous_same=previous_same,
    )
    with state.jobs_lock:
        job["partial"].extend(converted)


def _emit_details(job: dict[str, Any], kind: str, batch: list[tuple[int, Any, Any]]) -> None:
    converted = [
        {
            "address": hex(address),
            "value": _json_value(kind, current),
            "previous": _json_value(kind, previous),
        }
        for address, previous, current in batch
    ]
    with state.jobs_lock:
        job["partial"].extend(converted)


def _set_progress(job: dict[str, Any], processed: int, total: int) -> None:
    with state.jobs_lock:
        job["progress"] = {"processed": processed, "total": total}


def _scan_first_job(data: dict[str, Any], job: dict[str, Any]) -> Any:
    kind = memory_ops.normalize_type(data.get("type"))
    if kind not in memory_ops.NUMERIC_TYPES:
        raise ValueError("扫描只支持数值类型")
    mode = str(data.get("mode") or "exact").strip().lower()
    if mode not in {"exact", "greater", "less", "between"}:
        raise ValueError(f"首次扫描不支持筛选方式: {mode}")
    value2 = data.get("value2")
    negate = bool(data.get("negate"))
    fast = data.get("fast", True) is not False
    alignment = _clamp_int(data.get("alignment", 0), 0, 0, 64)
    with state.scan_lock:
        with state.lock:
            state.require_process()
            pid = int(state.pid or 0)
            generation = state.generation
            handle = memory_ops.open_scan_handle(pid)
            try:
                regions = _regions(state, data, handle=handle)
            except Exception:
                memory_ops.close_handle(handle)
                raise
            _set_progress(job, 0, sum(region_size for _, region_size, _ in regions))
        try:
            with _paused_pid(pid, data):
                results, truncated, cancelled = memory_ops.scan_first(
                    handle,
                    regions,
                    kind,
                    data.get("value"),
                    mode=mode,
                    value2=value2,
                    negate=negate,
                    fast=fast,
                    alignment=alignment,
                    max_results=None,
                    cancel=job["cancel"],
                    on_results=lambda batch: _emit_results(job, kind, batch, previous_same=True),
                    on_progress=lambda processed, total: _set_progress(job, processed, total),
                )
        finally:
            memory_ops.close_handle(handle)
        with state.lock:
            if generation != state.generation or pid != state.pid:
                return {
                    "count": len(job["partial"]),
                    "truncated": truncated,
                    "cancelled": True,
                    "canUndo": False,
                }
            state.scan_state = {"pid": state.pid, "type": kind, "entries": results}
            _drop_unknown(state)
            state.scan_history = []
            return {
                "count": len(results),
                "truncated": truncated,
                "cancelled": cancelled,
                "canUndo": False,
            }


def h_scan_first(_ctx: Any, data: dict[str, Any]) -> Any:
    if data.get("async"):
        return _start_job("scan.first", lambda job: _scan_first_job(data, job))
    return _scan_first_sync(data)


def _scan_next_sync(data: dict[str, Any]) -> Any:
    job = _fake_job("scan.next")
    summary = _scan_next_job(data, job)
    return {
        "results": job["partial"],
        "count": summary.get("count", len(job["partial"])),
        "truncated": summary.get("truncated", False),
        "canUndo": summary.get("canUndo", False),
    }


def _scan_next_job(data: dict[str, Any], job: dict[str, Any]) -> Any:
    with state.scan_lock:
        with state.lock:
            state.require_process()
            pid = int(state.pid or 0)
            generation = state.generation
            handle = memory_ops.open_scan_handle(pid)
            job_file = None
            try:
                scan = state.scan_state
                if not scan or scan.get("pid") != state.pid:
                    unknown = state.unknown
                    if not unknown or unknown.get("pid") != state.pid:
                        raise RuntimeError("还没有扫描结果，先做首次扫描或未知值快照")
                    kind = unknown["type"]
                    mode = str(data.get("mode") or "changed").strip().lower()
                    chunks = list(unknown["chunks"])
                    job_file = os.fdopen(os.dup(unknown["file"].fileno()), "rb")
                    _set_progress(job, 0, sum(length for _, length, _ in chunks))
                    unknown_mode = True
                else:
                    kind = scan["type"]
                    mode = str(data.get("mode") or "exact").strip().lower()
                    entries = list(scan["entries"])
                    previous_map = dict(entries)
                    state.scan_history.append(
                        {
                            "pid": scan["pid"],
                            "type": scan["type"],
                            "entries": list(entries),
                        }
                    )
                    if len(state.scan_history) > 20:
                        state.scan_history = state.scan_history[-20:]
                    _set_progress(job, 0, len(entries))
                    unknown_mode = False
            except Exception:
                memory_ops.close_handle(handle)
                if job_file is not None:
                    job_file.close()
                raise
        try:
            if unknown_mode:
                with _paused_pid(pid, data):
                    results, truncated, cancelled = memory_ops.compare_snapshot_file(
                        handle,
                        kind,
                        job_file,
                        chunks,
                        mode,
                        data.get("value"),
                        value2=data.get("value2"),
                        negate=bool(data.get("negate")),
                        max_results=None,
                        cancel=job["cancel"],
                        on_details=lambda batch: _emit_details(job, kind, batch),
                        on_progress=lambda processed, total: _set_progress(job, processed, total),
                    )
            else:
                with _paused_pid(pid, data):
                    results, truncated, cancelled = memory_ops.scan_next(
                        handle,
                        kind,
                        entries,
                        mode,
                        data.get("value"),
                        value2=data.get("value2"),
                        negate=bool(data.get("negate")),
                        max_results=None,
                        cancel=job["cancel"],
                        on_results=lambda batch: _emit_results(
                            job,
                            kind,
                            batch,
                            previous_by_address=previous_map,
                        ),
                        on_progress=lambda processed, total: _set_progress(job, processed, total),
                    )
        finally:
            memory_ops.close_handle(handle)
            if job_file is not None:
                job_file.close()
        with state.lock:
            if generation != state.generation or pid != state.pid:
                return {
                    "count": len(job["partial"]),
                    "truncated": truncated,
                    "canUndo": False,
                    "cancelled": True,
                }
            if unknown_mode:
                _drop_unknown(state)
                state.scan_state = {"pid": state.pid, "type": kind, "entries": results}
                state.scan_history = []
                return {
                    "count": len(results),
                    "truncated": truncated,
                    "cancelled": cancelled,
                    "canUndo": False,
                }
            state.scan_state = {"pid": state.pid, "type": kind, "entries": results}
            return {
                "count": len(results),
                "truncated": truncated,
                "canUndo": bool(state.scan_history),
                "cancelled": cancelled,
            }


def h_scan_next(_ctx: Any, data: dict[str, Any]) -> Any:
    if data.get("async"):
        return _start_job("scan.next", lambda job: _scan_next_job(data, job))
    return _scan_next_sync(data)


def h_scan_reset(_ctx: Any, _data: dict[str, Any]) -> Any:
    with state.lock:
        state.scan_state = None
        _drop_unknown(state)
        state.scan_history = []
    return {"reset": True, "canUndo": False}


def h_scan_undo(_ctx: Any, data: dict[str, Any]) -> Any:
    with state.lock:
        state.require_process()
        if not state.scan_history:
            raise RuntimeError("没有可撤销的扫描")
        state.scan_state = state.scan_history.pop()
        _drop_unknown(state)
        scan = state.scan_state
        if data.get("includeResults") is False:
            return {
                "count": len(scan["entries"]),
                "truncated": False,
                "canUndo": bool(state.scan_history),
            }
        return _scan_response(
            scan["type"],
            scan["entries"],
            False,
            bool(state.scan_history),
        )


def _scan_unknown_sync(data: dict[str, Any]) -> Any:
    job = _fake_job("scan.unknown")
    summary = _scan_unknown_job(data, job)
    return {**summary, "canUndo": False}


def _scan_unknown_job(data: dict[str, Any], job: dict[str, Any]) -> Any:
    kind = memory_ops.normalize_type(data.get("type"))
    if kind not in memory_ops.NUMERIC_TYPES:
        raise ValueError("未知值扫描只支持数值类型")
    max_mb = _clamp_int(data.get("maxScanMb", 0), 0, 0, 1_000_000)
    has_filters = any(key in data for key in ("writable", "executable", "copyOnWrite", "start", "stop"))
    with state.scan_lock:
        with state.lock:
            state.require_process()
            pid = int(state.pid or 0)
            generation = state.generation
            handle = memory_ops.open_scan_handle(pid)
            try:
                regions = _regions(
                    state,
                    data,
                    writable_only=not has_filters,
                    handle=handle,
                )
            except Exception:
                memory_ops.close_handle(handle)
                raise
            _set_progress(job, 0, sum(region_size for _, region_size, _ in regions))
        try:
            with _paused_pid(pid, data):
                file, chunks, total, truncated, cancelled = memory_ops.snapshot_memory_file(
                    handle,
                    regions,
                    max_bytes=max_mb * 1024 * 1024 if max_mb else 0,
                    cancel=job["cancel"],
                    on_progress=lambda processed, total_bytes: _set_progress(job, processed, total_bytes),
                )
        finally:
            memory_ops.close_handle(handle)
        if cancelled:
            file.close()
            return {"bytes": total, "chunks": 0, "truncated": truncated, "cancelled": True}
        with state.lock:
            if generation != state.generation or pid != state.pid:
                file.close()
                return {"bytes": total, "chunks": 0, "truncated": truncated, "cancelled": True}
            _drop_unknown(state)
            state.scan_state = None
            state.unknown = {"pid": state.pid, "type": kind, "file": file, "chunks": chunks}
            state.scan_history = []
        return {
            "bytes": total,
            "chunks": len(chunks),
            "truncated": truncated,
            "cancelled": False,
        }


def h_scan_unknown(_ctx: Any, data: dict[str, Any]) -> Any:
    if data.get("async"):
        return _start_job("scan.unknown", lambda job: _scan_unknown_job(data, job))
    return _scan_unknown_sync(data)


def _aob_scan_sync(data: dict[str, Any]) -> Any:
    job = _fake_job("aob.scan")
    summary = _aob_scan_job(data, job)
    return {
        "results": job["partial"],
        "count": summary.get("count", len(job["partial"])),
        "truncated": summary.get("truncated", False),
    }


def _aob_scan_job(data: dict[str, Any], job: dict[str, Any]) -> Any:
    with state.scan_lock:
        with state.lock:
            state.require_process()
            pid = int(state.pid or 0)
            handle = memory_ops.open_scan_handle(pid)
            try:
                regions = _regions(state, data, handle=handle)
            except Exception:
                memory_ops.close_handle(handle)
                raise
            _set_progress(job, 0, sum(region_size for _, region_size, _ in regions))

        def emit(batch: list[int]) -> None:
            converted = [{"address": hex(address)} for address in batch]
            with state.jobs_lock:
                job["partial"].extend(converted)

        try:
            results, truncated, cancelled = memory_ops.scan_aob(
                handle,
                regions,
                str(data.get("pattern") or ""),
                max_results=None,
                cancel=job["cancel"],
                on_results=emit,
                on_progress=lambda processed, total: _set_progress(job, processed, total),
            )
        finally:
            memory_ops.close_handle(handle)
        return {"count": len(results), "truncated": truncated, "cancelled": cancelled}


def h_aob_scan(_ctx: Any, data: dict[str, Any]) -> Any:
    if data.get("async"):
        return _start_job("aob.scan", lambda job: _aob_scan_job(data, job))
    return _aob_scan_sync(data)


def _pointer_scan_sync(data: dict[str, Any]) -> Any:
    job = _fake_job("pointer.scan")
    summary = _pointer_scan_job(data, job)
    return {**summary, "chains": job["partial"]}


def _pointer_scan_job(data: dict[str, Any], job: dict[str, Any]) -> Any:
    max_depth = _clamp_int(data.get("maxDepth", 3), 3, 1, 5)
    max_offset = _clamp_int(data.get("maxOffset", 0x1000), 0x1000, 0, 0x100000)
    max_scan_mb = _clamp_int(data.get("maxScanMb", 0), 0, 0, 1_000_000)
    with state.scan_lock:
        with state.lock:
            state.require_process()
            pid = int(state.pid or 0)
            handle = memory_ops.open_scan_handle(pid)
            try:
                target_params: dict[str, Any] = {}
                if data.get("address") not in (None, ""):
                    target_params["address"] = data.get("address")
                else:
                    target_params["module"] = data.get("module")
                    target_params["offset"] = data.get("offset", 0)
                    target_params["offsets"] = data.get("offsets") or []
                target = _resolve(state, target_params)
                modules = list(state.modules)
                regions = memory_ops.query_regions(handle, writable_only=True)
            except Exception:
                memory_ops.close_handle(handle)
                raise
            total_hint = (
                max_scan_mb * 1024 * 1024
                if max_scan_mb
                else sum(region_size for _, region_size, _ in regions) * max_depth
            )
            _set_progress(job, 0, total_hint)

        def emit(chain: dict[str, Any]) -> None:
            with state.jobs_lock:
                job["partial"].append(chain)

        try:
            result = memory_ops.pointer_scan(
                handle,
                regions,
                modules,
                target,
                max_depth=max_depth,
                max_offset=max_offset,
                max_results=None,
                max_scan_bytes=max_scan_mb * 1024 * 1024 if max_scan_mb else 0,
                cancel=job["cancel"],
                on_results=emit,
                on_progress=lambda processed, total: _set_progress(job, processed, total),
                include_chains=False,
            )
        finally:
            memory_ops.close_handle(handle)
        result["target"] = hex(target)
        return result


def h_pointer_scan(_ctx: Any, data: dict[str, Any]) -> Any:
    if data.get("async"):
        return _start_job("pointer.scan", lambda job: _pointer_scan_job(data, job))
    return _pointer_scan_sync(data)


def h_table_load(ctx: Any, _data: dict[str, Any]) -> Any:
    path = _table_path(ctx)
    if not path.is_file():
        legacy = Path(ctx.data_dir) / "table.json"
        if legacy.is_file():
            try:
                path.parent.mkdir(parents=True, exist_ok=True)
                legacy.replace(path)
            except OSError:
                pass
    if not path.is_file():
        return {"entries": []}
    if path.stat().st_size > 4 * 1024 * 1024:
        raise RuntimeError("地址表文件过大")
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise RuntimeError(f"地址表读取失败: {exc}") from exc
    entries = value.get("entries", []) if isinstance(value, dict) else []
    return {"entries": entries if isinstance(entries, list) else []}


def h_table_save(ctx: Any, data: dict[str, Any]) -> Any:
    entries = data.get("entries")
    if not isinstance(entries, list) or len(entries) > 5000:
        raise ValueError("地址表格式无效")
    path = _table_path(ctx)
    path.write_text(json.dumps({"entries": entries}, ensure_ascii=False, indent=2), encoding="utf-8")
    return {"saved": True, "count": len(entries)}


def h_freeze_set(_ctx: Any, data: dict[str, Any]) -> Any:
    entries = data.get("entries")
    if not isinstance(entries, list) or len(entries) > 500:
        raise ValueError("冻结列表格式无效")
    with state.lock:
        state.require_process()
        frozen: dict[str, dict[str, Any]] = {}
        for item in entries:
            if not isinstance(item, dict):
                continue
            ident = str(item.get("id") or "")
            target = item.get("target")
            if not ident or not isinstance(target, dict):
                continue
            frozen[ident] = {
                "id": ident,
                "target": target,
                "type": item.get("type"),
                "value": item.get("value"),
                "length": item.get("length"),
            }
        state.frozen = frozen
        state.sync_freeze()
        return {"count": len(frozen)}


def h_freeze_add(_ctx: Any, data: dict[str, Any]) -> Any:
    target = data.get("target")
    if not isinstance(target, dict):
        target = {
            key: data[key]
            for key in ("address", "module", "offset", "offsets")
            if key in data and data[key] not in (None, "")
        }
    if not target:
        raise ValueError("冻结需要地址或模块目标")
    with state.lock:
        state.require_process()
        ident = str(data.get("id") or "ai")
        state.frozen[ident] = {
            "id": ident,
            "target": target,
            "type": data.get("type"),
            "value": data.get("value"),
            "length": data.get("length"),
        }
        state.sync_freeze()
        return {"id": ident, "count": len(state.frozen)}


def h_freeze_remove(_ctx: Any, data: dict[str, Any]) -> Any:
    ident = str(data.get("id") or "ai")
    with state.lock:
        state.require_process()
        removed = state.frozen.pop(ident, None) is not None
        state.sync_freeze()
        return {"id": ident, "removed": removed, "count": len(state.frozen)}


def _script_run_sync(data: dict[str, Any]) -> Any:
    steps = data.get("steps")
    if not isinstance(steps, list) or len(steps) > 200:
        raise ValueError("脚本格式无效（最多 200 步）")
    results: list[dict[str, Any]] = []
    for index, step in enumerate(steps):
        if not isinstance(step, dict):
            results.append({"index": index, "ok": False, "error": "步骤必须是对象"})
            continue
        op = str(step.get("op") or "").strip().lower()
        try:
            if op == "wait":
                delay = _clamp_int(step.get("ms", 100), 100, 0, 60000)
                time.sleep(delay / 1000)
                results.append({"index": index, "op": op, "ok": True})
                continue
            if op not in {"read", "write"}:
                raise ValueError(f"不支持的操作: {op}")
            payload = {
                "type": step.get("type"),
                "length": step.get("length"),
                "value": step.get("value"),
                **({"address": step.get("address")} if step.get("address") not in (None, "") else {}),
                **(
                    {
                        "module": step.get("module"),
                        "offset": step.get("offset", 0),
                        "offsets": step.get("offsets") or [],
                    }
                    if step.get("module")
                    else {}
                ),
            }
            result = h_memory_write(None, payload) if op == "write" else h_memory_read(None, payload)
            results.append({"index": index, "op": op, "ok": True, "result": result})
        except Exception as exc:
            results.append({"index": index, "op": op, "ok": False, "error": str(exc)})
            break
    return {"results": results}


def h_script_run(_ctx: Any, data: dict[str, Any]) -> Any:
    if data.get("async"):
        return _start_job("script.run", lambda _job: _script_run_sync(data))
    return _script_run_sync(data)


def h_ai_get_config(ctx: Any, _data: dict[str, Any]) -> Any:
    return ai_assistant.load_config(ctx)


def h_ai_set_config(ctx: Any, data: dict[str, Any]) -> Any:
    return ai_assistant.save_config(ctx, data)


def _ai_chat_sync(ctx: Any, data: dict[str, Any]) -> Any:
    return ai_assistant.chat(ctx, data, HANDLERS)


def _ai_chat_job(ctx: Any, data: dict[str, Any], job: dict[str, Any]) -> Any:
    def emit(event: dict[str, Any]) -> None:
        with state.jobs_lock:
            job["partial"].append(event)

    def ask(request: dict[str, Any]) -> str:
        request_id = str(request.get("requestId") or "")
        if not request_id:
            raise RuntimeError("交互请求缺少 ID")
        finished = threading.Event()
        with state.ai_lock:
            state.ai_pending[request_id] = {"event": finished, "response": None}
        try:
            emit({"type": "user_action", **request})
            while not finished.wait(0.2):
                if job["cancel"].is_set():
                    raise ai_assistant.ChatCancelled()
            with state.ai_lock:
                entry = state.ai_pending.get(request_id)
                response = str(entry.get("response") or "") if entry else ""
            emit({"type": "user_action_resolved", "requestId": request_id, "response": response})
            return response
        finally:
            with state.ai_lock:
                state.ai_pending.pop(request_id, None)

    try:
        return ai_assistant.chat(
            ctx,
            data,
            HANDLERS,
            on_event=emit,
            cancel=job["cancel"],
            ask_user=ask,
        )
    except ai_assistant.ChatCancelled:
        emit({"type": "cancelled"})
        return {"message": "", "reasoning": "", "trace": [], "cancelled": True}
    except Exception as exc:
        emit({"type": "error", "message": str(exc)})
        raise


def h_ai_chat(ctx: Any, data: dict[str, Any]) -> Any:
    if data.get("async"):
        return _start_job("ai.chat", lambda job: _ai_chat_job(ctx, data, job))
    return _ai_chat_sync(ctx, data)


def h_ai_respond(_ctx: Any, data: dict[str, Any]) -> Any:
    request_id = str(data.get("requestId") or "")
    response = str(data.get("response") or "").strip()
    if not request_id:
        raise ValueError("缺少交互请求 ID")
    with state.ai_lock:
        entry = state.ai_pending.get(request_id)
        if entry is None:
            raise ValueError("交互请求已结束")
        entry["response"] = response[:2000]
        entry["event"].set()
    return {"accepted": True}


def h_ai_load_chat(ctx: Any, _data: dict[str, Any]) -> Any:
    return ai_assistant.load_chat(ctx)


def h_ai_save_chat(ctx: Any, data: dict[str, Any]) -> Any:
    return ai_assistant.save_chat(ctx, data)


HANDLERS = {
    "process.list": h_process_list,
    "targets.list": h_target_list,
    "process.attach": h_process_attach,
    "process.follow": h_process_follow,
    "process.detach": h_process_detach,
    "process.info": h_process_info,
    "memory.read": h_memory_read,
    "memory.write": h_memory_write,
    "scan.first": h_scan_first,
    "scan.next": h_scan_next,
    "scan.undo": h_scan_undo,
    "scan.reset": h_scan_reset,
    "scan.unknown": h_scan_unknown,
    "aob.scan": h_aob_scan,
    "pointer.scan": h_pointer_scan,
    "table.load": h_table_load,
    "table.save": h_table_save,
    "freeze.set": h_freeze_set,
    "freeze.add": h_freeze_add,
    "freeze.remove": h_freeze_remove,
    "script.run": h_script_run,
    "job.status": h_job_status,
    "job.cancel": h_job_cancel,
    "ai.getConfig": h_ai_get_config,
    "ai.setConfig": h_ai_set_config,
    "ai.chat": h_ai_chat,
    "ai.respond": h_ai_respond,
    "ai.loadChat": h_ai_load_chat,
    "ai.saveChat": h_ai_save_chat,
}


@ext.rpc("invoke")
def invoke(ctx: Any, params: dict[str, Any]) -> Any:
    method = str(params.get("method") or "")
    payload = params.get("params") or {}
    if not isinstance(payload, dict):
        raise ValueError("参数必须是对象")
    handler = HANDLERS.get(method)
    if handler is None:
        raise ValueError(f"未知内存方法: {method}")
    return handler(ctx, payload)


@ext.on_deactivate
def deactivate(_ctx: Any) -> None:
    with state.lock:
        state.detach()


if __name__ == "__main__":
    ext.run()
