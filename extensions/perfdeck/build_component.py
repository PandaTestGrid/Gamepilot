"""Build the relocatable HappyPerf collector component ZIP.

The component contains an isolated CPython runtime, the NDJSON worker, a copy of
HappyPerf's headless ``HappyClient`` subset, and the Android native assets
(daemon / dex / APK / adb). It targets the host platform only.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import platform
import shutil
import subprocess
import sys
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parent
COMPONENT_ID = "perfdeck-collector"
VERSION = "1.0.0"
# 组件 manifest 必须 <1 MiB：运行时里跟采集无关的交互式依赖（IPython/jedi/pip…）
# 和测试/文档都要剔掉，否则 checksums 条目数会超过宿主的清单上限。
IGNORE = shutil.ignore_patterns(
    "__pycache__",
    "*.pyc",
    ".DS_Store",
    "*.spec",
    "dist",
    "cache",
    "log",
    "gui",
    "jedi",
    "IPython",
    "pip",
    "setuptools",
    "wheel",
    "pkg_resources",
    "ensurepip",
    "idlelib",
    "tkinter",
    "turtledemo",
    "tcl9.0",
    "tk9.0",
    "itcl4.3.8",
    "thread3.0.6",
    "tests",
    "test",
    "docs",
)


def _host_target() -> tuple[str, str]:
    if sys.platform == "win32":
        return "win32", "x86_64"
    if sys.platform == "darwin":
        return "darwin", "arm64" if platform.machine().lower() == "arm64" else "x86_64"
    raise SystemExit(f"unsupported build host: {sys.platform}")


def _arguments() -> argparse.Namespace:
    default_platform, default_arch = _host_target()
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--client-dir", dest="client_dir", default=str(ROOT / ".dev" / "client"))
    parser.add_argument("--runtime-python", default="", help="独立 CPython（非 venv）的 python 可执行文件")
    parser.add_argument("--adb", default="", help="adb 可执行文件；缺省用 HappyPerf deps/adb 里的")
    parser.add_argument("--apk", default="", help="HappyPerf release APK；缺省用 <happyperf>/deps/app/happyperf.apk")
    parser.add_argument("--platform", default=default_platform, choices=["win32", "darwin"])
    parser.add_argument("--arch", default=default_arch)
    parser.add_argument("--out", default=str(ROOT / "dist"))
    parser.add_argument("--install-deps", action="store_true", help="把 collector 依赖装进 runtime")
    return parser.parse_args()


def _probe(python_exe: Path, expression: str) -> str:
    return subprocess.check_output([str(python_exe), "-c", expression], text=True).strip()


def _copy_client(source: Path, target: Path, target_platform: str) -> None:
    if not (source / "devices").is_dir():
        raise SystemExit(f"HappyPerf 目录不完整（缺少 devices/）: {source}")
    target.mkdir(parents=True)
    for item in source.iterdir():
        name = item.name
        if name in {"deps", "gui", "dist", "cache", "log", "output", "config.json"} or item.suffix == ".spec":
            continue
        if item.is_dir():
            shutil.copytree(item, target / name, ignore=IGNORE)
        else:
            shutil.copy2(item, target / name)

    deps = target / "deps"
    deps.mkdir(exist_ok=True)
    for name in ("daemon", "dex", "app"):
        source_dir = source / "deps" / name
        if source_dir.exists():
            shutil.copytree(source_dir, deps / name)

    adb_dir = deps / "adb" / ("windows" if target_platform == "win32" else "darwin")
    adb_dir.mkdir(parents=True, exist_ok=True)
    adb_source = Path(arguments_adb(source)).resolve()
    if not adb_source.is_file():
        raise SystemExit(f"adb 不存在: {adb_source}")
    shutil.copy2(adb_source, adb_dir / adb_source.name)
    (adb_dir / adb_source.name).chmod(0o755)
    if target_platform == "win32":
        for name in ("AdbWinApi.dll", "AdbWinUsbApi.dll"):
            candidate = source / "deps" / "adb" / name
            if candidate.is_file():
                shutil.copy2(candidate, adb_dir / name)

    tunnel = source / "deps" / "tunnel" / ("windows" if target_platform == "win32" else "darwin")
    if tunnel.is_dir():
        shutil.copytree(tunnel, deps / "tunnel" / tunnel.name, ignore=IGNORE)
    windows = source / "deps" / "windows"
    if target_platform == "win32" and windows.is_dir():
        shutil.copytree(windows, deps / "windows")


def arguments_adb(source: Path) -> str:
    return ADB_PATH or str(source / "deps" / "adb" / ("windows" if sys.platform == "win32" else "darwin") / ("adb.exe" if sys.platform == "win32" else "adb"))


def _copy_runtime(python_exe: Path, target: Path, install_deps: bool) -> None:
    prefix = Path(_probe(python_exe, "import sys; print(sys.prefix)"))
    base = Path(_probe(python_exe, "import sys; print(sys.base_prefix)"))
    if prefix != base:
        raise SystemExit("--runtime-python 必须是独立 CPython（不能是 venv）")
    if (prefix / "pyvenv.cfg").is_file():
        raise SystemExit("--runtime-python 是 venv，请使用独立 CPython")
    shutil.copytree(prefix, target, symlinks=True, ignore=IGNORE)
    python_rel = "python.exe" if sys.platform == "win32" else "bin/python3"
    runtime_python = target / python_rel
    if runtime_python.is_symlink():
        resolved = runtime_python.resolve()
        runtime_python.unlink()
        shutil.copy2(resolved, runtime_python)
    if not runtime_python.is_file():
        raise SystemExit(f"runtime 缺少解释器: {runtime_python}")
    runtime_python.chmod(0o755)
    if install_deps:
        site_packages = Path(_probe(runtime_python, "import site; print(site.getsitepackages()[0])"))
        command = [
            "uv", "pip", "install", "--python", str(runtime_python), "--target", str(site_packages),
            "protobuf==5.29.5", "requests>=2.25", "python-dateutil>=2.8",
        ]
        subprocess.check_call(command)


def _prune(stage: Path) -> None:
    """删掉运行时里不参与导入、只会把 manifest 撑过 1 MiB 的文件。"""
    for record in stage.rglob("*.dist-info/RECORD"):
        record.unlink(missing_ok=True)
    for path in stage.rglob("*.pyi"):
        path.unlink(missing_ok=True)


def _checksums(stage: Path) -> dict[str, str]:
    checksums: dict[str, str] = {}
    for path in sorted(stage.rglob("*")):
        if path.is_file():
            checksums[path.relative_to(stage).as_posix()] = hashlib.sha256(path.read_bytes()).hexdigest()
    return checksums


def _manifest(stage: Path, target: tuple[str, str]) -> dict:
    platform_name, arch = target
    return {
        "schemaVersion": 1,
        "id": COMPONENT_ID,
        "name": "PerfDeck 采集服务",
        "version": VERSION,
        "platform": platform_name,
        "arch": arch,
        "runtime": "python-stdio",
        "entry": "worker.py",
        "python": "runtime/python.exe" if platform_name == "win32" else "runtime/bin/python3",
        "models": [{"id": "perfdeck", "name": "PerfDeck 采集服务"}],
        "checksums": _checksums(stage),
    }


def main() -> None:
    global ADB_PATH
    args = _arguments()
    ADB_PATH = args.adb
    target = (args.platform, args.arch)
    source = Path(args.client_dir).resolve()
    runtime_python = Path(args.runtime_python).resolve() if args.runtime_python else None
    if runtime_python is None or not runtime_python.is_file():
        raise SystemExit("缺少 --runtime-python（独立 CPython 3.12 的可执行文件）")
    apk = Path(args.apk).resolve() if args.apk else source / "deps" / "app" / "happyperf.apk"
    if not apk.is_file():
        raise SystemExit(f"缺少 HappyPerf APK: {apk}（先构建 release APK）")

    out = Path(args.out).resolve()
    stage = out / f"{COMPONENT_ID}-{VERSION}-{target[0]}-{target[1]}"
    archive_path = out / f"{stage.name}.zip"
    if stage.exists():
        raise SystemExit(f"staging 目录已存在，请先人工确认并移除: {stage}")
    out.mkdir(parents=True, exist_ok=True)
    stage.mkdir()

    _copy_client(source, stage / "client", target[0])
    # APK 可能不在 source/deps/app（构建机从别处拿到），以参数为准。
    (stage / "client" / "deps" / "app").mkdir(parents=True, exist_ok=True)
    shutil.copy2(apk, stage / "client" / "deps" / "app" / "happyperf.apk")
    _copy_runtime(runtime_python, stage / "runtime", args.install_deps)

    shutil.copy2(ROOT / "worker.py", stage / "worker.py")
    shutil.copytree(ROOT / "perfdeck_collector", stage / "perfdeck_collector", ignore=IGNORE)
    _prune(stage)
    manifest = _manifest(stage, target)
    (stage / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    with ZipFile(archive_path, "w", compression=ZIP_DEFLATED, compresslevel=6) as archive:
        for path in sorted(stage.rglob("*")):
            if path.is_file():
                archive.write(path, path.relative_to(stage).as_posix())
    print(
        json.dumps(
            {
                "archive": str(archive_path),
                "bytes": archive_path.stat().st_size,
                "sha256": hashlib.sha256(archive_path.read_bytes()).hexdigest(),
                "files": len(manifest["checksums"]),
                "staging": str(stage),
            },
            ensure_ascii=False,
        )
    )


ADB_PATH = ""

if __name__ == "__main__":
    main()
