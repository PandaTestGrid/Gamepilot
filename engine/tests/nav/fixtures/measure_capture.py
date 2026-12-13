"""Diagnostic artifacts only: constructed reference, not original user profile."""

import base64
from pathlib import Path

import cv2
import numpy as np

from gamepilot.nav import fixed_arrow_matcher as m

root = Path(__file__).parent
image = cv2.imread(str(root / "fixed_arrow_capture.png"))
h, w = image.shape[:2]
_, png = cv2.imencode(".png", image)
sample = {
    "id": "constructed-diagnostic",
    "image": "data:image/png;base64," + base64.b64encode(png).decode(),
    "width": w,
    "height": h,
    "polygon": [[x / (w - 1), y / (h - 1)] for x, y in [[104, 88], [165, 88], [165, 140], [104, 140]]],
    "center": [135 / (w - 1), 112 / (h - 1)],
    "tip": [110 / (w - 1), 105 / (h - 1)],
}
r = m._prepare(sample)
for name in ("fixed_arrow_capture", "fixed_arrow_capture_cross"):
    frame = cv2.imread(str(root / (name + ".png")))
    seg = m._segment(frame, r.color, r.tolerance) != 0
    lab = cv2.cvtColor(frame, cv2.COLOR_BGR2LAB)
    warm = (lab[:, :, 1] > 122) & (lab[:, :, 2] > 142) & (lab[:, :, 0] > 100)
    print(
        name,
        "model",
        r.color,
        r.tolerance,
        "reference_area",
        r.area,
        "seg",
        seg.sum(),
        "warm",
        warm.sum(),
        "overlap",
        (seg & warm).sum(),
        "extra",
        (seg & ~warm).sum(),
    )
    overlay = frame.copy()
    overlay[seg] = (0.4 * overlay[seg] + 0.6 * np.array([0, 255, 0])).astype(np.uint8)
    cv2.imwrite(str(root / (name + "_overlay.png")), overlay)
    cv2.imwrite(str(root / (name + "_mask.png")), seg.astype(np.uint8) * 255)
print(
    "same-frame-status",
    m.observe(image, {"activeTargetId": "a", "targets": [{"id": "a", "samples": [sample]}]})["status"],
)
