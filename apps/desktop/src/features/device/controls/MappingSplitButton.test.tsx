/** 「映射」连体按钮：左半开关 + 右半 ▾ 方案 / 显示提示 / 透明度。 */
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MappingSplitButton } from '@/features/device/controls/MappingSplitButton';
import { useGameProfileStore } from '@/stores/gameProfile.store';
import { useKeyboardMapStore } from '@/stores/keyboardMap.store';
import { useDemoReplayStore } from '@/stores/demoReplay.store';
import { useDemoReviewStore } from '@/stores/demoReview.store';
import { useDemoRecorderStore } from '@/stores/demoRecorder.store';

const replayDirect = vi.fn(() => Promise.resolve());

const profile = (id: string, name: string) => ({
  id,
  name,
  packageName: '',
  note: '',
  joystick: { centerX: 0.2, centerY: 0.8, radius: 0.1 },
  buttons: [],
});

beforeEach(() => {
  localStorage.clear();
  replayDirect.mockClear();
  useDemoReplayStore.setState({ replayDirect, replaying: false });
  useDemoRecorderStore.setState({ running: false });
  useDemoReviewStore.setState({ open: false });
  useKeyboardMapStore.setState({ enabled: false, editing: false, showHints: true, opacity: 0.8 });
  useGameProfileStore.setState({ profiles: [profile('p1', '测试游戏')], activeId: 'p1' });
});

describe('映射连体按钮', () => {
  it('编辑时在映射旁显示文字完成按钮，退出后保留映射开启', () => {
    useKeyboardMapStore.setState({ enabled: true, editing: true });
    render(<MappingSplitButton />);
    const done = screen.getByRole('button', { name: '完成键位编辑' });
    expect(done).toHaveTextContent('完成');
    fireEvent.click(done);
    expect(useKeyboardMapStore.getState().editing).toBe(false);
    expect(useKeyboardMapStore.getState().enabled).toBe(true);
    expect(screen.queryByRole('button', { name: '完成键位编辑' })).toBeNull();
  });
  it('回放直接调用执行入口并关闭菜单，不打开示范复核窗口', () => {
    render(<MappingSplitButton />);
    fireEvent.click(screen.getByRole('button', { name: '映射设置' }));
    fireEvent.click(screen.getByTestId('mapping-demo-review'));
    expect(replayDirect).toHaveBeenCalledOnce();
    expect(useDemoReviewStore.getState().open).toBe(false);
    expect(screen.queryByRole('dialog', { name: '映射设置' })).not.toBeInTheDocument();
  });

  it('录制中禁用菜单回放按钮', () => {
    useDemoRecorderStore.setState({ running: true });
    render(<MappingSplitButton />);
    fireEvent.click(screen.getByRole('button', { name: '映射设置' }));
    expect(screen.getByTestId('mapping-demo-review')).toBeDisabled();
    fireEvent.click(screen.getByTestId('mapping-demo-review'));
    expect(replayDirect).not.toHaveBeenCalled();
  });

  it('回放中禁用重复回放按钮', () => {
    useDemoReplayStore.setState({ replaying: true });
    render(<MappingSplitButton />);
    fireEvent.click(screen.getByRole('button', { name: '映射设置' }));
    expect(screen.getByTestId('mapping-demo-review')).toBeDisabled();
    fireEvent.click(screen.getByTestId('mapping-demo-review'));
    expect(replayDirect).not.toHaveBeenCalled();
  });

  it('左半开关映射，标题随状态变化', () => {
    render(<MappingSplitButton />);
    const toggle = screen.getByRole('button', { name: '映射' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(toggle);
    expect(useKeyboardMapStore.getState().enabled).toBe(true);
    expect(toggle).toHaveAttribute('title', '键盘映射已开启');
  });

  it('右半 ▾ 打开设置菜单：编辑键位 / 方案 / 显示提示 / 透明度', () => {
    render(<MappingSplitButton />);
    fireEvent.click(screen.getByRole('button', { name: '映射设置' }));
    expect(screen.getByRole('dialog', { name: '映射设置' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '新建' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '编辑' })).toBeInTheDocument();
    expect(screen.getByText('方案（游戏档案）')).toBeInTheDocument();
    expect(screen.getByLabelText('显示按键提示')).toBeInTheDocument();
    expect(screen.getByLabelText('映射透明度')).toBeInTheDocument();
  });

  it('菜单里的「编辑」进入编辑模式（并顺手开启映射）', () => {
    render(<MappingSplitButton />);
    fireEvent.click(screen.getByRole('button', { name: '映射设置' }));
    fireEvent.click(screen.getByRole('button', { name: '编辑' }));
    expect(useKeyboardMapStore.getState().enabled).toBe(true);
    expect(useKeyboardMapStore.getState().editing).toBe(true);
  });

  it('菜单里的「新建」创建一个游戏档案并启用映射', () => {
    render(<MappingSplitButton />);
    fireEvent.click(screen.getByRole('button', { name: '映射设置' }));
    fireEvent.click(screen.getByRole('button', { name: '新建' }));
    expect(useGameProfileStore.getState().profiles).toHaveLength(2);
    expect(useGameProfileStore.getState().activeId).toBe(useGameProfileStore.getState().profiles[1]?.id);
    expect(useKeyboardMapStore.getState().enabled).toBe(true);
  });

  it('每个方案名后面有编辑按钮，点它就地改名', () => {
    render(<MappingSplitButton />);
    fireEvent.click(screen.getByRole('button', { name: '映射设置' }));
    fireEvent.click(screen.getByRole('button', { name: '编辑方案名 测试游戏' }));
    const input = screen.getByLabelText('方案名称');
    fireEvent.change(input, { target: { value: '我的方案' } });
    fireEvent.blur(input);
    expect(useGameProfileStore.getState().profiles[0]?.name).toBe('我的方案');
  });

  it('切换显示提示与透明度写回 store', () => {
    render(<MappingSplitButton />);
    fireEvent.click(screen.getByRole('button', { name: '映射设置' }));
    fireEvent.click(screen.getByLabelText('显示按键提示'));
    expect(useKeyboardMapStore.getState().showHints).toBe(false);
    fireEvent.change(screen.getByLabelText('映射透明度'), { target: { value: '50' } });
    expect(useKeyboardMapStore.getState().opacity).toBeCloseTo(0.5);
  });

  it('选方案会切换游戏档案并开启映射', () => {
    useGameProfileStore.setState({ profiles: [profile('p1', 'A'), profile('p2', 'B')], activeId: 'p1' });
    render(<MappingSplitButton />);
    fireEvent.click(screen.getByRole('button', { name: '映射设置' }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: /^B/ }));
    expect(useGameProfileStore.getState().activeId).toBe('p2');
    expect(useKeyboardMapStore.getState().enabled).toBe(true);
  });
});
