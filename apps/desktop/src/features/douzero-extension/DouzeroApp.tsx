import { useEffect, useRef, useState, type ReactNode } from 'react';
import './assistant.css';
import './douzero-control.css';
import './douzero-table.css';
import { Group, Panel, Separator } from 'react-resizable-panels';
import { Select } from '@/ui/controls';
import { GhostButton } from '@/layout/shell/PanelShell';
import { browserSdk, buttonNames, regionNames, type ButtonId, type ExtensionSdk, type RegionId } from './sdk';
import { useAssistant } from './use-assistant';
import { useAutoplay } from './use-autoplay';
import { TableView } from './TableView';
import { tableProps } from './table-data';
import { useAssistantLayout } from './use-assistant-layout';
import { ScreenshotCanvas } from './ScreenshotCanvas';
import { ControlSection } from './ControlSection';
import { BidStrip } from './BidStrip';
import { ModelStrip } from './ModelStrip';
import { AdvancedPanel } from './AdvancedPanel';
import { defaultSeatRegions, swapSideSeats } from './seat-regions';
export function DouzeroApp({ sdk = browserSdk() }: { sdk?: ExtensionSdk }): ReactNode {
  const assistant = useAssistant(sdk);
  const autoplay = useAutoplay(sdk, assistant);
  const host = useRef<HTMLElement>(null);
  const layout = useAssistantLayout(host);
  const [region, setRegion] = useState<RegionId>('hand');
  const [selectedRegion, setSelectedRegion] = useState<RegionId | null>(null);
  const [canvasCancelEpoch, setCanvasCancelEpoch] = useState(0);
  const [calibrating, setCalibrating] = useState(false);
  const [activeButton, setActiveButton] = useState<ButtonId>('play');
  const [tool, setTool] = useState<'view' | 'region' | 'button'>('view');
  useEffect(() => {
    const cancel = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setSelectedRegion(null);
        setTool('view');
        setCanvasCancelEpoch((value) => value + 1);
      }
    };
    window.addEventListener('keydown', cancel);
    return () => window.removeEventListener('keydown', cancel);
  }, []);
  return (
    <main className="douzero-assistant" ref={host}>
      <Group
        id={layout.outerSpec.id}
        key={layout.outerSpec.id}
        orientation={layout.narrow ? 'vertical' : 'horizontal'}
        defaultLayout={layout.outer.defaultLayout}
        onLayoutChanged={layout.outer.onLayoutChanged}
        groupRef={layout.outer.groupRef}
        className="douzero-layout"
      >
        <Panel id="stage" minSize="200px" style={{ overflow: 'hidden' }}>
          <section className="viewer" aria-label="游戏画面">
            {calibrating ? (
              <>
                <div className="region-tools">
                  <label>
                    区域
                    <Select
                      aria-label="框选区域"
                      value={region}
                      onChange={(event) => {
                        const id = event.target.value as RegionId;
                        if (assistant.settings.regions[id]) assistant.pause();
                        setCanvasCancelEpoch((value) => value + 1);
                        setRegion(id);
                        setSelectedRegion(assistant.settings.regions[id] ? id : null);
                      }}
                    >
                      {(Object.keys(regionNames) as RegionId[]).map((id) => (
                        <option key={id} value={id}>
                          {regionNames[id]}
                        </option>
                      ))}
                    </Select>
                  </label>
                  <GhostButton
                    active={tool === 'view'}
                    pressed={tool === 'view'}
                    onClick={() => {
                      setTool('view');
                      setCanvasCancelEpoch((value) => value + 1);
                    }}
                  >
                    选择
                  </GhostButton>
                  <GhostButton
                    active={tool === 'region'}
                    pressed={tool === 'region'}
                    disabled={!assistant.frame}
                    onClick={() => {
                      assistant.pause();
                      setTool('region');
                    }}
                  >
                    新建区域
                  </GhostButton>

                  <GhostButton
                    disabled={!selectedRegion || !assistant.settings.regions[selectedRegion]}
                    onClick={() => {
                      if (!selectedRegion) return;
                      const next = { ...assistant.settings.regions };
                      setCanvasCancelEpoch((value) => value + 1);
                      delete next[selectedRegion ?? region];
                      setSelectedRegion(null);
                      assistant.configure({ ...assistant.settings, regions: next });
                    }}
                  >
                    清除区域
                  </GhostButton>
                  {(['play', 'pass'] as const).map((id) => (
                    <GhostButton
                      key={id}
                      active={tool === 'button' && activeButton === id}
                      pressed={tool === 'button' && activeButton === id}
                      disabled={!assistant.frame}
                      onClick={() => {
                        assistant.pause();
                        setActiveButton(id);
                        setTool('button');
                        setCanvasCancelEpoch((value) => value + 1);
                      }}
                    >
                      {buttonNames[id]}键
                    </GhostButton>
                  ))}
                </div>
                <ScreenshotCanvas
                  frame={assistant.frame}
                  settings={assistant.settings}
                  selected={region}
                  selectedRegion={selectedRegion}
                  onSelectRegion={(id) => {
                    if (id) {
                      assistant.pause();
                      setRegion(id);
                    }
                    setSelectedRegion(id);
                  }}
                  cancelEpoch={canvasCancelEpoch}
                  tool={tool}
                  activeButton={activeButton}
                  onButton={(id, point) => {
                    setTool('view');
                    assistant.configure({
                      ...assistant.settings,
                      buttons: { ...assistant.settings.buttons, [id]: point },
                    });
                  }}
                  onRegion={(box, id) => {
                    const target = id ?? region;
                    setTool('view');
                    setRegion(target);
                    setSelectedRegion(target);
                    assistant.configure({
                      ...assistant.settings,
                      regions: { ...assistant.settings.regions, [target]: box },
                    });
                  }}
                />
              </>
            ) : (
              <TableView
                {...tableProps(assistant)}
                onChooseLandlord={assistant.chooseLandlord}
                onSwapSides={() => assistant.setSeatRegions(swapSideSeats(assistant.settings.seatRegions ?? defaultSeatRegions()))}
              />
            )}
            {assistant.error || autoplay.error ? (
              <div role="alert" className="douzero-toast">
                {assistant.error || autoplay.error}
              </div>
            ) : null}
          </section>
        </Panel>
        <Separator
          className={`douzero-separator ${layout.narrow ? 'douzero-separator-h' : 'douzero-separator-v'}`}
          title={layout.narrow ? '拖动改画面与侧栏的高度' : '拖动改画面与侧栏的宽度'}
        />
        <Panel id="side" minSize="200px" style={{ overflow: 'hidden' }}>
          <div className="douzero-side">
            <ControlSection
              assistant={assistant}
              autoplay={autoplay}
              calibrating={calibrating}
              onCalibrating={setCalibrating}
              onReset={() => {
                setTool('view');
                setCanvasCancelEpoch((value) => value + 1);
              }}
            />
            <BidStrip assistant={assistant} />
            <ModelStrip assistant={assistant} />
            <AdvancedPanel sdk={sdk} assistant={assistant} />
          </div>
        </Panel>
      </Group>
    </main>
  );
}
