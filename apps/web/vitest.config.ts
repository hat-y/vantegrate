import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: [
      'src/**/*.test.ts',
      'src/**/*.test.tsx',
      'tests/unit/**/*.test.ts',
      'eslint-plugin-local/**/*.test.js',
    ],
    exclude: ['node_modules', '.next', 'dist', 'tests/e2e/**'],
    setupFiles: ['./vitest.setup.ts'],
    testTimeout: 15000,
  },
  resolve: {
    alias: {
      '@': new URL('./src/', import.meta.url).pathname,
      '@vantegrate/api-types': new URL('../../packages/api-types/src/index.ts', import.meta.url).pathname,
    },
  },
});