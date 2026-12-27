"""Read-only sampling for the Download Watch extension view."""

from __future__ import annotations

import base64

import cv2
import numpy as np
from detection import detect_percent

from gamepilot_extension import Extension

ext = Extension()


@ext.rpc("invoke")
def invoke(ctx, params):
    if params.get("method") != "sample":
        raise ValueError("不支持的进度监视操作")
    device_id = (params.get("params") or {}).get("deviceId")
    if not isinstance(device_id, str) or not device_id.strip():
        raise ValueError("请选择已连接的安卓设备")
    frame = ctx.capture(device_id)
    jpg = np.frombuffer(base64.b64decode(frame["imageBase64"]), dtype=np.uint8)
    image = cv2.imdecode(jpg, cv2.IMREAD_GRAYSCALE)
    if image is None:
        raise ValueError("无法读取设备画面")
    return {"frameId": frame["frameId"], "percent": detect_percent(image)}


if __name__ == "__main__":
    ext.run()
