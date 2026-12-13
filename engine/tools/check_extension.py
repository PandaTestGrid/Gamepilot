"""Install a trusted tool extension and verify its UI metadata and local model SDK."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from gamepilot.core.extensions import EXTENSIONS
from gamepilot.core.model_components import MODEL_COMPONENTS


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--install", type=Path)
    parser.add_argument("--id", default="douzero")
    parser.add_argument("--panel", default="table")
    parser.add_argument("--request", type=Path, required=True)
    parser.add_argument("--expect-key", default=None)
    args = parser.parse_args()
    if args.install:
        print(json.dumps(EXTENSIONS.install(str(args.install)), ensure_ascii=False))
    panel = EXTENSIONS.read_panel(args.id, args.panel)
    request = json.loads(args.request.read_text(encoding="utf-8"))
    result = EXTENSIONS.infer(args.id, request["input"], 10000)
    # 组件可自行决定是否再包一层 `{result}`（douzero 有，pikafish 直接返回分析结果）。
    payload = result.get("result", result) if isinstance(result, dict) else result
    assert isinstance(payload, dict) and payload, "Extension result must be a non-empty object"
    if args.expect_key is not None:
        assert args.expect_key in payload, f"Extension result lacks {args.expect_key}"
    EXTENSIONS.set_enabled(args.id, False)
    try:
        EXTENSIONS.read_panel(args.id, args.panel)
    except PermissionError:
        pass
    else:
        raise AssertionError("Disabled extension still has UI access")
    finally:
        EXTENSIONS.set_enabled(args.id, True)
    print(
        json.dumps(
            {
                "extension": panel["extension"],
                "panel": panel["panel"],
                "htmlBytes": len(panel["html"].encode()),
                "response": result,
            },
            ensure_ascii=False,
            indent=2,
        )
    )


if __name__ == "__main__":
    try:
        main()
    finally:
        EXTENSIONS.shutdown()
        MODEL_COMPONENTS.shutdown()
