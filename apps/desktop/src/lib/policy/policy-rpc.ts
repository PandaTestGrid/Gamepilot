/**
 * 策略树 RPC（`policy.*`），类型与 `engine/src/gamepilot/rpc/policy.py` 一致。
 *
 * - `policy.get` → `{ exists, path, policy }`；没选工作流时 `exists=false, path=""`
 * - `policy.save` → `{ ok, path, policy }`（`policy` 是落盘的规范化文档；允许草稿，
 *   只有数据本身损坏才报错）
 * - `policy.validate` → `{ ok, errors }`（完整可运行性校验，不落盘）
 */
import { rpc } from '@/lib/rpc';

import type { PolicyNodeSnapshots } from './types';

export interface PolicyGetResult {
  readonly exists: boolean;
  /** 磁盘上的 policy.json 绝对路径（没有工作流时为空串） */
  readonly path: string;
  readonly policy: unknown;
  /** 当前工作流类型；旧引擎不返回时为空。非 policy 时编辑器不应落盘。 */
  readonly workflowType?: string;
}

export interface PolicySaveResult {
  readonly ok: boolean;
  readonly path: string;
  /** 落盘的规范化文档（别名改 snake_case、未知字段被拒等都以它为准） */
  readonly policy: unknown;
}

export interface PolicyValidateResult {
  readonly ok: boolean;
  readonly errors: readonly string[];
}

export function policyGet(workflowRoot?: string): Promise<PolicyGetResult> {
  return rpc<PolicyGetResult>('policy.get', workflowRoot ? { workflowRoot } : {});
}

export function policySave(policy: unknown, workflowRoot?: string): Promise<PolicySaveResult> {
  return rpc<PolicySaveResult>('policy.save', workflowRoot ? { policy, workflowRoot } : { policy });
}

export function policyValidate(policy: unknown): Promise<PolicyValidateResult> {
  return rpc<PolicyValidateResult>('policy.validate', { policy });
}

export interface PolicyRunState {
  readonly running: boolean;
  readonly workflowRoot: string;
  readonly runId: string | null;
  readonly status: string;
  readonly error?: string | null;
  readonly blackboard?: Readonly<Record<string, unknown>>;
  /** 节点运行快照：新版是 {status, ms, totalMs, error}，旧版只有字符串 status */
  readonly nodes?: PolicyNodeSnapshots;
}

export interface PolicyRunTarget {
  readonly deviceId: string;
  readonly workflowRoot: string;
  readonly runId?: string;
}

export function policyRunStart(target: PolicyRunTarget): Promise<PolicyRunState> {
  return rpc<PolicyRunState>('policy.run.start', { ...target });
}

export function policyRunStop(target: PolicyRunTarget): Promise<PolicyRunState> {
  return rpc<PolicyRunState>('policy.run.stop', { ...target });
}

export function policyRunStatus(target: PolicyRunTarget): Promise<PolicyRunState> {
  return rpc<PolicyRunState>('policy.run.status', { ...target });
}
