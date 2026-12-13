"""兼容壳：标注项目 bundle 实现已迁至 gamepilot.core.annotation_projects。"""

from __future__ import annotations

from gamepilot.core.annotation_projects import (
    MAX_MANIFEST_BYTES as MAX_MANIFEST_BYTES,
)
from gamepilot.core.annotation_projects import (
    MAX_PROJECT_BYTES as MAX_PROJECT_BYTES,
)
from gamepilot.core.annotation_projects import (
    attach_annotation_project as attach_annotation_project,
)
from gamepilot.core.annotation_projects import (
    open_annotation_project as open_annotation_project,
)
from gamepilot.core.annotation_projects import (
    save_annotation_project as save_annotation_project,
)

__all__ = [
    "MAX_MANIFEST_BYTES",
    "MAX_PROJECT_BYTES",
    "attach_annotation_project",
    "open_annotation_project",
    "save_annotation_project",
]
