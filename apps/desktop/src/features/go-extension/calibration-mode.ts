import type { Calibration } from './grid';
import type { DeviceFrame } from './device-frame';
import type { Device } from './sdk';

/**
 * 是否处在校准模式（叠上设备画面，可以拖网格）：用户点了「校准棋盘」；
 * 或者连上设备却还没有网格（没识别到棋盘，只能手动拉）。没有设备画面可显示时一律是虚拟棋盘。
 */
export function calibrationVisible(
  sync: { frame: DeviceFrame | null; device: Device | null; activeCalibration: Calibration | null },
  requested: boolean,
): boolean {
  return sync.frame !== null && (requested || (sync.device !== null && sync.activeCalibration === null));
}
