"""Generate labelled synthetic evidence; not a recording of the user's device."""
from __future__ import annotations

import runpy
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

from gamepilot.nav.stitcher import Stitcher

root = Path(__file__).resolve().parents[2]
fixture = runpy.run_path(str(root / "engine/tests/nav/test_stitch_quality.py"))
page = fixture["news_page"]()
stitcher = Stitcher()
for top in (0, 83, 166, 249, 332, 415):
    assert stitcher.add(page[top:top + 500].copy())
new = stitcher.image()
assert np.array_equal(new, page[:915])
output = Image.new("RGB", (960, 955), "#eeeeee")
draw = ImageDraw.Draw(output)
labels = ["SYNTHETIC source: Chinese news cards", "Actual stitch: 6 frames, pixel diff = 0"]
for i, (pixels, label) in enumerate(zip((page[:915], new), labels, strict=True)):
    draw.text((i * 480 + 8, 8), label, fill="black")
    output.paste(Image.fromarray(pixels[:, :, ::-1]), (i * 480, 40))
output.save(root / "artifacts/nav-stitch-quality.png")
print(root / "artifacts/nav-stitch-quality.png")
