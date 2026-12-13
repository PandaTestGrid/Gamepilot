"""iOS 设备目录：发现 / 版本门控 / 界面方向换算 / 截图尺寸读取。

从 `ios.py` 拆出（行为零变化）：这里只做「一台 iOS 设备是什么、能不能连、画面怎么摆」：

- 设备描述与发现：`IosDevice` / `normalize_udid` / `list_devices` / `discover`；
- 版本门控：`IOS_MIN_VERSION` / `_version_tuple` / `version_known` / `version_supported` /
  `_pymobiledevice3_cli`；
- 界面方向：`ORIENT_*` / `ORIENTATION_NAMES` / `_LANDSCAPE_CODES` /
  `effective_orientation` / `orient_screenshot` / `to_digitizer`；
- 屏幕尺寸（lockdown 的 iTunes 域）与发现后的 socket transport 回收。

**不搬**（与模块级状态/测试 patch 点强耦合）：进程级隧道额度与 `_TUNNEL_SLOT` /
`_LIVE_SESSION` 等全局状态、`screen_size` 的进程内缓存 `_SCREEN_SIZE_CACHE`
（`tests/test_ios_device.py` 会 `monkeypatch.setattr(ios, "_SCREEN_SIZE_CACHE", {})`
并 patch `ios._read_screen_size`），以及 `IosController`。
`ios.py` 把本模块的历史模块级名显式 re-export（`from .ios_catalog import X as X`）。
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import re
import shutil
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np

from .base import (
    KIND_ANDROID,
    STATUS_DISCOVERED,
    STATUS_FAILED,
    DeviceInfo,
    Size,
)
from .ios_tunnel import _run_isolated

logger = logging.getLogger("gamepilot.devices.ios_catalog")


KIND_IOS = "ios"

# 只有 17.4+ 才有可用的用户态 RSD 隧道（不用 sudo 就能控制）
IOS_MIN_VERSION = (17, 4)


# 界面方向（UIInterfaceOrientation）：值跟 UIKit 的枚举、SpringBoard 返回的方向码一致。
# 注意别按"手机往哪转"来记：3 = LandscapeRight（Home 在右），4 = LandscapeLeft（Home 在左）。
ORIENT_PORTRAIT = 1
ORIENT_PORTRAIT_UPSIDE_DOWN = 2
ORIENT_LANDSCAPE_RIGHT = 3  # Home 在右
ORIENT_LANDSCAPE_LEFT = 4  # Home 在左

ORIENTATION_NAMES = {
    ORIENT_PORTRAIT: "竖屏",
    ORIENT_PORTRAIT_UPSIDE_DOWN: "竖屏（倒置）",
    ORIENT_LANDSCAPE_RIGHT: "横屏（Home 在右）",
    ORIENT_LANDSCAPE_LEFT: "横屏（Home 在左）",
}

# SpringBoard / pymobiledevice3：3=常见横屏（Home 在右），4=Home 在左。
# 不要按「手机往哪转」来记，Apple 的 Left/Right 是 Home 键位置。
_LANDSCAPE_CODES = (ORIENT_LANDSCAPE_RIGHT, ORIENT_LANDSCAPE_LEFT)


def effective_orientation(orientation: int, width: int = 0, height: int = 0) -> int:
    """方向码和截图缓冲对不上时的兜底：**以界面方向为准，不按缓冲形状判断**。

    HID digitizer 固定在物理玻璃的**竖屏轴**上（`mainTouchscreen` 永远用
    natural portrait 坐标，见 `to_digitizer`），跟这一帧 DVT 截图是横是竖无关，
    所以缓冲已经是横屏时也**不能**把旋转省掉。
    方向码还停在竖屏（查询失败 / 还没刷新 / 压根不认识）而缓冲已经是横屏时，
    按最常见的横屏方向（Home 在右 = 3）兜底 —— 总比原样送进去偏 90° 好。
    宽高未知时保留方向码。
    """
    if width > height > 0 and orientation not in _LANDSCAPE_CODES:
        return ORIENT_LANDSCAPE_RIGHT
    return orientation


def orient_screenshot(image: np.ndarray, orientation: int) -> np.ndarray:
    """把 DVT 原图转到当前界面方向，让投屏/框选/点击共用横屏坐标系。

    DVT 常常交出硬件竖屏像素；手机已经横过来时必须把图转成宽>高，
    否则画面栏仍按竖屏控制。图本身已经是横的就不再转。
    """
    if image.ndim < 2:
        return image
    import cv2

    already_landscape = image.shape[1] > image.shape[0]
    if orientation == ORIENT_PORTRAIT_UPSIDE_DOWN:
        return cv2.rotate(image, cv2.ROTATE_180)
    # 3 = Home 在右：竖屏缓冲逆时针转 90° 才是用户看到的横屏
    if orientation == ORIENT_LANDSCAPE_RIGHT:
        return image if already_landscape else cv2.rotate(image, cv2.ROTATE_90_COUNTERCLOCKWISE)
    # 4 = Home 在左：竖屏缓冲顺时针转 90°
    if orientation == ORIENT_LANDSCAPE_LEFT:
        return image if already_landscape else cv2.rotate(image, cv2.ROTATE_90_CLOCKWISE)
    return image


def to_digitizer(
    x: float,
    y: float,
    orientation: int,
    size: Size | None = None,
) -> tuple[float, float]:
    """把"当前画面里的归一化坐标"换算成 **HID digitizer 坐标**。

    `mainTouchscreen` 的 digitizer 固定在**物理玻璃的竖屏轴**上
    （natural portrait，Home 在底边），不会跟着界面转。所以不管投屏这一帧
    是横是竖，横屏的点击都必须旋回竖屏玻璃坐标：

    - Home 在右（方向码 3，竖屏画面逆时针转 90° 后才是横屏）：(x, y) → (1-y, x)
    - Home 在左（方向码 4，竖屏画面顺时针转 90° 后才是横屏）：(x, y) → (y, 1-x)

    `size` 是原始截图的宽高，只用来在方向码缺失时兜底（见
    `effective_orientation`），不参与换算本身。
    """
    if size is not None:
        orientation = effective_orientation(orientation, size[0], size[1])
    if orientation == ORIENT_PORTRAIT_UPSIDE_DOWN:
        return (1.0 - x, 1.0 - y)
    # 3 = Home 在右（画面是竖屏缓冲逆时针转 90°）：点画面 (x,y) → 竖屏玻璃 (1-y, x)
    if orientation == ORIENT_LANDSCAPE_RIGHT:
        return (1.0 - y, x)
    # 4 = Home 在左（画面是竖屏缓冲顺时针转 90°）：(x,y) → (y, 1-x)
    if orientation == ORIENT_LANDSCAPE_LEFT:
        return (y, 1.0 - x)
    return (x, y)


def _version_tuple(text: str) -> tuple[int, ...]:
    parts = re.findall(r"\d+", text or "")
    return tuple(int(item) for item in parts[:3]) or (0,)


def version_known(version: str) -> bool:
    """版本号是否真的读到了（空串 = lockdown 没读到，不代表版本低）。"""
    return bool(re.search(r"\d", version or ""))


def version_supported(version: str) -> bool:
    """是否达到最低版本要求（iOS ≥ 17.4）。

    版本未知时返回 True：读不到版本通常是上一轮隧道残留/设备忙，
    把它误报成"只支持 17.4+"会把真正的连接原因盖掉。
    """
    if not version_known(version):
        return True
    return _version_tuple(version) >= IOS_MIN_VERSION


def _pymobiledevice3_cli() -> str | None:
    """当前解释器 venv 里的 CLI，或 PATH 上的 pymobiledevice3。"""
    import sys

    scripts = Path(sys.executable).resolve().parent
    for name in ("pymobiledevice3", "pymobiledevice3.exe"):
        candidate = scripts / name
        if candidate.is_file():
            return str(candidate)
    return shutil.which("pymobiledevice3")


@dataclass
class IosDevice:
    udid: str
    name: str
    version: str
    connection: str = "USB"

    @property
    def uri(self) -> str:
        return f"iOS:///?udid={self.udid}"

    def supported(self) -> bool:
        return version_supported(self.version)


async def _read_lockdown_info(udid: str, connection: str) -> dict[str, Any]:
    """在同一个事件循环里创建、读取并关闭 lockdown。"""
    from pymobiledevice3.lockdown import create_using_usbmux

    lockdownd = await asyncio.wait_for(
        create_using_usbmux(serial=udid, autopair=False, connection_type=connection),
        timeout=3,
    )
    try:
        return dict(lockdownd.short_info or {})
    finally:
        with contextlib.suppress(Exception):
            await lockdownd.close()


def normalize_udid(value: str) -> str:
    """统一 UDID 写法：iOS 的 UDID 是 8-16 位十六进制，界面上常带横线。

    ``00008150000E348811C0401C`` 与 ``00008150-000E348811C0401C`` 是同一台设备，
    比较时必须归一化，否则会出现"设备明明在列表里却说找不到"。
    """
    return (value or "").replace("-", "").strip().lower()


def list_devices() -> list[IosDevice]:
    """通过 pymobiledevice3 的进程内 usbmux 客户端读取设备；不需要 iTunes。

    冻结包和开发态走同一条路径。曾经调用 `python -m pymobiledevice3 ...`，
    冻结后 `-m` 会被 PyInstaller 丢掉，CLI 打印帮助后还返回 0，将真实错误
    伪装成“没有 iPhone”。这里直接调用库，异常交给设备发现的 iOS 分支展示。
    """
    from pymobiledevice3 import usbmux

    payload = _run_isolated(asyncio.wait_for(usbmux.list_devices(), timeout=15), timeout=20.0)
    devices: list[IosDevice] = []
    for item in payload:
        udid = str(item.serial or "")
        if not udid:
            continue
        connection = str(item.connection_type or "USB")
        try:
            # 创建和关闭必须在同一个事件循环里：跨线程 close 会让
            # Windows proactor 的 socket transport 失去归属，GC 时报未关闭。
            info = _run_isolated(
                _read_lockdown_info(udid, connection),
                timeout=10.0,
            )
        except Exception as exc:
            # 未信任/离线设备仍然应出现在列表里，后续连接会给出准确修复建议。
            logger.debug("读取 iOS %s 基础信息失败: %s", udid, exc)
            info = {}
        finally:
            pass
        devices.append(
            IosDevice(
                udid=udid,
                name=str(info.get("DeviceName") or info.get("ProductType") or "iOS 设备"),
                version=str(info.get("ProductVersion") or ""),
                connection=connection,
            )
        )
    return devices


async def _read_screen_size(udid: str) -> Size | None:
    from pymobiledevice3.lockdown import create_using_usbmux

    lockdown = await asyncio.wait_for(create_using_usbmux(serial=udid), timeout=8)
    try:
        values = await asyncio.wait_for(lockdown.get_value(domain="com.apple.mobile.iTunes"), timeout=8)
    finally:
        # 及时关闭 lockdown，避免 GC 时 StreamWriter 警告在 pytest 里判失败。
        with contextlib.suppress(Exception):
            await lockdown.close()
    if not isinstance(values, dict):
        return None
    width = values.get("ScreenWidth")
    height = values.get("ScreenHeight")
    if isinstance(width, int) and isinstance(height, int) and width > 0 and height > 0:
        return (int(width), int(height))
    return None


def _collect_transports() -> None:
    """回收 asyncio proactor 遗留的 socket transport（只回收已关闭的）。"""
    import gc

    gc.collect()


def discover(
    *,
    list_devices_fn: Callable[[], list[IosDevice]],
    screen_size_fn: Callable[[str], Size | None],
) -> list[DeviceInfo]:
    """给 device.list 用的发现函数（只返回达标的设备）。

    两个读取入口由 `ios.py` 传入：`tests/test_ios_device.py` 会 monkeypatch
    `ios.list_devices` / `ios.screen_size`，直接引用本模块同名函数会拿到导入时的旧绑定。
    """
    out: list[DeviceInfo] = []
    try:
        devices = list_devices_fn()  # 内部已经是隔离事件循环，收尾干净
    finally:
        # Windows 的 proactor 收尾偶尔会留下未关闭的 socket transport；
        # 发现会被反复调用，这里主动回收一次，别把泄漏带进长时间运行。
        _collect_transports()
    for device in devices:
        supported = device.supported()
        out.append(
            DeviceInfo(
                id=f"{KIND_IOS}:{device.udid}",
                uri=device.uri,
                name=f"{device.name} (iOS {device.version or '?'})",
                kind=KIND_IOS if supported else KIND_ANDROID,
                status=STATUS_DISCOVERED if supported else STATUS_FAILED,
                serial=device.udid,
                model=device.name,
                # 发现阶段就把分辨率读出来（读不到就是 None，界面显示 —）
                resolution=screen_size_fn(device.udid) if supported else None,
                error=None if supported else f"仅支持 iOS {IOS_MIN_VERSION[0]}.{IOS_MIN_VERSION[1]}+",
                connection=device.connection,
            )
        )
    return out
