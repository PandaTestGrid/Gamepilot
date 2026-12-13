"""导航地图域 RPC：`nav.map.*` / `nav.capture` / `nav.stitch`。

前端负责画界面与地图编辑器；这里只做「存/取地图、图像处理、多图拼接、抓当前帧」。
图片一律以 data URL 进出（不传本机文件），路径只用于 `nav.map.import`。
对 `SessionManager` / `RpcServer` 只在 `TYPE_CHECKING` 下 import 注解，避免 rpc 包内循环 import。
"""

from __future__ import annotations

import base64
import math
import threading
from collections import OrderedDict
from dataclasses import replace
from typing import TYPE_CHECKING, Any

import cv2
import numpy as np

from ..core.image_codec import decode_frame_data_url
from ..nav import capture_profile, facing, localize, pathfind, presets, processing, scan, stitch, store
from ..nav import roi as roi_tools
from ..nav.model import Processing
from ..protocol import (
    METHOD_NAV_CAPTURE,
    METHOD_NAV_FACING,
    METHOD_NAV_FACING_SAMPLE,
    METHOD_NAV_MAP_CREATE,
    METHOD_NAV_MAP_DELETE,
    METHOD_NAV_MAP_IMPORT,
    METHOD_NAV_MAP_LIST,
    METHOD_NAV_MAP_LOAD,
    METHOD_NAV_MAP_PIXEL,
    METHOD_NAV_MAP_PRESET,
    METHOD_NAV_MAP_PREVIEW,
    METHOD_NAV_MAP_SAVE,
    METHOD_NAV_POSE,
    METHOD_NAV_ROUTE_PLAN,
    METHOD_NAV_SCAN_CANCEL,
    METHOD_NAV_SCAN_PAUSE,
    METHOD_NAV_SCAN_START,
    METHOD_NAV_SCAN_STATUS,
    METHOD_NAV_SCAN_STOP,
    METHOD_NAV_STITCH,
)
from .nav_scan_save import OPERATION_WAIT_SECONDS, save_result
from .params import require_name, require_str

if TYPE_CHECKING:  # 避免循环导入
    from .session import SessionManager
    from .stdio import RpcServer

#: 未保存的扫描（含停止/异常/超限会话）；只在成功保存或显式取消后移除。
_SCANS: dict[str, scan.ScanSession] = {}
_SCANS_LOCK = threading.Lock()
# Bounded receipts: retries of an already acknowledged stop must not create a map.
_STOP_RESULTS: OrderedDict[str, dict[str, Any]] = OrderedDict()


def _get_scan(scan_id: str) -> scan.ScanSession:
    with _SCANS_LOCK:
        item = _SCANS.get(scan_id)
    if item is None:
        raise ValueError("扫描不存在或已结束")
    return item


def _take_scan(scan_id: str) -> scan.ScanSession:
    with _SCANS_LOCK:
        item = _SCANS.pop(scan_id, None)
    if item is None:
        raise ValueError("扫描不存在或已结束")
    return item


def _decode_image(raw: object) -> np.ndarray:
    """data URL → BGR 图；解不出来统一报「图片解码失败」。"""
    image = decode_frame_data_url(raw)
    if image is None:
        raise ValueError("图片解码失败")
    return image


def _preview_fields(image: np.ndarray, proc: Processing) -> dict[str, Any]:
    """处理后的预览 data URL + 实际尺寸（长边 ≤1600）。"""
    preview, width, height = store.preview_data_url(processing.apply_processing(image, proc))
    return {"preview": preview, "previewWidth": width, "previewHeight": height}


def _capture_payload(frame: np.ndarray) -> dict[str, Any]:
    """BGR 帧 → 无损 PNG data URL + 宽高，保留暗色地图细节。"""
    try:
        ok, buffer = cv2.imencode(".png", frame)
    except cv2.error as error:
        raise RuntimeError("画面编码失败") from error
    if not ok:
        raise RuntimeError("画面编码失败")
    height, width = frame.shape[:2]
    encoded = base64.b64encode(buffer.tobytes()).decode("ascii")
    return {"image": f"data:image/png;base64,{encoded}", "width": int(width), "height": int(height)}


def _facing_payload(frame: np.ndarray) -> dict[str, Any]:
    """无损保存检测输入；预览、覆盖物与后续取色始终使用同一帧。"""
    try:
        ok, buffer = cv2.imencode(".png", frame)
    except cv2.error as error:
        raise RuntimeError("朝向画面编码失败") from error
    if not ok:
        raise RuntimeError("朝向画面编码失败")
    height, width = frame.shape[:2]
    encoded = base64.b64encode(buffer.tobytes()).decode("ascii")
    return {"image": f"data:image/png;base64,{encoded}", "width": int(width), "height": int(height)}


def _pose_minimap(params: dict[str, Any], manager: SessionManager, navmap: Any) -> np.ndarray:
    """小地图帧：优先 `image`（data URL）；否则用入参 `roi`，再否则用地图记录的 `minimapRoi`，
    从设备当前帧裁剪。入参带 roi 是为了刚框选完就能直接跑，不用等选区落盘。"""
    if params.get("image") is not None:
        return _decode_image(params.get("image"))
    raw_roi = params.get("roi")
    if raw_roi is not None:
        selected = roi_tools.parse_roi(raw_roi)
    elif navmap.minimap_roi:
        selected = roi_tools.parse_roi(navmap.minimap_roi)
    else:
        raise ValueError("地图没有记录小地图选区，请先在画面上框选小地图")
    frame = manager.get(require_str(params, "deviceId")).last_frame
    if frame is None:
        raise ValueError("设备还没有画面，请先连接设备并出图")
    cropped = roi_tools.crop_roi(frame, selected)
    if cropped is None:
        raise ValueError("小地图选区太小，请重新框选")
    return cropped


def _facing_minimap(
    params: dict[str, Any], manager: SessionManager, navmap: Any, config: facing.FacingConfig
) -> np.ndarray:
    """朝向检测裁哪块：入参 image > 入参 roi > 地图里朝向自己的 roi（**不碰采集的 minimapRoi**）。"""
    if params.get("image") is not None:
        return _decode_image(params.get("image"))
    raw_roi = params.get("roi")
    selected = roi_tools.parse_roi(raw_roi) if raw_roi is not None else config.roi
    if not selected:
        raise ValueError("还没有框选朝向用的区域，请先在画面上框选小地图")
    frame = manager.get(require_str(params, "deviceId")).last_frame
    if frame is None:
        raise ValueError("设备还没有画面，请先连接设备并出图")
    cropped = roi_tools.crop_roi(frame, selected if isinstance(selected, tuple) else tuple(selected))
    if cropped is None:
        raise ValueError("朝向选区太小，请重新框选")
    return cropped


def _cell_from_waypoint(item: object) -> pathfind.Cell:
    """路点对象 `{x, y}` → 栅格格子；缺字段或非数字统一报中文错误。"""
    if not isinstance(item, dict):
        raise ValueError("路点格式无效")
    x = item.get("x")
    y = item.get("y")
    if isinstance(x, bool) or isinstance(y, bool) or not isinstance(x, (int, float)) or not isinstance(y, (int, float)):
        raise ValueError("路点坐标无效")
    return pathfind.Cell(int(x), int(y))


def _unit(raw: object) -> float:
    """归一化坐标：必须是 0..1 的有限数字，否则报中文错误。"""
    if isinstance(raw, bool) or not isinstance(raw, (int, float)):
        raise ValueError("取色坐标无效")
    value = float(raw)
    if not math.isfinite(value):
        raise ValueError("取色坐标无效")
    return min(1.0, max(0.0, value))


def _rgb_param(raw: object) -> tuple[int, int, int] | None:
    """取色器给的箭头颜色：三个 0..255 数字，其它一律当没给。"""
    if not isinstance(raw, (list, tuple)) or len(raw) != 3:
        return None
    values: list[int] = []
    for item in raw:
        if isinstance(item, bool) or not isinstance(item, (int, float)):
            return None
        values.append(max(0, min(255, int(item))))
    return (values[0], values[1], values[2])


def _coord(raw: object, limit: int) -> int:
    """取色坐标：必须是数字并 clamp 到 0..limit-1。"""
    if isinstance(raw, bool) or not isinstance(raw, (int, float)):
        raise ValueError("取色坐标无效")
    return max(0, min(limit - 1, int(raw)))


def _walkable_threshold(params: dict[str, Any]) -> int:
    """可走阈值：缺省用默认值，给了就 clamp 到 0..255。"""
    raw = params.get("walkableThreshold")
    if raw is None:
        return pathfind.DEFAULT_WALKABLE_THRESHOLD
    if isinstance(raw, bool) or not isinstance(raw, (int, float)):
        raise ValueError("walkableThreshold 必须是数字")
    return max(0, min(255, int(raw)))


def register(server: RpcServer, manager: SessionManager) -> None:
    from ..nav import projects
    from . import nav_alignment, nav_follow, nav_image, nav_perception, nav_target, nav_walkability

    nav_image.register(server)
    nav_walkability.register(server)
    nav_perception.register(server, manager)
    nav_follow.register(server, manager)
    nav_target.register(server, manager)
    nav_alignment.register(server, manager)

    @server.method("nav.project.list")
    def project_list(params: dict[str, Any]) -> dict[str, Any]:
        return {"projects": projects.list_projects(params.get("kind"))}

    @server.method("nav.project.create")
    def project_create(params: dict[str, Any]) -> dict[str, Any]:
        return {"project": projects.create(params.get("name"), params.get("kind"))}

    @server.method(METHOD_NAV_MAP_LIST)
    def list_maps(params: dict[str, Any]) -> dict[str, Any]:
        project_id = projects.require_project(params["projectId"]) if "projectId" in params else None
        return {"maps": store.list_maps(project_id)}

    @server.method(METHOD_NAV_MAP_CREATE)
    def create_map(params: dict[str, Any]) -> dict[str, Any]:
        name = require_name(params)
        navmap = store.create_from_image(name, _decode_image(params.get("image")), project_id=projects.require_project(params.get("projectId")))
        return {"map": store.map_dict(navmap)}

    @server.method(METHOD_NAV_MAP_IMPORT)
    def import_map(params: dict[str, Any]) -> dict[str, Any]:
        name = require_name(params)
        navmap = store.import_image(name, require_str(params, "path"), project_id=projects.require_project(params.get("projectId")))
        return {"map": store.map_dict(navmap)}

    @server.method(METHOD_NAV_MAP_LOAD)
    def load_map(params: dict[str, Any]) -> dict[str, Any]:
        navmap, image = store.load_map(require_str(params, "id"))
        return {"map": store.map_dict(navmap), **_preview_fields(image, navmap.processing)}

    @server.method(METHOD_NAV_MAP_SAVE)
    def save_map(params: dict[str, Any]) -> dict[str, Any]:
        patch = params.get("patch")
        if not isinstance(patch, dict):
            raise ValueError("缺少 patch 参数（需要对象）")
        navmap = store.save_patch(require_str(params, "id"), patch)
        return {"map": store.map_dict(navmap)}

    @server.method(METHOD_NAV_MAP_DELETE)
    def delete_map(params: dict[str, Any]) -> dict[str, Any]:
        store.delete_map(require_str(params, "id"))
        return {"ok": True}

    @server.method(METHOD_NAV_MAP_PREVIEW)
    def preview_map(params: dict[str, Any]) -> dict[str, Any]:
        navmap, image = store.load_map(require_str(params, "id"))
        raw_processing = params.get("processing")
        proc = navmap.processing if raw_processing is None else processing.normalize_processing(raw_processing)
        return _preview_fields(image, proc)

    @server.method(METHOD_NAV_MAP_PIXEL)
    def map_pixel(params: dict[str, Any]) -> dict[str, Any]:
        """取原图某个像素的颜色（取色器用）：不受处理参数影响。"""
        _navmap, image = store.load_map(require_str(params, "id"))
        height, width = image.shape[:2]
        x = _coord(params.get("x"), width)
        y = _coord(params.get("y"), height)
        blue, green, red = (int(value) for value in image[y, x][:3])
        return {
            "x": x,
            "y": y,
            "rgb": [red, green, blue],
            "hex": f"#{red:02x}{green:02x}{blue:02x}",
            "gray": round(0.299 * red + 0.587 * green + 0.114 * blue),
        }

    @server.method(METHOD_NAV_MAP_PRESET)
    def map_preset(params: dict[str, Any]) -> dict[str, Any]:
        """处理预设：按当前原图算出参数（只算不存，前端拿到后自己填进参数里）。"""
        _navmap, image = store.load_map(require_str(params, "id"))
        preset = require_str(params, "preset")
        if preset == "auto":
            return {"processing": presets.auto_processing(image).to_dict()}
        if preset == "default":
            return {"processing": Processing().to_dict()}
        raise ValueError(f"未知的处理预设：{preset}")

    @server.method(METHOD_NAV_CAPTURE)
    def capture(params: dict[str, Any]) -> dict[str, Any]:
        frame = manager.get(require_str(params, "deviceId")).last_frame
        if frame is None:
            raise ValueError("设备还没有画面，请先连接设备并出图")
        roi = capture_profile.resolve_roi(params.get("profile", "manual"), params.get("roi"))
        return _capture_payload(capture_profile.crop_frame(frame, roi))

    @server.method(METHOD_NAV_STITCH)
    def stitch_map(params: dict[str, Any]) -> dict[str, Any]:
        name = require_name(params)
        raw_images = params.get("images")
        if not isinstance(raw_images, list) or not raw_images:
            raise ValueError("缺少 images 参数")
        merged = stitch.stitch_images([_decode_image(item) for item in raw_images])
        navmap = store.create_from_image(name, merged, project_id=projects.require_project(params.get("projectId")))
        return {"map": store.map_dict(navmap), **_preview_fields(merged, Processing())}

    @server.method(METHOD_NAV_SCAN_START)
    def scan_start(params: dict[str, Any]) -> dict[str, Any]:
        device_id = require_str(params, "deviceId")
        project_id = projects.require_project(params.get("projectId"))
        base_map_id = require_str(params, "baseMapId") if params.get("baseMapId") is not None else None
        seed = store.load_scan_seed(base_map_id, project_id) if base_map_id is not None else None
        with _SCANS_LOCK:
            existing = next((item for item in _SCANS.values() if item.device_id == device_id), None)
            if existing is not None:
                if existing.project_id != project_id:
                    raise ValueError("该设备有其他项目的未保存采集，请切回原项目保存或取消")
                if base_map_id is not None and existing.base_map_id != base_map_id:
                    raise ValueError("该设备有其他未保存采集，请先保存或取消后再续采当前地图")
                # Recover the receipt, not the worker: stopped/offline sessions must
                # remain saveable, and a new selection must not replace their ROI.
                return {
                    "scanId": existing.scan_id,
                    "resumed": True,
                    "roi": list(existing.roi),
                    "deviceId": existing.device_id,
                    "projectId": existing.project_id,
                }
            roi = capture_profile.resolve_roi(params.get("profile", "manual"), params.get("roi"), require_roi=True)
            assert roi is not None  # scans always require a resolved selection
            device_session = manager.get(device_id)  # Only a new scan needs a connected device.
            scan_session = scan.ScanSession(device_session, roi, device_id=device_id, project_id=project_id, wait_for_display=True)
            scan_session.set_match_threshold(params.get("matchThreshold", .5))
            scan_session.set_min_overlap(params.get("minOverlap", .25))
            if seed is not None:
                scan_session.seed(base_map_id, *seed)
            _SCANS[scan_session.scan_id] = scan_session
            scan_session.start()
        return {"scanId": scan_session.scan_id}

    @server.method(METHOD_NAV_SCAN_STATUS)
    def scan_status(params: dict[str, Any]) -> dict[str, Any]:
        session = _get_scan(require_str(params, "scanId"))
        if "minOverlap" in params:
            session.set_min_overlap(params["minOverlap"])
        if "matchThreshold" in params:
            session.set_match_threshold(params["matchThreshold"])
        if "displayedPlaced" in params:
            session.acknowledge_display(params["displayedPlaced"])
        return session.snapshot()

    @server.method(METHOD_NAV_SCAN_PAUSE)
    def scan_pause(params: dict[str, Any]) -> dict[str, Any]:
        paused = params.get("paused")
        if not isinstance(paused, bool):
            raise ValueError("paused 必须是布尔值")
        scan_id = require_str(params, "scanId")
        scan_session = _get_scan(scan_id)
        if not scan_session.operation_lock.acquire(timeout=OPERATION_WAIT_SECONDS):
            raise ValueError("采集操作处理中，请重试暂停或恢复")
        try:
            if _get_scan(scan_id) is not scan_session or scan_session.save_future is not None:
                raise ValueError("扫描不存在或已结束，不能暂停或恢复")
            return scan_session.set_paused(paused)
        finally:
            scan_session.operation_lock.release()

    @server.method(METHOD_NAV_SCAN_STOP)
    def scan_stop(params: dict[str, Any]) -> dict[str, Any]:
        scan_id = require_str(params, "scanId")
        name = require_name(params)
        with _SCANS_LOCK:
            completed = _STOP_RESULTS.get(scan_id)
            if completed is not None:
                return completed
            scan_session = _SCANS.get(scan_id)
        if scan_session is None:
            raise ValueError("扫描不存在或已结束")
        def validate() -> None:
            with _SCANS_LOCK:
                if _SCANS.get(scan_id) is not scan_session and scan_id not in _STOP_RESULTS:
                    raise ValueError("扫描不存在或已结束")

        result = save_result(scan_session, name, _preview_fields, validate)
        # Only the acknowledging RPC removes the session, never the save worker.
        # A deadline leaves the completed/pending task available to the next retry.
        with _SCANS_LOCK:
            _STOP_RESULTS[scan_id] = result
            while len(_STOP_RESULTS) > 32:
                _STOP_RESULTS.popitem(last=False)
            if _SCANS.get(scan_id) is scan_session:
                del _SCANS[scan_id]
        return result

    @server.method(METHOD_NAV_SCAN_CANCEL)
    def scan_cancel(params: dict[str, Any]) -> dict[str, Any]:
        scan_id = require_str(params, "scanId")
        scan_session = _get_scan(scan_id)
        if not scan_session.operation_lock.acquire(timeout=OPERATION_WAIT_SECONDS):
            raise ValueError("采集操作处理中，请重试")
        try:
            future = scan_session.save_future
            if future is not None and (not future.done() or future.exception() is None):
                raise ValueError("地图保存已开始，请重试保存以确认结果")
            _take_scan(scan_id).cancel()
        finally:
            scan_session.operation_lock.release()
        return {"ok": True}

    @server.method(METHOD_NAV_POSE)
    def pose(params: dict[str, Any]) -> dict[str, Any]:
        navmap, image = store.load_map(require_str(params, "id"))
        minimap = _pose_minimap(params, manager, navmap)
        found = localize.locate(image, minimap)
        if found is None:
            return {"mapId": navmap.id, "found": False}
        return {
            "mapId": navmap.id,
            "found": True,
            "x": round(found.x, 2),
            "y": round(found.y, 2),
            "score": round(found.score, 4),
        }

    @server.method(METHOD_NAV_FACING)
    def detect_facing(params: dict[str, Any]) -> dict[str, Any]:
        """轮廓法求箭头朝向：找中心那块轮廓，用「形心 → 轮廓最远点」定方向。"""
        navmap, _image = store.load_map(require_str(params, "id"))
        # 允许当前编辑配置随请求传入，避免前端防抖保存尚未完成时检测旧参数。
        raw_config = params.get("config")
        if raw_config is not None and not isinstance(raw_config, dict):
            raise ValueError("朝向配置无效")
        config = facing.FacingConfig.from_dict(raw_config) if raw_config is not None else navmap.facing
        color = _rgb_param(params.get("color"))
        if color is not None:
            # 取色器给的箭头颜色只作为掩码提示，其它配置沿用地图里的
            config = replace(config, color=color)
        minimap = _facing_minimap(params, manager, navmap, config).copy()
        found = facing.detect_facing(minimap, config)
        snapshot = _facing_payload(minimap)
        if found is None:
            return {"mapId": navmap.id, "found": False, **snapshot}
        return {
            "mapId": navmap.id,
            "found": True,
            **snapshot,
            "angle": found.angle,
            "raw": found.raw,
            "pixels": found.pixels,
            "area": found.area,
            "tip": list(found.tip),
            "centroid": list(found.centroid),
            "bbox": list(found.bbox),
        }

    @server.method(METHOD_NAV_FACING_SAMPLE)
    def facing_sample_color(params: dict[str, Any]) -> dict[str, Any]:
        """优先从用户看到的选区快照取色；旧客户端仍可从设备实时帧取色。"""
        _navmap, _image = store.load_map(require_str(params, "id"))
        if params.get("image") is not None:
            frame = _decode_image(params.get("image"))
        else:
            frame = manager.get(require_str(params, "deviceId")).last_frame
            if frame is None:
                raise ValueError("设备还没有画面，请先连接设备并出图")
        height, width = frame.shape[:2]
        x = _unit(params.get("x"))
        y = _unit(params.get("y"))
        px = max(0, min(width - 1, round(x * (width - 1))))
        py = max(0, min(height - 1, round(y * (height - 1))))
        patch = frame[max(0, py - 2) : py + 3, max(0, px - 2) : px + 3].reshape(-1, 3)
        blue, green, red = (round(float(value)) for value in patch.mean(axis=0))
        return {"rgb": [red, green, blue], "hex": f"#{red:02x}{green:02x}{blue:02x}"}

    @server.method(METHOD_NAV_ROUTE_PLAN)
    def route_plan(params: dict[str, Any]) -> dict[str, Any]:
        from ..nav import walkability_route

        return walkability_route.plan(require_str(params, "id"), params)
