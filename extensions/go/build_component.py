"""Build the relocatable KataGo Go local model component ZIP.

Output: ``dist/katago-go-1.0.0-win32-x86_64.zip`` containing an isolated CPython runtime,
the NDJSON worker, the ``go_katago`` package, the KataGo CPU engine binaries (Eigen AVX2 +
plain Eigen fallback), ``analysis.cfg``, the network weights and the upstream licenses.

Engine binaries and weights are not in git. ``--engine-dir`` must hold (see README.md):
``katago-avx2.exe`` / ``katago-eigen.exe`` (``katago.exe`` of the v1.16.4 eigenavx2 / eigen
release archives, renamed), the DLLs next to them and the ``g170e-b15c192`` network.
"""

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parent
REPO = ROOT.parents[1]
COMPONENT_ID = "katago-go"
VERSION = "1.0.0"
ARCHIVE_NAME = f"{COMPONENT_ID}-{VERSION}-win32-x86_64.zip"
STAGE_NAME = f"{COMPONENT_ID}-{VERSION}"
DEFAULT_ENGINE_DIR = Path(
    os.environ.get("TEMP") or tempfile.gettempdir()
) / "go-research" / "engine-x"
#: Files copied from --engine-dir (AVX2 first, plain Eigen as the fallback for older CPUs).
NETWORK_FILE = "g170e-b15c192-s1672170752-d466197061.bin.gz"
ENGINE_FILES = (
    "katago-avx2.exe",
    "katago-eigen.exe",
    "libcrypto-3-x64.dll",
    "libssl-3-x64.dll",
    "libz.dll",
    "libzip.dll",
    "msvcp140.dll",
    "msvcp140_1.dll",
    "msvcp140_2.dll",
    "msvcp140_atomic_wait.dll",
    "msvcp140_codecvt_ids.dll",
    "vcruntime140.dll",
    "vcruntime140_1.dll",
    NETWORK_FILE,
)
CONFIG_SOURCE = ROOT / "analysis.cfg"
#: Licenses and the source pointer live in vendor/ (tracked in git).
LICENSE_FILES = ("KataGo-LICENSE.txt", "Networks-LICENSE.txt", "KataGo-Source.txt")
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
)


def _arguments():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--engine-dir", default=str(DEFAULT_ENGINE_DIR))
    parser.add_argument(
        "--python-exe",
        default=str(REPO / "engine" / ".venv" / "Scripts" / "python.exe"),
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


def _copy_package(stage: Path, engine_dir: Path) -> None:
    shutil.copy2(ROOT / "worker.py", stage / "worker.py")
    shutil.copytree(ROOT / "go_katago", stage / "go_katago", ignore=IGNORE)
    engine = stage / "engine"
    engine.mkdir()
    for name in ENGINE_FILES:
        source = engine_dir / name
        if not source.is_file():
            raise SystemExit(f"missing engine file in {engine_dir}: {name}")
        shutil.copy2(source, engine / name)
    shutil.copy2(CONFIG_SOURCE, engine / "analysis.cfg")
    for name in LICENSE_FILES:
        source = ROOT / "vendor" / name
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


def _manifest(stage: Path) -> dict:
    return {
        "schemaVersion": 1,
        "id": COMPONENT_ID,
        "name": "KataGo",
        "version": VERSION,
        "platform": "win32",
        "arch": "x86_64",
        "runtime": "python-stdio",
        "entry": "worker.py",
        "python": "runtime/python.exe",
        "models": [{"id": COMPONENT_ID, "name": "KataGo"}],
        "checksums": _checksums(stage),
    }


def _reset_stage(stage: Path, output: Path) -> None:
    """Remove a leftover staging directory (only the exact path this script owns)."""
    if stage.parent != output or stage.name != STAGE_NAME:
        raise SystemExit(f"refusing to remove unexpected path: {stage}")
    if stage.exists():
        shutil.rmtree(stage)


def main() -> None:
    arguments = _arguments()
    engine_dir = Path(arguments.engine_dir).resolve()
    python_exe = Path(arguments.python_exe).resolve()
    output = Path(arguments.out).resolve()
    if not python_exe.is_file():
        raise SystemExit(f"python interpreter not found: {python_exe}")
    if not engine_dir.is_dir():
        raise SystemExit(f"engine directory not found: {engine_dir}")
    base = Path(_probe(python_exe, "import sys; print(sys.base_prefix)"))
    stage = output / STAGE_NAME
    archive_path = output / ARCHIVE_NAME
    output.mkdir(parents=True, exist_ok=True)
    _reset_stage(stage, output)
    stage.mkdir()

    _copy_runtime(base, stage / "runtime", python_exe)
    _copy_package(stage, engine_dir)
    manifest = _manifest(stage)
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
            }
        )
    )


if __name__ == "__main__":
    main()
