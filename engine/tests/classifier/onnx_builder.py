"""手写最小 ONNX（Flatten → MatMul），不依赖 onnx / torch 包；供运行时与扩展测试造「位置/通道敏感」的小模型。"""

from __future__ import annotations

import numpy as np


def _varint(value: int) -> bytes:
    value &= (1 << 64) - 1
    out = bytearray()
    while True:
        part = value & 0x7F
        value >>= 7
        if value:
            out.append(part | 0x80)
        else:
            out.append(part)
            return bytes(out)


def _field(number: int, wire: int, payload: bytes) -> bytes:
    return _varint(number << 3 | wire) + payload


def _int(number: int, value: int) -> bytes:
    return _field(number, 0, _varint(value))


def _bytes(number: int, value: bytes) -> bytes:
    return _field(number, 2, _varint(len(value)) + value)


def _text(number: int, value: str) -> bytes:
    return _bytes(number, value.encode())


def _dim(value: int | str) -> bytes:
    return _bytes(1, _int(1, value) if isinstance(value, int) else _text(2, value))


def _value_info(name: str, dims: list[int | str]) -> bytes:
    shape = b"".join(_dim(d) for d in dims)
    tensor = _int(1, 1) + _bytes(2, shape)  # elem_type FLOAT, shape
    return _text(1, name) + _bytes(2, _bytes(1, tensor))


def linear_onnx(weights: np.ndarray, channels: int, height: int, width: int) -> bytes:
    """``input [batch,C,H,W]`` → Flatten → MatMul(weights [C*H*W, K]) → ``logits [batch,K]``（opset 17）。"""
    weights = np.ascontiguousarray(weights, dtype=np.float32)
    assert weights.shape[0] == channels * height * width
    attr = _text(1, "axis") + _int(3, 1) + _int(20, 2)  # AttributeProto{name, i, type=INT}
    node_flatten = _text(1, "input") + _text(2, "flat") + _text(3, "flatten") + _text(4, "Flatten") + _bytes(5, attr)
    node_matmul = _text(1, "flat") + _text(1, "w") + _text(2, "logits") + _text(3, "matmul") + _text(4, "MatMul")
    tensor = b"".join(_int(1, d) for d in weights.shape) + _int(2, 1) + _text(8, "w") + _bytes(9, weights.tobytes())
    graph = (
        _bytes(1, node_flatten)
        + _bytes(1, node_matmul)
        + _text(2, "tiny")
        + _bytes(5, tensor)
        + _bytes(11, _value_info("input", ["batch", channels, height, width]))
        + _bytes(12, _value_info("logits", ["batch", weights.shape[1]]))
    )
    opset = _text(1, "") + _int(2, 17)
    return _int(1, 8) + _text(2, "gamepilot-tests") + _bytes(7, graph) + _bytes(8, opset)


def pixel_selector(channels: int, height: int, width: int, picks: list[tuple[int, int, int]], gain: float = 30.0):
    """每个类别 = 一个 (通道, 行, 列) 的像素值 × gain，得到 ``[C*H*W, len(picks)]`` 权重。"""
    weights = np.zeros((channels * height * width, len(picks)), dtype=np.float32)
    for k, (c, y, x) in enumerate(picks):
        weights[(c * height + y) * width + x, k] = gain
    return weights
