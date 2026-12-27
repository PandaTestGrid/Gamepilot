import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { ExtensionPanelHost } from './ExtensionPanelHost';
import { waitForMountedExtensionPanel } from '@/lib/window/extension-panel-registry';
import {
  invokeExtension,
  listExtensions,
  loadExtensionView,
  runExtensionAction,
  type ExtensionViewPayload,
} from '@/lib/rpc/extensions';

vi.mock('@/lib/rpc/extensions', () => ({
  listExtensions: vi.fn(),
  loadExtensionView: vi.fn(),
  runExtensionAction: vi.fn(),
  invokeExtension: vi.fn(),
}));

const payload: ExtensionViewPayload = {
  extension: { id: 'e', name: 'E', version: '1.0.0' },
  view: { id: 'main', title: 'Main' },
  ui: {
    type: 'stack',
    children: [
      { type: 'text', text: 'count=0' },
      { type: 'button', label: '加一', action: 'inc' },
      {
        type: 'form',
        action: 'save',
        fields: [{ name: 'name', label: '名称', kind: 'text', value: 'a' }],
      },
    ],
  },
  state: { count: 0 },
};

beforeEach(() => {
  vi.mocked(listExtensions).mockResolvedValue({
    root: '',
    extensions: [{
      id: 'e', name: 'E', version: '1.0.0', enabled: true, installed: true,
      manifestVersion: 2, apiVersion: 1, engines: { gamepilot: '>=0.2.0' },
      platforms: ['windows-x64'], commands: [], views: [payload.view],
      runtime: { type: 'python', status: 'active' },
    }],
  });
  vi.mocked(loadExtensionView).mockResolvedValue(payload);
  vi.mocked(invokeExtension).mockReset();
  vi.mocked(runExtensionAction).mockResolvedValue({
    ...payload,
    ui: {
      type: 'stack',
      children: [
        { type: 'text', text: 'count=1' },
        { type: 'button', label: '加一', action: 'inc' },
        {
          type: 'form',
          action: 'save',
          fields: [{ name: 'name', label: '名称', kind: 'text', value: 'a' }],
        },
      ],
    },
    state: { count: 1 },
  });
});

it('renders web views in an isolated container with the injected bridge', async () => {
  vi.mocked(loadExtensionView).mockResolvedValue({
    extension: payload.extension,
    view: { ...payload.view, kind: 'web' },
    kind: 'web',
    html: '<!doctype html><html><head></head><body><div id="root"></div></body></html>',
    state: null,
  });
  render(<ExtensionPanelHost extensionId="e" panelId="main" />);
  const frame = await screen.findByTitle('Main');
  expect(frame.tagName).toBe('IFRAME');
  expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
  expect(frame.getAttribute('srcdoc')).toContain('window.gamepilot');
  expect(frame.getAttribute('srcdoc')).toContain('"id":"e"');
});

it('renders declarative UI and sends actions with the current state', async () => {
  render(<ExtensionPanelHost extensionId="e" panelId="main" />);
  expect(await screen.findByText('count=0')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '加一' }));
  await waitFor(() =>
    expect(runExtensionAction).toHaveBeenCalledWith('e', 'main', 'inc', {}, { count: 0 }),
  );
  expect(await screen.findByText('count=1')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('名称'), { target: { value: 'b' } });
  fireEvent.submit(screen.getByRole('button', { name: '提交' }).closest('form')!);
  await waitFor(() =>
    expect(runExtensionAction).toHaveBeenLastCalledWith('e', 'main', 'save', { name: 'b' }, { count: 1 }),
  );
});

it('keeps one action in flight for rapid manual clicks, then continues from its updated state', async () => {
  let finish: ((value: ExtensionViewPayload) => void) | undefined;
  vi.mocked(runExtensionAction).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  render(<ExtensionPanelHost extensionId="e" panelId="main" />);
  const button = await screen.findByRole('button', { name: '加一' });
  fireEvent.click(button);
  fireEvent.click(button);
  expect(runExtensionAction).toHaveBeenCalledTimes(1);
  act(() => {
    finish?.({
      ...payload,
      ui: { type: 'stack', children: [{ type: 'text', text: 'count=1' }, { type: 'button', label: '加一', action: 'inc' }] },
      state: { count: 1 },
    });
  });
  const next = await screen.findByRole('button', { name: '加一' });
  fireEvent.click(next);
  await waitFor(() => expect(runExtensionAction).toHaveBeenCalledTimes(2));
  expect(runExtensionAction).toHaveBeenLastCalledWith('e', 'main', 'inc', {}, { count: 1 });
});

it('ignores an old action result after the extension refreshes', async () => {
  let finish: ((value: ExtensionViewPayload) => void) | undefined;
  vi.mocked(runExtensionAction).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  render(<ExtensionPanelHost extensionId="e" panelId="main" />);
  fireEvent.click(await screen.findByRole('button', { name: '加一' }));
  expect(runExtensionAction).toHaveBeenCalledTimes(1);
  act(() => { window.dispatchEvent(new Event('gamepilot:extensions-changed')); });
  await waitFor(() => expect(loadExtensionView).toHaveBeenCalledTimes(2));
  act(() => {
    finish?.({
      ...payload,
      ui: { type: 'stack', children: [{ type: 'text', text: 'stale count=1' }] },
      state: { count: 1 },
    });
  });
  expect(await screen.findByText('count=0')).toBeInTheDocument();
  expect(screen.queryByText('stale count=1')).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('动作失败保留面板、已成功的状态和按钮，下一次操作成功后清除错误', async () => {
  render(<ExtensionPanelHost extensionId="e" panelId="main" registerForAgent />);
  fireEvent.click(await screen.findByRole('button', { name: '加一' }));
  await screen.findByText('count=1');
  vi.mocked(runExtensionAction).mockRejectedValueOnce(new Error('引擎返回错误: UI state too large'));
  fireEvent.click(screen.getByRole('button', { name: '加一' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('UI state too large');
  expect(screen.getByText('count=1')).toBeVisible();
  expect(screen.getByRole('button', { name: '加一' })).toBeEnabled();
  const panel = await waitForMountedExtensionPanel('e', 'main');
  expect(panel.payload.state).toEqual({ count: 1 });
  await act(async () => { await panel.runAction('inc', {}); });
  expect(runExtensionAction).toHaveBeenLastCalledWith('e', 'main', 'inc', {}, { count: 1 });
  expect(loadExtensionView).toHaveBeenCalledOnce();
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
});

it('初次加载失败仍可由等待方重载一次', async () => {
  vi.mocked(loadExtensionView).mockRejectedValueOnce(new Error('加载失败'));
  render(<ExtensionPanelHost extensionId="e" panelId="main" registerForAgent />);
  expect(await screen.findByRole('alert')).toHaveTextContent('加载失败');
  expect(screen.queryByRole('button', { name: '加一' })).toBeNull();
  const panel = await waitForMountedExtensionPanel('e', 'main');
  expect(loadExtensionView).toHaveBeenCalledTimes(2);
  expect(panel.payload.state).toEqual({ count: 0 });
  expect(screen.queryByRole('alert')).toBeNull();
});
