import { createRoot } from 'react-dom/client';
import './theme.css';
import { FridaApp } from '@/features/frida-extension/FridaApp';

const root = document.getElementById('root');
if (!root) throw Error('缺少根节点');
createRoot(root).render(<FridaApp />);
