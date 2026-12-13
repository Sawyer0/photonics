import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ command, mode }) => {
  // The repo-root .env holds SWARM_API_KEY for the server.
  const envDir = resolve(process.cwd(), '../..');
  const env = loadEnv(mode, envDir, '');
  const swarmApiKey = env.SWARM_API_KEY ?? '';
  // In dev the proxy attaches the key, so the browser never holds it.
  const demoAuth = command === 'serve' && swarmApiKey.length > 0;

  return {
    plugins: [react(), tailwindcss()],
    envDir,
    define: {
      'import.meta.env.VITE_DEMO_AUTH': JSON.stringify(demoAuth ? 'true' : 'false'),
    },
    server: {
      port: 5173,
      proxy: {
        '/v1': {
          target: 'http://localhost:3001',
          changeOrigin: true,
          ws: true,
          ...(demoAuth
            ? { headers: { Authorization: `Bearer ${swarmApiKey}` } }
            : {}),
        },
      },
    },
  };
});
