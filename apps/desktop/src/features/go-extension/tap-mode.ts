/**
 * 落子方式：有的游戏点一下就落子，有的要点两下（第一下选中位置、第二下确认）。
 * 自动 = 先点一下，没落下就再点一下确认，成功之后本次运行里都按「点两下」落子。
 */
export type TapMode = 'auto' | 'one' | 'two';

export const TAP_MODES: readonly { id: TapMode; name: string }[] = [
  { id: 'auto', name: '自动' },
  { id: 'one', name: '点一次' },
  { id: 'two', name: '点两次' },
];

export const DEFAULT_TAP_MODE: TapMode = 'auto';

/** 读取存档；不合法就用默认值。 */
export function parseTapMode(value: unknown): TapMode {
  return TAP_MODES.find((mode) => mode.id === value)?.id ?? DEFAULT_TAP_MODE;
}
