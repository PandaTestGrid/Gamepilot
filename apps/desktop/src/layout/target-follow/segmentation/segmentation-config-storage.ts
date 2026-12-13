import type { SegmentationRect, SegmentationPrompt, SegmentationExample } from '@/lib/rpc/segmentation';
import { defaultNavigationCategories, getNavigationCategories, validCategories } from './segmentation-categories';
import type { SegmentationConfig } from './use-segmentation-preview';

export const initialSegmentationConfig = (): SegmentationConfig => ({ mode: 'yoloe', textPrompts: [{ label: 'nav-ground', text: '' }], examples: [], conf: .25, categories: defaultNavigationCategories() });
const key = (deviceId: string) => `gamepilot.segmentation.v1:${deviceId}`;
const object = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object';
function rect(value: unknown): value is SegmentationRect {
  return Array.isArray(value) && value.length === 4 && value.every(n => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1) && value[2] > 0 && value[3] > 0 && value[0] + value[2] <= 1.000001 && value[1] + value[3] <= 1.000001;
}
/** Treat disk data as untrusted; never restore inference state or silently drop samples. */
export function loadSegmentationConfig(deviceId: string): { config: SegmentationConfig; error: string | null } {
  try {
    const raw = localStorage.getItem(key(deviceId));
    if (!raw) return { config: initialSegmentationConfig(), error: null };
    const value: unknown = JSON.parse(raw);
    if (!object(value) || !['yoloe', 'semantic'].includes(String(value.mode)) || typeof value.conf !== 'number' || !Number.isFinite(value.conf) || value.conf < .01 || value.conf > 1 || (value.model !== undefined && typeof value.model !== 'string') || !Array.isArray(value.textPrompts) || !value.textPrompts.every(p => object(p) && typeof p.label === 'string' && typeof p.text === 'string') || !Array.isArray(value.examples) || !value.examples.every(e => object(e) && typeof e.label === 'string' && rect(e.rect) && (e.image === undefined || typeof e.image === 'string' && e.image.startsWith('data:image/'))) || (value.exclusions !== undefined && (!Array.isArray(value.exclusions) || value.exclusions.length > 32 || !value.exclusions.every(rect)))) throw new Error('invalid config');
    if (value.categories !== undefined && !validCategories(value.categories)) throw new Error('invalid categories');
    const categories = getNavigationCategories({ categories: value.categories, textPrompts: value.textPrompts as SegmentationPrompt[], examples: value.examples as SegmentationExample[] });
    const known = new Set(categories.map(item => item.id));
    if ([...value.textPrompts as SegmentationPrompt[], ...value.examples as SegmentationExample[]].some(item => item.label && !known.has(item.label))) throw new Error('unknown category');
    return { config: { categories, mode: value.mode as SegmentationConfig['mode'], conf: value.conf, model: value.model, textPrompts: value.textPrompts as SegmentationPrompt[], examples: value.examples as SegmentationExample[], exclusions: value.exclusions }, error: null };
  } catch { return { config: initialSegmentationConfig(), error: '分割配置读取失败，请重新设置' }; }
}
export function saveSegmentationConfig(deviceId: string, config: SegmentationConfig): string | null {
  try { localStorage.setItem(key(deviceId), JSON.stringify(config)); return null; }
  catch { return '分割配置保存失败，存储空间不足或不可用；关闭前请减少参考图'; }
}
