import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

export default defineConfig({
  plugins: [react()],
  // pdf.js CMaps (shell/src/pdf-cmaps.js) are imported as ?inline data:
  // URIs; Vite has to know the extension is an asset.
  assetsInclude: ['**/*.bcmap'],
  build: {
    outDir: path.resolve(import.meta.dirname, '../server/runtime'),
    emptyOutDir: true,
    manifest: 'manifest.json',
    rollupOptions: {
      input: path.resolve(import.meta.dirname, 'src/main.jsx'),
      output: {
        entryFileNames: 'shell.[hash].js',
        assetFileNames: 'shell.[hash][extname]',
      },
    },
  },
});
