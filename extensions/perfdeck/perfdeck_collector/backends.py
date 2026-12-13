"""Lazily-imported wrappers around HappyPerf's Android / iOS / Windows collectors."""

from __future__ import annotations

import re
import sys
import time
from pathlib import Path
from typing import Any, Callable

from .model import Session

# 聚合 key 自己不产生样本：开启后上游按核/按计数器产出 `cpu_core:CPU Core Usage:Core 0` 这类样本。
# CPU 各核占用/频率面板会按前缀展开；GPU counter 需要设备先上报计数器分组，暂不暴露。
_DYNAMIC_AGGREGATES = {"cpu_core", "cpu_freq"}
_HIDDEN = {
    "android": {"gpu_counter"},
    "ios": set(),
    "windows": set(),
}
_PID_IN_DISPLAY = re.compile(r"\((\d+)\)\s*$")


def _adapter_class(platform: str) -> Any:
    if platform == "android":
        from devices.android import AndroidAdapter

        return AndroidAdapter
    if platform == "ios":
        from devices.ios import IOSAdapter

        return IOSAdapter
    if platform == "windows":
        from devices.windows import WindowsAdapter

        return WindowsAdapter
    raise ValueError(f"不支持的平台: {platform}")


def supported_platforms() -> list[str]:
    platforms = ["android"]
    try:
        import pymobiledevice3  # noqa: F401

        platforms.append("ios")
    except Exception:
        pass
    if sys.platform == "win32":
        platforms.append("windows")
    return platforms


def _android_aliases() -> dict[str, list[str]]:
    """硬件序列号 → adb 序列号（无线设备的 adb 序列号是 ip:port，和 HappyPerf 的设备 id 不同）。"""
    aliases: dict[str, list[str]] = {}
    try:
        from devices.android import utils

        client = utils.get_ppadb_client()
        if client is None:
            return aliases
        ready = set(utils.list_ready_adb_serials())
        for device in client.devices():
            serial = getattr(device, "serial", "") or ""
            if serial not in ready:
                continue
            try:
                hardware = utils.get_device_serial_no_from_properties(device) if utils.is_device_wifi_connected(device) else serial
            except Exception:
                continue
            if hardware and hardware != serial:
                aliases.setdefault(hardware, []).append(serial)
    except Exception:
        pass
    return aliases


def list_devices() -> list[dict[str, Any]]:
    devices: list[dict[str, Any]] = []
    android_aliases = _android_aliases() if "android" in supported_platforms() else {}
    for platform in supported_platforms():
        try:
            adapter_cls = _adapter_class(platform)
            for device in adapter_cls.list_devices():
                devices.append(
                    {
                        "id": str(device.device_id),
                        "platform": platform,
                        "name": str(device.model or device.name or device.device_id),
                        "model": str(device.model or ""),
                        "brand": str(device.brand or ""),
                        "wifi": bool(device.is_wifi),
                        "aliases": android_aliases.get(str(device.device_id), []) if platform == "android" else [],
                    }
                )
        except Exception:
            # 某一端缺依赖/没设备不影响其他平台。
            continue
    return devices


def list_apps(device_id: str, platform: str) -> list[dict[str, Any]]:
    if platform == "android":
        return _android_apps(device_id)
    if platform == "ios":
        adapter_cls = _adapter_class("ios")
        adapter = adapter_cls(device_id=device_id, config={"metrics": [], "test_mode": "usb"})
        try:
            return [{"id": entry.id, "name": entry.name} for entry in adapter.get_package_list()]
        finally:
            try:
                adapter.shutdown()
            except Exception:
                pass
    raise ValueError("PC 进程请在进程列表里选择")


def list_processes(device_id: str) -> list[dict[str, Any]]:
    if sys.platform != "win32":
        raise RuntimeError("PC 性能采集只能在 Windows 宿主上运行")
    adapter_cls = _adapter_class("windows")
    adapter = adapter_cls(device_id=device_id, config={})
    try:
        entries = adapter.get_package_list()
    finally:
        try:
            adapter.shutdown()
        except Exception:
            pass
    processes = []
    for entry in entries:
        display = str(entry.id or "").strip()
        if not display:
            continue
        match = _PID_IN_DISPLAY.search(display)
        processes.append(
            {
                "id": display,
                "name": entry.name or display,
                "pid": int(match.group(1)) if match else 0,
            }
        )
    processes.sort(key=lambda item: (item["name"].lower(), item["id"].lower()))
    return processes


def _android_apps(device_id: str) -> list[dict[str, Any]]:
    from devices.android import utils

    client = utils.get_ppadb_client()
    if client is None:
        raise RuntimeError("无法连接 ADB 服务（adb server 未启动）")
    ready = set(utils.list_ready_adb_serials())
    target = None
    for device in client.devices():
        serial = getattr(device, "serial", "") or ""
        if serial not in ready:
            continue
        if serial == device_id:
            target = device
            break
        try:
            if utils.get_device_serial_no_from_properties(device) == device_id:
                target = device
                break
        except Exception:
            continue
    if target is None:
        raise RuntimeError(f"设备 {device_id} 未连接或 adb 不可用")
    raw = target.shell("pm list packages") or ""
    packages = []
    for line in str(raw).splitlines():
        line = line.strip()
        if line.startswith("package:"):
            name = line[len("package:") :].strip()
            if name:
                packages.append(name)
    packages.sort(key=str.lower)
    return [{"id": name, "name": ""} for name in packages]


def metric_defs(platform: str, mode: str) -> list[dict[str, Any]]:
    from metric import MetricRegistry

    defaults = set(MetricRegistry.default_metrics_for_platform_and_mode(platform, mode))
    hidden = _HIDDEN.get(platform, set())
    defs: list[dict[str, Any]] = []
    for item in MetricRegistry.get_static_defs_for_platform(platform):
        if item.supported_modes is not None and mode not in item.supported_modes:
            continue
        if item.chart_type.value != "series":
            # 截图/分组控制没有曲线；预览在后续版本接入。
            continue
        if item.key in hidden:
            continue
        dynamic = item.key in _DYNAMIC_AGGREGATES
        defs.append(
            {
                "key": item.key,
                "label": item.label,
                "unit": item.unit,
                "group": item.group,
                "csvColumn": item.csv_column,
                "chart": item.chart_type.value,
                # 各核曲线很多，默认不开；用户勾选后才采。
                "default": item.key in defaults and not dynamic,
                "dynamic": dynamic,
            }
        )
    return defs


def default_metrics(platform: str, mode: str) -> list[str]:
    from metric import MetricRegistry

    return list(MetricRegistry.default_metrics_for_platform_and_mode(platform, mode))


def filter_metrics(platform: str, metrics: list[str], mode: str) -> list[str]:
    from metric import MetricRegistry

    return list(MetricRegistry.filter_metrics_for_platform(platform, metrics, mode))


def _start_ios(
    session: Session,
    run_config: dict[str, Any],
    adapter_cls: Any,
    on_samples: Callable[[list[Any]], None],
    on_screenshot: Callable[[str, int], None],
    set_stage: Callable[[str, int], None],
) -> Any:
    # iOS 的无线连接（配对/IP/隧道）属于平台设备层；插件不自己建 WiFi 隧道。
    if session.mode == "wifi":
        raise RuntimeError(
            "iOS 无线采集由平台设备层负责：插件不自行做 WiFi 配对或建隧道。"
            "请等平台把已连接的会话交给插件后再采集"
        )
    set_stage("连接设备", 10)
    adapter = adapter_cls(device_id=session.device_id, config=run_config)
    adapter.set_process_data_callback(on_samples)
    adapter.set_screenshot_ui_callback(on_screenshot)
    set_stage("初始化设备", 20)
    adapter.init_device()
    set_stage("启动采集", 70)
    adapter.start_collection()
    return adapter


def start(
    session: Session,
    on_samples: Callable[[list[Any]], None],
    on_screenshot: Callable[[str, int], None],
    set_stage: Callable[[str, int], None],
) -> Any:
    """初始化设备并开始采集；返回 HappyPerf adapter。"""
    from metric import MetricRegistry

    platform = session.platform
    adapter_cls = _adapter_class(platform)
    registry = MetricRegistry.get_instance()
    registry.register(registry.get_static_defs_for_platform(platform))

    run_config: dict[str, Any] = {
        "case_name": session.case_name,
        "device_id": session.device_id,
        "platform": platform,
        "duration_seconds": 0.0,
        "metrics": list(session.metrics),
        "package": session.package,
        "pid": None,
        "test_mode": session.mode,
        "output_dir": session.output_dir,
        "session_id": session.id,
        "run_forever": True,
    }
    if platform == "windows":
        match = _PID_IN_DISPLAY.search(session.package or "")
        if not match:
            raise ValueError("PC 进程格式应为「进程名(pid)」；请从进程列表重新选择")
        run_config["pid"] = int(match.group(1))
    if platform == "ios":
        from .ios_userspace import install

        install()
        try:
            return _start_ios(session, run_config, adapter_cls, on_samples, on_screenshot, set_stage)
        except Exception as exc:
            raise RuntimeError(f"iOS 采集启动失败（手机需解锁亮屏）：{exc}") from exc
    set_stage("连接设备", 10)
    adapter = adapter_cls(device_id=session.device_id, config=run_config)
    adapter.set_process_data_callback(on_samples)
    adapter.set_screenshot_ui_callback(on_screenshot)
    set_stage("初始化设备", 20)
    adapter.init_device()
    set_stage("启动采集", 70)
    adapter.start_collection()
    return adapter


def stop(adapter: Any) -> None:
    if adapter is None:
        return
    try:
        adapter.stop_collection()
    finally:
        try:
            adapter.disconnect()
        except Exception:
            pass
        close_tunnels()


def close_tunnels() -> None:
    """采集线程/宿主退出时兜底关闭 iOS userspace 隧道，避免手机侧残留连接。"""
    try:
        from .ios_userspace import close_current_sync

        close_current_sync()
    except Exception:
        pass


def export(adapter: Any) -> None:
    if adapter is None:
        raise RuntimeError("采集会话已结束，无法导出")
    adapter.export_for_automation()


def export_paths(session: Session) -> tuple[str | None, str | None]:
    output = Path(session.output_dir)
    csv_path = output / f"{session.case_name}.csv"
    zip_path = output / f"{session.case_name}_screenshot.zip"
    return (
        str(csv_path) if csv_path.is_file() else None,
        str(zip_path) if zip_path.is_file() else None,
    )


def collection_error(adapter: Any) -> str | None:
    if adapter is None:
        return None
    try:
        failed = bool(getattr(adapter, "has_collection_failed", lambda: False)())
    except Exception:
        failed = False
    if not failed:
        return None
    try:
        detail = getattr(adapter, "get_collection_error", lambda: None)()
    except Exception:
        detail = None
    return str(detail or "采集线程已退出")


def now_ns() -> int:
    return int(time.time_ns())
