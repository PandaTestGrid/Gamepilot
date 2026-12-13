"""Android 设备描述 / 发现：类型判定、状态映射、分辨率与多屏解析、adb 查询原语。

从 `android.py` 拆出（行为零变化）：这里只做「一台 Android 设备 / 一块屏是什么」：

- 设备描述纯函数：`classify_kind` / `make_device_id` / `make_uri` / `friendly_name` / `device_info`；
- `wm size` 与 `dumpsys` 解析：`parse_wm_size` / `parse_surfaceflinger_displays` /
  `parse_display_infos` / `parse_top_apps` / `merge_displays`；
- 多屏模型与列表展开：`DisplayInfo` / `make_display_uri` / `display_devices`；
- adb 查询原语：`_adb_binary` / `_adb_shell` / `_query_resolution`（失败各自降级，不抛异常）；
- 本机模拟器端口探测与补连：`emulator_ports_to_connect` / `connect_local_emulators`；
- 设备扫描编排：`discover()`。

`android.py` 保留 `AndroidController`，并把本模块的全部历史模块级名显式 re-export
（测试会直接 `android.xxx` 读取 / monkeypatch；`android_discovery.py`、`env_report.py`
也从 `android` 命名空间取这些函数）。
"""

from __future__ import annotations

import logging
import re
from dataclasses import dataclass
from typing import Any

from .base import (
    KIND_ANDROID,
    KIND_EMULATOR,
    STATUS_DISCOVERED,
    STATUS_FAILED,
    DeviceInfo,
    Size,
)
from .proc import run_capture

logger = logging.getLogger("gamepilot.devices.android_catalog")


_EMULATOR_HINTS = ("emulator-", "127.0.0.1", "localhost", "mumu", "ldplayer", "nox", "bluestacks", "emulator")

# adb state → (status, error, suggested_fix)
_STATE_MAP = {
    "unauthorized": (
        STATUS_FAILED,
        "未授权：设备上未确认 USB 调试",
        "在手机上点「允许 USB 调试」（勾选「一律允许」），然后重新检测",
    ),
    "offline": (
        STATUS_FAILED,
        "设备离线（adb 连接已断）",
        "重插 USB 或执行 `adb reconnect`，无线调试请确认同一网络",
    ),
    "bootloader": (STATUS_FAILED, "设备处于 bootloader 模式", "退出 fastboot 进入系统后再连接"),
}


def classify_kind(serial: str, model: str = "", product: str = "") -> str:
    """模拟器 vs 真机：串口名/型号里出现模拟器特征即判为模拟器。"""
    haystack = f"{serial} {model} {product}".lower()
    if any(hint in haystack for hint in _EMULATOR_HINTS):
        return KIND_EMULATOR
    return KIND_ANDROID


def make_device_id(serial: str) -> str:
    """稳定 id：同一台设备在多次扫描之间保持不变（UI 靠它做选中/记忆）。"""
    return f"android:{serial}"


def make_uri(serial: str) -> str:
    return f"Android:///?serial={serial}"


def friendly_name(serial: str, model: str = "", product: str = "") -> str:
    """优先展示人能认出的型号名，拿不到才退回 serial。"""
    pretty = (model or product).replace("_", " ").strip()
    return pretty or serial


def device_info(serial: str, state: str, tags: dict[str, str]) -> DeviceInfo:
    """ADB 列表 / track-devices 共用的状态映射，不执行设备命令。"""
    model = str(tags.get("model", "") or "")
    product = str(tags.get("product", "") or "")
    info = DeviceInfo(
        id=make_device_id(serial),
        uri=make_uri(serial),
        name=friendly_name(serial, model, product),
        kind=classify_kind(serial, model, product),
        status=STATUS_DISCOVERED,
        serial=serial,
        model=model or None,
        product=product or None,
    )
    if state != "device":
        info.status, info.error, info.suggested_fix = _STATE_MAP.get(
            state, (STATUS_FAILED, f"adb 状态异常: {state}", "重新插拔设备或重启 adb server")
        )
    return info


def parse_wm_size(output: str) -> Size | None:
    """解析 `adb shell wm size` 的输出。

    常见形式：`Physical size: 1080x1920`；部分 ROM 还有 `Override size: 720x1280`，
    后者才是当前实际分辨率，优先级更高。
    """
    override = re.search(r"Override size:\s*(\d+)\s*x\s*(\d+)", output)
    physical = re.search(r"Physical size:\s*(\d+)\s*x\s*(\d+)", output)
    match = override or physical
    if not match:
        return None
    return (int(match.group(1)), int(match.group(2)))


# `dumpsys SurfaceFlinger --display-id`：
#   Display 4619827144452474627 (HWC display 3): port=3 pnpId=GGL displayName="mumuscreen003"
_SF_DISPLAY_RE = re.compile(r'Display\s+(\d+)\s+\(HWC display \d+\):.*?displayName="([^"]*)"')
# `dumpsys display` 的 `mBaseDisplayInfo=DisplayInfo{"名字", displayId N, … real W x H, … uniqueId "local:物理id", …}`
# 只认 mBaseDisplayInfo：mOverrideDisplayInfo 是旋转后的尺寸，会把宽高反过来。
_DISPLAY_INFO_RE = re.compile(
    r'mBaseDisplayInfo=DisplayInfo\{"([^"]*)",\s*displayId\s+(\d+),.*?real\s+(\d+)\s+x\s+(\d+).*?uniqueId\s+"local:(\d+)"'
)
# `dumpsys activity activities`：`Display #4 (activities from top to bottom):` 之后跟 topResumedActivity
_ACTIVITY_DISPLAY_RE = re.compile(r"^\s*Display #(\d+) \(activities", re.MULTILINE)
_TOP_ACTIVITY_RE = re.compile(r"topResumedActivity=ActivityRecord\{[^}]*?\s([A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)+)/")


@dataclass
class DisplayInfo:
    """一块能单独抓屏的 Android 屏（模拟器里一个标签页一块）。"""

    id: int  # 逻辑 display id：界面上显示的"屏号"，也是 scrcpy 的 display_id
    name: str  # 屏名（mumuscreen003 / 内置屏幕）
    physical_id: int | None = None  # 物理 id：逻辑屏号重排后仍靠它认同一块屏
    size: Size | None = None
    top_app: str | None = None  # 这块屏最上层应用的包名（给用户认屏用）
    primary: bool = False

    @property
    def label(self) -> str:
        return f"屏{self.id}（{self.name}）" if self.name else f"屏{self.id}"


def parse_surfaceflinger_displays(output: str) -> list[tuple[int, str]]:
    """`dumpsys SurfaceFlinger --display-id` → [(物理 id, 屏名)]，顺序即屏幕顺序。"""
    return [(int(match.group(1)), match.group(2)) for match in _SF_DISPLAY_RE.finditer(output)]


def parse_display_infos(output: str) -> dict[int, tuple[int, str, Size]]:
    """`dumpsys display` → {物理 id: (逻辑 id, 屏名, 尺寸)}。

    用物理 id 做键：SurfaceFlinger 叫它 mumuscreen000，DisplayManager 叫它"内置屏幕"——
    名字对不上，只有 uniqueId 里的物理 id 是两边都有的。
    """
    found: dict[int, tuple[int, str, Size]] = {}
    for match in _DISPLAY_INFO_RE.finditer(output):
        name, logical, width, height, physical = match.groups()
        found[int(physical)] = (int(logical), name, (int(width), int(height)))
    return found


def parse_top_apps(output: str) -> dict[int, str]:
    """`dumpsys activity activities` → {逻辑 display id: 最上层应用包名}。"""
    tops: dict[int, str] = {}
    current: int | None = None
    for line in output.splitlines():
        head = _ACTIVITY_DISPLAY_RE.match(line)
        if head:
            current = int(head.group(1))
            continue
        if current is None or current in tops:
            continue
        top = _TOP_ACTIVITY_RE.search(line)
        if top:
            tops[current] = top.group(1)
    return tops


def merge_displays(surfaceflinger: str, display: str = "", activities: str = "") -> list[DisplayInfo]:
    """三份 dumpsys 拼出「有实际窗口、能单独连的屏」列表（纯函数）。

    SurfaceFlinger 会把 MuMu 预留的空屏槽也报出来；只有 activity 已落到该屏，
    才算一个打开的应用窗口。主屏即使没有前台应用也始终保留。
    非 MuMu 的外接屏没有这个预留槽行为，不用 activity 过滤。
    """
    infos = parse_display_infos(display)
    tops = parse_top_apps(activities)
    out: list[DisplayInfo] = []
    for index, (physical, name) in enumerate(parse_surfaceflinger_displays(surfaceflinger)):
        entry = infos.get(physical)
        logical = 0  # 第一块（port=0）永远是主屏
        logical_name = name
        size: Size | None = None
        if entry is not None:
            logical, logical_name, size = entry
        elif index != 0:
            # DisplayManager 没登记这块屏：没有逻辑 id 就没法在界面上选它，跳过
            continue
        if logical != 0 and (name or logical_name).lower().startswith("mumuscreen") and logical not in tops:
            # MuMu 预分配了 display，但空槽没有 Activity，也不会有 scrcpy 首帧。
            # 旧实现把每个槽位当成窗口，因此无论打开几个都固定返回三块黑屏。
            continue
        out.append(
            DisplayInfo(
                id=logical,
                name=name or logical_name,
                physical_id=physical,
                size=size,
                top_app=tops.get(logical),
                primary=logical == 0,
            )
        )
    # 按屏号排序（SurfaceFlinger 是按 port 报的，跟屏号不一定同序），主屏在最前
    out.sort(key=lambda item: item.id)
    return out


def _adb_binary() -> str:
    """adb 可执行文件：adbutils 的查找顺序（环境变量 → 系统 PATH → 自带），都没有才退回裸 "adb"。

    退回裸 "adb" 意味着这台机器**一个 adb 都没有**：调用会以 FileNotFoundError 失败、
    被各调用方当成"设备不可用"静默降级。所以这里第一次退回就 warning 一次，别让它无声无息。
    """
    try:
        import adbutils

        return str(adbutils.adb_path())
    except Exception as exc:
        import shutil

        found = shutil.which("adb")
        if found is None:
            _warn_adb_once(
                "no-adb",
                "这台机器找不到 adb（自带的那份被删/隔离，PATH 上也没有）：设备会扫不到。（%s）",
                exc,
            )
            return "adb"
        return found


#: 已经提醒过的 adb 子命令（"同一条命令只喊一次"，坏机器上别刷屏）
_ADB_WARNED: set[str] = set()
#: 超过这个秒数就记一条 warning：adb 正常是几十毫秒，慢成这样基本就是被拦/被抢端口/设备无响应
ADB_SLOW_SECONDS = 3.0


def _warn_adb_once(key: str, message: str, *args: Any) -> None:
    if key in _ADB_WARNED:
        logger.debug(message, *args)
        return
    _ADB_WARNED.add(key)
    logger.warning(message, *args)


def _adb_shell(serial: str, *args: str) -> str | None:
    """跑一次 `adb -s <serial> shell …`；失败返回 None（调用方各自降级）。"""
    import time

    command = [_adb_binary(), "-s", serial, "shell", *args]
    started = time.monotonic()
    try:
        result = run_capture(command, timeout=15)
    except Exception as exc:
        # 以前这里只有 debug：INFO 级别的日志里什么都看不到，"引擎卡住/超时"就成了无头案
        _warn_adb_once(
            f"timeout:{args[0] if args else ''}",
            "adb 命令超时(>15s): adb -s %s shell %s（adb 被杀软拦、5037 被别人占、手机无响应都会这样）: %s",
            serial,
            " ".join(args),
            exc,
        )
        return None
    elapsed = time.monotonic() - started
    if elapsed >= ADB_SLOW_SECONDS:
        _warn_adb_once(
            f"slow:{args[0] if args else ''}",
            "adb 命令很慢(%.1fs): adb -s %s shell %s（正常是几十毫秒）",
            elapsed,
            serial,
            " ".join(args),
        )
    if result.returncode != 0:
        _warn_adb_once(
            f"exit:{args[0] if args else ''}",
            "adb shell %s 退出码 %s: %s",
            " ".join(args),
            result.returncode,
            result.stderr.strip()[:200],
        )
        return None
    return result.stdout


def list_displays(serial: str) -> list[DisplayInfo]:
    """列出一台设备能单独抓的屏。**不抛异常**：拿不到就当成"只有主屏"。"""
    surfaceflinger = _adb_shell(serial, "dumpsys", "SurfaceFlinger", "--display-id") or ""
    entries = parse_surfaceflinger_displays(surfaceflinger)
    if len(entries) <= 1:
        # 普通手机走到这就结束了（一次 adb 调用）；有多块屏才继续查（两次）
        return merge_displays(surfaceflinger)
    display_dump = _adb_shell(serial, "dumpsys", "display") or ""
    activity_dump = _adb_shell(serial, "dumpsys", "activity", "activities") or ""
    return merge_displays(surfaceflinger, display_dump, activity_dump)


def make_display_uri(serial: str, display: int, physical: int | None = None) -> str:
    """`display` 给 scrcpy 选当前逻辑屏，`physical` 给会话一个不会随标签页重排变化的身份。"""
    uri = f"Android:///?serial={serial}&display={display}"
    return f"{uri}&physical={physical}" if physical is not None else uri


def display_devices(serial: str, base: DeviceInfo, displays: list[DisplayInfo]) -> list[DeviceInfo]:
    """只把已打开的附屏展开成设备列表里的一行（主屏沿用原来那一行）。

    纯函数：单测直接构造 displays 喂进来，不需要真机。
    """
    extra: list[DeviceInfo] = []
    for display in displays:
        if display.primary or (display.name.lower().startswith("mumuscreen") and not display.top_app):
            # 防止其他调用方直接传入预留屏槽，绕过 merge_displays 的过滤。
            continue
        name = f"{base.name} · 屏{display.id}"
        if display.top_app:
            # 包名放前面：设备行是截断显示的，放后面会被截掉（这条是给用户认屏的主要线索）
            name = f"{name} · {display.top_app}"
        elif display.name:
            name = f"{name}（{display.name}）"
        extra.append(
            DeviceInfo(
                # MuMu 关闭/打开标签页会重新分配逻辑 id；物理 id 才是这块窗口的稳定身份。
                id=f"{base.id}:{display.physical_id if display.physical_id is not None else display.id}",
                uri=make_display_uri(serial, display.id, display.physical_id),
                name=name,
                kind=base.kind,
                status=base.status,
                serial=serial,
                model=base.model,
                product=base.product,
                resolution=display.size,
            )
        )
    return extra


# Windows 上的主流模拟器**不会**自动出现在 `adb devices` 里（只有 AVD 的 `emulator-5554` 会），
# 必须先 `adb connect 127.0.0.1:<端口>`。不做这步，MuMu / 雷电 / 夜神开着也"识别不到模拟器"。
_MUMU12_PORTS: tuple[int, ...] = tuple(16384 + 32 * index for index in range(8))  # MuMu 12 多开：16384 + 32n
_EMULATOR_ADB_PORTS: tuple[int, ...] = (
    *_MUMU12_PORTS,
    7555,  # MuMu 6 / MuMu 12 的兼容端口
    5555,  # 雷电 / BlueStacks / MuMu 的兼容端口
    62001,  # 夜神
    62025,
    21503,  # 逍遥
    21513,
)
# MuMu 12 会同时监听 16384 / 7555 / 5555 指向**同一台**模拟器：
# 只要 16384 系有一个开着，就不再去连这两个别名，否则同一台模拟器会在列表里出现三次。
_MUMU12_ALIAS_PORTS = frozenset({7555, 5555})


def _port_open(port: int, host: str = "127.0.0.1", timeout: float = 0.15) -> bool:
    """本机端口是否在监听（回环探测，几乎不耗时）。"""
    import socket

    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


def emulator_ports_to_connect(listed_serials: set[str], is_open: Any = _port_open) -> list[int]:
    """哪些模拟器端口需要补一次 `adb connect`（纯函数 + 可注入探测，便于单测）。

    - 端口没在监听 → 模拟器没开，跳过；
    - `127.0.0.1:<端口>` 或 `emulator-<端口-1>`（雷电/AVD 的自动注册名）已在 adb 列表里 → 已连，跳过；
    - MuMu 12 的别名端口（7555/5555）在 16384 系已开时跳过，避免同一台模拟器重复出现。
    """
    opened = [port for port in _EMULATOR_ADB_PORTS if is_open(port)]
    if any(port in _MUMU12_PORTS for port in opened):
        opened = [port for port in opened if port not in _MUMU12_ALIAS_PORTS]
    wanted: list[int] = []
    for port in opened:
        if f"127.0.0.1:{port}" in listed_serials or f"emulator-{port - 1}" in listed_serials:
            continue
        wanted.append(port)
    return wanted


def connect_local_emulators(client: Any, listed_serials: set[str], is_open: Any = None) -> bool:
    """给没出现在 adb 里的本机模拟器补 `adb connect`；返回是否新连上了至少一台。"""
    connected = False
    # `is_open` 的默认值要在调用时取 `_port_open`：写成默认参数会在 def 时就绑定，
    # 单测 monkeypatch 换探测函数就失效了。
    for port in emulator_ports_to_connect(listed_serials, is_open or _port_open):
        address = f"127.0.0.1:{port}"
        try:
            answer = str(client.connect(address, timeout=3))
        except Exception as exc:  # 连不上不是错误：端口可能只是被别的程序占着
            logger.debug("adb connect %s 失败: %s", address, exc)
            continue
        logger.info("adb connect %s → %s", address, answer)
        if answer.lower().startswith(("connected to", "already connected")):
            connected = True
    return connected


def discover(include_resolution: bool = True) -> list[DeviceInfo]:
    """扫描当前通过 adb 连接的设备。**不抛异常**：adb 不可用时返回空列表。"""
    try:
        import adbutils
    except ImportError:  # pragma: no cover - 依赖缺失时不该让整个扫描失败
        logger.warning("未安装 adbutils，跳过 Android 扫描")
        return []

    # 第一次扫设备时把"这台机器的 adb 环境"写进日志：别人电脑上引擎 timeout、
    # 日志里却什么都没有，就是缺这一条（自带的 adb 被杀软拦 / 5037 被别人占 / 手机没授权）
    from .env_report import log_once

    log_once()

    devices: list[DeviceInfo] = []
    try:
        client = adbutils.AdbClient()
        entries = client.list(extended=True)
        # 本机模拟器（MuMu/雷电/夜神…）要先 adb connect 才会出现；补连后重新列一次
        if connect_local_emulators(client, {entry.serial for entry in entries}):
            entries = client.list(extended=True)
    except Exception as exc:  # adb server 没起来 / 未安装
        logger.warning("adb 列表获取失败: %s", exc)
        return []

    for entry in entries:
        serial = entry.serial
        state = entry.state or "unknown"
        tags = getattr(entry, "tags", {}) or {}
        info = device_info(serial, state, tags)

        if state != "device":
            devices.append(info)
            continue

        extras: list[DeviceInfo] = []
        if include_resolution:
            info.resolution = _query_resolution(serial)
            # 多屏设备（模拟器把每个标签页放到一块独立屏上）：主屏以外的屏各列一行，
            # 点那一行就直接连到那块屏（见 devices/android.py 顶部「多屏」一节）
            extras = display_devices(serial, info, list_displays(serial))
        devices.append(info)
        devices.extend(extras)

    return devices


def _query_resolution(serial: str) -> Size | None:
    try:
        import adbutils

        device = adbutils.adb.device(serial=serial)
        return parse_wm_size(device.shell("wm size", timeout=3))
    except Exception as exc:
        logger.debug("查询 %s 分辨率失败: %s", serial, exc)
        return None
