import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vitest/config'

// UI はテスト対象外なので、vite.config.mts のプラグインは読み込まない
export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('src', import.meta.url)),
    },
  },
  test: {
    include: ['src/**/__tests__/**/*.test.ts'],
  },
})
