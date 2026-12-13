/** 运行控制与运行记录：run.*、timeline、证据（evidence）。 */
import { rpc } from './transport';

export function runStart(
  deviceId: string,
  stepId?: string,
  workflowRoot?: string,
): Promise<{ running: boolean }> {
  return rpc<{ running: boolean }>('run.start', {
    deviceId,
    ...(stepId ? { stepId } : {}),
    ...(workflowRoot ? { workflowRoot } : {}),
  });
}

export interface RunStatusPayload {
  readonly deviceId: string;
  readonly running: boolean;
  readonly runningWorkflowRoots: readonly string[];
  readonly runRevision?: number;
}

export function subscribeEngineEvents(): Promise<{ ok: boolean }> {
  return rpc<{ ok: boolean }>('engine.events.subscribe', {});
}

export function runStatus(deviceId: string): Promise<RunStatusPayload> {
  return rpc<RunStatusPayload>('run.status', { deviceId });
}

export function runStop(deviceId: string, workflowRoot?: string): Promise<{ running: boolean }> {
  return rpc<{ running: boolean }>('run.stop', {
    deviceId,
    ...(workflowRoot ? { workflowRoot } : {}),
  });
}

export function timelineGet<T = { frames: unknown[]; events: unknown[]; evidence: RunEvidenceBundle | null }>(
  deviceId: string,
  limit = 60,
): Promise<T> {
  return rpc<T>('timeline.get', { deviceId, limit });
}

/** 一次运行里的一步：截图文件名 + 当时的参数（排查"它看到了什么"） */
export interface RunEvidenceStep {
  readonly index: number;
  readonly stepId: string;
  readonly kind: string;
  readonly ts: number;
  /** 截图文件名（相对证据目录）；没有图时是空串 */
  readonly screenshot: string;
  /** 失败原因 / 这一步的说明 */
  readonly message: string;
  /** 这一步的实际入参（变量已求值） */
  readonly params?: Record<string, unknown> | null;
  /** 动作执行结果的描述（如「点击 · 0.50, 0.50」） */
  readonly result?: string;
  /** 按识别器定位的动作：当帧识别分数 */
  readonly score?: number | null;
  /** 按识别器定位的动作：命中框（归一化 x/y/w/h） */
  readonly matchedRect?: readonly number[] | null;
  readonly durationMs?: number | null;
}

export interface RunEvidenceBundle {
  /** 相对工作流根目录：`.runs/20261018-201233` */
  readonly dir: string;
  readonly steps: readonly RunEvidenceStep[];
}

/** 最近一次运行的证据（跑完才有；没跑过 / 关掉了证据 → null） */
export function runEvidence(
  deviceId: string,
  workflowRoot?: string,
): Promise<{ evidence: RunEvidenceBundle | null }> {
  return rpc<{ evidence: RunEvidenceBundle | null }>('run.evidence', { deviceId, workflowRoot });
}

/** 按文件名取一张证据截图（base64 JPEG） */
export function evidenceImage(
  deviceId: string,
  name: string,
  workflowRoot?: string,
): Promise<{ jpeg: string }> {
  return rpc<{ jpeg: string }>('evidence.image', { deviceId, name, workflowRoot });
}

/** 调试：给一条边设/清断点（走到这里暂停） */
export function setBreakpoint(
  deviceId: string,
  edgeId: string,
  enabled: boolean,
): Promise<{ breakpoints: string[] }> {
  return rpc<{ breakpoints: string[] }>('run.breakpoint', { deviceId, edgeId, enabled });
}

/** 断点暂停后继续 */
export function runResume(deviceId: string): Promise<{ ok: boolean }> {
  return rpc<{ ok: boolean }>('run.resume', { deviceId });
}

/** 单步：执行完当前这一步，进入下一步之前再暂停 */
export function runStep(deviceId: string): Promise<{ ok: boolean; paused: boolean }> {
  return rpc<{ ok: boolean; paused: boolean }>('run.step', { deviceId });
}
