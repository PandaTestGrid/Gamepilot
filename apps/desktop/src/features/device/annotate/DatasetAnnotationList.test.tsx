import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { DatasetAnnotationList } from './DatasetAnnotationList';
import { YoloDatasetTab } from '../yolo/YoloDatasetTab';
import type { YoloSettingsPanelProps } from '../yolo/YoloSettingsPanel';
import type { ExampleMark } from '../yolo/dialog/types';

const mark = (id: string, label = '按钮', patch: Partial<ExampleMark> = {}): ExampleMark => ({
  id, label, sample: false, enabled: true, color: 'var(--brand)', image: 'frame.png',
  width: 100, height: 100, rect: [0, 0, 0.2, 0.2], ...patch,
});
const actions = () => ({
  onJumpToMark: vi.fn(), setMarkClass: vi.fn(), toggleMark: vi.fn(), removeMark: vi.fn(),
});
function tabProps(patch: Partial<YoloSettingsPanelProps> = {}): YoloSettingsPanelProps {
  return {
    ...actions(), marks: [mark('a'), mark('b', '血条')], markLabel: '新增类别',
    setMarkLabel: vi.fn(), onClearMarkSelection: vi.fn(), running: false,
    ...patch,
  } as YoloSettingsPanelProps;
}

describe('DatasetAnnotationList', () => {
  it('uses compact annotation rows without samples or image previews', () => {
    const { container } = render(<DatasetAnnotationList {...actions()}
      marks={[mark('a'), mark('sample', '样本', { sample: true }), mark('legacy', '旧样本', { sample: undefined })]}
      classes={['按钮', '血条']} />);
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByRole('combobox', { name: '标注 1 类别' })).toHaveValue('按钮');
    expect(container.querySelector('img')).toBeNull();
  });

  it('syncs selection, class changes, visibility and explicit deletion to existing callbacks', async () => {
    const user = userEvent.setup();
    const callbacks = actions();
    const { rerender } = render(<DatasetAnnotationList {...callbacks} marks={[mark('a')]}
      classes={['按钮', '血条']} selectedMarkId={null} />);
    await user.click(screen.getByRole('button', { name: '选择标注 1' }));
    expect(callbacks.onJumpToMark).toHaveBeenCalledWith('a');
    await user.selectOptions(screen.getByRole('combobox'), '血条');
    expect(callbacks.setMarkClass).toHaveBeenCalledWith('a', '血条');
    await user.click(screen.getByRole('button', { name: '隐藏标注 1' }));
    expect(callbacks.toggleMark).toHaveBeenCalledWith('a');
    expect(callbacks.removeMark).not.toHaveBeenCalled();
    rerender(<DatasetAnnotationList {...callbacks} marks={[mark('a', '血条', { enabled: false })]}
      classes={['按钮', '血条']} selectedMarkId="a" />);
    expect(screen.getByRole('button', { name: '选择标注 1' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '显示标注 1' })).toHaveAttribute('aria-pressed', 'false');
    await user.click(screen.getByRole('button', { name: '删除标注 1' }));
    expect(callbacks.removeMark).toHaveBeenCalledExactlyOnceWith('a');
  });
});

describe('dataset sidebar', () => {
  it('shows only current-frame rows with all dataset categories and the current new category', async () => {
    const user = userEvent.setup();
    const props = tabProps({ currentFrameMarks: [mark('a')], selectedMarkId: 'a' });
    const { container } = render(<YoloDatasetTab props={props} onStartTraining={vi.fn()} />);
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByRole('listitem')).not.toHaveClass('border-b');
    expect(screen.getByRole('region', { name: '类别' })).not.toHaveClass('border-b');
    expect(screen.getByRole('listbox', { name: '标注类别' })).not.toHaveClass('max-h-80', 'overflow-y-auto');
    expect(screen.getByTestId('yolo-panel-scroll-content')).toHaveClass('flex-1', 'overflow-y-auto');
    expect(screen.queryByTestId('dataset-annotation-b')).not.toBeInTheDocument();
    const categories = screen.getByRole('listbox', { name: '标注类别' });
    expect(within(categories).getAllByRole('option', { name: '血条' }).find((item) => item.tagName === 'BUTTON')!).toBeInTheDocument();
    expect(within(categories).getAllByRole('option', { name: '新增类别' }).find((item) => item.tagName === 'BUTTON')!).toHaveAttribute('aria-selected', 'true');
    expect(within(screen.getByRole('combobox')).getByRole('option', { name: '新增类别' })).toBeInTheDocument();
    await user.click(within(categories).getAllByRole('option', { name: '血条' }).find((item) => item.tagName === 'BUTTON')!);
    expect(props.setMarkLabel).toHaveBeenCalledWith('血条');
    expect(props.onClearMarkSelection).toHaveBeenCalled();
    expect(screen.queryByTestId('yolo-example-clear')).not.toBeInTheDocument();
    expect(container.querySelector('img')).toBeNull();
    expect(screen.queryByRole('button', { name: '智能标注' })).not.toBeInTheDocument();
  });

  it('falls back to marks only when currentFrameMarks is omitted and keeps training/save actions', async () => {
    const user = userEvent.setup();
    const onStartTraining = vi.fn();
    const props = tabProps({ saveActions: <button type="button">保存</button> });
    const { rerender } = render(<YoloDatasetTab props={props} onStartTraining={onStartTraining} />);
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: '开始训练' }));
    expect(onStartTraining).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: '保存' })).toBeInTheDocument();
    rerender(<YoloDatasetTab props={{ ...props, currentFrameMarks: [] }} onStartTraining={onStartTraining} />);
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
    expect(screen.getByRole('button', { name: '开始训练' })).toBeEnabled();
    expect(props.removeMark).not.toHaveBeenCalled();
  });

  it('有标注的类别也能删：先确认，再连同里面的框一起删', async () => {
    const user = userEvent.setup();
    const props = tabProps({ currentFrameMarks: [mark('a'), mark('b', '血条')] });
    render(<YoloDatasetTab props={props} onStartTraining={vi.fn()} />);
    expect(screen.getByRole('button', { name: '删除类别 血条' })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: '删除类别 血条' }));
    expect(props.removeMark).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: '确认删除类别 血条' }));
    expect(props.removeMark).toHaveBeenCalledWith('b');
  });
});
