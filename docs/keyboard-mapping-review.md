# 键盘映射局部扩展审查记录

> 下文为初版单触点编辑器的历史审查记录。后续 Android 已升级 scrcpy 多指、滚轮与实时键盘/Unicode 粘贴，旧的“单触点”限制仅适用于非 Android 路径。当前契约以 [实时输入 RPC](<rpc-input.md>) 与 [使用说明](<keyboard-mapping.md>) 为准。

## 范围与结论

对照 [使用与边界说明](<keyboard-mapping.md>)、[既有 UI 设计 §4](<DESIGN.md#L137-L618>)，静态阅读 [键位覆盖层](<../apps/desktop/src/features/device/screen/KeyboardJoystickOverlay.tsx>)、[局部样式](<../apps/desktop/src/features/device/screen/keyboard-mapping.css>)、[单画面接入](<../apps/desktop/src/features/device/screen/single-screen.tsx>)及[画面栏壳](<../apps/desktop/src/features/device/ScreenPane.tsx>)。

结论：这是现有画面工作台的局部扩展，不是新的设计系统；代码层面的结构与交互有依据，但不等于视觉或真机验收通过。本审查只新建此记录，不修改源代码、[全局设计文档](<DESIGN.md>)或全局 tokens。

## 既有系统一致性

- [局部样式:17–55](<../apps/desktop/src/features/device/screen/keyboard-mapping.css#L17-L55>)复用 panel / canvas / raised / active 背景、brand 与语义错误色、1px 分隔、4px 控件圆角；未引入渐变、阴影或新的全局 token。正文/辅助字号与线性图标基本沿用既有规格。
- [布局:506–527](<../apps/desktop/src/features/device/screen/keyboard-mapping.css#L506-L527>)以画面栏容器宽度适配：常态右侧 248px 属性面板，容器不大于 560px 时转为下方面板；内容独立滚动，完成/撤销区不随内容滚走。此为代码事实，未验证实际多尺寸渲染。
- 非逐项完全符合声明：[焦点描边为 2px](<../apps/desktop/src/features/device/screen/keyboard-mapping.css#L51-L55>)，不同于既有规范的 1px；[方向轮盘与动作标记](<../apps/desktop/src/features/device/screen/keyboard-mapping.css#L386-L474>)采用圆形，是画面定位控件的局部形态，不应外推为全局圆角规范。

## 已确认的交互事实

- [编辑入口:239–251](<../apps/desktop/src/features/device/ScreenPane.tsx#L239-L251>)依附既有画面栏；映射启用后才显示，设备未连接时禁用。由多开进入编辑会切回单画面。
- [编辑器](<../apps/desktop/src/features/device/screen/KeyboardJoystickOverlay.tsx#L217-L468>)支持方案选择、单击/长按放置、改键、动作名称、触发方式、半径、X/Y 百分比定位与删除；修改实时写回既有游戏档案。撤销恢复本次进入当前方案时的键位快照，不是全局历史栈。
- [捕获按键:93–131](<../apps/desktop/src/features/device/screen/KeyboardJoystickOverlay.tsx#L93-L131>)支持 Esc 取消，拒绝方向键占用、重复绑定与组合快捷键；错误就地显示。放置后进入改键，选择状态与画面标记、属性面板联动。
- [画面覆盖层:474–582](<../apps/desktop/src/features/device/screen/KeyboardJoystickOverlay.tsx#L474-L582>)按实际 imageBox 定位，拖动保留起始偏移并限制归一化坐标；编辑时隔离覆盖层的指针/鼠标事件。无画面时禁用新增并提供等待提示。数值定位是拖动的替代操作，不代表所有操作已完成纯键盘验收。

## 独立审查的两项跟进

1. **单触点组合仲裁：后续独立复核已判 resolved（仅实现与自动化边界）。** [输入边界说明:17–19](<keyboard-mapping.md#L17-L19>)描述的目标契约是动作优先、结束后恢复仍按住的方向；多个长按由最后按下者接管，释放后恢复先前仍按住的动作或方向。后续复核读取 hook 与引擎 single manual touch 互斥链路，确认单一 active、按设备串行队列、up→tap→down 顺序及过期恢复取消；独立运行 hook 与 ScreenPane 两文件 108 项通过。此结果不证明真实设备上的多指或延迟手感。
2. **切换多开的编辑态安全：已落实。** [画面栏壳:267–277](<../apps/desktop/src/features/device/ScreenPane.tsx#L267-L277>)在有效切换前显式调用 `setKeyboardMapEditing(false)`，避免编辑态残留；据本轮提供的验证结果，已补充并通过 1 项集成测试。本审查未自行复跑。

**单触点不是多指。** 这里是同一条手动触控通道上的抢占、释放与恢复，不是摇杆手指和动作手指同时存在。不能承诺“边走边多指施法”；即使组合仲裁修复通过，也不会因此获得真正的多点触控能力。[编辑器提示:439–441](<../apps/desktop/src/features/device/screen/KeyboardJoystickOverlay.tsx#L439-L441>)已明确这一限制。

## 验证证据与未验证边界

- 提供的自动化结果：初轮 **139 项测试通过**；后续窗口/空态回归 **6 项通过**；多开安全新增 **1 项通过**。最终由主代理重新运行相关 8 个测试文件，159 项通过；TypeScript、定向 ESLint 与生产构建通过（全局包体积告警仍存在）。这些结果限相关回归，不据此推断项目完整测试全集或真机行为均已通过。
- **无截图；桌面 Orca 原生启动器缺失。** 未完成真实桌面视觉检查、多尺寸/缩放渲染、焦点可见性与读屏实际体验、真机触控及延迟手感验证，不宣称视觉通过。
- [使用说明:19、27–31](<keyboard-mapping.md#L19-L31>)列出的失焦、隐藏、关闭映射、切设备/方案、卸载释放以及异步竞态，是需要运行层证据的边界；UI 静态审查不能代替这些验证。后续应收取单触点仲裁修复的专项结果，再更新其完成状态，不扩大本次设计范围。
