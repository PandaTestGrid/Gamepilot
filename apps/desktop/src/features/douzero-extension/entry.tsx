import { createRoot } from 'react-dom/client';
import { DouzeroApp } from './DouzeroApp';
import './assistant.css';
const root = document.getElementById('root');
if (!root) throw Error('扩展根节点不存在');
const app = createRoot(root);
app.render(<DouzeroApp />);
window.addEventListener('pagehide', () => app.unmount(), { once: true });
