/** Persisted chrome preferences and runtime state for the foreground overlay (bar, ink, captions). */
import { create } from 'zustand';

import {
  DEFAULT_INK_COLOR,
  DEFAULT_INK_TOOL,
  isInkColor,
  isInkTool,
  type InkTool,
} from '@/lib/voice/ink';

const VISIBLE_KEY = 'gamepilot.voice-hud.v1';
const CAPTIONS_KEY = 'gamepilot.voice-hud.captions.v1';
const BUBBLE_KEY = 'gamepilot.voice-hud.bubble.v1';
const TOOL_KEY = 'gamepilot.voice-hud.ink-tool.v1';
const COLOR_KEY = 'gamepilot.voice-hud.ink-color.v1';

function loadFlag(key: string, fallback: boolean): boolean {
  try {
    const value = window.localStorage.getItem(key);
    return value === null ? fallback : value === '1';
  } catch {
    return fallback;
  }
}

function loadString(key: string, fallback: string): string {
  try {
    return window.localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

function save(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Persistence is optional; the current session still follows the in-memory value.
  }
}

const initialTool = loadString(TOOL_KEY, DEFAULT_INK_TOOL);
const initialColor = loadString(COLOR_KEY, DEFAULT_INK_COLOR);

interface VoiceHudState {
  readonly visible: boolean;
  readonly captions: boolean;
  readonly bubbleEnabled: boolean;
  readonly drawerOpen: boolean;
  readonly inkEnabled: boolean;
  readonly inkTool: InkTool;
  readonly inkColor: string;
  readonly hasInk: boolean;
  readonly setVisible: (visible: boolean) => void;
  readonly setCaptions: (captions: boolean) => void;
  readonly setBubbleEnabled: (enabled: boolean) => void;
  readonly setDrawerOpen: (open: boolean) => void;
  readonly setInkEnabled: (enabled: boolean) => void;
  readonly setInkTool: (tool: InkTool) => void;
  readonly setInkColor: (color: string) => void;
  readonly setHasInk: (hasInk: boolean) => void;
}

export const useVoiceHudStore = create<VoiceHudState>((set) => ({
  visible: typeof window === 'undefined' ? false : loadFlag(VISIBLE_KEY, false),
  captions: typeof window === 'undefined' ? true : loadFlag(CAPTIONS_KEY, true),
  bubbleEnabled: typeof window === 'undefined' ? true : loadFlag(BUBBLE_KEY, true),
  drawerOpen: false,
  inkEnabled: false,
  inkTool: isInkTool(initialTool) ? initialTool : DEFAULT_INK_TOOL,
  inkColor: isInkColor(initialColor) ? initialColor : DEFAULT_INK_COLOR,
  hasInk: false,
  setVisible: (visible) => {
    save(VISIBLE_KEY, visible ? '1' : '0');
    if (visible) {
      set({ visible: true });
      return;
    }
    set({ visible: false, drawerOpen: false, inkEnabled: false, hasInk: false });
  },
  setCaptions: (captions) => {
    save(CAPTIONS_KEY, captions ? '1' : '0');
    set({ captions });
  },
  setBubbleEnabled: (bubbleEnabled) => {
    save(BUBBLE_KEY, bubbleEnabled ? '1' : '0');
    set({ bubbleEnabled });
  },
  setDrawerOpen: (drawerOpen) => set({ drawerOpen }),
  setInkEnabled: (inkEnabled) => set({ inkEnabled }),
  setInkTool: (inkTool) => {
    if (!isInkTool(inkTool)) return;
    save(TOOL_KEY, inkTool);
    set({ inkTool });
  },
  setInkColor: (inkColor) => {
    if (!isInkColor(inkColor)) return;
    save(COLOR_KEY, inkColor);
    set({ inkColor });
  },
  setHasInk: (hasInk) => set({ hasInk }),
}));
