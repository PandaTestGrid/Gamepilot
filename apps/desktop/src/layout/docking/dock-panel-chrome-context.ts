import { createContext } from 'react';
export interface DockPanelChromeValue { docked: boolean; headerTarget: HTMLElement | null }
export const UNDOCKED_PANEL_CHROME: DockPanelChromeValue = { docked: false, headerTarget: null };
export const DockPanelChromeContext = createContext<DockPanelChromeValue>(UNDOCKED_PANEL_CHROME);
