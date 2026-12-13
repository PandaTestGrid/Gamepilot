/**
 * 识别设置（「设置」页签）：定位器、分类器、图像尺寸与两个阈值。
 * 纯展示与事件转发；保存与重新识别在 use-assistant.ts 的 setRecognizer。
 */
import type { ReactNode } from 'react';
import './recognizer-settings.css';
import { GhostButton } from '@/layout/shell/PanelShell';
import { Select } from '@/ui/controls';
import { IMGSZ_CHOICES, MIN_CONFIDENCE_RANGE, MIN_MARGIN_RANGE } from './recognizer-settings';
import type { ExtensionSdk, RecognizerImgsz, RecognizerSettings } from './sdk';
import { ThresholdSlider } from './ThresholdSlider';
import { CONFIDENCE_TICKS, MARGIN_TICKS } from './threshold-ticks';
import { useRecognizerModels } from './use-recognizer-models';

function ModelSelect({
  label,
  value,
  options,
  loaded,
  onChange,
}: {
  label: string;
  value: string | undefined;
  options: string[];
  loaded: boolean;
  onChange: (value: string | undefined) => void;
}): ReactNode {
  return (
    <div className="recognizer-field">
      <span>{label}</span>
      <Select
        aria-label={label}
        value={value ?? ''}
        onChange={(event) => onChange(event.target.value || undefined)}
      >
        <option value="">未选择</option>
        {value && !options.includes(value) ? (
          <option value={value}>{loaded ? `${value}（未找到）` : value}</option>
        ) : null}
        {options.map((name) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
      </Select>
    </div>
  );
}

function ClassifierFields({
  sdk,
  value,
  onChange,
}: {
  sdk: ExtensionSdk;
  value: RecognizerSettings;
  onChange: (patch: Partial<RecognizerSettings>) => void;
}): ReactNode {
  const { models, error, refresh } = useRecognizerModels(sdk);
  return (
    <div className="recognizer-fields">
      <ModelSelect
        label="定位器"
        value={value.locatorModel}
        options={models?.locators ?? []}
        loaded={models !== null}
        onChange={(locatorModel) => onChange({ locatorModel })}
      />
      <ModelSelect
        label="分类器"
        value={value.classifierModel}
        options={models?.classifiers ?? []}
        loaded={models !== null}
        onChange={(classifierModel) => onChange({ classifierModel })}
      />
      <div className="recognizer-field">
        <span>图像尺寸</span>
        <Select
          aria-label="图像尺寸"
          value={value.imgsz}
          onChange={(event) => onChange({ imgsz: Number(event.target.value) as RecognizerImgsz })}
        >
          {IMGSZ_CHOICES.map((size) => (
            <option key={size} value={size}>
              {size}
            </option>
          ))}
        </Select>
      </div>
      <ThresholdSlider
        label="最低置信度"
        value={value.minConfidence}
        {...MIN_CONFIDENCE_RANGE}
        ticks={CONFIDENCE_TICKS}
        onChange={(minConfidence) => onChange({ minConfidence })}
      />
      <ThresholdSlider
        label="最小间隔"
        value={value.minMargin}
        {...MIN_MARGIN_RANGE}
        ticks={MARGIN_TICKS}
        onChange={(minMargin) => onChange({ minMargin })}
      />
      <div className="recognizer-row">
        <GhostButton label="刷新模型列表" onClick={refresh}>
          刷新
        </GhostButton>
      </div>
      {error ? (
        <div role="alert" className="warning">
          {error}
        </div>
      ) : null}
    </div>
  );
}

export function RecognizerSettingsSection({
  sdk,
  value,
  onChange,
}: {
  sdk: ExtensionSdk;
  value: RecognizerSettings;
  onChange: (patch: Partial<RecognizerSettings>) => void;
}): ReactNode {
  return (
    <section aria-label="识别设置" className="recognizer-settings">
      <ClassifierFields sdk={sdk} value={value} onChange={onChange} />
    </section>
  );
}
