import { useCallback, useRef, useState, type ReactNode } from 'react';
import './go-panel.css';
import './go-device.css';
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
import { useGo } from './use-go';
import { useGoLayout } from './use-go-layout';

export function GoApp({ sdk = browserSdk() }: { sdk?: ExtensionSdk }): ReactNode {
  const go = useGo(sdk);
  const host = useRef<HTMLElement>(null);
  const layout = useGoLayout(host);
  const [calibrating, setCalibrating] = useState(false);
  const isVisible = useCallback((): boolean => (host.current?.getClientRects().length ?? 0) > 0, []);
  const device = useDeviceSync(sdk, go, isVisible);
  // 落子方式：用户改过之后以本地的为准；没改过用存档（存档只在启动时读一次）。
  const [editedTap, setEditedTap] = useState<TapMode | undefined>(undefined);
  const tapMode = editedTap ?? parseTapMode(go.saved.tapMode);
  function changeTapMode(next: TapMode): void {
    setEditedTap(next);
    go.saveExtra('tapMode', next);
  }
  const autoplay = useAutoplay(sdk, go, device, tapMode);
  // 用户改过之后以本地的为准；没改过用存档（存档只在启动时读一次）。
  const [editedBackground, setEditedBackground] = useState<PanelBackground | undefined>(undefined);
  const background = editedBackground ?? parseBackground(go.saved.background);
  function changeBackground(patch: Partial<PanelBackground>): void {
    const next = { ...background, ...patch };
    setEditedBackground(next);
    go.saveExtra('background', next);
  }
  const error = device.error || autoplay.error || go.analysis.error;

  return (
    <main className="go-assistant" ref={host}>
      {background.mode !== 'off' ? (
        <div
          className={`go-bg is-${background.mode}`}
          data-testid="go-background"
          data-mode={background.mode}
          data-image={background.image}
          style={{ backgroundImage: `url(${backgroundSource(background.image)})` }}
          aria-hidden="true"
        />
      ) : null}
      <Group
        id={layout.spec.id}
        orientation={layout.narrow ? 'vertical' : 'horizontal'}
        className="go-layout"
        defaultLayout={layout.group.defaultLayout}
        onLayoutChanged={layout.group.onLayoutChanged}
        groupRef={layout.group.groupRef}
      >
        <Panel id="board" minSize="30%" style={{ overflow: 'hidden' }}>
          <div className="go-left">
            <BoardPane sync={device} go={go} calibrating={calibrating} />
            {error ? (
              <div role="alert" className="go-toast">
                {error}
              </div>
            ) : null}
          </div>
        </Panel>
        <Separator
          className={`go-separator ${layout.narrow ? 'go-separator-h' : 'go-separator-v'}`}
          title={layout.narrow ? '拖动改棋盘与分析的高度' : '拖动改棋盘与分析的宽度'}
        />
        <Panel id="side" minSize="240px" style={{ overflow: 'hidden' }}>
          <div className="go-side">
            <BoardStatus sync={device} autoplay={autoplay} go={go} calibrating={calibrating} onCalibrating={setCalibrating} />
            <ControlPanel go={go} device={device} autoplay={autoplay} />
            <AnalysisPanel controller={go} />
            <AdvancedPanel
              tapMode={tapMode}
              onTapMode={changeTapMode}
              rules={go.rules}
              komi={go.komi}
              onRules={go.setRules}
              onKomi={go.setKomi}
              background={background}
              onBackground={changeBackground}
            />
          </div>
        </Panel>
      </Group>
    </main>
  );
}
