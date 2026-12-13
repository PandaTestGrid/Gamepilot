"""Do not release onedir builds missing CLIP's non-Python tokenizer data."""
from __future__ import annotations

import gzip
import runpy
from pathlib import Path

import pytest

BUILD = runpy.run_path(str(Path(__file__).parents[2] / "packaging" / "build_yolo_component.py"))


def test_missing_clip_vocabulary_blocks_packaging(tmp_path: Path) -> None:
    with pytest.raises(SystemExit, match="缺少 clip/"):
        BUILD["_validate_clip_resource"](tmp_path)


def test_corrupt_clip_vocabulary_blocks_packaging(tmp_path: Path) -> None:
    path = tmp_path / "_internal" / "clip" / "bpe_simple_vocab_16e6.txt.gz"
    path.parent.mkdir(parents=True)
    path.write_bytes(b"not gzip")
    with pytest.raises(SystemExit, match="词表损坏"):
        BUILD["_validate_clip_resource"](tmp_path)


def test_truncated_valid_gzip_blocks_packaging(tmp_path: Path) -> None:
    path = tmp_path / "_internal" / "clip" / "bpe_simple_vocab_16e6.txt.gz"
    path.parent.mkdir(parents=True)
    path.write_bytes(gzip.compress(b"#version: 0.2\na b\n"))
    with pytest.raises(SystemExit, match="词表损坏"):
        BUILD["_validate_clip_resource"](tmp_path)


def test_complete_clip_vocabulary_passes_packaging(tmp_path: Path) -> None:
    path = tmp_path / "_internal" / "clip" / "bpe_simple_vocab_16e6.txt.gz"
    path.parent.mkdir(parents=True)
    path.write_bytes(gzip.compress(b"#version: 0.2\n" + b"a b\n" * 200_000))
    BUILD["_validate_clip_resource"](tmp_path)
