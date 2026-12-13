import { describe, expect, it } from 'vitest';
import { walkableRequest } from './segmentation-walkable';
import type { NavigationCategory } from './segmentation-categories';

const categories: NavigationCategory[] = [
  { id: 'floor', name: '地面', purpose: 'walkable' },
  { id: 'grass', name: '草地', purpose: 'walkable' },
  { id: 'wall', name: '墙', purpose: 'obstacle' },
];

describe('walkableRequest', () => {
  it('groups only explicit walkable categories for semantic models', () => {
    expect(walkableRequest(categories, 'dev')).toEqual({ walkable: { classes: ['floor', 'grass'], frames: 3, key: 'dev', hole: .015 } });
  });
  it('also groups YOLOE ground prompts, but skips category-less configs', () => {
    expect(walkableRequest(categories, 'dev')).toEqual({ walkable: { classes: ['floor', 'grass'], frames: 3, key: 'dev', hole: .015 } });
    expect(walkableRequest([categories[2]!], 'dev')).toEqual({});
  });
});
