import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

const page = (name: string) => fileURLToPath(new URL(name, import.meta.url));

export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    target: 'safari16',
    outDir: 'dist',
    rollupOptions: {
      input: { index: page('index.html'), bench: page('bench.html') },
    },
  },
  worker: {
    format: 'es',
  },
});
