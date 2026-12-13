"""Trusted local component: NDJSON stdin/stdout, no sockets or HTTP imports."""

import json
import os
import sys
from pathlib import Path

from gomoku_rapfi.runtime import Runtime

ROOT = Path(__file__).resolve().parent
MAX_LINE = 65536


def main():
    sys.stdin.reconfigure(encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    sys.stderr.reconfigure(encoding="utf-8")
    # GOMOKU_ENGINE lets tests swap in fake engines (os.pathsep-separated, tried in order);
    # production always uses the packaged engine/ directory (AVX2 build, SSE fallback).
    override = os.environ.get("GOMOKU_ENGINE")
    runtime = Runtime(ROOT / "engine", override.split(os.pathsep) if override else None)
    try:
        for line in sys.stdin:
            request_id = None
            try:
                if len(line.encode("utf-8")) > MAX_LINE:
                    raise ValueError("request line exceeds 65536 bytes")
                request = json.loads(line)
                if not isinstance(request, dict):
                    raise ValueError("request must be an object")  # noqa: TRY004 - mirrors douzero worker
                request_id = request.get("id")
                if set(request) != {"id", "model", "input"}:
                    raise ValueError("request requires exactly id, model and input")
                if type(request_id) not in (str, int):
                    raise ValueError("id must be a string or integer")
                response = {
                    "id": request_id,
                    "result": runtime.infer(request["model"], request["input"]),
                }
            except (ValueError, TypeError) as exc:
                response = {"id": request_id, "error": str(exc)}
            except Exception as exc:  # noqa: BLE001 - protocol must never leak a traceback
                print(f"inference failed: {exc}", file=sys.stderr, flush=True)
                response = {"id": request_id, "error": "model inference failed"}
            print(json.dumps(response, ensure_ascii=False, allow_nan=False), flush=True)
    finally:
        runtime.close()


if __name__ == "__main__":
    main()
