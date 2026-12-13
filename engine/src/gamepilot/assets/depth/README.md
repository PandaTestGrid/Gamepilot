# Depth Anything V2 Small（INT8 ONNX）

开发态用的单目深度模型，约 27MB，**不入库**（`.gitignore` 忽略了本目录的 `*.onnx`），按需下载：

- `depth-anything-v2-small-int8.onnx` — Depth Anything V2 Small 的 ONNX INT8 量化权重
- 来源：<https://huggingface.co/onnx-community/depth-anything-v2-small>（`onnx/model_int8.onnx`）
- 大小 27,258,801 字节；SHA256 `01aa7a23de3f4a0ee1a2bb9997e6918104c85a9f95dea46d27b9b3fb0c6b9001`

```bash
curl -L -o depth-anything-v2-small-int8.onnx \
  https://huggingface.co/onnx-community/depth-anything-v2-small/resolve/main/onnx/model_int8.onnx
```

引擎查找顺序：`GAMEPILOT_DEPTH_MODEL_DIR` > `<config_dir>/components/depth/` > 本目录（仅开发态）。
输入是 ImageNet 归一化的 `3×H×W` 浮点张量（高宽动态，预览用 280、最大 518），输出单通道相对视差，
引擎再归一化到 0..1。
