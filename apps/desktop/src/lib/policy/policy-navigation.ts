/** Side-effect-free navigation action preflight, mirroring the native navigation contracts. */
import type { NavFollowConfig, NavFollowTracking } from '@/lib/rpc/nav-follow';
import type { NavFacingConfig } from '@/lib/rpc/nav';

export interface PolicyNavigationAction {
  readonly type: 'nav_locate' | 'nav_move_to';
  readonly map_id: string;
  readonly tracking: NavFollowTracking;
  readonly timeout_ms: number;
  readonly waypoint_id?: string;
  readonly joystick?: NavFollowConfig['joystick'];
  readonly follow?: NavFollowConfig['follow'];
  readonly facing?: NavFacingConfig;
  readonly calibrated?: boolean;
  readonly margin?: number;
  readonly grid_size?: number;
}
const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const inRange = (value: unknown, min: number, max: number): value is number => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
const pair = (value: unknown): boolean => Array.isArray(value) && value.length === 2 && value.every(v => inRange(v, 0, 1));
export function validNavigationRoi(value: unknown): boolean {
  if (!Array.isArray(value) || value.length !== 4 || !value.every(v => inRange(v, 0, 1))) return false;
  const [x, y, width, height] = value;
  return width! > 0 && height! > 0 && x! + width! <= 1 && y! + height! <= 1;
}
export function validNavigationFacing(value: unknown): boolean {
  const facing = record(value);
  const allowed = ['color', 'radius', 'offset', 'clockwise', 'tolerance', 'min_area', 'roi', 'arrowRoi', 'anchor', 'roiPolygon', 'polygon'];
  if (Object.keys(facing).some(key => !allowed.includes(key))) return false;
  if ('roiPolygon' in facing && 'polygon' in facing) return false;
  if (!validNavigationRoi(facing.roi)) return false;
  if (facing.anchor != null && !pair(facing.anchor)) return false;
  if (facing.arrowRoi != null && !validNavigationRoi(facing.arrowRoi)) return false;
  if (facing.color != null && (!Array.isArray(facing.color) || facing.color.length !== 3 || !facing.color.every(v => inRange(v, 0, 255) && Number.isInteger(v)))) return false;
  // Policy actions use the strict facing wrapper, not the legacy parser's clamps.
  for (const [key, min, max] of [['radius', 0.06, 0.5], ['offset', -180, 180], ['tolerance', 1, 200], ['min_area', 4, 5000]] as const) {
    if (facing[key] !== undefined && !inRange(facing[key], min, max)) return false;
  }
  for (const key of ['tolerance', 'min_area'] as const) {
    if (facing[key] !== undefined && !Number.isInteger(facing[key])) return false;
  }
  if (facing.clockwise !== undefined && typeof facing.clockwise !== 'boolean') return false;
  const polygon = facing.roiPolygon ?? facing.polygon;
  if (polygon != null && (!Array.isArray(polygon) || polygon.length < 3 || polygon.length > 256 || !polygon.every(pair))) return false;
  return true;
}
export function navigationActionIssues(action: Readonly<Record<string, unknown>>): string[] {
  const issues: string[] = [];
  if (typeof action.map_id !== 'string' || !/^[a-f0-9]{32}$/.test(action.map_id)) issues.push('请选择已保存的地图');
  const tracking = record(action.tracking);
  if (!validNavigationRoi(tracking.roi)) issues.push('小地图 ROI 必须为画面内非空的归一化区域');
  if (!pair(tracking.anchor)) issues.push('角色锚点必须在 0..1 内');
  if (!inRange(tracking.scale, 0.1, 8)) issues.push('地图比例必须在 0.1..8 内');
  if (!inRange(tracking.minScore, 0.5, 1)) issues.push('匹配阈值必须在 0.5..1 内');
  if (tracking.rotating !== false) issues.push('定位需要固定朝北的小地图');
  if (Object.keys(tracking).some(key => !['roi', 'anchor', 'scale', 'minScore', 'rotating'].includes(key))) issues.push('小地图配置含未知字段');
  if (!inRange(action.timeout_ms, 1, 600_000) || !Number.isInteger(action.timeout_ms)) issues.push('超时必须为 1..600000 毫秒的整数');
  if (action.type !== 'nav_move_to') {
    if (Object.keys(action).some(key => !['type', 'map_id', 'tracking', 'timeout_ms'].includes(key))) issues.push('定位配置含未知字段');
    return issues;
  }
  if (typeof action.waypoint_id !== 'string' || !action.waypoint_id.trim()) issues.push('请选择地图中的路点');
  const joystick = record(action.joystick);
  if (!pair(joystick.center) || !inRange(joystick.radius, 0.01, 0.25)) issues.push('请填写摇杆中心及半径（0.01..0.25）');
  if (Object.keys(joystick).some(key => !['center', 'radius'].includes(key))) issues.push('摇杆配置含未知字段');
  const follow = record(action.follow);
  if (Object.keys(follow).some(key => !['tolerance', 'lookahead', 'stuckSeconds', 'maxSeconds', 'steeringMode', 'directionOffset'].includes(key))) issues.push('行走配置含未知字段');
  for (const [key, label, min, max] of [['tolerance', '到达容差', 2, 200], ['lookahead', '前视距离', 2, 300], ['stuckSeconds', '受阻时限', 1, 30], ['maxSeconds', '行走时限', 1, 600]] as const) {
    if (!inRange(follow[key], min, max)) issues.push(`${label}必须在 ${min}..${max} 内`);
  }
  if (typeof follow.directionOffset !== 'number' || !Number.isFinite(follow.directionOffset)) issues.push('方向偏移必须是有限数字');
  if (follow.steeringMode !== 'north-up' && follow.steeringMode !== 'camera-relative') issues.push('请明确选择摇杆方向模式');
  if ((follow.steeringMode === 'camera-relative' || action.facing !== undefined) && !validNavigationFacing(action.facing)) issues.push('相机相对模式需要地图中已保存的有效朝向 ROI');
  // Radius is normalized to the frame's short side, not separately to X/Y.
  // Only the engine has frame dimensions and can validate circle containment.
  if (action.margin !== undefined && (!inRange(action.margin, 0, 64) || !Number.isInteger(action.margin))) issues.push('避障边距必须为 0..64 的整数');
  if (action.grid_size !== undefined && (!inRange(action.grid_size, 1, 32) || !Number.isInteger(action.grid_size))) issues.push('网格大小必须为 1..32 的整数');
  const allowed = ['type', 'map_id', 'waypoint_id', 'tracking', 'joystick', 'follow', 'facing', 'calibrated', 'margin', 'grid_size', 'timeout_ms'];
  if (Object.keys(action).some(key => !allowed.includes(key))) issues.push('移动配置含未知字段');
  if (action.calibrated !== true) issues.push('请先验证摇杆方向并确认校准');
  return issues;
}
