# 模块导航

目录按职责划分。页面入口负责组合，状态与业务操作放到所属模块；多个页面确实使用同一逻辑时，才抽到共享层。依赖方向和体积上限见 [开发约定](./CONVENTIONS.md) 与 [仓库规则](../AGENTS.md)。

## 桌面会话

| 位置 | 职责 |
| --- | --- |
| `apps/desktop/src/layout/ai/` | 聊天、独立窗口和文档面板的入口 |
| `layout/ai/composer/` | 输入区、指令菜单、模式标签、语音输入和截图附件。截图与粘贴共用附件流程；地图使用紧凑输入区 |
| `layout/ai/messages/` | 消息、工具结果、Markdown。地图与标注直接引用这里的组件，不加载整个聊天面板 |
| `layout/ai/plugins/`、`layout/ai/tasks/` | 插件需求/安装/测试卡片，任务队列、发送和停止控件 |
| `layout/ai/call/`、`layout/ai/avatar/`、`layout/ai/companion/` | 通话交互、形象渲染、桌面陪伴。通话与陪伴复用形象组件 |
| `apps/desktop/src/lib/ai/`、`stores/chat.store.ts` | 工具、模型协议与会话编排；插件 RPC 在 `plugin-tool-exec.ts`，消息类型和本地归档在 `stores/chat/` |

## 素材、识别与训练

- `features/device/screen/material-area.tsx` 组织素材分组和筛选；`screen/materials/` 分开列表、磁贴和共享操作。改名校验、输入提交、启停保护和引用状态只有一套实现。
- YOLO 的入口、设置和编辑逻辑位于 `features/device/yolo/`，数据集编辑位于 `features/device/annotate/`。弹窗回归分为布局与会话、媒体、检测、标注；共用 `test-support/yolo-dialog-fixture.ts`，不复制整套 RPC 模拟。
- 训练工作台在 `layout/ai-workspace/`；可复用的训练表单、进度和模型选择器在 `components/training/`。旧 `features/ai-workspace/`、`features/recognizers/training/` 不再存在。
- 引擎的 `rpc/training.py` 是训练 RPC 入口；`core/training/` 负责数据集和任务，`core/yolo/` 与 `core/classifier/` 负责各自的模型运行与训练入口。新增或修改训练测试使用 `engine/tests/training/` 和 `engine/tests/yolo/`。
- 手动管理扩展与 AI 安装共用 `lib/window/extension-events.ts` 广播变更，保留现有扩展管理与面板的订阅行为。

## 继续拆分时

优先从真实调用和测试定位职责，同步静态引用、动态载入和测试 mock。兼容入口确有调用时保留；无引用且已被现用模块和测试覆盖的旧副本才删除。后续可继续拆会话执行循环、其余 AI 工具、YOLO 标注控制器和平台设备适配层；不要只为缩短文件把逻辑切成相互依赖的碎片。
