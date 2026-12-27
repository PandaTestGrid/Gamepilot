import { createRoot } from 'react-dom/client';
import './theme.css';
import { GoApp } from '@/features/go-extension/GoApp';

const root = document.getElementById('root');
if (!root) throw Error('缺少根节点');
createRoot(root).render(<GoApp />);
