import { describe, expect, it } from 'vitest';
import { navigationActionIssues } from './policy-navigation';
import { policySkillSummary } from './policy-summary';
import { policyParamIssues } from './policy-config';

const locate = { type: 'nav_locate', map_id: 'a'.repeat(32), timeout_ms: 10000, tracking: { roi: [0.1, 0.1, 0.2, 0.2], anchor: [0.5, 0.5], scale: 1, rotating: false, minScore: 0.65 } };
const move = { ...locate, type: 'nav_move_to', waypoint_id: 'target', joystick: { center: [0.2, 0.8], radius: 0.1 }, follow: { tolerance: 12, lookahead: 30, stuckSeconds: 5, maxSeconds: 120, steeringMode: 'north-up', directionOffset: 0 }, calibrated: true };
describe('navigation action preflight', () => {
  it('accepts explicit native configurations', () => {
    expect(navigationActionIssues(locate)).toEqual([]);
    expect(navigationActionIssues(move)).toEqual([]);
  });
  it('rejects incomplete drafts and unconfirmed direction', () => {
    expect(navigationActionIssues({ type: 'nav_move_to' })).toContain('请先验证摇杆方向并确认校准');
    expect(navigationActionIssues({ ...move, calibrated: false })).toContain('请先验证摇杆方向并确认校准');
  });
  it('requires actual facing ROI for camera-relative steering', () => {
    const action = { ...move, follow: { ...move.follow, steeringMode: 'camera-relative' } };
    expect(navigationActionIssues(action)).toContain('相机相对模式需要地图中已保存的有效朝向 ROI');
    expect(navigationActionIssues({ ...action, facing: { roi: [0, 0, 0.2, 0.2] } })).toEqual([]);
  });
  it('rejects out-of-frame geometry, unsupported rotation and native bounds', () => {
    expect(navigationActionIssues({ ...locate, tracking: { ...locate.tracking, roi: [0.9, 0, 0.2, 1], rotating: true, scale: 9 } }).length).toBeGreaterThan(0);
    expect(navigationActionIssues({ ...move, joystick: { center: [0, 0], radius: 0.1 }, grid_size: 33, margin: 1.5, timeout_ms: 600001 }).length).toBe(3);
  });
  it('leaves aspect-dependent joystick containment to the engine', () => {
    expect(navigationActionIssues({ ...move, joystick: { center: [0.05, 0.5], radius: 0.1 } })).toEqual([]);
  });
  it('mirrors the strict policy facing wrapper rather than silently clamping', () => {
    const facing = { roi: [0, 0, 0.2, 0.2], radius: 0.06, offset: 180, tolerance: 200, min_area: 4, color: [0, 128, 255] };
    expect(navigationActionIssues({ ...move, facing })).toEqual([]);
    for (const patch of [{ radius: 0.01 }, { offset: 270 }, { tolerance: 1.5 }, { min_area: 1 }, { color: [0, 1.5, 255] }, { offset: Infinity }, { unknown: true }, { roiPolygon: [], polygon: [] }]) {
      expect(navigationActionIssues({ ...move, facing: { ...facing, ...patch } })).toContain('相机相对模式需要地图中已保存的有效朝向 ROI');
    }
  });
  it('summarizes navigation without falling back to raw action types', () => {
    expect(policySkillSummary(locate)).toContain('定位角色');
    expect(policySkillSummary({ ...move, calibrated: false })).toContain('未校准');
  });
  it('blocks running an incomplete skill draft', () => {
    expect(policyParamIssues({ version: 1, name: '', meta: {}, root: { id: 'nav', type: 'skill', label: '', claim: [], params: { action: { type: 'nav_move_to' } }, children: [] } }).length).toBeGreaterThan(0);
  });
});
