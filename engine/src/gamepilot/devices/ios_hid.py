"""iOS CoreDevice HID（触摸 / 按键 / 文本）：`HidBridge` + Indigo 按键表。

从 `ios.py` 拆出（行为零变化）：HID 服务复用采集那条 RSD 隧道（`TunnelSession`），
所以这里只做「把一次触摸/按键/文本送进 UniversalHIDServiceService / IndigoHIDService」，
隧道生命周期仍在 `ios_tunnel.py` / `ios.py`。
"""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Any

from .ios_tunnel import asyncio_sleep, contextlib_suppress

if TYPE_CHECKING:  # 避免循环导入（ios.py → ios_hid → ios_tunnel）
    from .ios_tunnel import TunnelSession

logger = logging.getLogger("gamepilot.devices.ios_hid")


# Indigo 按键：名字 → (usage_page, usage_code)
NAMED_BUTTONS: dict[str, tuple[int, int]] = {
    "home": (0x0C, 0x40),
    "lock": (0x0C, 0x30),
    "power": (0x0C, 0x30),
    "volume_up": (0x0C, 0xE9),
    "volume_down": (0x0C, 0xEA),
    "mute": (0x0C, 0xE2),
    "siri": (0x0C, 0xCF),
    # iOS 没有安卓那几个键，这里做个映射，工作流两边都能用
    "back": (0x0C, 0x40),  # 用 Home 代替"返回"
    "recents": (0x0C, 0x40),
    "enter": (0x0C, 0x28),
    "delete": (0x0C, 0x2A),
}

DIGITIZER_MAX = 65535

# 单次 HID 调用的等待上限：交互路径要"快速失败"，不能把 RPC 挂到超时
HID_CALL_TIMEOUT = 2.0
# 虚拟键盘逐字符节奏与超时：长文本不能沿用触摸的 2 秒上限。
HID_TEXT_BASE_TIMEOUT = 4.0
HID_TEXT_CHAR_DELAY = 0.04
HID_TEXT_INTER_DELAY = 0.02
HID_TEXT_TIMEOUT_PER_CHAR = 0.15


#: iOS 27 之前 `startmediastream` 会被设备拒绝（错误码 9021）。这条流同时是
#: Universal HID 触摸的 auth gate：流开不起来时，触摸报告会被 backboardd 静默丢弃。
def touch_gate_message(version: str = "") -> str:
    """触摸不生效时的说明（带上实际系统版本，别写死某个版本号）。"""
    ver = f"iOS {version} " if version else "当前系统"
    return (
        f"触摸未生效：{ver}拒绝了 startmediastream（9021），"
        "而 Universal HID 触摸必须由这条流打开 auth gate；"
        "Indigo 硬件按键（Home/音量/锁屏）与截图不受影响"
    )


TOUCH_GATE_BLOCKED = touch_gate_message()


class HidBridge:
    """CoreDevice HID（触摸 / 按键 / 文本），跑在自己的 asyncio 事件循环里。

    UserspaceRsdTunnel 是进程级单例，所以这里也做成"一个进程一台设备"。
    """

    def __init__(self, udid: str) -> None:
        self.udid = udid
        self._session: TunnelSession | None = None
        self._uhs: Any = None
        self._indigo: Any = None
        self._keyboard_id: int | None = None
        self.connected = False
        self.error: str | None = None

    # ---------- 生命周期 ----------

    def attach(self, session: TunnelSession) -> None:
        """复用采集那条隧道：UserspaceRsdTunnel 是进程级单例，不能开第二条。"""
        self._session = session

    def run(self, coro: Any, timeout: float = 20.0) -> Any:
        if self._session is None:
            raise RuntimeError("HID 未绑定隧道")
        return self._session.run(coro, timeout=timeout)

    def connect(self) -> None:
        try:
            # 首次连接时设备可能还没挂载 Developer Disk Image：
            # Universal HID 服务由 DDI 的 dtuhidd 提供，没挂载就是 "No such service"。
            # 自动挂载可能要下载镜像，给足时间（普通连接不受影响）。
            self.run(self._aconnect(), timeout=90.0)
            self.connected = True
            self.error = None
        except Exception as exc:
            self.error = f"{type(exc).__name__}: {exc}"
            raise

    async def _connect_universal_hid(self, rsd: Any) -> Any:
        """服务不存在时挂载 DDI，刷新服务快照并有限重试。"""
        from pymobiledevice3.remote.core_device.hid_service import UniversalHIDServiceService

        try:
            uhs = UniversalHIDServiceService(rsd)
            await uhs.connect()
            return uhs
        except Exception as exc:
            if "No such service" not in str(exc):
                raise
            logger.warning("Universal HID 服务不存在（DDI 多半还没挂载），尝试自动挂载开发者镜像后重试: %s", exc)

        from pymobiledevice3.exceptions import AlreadyMountedError
        from pymobiledevice3.services.mobile_image_mounter import auto_mount

        try:
            await auto_mount(rsd)
        except AlreadyMountedError:
            logger.info("开发者镜像已挂载，刷新 HID 服务列表: %s", self.udid)
        except Exception as mount_exc:
            logger.warning("自动挂载开发者镜像失败: %s", mount_exc)
            raise RuntimeError(
                "iOS 的 HID 服务未就绪（com.apple.coredevice.hid.universalhidservice 不存在）："
                f"自动挂载开发者镜像失败（{mount_exc}）。"
                "请确认 iPhone 已解锁并信任本机、已开启开发者模式；必要时重新插拔后重试。"
            ) from mount_exc

        # RSD 的服务表是握手快照；挂载不会更新旧 peer_info。
        # 只刷新快照，不关闭采集正在复用的 RSD / 隧道。
        for attempt in range(5):
            await self._refresh_services(rsd)
            try:
                uhs = UniversalHIDServiceService(rsd)
                await uhs.connect()
            except Exception as exc:
                if "No such service" not in str(exc):
                    raise
                if attempt == 4:
                    raise RuntimeError(
                        "开发者镜像已挂载，但 iOS HID 服务仍未就绪。"
                        "请确认 iPhone 已解锁、已开启开发者模式，重新插拔后重试。"
                    ) from exc
                await asyncio_sleep(0.5)
            else:
                logger.info("开发者镜像自动挂载完成，Universal HID 已重连: %s", self.udid)
                return uhs

    async def _refresh_services(self, rsd: Any) -> None:
        """在同一隧道内重新握手，保留采集和输入共用的 RSD 对象。"""
        from pymobiledevice3.remote.remote_service_discovery import RemoteServiceDiscoveryService

        async with RemoteServiceDiscoveryService(
            rsd.service.address,
            name=rsd.name,
            open_connection=rsd.open_connection,
            auxiliary_metadata=rsd.auxiliary_metadata,
            handshake_uuid=rsd.handshake_uuid,
        ) as refreshed:
            rsd.peer_info = refreshed.peer_info

    async def _aconnect(self) -> None:
        from pymobiledevice3.remote.core_device.hid_service import IndigoHIDService

        assert self._session is not None
        rsd = self._session.rsd()
        if rsd is None:
            raise RuntimeError("隧道还没就绪")
        self._uhs = await self._connect_universal_hid(rsd)
        try:
            indigo = IndigoHIDService(rsd)
            await indigo.connect()
            self._indigo = indigo
        except Exception as exc:  # 按键不可用不该挡住触摸
            logger.warning("Indigo（按键）不可用: %s", exc)
            self._indigo = None
        logger.info(
            "iOS HID 已连接: %s（触摸服务 ✓%s）；触摸是否落地取决于系统 auth gate，见 touch_gate_note",
            self.udid,
            " 按键 ✓" if self._indigo else "",
        )

    @property
    def alive(self) -> bool:
        return self.connected and self._uhs is not None

    def reconnect(self) -> None:
        """HID 服务断了就重开（隧道留着，不用动采集）。"""
        logger.warning("iOS HID 重连中: %s", self.udid)
        self.close()
        self._uhs = None
        self._indigo = None
        self._keyboard_id = None
        self.connect()

    def close(self) -> None:
        async def cleanup() -> None:
            for service in (self._uhs, self._indigo):
                if service is None:
                    continue
                with contextlib_suppress():
                    await service.close()

        with contextlib_suppress():
            self.run(cleanup(), timeout=10)
        self.connected = False

    # ---------- 触摸 ----------

    async def _touch(self, state: int, x: int, y: int) -> None:
        from pymobiledevice3.remote.core_device.hid_service import (
            DIGITIZER_SURFACE_MAIN_TOUCHSCREEN,
        )

        if self._uhs is None:
            raise RuntimeError("iOS 触摸不可用（HID 未连上）")
        await self._uhs.send_touchscreen(
            state,
            max(0, min(DIGITIZER_MAX, int(x))),
            max(0, min(DIGITIZER_MAX, int(y))),
            service_id=DIGITIZER_SURFACE_MAIN_TOUCHSCREEN,
        )

    def touch(self, phase: str, x: int, y: int) -> None:
        from pymobiledevice3.remote.core_device.hid_service import (
            TOUCHSCREEN_STATE_CONTACT,
            TOUCHSCREEN_STATE_RELEASE,
        )

        state = TOUCHSCREEN_STATE_RELEASE if phase == "up" else TOUCHSCREEN_STATE_CONTACT
        # 触摸是交互路径：宁可能快速失败，也不能挂着让界面等 10 秒
        self.run(self._touch(state, x, y), timeout=HID_CALL_TIMEOUT)

    def press(self, name: str) -> None:
        if name not in NAMED_BUTTONS:
            raise ValueError(f"iOS 不支持的按键: {name}")
        if self._indigo is None:
            raise RuntimeError("iOS 按键不可用（Indigo 未连上）")
        usage_page, usage_code = NAMED_BUTTONS[name]
        self.run(self._apress(usage_page, usage_code), timeout=HID_CALL_TIMEOUT)

    async def _apress(self, usage_page: int, usage_code: int) -> None:
        from pymobiledevice3.remote.core_device.hid_service import (
            HID_BUTTON_STATE_DOWN,
            HID_BUTTON_STATE_UP,
        )

        assert self._indigo is not None
        await self._indigo.send_button(usage_page, usage_code, HID_BUTTON_STATE_DOWN)
        await asyncio_sleep(0.06)
        await self._indigo.send_button(usage_page, usage_code, HID_BUTTON_STATE_UP)

    def text(self, value: str) -> None:
        timeout = HID_TEXT_BASE_TIMEOUT + HID_TEXT_TIMEOUT_PER_CHAR * len(value)
        self.run(self._atext(value), timeout=timeout)

    async def _atext(self, value: str) -> None:
        from pymobiledevice3.remote.core_device.hid_service import ASCII_TO_HID, KEY_LEFT_SHIFT

        if self._uhs is None:
            raise RuntimeError("iOS 文本输入不可用（HID 未连上）")
        if not value:
            return
        # HID 键盘只有 US 布局的 ASCII 键位；中文、日文、emoji 等
        # 走设备粘贴板 + Cmd+V，避免静默跳过字符却报告成功。
        if any(char not in ASCII_TO_HID for char in value):
            await self._apaste_text(value)
            return
        if self._keyboard_id is None:
            self._keyboard_id = await self._uhs.create_keyboard_service()
        try:
            for char in value:
                usage, shift = ASCII_TO_HID[char]
                if shift:
                    # iOS 会忽略与字符同帧到达的 Shift，先单独发一帧修饰键。
                    await self._uhs.send_keyboard(self._keyboard_id, (KEY_LEFT_SHIFT,))
                    await asyncio_sleep(HID_TEXT_CHAR_DELAY)
                    await self._uhs.send_keyboard(self._keyboard_id, (KEY_LEFT_SHIFT, usage))
                else:
                    await self._uhs.send_keyboard(self._keyboard_id, (usage,))
                await asyncio_sleep(HID_TEXT_CHAR_DELAY)
                await self._uhs.send_keyboard(self._keyboard_id, ())
                await asyncio_sleep(HID_TEXT_INTER_DELAY)
        finally:
            with contextlib_suppress():
                await self._uhs.send_keyboard(self._keyboard_id, ())

    async def _apaste_text(self, value: str) -> None:
        """非 ASCII 文本：写入设备粘贴板，再用虚拟键盘发 Cmd+V。"""
        from pymobiledevice3.remote.core_device.hid_service import KEY_LEFT_GUI, KEY_V
        from pymobiledevice3.remote.core_device.pasteboard_service import PasteboardService

        if self._uhs is None:
            raise RuntimeError("iOS 文本输入不可用（HID 未连上）")
        if self._session is None:
            raise RuntimeError("iOS 文本输入不可用（隧道未就绪）")
        rsd = self._session.rsd()
        if rsd is None:
            raise RuntimeError("iOS 文本输入不可用（隧道未就绪）")
        if self._keyboard_id is None:
            self._keyboard_id = await self._uhs.create_keyboard_service()
        try:
            async with PasteboardService(rsd) as pasteboard:
                await pasteboard.set_text(value)
        except Exception as exc:
            raise RuntimeError(f"写入 iOS 粘贴板失败，无法输入非 ASCII 文本：{exc}") from exc
        await asyncio_sleep(0.05)
        try:
            # 与 Shift 一样，先在单独一帧建立修饰键，再按 V。
            await self._uhs.send_keyboard(self._keyboard_id, (KEY_LEFT_GUI,))
            await asyncio_sleep(HID_TEXT_CHAR_DELAY)
            await self._uhs.send_keyboard(self._keyboard_id, (KEY_LEFT_GUI, KEY_V))
            await asyncio_sleep(HID_TEXT_CHAR_DELAY)
        finally:
            with contextlib_suppress():
                await self._uhs.send_keyboard(self._keyboard_id, ())
