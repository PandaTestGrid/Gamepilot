import type { GroundSource, TargetRouteFollow } from '@/lib/rpc/nav-target';
import { DEFAULT_GROUND_SOURCE } from './ground-source-storage';
import { loadSegmentationConfig } from '../segmentation/segmentation-config-storage';
import { getNavigationCategories } from '../segmentation/segmentation-categories';
import { routeCategoryConfig } from '../segmentation/route-category-config';
import { walkableRequest } from '../segmentation/segmentation-walkable';

export type RouteFollowBuild = { readonly routeFollow: TargetRouteFollow } | { readonly error: string };

/**
 * What the engine needs to plan the route you see. Everything comes from the user's own
 * configuration; if any of it is missing the run is refused rather than filled in.
 */
export function buildRouteFollow(deviceId: string, feet: readonly [number, number] | null, groundSource: GroundSource = DEFAULT_GROUND_SOURCE): RouteFollowBuild {
  if (!feet) return { error: '请先在深度预览中标记人物起点' };
  // Geometry grows the floor from the feet over the depth map: no segmentation model, so none of its configuration.
  if (groundSource === 'geometry') return { routeFollow: { feet, groundSource } };
  const loaded = loadSegmentationConfig(deviceId);
  if (loaded.error) return { error: loaded.error };
  const { config } = loaded;
  const categories = getNavigationCategories(config);
  const { groundClasses, blockedClasses } = routeCategoryConfig(categories);
  // Segmentation takes its ground from the model; fused takes it from geometry and asks the model only for obstacles.
  const fused = groundSource === 'fused';
  if (fused ? !blockedClasses.length : !groundClasses.length) return { error: fused ? '请先在分割配置中设置障碍类别' : '请先在分割配置中设置可通行类别' };
  const wanted = (label: string) => !fused || blockedClasses.includes(label);
  const prompts = config.textPrompts.filter(item => item.label.trim() && item.text.trim() && wanted(item.label));
  const examples = config.examples.filter(item => wanted(item.label));
  const semantic = config.mode === 'semantic';
  if (!semantic && !prompts.length && !examples.length) return { error: fused ? '请先配置分割障碍类别' : '请先配置分割地面类别' };
  return {
    routeFollow: {
      segmentation: {
        mode: config.mode, conf: config.conf,
        ...(config.model ? { model: config.model } : {}),
        textPrompts: semantic ? [] : prompts, examples: semantic ? [] : examples,
        ...(config.exclusions?.length ? { exclusions: config.exclusions } : {}),
        // Its own temporal window: the live preview must not mix frames into the run's.
        ...(fused ? {} : walkableRequest(categories, `route:${deviceId}`)),
      },
      ...(fused ? {} : { groundClasses }), blockedClasses, feet, groundSource,
    },
  };
}
