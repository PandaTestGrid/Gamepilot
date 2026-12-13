import { useCallback, useRef, useState, type ReactNode } from 'react';
import './gomoku-panel.css';
import './gomoku-device.css';
import { Group, Panel, Separator } from 'react-resizable-panels';
import { AdvancedPanel } from './AdvancedPanel';
import { AnalysisPanel } from './AnalysisPanel';
import { backgroundSource, parseBackground, type PanelBackground } from './backgrounds';
import { BoardPane } from './BoardPane';
import { BoardStatus } from './BoardStatus';
import { ControlPanel } from './ControlPanel';
import { browserSdk, type ExtensionSdk } from './sdk';
import { parseTapMode, type TapMode } from './tap-mode';
import { useAutoplay } from './use-autoplay';
import { useDeviceSync } from './use-device-sync';
import { useGomoku } from './use-gomoku';
import { useGomokuLayout } from './use-gomoku-layout';

export function GomokuApp({ sdk = browserSdk() }: { sdk?: ExtensionSdk }): ReactNode {
  const gomoku = useGomoku(sdk);
  const host = useRef<HTMLElement>(null);
  const layout = useGomokuLayout(host);
  const [calibrating, setCalibrating] = useState(false);
  const isVisible = useCallback((): boolean => (host.current?.getClientRects().length ?? 0) > 0, []);
  const device = useDeviceSync(sdk, gomoku, isVisible);
  // 落子方式：用户改过之后以本地的为准；没改过用存档（存档只在启动时读一次）。
  const [editedTap, setEditedTap] = useState<TapMode | undefined>(undefined);
  const tapMode = editedTap ?? parseTapMode(gomoku.saved.tapMode);
  function changeTapMode(next: TapMode): void {
    setEditedTap(next);
    gomoku.saveExtra('tapMode', next);
  }
  const autoplay = useAutoplay(sdk, gomoku, device, tapMode);
  // 用户改过之后以本地的为准；没改过用存档（存档只在启动时读一次）。
  const [editedBackground, setEditedBackground] = useState<PanelBackground | undefined>(undefined);
  const background = editedBackground ?? parseBackground(gomoku.saved.background);
  function changeBackground(patch: Partial<PanelBackground>): void {
    const next = { ...background, ...patch };
    setEditedBackground(next);
    gomoku.saveExtra('background', next);
  }
  const error = device.error || autoplay.error || gomoku.analysis.error;

  return (
    <main className="gomoku-assistant" ref={host}>
      {background.mode !== 'off' ? (
        <div
          className={`gomoku-bg is-${background.mode}`}
          data-testid="gomoku-background"
          data-mode={background.mode}
          data-image={background.image}
          style={{ backgroundImage: `url(${backgroundSource(background.image)})` }}
          aria-hidden="true"
        />
      ) : null}
      <Group
        id={layout.spec.id}
        orientation={layout.narrow ? 'vertical' : 'horizontal'}
        className="gomoku-layout"
        defaultLayout={layout.group.defaultLayout}
        onLayoutChanged={layout.group.onLayoutChanged}
        groupRef={layout.group.groupRef}
      >
        <Panel id="board" minSize="30%" style={{ overflow: 'hidden' }}>
          <div className="gomoku-left">
            <BoardPane sync={device} gomoku={gomoku} calibrating={calibrating} />
            {error ? (
              <div role="alert" className="gomoku-toast">
                {error}
              </div>
            ) : null}
          </div>
        </Panel>
        <Separator
          className={`gomoku-separator ${layout.narrow ? 'gomoku-separator-h' : 'gomoku-separator-v'}`}
          title={layout.narrow ? '拖动改棋盘与分析的高度' : '拖动改棋盘与分析的宽度'}
        />
        <Panel id="side" minSize="240px" style={{ overflow: 'hidden' }}>
          <div className="gomoku-side">
            <BoardStatus sync={device} autoplay={autoplay} calibrating={calibrating} onCalibrating={setCalibrating} />
            <ControlPanel gomoku={gomoku} device={device} autoplay={autoplay} />
            <AnalysisPanel controller={gomoku} />
            <AdvancedPanel tapMode={tapMode} onTapMode={changeTapMode} background={background} onBackground={changeBackground} />
          </div>
        </Panel>
      </Group>
    </main>
  );
}
