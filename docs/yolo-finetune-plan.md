# YOLO 模型微调训练能力 · 推荐方案（定稿）

> 状态：推荐方案（未实现）。目标：在 GamePilot 内完成「一键训练 → 自动注册 → 切换/回滚」AI 识别器权重，
> 与现有「可选下载 AI 组件（zip、独立 worker、内含 torch）」架构一致；**主安装包不增重**。
>
> 已定决策（本文按此收敛，不再列选项）：
> 1. **许可证**：整体开源；组件 zip 内单独声明 **AGPL-3.0**（含 LICENSE 与构建脚本/源码获取说明），
>    主工程继续保持 MIT；组件以**独立子进程 + 可选下载**方式使用，不把 ultralytics 编译进主程序。
> 2. **CPU 训练**：支持（默认基座 `yolo11n`，`workers=0`）；有 CUDA 时自动加速。
> 3. **模型粒度**：M1 = **工作区级多类模型**；M2 = 识别器可覆盖（`model` 字段）。
> 4. **组件形态**：复用现有 AI 组件，增加 `--train` 子命令（零额外下载）；冻结态验证失败才退独立 trainer zip。
> 5. **ONNX / 外部标注导入**：M3，不进 M1。

---

## 1. 现状（已核对代码）

- 模型随 **AI 组件 zip** 分发：onedir（worker exe + torch + `models/`），装在用户数据目录；
  `current.json` 指当前版本，`manifest.json` 记 `variant`（cpu/cuda）/torch 版本；`models/*.pt` 是权重，`model.json` 记默认模型。
  （`engine/src/gamepilot/core/yolo_component.py`、`engine/packaging/README.md`、`engine/packaging/build_yolo_component.py`）
- 当前默认权重 `yoloe-11s-seg.pt`，靠**视觉提示/文本提示**零训练工作（`core/yolo_infer.py`：`YOLOEVPSegPredictor`、`get_text_pe`、`set_classes`）。
- 模型切换 = `yolo.model.set` → 重启 worker（3~10s）；`yolo.models` 列权重；`yolo.model.add` 可导入 `.pt`/内含 `.pt` 的 zip（`docs/rpc.md:434-441`）。
- AI 识别器示例 = 冻结帧 + 归一化框，参考图存工作区 `templates/<label>_aiN.png`（`sessions/yolo.py`）→ **可直接转训练集**。
- 多个 AI 识别器共用一个 worker，引擎把「最近活跃识别器」的示例提交给它（`CONFIG_TTL_S=120s`）；识别器 spec 目前无 `model` 字段。

**结论**：训练不需要新运行时，缺的是「数据集 → 训练子进程 → 产物注册 → 切换 UI」。

---

## 2. 产品形态（用户旅程）

识别器有「AI 模式」二选一：

- **视觉提示（免训练，默认）**：录示例即可用（现状）。
- **训练模型 vN**：从当前工作区标注训练出的权重，固定类别、更快更准。

三条主旅程：
1. **首次训练**：识别器详情「模型与环境」→ `训练模型…` → 向导 4 步 → `保存并切换`。
2. **日常切换**：模型库/识别器详情切换 `视觉提示 ⇄ v2`（确认会重启 worker；失败回滚）。
3. **回滚/清理**：模型库 `设为默认`/`删除`/`导出`；训练失败重试。

---

## 3. 权重与训练参数（推荐值）

| 用途 | 权重 | 说明 |
|---|---|---|
| 默认、免训练 | `yoloe-11s-seg.pt`（现状） | 不动；视觉提示零样本 |
| **训练基座（默认）** | **`yolo11n.pt`**（2.6M / ~5MB） | 数据少更稳；CPU 可训（60 图×20 epoch ≈ 10~25 min，CUDA ≈ 1~3 min，估算值需实测校准） |
| 训练基座（可选） | `yolo11s.pt`（9.4M / ~19MB） | 每类 >100 张或 GPU 机器；CPU 训约 2~4 倍时长 |
| M3 评估 | YOLOE 微调 / `yolo11m` | 不进 M1 |
| ONNX | M3 | 组件已含 torch，M1 不需要 |

- 任务类型：**检测**（只取框点击），不做 seg。
- 默认超参：`epochs=30`（`patience=10` 早停）、`imgsz=640`、`batch=8`（CPU 自动 4）、`device=auto`、`workers=0`、`cache=False`、`plots=False`（曲线由引擎读 `results.csv`）。
- 数据门槛：**每类 ≥20 张、总量 ≥50**；推荐每类 50~200。每类 <10 张时 UI 只允许视觉提示。
- 基座权重随组件放在 `models/base/yolo11n.pt`（构建脚本加入，~5MB），训练时从组件目录解析，**不联网下载**。

### 许可证落地（按已定策略）

- 组件 zip 内加 `LICENSE-AGPL-3.0` + `THIRD_PARTY.md`（ultralytics/torch 版本与源码地址）；仓库 README/docs 说明「AI 组件为可选下载的独立程序，采用 AGPL-3.0；主工程 MIT」。
- 主工程不 import/链接 ultralytics；引擎只 `subprocess` 调用组件 exe → 进程边界清晰。

---

## 4. 数据管线

### 4.1 数据来源（M1）

- 当前工作区所有 AI 识别器的示例：`templates/<label>_aiN.png` + 归一化框（`examples[].rect`）。
- 数据集布局（组件工作目录，训练后清理）：

```
<component-root>/datasets/<job-id>/
  images/{train,val}/*.png
  labels/{train,val}/*.txt        # YOLO: cls cx cy w h（对 640 归一化的原图尺寸）
  data.yaml                       # names: [label…]
  meta.json                       # 类别、样本数、split、来源、负样本数
```

- 划分：每类按 8/2 分层切分；每类至少 1 张 val；样本太少时 val 允许复用 train，但结果页标注「指标仅供参考」。

### 4.2 负样本与伪标签

- **M2**：从帧缓冲/录制采样「无目标帧」生成空 label，UI 一键 `自动补 16 张负样本`（需连接设备）。
- **M2**：伪标签——用当前视觉提示模型自动框未标注帧，用户在弹窗确认/修正，把样本从几十拉到几百。
- 质量规则：同类示例若来自几乎相同画面（图像哈希相似）→ UI 提示「请换界面状态再录」；每类框数/图片数都要显示。

---

## 5. 前端设计（交互 + 文件落点）

### 5.1 入口

| 位置 | 改动 |
|---|---|
| `features/device/YoloSettingsPanel.tsx`「模型与环境」 | 模型下拉 → `ModelPicker`（显示名称 + mAP chip）；新增 `训练模型…` 按钮；组件未装/旧组件时按钮置灰并给原因 |
| `features/device/yolo-dialog/use-yolo-model.ts` + `YoloRecognizerDialog` 顶部 | 「识别方式：视觉提示 / 已训练模型」分段；`训练…` 入口 |
| `features/recognizers/` 识别器行（RecognizerPane） | 模式 chip：`视觉提示` / `v3 · mAP50 .92`（hover 显示基座/类别/时间） |
| 新增 `features/recognizers/training/ModelLibraryDialog.tsx` | 模型列表 + 设为默认/导出/删除/看日志 |

### 5.2 训练向导（4 步，宽 ~720，可关闭后台继续）

```
┌ 训练 AI 模型 ───────────────────────────────────────────── ✕ ┐
│ ① 数据集        ② 参数        ③ 训练中        ④ 结果          │
├──────────────────────────────────────────────────────────────┤
│ 类别（当前工作区 AI 识别器）                                  │
│  ☑ 精英怪    18 张  ⚠ 差 2 张（≥20 才能训练）   [补负样本]     │
│  ☑ 宝箱      34 张  ✓                            [自动 16 张]  │
│  ☐ 血条       6 张  （不足，仅可用视觉提示）                   │
│  合计 2 类 · 52 框 · 负样本 16                                │
│                                              [取消] [下一步]  │
└──────────────────────────────────────────────────────────────┘
```

- **Step1 数据集**：数据来自 `model.dataset.preview`；不足即禁用下一步并说明缺几张；负样本按钮需设备在线。
- **Step2 参数**：基座（11n 推荐 / 11s）、epochs、imgsz（480/640/960/1280）、batch（auto）、device（auto / CPU；无 CUDA 显示「慢 5~10 倍」）、模型名（默认 `<工作区>-vN`）；右侧**如实标注为估算**的时长与磁盘占用；高级折叠（学习率/增强 M2）。
- **Step3 训练中**：epoch 进度 + 实时 loss/mAP + 日志尾部（可展开）+ 设备/显存徽标 + `取消`；关弹窗则顶部「训练中」chip（复用运行态样式）+ 完成 toast。
- **Step4 结果**：指标卡（mAP50、mAP50-95、P、R、大小、耗时）+ 逐类表；可选 `A/B 对比`（最近 8 帧，新旧模型命中/误检/耗时）；主按钮 `保存并切换` / `仅保存` / `丢弃`。
- 失败态：错误卡（阶段 + 原因 + 日志）→ `重试` / `导出日志`；临时目录自动清理。

### 5.3 切换 / 回滚 / 互斥

- 切换前确认：「会重启 AI 推理进程（3~10s），正在运行的工作流建议先停止」；切换失败**自动回滚**到上一模型并报原因。
- 训练中禁止切换模型/修改当前识别器示例；运行中禁止开始训练（可「停止并训练」）。
- 组件未装 → 复用现有安装流程；旧组件无 `train` 能力 → 「请更换组件」；无示例 → 跳示例区；磁盘不足 → 明确提示。

### 5.4 前端文件清单

```
features/recognizers/training/
  TrainModelDialog.tsx          # 壳 + step 路由
  steps/DatasetStep.tsx
  steps/ParamsStep.tsx
  steps/RunStep.tsx
  steps/ResultStep.tsx
  ModelLibraryDialog.tsx
  ModelPicker.tsx
  use-train-job.ts              # 订阅 store + 本地 UI 状态
  index.ts
stores/train.store.ts           # { dialogOpen, step, jobId, state, progress, metrics, logs, error }
lib/rpc/training.ts             # 下列 RPC 的类型化封装（接入 lib/rpc/index.ts barrel）
```

---

## 6. 引擎设计（进程 / 状态 / 文件）

### 6.1 模块落点

```
engine/src/gamepilot/core/
  yolo_trainer.py        # 训练子进程管理：spawn/进度解析/取消/超时/清理（复用 worker_process）
  training_dataset.py    # examples → YOLO 数据集（复制图、写 label/data.yaml/meta、split、校验门槛）
engine/src/gamepilot/sessions/training.py   # TrainingService：任务状态机 + 单任务锁 + 进度广播
engine/src/gamepilot/rpc/training.py        # RPC handler（model.* 域）
engine/packaging/build_yolo_component.py    # manifest.capabilities += ["train"]；打包 models/base/yolo11n.pt
engine/packaging/（组件入口模板）            # argv 分派：--train → yolo_trainer.main()，否则 yolo_worker.main()
```

### 6.2 训练任务状态机

`preparing → dataset → training → validating → saving → done`，任一阶段可 `cancelled` / `failed`；同一时间只允许一个 job（`TrainingService` 加锁）。

- 训练子进程：`spawn_worker(argv=[exe, "--train", "--job", job.json])`；stdout NDJSON：
  `{"type":"progress","epoch":n,"metrics":{…}}` / `{"type":"log","line":"…"}` / `{"type":"done","model":"…"}` / `{"type":"error","message":"…"}`。
- 取消 = terminate + wait 2s + kill；超时（按 epochs×数据量估算 ×3，最小 10 min）。
- App 退出 = 训练终止（M1 不持久化，UI 明示）。
- 训练期间推理 worker 可继续（GPU 争用提示「训练中，检测可能变慢」）。

### 6.3 产物与注册

- 训练输出 `best.pt` → 复制为 `models/<name>.pt`，并写 `models/<name>.json`：
  `{name, base, classes, metrics, epochs, datasetHash, device, createdAt, engineVersion, componentVersion}`。
- `model.list` = 扫描 `models/*.pt` + 读同名 `.json`（缺失元数据 → 显示「外部导入」）。
- 默认模型仍写 `model.json`；`model.select` 成功后重启 worker，失败保留旧值（回滚）。
- 模型名白名单 `^[a-zA-Z0-9._-]+$`；删除默认模型拒绝；导出复用 `yolo.model.add` 反方向（zip 打包 `.pt` + `.json`）。

---

## 7. RPC 契约（新增；旧 `yolo.model.*` 保留）

| 方法 | 参数 | 返回 / 事件 |
|---|---|---|
| `model.list` | — | `{ dir, default, models: ModelInfo[] }`；`ModelInfo = {name, base, classes, metrics:{mAP50,mAP50_95,precision,recall}, sizeMb, createdAt, device, isDefault, source:"trained"\|"imported"}` |
| `model.dataset.preview` | `{ deviceId? }` | `{ classes:[{label, images, boxes, missing}], totalImages, totalBoxes, negatives, ready, blockers:[string] }` |
| `model.train.start` | `{ classes?, base, epochs, imgsz, batch, device, name, negatives? }` | `{ jobId }`（立即返回；进度走通知） |
| `model.train.status` | `{ jobId }` | `{ state, epoch, epochs, metrics, eta, error }` |
| `model.train.cancel` | `{ jobId }` | `{ cancelled }` |
| `model.select` | `{ name }` | 同现有 `yolo.model.set`（别名保留旧名） |
| `model.remove` | `{ name }` | `{ removed }` |
| 通知 `model.train.progress` | — | `{ jobId, state, epoch, epochs, progress, metrics?, device, eta?, logTail?: string[], message? }`（logTail 节流 500ms，最多 20 行） |

契约同步（既有规矩）：`protocol.py` 加 `METHOD_MODEL_*` / `NOTIFY_MODEL_TRAIN_PROGRESS`；`docs/rpc.md` 补表；`engine/tests/test_contract.py` 自动守方法集合；前端 `lib/engine-methods.ts` 登记 `model.*`（旧引擎 → 界面按「不支持训练」降级）。

---

## 8. 里程碑（顺序即开工顺序）

### M1（8~10 人日，约 1.5~2 周）

| 步骤 | 内容 | 预估 | 验收 |
|---|---|---|---|
| **M1.0 Spike** | 组件构建加 `--train`；冻结态用 20~30 张图跑通 `yolo11n` 训练并产出 best.pt | 1~2 天 | 冻结 exe 能训练、能读到 epoch/指标；记录 CPU/CUDA 实测时长与显存；确认 `workers=0/plots=False` 可行 |
| M1.1 引擎 | `training_dataset.py` + `yolo_trainer.py` + `sessions/training.py` + `rpc/training.py` + protocol；单任务锁/取消/超时/清理 | 3~4 天 | 引擎测试全绿（mock 子进程覆盖 progress/cancel/error/超时/临时目录清理）；dataset 单测覆盖 YOLO label 与 split |
| M1.2 前端 | `lib/rpc/training.ts` + `stores/train.store.ts` + 向导 Step1/2/3 + 进度/结果 | 3 天 | 向导可走通（mock 通知）；样本不足禁用；CPU 提示；失败态可重试 |
| M1.3 收尾 | 模型库 + `model.select` 切换/回滚 + 识别器 chip + 契约文档 + 手测 | 2~3 天 | 训练→保存→切换后识别器实时分数来自新模型；切换失败回滚；`pnpm check` + cargo 全绿 |

### M2（5~6 人日）

- 负样本自动采集 + 伪标签确认流；A/B 对比；逐类指标；识别器 `model` 字段（`"visual"`/模型名）与回退；训练中/运行中互斥完善。

### M3（按需）

- ONNX 导出与推理路径；YOLOE 微调评估；训练队列/断点；数据集导出（Roboflow/YOLO 目录）与外部标注导入。

---

## 9. 测试计划

- 引擎：`test_training_dataset.py`（label 生成/归一化/split/每类门槛/相似图警告）、`test_yolo_train_job.py`（mock 子进程：进度解析、取消、超时、失败清理、单任务锁）、`test_training_rpc.py`（参数校验、模型名白名单、默认模型不可删）、契约测试自动覆盖新方法。
- 前端：`TrainModelDialog.test.tsx`（每一步的 gate：样本不足/无 CUDA/组件不支持/运行中）、`ModelLibraryDialog.test.tsx`（设为默认/删除确认/回滚提示）、`use-train-job`（通知节流/关闭重开恢复状态）。
- 手测：真机（本机 Windows）训练 `yolo11n` + 切换后跑一条工作流，确认分数与耗时；CUDA 机器上重复一次。

---

## 10. 风险与兜底

| 风险 | 兜底 |
|---|---|
| PyInstaller 冻结态跑 ultralytics 训练不兼容（子进程/数据加载/matplotlib） | M1.0 第一天验证；失败则拆独立 `gamepilot-yolo-train` zip（+1~3GB，隔离） |
| 用户样本太少 → 模型没用 | 硬门槛（每类 ≥20）+ 负样本/伪标签（M2）+ 结果页指标与 A/B 如实呈现 |
| 训练时 GPU 被推理占用 | 提示「训练中检测变慢」；M2 可加「暂停推理」勾选 |
| 模型文件膨胀 | 模型库显示大小 + 删除 + 导出；默认每类单模型，不自动多版本堆积 |
| 误切模型导致工作流跑错 | 确认框 + 运行中禁止切换 + 失败回滚 + 识别器 chip 常显当前模型 |
| AGPL 合规 | 组件单独声明 + 源码可获取 + 进程隔离；主工程不链接 ultralytics |

---

## 11. 明确不做

- ❌ 在 UI 里跑任意训练脚本/上传任意权重执行（只接受固定 trainer 参数与固定格式权重）。
- ❌ 训练运行时塞进主安装包（违背「主包轻量」）。
- ❌ 训练与推理同进程（训练会卡推理、崩溃带崩 worker）。
- ❌ 自动用未勾选类别训练；不做静默跳过数据不足。
- ❌ M1 不做 ONNX / 队列 / 断点 / 自动重训。

---

## 12. 一句话交付标准（M1）

> 用户装好 AI 组件后，在识别器详情点「训练模型…」，勾 2 个类别、按推荐参数训练，看到 epoch 进度与 mAP；
> 训练完点「保存并切换」，识别器立刻用新权重出分；切回「视觉提示」或旧模型一键来回，失败自动回滚；
> 全程不需要命令行、不需要装 Python、不额外下载第二个运行时。

---

## 13. 针对现有数据的实测与落地路径（2026-10-27 扫描 `C:\Users\happyelements\Desktop\TEST`）

### 13.1 实测数据

| 项 | 数字 |
|---|---|
| 工作流 | 14 个（`workflow.json`） |
| YOLO 识别器 | **6 个**（类别：战斗、结算画面、雾宁、兵勇、挑战、`ai_3`） |
| YOLO 示例（带框） | **24 个**：战斗 8、结算画面 6、雾宁 5、兵勇 2、`ai_3` 2、挑战 1 |
| 模板识别器 | **58 个**，覆盖 **47 个不同 label**；58 个都带 ROI |
| 模板裁剪图 | 59 张；`templates/` 下另有 AI 帧 PNG **112 张** |
| 历史残留 AI 帧 | **88 张未被 graph 引用**（文件名带类别前缀，但无框；多数是 `ai_N` 自动名，少量语义名如 `小鸡` 7 张） |
| 数据脏点 | ① 识别器 `战斗` 的示例里混有 `label: "ai_1"`；② `ai_3` 是未改名识别器；③ 模板 label 有 `region_1..25` 等未命名项；④ `挑战` 同时出现在 YOLO 与模板两套里 |

**结论**：现有 YOLO 标注只有 24 个框、6 类（每类 1~8，最大 8），**远低于微调门槛（每类 ≥20，建议 50+）**；模板不能直接当检测标注（只有裁剪图 + ROI，不是整帧紧框），但可以当「自动标注器 / 验证集 / 负样本来源」。

### 13.2 两种数据怎么用

| 数据 | 能直接训练？ | 正确用法 |
|---|---|---|
| YOLO 示例（24 个，带整帧+紧框） | 能，但太少 | **种子集**：人工确认 + 用它训练第一版；之后持续采集扩充 |
| 模板（58 个，带 ROI） | 不能 | **伪标注器**：对帧跑模板匹配，命中框作为弱标注；未命中帧作负样本；也可当验证集 |
| 88 张历史 AI 帧 | 不能（无框） | **半自动恢复**：用当前 YOLOE 跑一遍，高置信框 → 人工确认 → 进数据集 |
| 运行中的画面 | 不能（无标注） | **自动采集**：YOLOE 分数 ≥0.9 连稳 2 帧 → 存整帧 + 框 + label（最有效的扩样方式） |

### 13.3 推荐落地顺序（针对这份数据）

1. **M0 数据工厂（1~2 天，先于训练 UI）**
   - 数据体检报表：每类图片/框数、缺口、脏 label 列表（见 13.1）；
   - 自动采集器（运行态开关）：高置信命中存帧+框，按帧哈希/时间间隔去重，每类目标 100 张；
   - 历史帧恢复 + 模板伪标注：缩略图网格人工确认（接受/拒绝/改框）；
   - 导出 YOLO 数据集 + `data.yaml` + 统计（可直接给外部训练，或给组件 `--train`）。
2. **M1 先训一版验证**：`yolo11n`、6 类、640、30 epoch；在 20% 验证集看 mAP50。
   - 每类 ≥20 再进 UI 产品化；不足就先让采集器跑几天。
3. **M1 产品化**：模型库 + 切换（**一次训全部 6 类**，避免「模型未覆盖某识别器」）；覆盖矩阵与告警；
   `yolo_infer.Detector` 增加「标准 YOLO 检测模型」分支（按模型 `names` 直接出类，跳过提示向量）。
4. **M2**：伪标签全自动、负样本自动补、A/B、识别器级 `model`。
5. **模板不并入本次训练**：58 个模板多是界面文字/按钮（47 个 label 里大量 `region_*`），和 6 个游戏目标语义不同；
   它们继续走模板匹配。若以后想把某个模板识别器换成 AI 检测，做「模板 → AI 识别器迁移」（用模板自动生成初始标注）。

### 13.4 权重结论（按这份数据）

- 起步 **`yolo11n.pt`**（6 类、每类 20~100 张足够；CPU 也能训）。
- 数据到每类 150+ 或换 GPU 机器再上 `yolo11s.pt`。
- **不做 YOLOE-11s-seg 微调**：你是用它做零样本提示，不是训练基座；标准检测模型更快更稳，且切换语义清晰（固定类别）。
- 切换后：6 个 YOLO 识别器全部走新模型；模板/OCR 识别器不受影响。

### 13.5 一句话

> 现在这 24 个标注不够训一个可用的模型；但**不用手工再标 1000 张**——先把「自动采集器（YOLOE 高置信自标注）+ 88 张历史帧恢复 + 模板伪标注」做出来，跑几十屏就能到每类 50~100 张，然后训 `yolo11n` 一版验证，再决定是否产品化。

---

## 14. v3 交互重设计（2026-10-27 用户反馈后）

### 14.1 承认的设计错误

之前把「视觉提示（零样本）」和「固定类别检测模型」当成同一个「模型」的概念，用一个全局「切换模型」下拉同时控制两者，
并让所有识别器共用一套面板。结果是：

- 两种识别方式的交互被硬合并（示例标注 vs 类别选择），用户不知道当前该做什么；
- 训练范围不可选：全工作区的数据（含自动化和调试数据）都被拿去训练，无法只训某些类别/来源；
- 无法增量训练：不能「基于旧模型 + 新数据」继续训。

### 14.2 正确的对象模型

**两个独立对象，不是同一个「模型」的两种状态：**

| 对象 | 本质 | 交互 | 生命周期 |
|---|---|---|---|
| **视觉提示识别器** | 识别器自带示例框/文字，运行时生成提示向量（YOLOE） | 在画面上逐帧画框 → 即时生效；**零训练** | 随识别器保存；改示例即改行为 |
| **训练模型识别器** | 引用一个训练出的检测权重，类别固定在权重里 | 从模型类别里**选一个类别**作为识别目标；**不需要标注** | 需要训练；换目标=重新训练或换模型 |

因此：
- **模式属于识别器**（`recognizer.mode: "visual" | "model"`），不是全局开关；
- 模型选择/训练只对 `mode:"model"` 的识别器有意义；
- 视觉提示识别器不需要也不应该看到「模型库/训练」入口。

### 14.3 标注工作台（用户场景：录一段 → 逐帧标注 → 后面自动标注）

目标流程：
1. 录制/加载一段帧序列（已有回放时间轴）；
2. **逐帧标注**：在任意帧画框即生成该帧的标注（标记属于「帧 + 框 + 类别」，不是只存一张图）；
3. **半自动标注**：对后续帧运行「当前视觉提示识别器 / 训练模型」生成候选框，
   - 候选框标注置信度，逐帧/整段 `接受` / `拒绝` / `修改后接受`；
   - 支持「自动标记后续全部帧」与「只在空闲帧自动补」；
4. 确认后的标注进入数据集（按帧去重、一张图多框），可保存为命名数据集。

存储模型（新）：`annotation.json`（每帧一条：`frameIndex, imagePath, boxes[{label, rect, source: manual|auto, score?}]`），
与现有 `workflow.json` 清单的 recognizer.examples 兼容导出（训练时统一汇总）。

### 14.4 数据集与训练范围（v3.1 本次）

- 训练时显式选择：
  - **数据来源**：工作流（workflow）勾选——调试/自动化数据可以只勾需要的；
  - **训练类别**：类别勾选——只训选中的类；
  - **基座**：`yolo11n` / `yolo11s`（预训练）或**已有训练模型**（增量训练，元数据记录 `parentModel`）。
- 前端实时显示「本次训练：N 工作流 · M 类别 · K 图 · B 框」，与请求参数同源；
- 数据集预览/缩略图随选择过滤。

### 14.5 增量/持续训练

- 「基于已有模型继续训练」= 以 `<models>/<base>.pt` 为初始权重，用新选择的数据继续训练；
  - 旧类别保留在 data.yaml 中即可继续识别；新增类别时把新类别一起勾上；
  - 元数据记录 `parent`，模型列表可展示版本链（v1 → v2）；
- 不做「全自动重训」；训练永远由用户显式触发并向用户展示范围。

### 14.6 分期

- **v3.1（本次）**：训练范围选择（来源/类别）+ 增量训练基座 + 引擎过滤与元数据（`model.train.start` 扩展）。
- **v3.2**：识别器 `mode` 字段拆分（视觉提示 vs 模型引用，per-recognizer 生效）+ 标注工作台（逐帧标注/半自动标注）。
- **v3.3**：命名数据集管理（保存/复用/导出）与「数据集 → 模型 → 识别器」血缘展示。

---

## 15. v4：AI 工作台（参考 X-AnyLabeling Pro 布局）

### 15.1 参考骨架

用户提供参考产品（X-AnyLabeling Pro）的四屏：Labeling（画布 + 类别/属性/审核）、Dataset Manager（数据源 + 统计 + 样本）、
Training Center（任务/配置/进度曲线/日志）、Evaluation Hub（指标卡 + 混淆矩阵 + 验证集画廊 + 曲线/日志）。

### 15.2 映射到 GamePilot

| 参考 | GamePilot 对应 | 现有能力 |
|---|---|---|
| 左导航 | AI 工作台左侧：数据集 / 训练 / 评估 / 模型 | 新增外壳 |
| Dataset Manager | 数据集 Tab：来源/类别勾选 + 样本画廊（框叠加）+ 问题折叠 + 「用所选范围去训练」 | preview/sources/classes/samples + TrainScopeForm/DatasetSamples |
| Training Center | 训练 Tab：左配置（范围/基座/参数）右「进度 + 实时曲线 + 日志 + 结果」 | training_jobs + TrainingChart/TrainProgress/TrainResultPanel |
| Evaluation Hub | 评估 Tab：指标卡 + 类别表 + 验证集画廊（混淆矩阵后续） | model details metrics + preview samples |
| Datasets/模型管理 | 模型 Tab：视觉提示 + 训练模型列表（当前/删除/训练新模型、parent 链） | yolo.models details + model.remove |

### 15.3 交互原则

- 训练/评估是**仪表盘式**：配置在左、结果/曲线/日志在右，不做多级弹窗；
- 日志从 `model.train.progress` 事件在前端累积（时间戳 + 状态 + epoch + message），不新增引擎接口；
- 评估 v1 只展示训练元数据与验证集样本；混淆矩阵、逐类评估、导出报告放 v4.1；
- 标注工作台（Labeling）仍沿用现有 AI 识别器的标注画布；v4.1 再把它升级为「帧列表 + 审核状态（To Do/Approved/Rejected）+ 半自动标注」。

### 15.4 分期

- v4.0（本次）：AI 工作台外壳 + 数据集/训练/评估/模型四个 Tab，复用现有组件与 RPC。
- v4.1：Labeling 工作台（帧列表、审核状态、自动标注候选框）、混淆矩阵/评估报告、数据集版本化。
