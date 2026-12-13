"""Worker-only true-mask YOLOE and fixed-class semantic inference."""
from __future__ import annotations

import importlib.util
import os
import sys
import time
from collections import defaultdict
from pathlib import Path
from typing import Any

import numpy as np

from . import segmentation_walkable as walkable
from .segmentation_output import encode_masks, image_from_url


def _select_device() -> str:
    try:
        import torch
        if torch.cuda.is_available():
            return "cuda"
    except Exception:
        pass
    return "cpu"


def prepare(assets: dict[str, str]) -> dict[str, Any]:
    # Bind installed core packages before adding an isolated transformers target dir.
    import torch
    device = _select_device()
    if device == "cpu":
        cpu_count = os.cpu_count() or 4
        torch.set_num_threads(max(1, min(8, cpu_count)))
    import ultralytics  # noqa: F401
    deps = Path(assets["deps"])
    if deps.is_dir():
        sys.path.insert(0, str(deps))
    prompt_deps = deps.parent / "deps"
    if prompt_deps.is_dir():
        sys.path.insert(0, str(prompt_deps))
    clip_dir = Path(assets["clipDir"])
    text_available = False
    try:
        if importlib.util.find_spec("clip") is None and (clip_dir / "__init__.py").is_file():
            spec = importlib.util.spec_from_file_location("clip", clip_dir / "__init__.py", submodule_search_locations=[str(clip_dir)])
            if spec and spec.loader:
                module = importlib.util.module_from_spec(spec)
                sys.modules["clip"] = module
                spec.loader.exec_module(module)
        import clip  # noqa: F401
        text_available = True
    except Exception:
        sys.modules.pop("clip", None)
    semantic_error = None
    try:
        from transformers import AutoImageProcessor, AutoModelForSemanticSegmentation  # noqa: F401
    except Exception as exc:
        semantic_error = str(exc)
    return {"yoloe": True, "semantic": semantic_error is None, "semanticReason": semantic_error, "text": text_available, "provider": device}


class Segmenter:
    def __init__(self, assets: dict[str, str]) -> None:
        self.assets = assets
        self.device = _select_device()
        self.key: tuple[str, str] | None = None
        self.model: Any = None
        self.processor: Any = None
        self.prompt_key: str | None = None
        self.text_model: Any = None
        self.temporal = walkable.TemporalMean()

    def estimate(self, request: dict[str, Any]) -> dict[str, Any]:
        from .segmentation_runtime import resolve_model
        start = time.perf_counter()
        mode = request["mode"]
        path = resolve_model(mode, request.get("model"), self.assets)
        if not path.exists():
            raise ValueError(f"分割模型不存在：{path}")
        image = image_from_url(request["image"])
        key = (mode, str(path))
        if key != self.key:
            self.model = self.processor = self.text_model = None
            self.prompt_key = None
            if mode == "yoloe":
                from .yolo.yolo_infer import Detector
                self.model = Detector(model=str(path), device=self.device)
                # YOLOE wrapper selects its specialized segmentation predictor;
                # generic YOLO can otherwise suppress masks for prompted heads.
                from ultralytics import YOLOE
                self.model._model = YOLOE(str(path))
                self.model._model.to(self.device)
                if self.model.model_type != "prompt":
                    raise ValueError("YOLOE 模式要求支持提示的分割权重")
                weight = Path(self.assets["clipWeight"])
                if weight.is_file():
                    import torch
                    from ultralytics.nn.text_model import MobileCLIPTS
                    self.text_model = MobileCLIPTS(torch.device(self.device), weight=str(weight))
                    self.model._model.model.clip_model = self.text_model
            else:
                from transformers import AutoImageProcessor, AutoModelForSemanticSegmentation
                self.processor = AutoImageProcessor.from_pretrained(str(path), local_files_only=True)
                self.model = AutoModelForSemanticSegmentation.from_pretrained(str(path), local_files_only=True).to(self.device).eval()
            self.key = key
        if mode == "yoloe":
            class_map, labels = self._yoloe(image, request)
        else:
            class_map, labels = self._semantic(image, request["conf"], walkable.parse(request.get("walkable")))
        height, width = image.shape[:2]
        for x, y, w, h in request.get("exclusions", []):
            # Conservative rasterization includes every intersecting pixel.
            import math
            class_map[math.floor(y * height):math.ceil((y + h) * height), math.floor(x * width):math.ceil((x + w) * width)] = -1
        return {"targetId": request["targetId"], "width": width, "height": height, **encode_masks(class_map, labels), "ms": round((time.perf_counter() - start) * 1000, 2), "provider": f"{mode}:{self.device}"}

    def _yoloe(self, image: np.ndarray, request: dict[str, Any]) -> tuple[np.ndarray, list[str]]:
        import json

        import torch
        detector = self.model
        signature = json.dumps([request["textPrompts"], request["examples"]], sort_keys=True)
        if signature != self.prompt_key:
            grouped: dict[str, list[Any]] = defaultdict(list)
            # set_classes may drop the encoder; retain our local encoder so
            # subsequent prompt edits cannot trigger an implicit weight download.
            if self.text_model is not None:
                detector._model.model.clip_model = self.text_model
            if request["textPrompts"] and not Path(self.assets["clipWeight"]).is_file():
                raise RuntimeError("本地 MobileCLIP 权重缺失；不会自动下载")
            for prompt in request["textPrompts"]:
                grouped[prompt["label"]].append(detector._model.model.get_text_pe([prompt["text"]], cache_clip_model=True))
            for example in request["examples"]:
                grouped[example["label"]].append(detector._vpe_from_example(image_from_url(example["image"]), example["rect"]))
            if len(grouped) > 20:
                raise ValueError("分割类别最多 20 个")
            vectors = [torch.cat(items, dim=0).mean(dim=0, keepdim=True) for items in grouped.values()]
            detector._model.model.set_classes(list(grouped), torch.cat(vectors, dim=1))
            detector._names = tuple(grouped)
            detector._model.predictor = None
            self.prompt_key = signature
        result = detector._model.predict(image, conf=request["conf"], retina_masks=True, imgsz=640, device=self.device, verbose=False)[0]
        options = walkable.parse(request.get("walkable"))
        walk_ids = walkable.walkable_ids(list(detector.names), options.classes) if options else []
        if options and walk_ids:
            return self._yoloe_grouped(result, image.shape[:2], options, walk_ids, request["conf"]), list(detector.names)
        if result.boxes is not None and len(result.boxes) == 0:
            # A valid segmenter can legitimately miss every prompt in one frame.
            return np.full(image.shape[:2], -1, np.int16), list(detector.names)
        if result.masks is None or result.boxes is None or len(result.masks.data) == 0:
            raise RuntimeError("YOLOE 检测结果缺少像素掩码，请检查是否使用分割权重")
        masks = result.masks.data.cpu().numpy()
        if masks.shape[1:] != image.shape[:2]:
            raise RuntimeError("YOLOE 掩码与原图尺寸不一致，拒绝错误对齐")
        class_map = np.full(image.shape[:2], -1, np.int16)
        # Highest confidence owns overlaps; obstacle is explicitly conservative.
        order = sorted(range(len(masks)), key=lambda i: (detector.names[int(result.boxes.cls[i].item())].lower() == "obstacle", float(result.boxes.conf[i].item())))
        for index in order:
            class_map[masks[index] > .5] = int(result.boxes.cls[index].item())
        return class_map, list(detector.names)

    def _yoloe_grouped(self, result: Any, shape: tuple[int, int], options: walkable.WalkableOptions, walk_ids: list[int], conf: float) -> np.ndarray:
        """Ground is a region, not an instance: walkable instances keep the low request
        conf and are unioned; blocked instances must clear blockConf before they may
        cut the ground. Coverage then goes through temporal mean and mask clean-up."""
        walk_p, block_p = np.zeros(shape, np.float32), np.zeros(shape, np.float32)
        walk_id, block_id = np.full(shape, walk_ids[0], np.int16), np.full(shape, -1, np.int16)
        boxes = result.boxes
        if boxes is not None and len(boxes):
            if result.masks is None or len(result.masks.data) == 0:
                raise RuntimeError("YOLOE 检测结果缺少像素掩码，请检查是否使用分割权重")
            masks = result.masks.data.cpu().numpy()
            if masks.shape[1:] != shape:
                raise RuntimeError("YOLOE 掩码与原图尺寸不一致，拒绝错误对齐")
            classes, scores = boxes.cls.cpu().numpy().astype(int), boxes.conf.cpu().numpy()
            block_floor = max(conf, options.block_conf)
            for index in np.argsort(scores):  # strongest instance is written last and owns overlaps
                inside = masks[index] > .5
                if int(classes[index]) in walk_ids:
                    walk_p[inside], walk_id[inside] = 1.0, classes[index]
                elif scores[index] >= block_floor:
                    block_p[inside], block_id[inside] = 1.0, classes[index]
        return walkable.classify_instances(walk_p, block_p, walk_id, block_id, options, self.temporal)

    def _semantic(self, image: np.ndarray, conf: float, options: walkable.WalkableOptions | None = None) -> tuple[np.ndarray, list[str]]:
        import torch
        inputs = self.processor(images=image[..., ::-1].copy(), return_tensors="pt")
        if self.device != "cpu":
            inputs = {k: v.to(self.device) for k, v in inputs.items()}
        names = self.model.config.id2label
        with torch.inference_mode():
            logits = self.model(**inputs).logits
            labels = [str(names.get(index, names.get(str(index), str(index)))) for index in range(logits.shape[1])]
            walk_ids = walkable.walkable_ids(labels, options.classes) if options else []
            if options and walk_ids:
                # Group decision runs at model resolution; only the group maps are upsampled.
                probs = logits.softmax(dim=1)[0].cpu().numpy()
                return walkable.classify(probs, walk_ids, options, conf, image.shape[:2], self.temporal), labels
            logits = torch.nn.functional.interpolate(logits, size=image.shape[:2], mode="bilinear", align_corners=False)
            scores, ids = logits.softmax(dim=1).max(dim=1)
        class_map = ids[0].cpu().numpy().astype(np.int16)
        class_map[scores[0].cpu().numpy() < conf] = -1
        return class_map, labels
