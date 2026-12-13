import type { NavigationCategory } from './segmentation-categories';

/** Only explicit purposes confer passability; display names and model guesses do not. */
export function routeCategoryConfig(categories: readonly NavigationCategory[]): { groundClasses: string[]; blockedClasses: string[] } {
  return {
    groundClasses: categories.filter(category => category.purpose === 'walkable').map(category => category.id),
    blockedClasses: categories.filter(category => category.purpose === 'obstacle' || category.purpose === 'dynamic' || category.purpose === 'danger').map(category => category.id),
  };
}
