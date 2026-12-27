/**
 * AI 会话的工具（OpenAI function calling）：让模型能看画面、读/写当前工作流、
 * 在当前工作区建工作流、录模板、控制屏幕。
 *
 * 硬约束：**只看当前工作区**。所有读写都走"当前工作流 / 当前设备"，没有跨工作区参数。
 *
 * 这里只做门面：schema 在 agent-tool-defs，纯逻辑在 agent-tool-steps / agent-tool-motion，
 * 执行器在 agent-tool-exec。
 */
export { AGENT_TOOLS } from './agent-tool-defs';
export { agentToolsForDevice } from './device-tool-routing';
export type { ToolCall, ToolOutcome } from './agent-tool-defs';
export { angleVector, directionVector } from './agent-tool-motion';
export { balanceBlockStructure, sanitizeAiSteps, validateRecognizerRefs } from './agent-tool-steps';
export type { AgentToolPermission } from './agent-tool-permissions';
export { STOP_TOOLS, toolControlsDevice, toolNeedsInputLock } from './agent-tool-permissions';
export { buildAgentContext } from './agent-tool-context';
export { executeToolCall, hasActiveHold, releaseActiveHold } from './agent-tool-exec';
