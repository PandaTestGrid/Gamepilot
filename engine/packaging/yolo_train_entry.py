"""YOLO 训练 bootstrap 入口（开发态：`GAMEPILOT_YOLO_TRAINER_PYTHON` + engine/src）。

训练依赖（torch/ultralytics）由宿主 Python 环境提供（Lead 的 trainer venv）；本脚本只做两件事：

1. 把 engine/src 注入 `sys.path[0]`（环境变量 `GAMEPILOT_YOLO_TRAINER_ENGINE_SRC` 优先，
   否则按本文件位置推 `engine/src`），让 `gamepilot` 可 import；
2. 按 `job.json` 的 `method` 分发：`classifier` → `gamepilot.core.training.classifier_trainer.main()`，
   其余（缺省 / `yolo`）→ `gamepilot.core.yolo.yolo_trainer.main()`；两者都读 `--job <job.json>`、
   跑训练、写 NDJSON 到 stdout。

由 `core/training/training_jobs.py` 这样启动：
    <GAMEPILOT_YOLO_TRAINER_PYTHON> <engine>/packaging/yolo_train_entry.py --job <job.json>

组件 `--train` 路径不经过本脚本（组件 exe 自己分派），见 `build_yolo_component.py`。
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

#: 宿主注入的 engine/src 路径（缺省按脚本位置推）
ENGINE_SRC_ENV = "GAMEPILOT_YOLO_TRAINER_ENGINE_SRC"


def _engine_src() -> Path:
    override = os.environ.get(ENGINE_SRC_ENV, "").strip()
    if override:
        return Path(override)
    return Path(__file__).resolve().parent.parent / "src"


def bootstrap() -> Path:
    """把 engine/src 放到 sys.path 最前面并返回它。"""
    engine_src = _engine_src()
    if not engine_src.is_dir():
        raise SystemExit(f"engine/src 不存在: {engine_src}（设置 GAMEPILOT_YOLO_TRAINER_ENGINE_SRC 指过去）")
    path = str(engine_src)
    if path not in sys.path:
        sys.path.insert(0, path)
    return engine_src


bootstrap()



def job_method(argv: list[str]) -> str:
    """读 `--job <path>` 指向的 job.json 的 `method`；读不到一律当 yolo（由具体 trainer 报错）。"""
    try:
        path = argv[argv.index("--job") + 1]
        with open(path, encoding="utf-8") as handle:
            method = json.load(handle).get("method")
    except (ValueError, IndexError, OSError, AttributeError):
        return "yolo"
    return method if isinstance(method, str) else "yolo"


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    if job_method(args) == "classifier":
        from gamepilot.core.training.classifier_trainer import main as trainer_main
    else:
        from gamepilot.core.yolo.yolo_trainer import main as trainer_main
    return trainer_main(args)


if __name__ == "__main__":
    raise SystemExit(main())
