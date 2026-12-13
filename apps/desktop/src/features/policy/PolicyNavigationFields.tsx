/** Saved-map navigation configuration. This form never sends device input. */
import { useEffect, useId, useState, type ReactNode } from 'react';
import { PolicyField } from './PolicyField';
import { asPolicyRecord } from '@/lib/policy/policy-model';
import { navigationActionIssues, validNavigationFacing } from '@/lib/policy/policy-navigation';
import { listNavMaps, loadNavMap, type NavMap, type NavMapSummary } from '@/lib/rpc/nav';

const INPUT = 'h-6 min-w-0 w-full rounded-sm border border-line bg-canvas px-1.5 text-badge text-fg focus:border-brand focus:outline-none';
const text = (value: unknown): string => typeof value === 'string' ? value : '';
const numeric = (value: unknown): number | string => typeof value === 'number' ? value : '';
const vector = (value: unknown): readonly unknown[] => Array.isArray(value) ? value : [];
export function PolicyNavigationFields({ action, onChange }: {
  readonly action: Readonly<Record<string, unknown>>;
  readonly onChange: (action: Record<string, unknown>) => void;
}): ReactNode {
  const id = useId();
  const [maps, setMaps] = useState<readonly NavMapSummary[]>([]);
  const [loaded, setLoaded] = useState<NavMap | null>(null);
  const [error, setError] = useState('');
  const mapId = text(action.map_id);
  const map = loaded?.id === mapId ? loaded : null;
  const moving = action.type === 'nav_move_to';
  const tracking = asPolicyRecord(action.tracking) ?? {};
  const joystick = asPolicyRecord(action.joystick) ?? {};
  const follow = asPolicyRecord(action.follow) ?? {};
  useEffect(() => {
    let active = true;
    void listNavMaps().then(result => { if (active) setMaps(result.maps); }).catch(() => { if (active) setError('地图列表加载失败'); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    let active = true;
    if (mapId) void loadNavMap(mapId).then(result => { if (active) { setLoaded(result.map); setError(''); } }).catch(() => { if (active) { setLoaded(null); setError('地图加载失败或已删除'); } });
    return () => { active = false; };
  }, [mapId]);
  // Every configuration edit invalidates the user's direction confirmation.
  const patch = (next: Record<string, unknown>): void => onChange({ ...action, ...next, ...(moving ? { calibrated: false } : {}) });
  const section = (key: string, field: string, value: unknown): void => patch({ [key]: { ...(asPolicyRecord(action[key]) ?? {}), [field]: value } });
  const numberField = (label: string, value: unknown, change: (value: number | string) => void, min?: number, max?: number): ReactNode => (
    <PolicyField key={label} id={`${id}-${label}`} label={label}>
      <input aria-label={label} type="number" step="any" min={min} max={max} value={numeric(value)} className={INPUT}
        onChange={event => change(event.target.value === '' ? '' : Number(event.target.value))} />
    </PolicyField>
  );
  const vectorFields = (key: string, field: string, labels: readonly string[], value: unknown): ReactNode => (
    <div className="grid grid-cols-2 gap-1">
      {labels.map((label, index) => numberField(label, vector(value)[index], next => {
        const values = labels.map((_, position) => position === index ? next : vector(value)[position] ?? '');
        section(key, field, values);
      }, 0, 1))}
    </div>
  );
  const issues = navigationActionIssues(action);
  const missingMap = mapId && maps.length > 0 && !maps.some(item => item.id === mapId);
  const missingWaypoint = map && text(action.waypoint_id) && !map.waypoints.some(item => item.id === action.waypoint_id);
  return <div className="space-y-1.5 bg-canvas" data-testid="policy-navigation-fields">
    <PolicyField id={`${id}-map`} label="地图">
      <select aria-label="导航地图" value={mapId} className={INPUT} onChange={event => {
        const next: Record<string, unknown> = { ...action, map_id: event.target.value, ...(moving ? { waypoint_id: '', calibrated: false } : {}) };
        delete next.facing;
        onChange(next);
      }}>
        <option value="">选择地图</option>
        {mapId && !maps.some(item => item.id === mapId) ? <option value={mapId}>{mapId}（未找到）</option> : null}
        {maps.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
    </PolicyField>
    {moving ? <PolicyField id={`${id}-waypoint`} label="路点">
      <select aria-label="导航路点" value={text(action.waypoint_id)} className={INPUT} disabled={!map} onChange={event => patch({ waypoint_id: event.target.value })}>
        <option value="">选择路点</option>
        {missingWaypoint ? <option value={text(action.waypoint_id)}>路点已删除</option> : null}
        {map?.waypoints.map(point => <option key={point.id} value={point.id}>{point.name}</option>)}
      </select>
    </PolicyField> : null}
    {vectorFields('tracking', 'roi', ['ROI X', 'ROI Y', 'ROI 宽', 'ROI 高'], tracking.roi)}
    {vectorFields('tracking', 'anchor', ['角色锚点 X', '角色锚点 Y'], tracking.anchor)}
    <div className="grid grid-cols-2 gap-1">
      {numberField('地图比例', tracking.scale, value => section('tracking', 'scale', value), 0.1, 8)}
      {numberField('匹配阈值', tracking.minScore, value => section('tracking', 'minScore', value), 0.5, 1)}
    </div>
    <label className="flex min-h-6 items-center gap-1.5 text-badge text-dim">
      <input type="checkbox" checked={tracking.rotating === false} onChange={event => section('tracking', 'rotating', !event.target.checked)} />固定朝北的小地图
    </label>
    {moving ? <>
      {vectorFields('joystick', 'center', ['摇杆中心 X', '摇杆中心 Y'], joystick.center)}
      {numberField('摇杆半径', joystick.radius, value => section('joystick', 'radius', value), 0.01, 0.25)}
      <PolicyField id={`${id}-steering`} label="方向模式">
        <select aria-label="方向模式" value={text(follow.steeringMode)} className={INPUT} onChange={event => {
          const next: Record<string, unknown> = { ...action, follow: { ...follow, steeringMode: event.target.value }, calibrated: false };
          if (event.target.value === 'camera-relative' && map?.facing) onChange({ ...next, facing: map.facing });
          else { delete next.facing; onChange(next); }
        }}>
          <option value="">选择方向模式</option>
          <option value="north-up">固定朝北（摇杆上推为北）</option>
          <option value="camera-relative" disabled={!validNavigationFacing(map?.facing)}>相机相对（已保存朝向）</option>
        </select>
      </PolicyField>
      {follow.steeringMode === 'camera-relative' ? <button type="button" className={`${INPUT} text-left`} disabled={!map?.facing} onClick={() => patch({ facing: map?.facing })}>载入地图朝向配置</button> : null}
      <div className="grid grid-cols-2 gap-1">
        {(['tolerance', 'lookahead', 'stuckSeconds', 'maxSeconds', 'directionOffset'] as const).map((key, index) => numberField(['到达容差', '前视距离', '受阻时限（秒）', '行走时限（秒）', '方向偏移（度）'][index]!, follow[key], value => section('follow', key, value)))}
        {numberField('避障边距', action.margin, value => patch({ margin: value }))}
        {numberField('网格大小', action.grid_size, value => patch({ grid_size: value }))}
      </div>
      <label className="flex min-h-6 items-center gap-1.5 text-badge text-fg">
        <input aria-label="已验证摇杆方向" type="checkbox" checked={action.calibrated === true} onChange={event => onChange({ ...action, calibrated: event.target.checked })} />已验证摇杆方向
      </label>
    </> : null}
    {numberField('导航超时（毫秒）', action.timeout_ms, value => patch({ timeout_ms: value }), 1)}
    {(error || missingMap || missingWaypoint) ? <p role="alert" className="text-badge text-failed">{error || (missingMap ? '所选地图已删除' : '所选路点已删除')}</p> : null}
    {issues.length ? <p role="status" className="text-badge text-failed">{issues[0]}</p> : null}
  </div>;
}
