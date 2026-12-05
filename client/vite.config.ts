import { defineConfig } from 'vitest/config';

export default defineConfig({
  base: './',
  server: {
    host: true,
    port: 5173,
    proxy: {
      '/auth/session/branding': 'http://127.0.0.1:8765',
      '/ws': {
        target: 'ws://127.0.0.1:8765',
        ws: true,
      },
    },
  },
  test: {
    // Node 25+ defines its own localStorage global, which hides jsdom's in tests.
    execArgv: ['--no-experimental-webstorage'],
  },
});
