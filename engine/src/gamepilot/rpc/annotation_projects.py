"""Durable annotation project RPC, independent of workflow project.get/set."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from ..protocol import METHOD_ANNOTATION_PROJECT_OPEN, METHOD_ANNOTATION_PROJECT_SAVE
from .params import require_str

if TYPE_CHECKING:
    from .session import SessionManager
    from .stdio import RpcServer


def register(server: RpcServer, manager: SessionManager) -> None:
    @server.method(METHOD_ANNOTATION_PROJECT_SAVE)
    def _save(params: dict[str, Any]) -> dict[str, Any]:
        recording_ids = params.get("recordingIds")
        project = params.get("project")
        if not isinstance(recording_ids, list) or any(not isinstance(item, str) for item in recording_ids):
            raise ValueError("recordingIds 必须是字符串数组")
        if not isinstance(project, dict):
            raise ValueError("project 必须是 JSON 对象")
        return manager.get(require_str(params, "deviceId")).save_annotation_project(
            require_str(params, "path"), recording_ids, project
        )

    @server.method(METHOD_ANNOTATION_PROJECT_OPEN)
    def _open(params: dict[str, Any]) -> dict[str, Any]:
        return manager.get(require_str(params, "deviceId")).open_annotation_project(require_str(params, "path"))
