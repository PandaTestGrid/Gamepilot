"""YOLO 组件入口（构建时生成，勿手改）。"""

from __future__ import annotations

import os
import sys
from pathlib import Path


def _bootstrap() -> None:
    # 模型放在 exe 同级的 models/（onedir），把路径告诉推理层
    base = Path(sys.executable).resolve().parent
    for candidate in (base / "models", Path(getattr(sys, "_MEIPASS", base)) / "models"):
        if candidate.is_dir():
            os.environ.setdefault("GAMEPILOT_YOLO_MODEL_DIR", str(candidate))
            break
    # 组件里可以放多个权重：manifest 的 defaultModel 决定默认用哪个
    manifest = base / "manifest.json"
    if manifest.is_file():
        try:
            data = json.loads(manifest.read_text(encoding="utf-8"))
            model = str(data.get("defaultModel") or "").strip()
            if model:
                os.environ.setdefault("GAMEPILOT_YOLO_MODEL", model)
        except Exception:
            pass
    # 组件进程独占推理，但别把机器所有核吃满
    os.environ.setdefault("OMP_NUM_THREADS", "1")


_bootstrap()

from gamepilot.core.yolo_worker import main  # noqa: E402

if __name__ == "__main__":
    # 同一个组件 exe 两种模式：默认推理 worker；`--train` 走工具内训练（PIVOT v1）
    if "--train" in sys.argv[1:]:
        from gamepilot.core.yolo_trainer import main as train_main  # noqa: E402

        raise SystemExit(train_main(sys.argv[1:]))
    raise SystemExit(main())
