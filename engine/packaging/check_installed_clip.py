"""Manual smoke: exercise the installed frozen worker's CLIP tokenizer via config."""
from __future__ import annotations

import argparse
import os
import subprocess
from pathlib import Path

import numpy as np

from gamepilot.core.worker_ipc import read_message, write_message

parser = argparse.ArgumentParser()
parser.add_argument("--component", type=Path, default=Path(os.environ["APPDATA"]) / "gamepilot/components/yolo/0.2.0")
parser.add_argument("--models", type=Path, default=Path(os.environ["APPDATA"]) / "gamepilot/components/yolo/0.2.0/models")
args = parser.parse_args()
base = args.component.resolve()
env = os.environ.copy()
env["GAMEPILOT_YOLO_MODEL_DIR"] = str(args.models.resolve())
env["GAMEPILOT_YOLO_MODEL"] = "yoloe-11s-seg.pt"
with (base / "clip-smoke-stderr.log").open("wb") as log:
    proc = subprocess.Popen([str(base / "gamepilot-yolo.exe"), "--worker"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=log, env=env)
    try:
        assert proc.stdout is not None and proc.stdin is not None
        ready = read_message(proc.stdout, 120, label="YOLO")
        print("ready:", ready, flush=True)
        assert ready.get("type") == "ready", ready
        write_message(proc.stdin, {"type": "config", "classes": ["person"], "examples": []})
        result = read_message(proc.stdout, 120, label="YOLO")
        print("CLIP config:", result, flush=True)
        assert result.get("type") == "config_ok", result
        write_message(proc.stdin, {"type": "infer", "image": np.zeros((480, 640, 3), dtype=np.uint8), "imgsz": 640})
        result = read_message(proc.stdout, 120, label="YOLO")
        print("inference:", result, flush=True)
        assert result.get("type") == "result", result
    finally:
        proc.kill()
        proc.wait(timeout=20)
