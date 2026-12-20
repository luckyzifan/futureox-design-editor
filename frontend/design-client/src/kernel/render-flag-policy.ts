/** Typed single-source-of-truth registry for critical render execution flags,
 * generation-gate semantics, and precision invariants. Pure zero-DOM/React
 * module so contract checks execute without browser or framework packages. */
import { hostRenderPolicy, validGpuWorkingBudgetMiB } from './render-policy'
import { usesDisplayTentRadiusIntent } from './display-tent-radius-intent'

/** Experimental render paths that MUST remain strict opt-in (`=== '1'`).
 * Never flip any of these to `!== '0'` without explicit paired A/B evidence
 * and moving the flag into PROMOTED_DEFAULT_ON_FLAGS. */
export const EXPERIMENTAL_OPT_IN_FLAGS = [
  'VITE_DESIGN_ADAPTIVE_PAN_TILES',
  'VITE_DESIGN_ALLOCATION_STACK',
  'VITE_DESIGN_BOUNDED_RESIZE_PREVIEW',
  'VITE_DESIGN_BYTE_TENT_PREFIX',
  'VITE_DESIGN_CANVAS_CAMERA_FREE',
  'VITE_DESIGN_CANVAS_GAUSSIAN_2PASS',
  'VITE_DESIGN_CANVAS_TEXTURE_PROCEDURAL',
  'VITE_DESIGN_CONSTANT_COVERAGE',
  'VITE_DESIGN_CPU_TILE_POOL',
  'VITE_DESIGN_RESIDENT_VERTEX_BANKS',
  'VITE_DESIGN_DEFER_DRAG_REPARENT',
  'VITE_DESIGN_DEFERRED_PANEL_RELEASE',
  'VITE_DESIGN_DISPLAY_HALF_FLOAT',
  'VITE_DESIGN_DISPLAY_TENT_RADIUS',
  'VITE_DESIGN_EMPTY_SCENE_COMPOSE',
  'VITE_DESIGN_EXACT_CLAMP_PREFIX',
  'VITE_DESIGN_EXACT_WHOLE_TENT_2048',
  'VITE_DESIGN_GPU_DRIVEN_BINS',
  'VITE_DESIGN_GPU_IMAGE_ADJUST',
  'VITE_DESIGN_HARDWARE_LINEAR_DISPLAY',
  'VITE_DESIGN_HDR',
  'VITE_DESIGN_HDR_WORKER_ENCODE',
  'VITE_DESIGN_KERNEL_CACHE',
  'VITE_DESIGN_LARGE_SHADOW_TENT',
  'VITE_DESIGN_NAVIGATION_SCHEDULE_HOLD',
  'VITE_DESIGN_NATIVE_NAVIGATION',
  'VITE_DESIGN_OVERVIEW_WARM_AFTER_PRESENT',
  'VITE_DESIGN_PACKED_COVERAGE',
  'VITE_DESIGN_PIPELINE_IDLE_WARMUP',
  'VITE_DESIGN_PREFIX_COMPUTE_ALPHA',
  'VITE_DESIGN_PARALLEL_TILE_COMPILE',
  'VITE_DESIGN_RECYCLE_PROGRAMS',
  'VITE_DESIGN_RENDER_BUNDLES',
  'VITE_DESIGN_READBACK_STAGING_POOL',
  'VITE_DESIGN_RESIDENT_HDR',
  'VITE_DESIGN_RIGID_SIBLING_SELECTION',
  'VITE_DESIGN_WIDE_MOVE_PREVIEW',
  'VITE_DESIGN_SHARP_ZOOM',
  'VITE_DESIGN_SPATIAL_SOLID_BATCH',
  'VITE_DESIGN_SPARSE_COVERAGE',
  'VITE_DESIGN_SPARSE_TRANSFORM_UPLOAD',
  'VITE_DESIGN_SPARSE_VERTEX_UPLOAD',
  'VITE_DESIGN_TEXT_SELECTION_WARM',
  'VITE_DESIGN_TILE_BATCH',
  'VITE_DESIGN_VECTOR_SELECTION_WARM',
  'VITE_DESIGN_VIEWPORT_POSE_WARM',
  'VITE_DESIGN_VIEWPORT_SOLIDS',
  'VITE_DESIGN_WASM_THREADS',
  'VITE_DESIGN_WORKER_OFFSCREEN_PRESENT',
  'VITE_DESIGN_ZERO_PHASE_SAMPLING',
] as const

/** Promoted paths that default ON and retain an explicit `'0'` kill switch
 * (`!== '0'`) for negative-control bisection. */
export const PROMOTED_DEFAULT_ON_FLAGS = [
  'VITE_DESIGN_ADAPTIVE_TILE_BUDGET',
  'VITE_DESIGN_ANALYTIC_POSE_DEMAND',
  'VITE_DESIGN_ATOMIC_VIEWPORT_REFINE',
  'VITE_DESIGN_BOUNDED_ANALYTIC_LEAF',
  'VITE_DESIGN_CAMERA_CADENCE',
  'VITE_DESIGN_CANONICAL_OPTICAL_DAMAGE',
  'VITE_DESIGN_CANONICAL_TILE_COMPILE',
  'VITE_DESIGN_CANONICAL_TILE_COMPILE_AHEAD',
  'VITE_DESIGN_CANONICAL_TILE_COMPILE_PARTS',
  'VITE_DESIGN_CANONICAL_TILE_HISTORY',
  'VITE_DESIGN_CANONICAL_TILE_POSE_SOURCE',
  'VITE_DESIGN_CANONICAL_TILE_SCISSOR',
  'VITE_DESIGN_CANONICAL_VECTOR_CAPTURE_BASIS',
  'VITE_DESIGN_CANONICAL_VECTOR_DIAGONAL_SWEEP',
  'VITE_DESIGN_CANONICAL_VECTOR_DIRECT_PREPARATION',
  'VITE_DESIGN_CANONICAL_VECTOR_POSE_QUEUE',
  'VITE_DESIGN_CANONICAL_VECTOR_TERMINAL_WINDOW',
  'VITE_DESIGN_CANONICAL_VECTOR_TRAVEL',
  'VITE_DESIGN_CANVAS_BLUR_FLOAT',
  'VITE_DESIGN_CANVAS_COMPILE_PORT',
  'VITE_DESIGN_COLD_BIDIRECTIONAL_CAPTURE',
  'VITE_DESIGN_COLD_DIRECTIONAL_CAPTURE',
  'VITE_DESIGN_COLD_FIRST_DIRECT_PREPARATION',
  'VITE_DESIGN_COLD_FIRST_MOVED_CAPTURE',
  'VITE_DESIGN_COLD_INNER_SHADOW_SCOPE',
  'VITE_DESIGN_COLD_POSE_BOOTSTRAP',
  'VITE_DESIGN_CULL_EMPTY_LOCAL_GAUSSIAN',
  'VITE_DESIGN_CULL_RELEASE_GAUSSIAN',
  'VITE_DESIGN_DOUBLE_BUFFER_PRESENT',
  'VITE_DESIGN_DYNAMIC_UNIFORMS',
  'VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC',
  'VITE_DESIGN_FIRST_INPUT_NATIVE_RASTER',
  'VITE_DESIGN_GAUSSIAN_AUTO',
  'VITE_DESIGN_GPU_ZOOM',
  'VITE_DESIGN_NATIVE_HISTORY_EARLY_SYNC',
  'VITE_DESIGN_NATIVE_HISTORY_INLINE_PATCH',
  'VITE_DESIGN_NATIVE_HISTORY_INVERSE_DAMAGE',
  'VITE_DESIGN_NATIVE_LEAF_HISTORY',
  'VITE_DESIGN_NATIVE_LEAF_RELEASE_INLINE_PATCH',
  'VITE_DESIGN_NATIVE_TEXT_DIRECT_PREPARATION',
  'VITE_DESIGN_NESTED_SPLIT_DRAG',
  'VITE_DESIGN_PAN_COALESCE_ACK',
  'VITE_DESIGN_PAN_TILE_CONTINUATION',
  'VITE_DESIGN_PRESENTER_TEXTURE_POOL',
  'VITE_DESIGN_QUEUED_NATIVE_LEAF',
  'VITE_DESIGN_RESIDENT_DISPLAY',
  'VITE_DESIGN_RESIDENT_HISTORY',
  'VITE_DESIGN_RR_ANALYTIC_BOUNDS',
  'VITE_DESIGN_SAMPLE_ONLY_COVERAGE',
  'VITE_DESIGN_SCALAR_MASK_EXTREMA',
  'VITE_DESIGN_SHADER_SPECIALIZATION',
  'VITE_DESIGN_SOURCE_TILE_BYTES',
  'VITE_DESIGN_TIGHT_OPTICAL_TILE_DAMAGE',
  'VITE_DESIGN_TILE_FRAGMENT_CACHE',
  'VITE_DESIGN_VIEWPORT_PREVIEW',
  'VITE_DESIGN_WHOLE_VIEWPORT_REFINE',
  'VITE_DESIGN_WORKER_POSES',
] as const

/** Promoted default-on Rust kernel environment flags cached once per process
 * via `OnceLock` (`design-studio/crates/design-kernel/src/pose_geometry.rs`).
 * Only the exact string `'0'` disables them for negative-control bisection. */
export const RUST_KERNEL_DEFAULT_ON_FLAGS = [
  'FUTUREOX_LINE_BASIS',
  'FUTUREOX_POSE_GEOMETRY',
] as const

/** Strict opt-in Rust kernel flags (`=== '1'`), cached once per process. */
export const RUST_KERNEL_OPT_IN_FLAGS = [
  'FUTUREOX_CUDA_PREVIEW',
  'FUTUREOX_LINE_BASIS_STRICT',
  'FUTUREOX_PARALLEL_TILE_GEOMETRY',
] as const

export type ExperimentalOptInFlag = (typeof EXPERIMENTAL_OPT_IN_FLAGS)[number]
export type PromotedDefaultOnFlag = (typeof PROMOTED_DEFAULT_ON_FLAGS)[number]
export type RustKernelDefaultOnFlag = (typeof RUST_KERNEL_DEFAULT_ON_FLAGS)[number]
export type RustKernelOptInFlag = (typeof RUST_KERNEL_OPT_IN_FLAGS)[number]
export type RenderGenerationStatus = 'current' | 'stale' | 'invalid'

export const RENDER_INVARIANT_BOUNDS = Object.freeze({
  maxPreviewScaleRatio: 2,
  gpuWorkingBudgetMiB: Object.freeze({ min: 256, max: 4096 }),
  cpuTileWorkers: Object.freeze({ min: 1, defaultMax: 8, hardMax: 16 }),
  desktopFullMathDefault: true,
})

/** Strict opt-in evaluator: only the exact string `'1'` enables the flag. */
export function isOptInFlagEnabled(
  env: Readonly<Record<string, unknown>>,
  flag: ExperimentalOptInFlag,
): boolean {
  return env[flag] === '1'
}

export function movePreviewPoseLimit(value: unknown): number {
  return value === '1' ? 4096 : 256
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
