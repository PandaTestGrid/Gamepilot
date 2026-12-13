/**
 * 错误展示：把 `catch` 到的 `unknown` 收成一行可读文字。
 *
 * 这个函数以前在 4 处各写一份（YOLO 录制 / 识别器弹窗 / 设置面板 / store），
 * 语义完全一样：`Error` 取 `message`，其它 `String()`。
 * 注意只收这 4 处同名定义；其余 `instanceof Error` 多是行内一行转换，不必都改成这里。
 */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
