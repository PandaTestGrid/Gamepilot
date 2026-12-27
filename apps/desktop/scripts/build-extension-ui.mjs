import { readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { build } from 'vite';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = path.resolve(desktop, '../..');
const names = ['douzero', 'pikafish', 'gomoku', 'go', 'perfdeck', 'memory', 'frida'];
const requested = process.argv.slice(2);
const selected = requested.length ? requested : names;
for (const name of selected) {
  if (!names.includes(name)) throw new Error(`Unknown extension UI: ${name}`);
  const outDir = path.join(desktop, '.extension-ui-build', name);
  await build({
    root: desktop,
    logLevel: 'warn',
    plugins: [react(), tailwindcss()],
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    resolve: {
      alias: [
        { find: '@/layout/shell/PanelShell', replacement: path.join(desktop, 'src/extension-ui/shims.tsx') },
        { find: '@/ui/controls', replacement: path.join(desktop, 'src/extension-ui/shims.tsx') },
        { find: '@/layout/shell/useLayoutGroup', replacement: path.join(desktop, 'src/extension-ui/use-layout-group.ts') },
        { find: '@/stores/device.store', replacement: path.join(desktop, 'src/extension-ui/device-store.ts') },
        { find: '@/stores/engine.store', replacement: path.join(desktop, 'src/extension-ui/engine-store.ts') },
        { find: '@/lib/window/native-dialog', replacement: path.join(desktop, 'src/extension-ui/native-dialog.ts') },
        { find: '@/lib/rpc/android', replacement: path.join(desktop, 'src/extension-ui/rpc-engine.ts') },
        { find: '@/lib/rpc/device-apps', replacement: path.join(desktop, 'src/extension-ui/rpc-engine.ts') },
        { find: '@/lib/rpc/devices', replacement: path.join(desktop, 'src/extension-ui/rpc-engine.ts') },
        { find: '@', replacement: path.join(desktop, 'src') },
      ],
    },
    build: {
      outDir,
      emptyOutDir: true,
      cssCodeSplit: false,
      assetsInlineLimit: 100_000_000,
      sourcemap: false,
      lib: {
        entry: path.join(desktop, 'src/extension-ui', `${name}.tsx`),
        name: 'GamepilotExtension',
        formats: ['iife'],
        fileName: () => 'ui.js',
        cssFileName: 'ui',
      },
      rolldownOptions: { output: { codeSplitting: false } },
    },
  });
  const js = await readFile(path.join(outDir, 'ui.js'), 'utf8');
  const css = await readFile(path.join(outDir, 'ui.css'), 'utf8');
  const html = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head>
<body><div id="root"></div><script>${js.replace(/<\/script/gi, '<\\/script')}</script></body></html>`;
  const target = path.join(repo, 'extensions', name, 'ui', 'index.html');
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, html, 'utf8');
  console.log(`${name}: ${target} (${Buffer.byteLength(html)} bytes)`);
}
