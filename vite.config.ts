import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/** vad-web only loads these two files by name from one folder, so give it that folder. */
function sileroFiles(): Plugin {
  const files = ['vad.worklet.bundle.min.js', 'silero_vad_v5.onnx'];
  const read = (name: string) =>
    readFileSync(new URL(`./node_modules/@ricky0123/vad-web/dist/${name}`, import.meta.url));
  return {
    name: 'silero-files',
    configureServer(server) {
      server.middlewares.use('/vad/', (req, res, next) => {
        const name = files.find((f) => req.url?.split('?')[0] === `/${f}`);
        if (!name) {
          next();
          return;
        }
        res.setHeader(
          'Content-Type',
          name.endsWith('.js') ? 'text/javascript' : 'application/octet-stream',
        );
        res.end(read(name));
      });
    },
    generateBundle() {
      for (const name of files) {
        this.emitFile({ type: 'asset', fileName: `vad/${name}`, source: read(name) });
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), sileroFiles()],
  worker: { format: 'es' },
  // Found only when first used, these would otherwise reload the page and drop the screen share.
  optimizeDeps: { include: ['kokoro-js', '@ricky0123/vad-web'] },
  // API keys belong to the local API server only. This also stops Vite from restarting, and
  // dropping an active screen share, whenever a key is saved to .env.
  envDir: false,
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/react') || id.includes('node_modules/lucide-react')) {
            return 'ui-vendor';
          }
          return undefined;
        },
      },
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    // The API only accepts requests from this port.
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3001',
        changeOrigin: true,
      },
    },
  },
  preview: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
  },
});
