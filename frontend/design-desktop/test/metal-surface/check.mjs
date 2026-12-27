// Explicit macOS-only hardware check. Does not run as part of node --test.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createTestScratch } from '../../../../scripts/lib/test-scratch.mjs'

assert.equal(process.platform, 'darwin', 'macOS Metal is required')
const here = dirname(fileURLToPath(import.meta.url))
const csrc = resolve(here, '../../../../design-studio/crates/design-native-accel/csrc')
const headers = resolve(dirname(process.execPath), '../include/node')
const binary = createRequire(import.meta.url)('electron')
const scratch = await createTestScratch('metal-surface-')
try {
  const env = scratch.environment({ ...process.env, DESIGN_GPU_DIRECT_SURFACE: '1', DESIGN_GPU_MSL_TILE_BLEND: '1' })
  delete env.ELECTRON_RUN_AS_NODE
  execFileSync('clang', ['-O2', '-Werror', '-Wall', '-Wextra', '-ffp-contract=off', '-bundle',
    '-undefined', 'dynamic_lookup', '-I', headers, '-I', csrc, join(csrc, 'apple_metal_surface.m'),
    join(here, 'probe.m'), '-framework', 'CoreFoundation', '-framework', 'Metal',
    '-framework', 'Foundation', '-framework', 'IOSurface', '-o', join(scratch.root, 'surface.node')],
  { env, timeout: 30000, stdio: 'inherit' })
  for (const entry of ['main.mjs', 'motion.mjs']) execFileSync(binary, [join(here, entry), '--user-data-dir=' + join(scratch.root, 'profile')],
    { env, cwd: scratch.root, timeout: 25000, stdio: 'inherit' })
} finally {
  await scratch.remove()
}
