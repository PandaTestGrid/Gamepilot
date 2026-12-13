"""Build the relocatable Pikafish UCI local model component ZIP.

Output: ``dist/pikafish-uci-1.0.0-<platform>-<arch>.zip`` containing an isolated
CPython runtime, the NDJSON worker, the ``pikafish_uci`` package, the engine
binary, its NNUE file and the upstream licenses.

Windows uses the official ``Pikafish-Windows-x86-64-universal.exe``；macOS uses
the universal Mach-O ``Pikafish-MacOS-universal`` and a relocatable CPython
built by python-build-standalone (the same runtime uv-managed Pythons use).
"""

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
REPO = ROOT.parents[1]
COMPONENT_ID = "pikafish-uci"
VERSION = "1.0.0"
LICENSE_FILES = ("Copying.txt", "NNUE-License.md")
#: (engine file in --engine-dir, file name inside component/engine)
ENGINES = {
    ("win32", "x86_64"): ("Pikafish-Windows-x86-64-universal.exe", "pikafish.exe"),
    ("darwin", "arm64"): ("Pikafish-MacOS-universal", "pikafish"),
    ("darwin", "x86_64"): ("Pikafish-MacOS-universal", "pikafish"),
}
IGNORE = shutil.ignore_patterns(
    "site-packages",
    "__pycache__",
    "*.pyc",
    "test",
    "tests",
    "idlelib",
    "tkinter",
    "turtledemo",
    "ensurepip",
    "tk9.0",
    "tcl9",
    "itcl4.3.8",
    "thread3.0.6",
)


def _host_target() -> tuple[str, str]:
    if sys.platform == "win32":
        return "win32", "x86_64"
    if sys.platform == "darwin":
        return "darwin", "arm64" if platform.machine().lower() == "arm64" else "x86_64"
    raise SystemExit(f"unsupported build host: {sys.platform}")


def _arguments():
    default_platform, default_arch = _host_target()
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--engine-dir", default=str(ROOT / "vendor"))
    parser.add_argument("--platform", default=default_platform, choices=sorted({key[0] for key in ENGINES}))
    parser.add_argument("--arch", default=default_arch)
    parser.add_argument(
        "--python-exe",
        default=str(
            REPO / "engine" / ".venv" / ("Scripts/python.exe" if default_platform == "win32" else "bin/python")
        ),
    )
    parser.add_argument("--out", default=str(ROOT / "dist"))
    return parser.parse_args()


def _probe(python_exe: Path, expression: str) -> str:
    return subprocess.check_output(
        [str(python_exe), "-c", expression], text=True
    ).strip()


def _copy_runtime(base: Path, runtime: Path, python_exe: Path) -> None:
    runtime.mkdir(parents=True)
    for pattern in ("python.exe", "python3*.dll", "vcruntime*.dll", "LICENSE.txt"):
        for source in sorted(base.glob(pattern)):
            shutil.copy2(source, runtime / source.name)
    if not (runtime / "python.exe").is_file():
        raise SystemExit(f"base interpreter has no python.exe: {base}")
    shutil.copytree(base / "DLLs", runtime / "DLLs", ignore=IGNORE)
    shutil.copytree(base / "Lib", runtime / "Lib", ignore=IGNORE)
    version = _probe(
        python_exe, "import sys; print(f'{sys.version_info[0]}{sys.version_info[1]}')"
    )
    (runtime / f"python{version}._pth").write_text(
        ".\nDLLs\nLib\nLib/site-packages\n..\n", encoding="utf-8"
    )


def _copy_macos_runtime(base: Path, runtime: Path) -> None:
    """Copy a relocatable python-build-standalone prefix (bin + stdlib + dylibs)."""
    runtime.mkdir(parents=True)
    shutil.copytree(base / "bin", runtime / "bin", symlinks=True)
    shutil.copytree(base / "lib", runtime / "lib", symlinks=True, ignore=IGNORE)
    if not (runtime / "bin" / "python3").is_file():
        raise SystemExit(f"base interpreter has no bin/python3: {base}")


def _copy_package(stage: Path, engine_dir: Path, target: tuple[str, str]) -> None:
    shutil.copy2(ROOT / "worker.py", stage / "worker.py")
    shutil.copytree(ROOT / "pikafish_uci", stage / "pikafish_uci", ignore=IGNORE)
    source_name, destination_name = ENGINES[target]
    source_engine = engine_dir / source_name
    if not source_engine.is_file():
        source_engine = engine_dir / destination_name
    if not source_engine.is_file():
        raise SystemExit(
            f"missing engine binary in {engine_dir}: expected {source_name}"
        )
    eval_file = engine_dir / "pikafish.nnue"
    if not eval_file.is_file():
        raise SystemExit(f"missing NNUE file: {eval_file}")
    engine = stage / "engine"
    engine.mkdir()
    shutil.copy2(source_engine, engine / destination_name)
    shutil.copy2(eval_file, engine / "pikafish.nnue")
    for name in LICENSE_FILES:
        source = engine_dir / name
        if not source.is_file():
            raise SystemExit(f"missing license file: {source}")
        shutil.copy2(source, stage / name)


def _checksums(stage: Path) -> dict:
    checksums = {}
    for path in sorted(stage.rglob("*")):
        if path.is_file():
            checksums[path.relative_to(stage).as_posix()] = hashlib.sha256(
                path.read_bytes()
            ).hexdigest()
    return checksums


def _manifest(stage: Path, target: tuple[str, str]) -> dict:
    platform_name, arch = target
    return {
        "schemaVersion": 1,
        "id": COMPONENT_ID,
        "name": "Pikafish UCI",
        "version": VERSION,
        "platform": platform_name,
        "arch": arch,
        "runtime": "python-stdio",
        "entry": "worker.py",
        "python": "runtime/python.exe" if platform_name == "win32" else "runtime/bin/python3",
        "models": [{"id": "pikafish-uci", "name": "Pikafish UCI"}],
        "checksums": _checksums(stage),
    }


def main() -> None:
    arguments = _arguments()
    target = (arguments.platform, arguments.arch)
    if target not in ENGINES:
        raise SystemExit(f"unsupported target: {target[0]}/{target[1]}")
    engine_dir = Path(arguments.engine_dir).resolve()
    python_exe = Path(arguments.python_exe).resolve()
    output = Path(arguments.out).resolve()
    if not python_exe.is_file():
        raise SystemExit(f"python interpreter not found: {python_exe}")
    base = Path(_probe(python_exe, "import sys; print(sys.base_prefix)"))
    stage = output / f"{COMPONENT_ID}-{VERSION}-{target[0]}-{target[1]}"
    archive_path = output / f"{stage.name}.zip"
    if stage.exists():
        raise SystemExit(
            f"staging path already exists; review it before rebuilding: {stage}"
        )
    output.mkdir(parents=True, exist_ok=True)
    stage.mkdir()

    if target[0] == "win32":
        _copy_runtime(base, stage / "runtime", python_exe)
    else:
        _copy_macos_runtime(base, stage / "runtime")
    _copy_package(stage, engine_dir, target)
    manifest = _manifest(stage, target)
    (stage / "manifest.json").write_text(
        json.dumps(manifest, indent=2) + "\n", encoding="utf-8"
    )
    with ZipFile(
        archive_path, "w", compression=ZIP_DEFLATED, compresslevel=6
    ) as archive:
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
                "python": str(python_exe),
                "basePrefix": str(base),
                "target": f"{target[0]}/{target[1]}",
            }
        )
    )


if __name__ == "__main__":
    main()
