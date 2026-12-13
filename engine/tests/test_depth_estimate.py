"""单目深度估计：模型导入/列表、预处理尺寸、归一化输出与 RPC 往返。"""

from __future__ import annotations

import base64
import io
import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import cv2
import numpy as np
import pytest

from gamepilot.core import depth_estimate
from gamepilot.rpc.stdio import RpcServer


class FakeSession:
    def __init__(self, shape: list[Any]) -> None:
        self.shape = shape
        self.fed: list[np.ndarray] = []

    def get_inputs(self) -> list[SimpleNamespace]:
        return [SimpleNamespace(name="pixel_values", shape=self.shape)]

    def run(self, _outputs: Any, feed: dict[str, np.ndarray]) -> list[np.ndarray]:
        tensor = feed["pixel_values"]
        self.fed.append(tensor)
        height, width = tensor.shape[2:]
        # 左→右线性增大：最右边原始值最大（= 最近）
        gradient = np.tile(np.linspace(0.0, 10.0, width, dtype=np.float32), (height, 1))
        return [gradient[np.newaxis]]


def image_url(width: int = 64, height: int = 32) -> str:
    ok, data = cv2.imencode(".png", np.full((height, width, 3), 120, np.uint8))
    assert ok
    return "data:image/png;base64," + base64.b64encode(data.tobytes()).decode()


@pytest.fixture
def model_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    target = tmp_path / "depth"
    monkeypatch.setenv(depth_estimate.MODEL_DIR_ENV, str(target))
    monkeypatch.setattr(depth_estimate, "_SESSIONS", {})
    return target


def install_fake(monkeypatch: pytest.MonkeyPatch, shape: list[Any]) -> FakeSession:
    session = FakeSession(shape)
    monkeypatch.setattr(depth_estimate, "_load_session", lambda path: session)
    return session


def add_model(tmp_path: Path, name: str = "depth_anything_v2_small.onnx") -> str:
    source = tmp_path / name
    source.write_bytes(b"fake")
    return depth_estimate.import_model(source)


def decode(result: dict[str, Any]) -> np.ndarray:
    raw = base64.b64decode(result["depth"])
    return np.frombuffer(raw, dtype="<f4").reshape(result["height"], result["width"])


def test_import_model_accepts_onnx_and_rejects_others(tmp_path: Path, model_dir: Path) -> None:
    assert add_model(tmp_path) == "depth_anything_v2_small.onnx"
    assert (model_dir / "depth_anything_v2_small.onnx").read_bytes() == b"fake"
    other = tmp_path / "model.pt"
    other.write_bytes(b"x")
    with pytest.raises(ValueError, match="onnx"):
        depth_estimate.import_model(other)
    with pytest.raises(ValueError, match="不存在"):
        depth_estimate.import_model(tmp_path / "missing.onnx")


def test_status_lists_models(tmp_path: Path, model_dir: Path) -> None:
    assert depth_estimate.status()["models"] == []
    assert depth_estimate.status()["model"] is None
    add_model(tmp_path, "b.onnx")
    add_model(tmp_path, "a.onnx")
    (model_dir / "notes.txt").write_text("x", encoding="utf-8")
    result = depth_estimate.status()
    assert result["models"] == ["a.onnx", "b.onnx"]
    assert result["model"] == "a.onnx"
    assert isinstance(result["available"], bool)


def test_empty_config_dir_falls_back_to_bundled_models(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(depth_estimate.MODEL_DIR_ENV, raising=False)
    config_root = tmp_path / "config"
    bundled = tmp_path / "assets" / "depth"
    bundled.mkdir(parents=True)
    (bundled / "depth-anything-v2-small-int8.onnx").write_bytes(b"int8")
    monkeypatch.setenv("GAMEPILOT_CONFIG_DIR", str(config_root))
    monkeypatch.setattr(depth_estimate, "bundled_model_dir", lambda: str(bundled))
    install_fake(monkeypatch, ["batch", 3, "h", "w"])
    assert depth_estimate.model_dir() == str(bundled)
    assert depth_estimate.list_models() == ["depth-anything-v2-small-int8.onnx"]
    assert depth_estimate.estimate(image_url(), max_width=16)["model"] == "depth-anything-v2-small-int8.onnx"
    # 用户自己导入过模型就不再回退仓库自带的那份
    installed = config_root / "components" / "depth"
    installed.mkdir(parents=True)
    (installed / "mine.onnx").write_bytes(b"mine")
    assert depth_estimate.model_dir() == str(installed)
    assert depth_estimate.list_models() == ["mine.onnx"]
    # 两边都没有时仍报配置目录（导入会写到这里）
    empty = tmp_path / "nothing"
    monkeypatch.setattr(depth_estimate, "bundled_model_dir", lambda: str(empty))
    (installed / "mine.onnx").unlink()
    assert depth_estimate.model_dir() == str(installed)


@pytest.mark.parametrize(
    ("shape", "expected"),
    [([1, 3, 518, 518], (518, 518)), (["batch", 3, "h", "w"], (518, 518)), ([1, 3, 252, 364], (252, 364))],
)
def test_estimate_shapes_and_normalization(
    tmp_path: Path, model_dir: Path, monkeypatch: pytest.MonkeyPatch, shape: list[Any], expected: tuple[int, int]
) -> None:
    session = install_fake(monkeypatch, shape)
    add_model(tmp_path)
    result = depth_estimate.estimate(image_url(64, 32), max_width=40)
    assert session.fed[0].shape == (1, 3, *expected)
    assert session.fed[0].dtype == np.float32
    assert (result["width"], result["height"]) == (40, 20)
    assert (result["imageWidth"], result["imageHeight"]) == (64, 32)
    assert result["model"] == "depth_anything_v2_small.onnx"
    values = decode(result)
    assert values.min() == 0.0 and values.max() == 1.0
    assert np.all((values >= 0) & (values <= 1))
    # 原始值最大的区域（最右列）= 最近 = 1
    assert np.allclose(values[:, -1], 1.0) and np.allclose(values[:, 0], 0.0)


@pytest.mark.parametrize("shape,expected", [(["batch", 3, "h", "w"], (280, 280)), ([1, 3, 518, 518], (518, 518))])
def test_preview_input_size_respects_static_exports(tmp_path: Path, model_dir: Path, monkeypatch: pytest.MonkeyPatch, shape: list[Any], expected: tuple[int, int]) -> None:
    session = install_fake(monkeypatch, shape)
    add_model(tmp_path)
    depth_estimate.estimate(image_url(), input_size=280)
    assert session.fed[0].shape == (1, 3, *expected)


@pytest.mark.parametrize("size", [True, 0, 281, 532, "280"])
def test_invalid_preview_input_size(tmp_path: Path, model_dir: Path, monkeypatch: pytest.MonkeyPatch, size: Any) -> None:
    install_fake(monkeypatch, ["batch", 3, "h", "w"])
    add_model(tmp_path)
    with pytest.raises(ValueError, match="inputSize"):
        depth_estimate.estimate(image_url(), input_size=size)


def test_estimate_width_is_clamped_to_image(tmp_path: Path, model_dir: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    install_fake(monkeypatch, [1, 3, 518, 518])
    add_model(tmp_path)
    result = depth_estimate.estimate(image_url(30, 45), max_width=320)
    assert (result["width"], result["height"]) == (30, 45)
    result = depth_estimate.estimate(image_url(200, 100), max_width=1)
    assert (result["width"], result["height"]) == (16, 8)


def test_estimate_without_model_raises(model_dir: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    install_fake(monkeypatch, [1, 3, 518, 518])
    with pytest.raises(RuntimeError, match="还没有深度模型"):
        depth_estimate.estimate(image_url())


@pytest.mark.parametrize("image", ["not-a-url", "data:image/png;base64,!!!", "data:image/png;base64,AAAA", 123])
def test_estimate_rejects_bad_image(
    tmp_path: Path, model_dir: Path, monkeypatch: pytest.MonkeyPatch, image: Any
) -> None:
    install_fake(monkeypatch, [1, 3, 518, 518])
    add_model(tmp_path)
    with pytest.raises(ValueError, match="image"):
        depth_estimate.estimate(image)


@pytest.mark.parametrize("name", ["../evil.onnx", "sub/model.onnx", "sub\\model.onnx"])
def test_estimate_rejects_model_path(
    tmp_path: Path, model_dir: Path, monkeypatch: pytest.MonkeyPatch, name: str
) -> None:
    install_fake(monkeypatch, [1, 3, 518, 518])
    add_model(tmp_path)
    with pytest.raises(ValueError, match="深度模型名非法"):
        depth_estimate.estimate(image_url(), model=name)


def test_preview_prefers_int8_but_pointcloud_keeps_full_model(tmp_path: Path, model_dir: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    install_fake(monkeypatch, ["batch", 3, "h", "w"])
    add_model(tmp_path, "depth-anything-v2-small.onnx")
    add_model(tmp_path, "depth-anything-v2-small-int8.onnx")
    assert depth_estimate.estimate(image_url(), input_size=280)["model"] == "depth-anything-v2-small-int8.onnx"
    assert depth_estimate.estimate(image_url())["model"] == "depth-anything-v2-small.onnx"
    assert depth_estimate.status()["model"] == "depth-anything-v2-small.onnx"


def test_onnx_session_reserves_cpu_for_stream(monkeypatch: pytest.MonkeyPatch) -> None:
    from unittest.mock import Mock

    options = Mock()
    runtime = SimpleNamespace(
        SessionOptions=Mock(return_value=options),
        ExecutionMode=SimpleNamespace(ORT_SEQUENTIAL="sequential"),
        InferenceSession=Mock(),
    )
    monkeypatch.setattr(depth_estimate.importlib, "import_module", lambda name: runtime)
    depth_estimate._load_session("model.onnx")
    assert options.intra_op_num_threads == 2
    assert options.inter_op_num_threads == 1
    assert options.execution_mode == "sequential"
    options.add_session_config_entry.assert_any_call("session.intra_op.allow_spinning", "0")
    options.add_session_config_entry.assert_any_call("session.inter_op.allow_spinning", "0")
    runtime.InferenceSession.assert_called_once_with("model.onnx", sess_options=options, providers=["CPUExecutionProvider"])


def test_rpc_round_trip(tmp_path: Path, model_dir: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from gamepilot.core import depth_worker

    monkeypatch.setattr(depth_worker, "estimate_isolated", depth_estimate.estimate)
    install_fake(monkeypatch, ["batch", 3, "h", "w"])
    source = tmp_path / "rpc.onnx"
    source.write_bytes(b"fake")
    output = io.StringIO()
    server = RpcServer(io.StringIO(), output)  # 完整注册：depth.* 由 rpc/session.py 挂上
    calls = [
        ("depth.model.add", {"path": str(source)}),
        ("depth.status", {}),
        ("depth.estimate", {"image": image_url(64, 32), "maxWidth": 32}),
    ]
    for index, (method, params) in enumerate(calls, start=1):
        server.handle_line(json.dumps({"jsonrpc": "2.0", "id": index, "method": method, "params": params}))
    replies = {item["id"]: item for item in map(json.loads, output.getvalue().splitlines()) if "id" in item}
    assert all("error" not in reply for reply in replies.values()), replies
    assert replies[1]["result"]["added"] == "rpc.onnx"
    assert replies[1]["result"]["models"] == ["rpc.onnx"]
    assert replies[2]["result"]["model"] == "rpc.onnx"
    estimate = replies[3]["result"]
    assert (estimate["width"], estimate["height"]) == (32, 16)
    assert decode(estimate).max() == 1.0
