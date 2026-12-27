import { createRoot } from 'react-dom/client';
import './theme.css';
import { DouzeroApp } from '@/features/douzero-extension/DouzeroApp';

const root = document.getElementById('root');
if (!root) throw Error('缺少根节点');
createRoot(root).render(<DouzeroApp />);
