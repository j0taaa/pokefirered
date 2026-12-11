import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    rollupOptions: {
      input: {
        main: 'index.html',
        api: 'api.html'
      }
    }
  },
  server: {
    port: 5173,
    host: true
  },
  test: {
    exclude: ['node_modules/**', 'dist/**', 'e2e/**/*.spec.ts']
  }
});
