"""Discover an external Python and local model/dependency assets, never install."""
from __future__ import annotations

import os
import shutil
import sys
from pathlib import Path
from typing import Any

from ..config import config_dir
from .yolo import yolo_component


def python_candidates() -> list[str]:
    explicit = os.environ.get("GAMEPILOT_SEGMENTATION_PYTHON")
    if explicit:
        return [explicit]
    candidates = [] if getattr(sys, "frozen", False) else [sys.executable]
    candidates.extend(filter(None, (shutil.which("python"), shutil.which("python3"))))
    # uv prepends its venv to PATH; enumerate registered global interpreters too.
    if os.name == "nt":
        import contextlib
        import winreg

        for hive in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
            with contextlib.suppress(OSError), winreg.OpenKey(hive, r"Software\Python\PythonCore") as root:
                for index in range(winreg.QueryInfoKey(root)[0]):
                    version = winreg.EnumKey(root, index)
                    with contextlib.suppress(OSError), winreg.OpenKey(root, version + r"\InstallPath") as key:
                        directory = winreg.QueryValue(key, None)
                        executable = Path(directory) / "python.exe"
                        if executable.is_file():
                            candidates.append(str(executable))
    return list(dict.fromkeys(candidates))


def asset_paths() -> dict[str, str]:
    component = yolo_component.worker_exe()
    component_dir = component.parent if component else Path(config_dir()) / "components" / "yolo"
    # Developer checkout fallback is relative, not a user-specific path. Packaged apps
    # use the user data components directory or explicit environment overrides.
    dev = Path(__file__).resolve().parents[4] / "artifacts" / "semantic-validation"
    semantic_root = Path(config_dir()) / "components" / "semantic"
    if not semantic_root.exists() and dev.exists():
        semantic_root = dev
    return {
        "yoloModelDir": str(yolo_component.model_dir()),
        "clipDir": os.environ.get("GAMEPILOT_SEGMENTATION_CLIP_DIR", str(component_dir / "_internal" / "clip")),
        "clipWeight": str(component_dir / "mobileclip_blt.ts"),
        "semanticModel": os.environ.get("GAMEPILOT_SEGMENTATION_SEMANTIC_MODEL", str(semantic_root / "segformer-b0-ade" / "model")),
        "deps": os.environ.get("GAMEPILOT_SEGMENTATION_RUNTIME_DIR", str(semantic_root / "segformer-deps")),
    }


def resolve_model(mode: str, name: str | None, assets: dict[str, str]) -> Path:
    if mode == "semantic":
        if name in (None, "segformer-b0-ade"):
            return Path(assets["semanticModel"])
        return Path(name).expanduser().resolve()
    if name is None:
        name = "yoloe-11s-seg.pt"
    path = Path(name).expanduser()
    return path if path.is_absolute() else Path(assets["yoloModelDir"]) / path


def bootstrap(python: str) -> tuple[list[str], dict[str, str]]:
    env = os.environ.copy()
    for key in ("OMP_NUM_THREADS", "MKL_NUM_THREADS", "OPENBLAS_NUM_THREADS", "NUMEXPR_NUM_THREADS"):
        env[key] = "1"
    # Import the current source worker, never an installed frozen detection worker.
    source = str(Path(__file__).resolve().parents[2])
    env["PYTHONPATH"] = source + (os.pathsep + env["PYTHONPATH"] if env.get("PYTHONPATH") else "")
    env["YOLO_AUTOINSTALL"] = "false"
    env["HF_HUB_OFFLINE"] = "1"
    env["TRANSFORMERS_OFFLINE"] = "1"
    return [python, "-m", "gamepilot.core.segmentation_worker"], env


def model_catalog(assets: dict[str, str]) -> list[dict[str, Any]]:
    entries = [("yoloe-11s-seg.pt", "YOLOE", "yoloe"), ("segformer-b0-ade", "SegFormer B0 ADE20K", "semantic")]
    return [{"id": key, "label": label, "mode": mode, "present": resolve_model(mode, key, assets).exists()} for key, label, mode in entries]
