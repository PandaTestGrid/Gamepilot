import { createRoot } from 'react-dom/client';
import './theme.css';
import { PerfDeckApp } from '@/features/perfdeck-extension/PerfDeckApp';

const root = document.getElementById('root');
if (!root) throw Error('缺少根节点');
const sdk = (window as unknown as {
  gamepilot: { invoke: (method: string, params?: Record<string, unknown>) => Promise<unknown> };
}).gamepilot;
createRoot(root).render(<PerfDeckApp sdk={sdk} />);
