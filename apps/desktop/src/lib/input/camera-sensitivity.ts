/** 镜头灵敏度：100 为标准速度，数值越低拖动越慢，不缩短拖动范围。 */
export function cameraSensitivity(value?: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(200, Math.max(10, Math.round(value)))
    : 100;
}

export function cameraSpeedScale(value?: number): number {
  return cameraSensitivity(value) / 100;
}
