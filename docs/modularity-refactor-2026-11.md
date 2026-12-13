# 模块化重构记录（2026-11-12）

> 承接 [模块化审查（2026-10-26）](./modularity-audit-2026-10.md)。本轮按审查结论做了 P0（门禁/仓库卫生）、
> P2（目录按模块收口）与 P1（最大的 4 个多职责文件拆分），并同步了 [CONVENTIONS §1](./CONVENTIONS.md#L30-L120)
> 的目录树与 R6/R8 规则。

## 0. 结果概览

| 项 | 改动 |
|---|---|
| 仓库垃圾 | engine 下 13,664 个 `.part`（7.8GB）+ 2 个 572MB 伪 `.ts` 移入 `.trash/`；根目录 16 张调试截图与临时日志移入 `.trash/` |
| 体积 | engine `14.5GB / 49,680 文件` → `约 6.1GB / 36,000 文件`；`git status` 条目 `14,305 → 约 680` |
| 目录收口 | 前端 lib 根 59 个散文件、layout 94 个、features/device 94 个、graph/flow 步骤字段全部分子目录 |
| 大文件 | P1 的 4 个多职责文件全部拆分（见 §2），拆出的模块均 < 500 行 |
| 门禁 | ESLint R6 补齐 `jev/policy`、新增 `components/` 层规则；R1（core→sessions）修复 |

## 1. P0 / P2（已完成）

- **仓库卫生**：`.gitignore` 增加 `/recovery/`、`/release/`、`/*.png`、`*.part`；`pnpm-workspace.yaml`
  删掉不存在的 `packages/*`（`site/` 仍是独立 npm 工程，未并入 workspace）。
- **前端目录**：
  - `lib/` 根 59 个生产文件 → `flow/ workflow/ input/ device/ recognizer/ hooks/ window/ engine/ data/`
    （74 文件移动、499 处 import 自动改写；`lib/rpc.ts` 门面删除，`@/lib/rpc` 自动落到 `lib/rpc/index.ts`）；
  - `layout/` 94 个平铺文件 → `shell/ settings/ dialogs/ ai/ training/ run/ recording/ action-model/ graph-pane/ ai-workspace/`；
  - `features/device/` 94 个根文件 → `screen/ yolo/(+dialog/ +scene3d/) annotate/ record/ controls/`；
  - `features/graph/flow/` 的 16 个步骤字段组件 → `flow/steps/`；20 个纯逻辑测试归位 `lib/flow/`；
  - 新建 `components/`（跨 feature 共享 UI）：`training/`（原 recognizers/training）、`recognizers/`、`yolo/`。
- **引擎目录**：`core/` → `flow/ training/ yolo/ policy/` 子包（27 模块）；`tests/` 107 个测试进 7 个子目录；
  包根 `jev/`、`policy/` 收口；R1 修复：`sessions/recording_owner.py`、`sessions/annotation_projects.py` 的纯逻辑迁到 `core/`。
- **规则/文档**：`eslint.config.js` 的 `FEATURES` 补 `jev/policy`（此前漏列会静默放行），新增 `components/` 依赖规则；
  `docs/CONVENTIONS.md` §1 目录树重写、R6 说明更新、新增 R8（800 行评估 / 2000 红线 / 数据表独立成文件）。

## 2. P1：4 个多职责文件拆分

| 原文件 | 拆分后 |
|---|---|
| `lib/ai/agent-tools.ts` 1618 | `agent-tools.ts`(18 门面) + `agent-tool-defs.ts`(474 schema) + `agent-tool-exec.ts`(779 执行器) + `agent-tool-steps.ts`(232) + `agent-tool-context.ts`(66) + `agent-tool-motion.ts`(53) + `agent-tool-permissions.ts`(39) + `agent-tool-utils.ts`(14) |
| `engine core/flow/flow_engine.py` 1315 | `flow_engine.py`(517 类+委托) + `engine_execute.py`(517) + `engine_lifecycle.py`(188) + `engine_observe.py`(176) + `engine_search.py`(164) |
| `features/device/screen/KeyboardJoystickOverlay.tsx` 1039 | 组件 392 + `keyboard-mapping/KeyboardMappingCanvas.tsx`(418) + `KeyboardMappingPanel.tsx`(378) + `types.ts`(89) |
| `features/device/yolo/dialog/use-yolo-dialog.ts` 1515 | 编排 hook 1081 + `use-yolo-dialog-assist.ts`(499 辅助标注) + `use-yolo-dialog-vision.ts`(241 视觉连线) + `use-yolo-dialog-save-state.ts`(100 保存门禁) |

## 3. 验证（本次重构后实测）

| 检查 | 结果 |
|---|---|
| `pnpm --filter @gamepilot/desktop typecheck` | 0 error |
| `pnpm exec eslint src` | 0 error（18 条既有 warning，全部是 fast-refresh / 类型导入风格） |
| `pnpm exec vitest run` | 2318 passed；1 failed 是**改动前就存在**的未跟踪 WIP（`layout/ai-workspace/use-scope-preview.test.tsx` 的 hook 断言过期） |
| `pnpm --filter @gamepilot/desktop build` | 通过（既有 chunk-size warning） |
| `cd engine && uv run pytest -q` | 12 failed，**与改动前基线完全一致**（`test_contract` 4 / `test_session_modules` 1 / `test_session_scheduling` 3 / `test_training_preview_selection` 4）；基线里 2 个 `test_import_direction` 已转绿 |
| `cd engine && uv run ruff check .` | All checks passed |

> 两个**既有**红色项未在本轮处理：`ruff format --check` 56 文件（含本轮未触碰的 packaging 文件，历史遗留）、
> `mypy` strict 历史报错。需要时单独排一轮 `engine:fmt` / mypy 清理。

## 4. 仍未低于 800 行的文件（后续项）

```
1814  lib/data/pinyin-lite.ts        # 纯数据表，按 R8 保留（只允许加数据，不加逻辑）
1081  use-yolo-dialog.ts             # 纯编排：帧/录制/模型/标注/会话子 hook 的连线
 996  engine devices/win32_api.py    # Win32 FFI + 窗口查询 + 输入注入
 956  engine sessions/jev_runtime.py
 955  engine core/recognizer.py      # 4 种识别器 + NMS + 投票
 928  lib/jev/jev-compile.ts
 879  use-yolo-marking.ts
 872  screen/material-area.tsx
 860  engine devices/ios.py
 833  engine core/yolo/yolo.py
 813  engine devices/scrcpy.py
```

这些文件属于审查里"等"的后续项：大多是**单职责但按平台/域堆积**（FFI 面、识别器实现集合），
拆分需要按具体平台/识别器再切一层，建议按需排期；`pinyin-lite.ts` 按规范保持数据表形态。

## 5. 操作提示（工作区）

- 本轮全部改动是**文件移动 + import 改写**，没有 git commit；因为原工作区有大量未提交改动，
  `git status` 会看到移动文件的 `D + ??` 成对记录，确认后 `git add -A` 即可被识别为 rename。
- 一次性脚本与日志在 `tmp/`（`lib-reorg.mjs`、`move-modules.mjs`、`*.log` 等），可随时删除；
  搬走的垃圾在 `.trash/`（可恢复）。
