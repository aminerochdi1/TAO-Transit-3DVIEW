import { defineConfig } from 'vite';

export default defineConfig({
  root: 'web',
  // .env lives in src/, next to package.json (root is web/).
  envDir: '..',
  build: {
    outDir: '../dist/web',
    emptyOutDir: true,
    // Mapbox GL JS alone is ~1.7 MB (about 500 KB compressed).
    chunkSizeWarningLimit: 2000,
  },
});
