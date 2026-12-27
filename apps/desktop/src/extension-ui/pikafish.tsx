import { createRoot } from 'react-dom/client';
import './theme.css';
import { PikafishApp } from '@/features/pikafish-extension/PikafishApp';

const root = document.getElementById('root');
if (!root) throw Error('缺少根节点');
createRoot(root).render(<PikafishApp />);
