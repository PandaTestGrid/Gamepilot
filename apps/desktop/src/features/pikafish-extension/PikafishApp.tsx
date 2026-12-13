import { useCallback, useRef, useState, type ReactNode } from 'react';
import './pikafish-panel.css';
import './pikafish-device.css';
import { Group, Panel, Separator } from 'react-resizable-panels';
import { AdvancedPanel } from './AdvancedPanel';
import { AnalysisPanel } from './AnalysisPanel';
import { backgroundSource, parseBackground, type PanelBackground } from './backgrounds';
import { ControlPanel } from './ControlPanel';
import { BoardStatus } from './BoardStatus';
import { DeviceBoardPane } from './DeviceBoardPane';
import { browserSdk, type ExtensionSdk } from './sdk';
import { usePikafish } from './use-pikafish';
import { useAutoplay } from './use-autoplay';
import { useDeviceSync } from './use-device-sync';
import { usePikafishLayout } from './use-pikafish-layout';

export function PikafishApp({ sdk = browserSdk() }: { sdk?: ExtensionSdk }): ReactNode {
  const pikafish = usePikafish(sdk);
  const host = useRef<HTMLElement>(null);
  const layout = usePikafishLayout(host);
  const [calibrating, setCalibrating] = useState(false);
  const isVisible = useCallback((): boolean => (host.current?.getClientRects().length ?? 0) > 0, []);
  const device = useDeviceSync(sdk, pikafish, isVisible);
  const autoplay = useAutoplay(sdk, pikafish, device);
  // 用户改过之后以本地的为准；没改过用存档（存档只在启动时读一次）。
  const [editedBackground, setEditedBackground] = useState<PanelBackground | undefined>(undefined);
  const background = editedBackground ?? parseBackground(pikafish.saved.background);
  function changeBackground(patch: Partial<PanelBackground>): void {
    const next = { ...background, ...patch };
    setEditedBackground(next);
    pikafish.saveExtra('background', next);
  }
  const [fenError, setFenError] = useState('');
  const error = fenError || device.error || autoplay.error || pikafish.analysis.error;

  return (
    <main className="pikafish-assistant" ref={host}>
      {background.mode !== 'off' ? (
        <div
          className={`pikafish-bg is-${background.mode}`}
          data-testid="pikafish-background"
          data-mode={background.mode}
          data-image={background.image}
          style={{ backgroundImage: `url(${backgroundSource(background.image)})` }}
          aria-hidden="true"
        />
      ) : null}
      <Group
        id={layout.spec.id}
        orientation={layout.narrow ? 'vertical' : 'horizontal'}
        className="pikafish-layout"
        defaultLayout={layout.group.defaultLayout}
        onLayoutChanged={layout.group.onLayoutChanged}
        groupRef={layout.group.groupRef}
      >
        <Panel id="board" minSize="30%" style={{ overflow: 'hidden' }}>
          <div className="pikafish-left">
            <DeviceBoardPane
              sync={device}
              position={pikafish.position}
              bestMove={pikafish.bestMove}
              calibrating={calibrating}
            />
            {error ? (
              <div role="alert" className="pikafish-toast">
                {error}
              </div>
            ) : null}
          </div>
        </Panel>
        <Separator
          className={`pikafish-separator ${layout.narrow ? 'pikafish-separator-h' : 'pikafish-separator-v'}`}
          title={layout.narrow ? '拖动改棋盘与分析的高度' : '拖动改棋盘与分析的宽度'}
        />
        <Panel id="side" minSize="240px" style={{ overflow: 'hidden' }}>
          <div className="pikafish-side">
            <BoardStatus sync={device} autoplay={autoplay} calibrating={calibrating} onCalibrating={setCalibrating} />
            <ControlPanel pikafish={pikafish} device={device} autoplay={autoplay} />
            <AnalysisPanel controller={pikafish} />
            <AdvancedPanel
              pikafish={pikafish}
              background={background}
              onBackground={changeBackground}
              onFenError={setFenError}
            />
          </div>
        </Panel>
      </Group>
    </main>
  );
}
