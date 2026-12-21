import type { ExactImageTable } from './types'

/** Consecutive frames of ≥4× overprovision before a geometry buffer shrinks. */
export const CAPACITY_SHRINK_FRAMES = 60
// A second bound in addition to the renderer's unchanged working-set budget.
// Count unique pinned sources conservatively even though their bytes already
// belong to the renderer ledger. Never accumulate an unlimited GPU backlog.
export const IMAGE_RETIREMENT_BATCHES = 3
export const IMAGE_RETIREMENT_BYTES = 64 * 1024 * 1024
export type ImageTableRetirement = {
  tables: readonly ExactImageTable[]
  epoch: number
  complete: boolean
  error?: unknown
}
/** How long a parked driver keeps its (non-lost) device and compiled pipelines
 * between a dispose and the next matching create. Preview-tile budget recovery
 * disposes and immediately re-creates the whole GPU stack; parking lets that
 * re-entry reuse the device and pipelines instead of paying a full
 * adapter/device/pipeline rebuild. Idle entries are reaped so the memory
 * returns when no recovery follows (freeGPUMemoryForWorker semantics). */
export const PARKED_REAP_MS = 30_000
