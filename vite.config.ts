// defineConfig comes from vitest/config, not vite: Vite 8 dropped `test` from
// UserConfig, and vitest/config re-exports a defineConfig that accepts it.
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { crx } from '@crxjs/vite-plugin'
import { resolve } from 'node:path'
import manifest from './manifest.config'

export default defineConfig({
  plugins: [react(), crx({ manifest })],
  resolve: {
    alias: { '@': resolve(__dirname, 'src') },
  },
  build: {
    target: 'es2022',
    rollupOptions: {
      // Keep chunk names stable — MV3 dislikes hashed dynamic imports in the worker.
      output: { chunkFileNames: 'assets/[name].js' },
    },
  },
  test: {
    globals: true,
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
})
