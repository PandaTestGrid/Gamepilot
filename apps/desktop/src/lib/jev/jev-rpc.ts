/**
 * Jev RPC（`jev.*`），类型与引擎 `rpc/jev.py` 一致。
 */
import { rpc } from '@/lib/rpc';

import type { JevAutomation, JevProviderConfig, JevRunStatus } from './types';

export interface JevGetResult {
  readonly exists: boolean;
  readonly path: string;
  readonly automation: unknown;
}

export interface JevSaveResult {
  readonly ok: boolean;
  readonly path: string;
  readonly automation: unknown;
}

export interface JevTestResult {
  readonly ok: boolean;
  readonly model?: string;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
}

export interface JevRunTarget {
  readonly deviceId: string;
  readonly workflowRoot: string;
  readonly runId?: string;
}

export function jevGet(workflowRoot?: string): Promise<JevGetResult> {
  return rpc<JevGetResult>('jev.get', workflowRoot ? { workflowRoot } : {});
}

export function jevSave(automation: JevAutomation, workflowRoot?: string): Promise<JevSaveResult> {
  return rpc<JevSaveResult>('jev.save', workflowRoot ? { automation, workflowRoot } : { automation });
}

export function jevTest(provider: JevProviderConfig): Promise<JevTestResult> {
  return rpc<JevTestResult>('jev.test', { provider });
}

export function jevRunStart(target: JevRunTarget & { provider: JevProviderConfig }): Promise<JevRunStatus> {
  return rpc<JevRunStatus>('jev.run.start', { ...target });
}

export function jevRunStop(target: JevRunTarget): Promise<JevRunStatus> {
  return rpc<JevRunStatus>('jev.run.stop', { ...target });
}

export function jevRunStatus(target: JevRunTarget): Promise<JevRunStatus> {
  return rpc<JevRunStatus>('jev.run.status', { ...target });
}
