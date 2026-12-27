"""Windows process memory primitives for the memory modifier extension."""

from __future__ import annotations

import bisect
import ctypes
import re
import struct
import tempfile
from array import array
from ctypes import wintypes
from typing import Any

kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
ntdll = ctypes.WinDLL("ntdll")

PROCESS_QUERY_INFORMATION = 0x0400
PROCESS_VM_READ = 0x0010
TH32CS_SNAPPROCESS = 0x00000002
MEM_COMMIT = 0x1000
PAGE_GUARD = 0x100
PAGE_NOACCESS = 0x01
PAGE_EXECUTE = 0x10
PAGE_EXECUTE_READ = 0x20
PAGE_EXECUTE_READWRITE = 0x40
PAGE_EXECUTE_WRITECOPY = 0x80
PAGE_WRITECOPY = 0x08
READABLE = 0x02 | 0x04 | 0x08 | 0x20 | 0x40 | 0x80
WRITABLE = 0x04 | 0x08 | 0x40 | 0x80
PROCESS_SUSPEND_RESUME = 0x0800
MAX_USER_ADDRESS = 0x7FFFFFFFFFFF
SCAN_CHUNK = 4 * 1024 * 1024
POINTER_CHUNK = 2 * 1024 * 1024

NUMERIC_TYPES: dict[str, tuple[str, int]] = {
    "int8": ("<b", 1),
    "uint8": ("<B", 1),
    "byte": ("<B", 1),
    "int16": ("<h", 2),
    "uint16": ("<H", 2),
    "int32": ("<i", 4),
    "uint32": ("<I", 4),
    "int64": ("<q", 8),
    "uint64": ("<Q", 8),
    "float": ("<f", 4),
    "double": ("<d", 8),
}
SCAN_TYPES = tuple(NUMERIC_TYPES)
DTYPES = {
    "int8": "<i1",
    "uint8": "<u1",
    "byte": "<u1",
    "int16": "<i2",
    "uint16": "<u2",
    "int32": "<i4",
    "uint32": "<u4",
    "int64": "<i8",
    "uint64": "<u8",
    "float": "<f4",
    "double": "<f8",
}


class PROCESSENTRY32W(ctypes.Structure):
    _fields_ = [
        ("dwSize", wintypes.DWORD),
        ("cntUsage", wintypes.DWORD),
        ("th32ProcessID", wintypes.DWORD),
        ("th32DefaultHeapID", ctypes.c_size_t),
        ("th32ModuleID", wintypes.DWORD),
        ("cntThreads", wintypes.DWORD),
        ("th32ParentProcessID", wintypes.DWORD),
        ("pcPriClassBase", wintypes.LONG),
        ("dwFlags", wintypes.DWORD),
        ("szExeFile", wintypes.WCHAR * 260),
    ]


class MEMORY_BASIC_INFORMATION64(ctypes.Structure):
    _fields_ = [
        ("BaseAddress", ctypes.c_ulonglong),
        ("AllocationBase", ctypes.c_ulonglong),
        ("AllocationProtect", wintypes.DWORD),
        ("__alignment1", wintypes.DWORD),
        ("RegionSize", ctypes.c_ulonglong),
        ("State", wintypes.DWORD),
        ("Protect", wintypes.DWORD),
        ("Type", wintypes.DWORD),
        ("__alignment2", wintypes.DWORD),
    ]


kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
kernel32.OpenProcess.restype = wintypes.HANDLE
kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
kernel32.CloseHandle.restype = wintypes.BOOL
kernel32.ReadProcessMemory.argtypes = [
    wintypes.HANDLE,
    ctypes.c_void_p,
    ctypes.c_void_p,
    ctypes.c_size_t,
    ctypes.POINTER(ctypes.c_size_t),
]
kernel32.ReadProcessMemory.restype = wintypes.BOOL
ntdll.NtSuspendProcess.argtypes = [wintypes.HANDLE]
ntdll.NtSuspendProcess.restype = wintypes.LONG
ntdll.NtResumeProcess.argtypes = [wintypes.HANDLE]
ntdll.NtResumeProcess.restype = wintypes.LONG
kernel32.VirtualQueryEx.argtypes = [
    wintypes.HANDLE,
    ctypes.c_void_p,
    ctypes.POINTER(MEMORY_BASIC_INFORMATION64),
    ctypes.c_size_t,
]
kernel32.VirtualQueryEx.restype = ctypes.c_size_t
kernel32.CreateToolhelp32Snapshot.argtypes = [wintypes.DWORD, wintypes.DWORD]
kernel32.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
kernel32.Process32FirstW.argtypes = [wintypes.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]
kernel32.Process32FirstW.restype = wintypes.BOOL
kernel32.Process32NextW.argtypes = [wintypes.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]
kernel32.Process32NextW.restype = wintypes.BOOL


def list_processes() -> list[dict[str, Any]]:
    snapshot = kernel32.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)
    if not snapshot or snapshot == wintypes.HANDLE(-1).value:
        raise RuntimeError("无法枚举进程")
    rows: list[dict[str, Any]] = []
    entry = PROCESSENTRY32W()
    entry.dwSize = ctypes.sizeof(PROCESSENTRY32W)
    try:
        ok = kernel32.Process32FirstW(snapshot, ctypes.byref(entry))
        while ok:
            rows.append({"pid": int(entry.th32ProcessID), "name": str(entry.szExeFile)})
            ok = kernel32.Process32NextW(snapshot, ctypes.byref(entry))
    finally:
        kernel32.CloseHandle(snapshot)
    rows.sort(key=lambda item: (item["name"].lower(), item["pid"]))
    return rows


def open_scan_handle(pid: int) -> int:
    handle = kernel32.OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_VM_READ, False, pid)
    if not handle:
        raise RuntimeError(f"无法打开进程 {pid}（权限不足或进程已退出）")
    return int(handle)


def close_handle(handle: int | None) -> None:
    if handle:
        kernel32.CloseHandle(handle)


def suspend_process(pid: int) -> int:
    handle = kernel32.OpenProcess(PROCESS_SUSPEND_RESUME, False, pid)
    if not handle:
        raise RuntimeError("无法暂停目标进程（权限不足或进程已退出）")
    status = ntdll.NtSuspendProcess(handle)
    if status != 0:
        kernel32.CloseHandle(handle)
        raise RuntimeError(f"暂停目标进程失败: {status}")
    return int(handle)


def resume_process(handle: int) -> None:
    try:
        ntdll.NtResumeProcess(handle)
    finally:
        kernel32.CloseHandle(handle)


def read_chunk(handle: int, address: int, size: int) -> bytes:
    if size <= 0:
        return b""
    buffer = ctypes.create_string_buffer(size)
    partial = ctypes.c_size_t(0)
    ok = kernel32.ReadProcessMemory(
        handle, ctypes.c_void_p(address), buffer, size, ctypes.byref(partial)
    )
    if not ok and partial.value == 0:
        return b""
    return buffer.raw[: partial.value or (size if ok else 0)]


def query_regions(
    handle: int,
    *,
    writable_only: bool = False,
    writable: bool | None = None,
    executable: bool | None = None,
    copy_on_write: bool | None = None,
    start: int | None = None,
    stop: int | None = None,
) -> list[tuple[int, int, bool]]:
    regions: list[tuple[int, int, bool]] = []
    writable_filter = bool(writable)
    executable_filter = bool(executable)
    cow_filter = bool(copy_on_write)
    any_filter_requested = writable_filter or executable_filter or cow_filter
    address = 0
    while address < MAX_USER_ADDRESS:
        info = MEMORY_BASIC_INFORMATION64()
        result = kernel32.VirtualQueryEx(
            handle, ctypes.c_void_p(address), ctypes.byref(info), ctypes.sizeof(info)
        )
        if not result:
            break
        base = int(info.BaseAddress)
        size = int(info.RegionSize)
        if size <= 0:
            break
        protect = int(info.Protect)
        region_writable = bool(protect & WRITABLE)
        executable_page = bool(protect & (PAGE_EXECUTE | PAGE_EXECUTE_READ | PAGE_EXECUTE_READWRITE | PAGE_EXECUTE_WRITECOPY))
        cow_page = bool(protect & (PAGE_WRITECOPY | PAGE_EXECUTE_WRITECOPY))
        readable = bool(protect & READABLE) and not (protect & (PAGE_GUARD | PAGE_NOACCESS))
        if any_filter_requested:
            include = (
                (writable_filter and region_writable)
                or (executable_filter and executable_page)
                or (cow_filter and cow_page)
            )
        else:
            include = True
        if include and info.State == MEM_COMMIT and readable:
            if writable_only:
                include = bool(protect & WRITABLE)
            if include:
                region_start = base
                region_end = base + size
                if start is not None:
                    region_start = max(region_start, start)
                if stop is not None:
                    region_end = min(region_end, stop)
                if region_end > region_start:
                    regions.append((region_start, region_end - region_start, region_writable))
        next_address = base + size
        if next_address <= address:
            break
        address = next_address
    return regions


def normalize_type(value: Any) -> str:
    kind = str(value or "").strip().lower()
    if kind not in NUMERIC_TYPES and kind not in {"bytes", "string", "wstring"}:
        raise ValueError(f"不支持的数据类型: {value}")
    return kind


def coerce_value(kind: str, value: Any) -> Any:
    kind = normalize_type(kind)
    if kind in NUMERIC_TYPES:
        fmt, _size = NUMERIC_TYPES[kind]
        if fmt in {"<f", "<d"}:
            result: Any = float(value)
        elif isinstance(value, str):
            text = value.strip()
            if not text:
                raise ValueError("数值不能为空")
            result = int(text, 0)
        else:
            result = int(value)
        try:
            struct.pack(fmt, result)
        except (struct.error, ValueError) as exc:
            raise ValueError(f"数值超出 {kind} 范围") from exc
        return result
    if kind == "bytes":
        if isinstance(value, (bytes, bytearray)):
            return bytes(value)
        if isinstance(value, list):
            return bytes(int(item) & 0xFF for item in value)
        text = str(value or "").strip().replace(" ", "")
        if text.startswith("0x"):
            text = text[2:]
        try:
            return bytes.fromhex(text)
        except ValueError as exc:
            raise ValueError("字节值必须是十六进制串") from exc
    return str(value)


def pack_value(kind: str, value: Any) -> bytes:
    kind = normalize_type(kind)
    if kind in NUMERIC_TYPES:
        fmt, _size = NUMERIC_TYPES[kind]
        return struct.pack(fmt, coerce_value(kind, value))
    if kind == "bytes":
        return coerce_value("bytes", value)
    if kind == "string":
        return coerce_value(kind, value).encode("utf-8")
    return coerce_value(kind, value).encode("utf-16le")


def unpack_value(kind: str, data: bytes) -> Any:
    kind = normalize_type(kind)
    if kind not in NUMERIC_TYPES:
        if kind == "string":
            return data.decode("utf-8", errors="replace").rstrip("\x00")
        return data.decode("utf-16le", errors="replace").rstrip("\x00")
    fmt, size = NUMERIC_TYPES[kind]
    if len(data) < size:
        raise RuntimeError("读取内存长度不足")
    return struct.unpack(fmt, data[:size])[0]


def _scan_chunks(handle: int, regions: list[tuple[int, int, bool]], pattern: bytes):
    size = len(pattern)
    for base, region_size, _writable in regions:
        pos = base
        end = base + region_size
        while pos < end:
            length = min(SCAN_CHUNK, end - pos)
            extra = min(size - 1, end - (pos + length))
            buffer = read_chunk(handle, pos, length + extra)
            if len(buffer) < size:
                pos += length
                continue
            yield pos, length, buffer
            pos += length


def _target_pair(kind: str, mode: str, value: Any, value2: Any) -> tuple[Any, Any]:
    if mode in {"exact", "greater", "less"}:
        return coerce_value(kind, value), None
    if mode == "between":
        low = coerce_value(kind, value)
        high = coerce_value(kind, value2)
        return (low, high) if low <= high else (high, low)
    return None, None


def _compare_mask(values: Any, old_values: Any, mode: str, target: Any, target2: Any, negate: bool, np: Any):
    if mode == "exact":
        mask = values == target
    elif mode == "greater":
        mask = values > target
    elif mode == "less":
        mask = values < target
    elif mode == "between":
        mask = (values >= target) & (values <= target2)
    elif mode == "changed":
        mask = values != old_values
    elif mode == "unchanged":
        mask = values == old_values
    elif mode == "increased":
        mask = values > old_values
    elif mode == "decreased":
        mask = values < old_values
    else:
        raise ValueError(f"未知筛选方式: {mode}")
    return ~mask if negate else mask


def _match_scalar(mode: str, current: Any, old: Any, target: Any, target2: Any, negate: bool) -> bool:
    if mode == "exact":
        matched = current == target
    elif mode == "greater":
        matched = current > target
    elif mode == "less":
        matched = current < target
    elif mode == "between":
        matched = target <= current <= target2
    elif mode == "changed":
        matched = current != old
    elif mode == "unchanged":
        matched = current == old
    elif mode == "increased":
        matched = current > old
    elif mode == "decreased":
        matched = current < old
    else:
        raise ValueError(f"未知筛选方式: {mode}")
    return not matched if negate else matched


def scan_first(
    handle: int,
    regions: list[tuple[int, int, bool]],
    kind: str,
    value: Any,
    *,
    mode: str = "exact",
    value2: Any = None,
    negate: bool = False,
    fast: bool = True,
    alignment: int = 0,
    max_results: int | None = None,
    cancel: Any = None,
    on_results: Any = None,
    on_progress: Any = None,
) -> tuple[list[tuple[int, Any]], bool, bool]:
    kind = normalize_type(kind)
    if kind not in NUMERIC_TYPES:
        raise ValueError("扫描只支持数值类型")
    _fmt, size = NUMERIC_TYPES[kind]
    mode = str(mode or "exact").strip().lower()
    if mode not in {"exact", "greater", "less", "between"}:
        raise ValueError(f"首次扫描不支持筛选方式: {mode}")
    target, target2 = _target_pair(kind, mode, value, value2)
    step = alignment if alignment and alignment > 0 else size
    results: list[tuple[int, Any]] = []
    truncated = False
    cancelled = False
    total_bytes = sum(region_size for _, region_size, _ in regions)
    processed = 0
    if mode == "exact" and not negate and fast:
        pattern = pack_value(kind, target)
        for pos, length, buffer in _scan_chunks(handle, regions, pattern):
            if cancel is not None and cancel.is_set():
                cancelled = True
                break
            limit = min(length, len(buffer) - size + 1)
            start = 0
            batch: list[tuple[int, Any]] = []
            while start < limit:
                index = buffer.find(pattern, start, limit + size - 1)
                if index < 0:
                    break
                address = pos + index
                if address % step == 0:
                    results.append((address, target))
                    batch.append((address, target))
                    if max_results is not None and len(results) >= max_results:
                        truncated = True
                        break
                start = index + 1
            if batch and on_results is not None:
                on_results(batch)
            processed += length
            if on_progress is not None:
                on_progress(min(processed, total_bytes), total_bytes)
            if truncated:
                break
    else:
        import numpy as np

        dtype = np.dtype(DTYPES[kind])
        for base, region_size, _writable in regions:
            pos = base
            end = base + region_size
            while pos < end:
                if cancel is not None and cancel.is_set():
                    cancelled = True
                    break
                length = min(SCAN_CHUNK, end - pos)
                extra = min(size - 1, end - (pos + length))
                buffer = read_chunk(handle, pos, length + extra)
                if len(buffer) >= size:
                    first = ((pos + step - 1) // step) * step
                    max_start = min(pos + length, pos + len(buffer) - size + 1)
                    if first < max_start:
                        count = (max_start - 1 - first) // step + 1
                        values = np.ndarray(
                            shape=(count,),
                            dtype=dtype,
                            buffer=buffer,
                            offset=first - pos,
                            strides=(step,),
                        )
                        mask = _compare_mask(values, None, mode, target, target2, negate, np)
                        hits = np.flatnonzero(mask)
                        batch = []
                        for index in hits:
                            address = first + int(index) * step
                            current = values[int(index)]
                            current_value = current.item() if hasattr(current, "item") else current
                            results.append((address, current_value))
                            batch.append((address, current_value))
                            if max_results is not None and len(results) >= max_results:
                                truncated = True
                                break
                        if batch and on_results is not None:
                            on_results(batch)
                        if truncated:
                            break
                processed += length
                if on_progress is not None:
                    on_progress(min(processed, total_bytes), total_bytes)
                pos += length
            if cancelled or truncated:
                break
    if not cancelled and not truncated and on_progress is not None:
        on_progress(total_bytes, total_bytes)
    return results, truncated, cancelled


def scan_next(
    handle: int,
    kind: str,
    previous: list[tuple[int, Any]],
    mode: str,
    value: Any = None,
    *,
    value2: Any = None,
    negate: bool = False,
    max_results: int | None = None,
    cancel: Any = None,
    on_results: Any = None,
    on_progress: Any = None,
) -> tuple[list[tuple[int, Any]], bool, bool]:
    kind = normalize_type(kind)
    if kind not in NUMERIC_TYPES:
        raise ValueError("扫描只支持数值类型")
    fmt, size = NUMERIC_TYPES[kind]
    if mode not in {"exact", "changed", "unchanged", "increased", "decreased", "greater", "less", "between"}:
        raise ValueError(f"未知筛选方式: {mode}")
    target, target2 = _target_pair(kind, mode, value, value2)
    results: list[tuple[int, Any]] = []
    truncated = False
    cancelled = False
    total = len(previous)
    batch: list[tuple[int, Any]] = []
    for index, (address, old) in enumerate(previous):
        if cancel is not None and index % 256 == 0 and cancel.is_set():
            cancelled = True
            break
        raw = read_chunk(handle, address, size)
        if len(raw) < size:
            continue
        try:
            current = struct.unpack(fmt, raw[:size])[0]
        except struct.error:
            continue
        matched = _match_scalar(mode, current, old, target, target2, negate)
        if matched:
            results.append((address, current))
            batch.append((address, current))
            if max_results is not None and len(results) >= max_results:
                truncated = True
                break
        if len(batch) >= 512 and on_results is not None:
            on_results(batch)
            batch = []
        if on_progress is not None and index % 256 == 0:
            on_progress(index + 1, total)
    if batch and on_results is not None:
        on_results(batch)
    if not cancelled and on_progress is not None:
        on_progress(total, total)
    return results, truncated, cancelled


def snapshot_memory_file(
    handle: int,
    regions: list[tuple[int, int, bool]],
    *,
    max_bytes: int = 0,
    cancel: Any = None,
    on_progress: Any = None,
) -> tuple[Any, list[tuple[int, int, int]], int, bool, bool]:
    """Capture raw writable-memory chunks into a temporary file (no RAM snapshot cap)."""
    file = tempfile.TemporaryFile()
    chunks: list[tuple[int, int, int]] = []
    total = 0
    truncated = False
    cancelled = False
    total_bytes = sum(region_size for _, region_size, _ in regions)
    processed = 0
    try:
        for base, region_size, _writable in regions:
            pos = base
            end = base + region_size
            while pos < end:
                if cancel is not None and cancel.is_set():
                    cancelled = True
                    break
                if max_bytes and total >= max_bytes:
                    truncated = True
                    break
                length = min(SCAN_CHUNK, end - pos)
                if max_bytes:
                    length = min(length, max_bytes - total)
                if length <= 0:
                    truncated = True
                    break
                data = read_chunk(handle, pos, length)
                if data:
                    offset = file.tell()
                    file.write(data)
                    chunks.append((pos, len(data), offset))
                    total += len(data)
                if len(data) < length:
                    truncated = True
                pos += length
                processed += length
                if on_progress is not None:
                    on_progress(min(processed, total_bytes), total_bytes)
            if cancelled or (max_bytes and total >= max_bytes):
                break
        file.seek(0)
        return file, chunks, total, truncated, cancelled
    except Exception:
        file.close()
        raise


def compare_snapshot_file(
    handle: int,
    kind: str,
    file: Any,
    chunks: list[tuple[int, int, int]],
    mode: str,
    value: Any = None,
    *,
    value2: Any = None,
    negate: bool = False,
    max_results: int | None = None,
    cancel: Any = None,
    on_results: Any = None,
    on_details: Any = None,
    on_progress: Any = None,
) -> tuple[list[tuple[int, Any]], bool, bool]:
    kind = normalize_type(kind)
    if kind not in NUMERIC_TYPES:
        raise ValueError("未知值扫描只支持数值类型")
    if mode not in {"exact", "changed", "unchanged", "increased", "decreased", "greater", "less", "between"}:
        raise ValueError(f"未知筛选方式: {mode}")
    import numpy as np

    dtype = np.dtype(DTYPES[kind])
    size = dtype.itemsize
    target, target2 = _target_pair(kind, mode, value, value2)
    results: list[tuple[int, Any]] = []
    truncated = False
    cancelled = False
    total_bytes = sum(length for _, length, _ in chunks)
    processed = 0
    for base, length, offset in chunks:
        if cancel is not None and cancel.is_set():
            cancelled = True
            break
        file.seek(offset)
        old = file.read(length)
        if not old:
            continue
        align_offset = (-base) % size
        count = (len(old) - align_offset) // size
        if count <= 0:
            continue
        current = read_chunk(handle, base, len(old))
        current_count = (len(current) - align_offset) // size
        count = min(count, max(0, current_count))
        if count <= 0:
            continue
        old_values = np.frombuffer(old, dtype=dtype, count=count, offset=align_offset)
        new_values = np.frombuffer(current, dtype=dtype, count=count, offset=align_offset)
        mask = _compare_mask(new_values, old_values, mode, target, target2, negate, np)
        hits = np.flatnonzero(mask)
        if len(hits) == 0:
            processed += length
            if on_progress is not None:
                on_progress(min(processed, total_bytes), total_bytes)
            continue
        if max_results is not None:
            remaining = max_results - len(results)
            if len(hits) > remaining:
                hits = hits[:remaining]
                truncated = True
        batch: list[tuple[int, Any]] = []
        details: list[tuple[int, Any, Any]] = []
        for index in hits:
            address = base + align_offset + int(index) * size
            current_value = new_values[int(index)]
            value_now = current_value.item() if hasattr(current_value, "item") else current_value
            previous_value = old_values[int(index)]
            old_now = previous_value.item() if hasattr(previous_value, "item") else previous_value
            results.append((address, value_now))
            batch.append((address, value_now))
            details.append((address, old_now, value_now))
        if batch and on_results is not None:
            on_results(batch)
        if details and on_details is not None:
            on_details(details)
        processed += length
        if on_progress is not None:
            on_progress(min(processed, total_bytes), total_bytes)
        if max_results is not None and len(results) >= max_results:
            truncated = True
            break
    if not cancelled and not truncated and on_progress is not None:
        on_progress(total_bytes, total_bytes)
    return results, truncated, cancelled


def parse_aob(pattern: str) -> re.Pattern[bytes]:
    text = str(pattern or "").strip()
    if not text:
        raise ValueError("特征码不能为空")
    tokens = text.split()
    if len(tokens) == 1 and len(tokens[0]) % 2 == 0 and "?" not in tokens[0]:
        tokens = [tokens[0][i : i + 2] for i in range(0, len(tokens[0]), 2)]
    if len(tokens) > 4096:
        raise ValueError("特征码过长")
    parts: list[bytes] = []
    for token in tokens:
        if token in {"?", "??"}:
            parts.append(b".")
        elif len(token) == 2 and all(char in "0123456789abcdefABCDEF" for char in token):
            parts.append(re.escape(bytes([int(token, 16)])))
        else:
            raise ValueError(f"无效特征码片段: {token}")
    return re.compile(b"".join(parts), re.DOTALL)


def scan_aob(
    handle: int,
    regions: list[tuple[int, int, bool]],
    pattern: str,
    *,
    max_results: int | None = None,
    cancel: Any = None,
    on_results: Any = None,
    on_progress: Any = None,
) -> tuple[list[int], bool, bool]:
    compiled = parse_aob(pattern)
    size = len(compiled.pattern)
    results: list[int] = []
    truncated = False
    cancelled = False
    total_bytes = sum(region_size for _, region_size, _ in regions)
    processed = 0
    for pos, length, buffer in _scan_chunks(handle, regions, compiled.pattern):
        if cancel is not None and cancel.is_set():
            cancelled = True
            break
        limit = min(length, len(buffer) - size + 1)
        batch: list[int] = []
        for match in compiled.finditer(buffer):
            if match.start() >= limit:
                break
            results.append(pos + match.start())
            batch.append(pos + match.start())
            if max_results is not None and len(results) >= max_results:
                truncated = True
                break
        if batch and on_results is not None:
            on_results(batch)
        processed += length
        if on_progress is not None:
            on_progress(min(processed, total_bytes), total_bytes)
        if truncated:
            break
    if not cancelled and not truncated and on_progress is not None:
        on_progress(total_bytes, total_bytes)
    return results, truncated, cancelled


def _module_index(modules: list[dict[str, Any]]) -> tuple[list[int], list[dict[str, Any]]]:
    ordered = sorted(modules, key=lambda item: int(item["base"], 16) if isinstance(item["base"], str) else int(item["base"]))
    bases = [int(item["base"], 16) if isinstance(item["base"], str) else int(item["base"]) for item in ordered]
    return bases, ordered


def _module_for(address: int, bases: list[int], modules: list[dict[str, Any]]) -> dict[str, Any] | None:
    index = bisect.bisect_right(bases, address) - 1
    if index < 0:
        return None
    module = modules[index]
    base = bases[index]
    size = int(module.get("size", 0))
    return module if base <= address < base + size else None


def _pointer_candidates_from_chunk(
    values: Any,
    chunk_address: int,
    nodes: dict[int, dict[str, Any]],
    sorted_nodes: list[int],
    max_offset: int,
    *,
    use_numpy: bool,
) -> list[tuple[int, int, dict[str, Any]]]:
    """Return (slot_address, pointer_value, node) matches with value in [node-max_offset, node]."""
    matches: list[tuple[int, int, dict[str, Any]]] = []
    if not sorted_nodes:
        return matches
    if use_numpy:
        import numpy as np

        node_array = np.array(sorted_nodes, dtype=np.uint64)
        max_node = int(node_array[-1])
        valid_mask = values <= max_node
        v = values[valid_mask]
        positions = np.flatnonzero(valid_mask)
        if not len(v):
            return matches
        left = np.searchsorted(node_array, v, side="left")
        right = np.searchsorted(node_array, v + np.uint64(max_offset), side="right")
        hit = right > left
        for index in np.flatnonzero(hit):
            value = int(v[index])
            slot = chunk_address + int(positions[index]) * 8
            for node_index in range(int(left[index]), int(right[index])):
                node = nodes[int(node_array[node_index])]
                matches.append((slot, value, node))
    else:
        for index, value in enumerate(values):
            value = int(value)
            left = bisect.bisect_left(sorted_nodes, value)
            right = bisect.bisect_right(sorted_nodes, value + max_offset)
            if right <= left:
                continue
            slot = chunk_address + index * 8
            for node_address in sorted_nodes[left:right]:
                matches.append((slot, value, nodes[node_address]))
    return matches


def pointer_scan(
    handle: int,
    regions: list[tuple[int, int, bool]],
    modules: list[dict[str, Any]],
    target_address: int,
    *,
    max_depth: int = 3,
    max_offset: int = 0x1000,
    max_results: int | None = None,
    max_nodes: int | None = None,
    max_scan_bytes: int = 0,
    cancel: Any = None,
    on_results: Any = None,
    on_progress: Any = None,
    include_chains: bool = True,
) -> dict[str, Any]:
    """Reverse pointer scan from target address back into module static memory."""
    try:
        import numpy as np  # noqa: F401

        use_numpy = True
    except Exception:
        use_numpy = False
    bases, ordered_modules = _module_index(modules)
    results: list[dict[str, Any]] = []
    seen_results: set[tuple[str, int, tuple[int, ...]]] = set()
    nodes: dict[int, dict[str, Any]] = {
        int(target_address): {"address": int(target_address), "offsets": []}
    }
    truncated = False
    cancelled = False
    scanned_bytes = 0
    total_hint = (
        max_scan_bytes
        if max_scan_bytes > 0
        else sum(region_size for _, region_size, _ in regions) * max_depth
    )
    for _depth in range(1, max_depth + 1):
        if cancel is not None and cancel.is_set():
            cancelled = True
            break
        if not nodes:
            break
        sorted_nodes = sorted(nodes)
        next_nodes: dict[int, dict[str, Any]] = {}
        for base, region_size, _writable in regions:
            pos = (base + 7) & ~7
            end = base + region_size
            while pos + 8 <= end:
                if cancel is not None and cancel.is_set():
                    cancelled = True
                    break
                if max_scan_bytes > 0 and scanned_bytes >= max_scan_bytes:
                    truncated = True
                    break
                length = min(POINTER_CHUNK, end - pos)
                length -= length % 8
                if length < 8:
                    break
                buffer = read_chunk(handle, pos, length)
                usable = len(buffer) - (len(buffer) % 8)
                if usable < 8:
                    pos += length
                    continue
                raw = buffer[:usable]
                scanned_bytes += usable
                if use_numpy:
                    import numpy as np

                    values = np.frombuffer(raw, dtype="<u8")
                    matches = _pointer_candidates_from_chunk(
                        values, pos, nodes, sorted_nodes, max_offset, use_numpy=True
                    )
                else:
                    qwords = array("Q")
                    qwords.frombytes(raw)
                    matches = _pointer_candidates_from_chunk(
                        qwords, pos, nodes, sorted_nodes, max_offset, use_numpy=False
                    )
                for slot, value, node in matches:
                    tail = node["offsets"]
                    offsets = [int(node["address"]) - int(value)] + list(tail)
                    module = _module_for(slot, bases, ordered_modules)
                    if module is not None:
                        module_base = int(module["base"], 16) if isinstance(module["base"], str) else int(module["base"])
                        key = (str(module["name"]), slot - module_base, tuple(offsets))
                        if key not in seen_results:
                            seen_results.add(key)
                            chain = {
                                "module": str(module["name"]),
                                "offset": hex(slot - module_base),
                                "offsets": [hex(offset) for offset in offsets],
                                "depth": len(offsets),
                            }
                            results.append(chain)
                            if on_results is not None:
                                on_results(chain)
                            if max_results is not None and len(results) >= max_results:
                                truncated = True
                                break
                    if (max_nodes is None or len(next_nodes) < max_nodes) and slot not in next_nodes:
                        next_nodes[slot] = {"address": slot, "offsets": offsets}
                if max_results is not None and len(results) >= max_results:
                    break
                pos += length
                if on_progress is not None:
                    on_progress(scanned_bytes, total_hint)
            if cancelled or truncated:
                break
        if cancelled or truncated:
            break
        nodes = next_nodes
    results.sort(key=lambda item: (item["depth"], item["module"].lower(), int(item["offset"], 16)))
    if on_progress is not None and not cancelled:
        on_progress(scanned_bytes, total_hint)
    return {
        "chains": results if include_chains else [],
        "count": len(results),
        "scannedBytes": scanned_bytes,
        "truncated": truncated,
        "cancelled": cancelled,
    }
