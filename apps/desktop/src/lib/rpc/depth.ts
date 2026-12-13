/** 单目深度估计（引擎 `depth.*` RPC）：截图 → 相对深度图，用于导航深度预览与避障判定。 */
import type { AvoidanceConfig, AvoidanceAnalysis } from './avoidance-types';
import { rpc } from './transport';

export interface DepthStatus {
  /** 引擎能否跑深度模型（onnxruntime 可用）。 */
  readonly available: boolean;
  readonly models: readonly string[];
  readonly model: string | null;
}

export type DepthBackend = 'auto' | 'cpu' | 'gpu';

export interface DepthEstimate {
  readonly avoidance?: AvoidanceAnalysis;
  /** Engine-classified near/warning pixels; transparent outside valid detection area. */
  readonly avoidanceImage?: string;
  readonly backend?: DepthBackend;
  readonly provider?: string;
  readonly width: number;
  readonly height: number;
  /** base64 float32 小端、行优先；值域 0..1，1 = 最近。 */
  readonly depth: string;
  /** Compact grayscale preview; float32 depth remains the default for point clouds. */
  readonly image?: string;
  readonly regions?: readonly { readonly id: string; readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly distance: number | null }[];
  readonly model: string;
  readonly imageWidth: number;
  readonly imageHeight: number;
}

export function depthStatus(): Promise<DepthStatus> {
  return rpc<DepthStatus>('depth.status');
}

export function depthAddModel(path: string): Promise<DepthStatus & { readonly added: string }> {
  return rpc('depth.model.add', { path });
}

export function depthEstimate(image: string, maxWidth = 320, model?: string, inputSize?: number, backend?: DepthBackend, outputFormat?: 'png', avoidance?: AvoidanceConfig): Promise<DepthEstimate> {
  return rpc<DepthEstimate>('depth.estimate', { image, maxWidth, ...(model ? { model } : {}), ...(inputSize ? { inputSize } : {}), ...(backend ? { backend } : {}), ...(outputFormat ? { outputFormat } : {}), ...(avoidance ? { avoidance } : {}) });
}

export function depthRelease(): Promise<{ released: boolean }> {
  return rpc('depth.release');
}

/** 把 `depth` 字段解成 Float32Array（长度 = width × height）。 */
export function decodeDepth(base64: string, width: number, height: number): Float32Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  const values = new Float32Array(bytes.buffer, 0, Math.floor(bytes.length / 4));
  if (values.length !== width * height) {
    throw new Error(`深度图尺寸不符：期望 ${width * height} 个值，收到 ${values.length}`);
  }
  return values;
}
