import type { ScanMode } from './types';

export const SCAN_MODES: { value: ScanMode; label: string }[] = [
  { value: 'exact', label: '精确数值' },
  { value: 'greater', label: '大于' },
  { value: 'less', label: '小于' },
  { value: 'between', label: '介于' },
  { value: 'unknown', label: '未知初始值' },
  { value: 'changed', label: '变动数值' },
  { value: 'unchanged', label: '未变动数值' },
  { value: 'increased', label: '增加数值' },
  { value: 'decreased', label: '减少数值' },
];

export const VALUE_MODES = new Set<ScanMode>(['exact', 'greater', 'less', 'between']);
export const PREVIOUS_MODES = new Set<ScanMode>(['changed', 'unchanged', 'increased', 'decreased']);

export function modeLabel(mode: ScanMode): string {
  return SCAN_MODES.find((item) => item.value === mode)?.label ?? mode;
}
