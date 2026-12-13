"""数据标注辅助域 RPC：`assist.annotate`（本地 YOLOE 单帧标注）。

与 `recognizer.preview`（AI 识别的实时检测）分开：
- 本域只调用 `sessions/assist_annotate.py`，走独立的 `YOLO_ASSIST_POOL`；
- 不依赖设备会话，因此已录制帧也能标注；
- 同一个 `targetId` 原样回传，前端据此确认结果对应哪一帧。

参数（均为必填，除非注明）：
- `assistModel`: 已安装的 YOLOE 模型文件名（`*.pt`）
- `targetImage`: 目标图 data URL
- `targetId`: 前端生成的唯一 id（回传用）
- `examples`: `[{rect: [x,y,w,h] 归一化, label, image?}]`
- `conf` / `iou` / `imgsz`: 可选，默认与界面一致
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from ..protocol import METHOD_ASSIST_ANNOTATE
from ..sessions import assist_annotate
from .params import require_str

if TYPE_CHECKING:  # 避免循环导入
    from .session import SessionManager
    from .stdio import RpcServer


def register(server: RpcServer, manager: SessionManager | None) -> None:
    """注册辅助标注方法。本域不使用设备会话，`manager` 仅为与其他域签名一致。"""
    _ = manager

    @server.method(METHOD_ASSIST_ANNOTATE)
    def _assist_annotate(params: dict[str, Any]) -> dict[str, Any]:
        examples = params.get("examples")
        if not isinstance(examples, list):
            raise ValueError("examples 必须是数组")
        return assist_annotate.annotate_frame(
            model=require_str(params, "assistModel"),
            target_image=require_str(params, "targetImage"),
            target_id=require_str(params, "targetId"),
            examples=[dict(item) for item in examples if isinstance(item, dict)],
            conf=float(params.get("conf", 0.3)),
            iou=float(params.get("iou", 0.45)),
            imgsz=int(params.get("imgsz", 640)),
            tile=bool(params.get("tile", False)),
            tile_size=int(params.get("tileSize", 640)),
            tile_overlap=float(params.get("tileOverlap", 0.2)),
            prompts_input=params.get("textPrompts"),
            roi=params.get("roi"),
        )
