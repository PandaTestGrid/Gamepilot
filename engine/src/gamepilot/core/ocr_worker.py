"""独立 OCR 子进程：只用自己的 stdin/stdout，绝不碰引擎 JSON-RPC 管道。"""

from __future__ import annotations

import contextlib
import logging
import sys
from typing import IO, Any

from gamepilot.core.worker_process import protocol_output, serve_worker

logger = logging.getLogger("gamepilot.ocr.worker")


def main() -> int:
    with protocol_output() as output:
        return _run(output)


def _run(output: IO[bytes]) -> int:
    # Native libraries may emit progress while importing, before model creation.
    from gamepilot.core.frame import Frame
    from gamepilot.core.geometry import Rect
    from gamepilot.core.ocr import OcrManager, _make_rapidocr, resolve_model_dir
    from gamepilot.core.worker_ipc import limit_runtime_threads, write_message

    limit_runtime_threads()
    try:
        mgr = OcrManager()
        mgr._engine = _make_rapidocr(resolve_model_dir())
        write_message(output, {"type": "ready"})
    except Exception as exc:
        with contextlib.suppress(Exception):
            write_message(output, {"type": "error", "error": str(exc)})
        return 1

    def handle(job: Any) -> dict[str, Any]:
        frame = Frame(image=job["image"], size=(int(job["width"]), int(job["height"])))
        rect_raw = job.get("rect")
        if rect_raw is not None:
            region = Rect(
                float(rect_raw[0]),
                float(rect_raw[1]),
                float(rect_raw[2]),
                float(rect_raw[3]),
            ).clamp()
            payload = mgr._recognize_region(mgr._engine, frame, region)
        else:
            payload = mgr._recognize_full(mgr._engine, frame)
        return {"type": "result", "payload": payload}

    return serve_worker(
        handle, logger=logger, failure_log="OCR 子进程识别失败", accept=lambda job: job is not None, output=output
    )


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, stream=sys.stderr, format="%(levelname)s %(name)s: %(message)s")
    raise SystemExit(main())
