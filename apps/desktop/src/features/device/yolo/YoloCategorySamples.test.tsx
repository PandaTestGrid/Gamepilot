import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { YoloCategorySamples } from './YoloCategorySamples';
import type { YoloSettingsMark } from './YoloSettingsPanel';

const mark = (id: string, patch: Partial<YoloSettingsMark> = {}): YoloSettingsMark => ({
  id, label: '骑马', enabled: true, color: '#f00', image: 'f.png', width: 100, height: 100, rect: [0, 0, 0.5, 0.5], ...patch,
});

describe('类别里的样本小图', () => {
  it('一格一张小图，不重复显示类别名；只列本类别的样本', () => {
    const onJumpToMark = vi.fn();
    const toggleMark = vi.fn();
    const removeMark = vi.fn();
    render(
      <YoloCategorySamples
        category="骑马"
        marks={[mark('a'), mark('b', { enabled: false }), mark('c', { label: '敌人' }), mark('d', { sample: false })]}
        selectedMarkId="a"
        onJumpToMark={onJumpToMark}
        toggleMark={toggleMark}
        removeMark={removeMark}
        setMarks={vi.fn()}
        refsDirtyRef={{ current: false }}
      />,
    );
    expect(screen.getAllByTestId(/^yolo-mark-thumb-/)).toHaveLength(2);
    expect(screen.queryByText('骑马')).not.toBeInTheDocument();
    expect(screen.getByTestId('yolo-mark-source-a')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('yolo-mark-toggle-b')).not.toBeChecked();
    fireEvent.click(screen.getByTestId('yolo-mark-source-a'));
    fireEvent.click(screen.getByTestId('yolo-mark-toggle-b'));
    fireEvent.click(screen.getByTestId('yolo-mark-remove-a'));
    expect(onJumpToMark).toHaveBeenCalledWith('a');
    expect(toggleMark).toHaveBeenCalledWith('b');
    expect(removeMark).toHaveBeenCalledWith('a');
  });
});
