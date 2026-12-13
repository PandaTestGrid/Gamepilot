/** 状态图（graph.*）与识别器引用编辑：读/存图、断点、单步、删除/改名识别器。 */
import { type WorkflowType } from '@/lib/workflow/workflow-type';

import { rpc } from './transport';

export interface GraphPayload {
  readonly version: number;
  /** 工作流类型（合并文档回显；落盘真源是 workflow.json 的 type） */
  readonly type?: WorkflowType;
  readonly defaults: Record<string, unknown>;
  readonly recognizers: Record<string, Record<string, unknown>>;
  readonly nodes: ReadonlyArray<{
    id: string;
    name?: string;
    /** 引擎里的节点备注（合并文档里的 `note`）；和限时等待的 `timeout_ms` 不是一回事 */
    note?: string;
    enter?: string[];
    timeout_ms?: number;
    at?: string;
  }>;
  readonly edges: ReadonlyArray<Record<string, unknown>>;
  /** 变量（"黑板"）：动作参数可以引用它们 */
  readonly variables?: Record<string, { type?: string; value?: number | string | boolean }>;
  /** 步骤链（Automa 式）：第一步必须是触发器，顺序即执行顺序 */
  readonly flow?: {
    readonly steps: ReadonlyArray<Record<string, unknown>>;
  };
}

/**
 * 读当前工作流的图（合并文档：清单字段 + 内容文件）。
 *
 * `deviceId` **可选**：传了 = 那台设备会话里的那份（带它的运行态）；
 * 不传 = 直接读当前工作流的合并文档 —— 没连设备也能看脚本
 * （工作流属于磁盘上的目录，设备只是"在哪台机器上跑"）。
 */
export function graphGet(deviceId?: string): Promise<GraphPayload> {
  return rpc<GraphPayload>('graph.get', deviceId ? { deviceId } : {});
}

/** 删除一个模板/识别器（被界面或边引用时引擎会拒绝并说明被谁用了） */
export function removeRecognizer(
  deviceId: string,
  label: string,
): Promise<{ removed: string; graph: GraphPayload }> {
  return rpc<{ removed: string; graph: GraphPayload }>('recognizer.remove', { deviceId, label });
}

/** 识别器改名（引用由引擎级联改掉：节点进入条件 / 边条件 / 动作目标 / $score） */
export interface RenameRecognizerResult {
  readonly from: string;
  readonly to: string;
  /** 顺带改动了几处引用（nodes / edges / scores） */
  readonly refs: { readonly nodes: number; readonly edges: number; readonly scores: number };
  readonly graph: GraphPayload;
}

export function renameRecognizer(
  deviceId: string,
  label: string,
  to: string,
): Promise<RenameRecognizerResult> {
  return rpc<RenameRecognizerResult>('recognizer.rename', { deviceId, label, to });
}

/** 保存当前工作流的合并文档；不带 deviceId = 直接落盘（引擎拆回 workflow.json 清单 + 按类型的内容文件，并让所有会话热重载）。 */
export function graphSave(graph: GraphPayload, deviceId?: string): Promise<GraphPayload> {
  return rpc<GraphPayload>('graph.save', deviceId ? { deviceId, graph } : { graph });
}
