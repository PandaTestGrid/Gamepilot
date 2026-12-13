"""Independent perception RPC registration; no legacy facing fallback."""
from __future__ import annotations

import base64
from typing import TYPE_CHECKING, Any

import cv2
import numpy as np

from ..nav import perception_diagnostics, perception_store
from ..nav import raw_arrow_matcher as perception_matcher
from ..nav import roi as roi_tools
from ..nav.perception_model import decode_png, image_dimensions, validate_profile
from .params import require_str

if TYPE_CHECKING:
    from .session import SessionManager
    from .stdio import RpcServer


def _snapshot(params: dict[str, Any], manager: SessionManager, profile: dict[str, Any]) -> np.ndarray:
    if params.get("image") is not None:
        # Supplied images are already cropped; never crop their coordinates twice.
        return decode_png(params["image"])
    roi = profile["roi"]
    if roi is None:
        raise ValueError("profile.roi: select a capture region before device observation")
    frame = manager.get(require_str(params, "deviceId")).last_frame
    if frame is None:
        raise ValueError("设备还没有画面，请先连接设备并出图")
    cropped = roi_tools.crop_roi(frame, roi_tools.parse_roi(roi))
    if cropped is None:
        raise ValueError("profile.roi: empty device crop")
    height, width = cropped.shape[:2]
    image_dimensions(width, height)
    return cropped.copy()


def _image_fields(image: np.ndarray) -> dict[str, Any]:
    height, width = image.shape[:2]
    image_dimensions(width, height)
    ok, encoded = cv2.imencode(".png", image)
    if not ok:
        raise ValueError("image: PNG encoding failed")
    return {"image": "data:image/png;base64," + base64.b64encode(encoded).decode("ascii"),
            "width": width, "height": height}


def _context(params: dict[str, Any]) -> tuple[str | None, str | None]:
    # Existing observe calls include both id and deviceId: id still means map scope.
    if "id" in params:
        return require_str(params, "id"), None
    return None, require_str(params, "deviceId")


def register(server: RpcServer, manager: SessionManager) -> None:
    @server.method("nav.perception.load")
    def load(params: dict[str, Any]) -> dict[str, Any]:
        map_id, device_id = _context(params)
        return {"profile": perception_store.load_profile(map_id, device_id=device_id)}

    @server.method("nav.perception.save")
    def save(params: dict[str, Any]) -> dict[str, Any]:
        map_id, device_id = _context(params)
        profile = validate_profile(params.get("profile"), map_id, device_id=device_id)
        active = next((target for target in profile["targets"] if target["id"] == profile["activeTargetId"]), None)
        if active and active["samples"]:
            # Fail invalid reference extraction before persisting an unusable calibration.
            sample = active["samples"][-1]
            perception_matcher.observe(decode_png(sample["image"]), profile)
        return {"profile": perception_store.save_profile(
            map_id, params.get("expectedRevision"), profile, device_id=device_id)}

    @server.method("nav.perception.observe")
    def observe(params: dict[str, Any]) -> dict[str, Any]:
        map_id, device_id = _context(params)
        profile = perception_store.load_profile(map_id, device_id=device_id)
        image = _snapshot(params, manager, profile)
        result = perception_matcher.analyze(image, profile)
        foreground = result.pop("_mask", None)
        filtered = np.zeros_like(image)
        if foreground is not None:
            filtered[foreground != 0] = image[foreground != 0]
        filtered_fields = {"filteredImage": _image_fields(filtered)["image"]} if foreground is not None else {}
        # The matcher uses pixels; the RPC contract is snapshot-normalized.
        height, width = image.shape[:2]

        def normalized(candidate: dict[str, Any]) -> dict[str, Any]:
            return {**candidate,
                    "center": [candidate["center"][0] / width, candidate["center"][1] / height],
                    "tip": [candidate["tip"][0] / width, candidate["tip"][1] / height],
                    "bbox": [value / (width if i % 2 == 0 else height)
                             for i, value in enumerate(candidate["bbox"])]}

        result = {**result, "candidates": [normalized(item) for item in result["candidates"]],
                  **({"selected": normalized(result["selected"])} if result.get("selected") else {})}
        observation = {**result, **_image_fields(image), **filtered_fields, "mapId": map_id,
                       "profileRevision": profile["revision"], "targetId": profile["activeTargetId"]}
        if device_id is not None:
            observation["deviceId"] = device_id
        else:
            perception_diagnostics.record_failure(map_id, profile, observation)
        return observation
