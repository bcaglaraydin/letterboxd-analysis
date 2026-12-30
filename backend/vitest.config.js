import os from 'node:os';
import { defineConfig } from 'vitest/config';

// Cap worker threads to avoid spawning excess workers for fast unit tests on high-core hosts
// while keeping >=2 workers on 2-vCPU CI runners (1.8x faster than 1 worker in benchmarks).
const maxThreads = Math.min(4, Math.max(2, os.availableParallelism()));

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    pool: 'threads',
    poolOptions: {
      threads: {
        maxThreads,
      },
    },
    testTimeout: 60000, // 60s default timeout

    // Test file patterns
    include: [
      'src/**/__tests__/**/*.test.js', // Unit tests
      'tests/integration/**/*.test.js', // Integration tests
      'tests/e2e/**/*.test.js', // E2E tests
    ],

    // Exclude manual/benchmark scripts
    exclude: ['tests/manual/**', 'node_modules/**'],

    coverage: {
      reporter: ['text', 'html'],
      exclude: ['node_modules/', 'tests/manual/'],
    },
  },
});
