import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PolicyNavigationFields } from './PolicyNavigationFields';
const api = vi.hoisted(() => ({ list: vi.fn(), load: vi.fn() }));
vi.mock('@/lib/rpc/nav', () => ({ listNavMaps: api.list, loadNavMap: api.load }));
const mapId = 'a'.repeat(32);
const initial = { type: 'nav_move_to', map_id: mapId, waypoint_id: 'point', timeout_ms: 10000, calibrated: true,
  tracking: { roi: [0, 0, 0.2, 0.2], anchor: [0.5, 0.5], scale: 1, minScore: 0.65, rotating: false },
  joystick: { center: [0.2, 0.8], radius: 0.1 }, follow: { steeringMode: 'north-up', tolerance: 12, lookahead: 30, stuckSeconds: 5, maxSeconds: 120, directionOffset: 0 } };
function Form({ action = initial }: { action?: Record<string, unknown> }) {
  const [value, setValue] = useState(action);
  return <PolicyNavigationFields action={value} onChange={setValue} />;
}
beforeEach(() => {
  api.list.mockResolvedValue({ maps: [{ id: mapId, name: '真实地图' }] });
  api.load.mockResolvedValue({ map: { id: mapId, waypoints: [{ id: 'point', name: '真实路点' }], facing: { roi: [0, 0, 0.2, 0.2] } } });
});
describe('PolicyNavigationFields', () => {
  it('loads saved maps and actual waypoints without a JSON editor', async () => {
    render(<Form />);
    expect(await screen.findByRole('option', { name: '真实地图' })).toBeInTheDocument();
    expect(await screen.findByRole('option', { name: '真实路点' })).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });
  it.each(['ROI X', '角色锚点 X', '地图比例', '摇杆中心 X', '摇杆半径', '方向偏移（度）', '避障边距', '网格大小', '导航超时（毫秒）'])('invalidates calibration on %s edits', async label => {
    render(<Form />);
    await screen.findByRole('option', { name: '真实路点' });
    expect(screen.getByLabelText('已验证摇杆方向')).toBeChecked();
    fireEvent.change(screen.getByLabelText(label), { target: { value: '0.15' } });
    expect(screen.getByLabelText('已验证摇杆方向')).not.toBeChecked();
  });
  it('requires explicit steering choice and calibration in a new draft', async () => {
    render(<Form action={{ type: 'nav_move_to' }} />);
    await screen.findByRole('option', { name: '真实地图' });
    expect(screen.getByLabelText('方向模式')).toHaveValue('');
    expect(screen.getByLabelText('已验证摇杆方向')).not.toBeChecked();
    expect(screen.getByLabelText('ROI X')).toHaveValue(null);
  });
  it('loads saved facing only after an explicit camera-relative choice and resets confirmation', async () => {
    render(<Form />);
    await screen.findByRole('option', { name: '真实路点' });
    fireEvent.change(screen.getByLabelText('方向模式'), { target: { value: 'camera-relative' } });
    expect(screen.getByLabelText('已验证摇杆方向')).not.toBeChecked();
    fireEvent.click(screen.getByLabelText('已验证摇杆方向'));
    expect(screen.getByLabelText('已验证摇杆方向')).toBeChecked();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '载入地图朝向配置' }));
    expect(screen.getByLabelText('已验证摇杆方向')).not.toBeChecked();
  });

  it('clears destination and calibration on a map change', async () => {
    render(<Form />);
    await screen.findByRole('option', { name: '真实路点' });
    fireEvent.change(screen.getByLabelText('导航地图'), { target: { value: '' } });
    await waitFor(() => expect(screen.getByLabelText('导航路点')).toHaveValue(''));
    expect(screen.getByLabelText('已验证摇杆方向')).not.toBeChecked();
  });
});
