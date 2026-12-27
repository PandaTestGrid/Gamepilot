import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from '@/App';
import { AiCursorOverlay } from '@/components/AiCursorOverlay';
import { VoiceBubbleOverlay } from '@/components/VoiceBubbleOverlay';
import { VoiceHudOverlay } from '@/components/VoiceHudOverlay';
import { VoiceInkOverlay } from '@/components/VoiceInkOverlay';
import '@/index.css';
import { AppErrorBoundary, reportReactError } from '@/layout/shell/AppErrorBoundary';
import { StartupApp } from '@/layout/shell/StartupApp';
import { readLaunchQuery } from '@/lib/window/windows';

const container = document.getElementById('root');
if (!container) {
  throw new Error('缺少 #root 挂载点（index.html 被改动过？）');
}

// 冷启动占位仅用于浏览器解析 HTML 到 React 首次渲染之间。首帧提交后先让
// AppStartupScreen 接管同一画面，再移除 HTML 占位，避免两段品牌画面之间闪白。
const root = createRoot(container, {
  onCaughtError: reportReactError,
  onUncaughtError: reportReactError,
});
const overlay = new URLSearchParams(window.location.search).get('overlay');
root.render(
  <StrictMode>
    <AppErrorBoundary>
      {overlay === 'ai-cursor' ? (
        <AiCursorOverlay />
      ) : overlay === 'voice-hud' ? (
        <VoiceHudOverlay />
      ) : overlay === 'voice-ink' ? (
        <VoiceInkOverlay />
      ) : overlay === 'voice-bubble' ? (
        <VoiceBubbleOverlay />
      ) : readLaunchQuery().launch === 'splash' ? (
        <StartupApp />
      ) : (
        <App />
      )}
    </AppErrorBoundary>
  </StrictMode>,
);

window.requestAnimationFrame(() => {
  window.requestAnimationFrame(() => document.getElementById('cold-start-splash')?.remove());
});

// Tauri 的 WebView 没有浏览器那套刷新快捷键，Cmd/Ctrl+R 默认什么都不做。
// 开发态补一个：改完前端不用重启整个 `pnpm tauri dev`。
if (import.meta.env.DEV) {
  window.addEventListener('keydown', (event) => {
    const reload = (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'r';
    if (reload || event.key === 'F5') {
      event.preventDefault();
      window.location.reload();
    }
  });
}
