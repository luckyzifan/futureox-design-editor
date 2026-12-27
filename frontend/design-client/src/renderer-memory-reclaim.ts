/** Shared lossless idle-memory reclamation triggered on host memory pressure,
 * explicit reclaim commands, and before parsing or importing large documents.
 * Uses the zero-dependency reclaim bus so callers like DesktopSession never
 * pull in KernelClient (or pin documentCapacity) at module load time. */
import { notifyMemoryReclaim } from './kernel/memory-reclaim-bus'
import { releaseResidentComponentBase } from './kernel/picking'

export const LARGE_DOCUMENT_RECLAIM_BYTES = 16 * 1024 * 1024

export function reclaimRendererIdleMemory(
  desktopSession?: { reclaimInactiveMemory(): boolean } | null,
): void {
  desktopSession?.reclaimInactiveMemory()
  notifyMemoryReclaim()
  releaseResidentComponentBase()
}
