import type { DeviceSync } from './use-device-sync';

/** 棋盘比例异常：横纵格距相差超过 25%（正常棋盘格子基本是正方形）。 */
export function gridAbnormal(grid: { dx: number; dy: number } | null): boolean {
  if (!grid || grid.dx <= 0) return false;
  const ratio = grid.dy / grid.dx;
  return ratio < 0.8 || ratio > 1.25;
}

/**
 * 是否处在校准模式（叠上设备截图，可以拖网格）：用户点了「校准棋盘」；
 * 或者连上设备却还没有网格（没识别到棋盘，只能手动拉）。没有截图可显示时一律是虚拟棋盘。
 */
export function calibrationVisible(
  sync: Pick<DeviceSync, 'frame' | 'device' | 'activeCalibration'>,
  requested: boolean,
): boolean {
  return sync.frame !== null && (requested || (sync.device !== null && sync.activeCalibration === null));
}
