/** Never turn malformed model output into a click at (0, 0) or a clamped screen edge. */
export function validatePointerArgs(name: string, args: Record<string, unknown>): void {
  if (name !== 'tap_screen' && name !== 'tap_and_verify' && name !== 'swipe_screen') return;
  const fields = name === 'swipe_screen' ? ['fromX', 'fromY', 'toX', 'toY'] : ['x', 'y'];
  for (const field of fields) {
    const value = args[field];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
      throw new Error(`坐标 ${field} 必须是 0 到 1 的数字，未发送操作`);
    }
  }
  if (args.button !== undefined && args.button !== 'left' && args.button !== 'right') {
    throw new Error('鼠标按键必须是 left 或 right，未发送操作');
  }
}
