/**
 * 工作流 JSON 导入（兼容老备份；新的备份格式是整目录 zip，见 `workflow.export`）。
 *
 * 读的是 `graph.get` / `graph.save` 那份**合并文档**（清单字段 + 内容文件），
 * 不是磁盘上的某一份文件；磁盘布局见 `docs/WORKSPACE-CONTRACT.md` §1。
 */
import type { GraphPayload } from '@/lib/rpc';

export interface PickedWorkflowJson {
  /** 用户选的文件名（导入时用它预填工作流名） */
  readonly name: string;
  readonly text: string;
}

/** 选一个工作流 JSON：同时带回文件名，导入新工作流时能给出一个像样的默认名字。 */
export function pickWorkflowJsonFileNamed(): Promise<PickedWorkflowJson | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) {
        resolve(null);
        return;
      }
      const reader = new FileReader();
      reader.onload = () =>
        resolve(typeof reader.result === 'string' ? { name: file.name, text: reader.result } : null);
      reader.onerror = () => resolve(null);
      reader.readAsText(file, 'utf-8');
    };
    input.click();
  });
}

/** `斗技.json` → `斗技`（导入时预填；真正校验仍由 WorkflowNameForm/引擎负责）。 */
export function suggestedWorkflowName(fileName: string): string {
  const base = fileName
    .replace(/^.*[\\/]/, '')
    .replace(/\.json$/i, '')
    .trim();
  return base || '导入的工作流';
}

export function parseWorkflowJson(text: string): GraphPayload {
  const data = JSON.parse(text) as unknown;
  if (!data || typeof data !== 'object') {
    throw new Error('不是合法的 JSON 对象');
  }
  const graph = data as Record<string, unknown>;
  if (!Array.isArray(graph.nodes) && !graph.flow) {
    throw new Error('缺少 nodes 或 flow 字段，不像工作流 JSON');
  }
  if (graph.flow !== undefined && typeof graph.flow !== 'object') {
    throw new Error('flow 必须是对象');
  }
  return graph as unknown as GraphPayload;
}
