import { updateAvoidanceConfig } from './avoidance-config';
import type { AvoidanceConfig } from '@/lib/rpc/avoidance-types';
import { DepthScrubValue } from './DepthScrubValue';

export type DepthConfigSection = 'threshold' | 'roi' | 'mask';
interface Props {
  config: AvoidanceConfig;
  onConfig: (config: AvoidanceConfig) => void;
  section?: DepthConfigSection;
}

export function AvoidancePanel({ config, onConfig, section = 'threshold' }: Props) {
  const field = (key: Exclude<keyof AvoidanceConfig, 'maskEnabled'>, label: string, min: number, max: number, step: number) => <DepthScrubValue key={key} label={label} value={config[key]} min={min} max={max} step={step} onChange={value => onConfig(updateAvoidanceConfig(config, key, value))} />;
  return <aside className="flex w-52 max-w-full flex-col gap-2 bg-panel p-2 text-fg" aria-label="自动避障配置">
    {section === 'threshold' ? <>
      {field('warningThreshold', '预警阈值', 0, 100, 1)}
      {field('nearThreshold', '近障阈值', 0, 100, 1)}
      {field('obstacleRatio', '障碍占比', 0.05, 1, 0.01)}
      {field('minValidRatio', '最小可见占比', 0.05, 1, 0.01)}
    </> : section === 'roi' ? <>
      {field('roiTop', '检测上边界', 0, 0.99, 0.01)}
      {field('roiBottom', '检测下边界', 0.01, 1, 0.01)}
    </> : <fieldset disabled={config.maskEnabled === false} className="space-y-2 disabled:opacity-40">
      {field('maskLeft', '屏蔽左边界', 0, 0.99, 0.01)}{field('maskRight', '屏蔽右边界', 0.01, 1, 0.01)}
      {field('maskTop', '屏蔽上边界', 0, 0.99, 0.01)}{field('maskBottom', '屏蔽下边界', 0.01, 1, 0.01)}
    </fieldset>}
  </aside>;
}
