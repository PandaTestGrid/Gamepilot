import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { AppStepFields } from './AppStepFields';
import { flowModuleGroupsForDevice, flowStepTitle } from '@/lib/flow/flow-step-meta';
it('commits operation and identifier and warns for force stop', () => {
  const patch = vi.fn();
  render(<AppStepFields params={{ operation: 'stop', identifier: '' }} onPatch={patch} />);
  expect(screen.getByRole('button', { name: '关闭' })).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(screen.getByRole('button', { name: '重启' }));
  expect(patch).toHaveBeenCalledWith({ operation: 'restart' });
  const input = screen.getByLabelText('应用标识');
  fireEvent.change(input, { target: { value: 'com.example.app' } });
  fireEvent.blur(input);
  expect(patch).toHaveBeenCalledWith({ identifier: 'com.example.app', appName: '' });
  expect(screen.getByText('关闭会终止设备上该应用的所有窗口')).toBeInTheDocument();
});
it('exposes app module only on mobile targets and summarizes action', () => {
  for (const kind of ['android', 'emulator', 'ios'] as const) expect(flowModuleGroupsForDevice(kind).flatMap((group) => group.items).some((item) => item.type === 'app')).toBe(true);
  expect(flowModuleGroupsForDevice('windows').flatMap((group) => group.items).some((item) => item.type === 'app')).toBe(false);
  expect(flowStepTitle({ id: 'a', type: 'app', params: { operation: 'launch', identifier: 'com.example.app' } })).toBe('应用 · 启动 · com.example.app');
});
