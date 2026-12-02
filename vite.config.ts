import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    host: '127.0.0.1',
    port: 5188,
    strictPort: true,
  },
  preview: {
    host: '127.0.0.1',
    port: 4188,
    strictPort: true,
  },
  build: {
    sourcemap: true,
    chunkSizeWarningLimit: 900,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'three-vendor', test: /node_modules[\\/]three[\\/]/, priority: 20 },
            { name: 'postprocessing-vendor', test: /node_modules[\\/](?:postprocessing|n8ao)[\\/]/, priority: 15 },
            { name: 'debug-vendor', test: /node_modules[\\/]lil-gui[\\/]/, priority: 10 },
          ],
        },
      },
    },
  },
});
