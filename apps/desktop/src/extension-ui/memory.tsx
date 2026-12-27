import { createRoot } from 'react-dom/client';
import './theme.css';
import { MemoryApp } from '@/features/memory-extension/MemoryApp';

const root = document.getElementById('root');
if (!root) throw Error('缺少根节点');
createRoot(root).render(<MemoryApp />);
