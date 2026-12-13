/**
 * 图像处理面板（右栏，仿 PS 调整面板的紧凑样式）。
 *
 * 分组：预设 → 黑白（六色通道）→ 色阶 → 二值化 → 输出开关。
 * 参数改动即时出预览并防抖落盘；预设「自动」是按当前原图算一次参数填进来，之后可继续手调。
 */
import { type ReactNode } from 'react';

import { DEFAULT_NAV_PROCESSING, type NavProcessing } from '@/lib/rpc';
import { cn } from '@/lib/utils';

import { type ProcessingPreset } from './processing-preset';
import { SliderRow } from './SliderRow';
import { NAV_FIELD } from '../../nav-common/navigation-theme';



interface ImageProcessingPanelProps {
  readonly processing: NavProcessing;
  readonly preset: ProcessingPreset;
  readonly busy: boolean;
  readonly onChange: (patch: Partial<NavProcessing>) => void;
  readonly onPreset: (preset: ProcessingPreset) => void;
}

/** 黑白六通道的轨道底色（通道本身的颜色，用来一眼分辨调的是哪个通道）。 */
const BW_TINT = {
  bwRed: '#ff5555',
  bwYellow: '#ffe055',
  bwGreen: '#55dd55',
  bwCyan: '#55dddd',
  bwBlue: '#5577ff',
  bwMagenta: '#ee55ee',
} as const;

const BW_ROWS = [
  { key: 'bwRed', label: '红色' },
  { key: 'bwYellow', label: '黄色' },
  { key: 'bwGreen', label: '绿色' },
  { key: 'bwCyan', label: '青色' },
  { key: 'bwBlue', label: '蓝色' },
  { key: 'bwMagenta', label: '洋红' },
] as const;

/** 黑 → 本色 → 白；色阶/阈值用纯黑白渐变。 */
const ramp = (color?: string): string =>
  color
    ? `linear-gradient(90deg, #000000 0%, ${color} 55%, #ffffff 100%)`
    : 'linear-gradient(90deg, #000000 0%, #ffffff 100%)';

function GroupHead({ title, children }: { readonly title: string; readonly children?: ReactNode }): ReactNode {
  return (
    <div className="flex h-5 shrink-0 items-center gap-2 border-y border-line bg-raised pl-2 pr-1">
      <span className="text-badge text-dim">{title}</span>
      <span className="ml-auto flex items-center gap-1.5">{children}</span>
    </div>
  );
}

function Check({
  label,
  checked,
  onChange,
}: {
  readonly label: string;
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
}): ReactNode {
  return (
    <label className="flex cursor-pointer items-center gap-1 text-badge text-dim hover:text-fg">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="size-3 accent-brand"
      />
      {label}
    </label>
  );
}

const SECONDARY =
  'h-6 rounded-sm border border-line bg-raised px-1.5 text-badge text-dim hover:bg-active hover:text-fg disabled:opacity-40';

export function ImageProcessingPanel({
  processing,
  preset,
  busy,
  onChange,
  onPreset,
}: ImageProcessingPanelProps): ReactNode {
  return (
    <section aria-label="处理" data-testid="navigation-processing" className="flex shrink-0 flex-col">
      <div className="flex h-8 shrink-0 items-center gap-1.5 border-b border-line pl-2 pr-1">
        <select
          aria-label="处理预设"
          value={preset}
          disabled={busy}
          onChange={(event) => onPreset(event.target.value as ProcessingPreset)}
          className={cn(NAV_FIELD, 'h-6 min-w-0 flex-1')}
        >
          <option value="默认值">默认值</option>
          <option value="自动">自动</option>
          <option value="自定义">自定义</option>
        </select>
        <button type="button" onClick={() => onPreset('自动')} disabled={busy} className={SECONDARY}>
          自动
        </button>
        <button type="button" onClick={() => onChange(DEFAULT_NAV_PROCESSING)} disabled={busy} className={SECONDARY}>
          重置
        </button>
      </div>

      <GroupHead title="黑白" />
      <div className="flex flex-col">
        {BW_ROWS.map((row) => (
          <SliderRow
            key={row.key}
            label={row.label}
            value={processing[row.key]}
            min={-100}
            max={100}
            ramp={ramp(BW_TINT[row.key])}
            onChange={(value) => onChange({ [row.key]: value })}
          />
        ))}
      </div>

      <GroupHead title="色阶" />
      <div className="flex flex-col">
        <SliderRow
          label="黑场"
          value={processing.levelBlack}
          min={0}
          max={254}
          onChange={(value) => onChange({ levelBlack: Math.min(value, processing.levelWhite - 1) })}
        />
        <SliderRow
          label="白场"
          value={processing.levelWhite}
          min={1}
          max={255}
          onChange={(value) => onChange({ levelWhite: Math.max(value, processing.levelBlack + 1) })}
        />
        <SliderRow
          label="中间调"
          value={processing.levelGamma}
          min={0.1}
          max={9.99}
          step={0.01}
          digits={2}
          onChange={(value) => onChange({ levelGamma: value })}
        />
        <SliderRow
          label="输出黑"
          value={processing.levelOutBlack}
          min={0}
          max={255}
          onChange={(value) => onChange({ levelOutBlack: value })}
        />
        <SliderRow
          label="输出白"
          value={processing.levelOutWhite}
          min={0}
          max={255}
          onChange={(value) => onChange({ levelOutWhite: value })}
        />
      </div>

      <GroupHead title="二值化">
        <Check
          label="启用"
          checked={processing.threshold > 0}
          onChange={(checked) => onChange({ threshold: checked ? 128 : 0 })}
        />
      </GroupHead>
      {processing.threshold > 0 ? (
        <div className="flex flex-col">
          <SliderRow
            label="阈值"
            ramp={ramp()}
            value={processing.threshold}
            min={1}
            max={255}
            onChange={(value) => onChange({ threshold: value })}
          />
        </div>
      ) : null}

      <GroupHead title="输出" />
      <div className="flex h-8 items-center gap-3 px-2">
        <Check label="灰度" checked={processing.grayscale} onChange={(checked) => onChange({ grayscale: checked })} />
        <Check label="反相" checked={processing.invert} onChange={(checked) => onChange({ invert: checked })} />
        <Check label="去噪" checked={processing.denoise} onChange={(checked) => onChange({ denoise: checked })} />
      </div>
    </section>
  );
}