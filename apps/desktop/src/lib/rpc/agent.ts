/** 引擎侧后台动作任务：`agent.run` / `agent.cancel` / `agent.tasks`。 */
import { rpc } from './transport';

export type AgentAction =
  | { readonly type: 'tap'; readonly x: number; readonly y: number }
  | {
      readonly type: 'swipe';
      readonly x: number;
      readonly y: number;
      readonly toX: number;
      readonly toY: number;
      readonly durationMs?: number;
    }
  | { readonly type: 'key'; readonly key: string }
  | { readonly type: 'touch'; readonly phase: 'down' | 'move' | 'up'; readonly x: number; readonly y: number }
  | {
      readonly type: 'joystick';
      readonly direction: string;
      readonly strength?: number;
      readonly durationMs?: number;
      readonly centerX?: number;
      readonly centerY?: number;
      readonly radius?: number;
    }
  | { readonly type: 'wait'; readonly ms: number };

export interface AgentTaskSnapshot {
  readonly id: string;
  readonly name: string;
  readonly deviceId: string;
  readonly status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  readonly step: number;
  readonly total: number;
  readonly error?: string | null;
}

export interface AgentEventPayload {
  readonly taskId: string;
  readonly kind: 'started' | 'step' | 'done' | 'error' | 'cancelled';
  readonly name: string;
  readonly deviceId: string;
  readonly status: AgentTaskSnapshot['status'];
  readonly step: number;
  readonly total: number;
  readonly action?: string;
  readonly error?: string;
}

export function agentRun(params: {
  deviceId: string;
  owner?: string;
  actions: readonly AgentAction[];
  repeat?: number;
  intervalMs?: number;
  maxDurationMs?: number;
  name?: string;
}): Promise<{ taskId: string; task: AgentTaskSnapshot }> {
  return rpc<{ taskId: string; task: AgentTaskSnapshot }>(
    'agent.run',
    params,
  );
}

export function agentCancel(taskId: string): Promise<{ cancelled: boolean }> {
  return rpc<{ cancelled: boolean }>('agent.cancel', { taskId });
}

export function agentTasks(taskId?: string): Promise<{ tasks: AgentTaskSnapshot[] }> {
  return rpc<{ tasks: AgentTaskSnapshot[] }>('agent.tasks', taskId ? { taskId } : {});
}

