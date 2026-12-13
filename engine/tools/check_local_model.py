"""Opt-in live workflow smoke test, requiring no models in GamePilot.

uv run python tools/check_local_model.py --request S:/game/douzero-test/examples/douzero-opening.json
"""

from __future__ import annotations

import argparse
import json
import tempfile
import time
from pathlib import Path

from gamepilot.core.flow.flow_engine import FlowEngine
from gamepilot.core.frame import Frame
from gamepilot.core.graph import Graph
from gamepilot.core.model_components import MODEL_COMPONENTS
from gamepilot.devices.synthetic_test import SyntheticController


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--request", type=Path, required=True)
    parser.add_argument("--component", default="douzero-int8")
    parser.add_argument("--install", type=Path, help="Install a trusted component ZIP before testing")
    args = parser.parse_args()
    if args.install:
        MODEL_COMPONENTS.install(str(args.install))
    request = json.loads(args.request.read_text(encoding="utf-8"))
    payload = {"version": 1, "nodes": [], "edges": [], "recognizers": {}, "flow": {"steps": [
        {"id": "start", "type": "manual"},
        {"id": "infer", "type": "inference", "params": {
            "component": args.component, "input": json.dumps(request["input"]),
            "output": "decision", "timeout_ms": 10000,
        }},
    ]}}
    with tempfile.TemporaryDirectory() as root:
        graph = Graph.from_dict(payload, root, str(Path(root) / "graph.json"))
        engine = FlowEngine(graph, SyntheticController())
        engine.start()
        for index in range(1200):
            engine.tick(Frame(image=None, size=(1, 1), index=index))
            if engine.result != "running":
                break
            time.sleep(0.01)
        if engine.result != "success":
            raise RuntimeError(f"Workflow failed: {engine.result}")
        decision = engine.variables.get("decision")
        if not isinstance(decision, str):
            raise RuntimeError("Inference result was not written")
        print(json.dumps({"workflow_status": engine.result, "response": json.loads(decision)},
                         ensure_ascii=False, indent=2))


if __name__ == "__main__":
    try:
        main()
    finally:
        MODEL_COMPONENTS.shutdown()
