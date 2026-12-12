import { color_encode_display_f16 } from '../generated/design-kernel/design_kernel'
import { initializeKernelModule, kernelModuleReady } from './module'

/** Both presentation realms use the same WASM color transform and half-float
 * rounding. The color space and serialized settings travel with the input. */
export function encodeDisplayHalfFloat(
  linear: Float32Array,
  settingsJson: string,
  space: DisplayEncodeSpace,
): Uint16Array {
  return color_encode_display_f16(linear, settingsJson, space)
}

export type DisplayEncodeSpace = 'srgb' | 'display-p3'

/** Wire request: `linear` always travels as a transferred private copy, so a
 * caller-owned buffer is never detached by the send. */
export type DisplayEncodeRequest = {
  id: number
  linear: Float32Array
  settingsJson: string
  space: DisplayEncodeSpace
}

/** Structured, content-free reply: half-float bytes or a bounded failure code.
 * Raw error text never crosses the boundary (diagnostic rule 4). */
export type DisplayEncodeFailure =
  | 'encode-failed'
  | 'encode-superseded'
  | 'encode-worker-error'
  | 'encode-worker-unavailable'
export type DisplayEncodeReply = {
  id: number
  half?: Uint16Array
  failure?: DisplayEncodeFailure
}

/** The exact computation the worker realm runs on a decoded request. Kept in
 * this shared module (not the worker entry) so byte-equality tests exercise
 * the same call the real entry makes, without spawning a Worker. Kernel
 * initialization is idempotent per realm; the worker realm owns its own. */
export async function handleDisplayEncodeRequest(
  request: DisplayEncodeRequest,
): Promise<DisplayEncodeReply> {
  try {
    if (!kernelModuleReady()) await initializeKernelModule()
    return {
      id: request.id,
      half: encodeDisplayHalfFloat(request.linear, request.settingsJson, request.space),
    }
  } catch {
    return { id: request.id, failure: 'encode-failed' }
  }
}
