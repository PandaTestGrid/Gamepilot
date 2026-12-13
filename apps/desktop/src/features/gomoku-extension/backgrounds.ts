/** 面板背景：插画（淡色装饰图居右下）或背景图（铺满整个面板），图片内置三张。 */
import ink from './assets/ink.jpg';
import sakura from './assets/sakura.jpg';
import shogi from './assets/shogi.jpg';

export type BackgroundMode = 'off' | 'illustration' | 'wallpaper';
export type BackgroundId = 'sakura' | 'shogi' | 'ink';

export interface PanelBackground {
  mode: BackgroundMode;
  image: BackgroundId;
}

export const BACKGROUNDS: readonly { id: BackgroundId; name: string; src: string }[] = [
  { id: 'sakura', name: '樱花', src: sakura },
  { id: 'shogi', name: '棋局', src: shogi },
  { id: 'ink', name: '水墨', src: ink },
];

export const BACKGROUND_MODES: readonly { id: BackgroundMode; name: string }[] = [
  { id: 'off', name: '无' },
  { id: 'illustration', name: '插画' },
  { id: 'wallpaper', name: '背景图' },
];

export const DEFAULT_BACKGROUND: PanelBackground = { mode: 'off', image: 'sakura' };

/** 读取存档；字段不合法就回到默认值（不影响其它设置）。 */
export function parseBackground(value: unknown): PanelBackground {
  if (!value || typeof value !== 'object') return DEFAULT_BACKGROUND;
  const record = value as Record<string, unknown>;
  const mode = BACKGROUND_MODES.find((item) => item.id === record.mode)?.id ?? DEFAULT_BACKGROUND.mode;
  const image = BACKGROUNDS.find((item) => item.id === record.image)?.id ?? DEFAULT_BACKGROUND.image;
  return { mode, image };
}

export function backgroundSource(id: BackgroundId): string {
  return (BACKGROUNDS.find((item) => item.id === id) ?? BACKGROUNDS[0]!).src;
}
