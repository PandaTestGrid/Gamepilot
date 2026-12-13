import { expect, it } from 'vitest';
import { routeCategoryConfig } from './route-category-config';

it('uses stable category IDs and explicit purposes, never English or display-name guesses', () => {
  expect(routeCategoryConfig([
    { id: 'stone-steps', name: '自定义台阶', purpose: 'walkable' },
    { id: 'solid-1', name: 'road', purpose: 'obstacle' },
    { id: 'actor-2', name: '动态角色', purpose: 'dynamic' },
    { id: 'hazard-3', name: '危险区', purpose: 'danger' },
    { id: 'road', name: '地面', purpose: 'ignore' },
  ])).toEqual({ groundClasses: ['stone-steps'], blockedClasses: ['solid-1', 'actor-2', 'hazard-3'] });
});

it('does not infer ground when no purposes or only ignored classes are configured', () => {
  expect(routeCategoryConfig([])).toEqual({ groundClasses: [], blockedClasses: [] });
  expect(routeCategoryConfig([{ id: 'floor', name: 'ground', purpose: 'ignore' }])).toEqual({ groundClasses: [], blockedClasses: [] });
});
