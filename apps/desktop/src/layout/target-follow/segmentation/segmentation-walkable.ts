import type { SegmentationRequest } from '@/lib/rpc/segmentation';
import type { NavigationCategory } from './segmentation-categories';
import { routeCategoryConfig } from './route-category-config';

/** Grouped walkable decision (semantic probabilities and YOLOE instances): the walkable
 * categories form one ground group, low confidence applies to ground only while
 * obstacles keep their own floor. `key` owns the engine-side temporal window. */
export function walkableRequest(categories: readonly NavigationCategory[], key: string): Pick<SegmentationRequest, 'walkable'> {
  const classes = routeCategoryConfig(categories).groundClasses;
  return classes.length ? { walkable: { classes, frames: 3, key, hole: .015 } } : {};
}
