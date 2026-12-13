import { fireEvent, render, screen, within } from '@testing-library/react';
import { createPortal } from 'react-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import { AndroidMoreMenu } from './AndroidMoreMenu';
import { useSessionStore } from '@/stores/session.store';
vi.mock('@tauri-apps/api/webview', () => ({ getCurrentWebview: () => ({ onDragDropEvent: vi.fn(() => Promise.resolve(() => undefined)) }) }));
beforeEach(() => useSessionStore.setState({ ready: { a: true } }));
it('uses one vertical more entry with labelled Android actions and outside dismissal', () => {
  render(<AndroidMoreMenu deviceId="a" deviceName="手机" kind="android" />);
  const trigger = screen.getByRole('button', { name: '更多画面工具' });
  expect(screen.queryByRole('menu')).toBeNull();
  fireEvent.click(trigger);
  const menu = screen.getByRole('menu');
  expect(trigger).toHaveAttribute('aria-expanded', 'true');
  for (const name of ['启动应用', '安装 APK', '增大音量', '减小音量', '关闭手机屏幕']) expect(within(menu).getByRole('menuitem', { name })).toBeInTheDocument();
  expect(within(menu).queryByRole('menuitem', { name: '创建虚拟副屏' })).toBeNull();
  fireEvent.keyDown(menu, { key: 'ArrowDown' });
  expect(within(menu).getByRole('menuitem', { name: '启动应用' })).toHaveFocus();
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('menu')).toBeNull();
});
it('does not expose Android extras on other platforms', () => {
  render(<AndroidMoreMenu deviceId="a" deviceName="窗口" kind="windows" />);
  expect(screen.queryByRole('button')).toBeNull();
  expect(screen.queryByRole('menu')).toBeNull();
});
it('puts tools that do not fit into the same more menu', () => {
  render(<AndroidMoreMenu deviceId="a" deviceName="手机" kind="android" extra={<><button>控制</button><button>OCR</button></>} />);
  fireEvent.click(screen.getByRole('button', { name: '更多画面工具' }));
  const menu = screen.getByRole('menu');
  expect(within(menu).getByRole('button', { name: '控制' })).toBeVisible();
  expect(within(menu).getByRole('button', { name: 'OCR' })).toBeVisible();
  expect(within(menu).getByRole('menuitem', { name: '启动应用' })).toBeInTheDocument();
});
it('renders the extra tools even without an Android device', () => {
  render(<AndroidMoreMenu deviceId="a" deviceName="窗口" kind="windows" extra={<button>OCR</button>} />);
  fireEvent.click(screen.getByRole('button', { name: '更多画面工具' }));
  const menu = screen.getByRole('menu');
  expect(within(menu).getByRole('button', { name: 'OCR' })).toBeVisible();
  expect(within(menu).queryByRole('menuitem', { name: '启动应用' })).toBeNull();
});

it('stays open while a nested portal menu is used', () => {
  render(<AndroidMoreMenu deviceId="a" deviceName="手机" kind="android" extra={<>{createPortal(<div role="dialog" aria-label="映射设置"><button>编辑</button></div>, document.body)}</>} />);
  fireEvent.click(screen.getByRole('button', { name: '更多画面工具' }));
  fireEvent.pointerDown(screen.getByRole('button', { name: '编辑' }));
  expect(screen.getByRole('menu', { name: '更多画面工具' })).toBeInTheDocument();
  fireEvent.pointerDown(document.body);
  expect(screen.queryByRole('menu')).toBeNull();
});
