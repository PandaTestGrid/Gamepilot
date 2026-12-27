"""录制域 RPC：`recording.*`（AI 对话录像）+ `record.action/template/ocr`（录成工作流的一步）。

AI 对话录制用独立的磁盘存储，不受识别器预览历史（`FRAME_HISTORY`）上限影响；
`record.*` 则是「把设备画面里框选的区域录成识别器/节点」，与 `recording.*` 同属录制域，
所以放同一个模块（CONVENTIONS §11.3）。

本模块对 `SessionManager` / `RpcServer` 只在 `TYPE_CHECKING` 下 import 注解，
运行期靠 `register(server, manager)` 的闭包参数，避免 rpc 包内循环 import。
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from ..core.geometry import Rect
from ..protocol import (
    METHOD_RECORD_ACTION,
    METHOD_RECORD_OCR,
    METHOD_RECORD_TEMPLATE,
    METHOD_RECORDING_DELETE,
    METHOD_RECORDING_DROP_FRAMES,
    METHOD_RECORDING_FIND_DUPLICATES,
    METHOD_RECORDING_FRAME_AT,
    METHOD_RECORDING_META,
    METHOD_RECORDING_SCREENSHOT,
    METHOD_RECORDING_START,
    METHOD_RECORDING_STOP,
    METHOD_RECORDING_THUMB_AT,
    METHOD_RECORDING_VIDEO_START,
    METHOD_RECORDING_VIDEO_STATUS,
    METHOD_RECORDING_VIDEO_STOP,
)
from ..sessions.recording_duplicates import validate_threshold
from ..sessions.recordings import THUMB_EDGE_DEFAULT, THUMB_EDGE_MAX, THUMB_EDGE_MIN
from .dataset_media import resolve_recording_session
from .params import optional_str, require_str

if TYPE_CHECKING:  # 避免循环导入
    from .session import SessionManager
    from .stdio import RpcServer

__all__ = ["register"]


def register(server: RpcServer, manager: SessionManager) -> None:
    """注册录制域 handler（显式接收 manager，不做隐式全局）。"""

    # AI dialog recordings use separate disk-backed storage, not the bounded recognizer preview history.
    @server.method(METHOD_RECORDING_START)
    def _recording_start(params: dict[str, Any]) -> dict[str, Any]:
        sample_every = params.get("sampleEvery", 1)
        if isinstance(sample_every, bool) or not isinstance(sample_every, int) or not 1 <= sample_every <= 300:
            raise ValueError("sampleEvery 必须是 1 到 300 之间的整数")
        return manager.get(require_str(params, "deviceId")).start_recording(sample_every)

    @server.method(METHOD_RECORDING_STOP)
    def _recording_stop(params: dict[str, Any]) -> dict[str, Any]:
        return manager.get(require_str(params, "deviceId")).stop_recording(optional_str(params, "recordingId"))

    @server.method(METHOD_RECORDING_META)
    def _recording_meta(params: dict[str, Any]) -> dict[str, Any]:
        session = resolve_recording_session(
            manager, require_str(params, "deviceId"), optional_str(params, "recordingId"),
        )
        if "recordingId" not in params:
            return session.recording_status()
        after_index = params.get("afterIndex", -1)
        limit = params.get("limit", 100)
        if isinstance(after_index, bool) or not isinstance(after_index, int):
            raise ValueError("afterIndex 必须是整数帧号")
        if isinstance(limit, bool) or not isinstance(limit, int):
            raise ValueError("limit 必须是整数")
        return session.recording_meta(require_str(params, "recordingId"), after_index=after_index, limit=limit)

    @server.method(METHOD_RECORDING_FRAME_AT)
    def _recording_frame_at(params: dict[str, Any]) -> dict[str, Any]:
        session = resolve_recording_session(
            manager, require_str(params, "deviceId"), optional_str(params, "recordingId"),
        )
        index = params.get("index")
        if isinstance(index, bool) or not isinstance(index, int):
            raise ValueError("index 必须是整数帧号")
        return session.recording_frame_at(require_str(params, "recordingId"), index)

    @server.method(METHOD_RECORDING_THUMB_AT)
    def _recording_thumb_at(params: dict[str, Any]) -> dict[str, Any]:
        session = resolve_recording_session(
            manager, require_str(params, "deviceId"), optional_str(params, "recordingId"),
        )
        index = params.get("index")
        if isinstance(index, bool) or not isinstance(index, int) or index < 0:
            raise ValueError("index 必须是帧号")
        edge = params.get("edge", THUMB_EDGE_DEFAULT)
        if (
            isinstance(edge, bool)
            or not isinstance(edge, int)
            or not THUMB_EDGE_MIN <= edge <= THUMB_EDGE_MAX
        ):
            raise ValueError(f"edge 必须是 {THUMB_EDGE_MIN} 到 {THUMB_EDGE_MAX} 之间的整数")
        thumb = getattr(session, "recording_thumb_at", None)
        if thumb is None:
            # 物理设备会话不单独暴露 thumb 方法；RecordingService 是唯一实现处。
            thumb = session._recordings.recording_thumb_at
        return thumb(require_str(params, "recordingId"), index, edge=edge)

    @server.method(METHOD_RECORDING_DELETE)
    def _recording_delete(params: dict[str, Any]) -> dict[str, Any]:
        recording_id = require_str(params, "recordingId")
        resolve_recording_session(manager, require_str(params, "deviceId"), recording_id).delete_recording(recording_id)
        return {"ok": True}

    @server.method(METHOD_RECORDING_DROP_FRAMES)
    def _recording_drop_frames(params: dict[str, Any]) -> dict[str, Any]:
        session = resolve_recording_session(
            manager, require_str(params, "deviceId"), optional_str(params, "recordingId"),
        )
        indices = params.get("indices")
        if not isinstance(indices, (list, tuple)) or not indices:
            raise ValueError("indices 必须是非空整数帧号数组")
        for index in indices:
            if isinstance(index, bool) or not isinstance(index, int):
                raise ValueError("indices 必须是整数帧号数组")
        return session.drop_recording_frames(require_str(params, "recordingId"), indices)

    @server.method(METHOD_RECORDING_FIND_DUPLICATES)
    def _recording_find_duplicates(params: dict[str, Any]) -> dict[str, Any]:
        device_id = require_str(params, "deviceId")
        recording_id = require_str(params, "recordingId")
        threshold = validate_threshold(params.get("threshold"))
        return resolve_recording_session(manager, device_id, recording_id).find_recording_duplicates(recording_id, threshold)

    @server.method(METHOD_RECORDING_SCREENSHOT)
    def _recording_screenshot(params: dict[str, Any]) -> dict[str, Any]:
        return manager.get(require_str(params, "deviceId")).save_screenshot(require_str(params, "path"))

    @server.method(METHOD_RECORDING_VIDEO_START)
    def _recording_video_start(params: dict[str, Any]) -> dict[str, Any]:
        fps = params.get("fps", 15)
        if isinstance(fps, bool) or not isinstance(fps, int) or not 5 <= fps <= 30:
            raise ValueError("fps 必须是 5 到 30 之间的整数")
        return manager.get(require_str(params, "deviceId")).start_video_recording(
            require_str(params, "path"), fps,
        )

    @server.method(METHOD_RECORDING_VIDEO_STOP)
    def _recording_video_stop(params: dict[str, Any]) -> dict[str, Any]:
        return manager.get(require_str(params, "deviceId")).stop_video_recording()

    @server.method(METHOD_RECORDING_VIDEO_STATUS)
    def _recording_video_status(params: dict[str, Any]) -> dict[str, Any]:
        return manager.get(require_str(params, "deviceId")).video_recording_status()

    @server.method(METHOD_RECORD_ACTION)
    def _record_action(params: dict[str, Any]) -> dict[str, Any]:
        """把手动操作录成工作流里的一步（画面栏开着「录操作」时调它）。"""
        session = manager.get(require_str(params, "deviceId"))
        action = params.get("action")
        if not isinstance(action, dict):
            raise ValueError("缺少 action 参数（对象，含 type 等）")
        to = params.get("to")
        return session.record_action(action, to=str(to) if to else None)

    @server.method(METHOD_RECORD_TEMPLATE)
    def _record_template(params: dict[str, Any]) -> dict[str, Any]:
        session = manager.get(require_str(params, "deviceId"))
        rect = Rect.parse(params["rect"]) if "rect" in params else None
        if rect is None:
            raise ValueError("缺少 rect 参数（归一化 [x, y, w, h]）")
        return session.record_template(
            rect=rect,
            label=require_str(params, "label"),
            threshold=float(params.get("threshold", 0.82)),
            as_enter=bool(params.get("asEnter", True)),
            as_action_target=bool(params.get("asActionTarget", True)),
            node_id=params.get("nodeId") if isinstance(params.get("nodeId"), str) else None,
            node_name=params.get("nodeName") if isinstance(params.get("nodeName"), str) else None,
            # 「录一个新界面」：id 由引擎分配（界面传下来的 id 是本地序号，重启就重号，见 session.record_template）
            allocate_node_id=bool(params.get("allocateNodeId", False)),
            # 搜索范围：region（默认，只在框选区域找）/ full（整帧找，目标位置不固定时用）
            search=str(params.get("search", "region")),
        )

    @server.method(METHOD_RECORD_OCR)
    def _record_ocr(params: dict[str, Any]) -> dict[str, Any]:
        session = manager.get(require_str(params, "deviceId"))
        rect = Rect.parse(params["rect"]) if "rect" in params else None
        if rect is None:
            raise ValueError("缺少 rect 参数（归一化 [x, y, w, h]）")
        return session.record_ocr(
            rect=rect,
            label=require_str(params, "label"),
            text=require_str(params, "text"),
            mode=str(params.get("mode", "contains")),
            threshold=float(params.get("threshold", 0.6)),
            as_enter=bool(params.get("asEnter", True)),
            as_action_target=bool(params.get("asActionTarget", True)),
            node_id=params.get("nodeId") if isinstance(params.get("nodeId"), str) else None,
            node_name=params.get("nodeName") if isinstance(params.get("nodeName"), str) else None,
            allocate_node_id=bool(params.get("allocateNodeId", False)),
            search=str(params.get("search", "region")),
        )
