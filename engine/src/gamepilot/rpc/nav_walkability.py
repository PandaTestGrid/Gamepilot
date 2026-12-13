"""Independent walkability RPC registration, separate from source-map editing."""
from typing import Any

from ..nav import walkability, walkability_analysis, walkability_region
from .params import require_str


def register(server: Any) -> None:
    @server.method("nav.walkability.analyze")
    def analyze(params: dict[str, Any]) -> dict[str, Any]:
        return walkability_analysis.analyze(require_str(params, "id"), params)

    @server.method("nav.walkability.region")
    def region(params: dict[str, Any]) -> dict[str, Any]:
        return walkability_region.payload(require_str(params, "id"), params)

    @server.method("nav.walkability.load")
    def load(params: dict[str, Any]) -> dict[str, Any]:
        map_id = require_str(params, "id")
        return walkability.payload(map_id, walkability.load(map_id), include_raster=params.get("includeRaster") is not False)

    def change(params: dict[str, Any], *, save: bool = False) -> dict[str, Any]:
        map_id = require_str(params, "id")
        result = walkability.update(map_id, params.get("revision"), params.get("operations"), params.get("candidate"), save=save)
        return walkability.payload(map_id, result, include_raster=params.get("includeRaster") is not False)

    @server.method("nav.walkability.preview")
    def preview(params: dict[str, Any]) -> dict[str, Any]:
        return change(params)

    @server.method("nav.walkability.apply")
    def apply(params: dict[str, Any]) -> dict[str, Any]:
        return change(params)

    @server.method("nav.walkability.save")
    def save(params: dict[str, Any]) -> dict[str, Any]:
        return change(params, save=True)
