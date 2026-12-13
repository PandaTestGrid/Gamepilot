# AI 场景技能（2D / 3D 路由）

AI 会话不再把同一套操作规则全量塞给模型，而是先判场景（2D/3D），再按技能目录挑技能注入。

## 路由链路

1. `set_scene('2d'|'3d')`：模型看截图后声明场景，存于 `stores/agentScene.store.ts`（每个会话重新判定）。
2. `skills.ts` 的技能带 `layer / scene / when / tools` 元数据，先按场景过滤（3D 不加载 2D 移动技能，反之亦然），再按用户这句话的命中词取前 3 个。
3. `buildAgentContext(query, scene)` 每轮在系统提示末尾拼上「技能目录 + 命中技能正文」；目录列出所有可用技能及其触发词/工具，模型据此知道什么场景该用哪个技能。
4. 新会话 / 切换历史会话会重置场景为 unknown，避免沿用上一个游戏的判断。

## 技能分层（`apps/desktop/src/lib/ai/skills/<layer>/*.md`）

| 层 | 目录 | 技能 |
| --- | --- | --- |
| 感知 | `perception/` | 场景判定、读位姿、找目标、读 HUD、找按钮 |
| 移动 | `locomotion/` | 持握移动、定量移动、转视角、脱困、2D 移动 |
| 动作 | `action/` | 连招/边走边打、点按长按、技能优先级 |
| 编排 | `orchestration/` | 慢环监督、后台挂机 |
| 校验 | `verification/` | 验证动作结果、卡死检测 |
| 搭建 | `authoring/` | 工作流、模板识别器、游戏适配、故障排查 |

## 新增一个技能

1. 在对应层目录建 `xxx.md`，正文是给模型看的决策规则：什么时候用、按什么顺序、禁止什么；
2. 在 `skills.ts` 的 `BUILTIN_SKILLS` 里注册：`id / title / layer / scene / when / tools / content`；
3. 在 `skills.test.ts` / `agent-tools.test.ts` 补一条关键词或场景断言；
4. `pnpm --filter @gamepilot/desktop typecheck` + `exec vitest run src/lib/ai`。

技能里只能引用真实存在的工具；新增工具要同步 `AGENT_TOOLS` 定义、`executeToolCall` 分支和 `CONTROL_TOOLS` 权限表。

## 3D 操作原语

- `move_start(angle, strength)` / `move_update(angle, strength)` / `move_stop()`：跨工具调用保持摇杆按住，角度 0=正前、顺时针，`strength` 0.1~1；`move_start` 到 `move_stop` 之间输入锁留在本次运行，其他设备工具会被拒绝，会话取消/结束时自动补发 `up`。
- `move_for(angle, strength, durationMs)`：一次完成按-等-松，≤10 秒。
- `turn_camera(dx, dy)`：右侧屏幕滑动手势转视角，方向因游戏而异，先小步验证再记住。
- 边走边打仍用 `keyboard_control` 的同一事件表（单次 ≤10 秒、结束自动释放）。

## 已知边界

- 感知层目前是**视觉读数**：`pose-read` / `hud-read` / `target-find` 靠截图与识别器，不是引擎提供的结构化坐标；等接入 HUD OCR/位姿读数后可在技能里换成确定性读数。
- `move_*` 面向触屏摇杆（Android/模拟器）；Windows 键鼠 3D 用 `keyboard_control` 的事件表。
- 3D 动作是否生效以 Δ位置/Δ朝向/血量变化为准，技能明确要求动作后重新截图核对，未验证不得宣称成功。
