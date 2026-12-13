"""Independent preview worker; no command sent to the frozen YOLO worker."""
from __future__ import annotations

import logging

from .worker_process import protocol_output, serve_worker


def main() -> int:
    with protocol_output() as output:
        from .segmentation_models import Segmenter, prepare
        from .segmentation_runtime import asset_paths
        from .worker_ipc import limit_runtime_threads, read_message_blocking, write_message
        limit_runtime_threads()
        try:
            job = read_message_blocking(__import__("sys").stdin.buffer)
            assets = job.get("assets") or asset_paths()
            capabilities = prepare(assets)
            segmenter = Segmenter(assets)
            write_message(output, {"type": "ready", "capabilities": capabilities})
        except Exception as exc:
            write_message(output, {"type": "ready_error", "error": str(exc)})
            return 1
        return serve_worker(segmenter.estimate, logger=logging.getLogger(__name__), failure_log="Preview segmentation failed", output=output)


if __name__ == "__main__":
    raise SystemExit(main())
