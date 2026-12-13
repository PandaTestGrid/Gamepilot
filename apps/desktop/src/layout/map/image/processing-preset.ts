/** 处理预设标签：由参数本身推导（默认值 / 自定义），「自动」是用户显式选过的临时状态。 */
import { DEFAULT_NAV_PROCESSING, type NavProcessing } from '@/lib/rpc';

export type ProcessingPreset = '默认值' | '自动' | '自定义';

/** 参数是否就是默认值（用来决定预设显示「默认值」还是「自定义」）。 */
export function presetOf(processing: NavProcessing): ProcessingPreset {
  const keys = Object.keys(DEFAULT_NAV_PROCESSING) as (keyof NavProcessing)[];
  return keys.every((key) => processing[key] === DEFAULT_NAV_PROCESSING[key]) ? '默认值' : '自定义';
}