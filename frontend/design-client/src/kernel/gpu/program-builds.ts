import { MAX_GPU_COLD_START_FALLBACK_MS, MIN_GPU_COLD_START_FALLBACK_MS } from '../gpu-cold-start'
// Program builds this worker's devices have in flight.
//
// A device must not be dropped while the list is not empty. Dawn waits for
// every task a dropped device still has pending, on the thread that drops it;
// in Chromium that is the GPU process thread that also presents every frame, so
// nothing reaches the screen until the last of them ends (up to 82-90 s
// measured after a cold-start fallback on Windows). A worker that is given up
// by its client waits for these instead of being ended at once (the worker's
// `quiesce` command).
const pending = new Map<Promise<unknown>, number>()
let coldStartPrograms = false
let buildOwner: (() => number) | undefined

/** Pinned once by the render worker when the trusted desktop bridge forwards
 * `--core-gpu-cold-start-programs`. Never derived from document or request data. */
export function enableColdStartPrograms(): void {
  coldStartPrograms = true
}

export function coldStartProgramsEnabled(): boolean {
  return coldStartPrograms
}

export const GPU_BUILD_PULSE_MS = 2000
/** Keep liveness pulses comfortably inside a host launch budget shorter than
 * the default period so a compiling worker is not reset before its first pulse. */
export function gpuBuildPulseMs(coldStartFallbackMs: unknown): number {
  return typeof coldStartFallbackMs === 'number' && Number.isSafeInteger(coldStartFallbackMs) &&
    coldStartFallbackMs >= MIN_GPU_COLD_START_FALLBACK_MS && coldStartFallbackMs <= MAX_GPU_COLD_START_FALLBACK_MS
    ? Math.min(GPU_BUILD_PULSE_MS, Math.floor(coldStartFallbackMs / 2))
    : GPU_BUILD_PULSE_MS
}

let pulseMs = GPU_BUILD_PULSE_MS
/** Pinned once by the render worker when the trusted desktop bridge forwards
 * `--core-gpu-cold-start-hold-ms`. Never derived from document or request data. */
export function enableColdStartHold(currentRequest: () => number, coldStartFallbackMs?: unknown): void {
  if (buildOwner) return
  buildOwner = currentRequest
  pulseMs = gpuBuildPulseMs(coldStartFallbackMs)
}

let pulse: ReturnType<typeof setTimeout> | undefined
let pulseSequence = 0

// Lazy pipelines can also compile after the device is ready. Only report
// builds belonging to the request the worker is still processing.
function scheduleBuildPulse(post: (message: { id: number; gpuBuildPulse: number }) => void): void {
  if (!buildOwner || pulse !== undefined) return
  pulse = setTimeout(() => {
    pulse = undefined
    if (!pending.size) return
    const id = buildOwner?.()
    if (id) {
      for (const owner of pending.values()) {
        if (owner !== id) continue
        post({ id, gpuBuildPulse: ++pulseSequence })
        break
      }
    }
    scheduleBuildPulse(post)
  }, pulseMs)
}

/** Resolves, at a task boundary, once no program build is in flight: nothing
 * that the last build's continuations start is missed, and nothing else runs
 * between this resolving and the caller ending the worker. */
export async function programBuildsSettled(): Promise<void> {
  const boundary = () => new Promise<void>(resolve => setTimeout(resolve, 0))
  await boundary()
  while (pending.size) {
    await Promise.allSettled(pending.keys())
    await boundary()
  }
}

/** Counts every asynchronous pipeline build of this device until it settles. The programs are not changed. */
export function trackProgramBuilds<T extends GPUDevice>(
  device: T,
  post: (message: { id: number; gpuBuildPulse: number }) => void = message => self.postMessage(message),
): T {
  for (const create of ['createRenderPipelineAsync', 'createComputePipelineAsync'] as const) {
    if (typeof device[create] !== 'function') continue
    const build = (device[create] as (descriptor: never) => Promise<unknown>).bind(device)
    const counted = (descriptor: GPURenderPipelineDescriptor | GPUComputePipelineDescriptor) => {
      const program = build(descriptor as never)
      pending.set(program, buildOwner?.() ?? 0)
      scheduleBuildPulse(post)
      void program.then(() => pending.delete(program), () => pending.delete(program))
      return program
    }
    try {
      Object.defineProperty(device, create, { value: counted, configurable: true, writable: true })
    } catch {
      // A device that rejects own properties keeps its builds uncounted: the
      // caller then settles at once, exactly as it did before.
    }
  }
  return device
}
