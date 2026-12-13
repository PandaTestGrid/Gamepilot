/** 宿主 `vision.capture` / `vision.gomoku` 返回的设备画面：校验形状。 */
export interface DeviceFrame {
  frameId: string;
  width: number;
  height: number;
  /** JPEG 的 base64（不带 data: 前缀）。 */
  imageBase64: string;
}

export function parseFrame(value: unknown): DeviceFrame {
  const record = value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
  if (
    !record ||
    typeof record.frameId !== 'string' ||
    typeof record.imageBase64 !== 'string' ||
    typeof record.width !== 'number' ||
    typeof record.height !== 'number' ||
    !(record.width > 0) ||
    !(record.height > 0)
  ) {
    throw Error('画面数据无效');
  }
  return {
    frameId: record.frameId,
    width: record.width,
    height: record.height,
    imageBase64: record.imageBase64,
  };
}

export function frameSource(frame: Pick<DeviceFrame, 'imageBase64'>): string {
  return frame.imageBase64.startsWith('data:image/')
    ? frame.imageBase64
    : `data:image/jpeg;base64,${frame.imageBase64}`;
}
