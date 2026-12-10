import { defineConfig } from 'vitest/config';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

export default defineConfig({
  resolve: {
    // force a single graphql instance (ESM test code + CJS libraries)
    alias: { graphql: require.resolve('graphql') },
  },
  test: { environment: 'node' },
});
