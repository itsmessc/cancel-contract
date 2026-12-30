import { defineConfig } from 'vitest/config';
export default defineConfig({
  test:{
    include:['tests/vitest/**/*.test.mjs'],
    environment:'node',
    testTimeout:10000,
    hookTimeout:10000,
  },
});
