/**
 * 右侧控制卡片：我方 / 轮到谁、两个开关、开始 / 识别、AI 水平。
 * 纯展示与事件转发；状态与副作用在各个 hook 里。
 */
import type { ReactNode } from 'react';

import './pikafish-control.css';
import { AI_LEVELS, levelIndex } from './ai-level';
import { PiecePicker } from './PiecePicker';
import type { Autoplay } from './use-autoplay';
import type { DeviceSync } from './use-device-sync';
import type { PikafishController } from './use-pikafish';

export function ControlPanel({
  pikafish,
  device,
  autoplay,
}: {
  pikafish: PikafishController;
  device: DeviceSync;
  autoplay: Autoplay;
}): ReactNode {
  const noDevice = !device.device;
  const known = device.mySide !== null;
  const level = levelIndex(pikafish.settings.depth);

  function toggleStart(): void {
    autoplay.setEnabled(!autoplay.enabled);
  }

  /** 有设备：识别一次再分析（不管轮到谁）；没有设备：直接分析当前局面。 */
  function analyseOnce(): void {
    if (noDevice) pikafish.analyse();
    else void device.sync(false, true);
  }

  return (
    <section className="pikafish-card pikafish-control" aria-label="控制">
      <div className="pikafish-side-row">
        <PiecePicker label="我方" caption="我方" name="pikafish-side" value={device.mySide} />
        <PiecePicker
          label="轮到"
          caption="轮到"
          name="pikafish-turn"
          value={known ? device.turn : null}
          disabled={!known}
          onChange={(color) => device.chooseTurn(color === device.mySide)}
        />
      </div>

      <div className="pikafish-switches">
        <label className="pikafish-switch">
          <input type="checkbox" checked={device.auto} disabled={noDevice} onChange={() => device.setAuto(!device.auto)} />
          <span className="pikafish-switch-track" aria-hidden="true" />
          自动识别
        </label>
        <label className="pikafish-switch">
          <input
            type="checkbox"
            checked={autoplay.enabled}
            disabled={!autoplay.enabled && noDevice}
            onChange={toggleStart}
          />
          <span className="pikafish-switch-track" aria-hidden="true" />
          自动走棋
        </label>
      </div>

      <button
        type="button"
        className={autoplay.enabled ? 'pikafish-primary is-running' : 'pikafish-primary'}
        disabled={!autoplay.enabled && noDevice}
        onClick={toggleStart}
      >
        {autoplay.enabled ? '停止' : '开始游戏'}
      </button>
      <button
        type="button"
        className="pikafish-secondary"
        disabled={device.busy || pikafish.busy || (noDevice && !pikafish.canAnalyse)}
        onClick={analyseOnce}
      >
        分析一次
      </button>

      <fieldset className="pikafish-level">
        <legend>AI水平</legend>
        <input
          type="range"
          min={0}
          max={AI_LEVELS.length - 1}
          step={1}
          value={level}
          aria-label="AI水平"
          aria-valuetext={AI_LEVELS[level]!.name}
          onChange={(event) => pikafish.setDepth(AI_LEVELS[Number(event.currentTarget.value)]!.depth)}
        />
        <div className="pikafish-level-names" aria-hidden="true">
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
