import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'node:url';

/** Offline extension: bundle React and shared controls; no host globals or network imports. */
export default defineConfig({
  plugins: [react()],
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  build: {
    outDir: '../../extension-build/douzero',
    emptyOutDir: true,
    cssCodeSplit: false,
    sourcemap: false,
    lib: {
      entry: fileURLToPath(new URL('./src/features/douzero-extension/entry.tsx', import.meta.url)),
      name: 'GamepilotDouzero',
      formats: ['iife'],
      fileName: () => 'assistant.js',
      cssFileName: 'assistant',
    },
    rolldownOptions: { output: { codeSplitting: false } },
  },
});
