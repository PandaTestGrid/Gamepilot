import { createContext } from 'react';
export interface DockPanelChromeValue { docked: boolean; headerTarget: HTMLElement | null; /** 停靠面板的 id（`screen` / `chat` …）；没有停靠时为空 */ panelId?: string }
export const UNDOCKED_PANEL_CHROME: DockPanelChromeValue = { docked: false, headerTarget: null };
export const DockPanelChromeContext = createContext<DockPanelChromeValue>(UNDOCKED_PANEL_CHROME);