import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { SIGNAL_HOST, VITE_DEV_PORT } from '@signal/shared';

// In dev the page is opened through signald (127.0.0.1:4317), which proxies HTTP to this
// server. The HMR socket can't go through that proxy, so the client connects here directly.
export default defineConfig({
  plugins: [react()],
  server: {
    host: SIGNAL_HOST,
    port: VITE_DEV_PORT,
    strictPort: true,
    hmr: { host: SIGNAL_HOST, clientPort: VITE_DEV_PORT },
  },
});
