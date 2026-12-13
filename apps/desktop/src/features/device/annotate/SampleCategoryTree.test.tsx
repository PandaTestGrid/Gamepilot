import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { SampleCategoryTree } from '@/features/device/annotate/SampleCategoryTree';
import type { YoloSettingsPanelProps } from '@/features/device/yolo/YoloSettingsPanel';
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

it('删除样本类别只删样本，不连带删除同名标注框', () => {
  const setMarks = vi.fn();
  const props = {
    marks: [mark('s1', '骑马', true), mark('a1', '骑马', false), mark('s2', '宝箱', true)],
    markLabel: '',
    label: '目标',
    setMarkLabel: vi.fn(),
    onClearMarkSelection: vi.fn(),
    refsDirtyRef: { current: false },
    setMarks,
    selectedMarkId: null,
    onJumpToMark: vi.fn(),
    toggleMark: vi.fn(),
    removeMark: vi.fn(),
  } as unknown as YoloSettingsPanelProps;
  render(<SampleCategoryTree props={props} />);
  fireEvent.click(screen.getByRole('button', { name: '删除类别 骑马' }));
  fireEvent.click(screen.getByRole('button', { name: '确认删除类别 骑马' }));
  const update = setMarks.mock.calls[0]?.[0] as (current: ExampleMark[]) => ExampleMark[];
  expect(update(props.marks).map((item) => item.id)).toEqual(['a1', 's2']);
});
