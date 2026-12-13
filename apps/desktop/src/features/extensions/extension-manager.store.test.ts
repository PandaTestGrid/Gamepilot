import { beforeEach, expect, it, vi } from 'vitest';

const key = 'gamepilot.extension-manager.v1';
async function store() {
  vi.resetModules();
  return (await import('./extension-manager.store')).useExtensionManager;
}
beforeEach(() => { localStorage.clear(); });

it('defaults to a closed left manager', async () => {
  const manager = await store();
  expect(manager.getState()).toMatchObject({ open: false, side: 'left' });
});

it.each(['{invalid', 'null', '[]', '{"open":"true","side":"bottom"}', '{"open":1,"side":42}'])('safely handles malformed preferences %s', async (value) => {
  localStorage.setItem(key, value);
  const manager = await store();
  expect(manager.getState()).toMatchObject({ open: false, side: 'left' });
});

it('persists show, side changes, and hide without losing the preferred side', async () => {
  const manager = await store();
  manager.getState().show('right');
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ open: true, side: 'right' });
  manager.getState().hide();
  expect(manager.getState()).toMatchObject({ open: false, side: 'right' });
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ open: false, side: 'right' });
  manager.getState().show();
  expect(manager.getState()).toMatchObject({ open: true, side: 'right' });
  manager.getState().setSide('left');
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ open: true, side: 'left' });
  manager.getState().hide();
  manager.getState().setSide('right');
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ open: false, side: 'right' });
  const restored = await store();
  expect(restored.getState()).toMatchObject({ open: false, side: 'right' });
});

it('restores an open right manager preference', async () => {
  localStorage.setItem(key, JSON.stringify({ open: true, side: 'right' }));
  expect((await store()).getState()).toMatchObject({ open: true, side: 'right' });
});
