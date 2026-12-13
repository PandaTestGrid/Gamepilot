"""Read-only obstacle hints from frame-relative disparity (1 near, 0 far).

Not metric distance, traversability, cliff detection, or a movement controller.
The fixed trapezoid is an image ROI, not a calibrated world-space viewing cone.
"""
from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

import numpy as np

DEFAULT_CONFIG = {
    "nearThreshold": 25.0, "warningThreshold": 40.0, "obstacleRatio": 0.2,
    "roiTop": 0.35, "roiBottom": 0.8,
    "maskLeft": 0.38, "maskRight": 0.62, "maskTop": 0.35, "maskBottom": 1.0,
    "minValidRatio": 0.2,
}


def validate_config(config: Any) -> dict[str, float | bool]:
    """Validate partial camelCase config; omitted maskEnabled means legacy masking."""
    if not isinstance(config, dict):
        raise ValueError("avoidance 必须是对象")
    if set(config) - (DEFAULT_CONFIG.keys() | {"maskEnabled"}):
        raise ValueError("avoidance 包含未知配置项")
    result: dict[str, float | bool] = dict(DEFAULT_CONFIG)
    for key, value in config.items():
        if key == "maskEnabled":
            if not isinstance(value, bool):
                raise ValueError("avoidance.maskEnabled 必须是布尔值")
            result[key] = value
            continue
        high = 100 if key in ("nearThreshold", "warningThreshold") else 1
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or not 0 <= value <= high:
            raise ValueError(f"avoidance.{key} 必须是 0..{high} 范围内的有限数字")
        result[key] = float(value)
    if result["warningThreshold"] < result["nearThreshold"]:
        raise ValueError("avoidance.warningThreshold 必须大于等于 nearThreshold")
    for lower, upper in (("roiTop", "roiBottom"), ("maskLeft", "maskRight"), ("maskTop", "maskBottom")):
        if result[lower] >= result[upper]:
            raise ValueError(f"avoidance.{lower} 必须小于 {upper}")
    for key in ("obstacleRatio", "minValidRatio"):
        if result[key] <= 0:
            raise ValueError(f"avoidance.{key} 必须大于 0")
    return result


@dataclass(frozen=True)
class _Classification:
    config: dict[str, float | bool]
    array: np.ndarray
    x: np.ndarray
    roi: np.ndarray
    valid: np.ndarray
    near: np.ndarray
    warning: np.ndarray


def _classify(depth: np.ndarray, config: dict[str, Any]) -> _Classification:
    """Single pixel geometry/threshold source for both decisions and rendering."""
    cfg = validate_config(config)
    array = np.asarray(depth)
    if array.ndim != 2 or not all(array.shape) or array.dtype.kind not in "fiu":
        raise ValueError("depth 必须是非空二维数字数组")
    height, width = array.shape
    x = (np.arange(width)[None, :] + 0.5) / width
    y = (np.arange(height)[:, None] + 0.5) / height
    progress = (y - cfg["roiTop"]) / (cfg["roiBottom"] - cfg["roiTop"])
    roi = ((y >= cfg["roiTop"]) & (y < cfg["roiBottom"])
           & (x >= 0.25 * (1 - progress)) & (x < 1 - 0.25 * (1 - progress)))
    role = ((x >= cfg["maskLeft"]) & (x < cfg["maskRight"])
            & (y >= cfg["maskTop"]) & (y < cfg["maskBottom"]))
    valid = np.isfinite(array) & (array >= 0) & (array <= 1)
    # Omission retains legacy masking; disabling preserves validated geometry for redraw.
    if cfg.get("maskEnabled", True):
        valid &= ~role
    far = (1 - array.astype(np.float64)) * 100
    near = roi & valid & (far <= cfg["nearThreshold"])
    warning = roi & valid & (far <= cfg["warningThreshold"])
    return _Classification(cfg, array, x, roi, valid, near, warning)


def masks(depth: np.ndarray, config: dict[str, Any]) -> tuple[np.ndarray, np.ndarray]:
    """(near, warning) pixel masks, exactly the red and amber-or-red pixels of `analyze_with_image`."""
    classified = _classify(depth, config)
    return classified.near, classified.warning


def near_mask(depth: np.ndarray, config: dict[str, Any]) -> np.ndarray:
    """Pixels classified as a near obstacle: exactly the red pixels of `analyze_with_image`.

    One definition for the overlay, the sector decision and any planner that must not route
    through what the avoidance would stop for.
    """
    return _classify(depth, config).near


def analyze(depth: np.ndarray, config: dict[str, Any]) -> dict[str, Any]:
    """Summarize valid pixels after role exclusion; unknown center means stop.

    ROI edges widen from (25%,75%) at roiTop to (0%,100%) at roiBottom.
    validRatio denominator includes role-occluded pixels: exclusion is not free space.
    distance is the 20th percentile of relative far scores, not meters.
    """
    return _summarize(_classify(depth, config))


def analyze_with_image(depth: np.ndarray, config: dict[str, Any]) -> tuple[dict[str, Any], np.ndarray]:
    """Return hints and matching BGRA overlay (red near, amber warning-only).

    Other pixels, including excluded/invalid pixels, are fully transparent.
    Pixel colors do not depend on sector-level obstacleRatio/minValidRatio gates.
    """
    classified = _classify(depth, config)
    image = np.zeros((*classified.array.shape, 4), dtype=np.uint8)
    image[classified.warning] = (0, 191, 255, 255)
    image[classified.near] = (0, 0, 255, 255)
    return _summarize(classified), image


def _summarize(classified: _Classification) -> dict[str, Any]:
    cfg, array, x = classified.config, classified.array, classified.x
    roi, valid = classified.roi, classified.valid
    summary: dict[str, Any] = {}
    known = {}
    for index, name in enumerate(("left", "center", "right")):
        sector = roi & (x >= index / 3) & (x < (index + 1) / 3)
        total = int(np.count_nonzero(sector))
        selected = sector & valid
        count = int(np.count_nonzero(selected))
        ratio = count / total if total else 0.0
        known[name] = count > 0 and ratio >= cfg["minValidRatio"]
        far = (1 - array[selected].astype(np.float64)) * 100
        summary[name] = {
            "distance": round(float(np.percentile(far, 20)), 2) if count else None,
            "blockedRatio": float(np.mean(classified.near[selected])) if count else None,
            "warningRatio": float(np.mean(classified.warning[selected])) if count else None,
            "validRatio": ratio,
        }
    decision = "stop"
    if known["center"]:
        clear = {name: known[name] and summary[name]["warningRatio"] < cfg["obstacleRatio"]
                 for name in ("left", "center", "right")}
        # Warn early, but never continue forward into an already near-blocked
        # center. In that case only a warning-clear lateral escape is selected.
        center_near = summary["center"]["blockedRatio"] >= cfg["obstacleRatio"]
        candidates = [name for name in ("left", "right") if clear[name]]
        if center_near and candidates:
            side = max(candidates, key=lambda name: (
                -summary[name]["warningRatio"], summary[name]["distance"]))
            decision = f"lateral_{side}"
        elif not center_near:
            # A masked center strip alone cannot establish character clearance.
            if all(clear.values()):
                decision = "forward"
            elif clear["right"] and known["left"] and not clear["left"]:
                decision = "right"
            elif clear["left"] and known["right"] and not clear["right"]:
                decision = "left"
            elif not clear["center"] and candidates:
                decision = max(candidates, key=lambda name: (
                    -summary[name]["warningRatio"], summary[name]["distance"]))
    if decision == "forward":
        reason = "center_clear"
    elif decision != "stop":
        reason = f"avoid_{decision}"
    else:
        reason = "center_unobserved" if not known["center"] else "no_clear_sector"
    return {**summary, "decision": decision, "reason": reason}
