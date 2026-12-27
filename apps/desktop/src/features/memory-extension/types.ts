export interface ProcessInfo {
  pid: number;
  name: string;
}

export interface ModuleInfo {
  name: string;
  base: string;
  size: number;
}

export interface AttachedInfo {
  pid: number;
  name: string;
  modules: ModuleInfo[];
  windowTitle?: string;
}

export interface Target {
  address?: string;
  module?: string;
  offset?: string;
  offsets?: string[];
}

export type MemoryType =
  | 'int8'
  | 'uint8'
  | 'int16'
  | 'uint16'
  | 'int32'
  | 'uint32'
  | 'int64'
  | 'uint64'
  | 'float'
  | 'double'
  | 'bytes'
  | 'string'
  | 'wstring';

export const NUMERIC_TYPES: { value: MemoryType; label: string }[] = [
  { value: 'int8', label: '字节' },
  { value: 'uint8', label: '无符号字节' },
  { value: 'int16', label: '2 字节' },
  { value: 'uint16', label: '无符号 2 字节' },
  { value: 'int32', label: '4 字节' },
  { value: 'uint32', label: '无符号 4 字节' },
  { value: 'int64', label: '8 字节' },
  { value: 'uint64', label: '无符号 8 字节' },
  { value: 'float', label: '单浮点' },
  { value: 'double', label: '双浮点' },
];

export const ALL_TYPES: { value: MemoryType; label: string }[] = [
  ...NUMERIC_TYPES,
  { value: 'bytes', label: '字节' },
  { value: 'string', label: 'UTF-8 字符串' },
  { value: 'wstring', label: 'UTF-16 字符串' },
];

export interface TableEntry {
  id: string;
  note: string;
  target: Target;
  type: MemoryType;
  value: string;
  length?: number;
  frozen: boolean;
  current?: string;
  error?: string;
}

export interface ScanResult {
  address: string;
  value?: string | number;
  previous?: string | number;
}

export type ScanMode =
  | 'exact'
  | 'greater'
  | 'less'
  | 'between'
  | 'unknown'
  | 'changed'
  | 'unchanged'
  | 'increased'
  | 'decreased';

export interface ScanResponse {
  results: ScanResult[];
  count: number;
  truncated: boolean;
  canUndo?: boolean;
}

export interface JobSnapshot<T = ScanResult> {
  jobId: string;
  kind: string;
  state: 'running' | 'done' | 'error';
  result?: Record<string, unknown> | null;
  error?: string | null;
  progress?: { processed: number; total: number };
  results?: T[];
  nextCursor?: number;
}

export interface PointerChain {
  module: string;
  offset: string;
  offsets: string[];
  depth: number;
}

export interface PointerResponse {
  chains: PointerChain[];
  scannedBytes: number;
  truncated: boolean;
  target: string;
}

export function targetParams(target: Target): Record<string, unknown> {
  if (target.address) return { address: target.address };
  return {
    module: target.module,
    offset: target.offset ?? '0',
    offsets: target.offsets ?? [],
  };
}

export function targetLabel(target: Target): string {
  if (target.address) return target.address;
  const pointer = target.offsets?.length ? ` -> ${target.offsets.join(' -> ')}` : '';
  return `${target.module}+${target.offset ?? '0'}${pointer}`;
}
