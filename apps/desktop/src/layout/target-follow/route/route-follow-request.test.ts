import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildRouteFollow } from './route-follow-request';
import { loadSegmentationConfig } from '../segmentation/segmentation-config-storage';
import type { SegmentationConfig } from '../segmentation/use-segmentation-preview';

vi.mock('../segmentation/segmentation-config-storage', () => ({ loadSegmentationConfig: vi.fn() }));
afterEach(() => vi.clearAllMocks());

const config = (over: Partial<SegmentationConfig> = {}): SegmentationConfig => ({
  mode: 'yoloe', conf: .25, textPrompts: [{ label: 'nav-ground', text: 'stone ground' }], examples: [],
  categories: [{ id: 'nav-ground', name: '地面', purpose: 'walkable' }, { id: 'wall', name: '墙', purpose: 'obstacle' }, { id: 'npc', name: '行人', purpose: 'dynamic' }, { id: 'sky', name: '天空', purpose: 'ignore' }],
  ...over,
});
const load = (value: SegmentationConfig, error: string | null = null) => vi.mocked(loadSegmentationConfig).mockReturnValue({ config: value, error });

describe('buildRouteFollow', () => {
  it('refuses to run without a feet marker instead of defaulting one', () => {
    load(config());
    expect(buildRouteFollow('d', null, 'segmentation')).toEqual({ error: '请先在深度预览中标记人物起点' });
    expect(loadSegmentationConfig).not.toHaveBeenCalled();
  });
  it('passes the user configuration through and derives ground/blocked from purposes', () => {
    load(config({ exclusions: [[.1, .1, .2, .2]] }));
    const built = buildRouteFollow('dev', [.4, .9], 'segmentation');
    if (!('routeFollow' in built)) throw new Error(built.error);
    const { routeFollow } = built;
    expect(routeFollow.feet).toEqual([.4, .9]);
    expect(routeFollow.groundClasses).toEqual(['nav-ground']);
    expect(routeFollow.blockedClasses).toEqual(['wall', 'npc']);
    expect(routeFollow.segmentation).toMatchObject({ mode: 'yoloe', conf: .25, exclusions: [[.1, .1, .2, .2]], textPrompts: [{ label: 'nav-ground', text: 'stone ground' }] });
    // Only the request fields; UI-only config such as categories never reaches the engine.
    expect(routeFollow.segmentation).not.toHaveProperty('categories');
    expect(routeFollow.groundSource).toBe('segmentation');
    expect(routeFollow.segmentation?.walkable).toMatchObject({ classes: ['nav-ground'], key: 'route:dev' });
  });
  it.each([
    ['a storage error', config(), '分割配置读取失败，请重新设置', '分割配置读取失败，请重新设置'],
    ['no walkable category', config({ categories: [{ id: 'wall', name: '墙', purpose: 'obstacle' }] }), null, '请先在分割配置中设置可通行类别'],
    ['an empty YOLOE prompt', config({ textPrompts: [{ label: 'nav-ground', text: '  ' }] }), null, '请先配置分割地面类别'],
  ])('refuses with %s', (_name, value, storageError, message) => {
    load(value, storageError);
    expect(buildRouteFollow('d', [.5, .9], 'segmentation')).toEqual({ error: message });
  });
  it('semantic models need no prompts and send none', () => {
    load(config({ mode: 'semantic', textPrompts: [], examples: [] }));
    const built = buildRouteFollow('d', [.5, .9], 'segmentation');
    if (!('routeFollow' in built)) throw new Error(built.error);
    expect(built.routeFollow.segmentation).toMatchObject({ mode: 'semantic', textPrompts: [], examples: [] });
  });

  it('geometry needs no segmentation configuration and never reads it', () => {
    vi.mocked(loadSegmentationConfig).mockImplementation(() => { throw new Error('must not be read'); });
    expect(buildRouteFollow('d', [.4, .9], 'geometry')).toEqual({ routeFollow: { feet: [.4, .9], groundSource: 'geometry' } });
    expect(loadSegmentationConfig).toHaveBeenCalledTimes(0);
  });
  it('geometry still refuses to run without a marked start', () => {
    expect(buildRouteFollow('d', null, 'geometry')).toEqual({ error: '请先在深度预览中标记人物起点' });
  });
  it('fused asks the model only for obstacles and sends no walkable grouping or ground classes', () => {
    load(config({ textPrompts: [{ label: 'nav-ground', text: 'stone ground' }, { label: 'wall', text: 'wall' }, { label: 'npc', text: 'person' }] }));
    const built = buildRouteFollow('d', [.4, .9], 'fused');
    if (!('routeFollow' in built)) throw new Error(built.error);
    expect(built.routeFollow).toMatchObject({ groundSource: 'fused', blockedClasses: ['wall', 'npc'] });
    expect(built.routeFollow).not.toHaveProperty('groundClasses');
    expect(built.routeFollow.segmentation).not.toHaveProperty('walkable');
    expect(built.routeFollow.segmentation?.textPrompts.map(item => item.label)).toEqual(['wall', 'npc']);   // not the ground
  });
  it('fused needs no walkable category at all', () => {
    load(config({ categories: [{ id: 'wall', name: '墙', purpose: 'obstacle' }], textPrompts: [{ label: 'wall', text: 'wall' }] }));
    const built = buildRouteFollow('d', [.4, .9], 'fused');
    expect('routeFollow' in built).toBe(true);
  });
  it('fused is refused without an obstacle category, and says which one is missing', () => {
    load(config({ categories: [{ id: 'nav-ground', name: '地面', purpose: 'walkable' }] }));
    expect(buildRouteFollow('d', [.4, .9], 'fused')).toEqual({ error: '请先在分割配置中设置障碍类别' });
  });
  it('fused is refused when the obstacle categories have neither a prompt nor a sample', () => {
    load(config());                                            // the default config prompts only the ground
    expect(buildRouteFollow('d', [.4, .9], 'fused')).toEqual({ error: '请先配置分割障碍类别' });
  });
  it('segmentation still takes its ground from the model, with the walkable grouping', () => {
    load(config());
    const built = buildRouteFollow('d', [.4, .9], 'segmentation');
    if (!('routeFollow' in built)) throw new Error(built.error);
    expect(built.routeFollow.groundClasses).toEqual(['nav-ground']);
    expect(built.routeFollow.segmentation).toHaveProperty('walkable');
  });
  it('defaults to geometry, which needs no segmentation configuration', () => {
    vi.mocked(loadSegmentationConfig).mockImplementation(() => { throw new Error('must not be read'); });
    expect(buildRouteFollow('d', [.4, .9])).toEqual({ routeFollow: { feet: [.4, .9], groundSource: 'geometry' } });
  });
});
