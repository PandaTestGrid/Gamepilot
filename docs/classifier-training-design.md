# 「定位 + 分类器」训练与识别 —— 设计文档

> 状态：设计稿（只调研、未改任何代码）。范围：训练（模型训练模块）、模型登记、引擎推理、扩展 SDK、斗地主（Douzero）接入。
> 约定：路径相对仓库根；`文件:行号` 取自 2026-12-02 的工作区（工作区有 ~1090 个未提交改动，行号以实际文件为准，动手前先重新定位）。

---

## 0. 结论与阻塞项（先看这里）

**方案**：新增训练方法「定位 + 分类器」，两个独立训练任务、两个独立产物：

1. **定位器** = 现有 YOLO 训练 + 新选项 `mergeClasses`（导出时把所有类合并成单类 `目标`）。产物仍是 `.pt` 固定类别模型，登记里多一个 `role: "locator"`，其余机制（`yolo.models`、`vision.models`、worker、`VisionService._model` 池）原样复用。
2. **分类器** = 新训练方法 `method: "classifier"`：在训练 venv 里用 PyTorch 训一个 ~8 万参数的小 CNN，导出 ONNX（opset 17），存到 `config_dir()/classifiers/`，由引擎进程用 onnxruntime（兜底 `cv2.dnn`）推理，**不依赖 YOLO 组件**。
3. **推理**：扩展 SDK 新增 `vision.detectClassify`（定位 → 裁原图 → 分类，一次返回）与 `vision.classify`（对给定像素框分类）；`vision.models` 加 `role` 与 `classifiers`。返回的 `Detection` 与斗地主现有结构兼容（`label` = 点数字符串，`box` = 像素框，`regionId`）。
4. **验证**：按「来源录像（recordingId）」分组切分，报告 accuracy / 每类 accuracy / 混淆矩阵 / 输入尺寸与目标窗口统计。

**阻塞项 / 必须先处理（均已实测，见 §1.7、附录 A）**：

| # | 问题 | 影响 | 处理 |
|---|---|---|---|
| B1 | 训练 venv（`%APPDATA%\gamepilot\trainer-venv`，Python 3.12.5）有 `torch 2.14.1+cpu`、`torchvision 0.29.1`、`ultralytics 8.4.190`、`cv2`、`numpy`、`PIL`，**没有 `onnx` / `onnxscript` / `onnxruntime`**。`torch.onnx.export` 实测报 `Module onnx is not installed!`（`dynamo=False`）/ `No module named 'onnxscript'`（默认新导出器） | 分类器无法导出 ONNX | 训练 venv 里 `python -m pip install onnx`（实测装了 onnx 之后 `dynamo=False, opset_version=17` 导出成功，324 KB）。训练子进程启动前做预检，缺包时给出可复制的安装命令（§2.4.1） |
| B2 | torch 是 CPU 版（`cuda False`） | 分类器训练在 CPU 上跑（~8 万参数，可接受）；YOLO 训练仍慢（现状） | 无需处理；`device` 照旧 `auto/cpu/cuda` |
| B3 | 已装 AI 组件走「组件 exe `--train`」原生训练路径，组件里没有分类器训练代码 | 分类器不能走组件训练宿主 | `resolve_trainer_command` 对 `method=classifier` 只允许 trainer-venv 这条路径（§2.4.1） |
| B4 | 用户斗地主数据只有 **3 个来源录像**（1504 / 452 / 95 个框），分组验证集天然很小且缺类（§1.6） | 指标噪声大、部分类别无验证样本 | 报告里给 `support`、标 `lowSupport`；P2 做 leave-one-group-out；建议多录几局 |
| B5 | 前端训练入口当前**不把来源录像信息送给引擎**（`apps/desktop/src/lib/annotation-snapshot.ts:78-80` 的 `annotationSnapshot()` 明确丢弃 `imageSources`；`training_snapshot.parse` 严格只收 `{images, annotations}`） | 无法按录像分组切分 | 新增 `imageSources` 并行数组参数（§2.2.1、§2.3） |

---

## 1. 现状调查（读代码所得）

### 1.1 训练链路（引擎）

- **RPC**：`engine/src/gamepilot/rpc/training.py`
  - `model.dataset.preview`（`_dataset_preview`，:187）/ `model.dataset.export`（:236）/ `model.train.start`（:243）/ `status`（:251，不带 `jobId` = 当前/最近任务）/ `cancel`（:259）。进度通知 `model.train.progress`（`ProgressThrottle` :59，状态变化立即发、同状态 ≤2 次/秒）。
  - `_train_request`（:119-181）校验参数 → `training_jobs.TrainRequest`：`epochs` 1..200（默认 100）、`imgsz ∈ {480,640,800,960,1280}`、`batch` 1..32（默认 8）、`device ∈ {auto,cpu,cuda}`、`valRatio` ∈ (0,1)、`name` 走 `training_jobs.validate_model_name`、`baseModel`/`base`、`classes`、`sources`。
  - `annotationSnapshot`：`training_snapshot.parse`（`core/training/training_snapshot.py:38`）**严格**要求键集合恰好是 `{images, annotations}`（:40）；annotation 键恰好 `{imageId,label,rect,width,height}`（:49）。有快照时 `root=""`，不扫工作区；没有快照才走 `_dataset_root()`（工作区扫描）。
  - 协议常量：`engine/src/gamepilot/protocol.py:45`（`NOTIFY_MODEL_TRAIN_PROGRESS`）、`:264-269`（`METHOD_MODEL_DATASET_*`、`METHOD_MODEL_TRAIN_*`）。`rpc/session.py:520` `training.register(server, manager)`；`rpc/training_datasets.py` 是「命名数据集」存取（`training.dataset.*`）。
- **任务调度**：`engine/src/gamepilot/core/training/training_jobs.py`（765 行，已接近「>800 要考虑拆」）
  - `TrainRequest`（:76-89）、`TrainJob`（:101-126）、`TrainingJobs.start/current/status/cancel`（:406-480，单任务锁 `已有训练任务在运行`）、`_run`（:574-740）：
    `preparing`（`mkdtemp`；快照 → `training_snapshot.materialize` 落成私有「工作流」目录）→ `training_dataset.export(...)` → `dataset` 状态 → 写 `job.json`（:630-644）→ `build_launch` → `spawn_worker` → 读 stdout NDJSON（:669-691，`progress`/`done`/`error`）→ `saving`（`_register_model` :742，复制 best.pt 到 `yolo_component.model_dir()/<name>.pt` 并写 `<name>.json`）→ `done`；`finally` 清理 `job_dir`。
  - 事件历史：`_on_progress`（:528）只把 `mAP50/mAP50_95/precision/recall/loss` 写进 `history`（:545），`status` 才带完整 `history` + `dataset`（:506-509）。
  - 模型名：`validate_model_name`（:274，`^[a-zA-Z0-9._-]+$`）、`choose_model_name`（:322，重名加 `-2`，缺省 `model-<YYYYmmdd-HHMM>`，只查 `<name>.pt/.json`）。
  - 超时：`estimate_timeout_seconds`（:269）= `epochs × images × 2s`，下限 10 分钟。
- **训练宿主解析**（`training_jobs.py`）：`default_trainer_python`（:177）依次找 `%APPDATA%\gamepilot\trainer-venv\Scripts\python.exe`、`engine/.trainer-venv`；`GAMEPILOT_YOLO_TRAINER_PYTHON` 覆盖；`resolve_trainer_command`（:208）三态：① 组件 manifest `capabilities` 含 `train` → `[组件exe, --train, --job, job.json]`；② trainer python + `engine/packaging/yolo_train_entry.py --job job.json`；③ 报 `NO_TRAINER_MESSAGE`。`BROKEN_TRAIN_COMPONENTS`（:57）屏蔽已知坏组件版本。`build_launch`（:231）补 `GAMEPILOT_YOLO_TRAINER_ENGINE_SRC`、`PYTHONUTF8`。
- **子进程**：`engine/packaging/yolo_train_entry.py` 只做 `sys.path` 注入后调 `gamepilot.core.yolo.yolo_trainer.main`；`core/yolo/yolo_trainer.py`（195 行，仅标准库，`torch/ultralytics` 在 `run()` 里延迟 import）读 `job.json`（`{dataset, base, epochs, imgsz, batch, device, name, classes, out, modelsDir, variant}`），stdout NDJSON：`{"type":"progress","epoch","epochs","metrics"}` / `{"type":"done","model":"<best.pt>"}` / `{"type":"error","message"}`（exit 1）。`_emit`（:29）直接写 `sys.stdout.buffer`。
- **打包**：`engine/packaging/build_sidecar.py:51-73` `prepare_trainer_source` 把 `src/gamepilot/__init__.py` 与 `core/**/*.py` 整体复制到 `trainer-src/gamepilot/`，入口脚本放 `packaging/`；运行时从 `sys._MEIPASS` 解析（`training_jobs.py:143-174`）。**因此新文件只要放在 `core/` 下就自动随 sidecar 分发**，无需改打包脚本。包 `__init__.py`（`gamepilot/`、`core/`、`core/yolo/`、`core/training/`）都只有文档字符串，trainer 导入很轻。
- **数据集导出（YOLO）**：`core/training/training_dataset.py`（720 行）
  - 扫描：`_scan` → `training_annotations_scan.populate`（只读 `annotations.json`，`:28`）；`_Example`（:43-53）含 `label/workflow/template/rect/image_hash/image_identity`（**没有来源录像字段**）。快照 `materialize`（`training_snapshot.py:84`）写成单个工作流 `当前标注`，每条标注带 `snapshotImageId`，`populate` 据此生成 `image_identity = snapshot:<flow>:<id>`（:124）。
  - `export`（:595-720）：类别 = `sorted` 标签（:627）→ `_split_frames`（:449，**按画面**多标签分层切分，只保证每类 train/val 覆盖的尽力而为）→ `images/{train,val}/img_0001.jpg` + `labels/*.txt` + `data.yaml` + `meta.json`。
  - `preview`/`_preview_scan`（:317/:349）：每类建议 ≥20 张画面（`MIN_IMAGES_PER_CLASS` :25，blocker 是**软**提示，界面仍允许训练）。快照预览在 `training_snapshot_preview.py`。
- **来源录像在哪里**：持久化数据集 `training.dataset.save` 的 `imageSources`（与 `images` 一一对应，`null | {recordingId, frameIndex}`，`core/training/training_datasets.py:238 _parse_sources`），`load` 时回到 `annotationSnapshot.sources`（:193）。前端编辑器里每个 mark 带 `recordingId/frameIndex`（`apps/desktop/src/lib/annotation-snapshot.ts:52-76` `annotationPayload` 已算出 `imageSources`）。**但训练入口只传 `annotationSnapshot`**：`features/device/yolo/YoloSettingsPanel.tsx:256` 调 `annotationSnapshot(props.marks)`，该函数注释写明「来源信息不进训练契约」。→ 见 B5。

### 1.2 模型存储 / 登记 / 列表

- **目录**：`core/yolo/yolo_component.py:388 model_dir()`：装了组件 → `组件版本目录/models`；否则 `yolo_infer.model_dir()`（`GAMEPILOT_YOLO_MODEL_DIR` > 组件 models > `assets/yolo`）。`list_models()`（:396）只 glob `*.pt`；`remove_model`（:438）删 `<name>.pt` + 同名 `.json`；`import_models`（:471）只收 `.pt/.zip`。注意：组件升级会换版本目录，训练产物跟着旧版本目录走（现状，非本方案引入）。
- **登记**：`core/yolo/yolo_models.py`，`<name>.json` 是类型唯一事实来源，`schemaVersion: 2`：`modelType: prompt|fixed`、`classes`、`source: trained|imported|inspected`、`metrics/base/createdAt/epochs/device`、`parentModel`。**白名单陷阱**：`_EXTRA_FIELDS`（:46）与 `model_details`（:239 只透传 `base/createdAt/source`）之外的键在 `_payload`（:83）/`write_meta` 合并（:169-171）时会被丢弃；而 worker 加载权重后 `YoloManager._register_model`（`yolo.py:695`）→ `record_inspection` → `write_meta` 会**重写**登记。所以新增 `role` 必须加进 `_EXTRA_FIELDS` 和 `model_details`，否则第一次加载模型就被抹掉。
- **对前端**：`yolo.models`（`rpc/inference.py:130` → `YoloManager.models()` `yolo.py:520`）返回 `{models:[文件名], details:{name:{registered,modelType,classes,metrics,base,createdAt,sizeMb,source,parent}}, model(当前), dir, device}`；`yolo.model.set`（`YoloManager.set_model` :535）= 切全局当前模型（重启 worker）；`model.remove`（:169）拒绝删当前模型。
- **前端**：`apps/desktop/src/lib/rpc/recognizers.ts:130-165` 类型 `YoloModelType/YoloModelDetail/YoloModelsPayload`；`layout/ai-workspace/use-workspace-data.ts` 的 `modelRows`/`detectRows`（只取 `mode==='fixed'`）→ `tabs/ModelsTab.tsx`（`ModelTrainList`：设为当前 / 删除）；`AiWorkspace.tsx:73-84` 的当前模型 chip。
- **「保存并切换」**：训练完成时模型**已经**注册进目录（`_register_model`）；`components/training/use-train-session.ts:110 saveAndSwitch` 只是 `yoloSetModel(model)`（`yolo.model.set`），`TrainResultPanel.tsx` 的「保存并切换」按钮触发它。

### 1.3 推理链路

- **YOLO worker**：`core/yolo/yolo.py` `YoloManager`（833 行）管一个独立子进程（组件 exe `--worker`，或开发态 `python -m gamepilot.core.yolo.yolo_worker`，`_worker_command` :561），长度前缀 pickle IPC：`{"type":"infer","image":ndarray,"conf","iou","imgsz","tile",...}` → `{"type":"result","dets":[{class,conf,bbox:[x1,y1,x2,y2] 像素}]}`。`preview()`（:282）同步推理，`submit()`（:375）异步（运行时识别）。`core/yolo/yolo_infer.py` `Detector` 在 worker 内，固定类别模型走 `_infer_standard`（:323）。引擎主进程**不 import torch**。
- **识别器（工作流）**：`core/recognizer.py:577 YoloRecognizer`，用**全局**当前模型 `YOLO_MANAGER`；`detect()`（:628）调 `manager.submit`（可能拿到上一帧的结果，靠 `max_age_frames` 限龄）→ `Detection(label=识别器名, rect, score, source="yolo", det_class=类名)`。`build_recognizer`（:772/:819）解析 spec（`classes/examples/textPrompts/threshold/imgsz/tile/...`）。**没有「每个识别器选模型」**：模型是全局的（`yolo.model.set`）；预览另有 `assistModel`（`YoloAssistPool`，仅提示模型）。
- **扩展视觉**：`core/extensions/newvision.py` `VisionService`（388 行，在 `rpc/session.py:509` 注入）：
  - `models()`（:68）：只列 `.pt` 且登记为 `fixed` 的模型 → `{models:[{id,name,classes}]}`；
  - `detect()`（:302）：入参键集合 `{modelId,deviceId,regions,confidence}`；`regions()`（:38）校验 1–5 个区域（`id ∈ {hand,self,up,down,bottom}`，归一化 xywh）；`_model()`（:211）用 `OrderedDict` 池（≤2 个 `YoloManager(model=ident)`，每个一个独立 worker 进程）；逐区域裁图 → `model.preview(crop, [], conf, iou=0.5, imgsz=640, tile=False)` → 把框平移回整帧像素坐标 → `{label, confidence, regionId, box:{x,y,width,height}}`，附 `_payload()`（JPEG base64 `frameId/width/height/imageBase64`）；
  - `match_templates()`（:150）：支持 `frameId` 固定「界面当前显示的那张截图」（`_display_frame`），结果 `{detections, ambiguous}`（`ambiguous` = 因相邻点数分数太接近而被丢弃的位置数，`template_matching.suppress`:54）；
  - 并发：`self._lock.acquire(blocking=False)` 忙则报错；`Extensions.vision`（`core/extensions/manager.py:257-318`）再按扩展 id 限 1 个昂贵调用；权限 `vision.read`。
  - **方法白名单有 3 份手抄**：`manager.py:258-267`、`:272-279`、`rpc/extensions.py:88-97`。
- **onnxruntime 可用性**：引擎 venv（`engine/.venv`）有 `onnxruntime 1.31.0`（来自 `ocr` extra 的 `rapidocr-onnxruntime`）；`pyproject.toml` 基础依赖**不含**它（只在 extra `ocr`）；sidecar 打包 `--collect-all onnxruntime`（`build_sidecar.py:97`）。`chessvision.py:50`、`depth_estimate.py:111` 都是延迟 import 并在缺失时报错。`cv2`（headless）是基础依赖，实测 `cv2.dnn.readNetFromONNX` 能直接跑导出的模型（附录 A）。→ 运行时选型：onnxruntime 优先，`cv2.dnn` 兜底，不改依赖清单。
- **斗地主扩展**：`apps/desktop/src/features/douzero-extension`（原生面板 `douzero.assistant.v1`，宿主渲染，不执行扩展 JS）。识别在 `use-assistant.ts:199-374 sample()`：`vision.matchTemplates`，参数 `{templates[], deviceId, regions, confidence, frameId?}`，对返回做严格校验（`detectionThreshold`、框在图内、`activeIds` 内），`gameState.parseRank(label)` 映射点数；`Detection`（`sdk.ts:9-15`）= `{templateId?, label, confidence, box(像素), regionId}`；`autoplay-plan.ts:54 planCardTaps` 用手牌区检测框中心点击（注释：手牌是叠成扇形的，框只盖住每张牌露出来的那一块）。模板匹配实现 `core/extensions/newtemplates.py`（`match_frame` :142，`RANKS` :16）。
- **宿主 SDK**：`apps/desktop/src/features/extensions/host-extension-sdk.ts`：`METHODS`（:13-25，方法 → 权限）、`DEVICE_BOUND`（:27-35，必须带 `deviceId` 且等于宿主当前设备，设备切换时在途调用作废）、`MAX_BYTES` 1 MiB、`TIMEOUT_MS` 60 s、并发 ≤8。扩展清单权限集合 `{model.infer, storage, vision.read, device.input}`（`core/extensions/archive.py:57`）——新方法复用 `vision.read`，**不改清单 schema**。

### 1.4 前端训练 UI（以实际被引用的那一棵为准）

- **有两套并行目录**（工作区迁移中）：运行时被引用的是 `apps/desktop/src/components/training/*` + `apps/desktop/src/layout/ai-workspace/*`（`features/device/yolo/YoloSettingsPanel.tsx:29` lazy import `@/layout/ai-workspace/AiWorkspace`；其内部 import `@/components/training/*`）。`features/recognizers/training/*` 与 `features/ai-workspace/*` 是暂存区里的旧副本（只被自己的测试引用，`TrainParamsForm` 少了 `valRatio`）。**只改前一棵**；改前和负责人确认迁移方向。
- 入口：`YoloSettingsPanel` →「开始训练」→ `setTrainingSnapshot(annotationSnapshot(marks))` → `AiWorkspace`（`annotationSnapshot` 非空即弹窗模式）。
- `layout/ai-workspace/use-workspace-data.ts`：选择状态（来源/类别）、基座/参数 state、`buildOptions()`（:110-124 → `TrainStartOptions`）、`canTrain`（:103，≥2 张图 + 至少一个来源/类别）。`tabs/TrainingTab.tsx`：`TrainBaseForm` + `TrainParamsForm` + 进度（`TrainProgressPanel`、`TrainingChart`、`TrainLogPanel`、`TrainResultPanel`）。`components/training/use-train-session.ts`（`beginTrain/cancelTrain/saveAndSwitch`）、`use-train-job.ts`（订阅 `model.train.progress` + `trainStatus` 兜底，**把未知字段丢掉**，只保留固定字段 :56-69）。`TrainingChart.tsx` 只画 `loss`/`mAP50`。
- 类型：`lib/rpc/training.ts`：`TrainStartOptions`（:174-190）、`TrainMetrics`（:202-211）、`TrainProgress`（:217）、`TrainStatus`（:234）、`trainStart/trainStatus/trainCurrent/trainCancel`；`lib/rpc/index.ts` 是 barrel（`export * from './training'` 等）。

### 1.5 协议 / Rust 壳 / 契约测试

- Rust 壳 `apps/desktop/src-tauri/src/engine.rs` 的 `engine_rpc`（:387）是**通用转发**：不按方法名注册业务 handler，只有一张超时表（:394-418，默认 15 s；`training.dataset.save/load` 300 s；`recognizer.preview` 等 180 s）；引擎推送（无 `id`）统一转成 `engine://event`（:611）。**新增 RPC 方法/通知不需要改 `src-tauri`**。唯一相关点：`extension.call`（`vision.detect*`）走默认 15 s，冷启动加载 YOLO worker 可能超时（现状同样存在于 `vision.detect`），见 §5-R9。
- 契约测试 `engine/tests/test_contract.py`：新增 RPC 必须 ① 在 `protocol.py` 有 `METHOD_*` 常量并在 `rpc/*.py` 里 `@server.method(METHOD_X)` 注册（两个方向必须一致）；② 写进 `docs/rpc.md`（`model.train.*` 段在 :1584-1629）；③ 前端 `lib/rpc/*.ts` 里 `rpc('x')` 调的方法必须存在于 `protocol.py`。`vision.*` 是 `extension.call` 的内部子方法，**不是**注册的 RPC，不需要 `METHOD_*` 常量（但要更新 `docs/tool-extensions.md`、`host-extension-sdk.ts`、三处白名单）。

### 1.6 用户的斗地主数据（实测，来自 `%APPDATA%\gamepilot\training-datasets\fd814ce6-…\dataset.json`「斗地主」）

- 118 张图 / 2051 个框 / 15 类（`3..10,J,Q,K,A,2,小王,大王`，标签字符串与扩展 `RANKS`/`parseRank` 一致）/ 帧尺寸全部 1920×864。
- **3 个来源录像**：`6f952e…` 87 张图 1504 框（15 类齐）、`907e98…` 23 张 452 框（缺 3/4/6；小王 3、大王 4）、`36078c…` 8 张 95 框（缺 7/小王；多数类 ≤10）。
- 类别不均衡：`3`=43、`大王`=33、`小王`=42，`2`=210、`9`=234。
- 框尺寸（像素）：宽 p10/50/90 = 42/77/102，高 p10/50/90 = 57/255/256；宽高比中位数 0.31（`h>150px` 的框 1617 个 = 79%）。即**手牌是 77×255 的竖条**，不是方块；只有少数（出牌区）接近 0.74。→ 分类器输入不能硬压成方形（§2.4.3）。
- 框互相重叠很少：IoU>0.3 的邻居只有 31/2051（NMS 不会误杀相邻牌）。
- 每张图中位数 18 个框；单帧手牌 + 出牌区 + 底牌合计一般 ≤ 54 个目标。

### 1.7 环境探测结果

| 项 | 结果 |
|---|---|
| 训练 venv | Python 3.12.5；`torch 2.14.1+cpu`（`cuda.is_available()=False`）、`torchvision 0.29.1`、`ultralytics 8.4.190`、`cv2`、`numpy 2.5.4`、`PIL 13.0.0`；`onnx/onnxscript/onnxruntime` **缺失** |
| 导出实测 | 8.06 万参数 CNN（§2.4.3），`torch.onnx.export(dynamo=False, opset_version=17, dynamic_axes=batch)`：缺 `onnx` 时失败；临时 `pip install --target` 装 `onnx` 后成功，文件 324 355 B |
| 引擎侧推理实测 | `onnxruntime 1.31.0` CPU：批 20 张 48×48×3 平均 **1.37 ms**；`cv2.dnn`：**0.90 ms**，输出形状 `(20,15)`，二者都能读该 ONNX |
| 引擎 venv | `onnxruntime 1.31.0`（经 `ocr` extra）、`cv2`、`numpy 2.4.6` |

---

## 2. 设计

### 2.1 总览

```
前端 训练方法选择
 ├─ 检测（YOLO，现状）                         method:"yolo"
 ├─ 定位 + 分类器 › 定位器                     method:"yolo", mergeClasses:true   → <loc>.pt  (role:"locator", classes:["目标"])
 └─ 定位 + 分类器 › 分类器                     method:"classifier"                → <cls>.onnx + <cls>.json (+ .report.json)

训练：engine(core/training) ──export──▶ job_dir/dataset ──spawn──▶ trainer-venv python
        yolo:        yolo_train_entry.py → yolo_trainer.main            （已有）
        classifier:  yolo_train_entry.py → classifier_trainer.main      （新；job.json.method 分发）
        ◀── NDJSON(progress | log | report | done | error)

推理：extension.call(vision.detectClassify)
        VisionService：截帧 → 定位器(YOLO worker 池，已有) → 框 → 原图裁剪 → ClassifierRuntime(onnxruntime|cv2.dnn) → detections
```

设计原则：①定位器完全复用 YOLO 现有链路，只加一个导出选项和一个登记字段；②分类器在引擎进程内推理，不占 YOLO worker 进程，也不依赖 AI 组件；③新逻辑进新文件，不往 `training_jobs.py`（765 行）/`training_dataset.py`（720 行）/`yolo.py`（833 行）里堆。

### 2.2 RPC 变更

#### 2.2.1 `model.dataset.preview`、`model.train.start` 新增 / 变更参数

两个方法**共同新增**（都可选，缺省行为与现状完全一致）：

| 参数 | 类型 | 说明 |
|---|---|---|
| `imageSources` | `(null \| {recordingId:string, frameIndex:int≥0})[]` | 仅与 `annotationSnapshot` 同时出现；长度必须等于 `annotationSnapshot.images.length`，复用 `training_datasets._parse_sources`（`training_datasets.py:238`）。不放进 `annotationSnapshot`，因此 `training_snapshot.parse` 的严格键校验与 `training.dataset.save` 不受影响 |
| `method` | `'yolo' \| 'classifier'`，默认 `'yolo'` | preview 用它决定 blocker 口径（classifier 按**框数**而非画面数，见 §2.3.4） |

`model.train.start` **新增**：

| 参数 | 类型 / 范围 | 说明 |
|---|---|---|
| `method` | `'yolo' \| 'classifier'`，默认 `'yolo'` | 训练方法 |
| `mergeClasses` | `boolean`，默认 `false` | 仅 `method=yolo`：导出时所有选中类别合并为单类 `目标`（`LOCATOR_LABEL`）；产物登记 `role:"locator"`。`method=classifier` 传 `true` → 报「mergeClasses 只用于 YOLO 定位器」 |
| `splitBy` | `'frame' \| 'group'`，默认 yolo→`'frame'`（现状）、classifier→`'group'` | `group` 需要 `imageSources`（没有则每张图自成一组，并给 warning） |
| `classifier` | 对象，仅 `method=classifier` | `{ inputSize?: 'auto' \| [w,h]; color?: 'rgb'\|'gray'; pad?: number; augment?: 'standard'\|'light'\|'none'; seed?: int }`；`inputSize` 只允许 `[48,48] [32,96] [64,64] [96,32]` 或 `'auto'`（默认，规则见 §2.4.3）；`color` 默认 `rgb`；`pad` ∈ [0,0.3]，默认 `0.05`（框外扩比例，每边）；`augment` 默认 `standard`；`seed` 默认 `1234` |

`method=classifier` 的其余校验（中文报错，风格同 `_int_param`）：`epochs` 默认 **30**（1..200）；`batch` 默认 **64**（8..256，**不受 yolo 的 ≤32 限制**）；`device`/`valRatio`/`name`/`classes`/`sources` 同现有；`imgsz` 传了就忽略；`baseModel`/`base` 传非空 → 报「分类器暂不支持增量训练」；选中类别 `<2` → 报「分类器至少需要 2 个类别」。`name` 缺省：yolo 保持 `model-<stamp>`；`mergeClasses` → `loc-<stamp>`；classifier → `cls-<stamp>`。

响应：`{ jobId, name, method }`（多一个 `method`）。

#### 2.2.2 `model.train.progress` / `model.train.status`

- 通知载荷在原有字段上**加** `method`（始终）与 `report`（仅 `state:"done"` 的那一条，classifier 专用，结构见 §2.4.5）。`metrics` 对 classifier：`{ loss, valLoss, accuracy, valAccuracy }`（0..1，`accuracy` 为训练集，缺项省略）。
- `status` 同样加 `method`，并在 classifier 完成后返回 `report`；`history[]` 的点在 classifier 下为 `{ epoch, loss, valLoss, accuracy, valAccuracy }`——`training_jobs._on_progress`（:545）的指标白名单加入 `valLoss/accuracy/valAccuracy`（yolo 行为不变）。
- `dataset` 摘要保持 `{images, classes, valFallback}`，classifier 额外带 `boxes`、`groups`（来源组数）、`split`（`{by, trainGroups, valGroups, fallback}`，同 §2.4.5 的 `split`）。
- 状态机不变：`preparing → dataset → training → saving → done`（`cancelled`/`failed`）。classifier 在 `training` 内用 `log` 事件报告「导出 ONNX」「一致性校验」等阶段（走 `message` 字段，前端日志面板已会显示，`use-train-log.ts:41`）。

#### 2.2.3 新增 RPC（分类器登记表）

新文件 `engine/src/gamepilot/rpc/classifiers.py`，在 `rpc/session.py:486 register()` 里追加注册；`protocol.py` 新增常量；`docs/rpc.md` 同步。

| 方法 | 参数 | 返回 |
|---|---|---|
| `classifier.models` | `{}` | `{ models: ClassifierDetail[], dir }` |
| `classifier.report` | `{ name }` | 完整训练报告（`<name>.report.json`，含混淆矩阵）；不存在报「分类器不存在」 |
| `classifier.remove` | `{ name }` | `{ removed: true, models: ClassifierDetail[] }` |

```ts
interface ClassifierDetail {
  name: string;                    // 不含扩展名
  classes: string[];               // 输出索引顺序
  inputSize: [number, number];     // [w,h]
  color: 'rgb' | 'gray';
  pad: number;
  windowSize?: { median: [number, number]; p10: [number, number]; p90: [number, number] }; // 训练框的像素尺寸统计
  metrics?: { valAccuracy?: number; trainAccuracy?: number };
  createdAt?: string; sizeMb?: number; params?: number;
}
```

`yolo.models.details[name]` 增加 `role?: 'locator'`（缺省 = 普通检测器）。`model.remove`、`yolo.model.*` 不变。

### 2.3 数据导出与分组切分

#### 2.3.1 来源组（group）的传递

1. 前端：`annotationPayload(marks)` 已返回 `imageSources`；训练入口改为同时传 `annotationSnapshot` 与 `imageSources`（§2.9）。
2. 引擎 `rpc/training.py`：解析 `imageSources`（长度校验），放入 `TrainRequest.image_sources`。
3. `training_snapshot.materialize`（:84）写标注时给每条加 `"group"`：有来源 → `"rec:<recordingId>"`；无来源 → `"img:<imageId>"`。`workflow_annotations.save` 会透传未知键（`:123`），所以不改存储格式。
4. `training_annotations_scan.populate`（:92-98 读 `snapshotImageId` 的位置）同样读 `entry.get("group")` → `_Example.group`（新增字段，默认 `None`；`training_dataset.py:43-53`）。**非快照**的旧工作区扫描：`group = workflow 名`（一个工作流通常是同一场景）。
5. `training_snapshot_preview.preview`（:12）同理给 `_Example.group`。

#### 2.3.2 分组切分算法（新文件 `core/training/training_split.py`，yolo 与 classifier 共用）

输入：每张画面（frame）→ `(group, {label: boxCount})`；输出：每张画面 `train|val`。

1. **分组可用**（≥2 个 group）：以 group 为单位切，**整组进 val 或整组进 train**。
   - 目标：val 框数占比 ≈ `valRatio`，同时每类在 train 里都有、尽量在 val 里也有（`support ≥ min(5, ⌊总数/2⌋)`）。
   - ≤12 组：枚举全部非空真子集，代价 = `10 × (val 缺类数) + 10 × (train 缺类数) + |valBoxes/total − valRatio|`，并列取排序后字典序最小的子集（确定性）；>12 组：贪心加入代价下降最多的组，再做一次单组交换修复（与 `_split_frames` 的修复思路一致）。
2. **只有 1 个 group**：退化为**时间块**切分——有 `frameIndex` 的按 `frameIndex` 排序，末尾 `valRatio` 比例的连续帧做 val，并在报告里记 `split.fallback = "frame-block"`；没有 `frameIndex` 的按种子随机，`fallback = "frame-random"`。两种都加 warning「验证集与训练集来自同一来源，指标偏乐观」。
3. **每张图自成一组**（没有 `imageSources` 的静态图）：效果等同按画面切分；`fallback = "image"`，warning 同上。
4. YOLO（`splitBy:'frame'`，默认）继续走现有 `_split_frames`，**零改动**；`splitBy:'group'` 时 YOLO 导出也用本模块（单元 = 画面所属组）。

classifier 的 val 不是 YOLO 的「val 图」概念，是 val **框**：同一帧的框一定在同一侧（同组）。

#### 2.3.3 YOLO 导出的「合并为单类」（定位器）

`core/training/training_dataset.py` `export(...)`（:595）新增关键字参数 `merge_label: str | None = None`（RPC 的 `mergeClasses` → `LOCATOR_LABEL = "目标"`）：

- 在 `_filter_examples` 之后、分组之前，把 `scan.examples` 里每个 `label` 替换为 `merge_label`，并按 `(image_identity, rect 取 4 位小数)` **去重**（同一个框被标成两个类时合并后只留一行）；`labels=[merge_label]`，`class_index` 只有 0。`data.yaml.names = {0: "目标"}`。
- `meta.json.classes` 只有一项，另存 `mergedFrom: [原类别…]` 供排查。
- **风险**：`classes` 过滤会让「未选中类别的目标」变成画面里的未标注物体 → 对单类定位器等于**负样本**，会压低召回。UI 在「定位器」模式下默认全选并在子集时提示（§2.9）。
- 登记：`training_jobs._register_model`（:742）在 `request.merge_classes` 时 `write_model_meta(..., classes=["目标"], extra={..., "role": "locator"})`；`yolo_models._EXTRA_FIELDS`（:46）加 `"role"`，`model_details`（:239）的透传键加 `"role"`。`role` 缺省 = 检测器，旧登记无需迁移。
- 推荐参数：斗地主手牌竖条在 1920×864 帧里按 `imgsz=640` 只剩 ~26 px 宽；定位器训练与推理建议 `imgsz=960`（范围内已有选项）。扩展侧 `detectClassify` 提供 `imgsz`（§2.7）。

#### 2.3.4 分类器导出（新文件 `core/training/training_classifier_dataset.py`）

复用 `training_dataset._scan/_filter_examples/_Example`，输出到 `job_dir/dataset/`：

```
dataset/
  frames/f0001.jpg …            # 整帧，jpeg q=92（不预裁：训练期要对框做平移/缩放抖动，需要框外上下文）
  samples.json
```
```jsonc
// samples.json
{
  "version": 1,
  "classes": ["10","2","3","4","5","6","7","8","9","A","J","K","Q","大王","小王"],   // sorted()，下标 = 输出类别索引
  "frames": [ {"id":"f0001","file":"frames/f0001.jpg","width":1920,"height":864,"group":"rec:6f952e…","frameIndex":249986} ],
  "boxes":  [ {"frame":"f0001","label":"A","rect":[x,y,w,h]/*原图像素，取整并夹到图内*/,"split":"train"} ],
  "split":  { "by":"group", "trainGroups":["rec:6f95…"], "valGroups":["rec:907e…"], "fallback":null, "warnings":[] }
}
```

preview（`method:'classifier'`）的 blocker 口径：任一类别框数 `<20` → 软提示（沿用「可以训练，指标仅供参考」）；类别数 `<2` 或某类框数 `<5` → 硬 blocker（`ready:false`）。`preview` 额外返回 `groups: [{id, images, boxes}]`（yolo/classifier 都返回，成本很低），供界面显示「N 个来源」。

### 2.4 分类器训练子进程

#### 2.4.1 启动与分发

- **新文件**（均在 `core/training/` 下，随 `build_sidecar.py` 的 `core/**/*.py` 自动打包）：
  - `classifier_trainer.py`：`main(argv)`，仅标准库顶层 import，`torch/numpy/cv2/onnx` 延迟 import（与 `yolo_trainer.py` 同风格）；
  - `classifier_model.py`：`TinyCnn`（torch 模块）与 ONNX 导出；
  - `classifier_augment.py`：抖动/增强（numpy + cv2，不依赖 torchvision）；
  - `classifier_report.py`：accuracy / 每类 / 混淆矩阵 / 窗口统计（纯 numpy，**无 torch**，便于在引擎 venv 里单测）；
  - `trainer_protocol.py`：`emit(payload)`（把 `yolo_trainer._emit` 的实现拷一份，**不改** `yolo_trainer.py`）。
- **入口**：`engine/packaging/yolo_train_entry.py:45` 现在写死 `from gamepilot.core.yolo.yolo_trainer import main`。改为：读 `--job` 的 JSON 看 `method`，`classifier` 走 `classifier_trainer.main`，其余仍走 `yolo_trainer.main`（文件名保留不改，避免动 `training_jobs.trainer_entry_path`、打包脚本与既有测试）。
- **宿主解析**：`training_jobs.resolve_trainer_command`（:208）新增参数 `method`；`method=="classifier"` 时**跳过**「组件 exe `--train`」分支（组件里没有分类器训练），只走 trainer python；找不到则抛 `NO_CLASSIFIER_TRAINER_MESSAGE`（带「需要装了 torch 的训练环境」指引）。
- **预检**（`classifier_trainer.run` 开头，失败发 `error` 并 exit 1）：依次 `import torch / numpy / cv2 / onnx`，缺哪个报哪个，文案含可复制命令：`"<sys.executable> -m pip install onnx"`。装了 `onnxruntime` 才做导出一致性校验，没装只发一条 `log` 跳过。

#### 2.4.2 `job.json`（`method:"classifier"`）

```jsonc
{
  "method": "classifier",
  "dataset": "<job_dir>/dataset",
  "out": "<job_dir>/output",
  "name": "cls-20261203-1020",
  "classifiersDir": "<config_dir>/classifiers",     // 仅用于预检可写；注册仍由引擎进程做
  "classes": ["10","2", "..."],
  "epochs": 30, "batch": 64, "device": "auto",
  "lr": 0.002, "weightDecay": 0.0001, "labelSmoothing": 0.05,
  "inputSize": [32, 96], "color": "rgb", "pad": 0.05,
  "augment": "standard", "seed": 1234
}
```
（`yolo` 的 job.json 不变，仅可多一个 `"method":"yolo"`，缺省视为 yolo。）

#### 2.4.3 小 CNN 规格与输入尺寸

- 输入：`float32 [N, 3, H, W]`（`color:'gray'` 时 `[N,1,H,W]`），RGB，取值 0–1；**归一化 `(x-0.5)/0.25` 写进模型第一层**，引擎侧只做缩放与 `/255`。
- 结构（已实测导出 / 推理，`C=15`）：`[Conv3×3 → BN → ReLU → MaxPool2] × 4`，通道 `3→16→32→64→96`，之后 `AdaptiveAvgPool(1) → Flatten → Dropout(0.2) → Linear(96→C)`。**参数 80 639（`C=15`）**，ONNX 324 KB，输出 `logits [N,C]`（softmax 在引擎侧做）。
- ONNX：`torch.onnx.export(model.eval(), dummy, path, opset_version=17, dynamo=False, input_names=["input"], output_names=["logits"], dynamic_axes={"input":{0:"batch"},"logits":{0:"batch"}})`。**必须显式 `dynamo=False`**：torch 2.14 默认新导出器依赖 `onnxscript`，训练 venv 没有。opset 17 在 onnxruntime 1.31 与 `cv2.dnn` 上都已实测可读。
- **`inputSize:'auto'`**：取训练框宽高比中位数 `r = w/h`，在 `{48×48 (1.0), 32×96 (0.33), 64×64 (1.0), 96×32 (3.0)}` 里选 `|log(r) − log(w'/h')|` 最小者，并列取像素更少的。斗地主数据 `r=0.31` → `32×96`。（硬压成 48×48 会把 77×255 的竖条纵向压缩 5.3 倍。）
- 候选尺寸之外不开放，避免界面出现无意义参数。若验证精度不够，再评估把 `AdaptiveAvgPool` 换成展平头（位置信息更强；6/9 这类对位置敏感的类别可能受益）——列为 §5-R7 待验证，不进首版。

#### 2.4.4 训练流程与增强

1. **载入**：读 `samples.json`；每个框从整帧切出「**外扩 50% 的上下文裁片**」，并缩放到 `inner = (2W, 2H)`（`W×H` = 模型输入）对应的规范分辨率后缓存为 `uint8` 数组（约 2000 个框 × 64×192×… 的上下文 ≈ 数十 MB，不会把 1920×864 整帧全放内存）。同一帧只解码一次。
2. **增强**（只对 train；**无翻转**——点数字形不可镜像；也**无色相扰动**——红/黑与大小王靠颜色区分）：
   - 框抖动（模拟定位器误差）：位移 ±12% 框宽/高（x、y 独立）、缩放 0.9–1.1、旋转 ±3°；
   - 光照：亮度 ±25%、对比度 ±25%、gamma 0.8–1.25、饱和度 ±20%；
   - 退化：高斯模糊 σ∈[0,1.2]（p=0.3）、JPEG 压缩 q∈[50,95]（p=0.2）、高斯噪声 σ≤4（p=0.2）；
   - 边缘截断：随机从一侧切掉 0–15%（p=0.3，模拟框偏小/被相邻牌遮挡）。
   - `augment:'light'` 只保留抖动与亮度/对比度；`'none'` 全关。val：居中取 `pad` 外扩后的框，不增强。
3. **优化**：AdamW（`lr` 2e-3，`weightDecay` 1e-4）+ 余弦退火；`CrossEntropy(label_smoothing=0.05)`；`WeightedRandomSampler` 权重 ∝ `1/√类别频数`（`3`=43 与 `9`=234 相差 5 倍，不让多数类吃掉梯度）。每个 epoch 末发 `progress`。
4. **不用验证集挑 epoch**：导出**最后一个 epoch**的权重，报告里的 val 指标才是无偏估计（否则 `bestEpoch` 选择会让 val 指标虚高）。
5. **导出与自检**：导出 ONNX → 若有 `onnxruntime`，取 8 个 val 裁片比对 PyTorch / ORT logits（`max|Δ| < 1e-3`，否则 `error`）。

#### 2.4.5 NDJSON 协议（stdout，UTF-8，每行一个 JSON）

沿用 YOLO 协议并扩展（父进程解析循环在 `training_jobs.py:669-691`）：

| 行 | 说明 |
|---|---|
| `{"type":"progress","epoch":n,"epochs":N,"metrics":{"loss":…,"valLoss":…,"accuracy":…,"valAccuracy":…}}` | 每个 epoch 一条（epoch 0 的启动事件沿用 `epoch:0, metrics:{}`） |
| `{"type":"log","message":"导出 ONNX"}` | **新增**：阶段文字；父进程转成 `model.train.progress` 的 `message`（状态不变） |
| `{"type":"report","report":{…}}` | **新增**：最终报告（见下），在 `done` 之前恰好一条 |
| `{"type":"done","model":"<out>/<name>.onnx","meta":"<out>/<name>.json"}` | 成功；父进程校验两个文件存在 |
| `{"type":"error","message":"…"}` | 失败 + exit 1（同现状） |

`report`（同时落盘 `<out>/<name>.report.json`）：

```jsonc
{
  "method": "classifier",
  "classes": ["10","2","…"],
  "inputSize": [32, 96], "color": "rgb", "pad": 0.05,
  "params": 80639, "onnxBytes": 324355, "opset": 17, "epochs": 30,
  "train": { "samples": 1599, "accuracy": 0.995 },
  "val":   { "samples": 452, "frames": 23, "groups": ["rec:907e…"], "accuracy": 0.981, "macroF1": 0.97 },
  "perClass": [ { "label": "A", "support": 44, "correct": 43, "accuracy": 0.977, "precision": 0.98, "recall": 0.977, "lowSupport": false } ],
  "confusion": { "labels": ["10","2","…"], "matrix": [[…]] },      // 行=真实，列=预测，样本来自 val
  "windowSize": { "median": [77, 255], "p10": [42, 57], "p90": [102, 256], "aspect": 0.30 },   // 全部训练框的**原图像素**尺寸统计
  "split": { "by": "group", "trainGroups": ["rec:6f95…","rec:36078c…"], "valGroups": ["rec:907e…"], "fallback": null },
  "warnings": ["类别 3/4/6 在验证集中没有样本，未计入每类准确率"],
  "inferMsPer100": 4.8
}
```

`support < 5` 的类别 `lowSupport:true`，`accuracy` 仍给出但界面灰显；`support = 0` 时 `accuracy:null`。`accuracy`/`macroF1` 只统计有支持样本的类。

#### 2.4.6 分类器元数据与存放

- 目录 `config_dir()/classifiers/`（与 `training-datasets/` 同级；**不放进 YOLO 组件的 `models/`**：组件升级会换版本目录，且分类器不需要组件）。文件：`<name>.onnx`、`<name>.json`、`<name>.report.json`。名字规则同 `validate_model_name`；`choose_model_name` 增加「在 classifiers 目录查重」的变体。
- `<name>.json`（`schemaVersion: 1`）：

```jsonc
{
  "schemaVersion": 1, "kind": "classifier", "arch": "tinycnn-v1",
  "classes": ["10","2","…"],
  "inputSize": [32, 96], "color": "rgb", "pad": 0.05,
  "input":  { "name": "input",  "layout": "NCHW", "channelOrder": "RGB", "range": "0-1", "normalizedInModel": true },
  "output": { "name": "logits" },
  "opset": 17, "params": 80639,
  "windowSize": { "median": [77,255], "p10": [42,57], "p90": [102,256] },
  "metrics": { "valAccuracy": 0.981, "trainAccuracy": 0.995 },
  "trainedOn": { "frames": 118, "boxes": 2051, "groups": 3 },
  "source": "trained", "createdAt": "2026-12-03T10:20:00"
}
```

- 新模块 `core/classifier/classifier_registry.py`（WP-A 拥有）：`classifier_dir()`、`list_models() -> list[ClassifierDetail]`、`read_meta(name) -> dict | None`（缺字段/损坏 = None，不猜）、`onnx_path(name) -> Path`、`register(name, onnx, meta_json, report_json)`（原子写）、`remove(name)`。读登记时**校验** `classes` 非空、`inputSize` 在允许集合内、`.onnx` 存在。

### 2.5 引擎注册（训练任务内的分支）

为避免 `training_jobs.py` 越过 800 行，抽一个策略模块 `core/training/training_methods.py`：

```python
class MethodPlan(Protocol):
    def timeout_seconds(self, request, job) -> float: ...
    def export_dataset(self, root, dataset_dir, request) -> dict:  # 返回 images/boxes/classes/groups/split/…
    def job_payload(self, request, job, dataset_dir, job_dir) -> dict: ...
    def require_launch(self, job_path, **env) -> TrainerLaunch: ...
    def register(self, job, done_event, report) -> str:           # 返回产物名
def plan_for(method: str, merge_classes: bool) -> MethodPlan
```

`TrainRequest`（:76）新增 `method='yolo'`、`merge_classes=False`、`split_by='frame'`、`classifier: ClassifierOptions|None`、`image_sources: tuple|None`；`TrainJob`（:101）新增 `method`、`report: dict|None`；`_run` 里五处分支改为 `plan.*`；`_register_model` 保持不动（yolo 专用）。classifier 的超时 = `max(300s, epochs × boxes × 0.01s)`（现有 `epochs×images×2s` 对 classifier 偏大）。

### 2.6 推理：分类器运行时

新文件 `core/classifier/classifier_runtime.py`（WP-B 拥有）：

```python
class ClassifierModel:                       # 一个已加载的 .onnx
    meta: dict                               # 来自 <name>.json
    def classify(self, crops: list[np.ndarray]) -> list[ClassResult]   # BGR uint8 裁片 → top1/top2
def load(name: str) -> ClassifierModel       # LRU 缓存 ≤2；键 = (路径, size, mtime_ns)，文件变了自动重载
def crop_boxes(frame_bgr, boxes_xywh, pad, size, color) -> np.ndarray  # 从**整帧**裁（不受区域边界限制），外扩 pad，夹到图内，cv2.INTER_AREA 缩放，BGR→RGB，/255，NCHW
```

- 后端：`onnxruntime`（`CPUExecutionProvider`，`intra_op_num_threads=1`，避免饿死截图/触控）优先；`import` 失败则 `cv2.dnn.readNetFromONNX`。两者都放在同一个 `ClassifierModel` 里，对外一致；单测里对同一份 ONNX 断言两种后端 top1 一致、概率 `atol=1e-4`。
- `softmax`、`top1`/`top2`、`margin = p1 − p2` 在这里算；批大小上限 256；线程安全（会话对象 `run` 加锁）。
- 性能（实测，§1.7）：20 张 48×48 一批 ≈ 1.4 ms（ORT）/ 0.9 ms（`cv2.dnn`）；单帧 ≤54 个裁片按 ≈ 4 ms 预算；裁剪+缩放每个 ≈ 0.05 ms 量级。

### 2.7 扩展视觉 API（`core/extensions/newvision.py`、新 `newclassify.py`）

**入口**：`vision.detectClassify`、`vision.classify`，都走现有 `extension.call` → `Extensions.vision` → `VisionService`。实现放新文件 `core/extensions/newclassify.py`（纯函数 + 与 `newtemplates.py` 同风格），`VisionService` 只加两个薄方法。为复用，把 `detect()` 里「逐区域裁图 → 定位器 → 平移回整帧」抽成私有 `_locate(model, frame, rois, confidence, iou, imgsz, cancel)`（`detect()` 行为与返回值不变，测试保证）；把 `match_templates()` 里「`frameId` 固定显示帧」的取帧逻辑（:167-183）抽成 `_frame_for(payload)`，供 `detectClassify`/`classify` 复用（斗地主「识别当前截图」依赖它）。

#### `vision.models`（扩展，向后兼容）

```jsonc
{
  "models": [ { "id": "loc-2026….pt", "name": "…", "classes": ["目标"], "role": "locator" },
              { "id": "model-2026….pt", "name": "…", "classes": ["3","4","…"], "role": "detector" } ],
  "classifiers": [ { "id": "cls-2026…", "name": "cls-2026…", "classes": ["10","2","…"], "inputSize": [32,96], "color": "rgb" } ]
}
```

`models[].role` 来自登记（缺省 `"detector"`）；既有字段不变，既有调用方（`vision.detect`）不受影响。

#### `vision.detectClassify`

请求（严格键集合，多余键报错，风格同 `detect`）：

```jsonc
{
  "deviceId": "…",                          // 必须 = 宿主当前设备（DEVICE_BOUND）
  "locatorModel": "loc-2026….pt",           // vision.models().models[].id；任意 fixed 模型都可，类别被忽略
  "classifierModel": "cls-2026…",           // vision.models().classifiers[].id
  "regions": [ { "id": "hand", "x": 0.1, "y": 0.7, "width": 0.8, "height": 0.28 } ],   // 同 detect：1–5 个、id ∈ REGION_IDS、归一化
  "locatorConfidence": 0.25,                // 0..1，默认 0.25
  "iou": 0.5,                               // 定位器 NMS，0.1..0.9，默认 0.5（与现 detect 一致）
  "imgsz": 640,                             // ∈ {480,640,800,960,1280}，默认 640
  "minConfidence": 0.5,                     // 分类器 top1 概率下限，0..1，默认 0.5
  "minMargin": 0.1,                         // top1−top2 概率差下限，0..1，默认 0.1；0 = 关闭
  "pad": 0.05,                              // 可选，覆盖分类器元数据里的 pad，0..0.3
  "frameId": "…"                            // 可选：固定「界面当前显示的截图」（同 matchTemplates）
}
```

响应（`_payload` 的截图字段 + 结果）：

```jsonc
{
  "frameId": "…", "width": 1920, "height": 864, "imageBase64": "…",
  "detections": [
    { "label": "A", "confidence": 0.97, "regionId": "hand",
      "box": { "x": 412.0, "y": 640.5, "width": 77.0, "height": 254.0 },     // 整帧像素坐标
      "source": "locator+classifier", "locatorConfidence": 0.91, "margin": 0.93, "classIndex": 9 }
  ],
  "ambiguous": 0,                           // 被 minMargin 丢弃的框数（语义对齐 matchTemplates.ambiguous）
  "rejected": 2,                            // 被 minConfidence 丢弃的框数
  "located": 14,                            // 定位器给出的框总数
  "timings": { "locateMs": 31.2, "classifyMs": 1.6, "totalMs": 44.0 }
}
```

约定：`label` = 分类器类别字符串（斗地主即 `"3".."10","J","Q","K","A","2","小王","大王"`）；`confidence` = **分类器 top1 概率**（不乘定位器置信度，这样斗地主现有 0.5–1 的阈值语义不变）；`detections` 与 `detect` 一样 ≤2048、框夹到图内、`width/height>0`；同一区域内按 `x` 升序输出（手牌从左到右，便于 `planCardTaps`）。

算法：① `_frame_for` 取帧；② 逐区域 `_locate`；③ 所有框（整帧坐标）合并，按 `pad` 外扩后**从整帧**裁剪（可越过区域边界，保留牌角上下文）；④ `ClassifierModel.classify` 一次批量；⑤ 按 `minConfidence/minMargin` 过滤并计数；⑥ 取消检查：每个区域前后、分类前后（与 `detect` 的 `check_cancel` / watcher 线程一致）。

#### `vision.classify`

```jsonc
{ "deviceId": "…", "classifierModel": "cls-…",
  "boxes": [ { "regionId": "hand", "x": 412, "y": 640, "width": 77, "height": 254 } ],   // 整帧像素坐标，1–256 个；regionId 可选（默认 "hand"，必须 ∈ REGION_IDS）
  "minConfidence": 0.5, "minMargin": 0.1, "pad": 0.05, "frameId": "…" }
```

响应同上（无 `locatorConfidence`，`source:"classifier"`，无 `located`）。用途：对别的来源的框（模板匹配、用户手画框）做分类，也是 WP-B 单测的最小入口。

#### 权限 / 白名单 / 上限

- 权限沿用 `vision.read`；清单 schema 不变。
- 三处方法白名单（`core/extensions/manager.py:258/:272`、`rpc/extensions.py:88`）合并成 `core/extensions/vision_methods.py` 的两个常量（`VISION_METHODS`、`VISION_EXPENSIVE`），并把 `vision.detectClassify/vision.classify` 加进去（`expensive`）。
- 前端 `host-extension-sdk.ts`：`METHODS`（:13）加 `'vision.detectClassify': 'vision.read'`、`'vision.classify': 'vision.read'`；`DEVICE_BOUND`（:27）加这两项。
- 载荷 ≤1 MiB（现有 `MAX_CALL_BYTES`）；分类器/定位器名只接受 `models()` 列出的 id（不接受路径，复用 `_model()` 的校验风格）。
- 并发：`VisionService._lock` 忙 → `Vision model is busy`；每扩展 1 个昂贵调用（`_vision_busy`）——不变。

#### 性能预期

| 阶段 | 预期 | 依据 |
|---|---|---|
| 取帧 + JPEG 编码（`_payload`） | ~10–25 ms（1920×864） | 现有 `detect` 同路径，未实测 |
| 定位器（YOLO11n，区域裁图，`imgsz=640/960`） | CPU 约几十到上百 ms，GPU 20–80 ms | 参考 `recognizer.py:581` 注释「GPU 20~80ms/次」；**未对本数据实测** |
| 分类器（≤54 裁片） | ≈ 2–5 ms | 实测 20 张一批 0.9–1.4 ms |
| 对比模板匹配 | 受 `MATCH_TIMEOUT_SECONDS=4` 保护，最坏 4 s | `newtemplates.py:21` |

冷启动：首次 `detectClassify` 会拉起定位器 worker（加载 torch，数秒），Rust 壳默认 15 s 超时，见 R9。

### 2.8 工作流识别器（`YoloRecognizer`）——P2，不进首版

`core/recognizer.py:577` 用全局模型并由 `YoloManager.submit` 异步出结果（可能是上一帧的）。若在 `detect()` 里用**当前帧**裁剪旧结果的框会错位。正确做法是在 `YoloManager._run`（`yolo.py:438`）里、worker 返回后用**提交时的那份 `image.copy()`** 立即分类，把 `class` 替换成分类器标签再存入 `_result`；`spec` 新增 `classifier: {model, minConfidence, minMargin}`。因 `_result` 是多识别器共享的，需要按识别器配置缓存。涉及面大、与斗地主无关，故延后；首版「在识别设置里选 定位器+分类器」只落在斗地主扩展设置（§2.10），工作流识别器 UI 不动。

### 2.9 前端改动清单

> 界面文案遵守 `AGENTS.md`：不写解释性废话、空列表不加提示段；字段名/操作名/状态/错误提示即可。

1. **类型与 RPC**（`apps/desktop/src/lib/rpc/`）
   - `training.ts`：`TrainStartOptions` 加 `method?`、`mergeClasses?`、`splitBy?`、`classifier?`、`imageSources?`；`DatasetPreviewScope` 加 `imageSources?`、`method?`；`TrainMetrics` 加 `valLoss?/accuracy?/valAccuracy?`；`TrainProgress`/`TrainStatus` 加 `method?`、`report?: ClassifierReport`；`TrainStartResult` 加 `method`；新增 `ClassifierReport` 类型（§2.4.5）；`DatasetPreview` 加 `groups?`。
   - 新文件 `classifiers.ts`：`classifierModels()`、`classifierReport(name)`、`classifierRemove(name)`（`rpc('classifier.models')` 等，字面量必须与 `protocol.py` 一致，契约测试检查）；`index.ts` 加 `export * from './classifiers'`。
   - `recognizers.ts`：`YoloModelDetail` 加 `role?: 'locator'`。
2. **训练入口带上来源**：`lib/annotation-snapshot.ts`：新增 `trainingPayload(marks)` 返回 `{ annotationSnapshot, imageSources }`（复用 `annotationPayload`），`annotationSnapshot()` 保持旧签名；`features/device/yolo/YoloSettingsPanel.tsx:256` 与 `AiWorkspace` 的 prop 传两者；`use-workspace-data.ts` 的 `buildOptions`/`useScopePreview`/`useDatasetPreview` 把 `imageSources` 一并透传。
3. **训练方法选择**（`components/training/`）：新增 `TrainMethodForm.tsx`（分段控件：`检测` / `定位 + 分类器`；后者再出现 `定位器` / `分类器` 两个对象）。`use-workspace-data.ts` 加 `method`、`target`、`classifierOptions` state，`buildOptions()` 按方法组装（定位器 = `method:'yolo', mergeClasses:true, imgsz` 默认 960；分类器 = `method:'classifier'`）。
4. **参数表单**：`TrainParamsForm.tsx` 在分类器下隐藏 `图像尺寸`、换成 `输入尺寸`（auto/48×48/32×96…）、`颜色`（RGB/灰度）、`外扩`、`增强`；`epochs` 默认 30；`TrainBaseForm.tsx`（基座/增量）在分类器下整体隐藏；定位器下增量列表只列 `role==='locator'` 的模型，检测下只列非 locator。拆出 `ClassifierParamsForm.tsx` 避免 `TrainParamsForm`（162 行）膨胀。
5. **指标 / 图表**：`TrainingChart.tsx`（189 行）按 `method` 选系列——yolo：loss + mAP50（现状）；classifier：loss/valLoss（左轴）+ accuracy/valAccuracy（右轴）。`use-train-job.ts:56-69` 保留 `method/report` 字段（否则会被丢掉）。
6. **结果面板**：`TrainResultPanel.tsx`：classifier / locator 完成后不再提供「保存并切换」（分类器不是全局检测模型，`yolo.model.set` 不适用）；改为只显示结果与「完成」。新增 `ClassifierReportPanel.tsx`：总 accuracy、每类 accuracy 条形（`lowSupport` 灰显并显示 `support`）、混淆矩阵（15×15 热力表，行真实/列预测，对角线外非零单元高亮，悬停显示计数）、`输入尺寸 / 目标窗口 / 参数量 / 切分方式`；`warnings` 逐条显示。
7. **模型列表**：`layout/ai-workspace/tabs/ModelsTab.tsx`：YOLO 行显示 `定位器` 标记（`role`）；新增「分类器」分区（`classifierModels()`：名称、类别数、输入尺寸、valAccuracy、大小、删除，**无「设为当前」**）。`use-workspace-data.ts` 增加 `classifierRows`。`AiWorkspace.tsx:73-84` 当前模型 chip 对 `role:'locator'` 显示「定位器」。
8. **配对选择**：首版只在斗地主设置里选（§2.10）。AI 识别器（`features/device/yolo/FixedClassModelCard.tsx`）保持不变，工作流侧配对见 §2.8（P2）。
9. **测试**：随组件的 `*.test.tsx`；`TrainParamsForm`/`TrainBaseForm` 现有测试断言的文案不得破坏；新增文案断言防冗余文案回潮。

### 2.10 斗地主集成

**目标**：用「定位器 + 分类器」替换手牌 / 我 / 上家 / 下家 / 底牌五个区域的**模板匹配**识别；模板路径保留为显式开关的回退。

1. **设置**（`features/douzero-extension/sdk.ts` 的 `Settings`、`settings.ts` 的 `sanitizeSettings`——该函数对未知结构很严格，必须同步放行新字段）：

```ts
interface RecognizerSettings {
  mode: 'templates' | 'classifier';       // 缺省 'templates'：旧用户升级后行为不变
  locatorModel?: string;                   // vision.models().models[].id，role==='locator'
  classifierModel?: string;                // vision.models().classifiers[].id
  minConfidence: number;                   // 0.5–1，默认 0.6
  minMargin: number;                       // 0–0.5，默认 0.1
  imgsz?: 640 | 800 | 960 | 1280;          // 默认 960
  fallbackToTemplates: boolean;            // 默认 false
}
// Settings.recognizer?: RecognizerSettings
```

2. **调用**（`use-assistant.ts:199-374 sample()`；该文件 577 行，新逻辑抽到新文件 `use-assistant-recognition.ts`，`sample()` 里只留分支）：当 `settings.recognizer.mode==='classifier'` 且两个模型都已选 → `sdk.invoke('vision.detectClassify', { deviceId, locatorModel, classifierModel, regions, minConfidence, minMargin, imgsz, locatorConfidence: 0.25, ...(pinnedFrameId ? { frameId } : {}) })`；`regions` 的构造沿用现有（`config.regions` 过滤 `activeIds`）。**不再带 `templates`**。
3. **结果映射**：返回的 `detections[]` 与现有 `Detection {templateId?, label, confidence, box(像素), regionId}` 同形（`templateId` 缺省）。`sdk.ts` 的 `Detection` 加可选 `source?: 'locator+classifier'`、`locatorConfidence?`、`margin?`。`use-assistant.ts:280-298 detectionThreshold`：`item.source==='locator+classifier'` → 返回 `recognizer.minConfidence`（否则落到「无 templateId」分支，在多模板组阈值不同时返回 `Infinity` 会判整批无效）。`response.ambiguous`（:335-345）沿用，含义为「被 `minMargin` 丢弃的框数」，同样触发「有牌点匹配不明确」。`gameState.parseRank(label)`、`observed[regionId]`、`planCardTaps`（`autoplay-plan.ts:54`，按 `regionId==='hand'` 取框中心点击）全部不变。`ScreenshotCanvas.tsx:126` 画框兼容。
4. **回退**：默认**关**。`fallbackToTemplates:true` 且模板非空时，`detectClassify` 抛错（模型缺失/运行时不可用）才对本次采样改走 `matchTemplates`，状态栏提示「分类器不可用，已用模板」；**不做**「按置信度混合两个来源」——自动出牌下混用两套判定难以推断。模型被删/改名导致的 `Model is not an installed …` 错误按现有路径显示，不静默降级。
5. **设置界面**：新增 `RecognizerSettings.tsx`（识别方式：模板 / 定位+分类器；两个下拉读 `vision.models`；`minConfidence` 复用 `ThresholdSlider.tsx`；`minMargin`；`imgsz`；回退开关）。模板相关面板（`TemplatePanel.tsx`、`GroupMatchingSettings.tsx`）在 `mode==='classifier'` 时折叠，不删。
6. **权限**：沿用 `vision.read`，**扩展清单不变**；`extensions/douzero/build_extension.py` 无需改版本。
7. **训练侧使用顺序**（用户视角）：在模型训练里打开斗地主数据集 → 训练「定位器」（建议 `imgsz 960`、全选类别）→ 训练「分类器」→ 斗地主设置里选这一对。

---

## 3. 工作包与接口契约

四个包文件范围**互不重叠**；包与包之间只通过下面 5 份契约对接，各自可用 mock 并行开发。

### WP-A：引擎 训练器 + RPC（后端训练侧）

**范围（拥有）**：
`engine/src/gamepilot/rpc/training.py`、`rpc/classifiers.py`（新）、`protocol.py`（仅追加 3 个 `METHOD_CLASSIFIER_*`）、`rpc/session.py`（仅追加一行注册）；
`core/training/`：`training_jobs.py`（最小改动：新字段 + 调 `plan_for`）、`training_methods.py`（新）、`training_split.py`（新）、`training_classifier_dataset.py`（新）、`training_dataset.py`（仅 `_Example.group`、`export(merge_label=)`、blocker 口径）、`training_annotations_scan.py`、`training_snapshot.py`（`materialize` 加 `group`）、`training_snapshot_preview.py`、`classifier_trainer.py` / `classifier_model.py` / `classifier_augment.py` / `classifier_report.py` / `trainer_protocol.py`（均新）；
`core/yolo/yolo_models.py`、`core/yolo/yolo_component.py`（仅 `role` 白名单）；
`core/classifier/classifier_registry.py`（新，契约 C2 的写入端）；
`engine/packaging/yolo_train_entry.py`（按 `method` 分发）；
`docs/rpc.md`（`model.train.*`、`classifier.*` 段）；
`engine/tests/training/`、`engine/tests/classifier/test_registry.py`、`engine/tests/fixtures/classifier/`（含**里程碑 1 产物**：一个 15 类 32×96 的小 ONNX + 元数据 JSON，供 WP-B 使用）。

**不碰**：任何 `apps/`、`core/extensions/`、`core/yolo/yolo.py`、`yolo_infer.py`、`yolo_trainer.py`。

**里程碑**：M1 `classifier_registry` + fixture ONNX（先给 B）；M2 `imageSources`/分组切分/导出；M3 `classifier_trainer` + NDJSON + 注册；M4 `mergeClasses` + `role`；M5 文档与契约测试。

### WP-B：引擎 推理 + 扩展 API

**范围（拥有）**：
`core/classifier/classifier_runtime.py`（新）、`core/extensions/newvision.py`（抽 `_locate/_frame_for`、加 `detect_classify/classify`、`models()` 加 `role/classifiers`）、`core/extensions/newclassify.py`（新）、`core/extensions/vision_methods.py`（新）、`core/extensions/manager.py`（仅用常量替换 2 处白名单 + 分发 2 个新方法）、`rpc/extensions.py`（仅用常量替换白名单）；`docs/tool-extensions.md`；`engine/tests/extensions/`、`engine/tests/classifier/test_runtime.py`。

**不碰**：`core/training/*`、`core/yolo/*`、`protocol.py`（`vision.*` 不是注册 RPC）、`apps/`。

**依赖**：C2（读 `classifier_registry`）；M1 前用 monkeypatch 的假注册表开发。

### WP-C：前端 训练 UI

**范围（拥有）**：
`apps/desktop/src/lib/rpc/training.ts`、`lib/rpc/classifiers.ts`（新）、`lib/rpc/index.ts`（加一行 export）、`lib/rpc/recognizers.ts`（仅 `role`）、`lib/annotation-snapshot.ts`；
`apps/desktop/src/components/training/*`（`TrainParamsForm`、`TrainBaseForm`、`TrainingChart`、`TrainResultPanel`、`use-train-job`、`use-train-session`，新增 `TrainMethodForm`、`ClassifierParamsForm`、`ClassifierReportPanel`）；
`apps/desktop/src/layout/ai-workspace/*`（`use-workspace-data`、`use-scope-preview`、`use-preview-page`、`tabs/TrainingTab`、`tabs/ModelsTab`、`AiWorkspace`）；
`apps/desktop/src/features/device/yolo/YoloSettingsPanel.tsx`（仅传 `imageSources`）。
各文件的 `*.test.tsx`。

**不碰**：`features/douzero-extension/*`、`features/extensions/*`、引擎、`features/recognizers/training/*` 与 `features/ai-workspace/*`（暂存区旧副本，除非负责人决定迁移方向）。

**依赖**：C1（RPC 形状；用 `vi.mock('@/lib/rpc')` 并行）、C4。

### WP-D：斗地主集成

**范围（拥有）**：
`apps/desktop/src/features/douzero-extension/*`（`sdk.ts`、`settings.ts`、`use-assistant.ts`、新增 `use-assistant-recognition.ts`、`RecognizerSettings.tsx`、`DouzeroApp.tsx` 的挂载点、对应测试）；
`apps/desktop/src/features/extensions/host-extension-sdk.ts`（只改 `METHODS`/`DEVICE_BOUND` 两张表）及其测试；
`docs/douzero-assistant.md`。

**不碰**：引擎、训练 UI、`extensions/douzero/` 打包。

**依赖**：C3（`vision.detectClassify` 载荷/响应；用 `sdk.invoke` mock 并行）。

### 契约（各包必须遵守；变更需同时通知对端）

| 编号 | 双方 | 内容 | 落点 |
|---|---|---|---|
| **C1** | A ↔ C | `model.dataset.preview` / `model.train.start` 新参数、`start` 响应、`progress`/`status` 的 `method/metrics/history/report`、`classifier.models/report/remove` | §2.2；`docs/rpc.md`；`test_contract.py` 守字面量 |
| **C2** | A → B | 分类器登记：目录 `config_dir()/classifiers/`、`<name>.onnx/.json/.report.json`、元数据 schema（§2.4.6）、`classifier_registry` 的函数签名；ONNX I/O（输入名 `input` `[N,3|1,H,W]` float32 0–1 RGB 且含归一化；输出名 `logits [N,C]`；opset 17）。**fixture**：A 在 M1 提交 `engine/tests/fixtures/classifier/tiny-cls.{onnx,json}` | §2.4.3/2.4.6 |
| **C3** | B ↔ D | `vision.models` / `vision.detectClassify` / `vision.classify` 请求响应、`ambiguous/rejected` 语义、`label` = 点数字符串、`confidence` = 分类器 top1、框 = 整帧像素 | §2.7 |
| **C4** | A ↔ C | `imageSources` 与 `annotationSnapshot.images` 等长；`recordingId` 只用于相等比较（数据集重载会重映射，不影响同一次请求内一致性）；`splitBy` 语义；preview 的 `groups` | §2.2.1/2.3 |
| **C5** | A → C/B | `role: "locator"` 登记字段：`yolo.models.details[].role`、`vision.models().models[].role`；定位器类别固定 `["目标"]` | §2.3.3 |

---

## 4. 测试计划

### WP-A（`cd engine && uv run pytest tests/training tests/classifier -q && uv run ruff check`）

- **参数校验**：`method/mergeClasses/splitBy/classifier.*` 各非法值（含布尔冒充整数、`mergeClasses` 与 classifier 同用、classifier 带 `baseModel`、`imageSources` 长度不符）→ 中文报错；缺省参数与现有行为一致（回归现有 `test_training_split.py` 等）。
- **分组切分**（`training_split.py` 纯函数）：3 组 → 整组进 val；val 占比逼近 `valRatio`；确定性（重复运行一致）；单组 → `frame-block` 且 warning；无 `imageSources` → 每图一组 + warning；缺类时的代价排序；>12 组贪心路径。
- **导出**：`merge_label` 后 `data.yaml` 单类、重复框去重；classifier `samples.json` 的像素 rect 取整/夹边；group 字段端到端（快照 → `materialize` → `populate` → `_Example.group`）。
- **作业**：沿用 `test_training_jobs.py` 的 `_FakeProcess` 风格，喂 `progress/log/report/done` 事件，断言 `status.report`、`history` 新指标键、注册到 `classifiers` 目录、`done` 缺文件 → failed；classifier 不选组件原生训练宿主（`resolve_trainer_command`）；预检缺 `onnx` 的错误文案。
- **trainer 纯函数**：`classifier_report.py`（混淆矩阵、每类、`lowSupport`、`windowSize` 分位数）、`classifier_augment.py`（形状/dtype/无翻转：同种子下关键像素不镜像）。
- **集成（需训练 venv，标记 `slow`，默认跳过）**：在训练 venv 里用合成 3 类方块数据真的训几个 epoch + 导出 + 引擎 venv 用 ORT/`cv2.dnn` 读取并比对 argmax。
- **登记**：`role` 经 `write_meta`/`record_inspection` 往返不丢（回归「worker 上报后重写登记」）。

### WP-B（`uv run pytest tests/extensions tests/classifier -q`）

- `classifier_runtime`：fixture ONNX 的输出形状、`top1/top2/margin`、`pad`/夹边/缩放的几何（用已知图案合成裁片）、两种后端一致（`importorskip('onnxruntime')`）、模型文件变更自动重载、批 >256 拒绝。
- `vision.detectClassify`：用假 `YoloManager` 工厂（现有 `VisionService(factory=…)` 注入点）返回固定框 + 假分类器；断言 `detections` 字段、整帧坐标换算、`minConfidence/minMargin` 的 `rejected/ambiguous` 计数、按 `x` 排序、`frameId` 固定帧、未知模型 id/路径注入被拒、取消/忙/超限。
- `detect()` 抽取 `_locate` 后的回归（原有 `test_extensions` 全绿）；`vision.models` 兼容（旧字段不变）。
- 白名单常量：三处调用点使用同一常量（断言 `rpc/extensions.py` 与 `manager.py` 的集合相等）。

### WP-C（`pnpm --filter @gamepilot/desktop typecheck`、`exec vitest run <路径>`、`exec eslint <路径>`）

- `buildOptions()`：三种目标（检测 / 定位器 / 分类器）各自的 `TrainStartOptions`；`imageSources` 透传；分类器隐藏 `imgsz/基座`。
- `use-train-job`：收到带 `report` 的 `done` 事件后保留 `method/report`；`TrainingChart` 两种系列；`ClassifierReportPanel`：混淆矩阵单元计数、`lowSupport` 灰显、`accuracy:null` 不崩。
- `TrainResultPanel`：classifier/locator 无「保存并切换」。`ModelsTab`：分类器分区、locator 标记、无「设为当前」。
- 文案守卫：新增面板不出现解释性段落（沿用仓库做法，断言被删文案不回潮）。
- **未做人工界面验证前不得声称界面效果**（`AGENTS.md`）。

### WP-D

- `sanitizeSettings`：旧设置（无 `recognizer`）→ `mode:'templates'`；非法 `recognizer` 被丢弃而非整份设置作废。
- `use-assistant`：`mode:'classifier'` 时只调用 `vision.detectClassify`（不带 `templates`、不调 `matchTemplates`）；`frameId` 固定帧透传；`detectionThreshold` 对新来源返回 `minConfidence`；`ambiguous>0` 仍触发暂停；`fallbackToTemplates` 仅在抛错时回退。`host-extension-sdk` 的 `METHODS/DEVICE_BOUND` 新条目：无 `vision.read` 权限拒绝、`deviceId` 不一致拒绝。
- `planCardTaps` 用分类器风格检测（竖条框、从左到右）回归。

### 端到端验收（需人工，在用户的「斗地主」数据集上）

1. 训练定位器（`imgsz 960`，合并 15 类）→ 在 3 段录像的留出帧上人工核对**召回/漏框**（目标：手牌条漏检≈0；待实测，不预设数字）。
2. 训练分类器（`auto` → 32×96）→ 读 `report`：留出录像 accuracy、每类、混淆矩阵；重点看 `3/4/6/7/小王/大王`（样本少/验证缺类）。
3. 斗地主里切到「定位 + 分类器」，对同一帧比较模板匹配与新方案的识别结果；`detectClassify` 的 `timings` 与端到端耗时。
4. 自动出牌走查：`planCardTaps` 用新检测点击是否点中（只在测试牌局，且需用户在场确认）。

---

## 5. 风险与待决

| 编号 | 风险 / 问题 | 建议 |
|---|---|---|
| R1 | **训练 venv 缺 `onnx`**（已证实）。打包版用户的 trainer venv 本就是手动建的（`docs/rpc.md:1621-1629`） | 预检 + 文案；在 `docs/rpc.md` 的训练宿主段补「分类器需要 `onnx`（可选 `onnxruntime`）」；是否把 trainer venv 的创建脚本化，待产品决定 |
| R2 | 只有 3 个来源录像：留出集小、缺类，指标噪声大 | 报告给 `support/lowSupport`；P2 实现 leave-one-group-out（`splitBy:'group'` + `kfold`），把各折混淆矩阵合并；建议至少再录 3–5 局 |
| R3 | 用留出集不挑 epoch 虽无偏，但小数据末轮可能略欠拟合 | 余弦退火 + 默认 30 epochs；如需要再加「固定训练集 EMA」，不用验证集选模 |
| R4 | 定位器的「未选类别=负样本」问题 | 定位器模式默认全选类别；子集时界面提示；引擎 warning |
| R5 | 竖条纵横比（宽高比 0.31）：输入尺寸 `auto` 选 32×96，字形在条上端 | 先看报告；必要时加「只取框上 N%」这类预处理——**这是斗地主专用逻辑，不进通用训练**，若需要放 D 的设置里作为 `cropTop` |
| R6 | 定位器框偏差 / 漏检 / 误检直接决定上限；分类器对误检框无「背景」类，只能靠 `minConfidence/minMargin` 拒绝 | 首版靠阈值；P2 加可选 `背景` 负类（从画面中与任何 GT 框 IoU<0.1 的区域采样）|
| R7 | GAP 头对位置不敏感（6/9 等） | 首版按实测规格；如混淆矩阵显示对称混淆，换展平头并重测 |
| R8 | `YoloManager` 池每个模型一个 torch 进程（~1 GB），池上限 2 | `detectClassify` 只占定位器一个槽；分类器不占进程。保持 `OrderedDict` 池 ≤2 |
| R9 | `extension.call` 走 Rust 默认 15 s（`engine.rs:417`），定位器冷启动可能超时（`vision.detect` 现状同样） | 建议斗地主设置页在选好模型后做一次预热调用；或在 `engine.rs` 超时表给 `extension.call` 放宽（只是超时配置，不是业务逻辑），需壳负责人确认 |
| R10 | 工作区在迁移：`components/training` + `layout/ai-workspace`（未跟踪）与 `features/recognizers/training` + `features/ai-workspace`（暂存区）并存；引擎里还留着 `core/training_jobs.py`、`core/training_dataset.py`、`core/yolo_trainer.py` 与 `tests/test_training_jobs.py` 等旧副本（`rpc/training.py` 实际引用的是 `core/training/*`） | 各包只改本文列的路径；动手前先确认哪棵是权威；不要顺手清理 |
| R11 | 斗地主设置里按名字引用模型，模型被删后调用失败 | 已按现有错误路径显示；设置界面标记「模型不存在」 |
| R12 | 训练是单任务锁：定位器与分类器要**先后**训练两次 | 首版接受；`定位 + 分类器` 的「接着训练分类器」快捷入口列 P2 |
| R13 | 本次调研**未跑完整训练**：我只验证了导出与推理（随机权重的同结构模型），精度、训练耗时、定位器指标都是待实测 | 所有数字（精度/召回/YOLO 耗时）一律视为验收目标而非承诺 |
| Q1 | 是否把 `onnxruntime` 提为引擎基础依赖？ | 建议暂不：`cv2.dnn` 兜底已够；打包时 sidecar 本来就带（`ocr` extra）。若要保证 ORT，就把它从 `ocr` extra 提到基础依赖（+~15 MB） |
| Q2 | 工作流识别器（`YoloRecognizer`）要不要也支持「定位+分类器」？ | 本版不做（§2.8）；等斗地主验证有效后再立项 |
| Q3 | 分类器是否需要增量训练 / 跨数据集复用？ | 首版不做（`baseModel` 报错）；`config_dir()/classifiers` 的格式已带 `arch/schemaVersion` 以便以后加 |

---

## 附录 A：本次实验记录（均为只读/临时目录，已清理，未改仓库）

1. 训练 venv 探测：`torch 2.14.1+cpu`、`cuda False`；`onnx/onnxscript/onnxruntime` 均 `find_spec == None`。
2. 8.06 万参数 CNN（`[Conv-BN-ReLU-MaxPool]×4` 通道 16/32/64/96 + GAP + Dropout + Linear(96→15)），输入 `[1,3,48,48]`：
   - 未装 `onnx`：`dynamo=False` → `OnnxExporterError: Module onnx is not installed!`；默认 → `ModuleNotFoundError: onnxscript`。
   - 把 `onnx` 装到临时 `--target` 目录并加入 `PYTHONPATH` 后：`dynamo=False, opset_version=17, dynamic_axes` 导出成功，324 355 B（未改动训练 venv）。
3. 引擎 venv（`onnxruntime 1.31.0`）：输入 `('input', ['batch',3,48,48])`、输出 `('logits', ['batch',15])`；批 20 平均 1.37 ms。`cv2 5.0.0` 的 `cv2.dnn.readNetFromONNX` 同一文件输出 `(20,15)`，批 20 平均 0.90 ms。
4. 斗地主数据集统计见 §1.6（脚本只读 `dataset.json`）。
