import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SplitYoloTargets } from './SplitYoloTargets';
const { update } = vi.hoisted(() => ({ update: vi.fn() }));
vi.mock('@/stores/session.store', () => ({
  useSessionStore: { getState: () => ({ updateYoloRecognizer: update, error: '已经有同名识别器: 敌人' }) },
}));
beforeEach(() => update.mockReset());
describe('legacy multiclass target conversion', () => {
  it('converts existing material through the atomic split operation', async () => {
    update.mockResolvedValue(true);
    render(<SplitYoloTargets deviceId="device" label="ai_1" />);
    fireEvent.click(screen.getByRole('button', { name: '按类别生成目标' }));
    await waitFor(() => expect(update).toHaveBeenCalledWith('device', 'ai_1', { splitByClass: true }));
    await waitFor(() => expect(screen.getByRole('button')).toBeEnabled());
  });
  it('shows conflicts instead of silently claiming success', async () => {
    update.mockResolvedValue(false);
    render(<SplitYoloTargets deviceId="device" label="ai_1" />);
    fireEvent.click(screen.getByRole('button', { name: '按类别生成目标' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('已经有同名识别器: 敌人');
  });
});
