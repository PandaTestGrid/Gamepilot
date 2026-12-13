import { createRoot } from 'react-dom/client';
import './index.css';
import { PerfDeckApp } from './features/perfdeck-extension/PerfDeckApp';
import { useDeviceStore } from './stores/device.store';

const sdk = {
  async invoke(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const response = await fetch('http://127.0.0.1:30777/rpc', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ method, params }),
    });
    const payload = (await response.json()) as { result?: unknown; error?: string };
    if (payload.error) throw new Error(payload.error);
    return payload.result;
  },
};

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function buttonByText(text: string): HTMLButtonElement | undefined {
  return [...document.querySelectorAll('button')].find(
    (button) => button.textContent?.trim() === text || button.getAttribute('aria-label') === text,
  );
}

// 浏览器里没有 Tauri：给画面的 device.apps 一个带名字的固定列表，其余走真实桥。
const FIXTURE_APPS = [
  { packageName: 'com.android.settings', name: '设置' },
  { packageName: 'com.android.systemui', name: '系统界面' },
  { packageName: 'com.android.chrome', name: 'Chrome' },
  { packageName: 'com.samsung.android.dialer', name: '电话' },
  { packageName: 'com.samsung.android.messaging', name: '信息' },
  { packageName: 'com.example.hidden' },
];
Object.assign(window, {
  __TAURI_INTERNALS__: {
    transformCallback: () => 0,
    invoke: async (command: string, args: { method?: string }) => {
      if (command === 'engine_rpc' && args.method === 'device.apps') return { apps: FIXTURE_APPS };
      throw new Error(`harness: unsupported ${command}`);
    },
  },
});
useDeviceStore.setState({
  activeId: 'android:10.180.167.46:5555',
  devices: [
    {
      id: 'android:10.180.167.46:5555',
      name: 'SM S9180',
      uri: '',
      kind: 'android',
      status: 'connected',
      resolution: null,
      fps: 30,
    },
  ],
});

window.__harness = {
  start(packageName = 'com.android.systemui') {
    const input = document.querySelector('input[aria-label="应用包名"]') as HTMLInputElement | null;
    if (!input) throw new Error('no package input');
    setInputValue(input, packageName);
    const start = buttonByText('开始');
    if (!start || start.disabled) throw new Error('start disabled');
    start.click();
  },
  stop() {
    buttonByText('停止')?.click();
  },
  state() {
    return document.body.innerText;
  },
};

createRoot(document.getElementById('root')!).render(<PerfDeckApp sdk={sdk} />);

declare global {
  interface Window {
    __harness?: { start(packageName?: string): void; stop(): void; state(): string };
  }
}
