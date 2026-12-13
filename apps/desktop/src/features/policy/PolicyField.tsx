/**
 * 策略详情的字段外壳：10px 标签 + 控件，右栏里一行一组。
 *
 * 只做排版与输入框样式，不碰参数逻辑 —— 识别条件 / 动作 / 控制与限制三种编辑器共用同一套字段高度，
 * 右栏拖窄时也不会各写一套间距。
 */
import { type ReactNode } from 'react';

export const POLICY_INPUT_CLS =
  'h-6 w-full rounded-sm border border-line bg-canvas px-1.5 text-badge text-fg focus:border-brand focus:outline-none';

export function PolicyField({
  id,
  label,
  children,
}: {
  readonly id: string;
  readonly label: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div className="space-y-0.5">
      <label htmlFor={id} className="text-[10px] text-faint">
        {label}
      </label>
      {children}
    </div>
  );
}
