/**
 * 右侧控制卡片：我方执黑还是执白、轮到谁、两个开关、开始 / 分析一次、AI 水平。
 * 纯展示与事件转发；状态与副作用在各个 hook 里。
 */
import type { ReactNode } from 'react';

import './go-control.css';
import { AI_LEVELS } from './ai-level';
import { StonePicker } from './StonePicker';
import type { Autoplay } from './use-autoplay';
import type { DeviceSync } from './use-device-sync';
import type { GoController } from './use-go';

export function ControlPanel({
  go,
  device,
  autoplay,
}: {
  go: GoController;
  device: DeviceSync;
  autoplay: Autoplay;
}): ReactNode {
  const noDevice = !device.device;
  const { mySide, turn } = device;
  const level = go.level;

  function toggleStart(): void {
    autoplay.setEnabled(!autoplay.enabled);
  }

  /** 有设备：识别一次再分析（不管轮到谁）；没有设备：直接分析当前局面。 */
  function analyseOnce(): void {
    if (noDevice) go.analyse();
    else void device.sync(false, true);
  }

  return (
    <section className="go-card go-control" aria-label="控制">
      <div className="go-side-row">
        <StonePicker name="go-side" label="我方执" caption="我方" value={mySide} onChange={device.setMySide} />
        <StonePicker
          name="go-turn"
          label="轮到"
          caption="轮到"
          value={turn}
          disabled={turn === null}
          onChange={device.chooseTurn}
        />
      </div>

      <div className="go-switches">
        <label className="go-switch">
          <input type="checkbox" checked={device.auto} disabled={noDevice} onChange={() => device.setAuto(!device.auto)} />
          <span className="go-switch-track" aria-hidden="true" />
          自动识别
        </label>
        <label className="go-switch">
          <input
            type="checkbox"
            checked={autoplay.enabled}
            disabled={!autoplay.enabled && noDevice}
            onChange={toggleStart}
          />
          <span className="go-switch-track" aria-hidden="true" />
          自动落子
        </label>
      </div>

      <button
        type="button"
        className={autoplay.enabled ? 'go-primary is-running' : 'go-primary'}
        disabled={!autoplay.enabled && noDevice}
        onClick={toggleStart}
      >
        {autoplay.enabled ? '停止' : '开始游戏'}
      </button>
      <button
        type="button"
        className="go-secondary"
        disabled={device.busy || go.busy || (noDevice && !go.canAnalyse)}
        onClick={analyseOnce}
      >
        分析一次
      </button>

      <fieldset className="go-level">
        <legend>AI水平</legend>
        <input
          type="range"
          min={0}
          max={AI_LEVELS.length - 1}
          step={1}
          value={level}
          aria-label="AI水平"
          aria-valuetext={AI_LEVELS[level]!.name}
          onChange={(event) => go.setLevel(Number(event.currentTarget.value))}
        />
        <div className="go-level-names" aria-hidden="true">
          {AI_LEVELS.map((item, index) => (
            <span key={item.name} className={index === level ? 'is-current' : undefined}>
              {item.name}
            </span>
          ))}
        </div>
      </fieldset>
    </section>
  );
}
