export type NavigationPurpose = 'walkable' | 'obstacle' | 'dynamic' | 'danger' | 'ignore';
export interface NavigationCategory { id: string; name: string; purpose: NavigationPurpose }
export const PURPOSES: { id: NavigationPurpose; label: string }[] = [{ id: 'walkable', label: '可通行' }, { id: 'obstacle', label: '固定障碍' }, { id: 'dynamic', label: '动态障碍' }, { id: 'danger', label: '危险区域' }, { id: 'ignore', label: '忽略' }];
export const defaultNavigationCategories = (): NavigationCategory[] => [
  { id: 'nav-ground', name: '地面', purpose: 'walkable' },
  { id: 'nav-ramp', name: '坡道', purpose: 'walkable' },
  { id: 'nav-stairs', name: '楼梯', purpose: 'walkable' },
  { id: 'nav-obstacle', name: '固定障碍', purpose: 'obstacle' },
  { id: 'nav-dynamic', name: '动态障碍', purpose: 'dynamic' },
  { id: 'nav-danger', name: '危险区域', purpose: 'danger' },
];
interface ConfigLike { categories?: NavigationCategory[]; textPrompts: { label: string }[]; examples: { label: string }[] }
/** Legacy labels remain stable IDs so visual samples never lose their association.
 * Legacy names are NOT used to guess navigation purpose; explicit confirmation is required.
 */
export function getNavigationCategories(config: ConfigLike): NavigationCategory[] {
  if (config.categories) return config.categories;
  const labels = [...new Set([...config.textPrompts, ...config.examples].map(item => item.label).filter(Boolean))];
  const legacy = labels.map(label => ({ id: label, name: label, purpose: 'ignore' as const }));
  return [...legacy, ...defaultNavigationCategories().filter(item => !labels.includes(item.id))];
}
export function validCategories(value: unknown): value is NavigationCategory[] {
  if (!Array.isArray(value) || value.length > 100) return false;
  const ids = new Set<string>();
  for (const item of value as unknown[]) {
    if (!item || typeof item !== 'object' || !('id' in item) || typeof item.id !== 'string' || !item.id.trim() || !('name' in item) || typeof item.name !== 'string' || !item.name.trim() || !('purpose' in item) || !PURPOSES.some(p => p.id === item.purpose) || ids.has(item.id)) return false;
    ids.add(item.id);
  }
  return true;
}
