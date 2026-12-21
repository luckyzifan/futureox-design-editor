import { cpus } from 'node:os'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'
// Windows runners have many logical cores and every worker imports the real
// WASM/font fixtures, so the default cpus-1 pool balloons peak memory.
const windowsMaxWorkers = process.platform === 'win32' ? Math.max(1, Math.min(4, cpus().length)) : undefined
// Node test suites (*.test.mjs and render-policy.test.ts) use node --test.
export default defineConfig({
  resolve: {
    alias: [
      { find: /^\.\/app-lazy$/, replacement: fileURLToPath(new URL('./src/app-lazy-eager.tsx', import.meta.url)) },
    ],
  },
  test: {
    // Opt-in persistent transform cache (VITEST_FS_CACHE=1). Kept opt-in because
    // Vitest 5.0.1's fsModuleCache can retain stale /@fs/ entries across edits to
    // sibling packages (../../design-desktop/src/*.mjs) under jsdom environments.
    fsModuleCache: process.env.VITEST_FS_CACHE === '1',
    ...(windowsMaxWorkers === undefined ? {} : { maxWorkers: windowsMaxWorkers }),
    // Functional suites decode and reshape real fonts with the portable scalar
    // dev WASM. Keep a finite bound without mistaking a >5s font fixture for a
    // failed assertion on slower CI hosts. Performance limits live in explicit
    // benchmarks; the runner still rejects hangs/nonzero exits and all-skips.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    setupFiles: ['./src/test-setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    exclude: ['src/kernel/render-policy.test.ts', '**/node_modules/**', '**/dist/**'],
  },
})
