/**
 * 前端依赖的引擎能力清单（**引擎进程是独立的，很容易跑到旧版本上**）。
 *
 * 握手时对比方法表；新增前端 RPC 时在此登记一行。
 * 只列"界面直接依赖"的方法；纯引擎内部方法不用列。
 */
export const REQUIRED_ENGINE_METHODS: readonly string[] = [
  // scrcpy 实时键盘、滚轮与 owner 隔离多指输入
  'device.input',
  // AI 输入租约；由引擎而不是渲染窗口裁决手动接管
  'device.control.acquire',
  'device.control.cancel',
  'device.control.pointer.end',
  'device.control.release',
  'device.keyboard.hold',
  // 卡键兜底：释放所有实时输入 owner 的触点/按键
  'device.release',
  // 示范数据采集（画面 + 操作落盘）
  'dataset.save',
  // 工作区层（v4：可以有多个，一个工作区 = 用户选的一个文件夹）+ 当前工作区的树
  'workspace.tree',
  'workspace.list',
  'workspace.add',
  'workspace.remove',
  // 工作流层（工作流 = 一个目录 = workflow.json 清单 + 按类型的内容文件 + templates/）
  'workflow.create',
  'workflow.rename',
  'workflow.delete',
  'workflow.duplicate',
  // 整目录备份：导出成 .zip（含 templates/）/ 从 .zip 导入成新工作流（旧引擎没有 → 提示引擎太旧）
  'workflow.export',
  'workflow.import',
  // 识别器：搜索范围（模板默认全屏 / 区域）—— 旧引擎没有它时，
  // 界面上的「全屏」只是本地勾选，引擎仍按原区域搜，滚动后必然未命中
  'recognizer.search',
  // AI 识别器：不录模板直接注册 + 可选组件（旧引擎没有这些方法时，界面按"不支持"处理）
  'recognizer.create',
  'yolo.status',
  'yolo.warmup',
  'yolo.assist.warmup',
  'yolo.install',
  'yolo.remove',
  // AI 识别弹窗的实时检测预览 / 模型切换
  'recognizer.preview',
  // 运行时判定（主界面投屏识别为什么命中/未命中）与按保存参数试跑
  'recognizer.live',
  'recognizer.probe',
  'yolo.models',
  'yolo.model.set',
  'yolo.model.add',
  'recognizer.detail',
  'recognizer.update',
  'recognizer.annotations.save',
  'recognizer.annotations.load',
  'recognizer.frames.meta',
  'recognizer.frame',
  // AI 弹窗的无帧数上限录制：独立持久化及分页/逐帧读取
  'recording.start',
  'recording.stop',
  'recording.meta',
  'recording.frameAt',
  'recording.delete',
  'recording.dropFrames',
  // 本机窗口选择器：Windows / macOS 统一枚举（旧引擎只有 mac.windows，Windows 上挑不到窗口）
  'window.list',
  // AI 会话（OpenAI 兼容流式回复 + 模型列表）
  'ai.chat',
  // 单工/双工自动化的原子新帧及文字目标
  'live.video.frame',
  'live.video.instruction',
  'live.video.continue',
  // 单工直控的持久时间轴与画面回看（旧引擎会回退到内存窗口）
  'automation.history.append',
  'automation.history.recall',
  'ai.models',
  // 语音转文字（设置 → 语音；音频随请求传入，不落盘）
  'ai.stt',
  // 本地语音模型（设置 → 语音；状态 / 下载）
  'ai.stt.local.status',
  'ai.stt.local.install',
  // 游戏操作模型（GameScaling 等「帧 → 动作」策略模型）单次预测
  'action.predict',
  'modelComponent.list',
  'extension.list',
  'extension.install',
  'extension.remove',
  'extension.enable',
  'extension.command',
  'extension.view',
  'extension.action',
  'extension.invoke',
  // 引擎侧后台动作任务（关掉会话也继续跑；设备输入锁 + 可停止）
  'agent.run',
  'agent.cancel',
  'agent.tasks',
  // 策略树编辑与独立 policy.json 持久化
  'policy.get',
  'policy.save',
  'policy.validate',
  'policy.run.start',
  'policy.run.stop',
  'policy.run.status',
  // Jev 自动化的独立 jev.json 持久化与运行
  'jev.get',
  'jev.save',
  'jev.test',
  'jev.run.start',
  'jev.run.stop',
  'jev.run.status',
  // 深度估计：导航深度预览 / 避障判定
  'depth.status',
  'depth.model.add',
  'depth.estimate',
  // 实时分割对照预览：独立于检测与移动控制
  'segmentation.status',
  'segmentation.estimate',
  'segmentation.release',
];

/** 引擎方法表里缺了哪些前端需要的方法（空数组 = 兼容）。 */
export function missingEngineMethods(known: readonly string[] | undefined | null): string[] {
  if (!known) {
    return []; // 拿不到方法表（老引擎不报这个字段）时不乱报错，交给具体调用去暴露问题
  }
  const set = new Set(known);
  return REQUIRED_ENGINE_METHODS.filter((method) => !set.has(method));
}

/** 错误信息里是否是"引擎不认识这个方法"（JSON-RPC -32601）。 */
export function isUnknownMethodError(message: string | null | undefined): boolean {
  if (!message) {
    return false;
  }
  return message.includes('-32601') || message.includes('未知方法');
}

/** 给用户看的一句话（含怎么修）。 */
export function staleEngineHint(missing: readonly string[]): string {
  const list = missing.slice(0, 3).join('、');
  const more = missing.length > 3 ? ` 等 ${missing.length} 个` : '';
  return `引擎是旧进程：它不认识 ${list}${more}。点「重启引擎」即可（会断开当前设备连接，重连一下就行）`;
}
