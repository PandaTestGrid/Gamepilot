import { createRoot } from 'react-dom/client';
import './theme.css';
import { GomokuApp } from '@/features/gomoku-extension/GomokuApp';

const root = document.getElementById('root');
if (!root) throw Error('缺少根节点');
createRoot(root).render(<GomokuApp />);
