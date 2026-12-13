/**
 * 示例行下方的「该框类别」输入（失焦/回车保存）。
 *
 * 用 defaultValue + 父级 key 重挂载：外部改名后能刷新，又不用在 effect 里同步 state。
 */
import type { ReactNode } from 'react';

export function MarkClassField({
  id,
  index,
  label,
  onCommit,
}: {
  readonly id: string;
  readonly index: number;
  readonly label: string;
  readonly onCommit: (next: string) => void;
}): ReactNode {
  return (
    <input
      data-testid={`yolo-mark-class-${id}`}
      aria-label={`示例 ${index + 1} 类别`}
      defaultValue={label}
      title="这个框的类别（可不同于识别器名；同图可多类）"
      onBlur={(event) => {
        const next = event.target.value.trim();
        if (next && next !== label) {
          onCommit(next);
        }
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.currentTarget.blur();
        }
      }}
      className="mt-0.5 h-5 w-11 rounded-sm border border-line bg-canvas px-1 text-center text-[10px] text-fg focus:border-brand focus:outline-none"
    />
  );
}
