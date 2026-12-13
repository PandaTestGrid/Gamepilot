import { describe, expect, it } from 'vitest';
import { filterApps } from './app-filter';

const apps = [
  { id: 'com.android.settings', name: '设置' },
  { id: 'com.example.game', name: 'Game' },
  { id: 'com.settings.helper', name: '' },
];

describe('filterApps', () => {
  it('searches name and package, name matches first', () => {
    expect(filterApps(apps, 'set').map((app) => app.id)).toEqual(['com.android.settings', 'com.settings.helper']);
    expect(filterApps(apps, '设置').map((app) => app.id)).toEqual(['com.android.settings']);
    expect(filterApps(apps, 'GAME').map((app) => app.id)).toEqual(['com.example.game']);
  });

  it('returns everything for an empty query', () => {
    expect(filterApps(apps, '  ')).toHaveLength(3);
  });
});
