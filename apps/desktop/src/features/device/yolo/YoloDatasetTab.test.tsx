import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import type { YoloSettingsPanelProps } from '@/features/device/yolo/YoloSettingsPanel';
import { YoloDatasetTab } from '@/features/device/yolo/YoloDatasetTab';
import type { ExampleMark } from '@/features/device/yolo/dialog/types';

const mark = (id: string, label: string, sample: boolean): ExampleMark => ({
  id,
  rect: [0, 0, 0.2, 0.2],
  label,
  enabled: true,
  color: '#fff',
  image: 'data:image/png;base64,AA',
  width: 100,
  height: 100,
  sample,
});

function renderTab(marks: ExampleMark[], removeMark: (id: string) => void) {
  const props = {
    marks,
    markLabel: '',
    setMarkLabel: vi.fn(),
    removeMark,
    toggleMark: vi.fn(),
    setMarkClass: vi.fn(),
    selectedMarkId: null,
    onJumpToMark: vi.fn(),
    onClearMarkSelection: vi.fn(),
    classes: [],
    saveActions: null,
    running: false,
  } as unknown as YoloSettingsPanelProps;
  render(<YoloDatasetTab props={props} onStartTraining={vi.fn()} />);
}

it('删除标注类别只删标注框，不连带删除同名样本', () => {
  const removeMark = vi.fn();
  renderTab(
    [mark('a1', '骑马', false), mark('s1', '骑马', true), mark('a2', '宝箱', false)],
    removeMark,
  );
  fireEvent.click(screen.getByRole('button', { name: '删除类别 骑马' }));
  fireEvent.click(screen.getByRole('button', { name: '确认删除类别 骑马' }));
  expect(removeMark.mock.calls.map((call) => call[0] as string)).toEqual(['a1']);
});
