import assert from 'node:assert/strict'
import test from 'node:test'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  EXPERIMENTAL_OPT_IN_FLAGS,
  PROMOTED_DEFAULT_ON_FLAGS,
  RENDER_INVARIANT_BOUNDS,
  RUST_KERNEL_DEFAULT_ON_FLAGS,
  RUST_KERNEL_OPT_IN_FLAGS,
  assertExactRenderInvariantDefaults,
  evaluateRenderGeneration,
  isDefaultOnFlagEnabled,
  isOptInFlagEnabled,
} from './render-flag-policy.ts'

const SRC_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function collectRuntimeSourceFiles(dir) {
  const results = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'generated') continue
      results.push(...collectRuntimeSourceFiles(full))
    } else if (entry.isFile() && /\.(?:ts|tsx)$/.test(entry.name) && !entry.name.includes('.test.')) {
      results.push(full)
    }
  }
  return results
}

test('opt-in and promoted default-on flag registries are disjoint and sorted', () => {
  const optIn = new Set(EXPERIMENTAL_OPT_IN_FLAGS)
  const defaultOn = new Set(PROMOTED_DEFAULT_ON_FLAGS)
  assert.equal(optIn.size, EXPERIMENTAL_OPT_IN_FLAGS.length)
  assert.equal(defaultOn.size, PROMOTED_DEFAULT_ON_FLAGS.length)
  for (const flag of optIn) assert.equal(defaultOn.has(flag), false, `${flag} cannot be in both registries`)
  assert.ok(RUST_KERNEL_DEFAULT_ON_FLAGS.includes('FUTUREOX_POSE_GEOMETRY'))
  assert.ok(RUST_KERNEL_DEFAULT_ON_FLAGS.includes('FUTUREOX_LINE_BASIS'))
  assert.ok(RUST_KERNEL_DEFAULT_ON_FLAGS.includes('FUTUREOX_PARALLEL_TILE_GEOMETRY'))
  assert.ok(RUST_KERNEL_OPT_IN_FLAGS.includes('FUTUREOX_LINE_BASIS_STRICT'))
})

test('opt-in flags require exact string "1" and promoted flags disable only on exact "0"', () => {
  for (const bad of [undefined, '', '0', 'true', 'yes', 1, true]) {
    assert.equal(isOptInFlagEnabled({ VITE_DESIGN_KERNEL_CACHE: bad }, 'VITE_DESIGN_KERNEL_CACHE'), false)
  }
  assert.equal(isOptInFlagEnabled({ VITE_DESIGN_KERNEL_CACHE: '1' }, 'VITE_DESIGN_KERNEL_CACHE'), true)

  for (const on of [undefined, '', '1', 'true', 'false', 0]) {
    assert.equal(isDefaultOnFlagEnabled({ VITE_DESIGN_DYNAMIC_UNIFORMS: on }, 'VITE_DESIGN_DYNAMIC_UNIFORMS'), true)
  }
  assert.equal(isDefaultOnFlagEnabled({ VITE_DESIGN_DYNAMIC_UNIFORMS: '0' }, 'VITE_DESIGN_DYNAMIC_UNIFORMS'), false)
})

test('deferred cross-parent reparenting requires the explicit host opt-in', () => {
  const flag = 'VITE_DESIGN_DEFER_DRAG_REPARENT'
  assert.ok(EXPERIMENTAL_OPT_IN_FLAGS.includes(flag))
  assert.equal(PROMOTED_DEFAULT_ON_FLAGS.includes(flag), false)
  for (const off of [undefined, '', '0', 'true', 'false', 0, 1, true])
    assert.equal(isOptInFlagEnabled({ [flag]: off }, flag), false)
  assert.equal(isOptInFlagEnabled({ [flag]: '1' }, flag), true)
})

test('generation freshness rejects invalid/future generations and marks stale generations independent of feature flags', () => {
  assert.equal(evaluateRenderGeneration(4, 4), 'current')
  assert.equal(evaluateRenderGeneration(0, 0), 'current')
  assert.equal(evaluateRenderGeneration(3, 4), 'stale')
  for (const [req, act] of [
    [5, 4],
    [-1, 0],
    [0, -1],
    [1.5, 1],
    [NaN, 1],
    [Infinity, 1],
    ['1', 1],
    [undefined, 1],
  ]) {
    assert.equal(evaluateRenderGeneration(req, act), 'invalid', `expected invalid for (${String(req)}, ${String(act)})`)
  }
})

test('exact render invariants hold across policy, preview ratio, tent-radius coupling, and GPU budget bounds', () => {
  assert.doesNotThrow(() => assertExactRenderInvariantDefaults())
  assert.equal(RENDER_INVARIANT_BOUNDS.maxPreviewScaleRatio, 2)
  assert.deepEqual(RENDER_INVARIANT_BOUNDS.gpuWorkingBudgetMiB, { min: 256, max: 65536 })
  const tilePreviewSource = readFileSync(path.join(SRC_ROOT, 'kernel/tile-preview.ts'), 'utf8')
  assert.match(tilePreviewSource, /\bexport const MAX_PREVIEW_SCALE_RATIO\s*=\s*2\b/)
})

test('idle warm work requires explicit opt-in even after an exact frame is settled', () => {
  const renderer = readFileSync(path.join(SRC_ROOT, 'kernel/interaction-renderer.ts'), 'utf8')
  for (const flag of ['VITE_DESIGN_TEXT_SELECTION_WARM', 'VITE_DESIGN_VECTOR_SELECTION_WARM', 'VITE_DESIGN_VIEWPORT_POSE_WARM']) {
    assert.ok(EXPERIMENTAL_OPT_IN_FLAGS.includes(flag))
    assert.equal(PROMOTED_DEFAULT_ON_FLAGS.includes(flag), false)
    for (const off of [undefined, '', '0', 'true', 'false', 1, true]) {
      assert.equal(isOptInFlagEnabled({ [flag]: off }, flag), false)
    }
    assert.equal(isOptInFlagEnabled({ [flag]: '1' }, flag), true)
    assert.ok(renderer.includes("isOptInFlagEnabled(import.meta.env, '" + flag + "')"))
  }
  assert.ok(EXPERIMENTAL_OPT_IN_FLAGS.includes('VITE_DESIGN_OVERVIEW_WARM_AFTER_PRESENT'))
})

test('source files never invert registered opt-in or promoted flag polarities', () => {
  const files = collectRuntimeSourceFiles(SRC_ROOT)
  const violations = []
  for (const file of files) {
    const rel = path.relative(SRC_ROOT, file)
    const content = readFileSync(file, 'utf8')
    for (const flag of EXPERIMENTAL_OPT_IN_FLAGS) {
      const inverted = new RegExp(`import\\.meta\\.env\\.${flag}\\s*(?:!==|===)\\s*['"]0['"]`)
      if (inverted.test(content)) violations.push(`${rel}: opt-in flag ${flag} checked against '0'`)
    }
    for (const flag of PROMOTED_DEFAULT_ON_FLAGS) {
      const inverted = new RegExp(`import\\.meta\\.env\\.${flag}\\s*===\\s*['"]1['"]`)
      if (inverted.test(content)) violations.push(`${rel}: promoted default-on flag ${flag} checked with === '1'`)
    }
    if (rel.endsWith('Canvas.tsx') && !content.includes("isOptInFlagEnabled(import.meta.env, 'VITE_DESIGN_DEFER_DRAG_REPARENT')"))
      violations.push(`${rel}: deferred drag reparent must use isOptInFlagEnabled`)
  }
  assert.deepEqual(violations, [])
})
