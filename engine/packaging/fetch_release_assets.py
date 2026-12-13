"""发布构建前补齐 vendor / OCR 模型（本地生成，不入库）。"""

from __future__ import annotations

import hashlib
import shutil
import sys
import urllib.request
from pathlib import Path

ENGINE_ROOT = Path(__file__).resolve().parent.parent
VENDOR_SERVER = ENGINE_ROOT / "vendor" / "scrcpy-server"
OCR_DIR = ENGINE_ROOT / "src" / "gamepilot" / "assets" / "ppocr_v4"
SCRCPY_VERSION = "5.0.1"
SCRCPY_SERVER_URL = (
    f"https://github.com/Genymobile/scrcpy/releases/download/v{SCRCPY_VERSION}/scrcpy-server-v{SCRCPY_VERSION}"
)
# Official v5.0.1 SHA256SUMS.txt, pinned so an existing stale vendor is never trusted.
SCRCPY_SERVER_SHA256 = "764eb6f79811d5211fe9df341120882ba9994c7a61b897d7bf3fb662e53bc536"
OCR_FILES = (
    "ch_PP-OCRv4_det_infer.onnx",
    "ch_ppocr_mobile_v2.0_cls_infer.onnx",
    "ch_PP-OCRv4_rec_infer.onnx",
)


def _venv_site_packages() -> Path | None:
    # Windows 的 venv 是 Lib/site-packages，POSIX 是 lib/pythonX.Y/site-packages。
    candidates = [ENGINE_ROOT / ".venv" / "Lib" / "site-packages"]
    posix_lib = ENGINE_ROOT / ".venv" / "lib"
    if posix_lib.is_dir():
        candidates.extend(sorted(posix_lib.glob("python*/site-packages")))
    for base in candidates:
        if base.is_dir():
            return base
    return None


def ensure_ocr_models() -> None:
    OCR_DIR.mkdir(parents=True, exist_ok=True)
    if all((OCR_DIR / name).is_file() for name in OCR_FILES):
        print(f"OCR 模型已就绪: {OCR_DIR}")
        return
    site = _venv_site_packages()
    if site is None:
        raise SystemExit("缺少 OCR 模型：请先 `cd engine && uv sync --extra ocr`")
    wheel_models = site / "rapidocr_onnxruntime" / "models"
    if not wheel_models.is_dir():
        raise SystemExit("rapidocr_onnxruntime 未安装，请 `uv sync --extra ocr`")
    for name in OCR_FILES:
        src = wheel_models / name
        dst = OCR_DIR / name
        if not src.is_file():
            raise SystemExit(f"wheel 内缺少 {name}")
        if not dst.is_file():
            shutil.copy2(src, dst)
            print(f"已复制 OCR 模型 → {dst}")
    print(f"OCR 模型已就绪: {OCR_DIR}")


def ensure_scrcpy_server() -> None:
    if VENDOR_SERVER.is_file() and hashlib.sha256(VENDOR_SERVER.read_bytes()).hexdigest() == SCRCPY_SERVER_SHA256:
        print(f"scrcpy-server {SCRCPY_VERSION} 校验通过: {VENDOR_SERVER}")
        return
    VENDOR_SERVER.parent.mkdir(parents=True, exist_ok=True)
    print(f"下载 scrcpy {SCRCPY_VERSION} …")
    with urllib.request.urlopen(SCRCPY_SERVER_URL, timeout=120) as response:
        payload = response.read()
    if hashlib.sha256(payload).hexdigest() != SCRCPY_SERVER_SHA256:
        raise SystemExit("scrcpy-server SHA-256 校验失败；保留原文件")
    temporary = VENDOR_SERVER.with_name("scrcpy-server.download")
    temporary.write_bytes(payload)
    temporary.replace(VENDOR_SERVER)
    print(f"已写入 scrcpy-server → {VENDOR_SERVER}")


def ensure_adb_from_venv() -> Path:
    site = _venv_site_packages()
    if site is None:
        raise SystemExit("请先 `cd engine && uv sync --extra ocr`")
    adb_dir = site / "adbutils" / "binaries"
    adb_exe = adb_dir / ("adb.exe" if sys.platform == "win32" else "adb")
    if not adb_exe.is_file():
        raise SystemExit(f"adbutils 内置 adb 缺失: {adb_exe}")
    return adb_dir


def main() -> None:
    ensure_ocr_models()
    ensure_scrcpy_server()
    ensure_adb_from_venv()
    print("发布资源检查完成。")


if __name__ == "__main__":
    main()
