"""Workflow annotation RPCs do not require or mutate graph recognizers."""

from __future__ import annotations

import os
from typing import Any

from ..core import workflow_annotations
from ..protocol import METHOD_RECOGNIZER_ANNOTATIONS_LOAD, METHOD_RECOGNIZER_ANNOTATIONS_SAVE
from .params import optional_str, require_str


def register(server: Any, manager: Any) -> None:
    def root(params: dict[str, Any]) -> str:
        explicit = optional_str(params, "workflowRoot")
        if explicit:
            return os.path.realpath(os.path.abspath(os.path.expanduser(explicit)))
        device = optional_str(params, "deviceId")
        if device:
            session = manager.get(device)
            session._require_workflow()
            return session.project.root
        return manager._require_project().root

    @server.method(METHOD_RECOGNIZER_ANNOTATIONS_SAVE)
    def save(params: dict[str, Any]) -> dict[str, Any]:
        include_images = params.get("includeImages", True)
        if not isinstance(include_images, bool):
            raise ValueError("includeImages 必须是布尔值")
        annotations = params.get("annotations")
        if "images" in params:
            images = params["images"]
            if not isinstance(images, list) or not all(isinstance(image, str) for image in images):
                raise ValueError("images 必须是图片字符串数组")
            if not isinstance(annotations, list):
                raise ValueError("annotations 必须是数组")
            resolved = []
            for entry in annotations:
                if not isinstance(entry, dict):
                    raise ValueError("annotation 必须是对象")
                index = entry.get("imageId")
                if isinstance(index, bool) or not isinstance(index, int) or not 0 <= index < len(images):
                    raise ValueError("imageId 必须引用有效图片")
                resolved.append({key: value for key, value in entry.items() if key != "imageId"} | {"image": images[index]})
            annotations = resolved
        return workflow_annotations.save(
            root(params),
            require_str(params, "label"),
            annotations,
            old_label=optional_str(params, "oldLabel"),
            include_images=include_images,
        )

    @server.method(METHOD_RECOGNIZER_ANNOTATIONS_LOAD)
    def load(params: dict[str, Any]) -> dict[str, Any]:
        return workflow_annotations.load(root(params), require_str(params, "label"))
