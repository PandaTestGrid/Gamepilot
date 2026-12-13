"""Map image operations: no device session or inherited navigation calibration."""
from typing import Any

from ..nav import image_edit, store
from ..nav.image_ocr import MapOcrJobs
from .params import require_str


def register(server: Any) -> None:
    jobs = MapOcrJobs()

    def source(params: dict[str, Any]):
        map_id = require_str(params, "id")
        _navmap, image = store.load_map(map_id)
        return map_id, image_edit.render(image, params.get("edits"))

    @server.method("nav.image.render")
    def render(params: dict[str, Any]) -> dict[str, Any]:
        _map_id, image = source(params)
        return image_edit.preview(image)

    @server.method("nav.image.export")
    def export(params: dict[str, Any]) -> dict[str, Any]:
        _map_id, image = source(params)
        overwrite = params.get("overwrite", False)
        if type(overwrite) is not bool:
            raise ValueError("overwrite 必须是布尔值")
        path = image_edit.export_image(image, params.get("path"), params.get("format"), overwrite=overwrite)
        return {"path": path, "width": image.shape[1], "height": image.shape[0]}

    @server.method("nav.image.ocr")
    def ocr(params: dict[str, Any]) -> dict[str, Any]:
        map_id, image = source(params)
        return jobs.start(map_id, image, server.notify)

    @server.method("nav.image.ocr.status")
    def ocr_status(params: dict[str, Any]) -> dict[str, Any]:
        return jobs.status(require_str(params, "jobId"))

    @server.method("nav.image.ocr.cancel")
    def ocr_cancel(params: dict[str, Any]) -> dict[str, Any]:
        return jobs.cancel(require_str(params, "jobId"))
