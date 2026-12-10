import { color_encode_display, float16_encode } from '../generated/design-kernel/design_kernel'
import { initializeKernelModule, kernelModuleReady } from './module'

/** The ONE display encode shared by the synchronous main-thread path and the
 * strict opt-in encode worker (`VITE_DESIGN_HDR_WORKER_ENCODE === '1'`).
 * Never duplicate this sequence: both realms must run this exact pure function
 * so identical `(linear, settingsJson, space)` inputs always produce
 * bit-identical half-float bytes. `settingsJson` is the exact
 * `JSON.stringify(ColorSettings)` text computed once at the call site, so no
 * realm-dependent serialization can drift; everything the encode depends on
 * (colour space, settings) crosses the worker as immutable parameters. */
export function encodeDisplayHalfFloat(
  linear: Float32Array,
  settingsJson: string,
  space: DisplayEncodeSpace,
): Uint16Array {
  return float16_encode(color_encode_display(linear, settingsJson, space))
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
