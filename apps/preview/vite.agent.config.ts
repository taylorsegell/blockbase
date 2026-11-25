import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  root: fileURLToPath(new URL('./agent-panel/', import.meta.url)),
  base: '/agent-panel/',
  plugins: [react()],
  build: {
    outDir: fileURLToPath(new URL('./dist/agent-panel/', import.meta.url)),
    emptyOutDir: true,
  },
});
