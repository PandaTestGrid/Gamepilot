"""Read-only, bounded original-map crops for native-detail AI inspection."""
from __future__ import annotations

from typing import Any

from . import store, walkability, walkability_ops


def payload(map_id: str, params: dict[str, Any]) -> dict[str, Any]:
    """Crop native source pixels before downscaling; never process or save the map.

    Output width/height describe the encoded PNG. Region coordinates and dimensions
    remain in original map pixels, including when the PNG has been downscaled.
    """
    max_side = walkability_ops.integer(params.get("maxSide", 1600), "maxSide", 128, 1600)
    with store._LOCK:
        _navmap, source = store.load_map(map_id)
        height, width = source.shape[:2]
        raw_region = params.get("region", {"x": 0, "y": 0, "width": width, "height": height})
        x, y, crop_width, crop_height = walkability_ops.rectangle(raw_region, width, height)
        # Read the saved revision under the same lock as the original source.
        # No coverage, processing, candidate, or mask colors belong in this image.
        revision = walkability._load(map_id, (height, width)).revision
        crop = source[y:y + crop_height, x:x + crop_width]
        image, output_width, output_height = store.preview_data_url(crop, max_side)
    return {
        "mapId": map_id,
        "image": image,
        "width": output_width,
        "height": output_height,
        "region": {"x": x, "y": y, "width": crop_width, "height": crop_height},
        "maskRevision": revision,
    }
