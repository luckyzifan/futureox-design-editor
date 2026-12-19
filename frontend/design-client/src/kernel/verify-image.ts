import { VectorEngine } from '../generated/design-kernel/design_kernel'

/** Validate a bounded in-memory image with the same decoder used by the editor. */
export function verifyKernelImage(dataUrl: string) {
  const engine = new VectorEngine()
  try { engine.image_info(dataUrl) } finally { engine.free() }
}
