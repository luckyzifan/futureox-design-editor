/** Typed single-source-of-truth registry for critical render execution flags,
 * generation-gate semantics, and precision invariants. Pure zero-DOM/React
 * module so contract checks execute without browser or framework packages. */
import { hostRenderPolicy, validGpuWorkingBudgetMiB } from './render-policy'
import { usesDisplayTentRadiusIntent } from './display-tent-radius-intent'

/** Experimental render paths that MUST remain strict opt-in (`=== '1'`).
 * Never flip any of these to `!== '0'` without explicit paired A/B evidence
 * and moving the flag into PROMOTED_DEFAULT_ON_FLAGS. */
export const EXPERIMENTAL_OPT_IN_FLAGS = [
  'VITE_DESIGN_ALLOCATION_STACK',
  'VITE_DESIGN_BYTE_TENT_PREFIX',
  'VITE_DESIGN_CONSTANT_COVERAGE',
  'VITE_DESIGN_DISPLAY_HALF_FLOAT',
  'VITE_DESIGN_DISPLAY_TENT_RADIUS',
  'VITE_DESIGN_EMPTY_SCENE_COMPOSE',
  'VITE_DESIGN_EXACT_CLAMP_PREFIX',
  'VITE_DESIGN_EXACT_WHOLE_TENT_2048',
  'VITE_DESIGN_KERNEL_CACHE',
  'VITE_DESIGN_LARGE_SHADOW_TENT',
  'VITE_DESIGN_NATIVE_NAVIGATION',
  'VITE_DESIGN_PACKED_COVERAGE',
  'VITE_DESIGN_RENDER_BUNDLES',
  'VITE_DESIGN_SHARP_ZOOM',
  'VITE_DESIGN_SPARSE_COVERAGE',
  'VITE_DESIGN_TILE_BATCH',
  'VITE_DESIGN_WINDOWS_CANVAS_SHADERS',
] as const

/** Promoted paths that default ON and retain an explicit `'0'` kill switch
 * (`!== '0'`) for negative-control bisection. */
export const PROMOTED_DEFAULT_ON_FLAGS = [
  'VITE_DESIGN_CANVAS_BLUR_FLOAT',
  'VITE_DESIGN_DYNAMIC_UNIFORMS',
  'VITE_DESIGN_GAUSSIAN_AUTO',
  'VITE_DESIGN_RESIDENT_DISPLAY',
  'VITE_DESIGN_RESIDENT_HISTORY',
  'VITE_DESIGN_SAMPLE_ONLY_COVERAGE',
  'VITE_DESIGN_VIEWPORT_PREVIEW',
  'VITE_DESIGN_WORKER_POSES',
] as const

export type ExperimentalOptInFlag = (typeof EXPERIMENTAL_OPT_IN_FLAGS)[number]
export type PromotedDefaultOnFlag = (typeof PROMOTED_DEFAULT_ON_FLAGS)[number]
export type RenderGenerationStatus = 'current' | 'stale' | 'invalid'

export const RENDER_INVARIANT_BOUNDS = Object.freeze({
  maxPreviewScaleRatio: 2,
  gpuWorkingBudgetMiB: Object.freeze({ min: 256, max: 4096 }),
  desktopFullMathDefault: true,
})

/** Strict opt-in evaluator: only the exact string `'1'` enables the flag. */
export function isOptInFlagEnabled(
  env: Readonly<Record<string, unknown>>,
  flag: ExperimentalOptInFlag,
): boolean {
  return env[flag] === '1'
}

/** Strict default-on evaluator: only the exact string `'0'` disables the flag. */
export function isDefaultOnFlagEnabled(
  env: Readonly<Record<string, unknown>>,
  flag: PromotedDefaultOnFlag,
): boolean {
  return env[flag] !== '0'
}

/** Evaluate generation freshness BEFORE checking optional feature flags.
 * Stale requests must cancel even when an experimental path is disabled;
 * malformed or future generations fail closed as `'invalid'`. */
export function evaluateRenderGeneration(
  requestGeneration: unknown,
  activeGeneration: unknown,
): RenderGenerationStatus {
  if (
    typeof requestGeneration !== 'number' ||
    typeof activeGeneration !== 'number' ||
    !Number.isSafeInteger(requestGeneration) ||
    !Number.isSafeInteger(activeGeneration) ||
    requestGeneration < 0 ||
    activeGeneration < 0
  ) {
    return 'invalid'
  }
  if (requestGeneration < activeGeneration) return 'stale'
  if (requestGeneration > activeGeneration) return 'invalid'
  return 'current'
}

/** Executable runtime check of core precision & budget invariants. */
export function assertExactRenderInvariantDefaults(): void {
  const desktop = hostRenderPolicy(true, false, false, false, false, true)
  if (desktop.desktopFullMath !== RENDER_INVARIANT_BOUNDS.desktopFullMathDefault) {
    throw new Error('Desktop hostRenderPolicy must keep desktopFullMath=true')
  }
  if (usesDisplayTentRadiusIntent('1', undefined, desktop, { renderIntent: 'canvas' })) {
    throw new Error('VITE_DESIGN_DISPLAY_TENT_RADIUS must remain gated by VITE_DESIGN_EXACT_CLAMP_PREFIX=1')
  }
  if (usesDisplayTentRadiusIntent('1', '1', desktop, { renderIntent: 'canvas', png: true })) {
    throw new Error('Display tent radius must never activate on PNG/exact exports')
  }
  if (
    validGpuWorkingBudgetMiB(RENDER_INVARIANT_BOUNDS.gpuWorkingBudgetMiB.min - 1) ||
    !validGpuWorkingBudgetMiB(RENDER_INVARIANT_BOUNDS.gpuWorkingBudgetMiB.min) ||
    !validGpuWorkingBudgetMiB(RENDER_INVARIANT_BOUNDS.gpuWorkingBudgetMiB.max) ||
    validGpuWorkingBudgetMiB(RENDER_INVARIANT_BOUNDS.gpuWorkingBudgetMiB.max + 1)
  ) {
    throw new Error('CORE_GPU_WORKING_BUDGET_MIB bounds drifted from [256, 4096]')
  }
}
