/**
 * 引擎 RPC 的按域出口（barrel）：`@/lib/rpc` 继续是唯一 import 路径。
 *
 * 分域：
 * - `transport`：JSON-RPC 信封 / 引擎进程生命周期 / 通知 / 诊断日志
 * - `devices`：设备扫描连接、画面帧、手动控制、本机窗口、模板截图
 * - `graph`：状态图读写、识别器删除/改名
 * - `run`：运行控制、断点、运行记录与证据
 * - `recognizers`：模板/OCR/AI 识别器、帧缓冲、模型与组件
 * - `assist`：数据标注专用 YOLOE 单帧标注（独立于运行时识别）
 * - `recording`：录动作/模板/OCR、帧录制
 * - `workflows`：项目 / 工作区 / 工作流
 * - `training`：训练数据体检 / 导出（YOLO 数据集）
 */
export * from './transport';
export * from './devices';
export * from './wireless';
export * from './graph';
export * from './run';
export * from './recognizers';
export * from './assist';
export * from './recording';
export * from './workflows';
export * from './training';
export * from './classifiers';
export * from './agent';
export * from './ai';
export * from './live-audio';
export * from './automation-history';
export * from './action';
export * from './datasets';
export * from './nav';
export * from './model-components';
export * from './extensions';
