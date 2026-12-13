"""NDJSON entry point for the HappyPerf collector component.

The host starts this file with an embedded CPython:
    <runtime> -B -u worker.py
It reads one JSON request per line on stdin and writes exactly one JSON response
line per request on stdout. HappyPerf's own logs are redirected to stderr.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import traceback
from pathlib import Path

MAX_LINE_BYTES = 1024 * 1024


def _parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="HappyPerf collector component")
    parser.add_argument("--happyperf-dir", default=None, help="HappyClient 目录（源码或组件内 client/）")
    parser.add_argument("--data-dir", default=None, help="插件数据目录；也可由 hello 传入")
    parser.add_argument("--adb-path", default=None, help="显式 adb 可执行文件")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = _parse_args(list(sys.argv[1:] if argv is None else argv))

    package_root = Path(__file__).resolve().parent
    client_dir = Path(args.client_dir).resolve() if args.client_dir else package_root / "client"
    if not (client_dir / "devices").is_dir():
        print(f"HappyPerf 目录不可用: {client_dir}", file=sys.stderr, flush=True)
        return 2

    # 协议通道必须在任何库调用前固定：先把真正的 stdout 句柄复制出来专供协议，
    # 再把 fd 1 指到 stderr。只改 sys.stdout 不够 —— adb 之类的子进程继承 fd 1，
    # 它们打印的 "file pushed" 会混进 NDJSON，宿主就会 JSONDecodeError。
    protocol_fd = os.dup(sys.stdout.fileno())
    os.dup2(sys.stderr.fileno(), sys.stdout.fileno())
    protocol_out = os.fdopen(protocol_fd, "w", encoding="utf-8", buffering=1)
    sys.stdout = sys.stderr

    from perfdeck_collector.service import Service

    service = Service(
        client_dir=client_dir,
        adb_path=args.adb_path,
        data_dir=Path(args.data_dir) if args.data_dir else None,
    )

    print(f"perfdeck-collector ready (happyperf={client_dir})", file=sys.stderr, flush=True)
    try:
        for raw in sys.stdin.buffer:
            if len(raw) > MAX_LINE_BYTES:
                _write(protocol_out, {"id": 0, "error": "请求超过 1 MiB"})
                continue
            line = raw.decode("utf-8", errors="replace").strip()
            if not line:
                continue
            request_id = 0
            try:
                request = json.loads(line)
                if not isinstance(request, dict):
                    raise ValueError("请求必须是 JSON 对象")
                request_id = request.get("id")
                if not isinstance(request_id, int) or isinstance(request_id, bool):
                    raise ValueError("id 必须是整数")
                payload = request.get("input")
                if not isinstance(payload, dict):
                    raise ValueError("input 必须是 JSON 对象")
                if payload.get("op") == "shutdown":
                    result = service.shutdown()
                    _write(protocol_out, {"id": request_id, "result": result})
                    return 0
                result = service.handle(payload)
                _write(protocol_out, {"id": request_id, "result": result})
            except BaseException as exc:  # noqa: BLE001 - 协议层必须把任何异常变成一行错误
                detail = str(exc).strip() or exc.__class__.__name__
                print(traceback.format_exc(), file=sys.stderr, flush=True)
                _write(protocol_out, {"id": request_id, "error": detail})
    finally:
        # stdin EOF / 宿主关闭：先关隧道再退出，避免手机侧残留 RemotePairing 会话。
        try:
            service.shutdown()
        except Exception:
            pass
    return 0


def _write(stream, payload: dict) -> None:
    try:
        line = json.dumps(payload, ensure_ascii=False, allow_nan=False)
    except (TypeError, ValueError) as exc:
        line = json.dumps({"id": payload.get("id", 0), "error": f"响应序列化失败: {exc}"}, ensure_ascii=False)
    stream.write(line + "\n")
    stream.flush()


if __name__ == "__main__":
    raise SystemExit(main())