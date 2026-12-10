// Program builds this worker's devices have in flight.
//
// A device must not be dropped while the list is not empty. Dawn waits for
// every task a dropped device still has pending, on the thread that drops it;
// in Chromium that is the GPU process thread that also presents every frame, so
// nothing reaches the screen until the last of them ends (up to 82-90 s
// measured after a cold-start fallback on Windows). A worker that is given up
// by its client waits for these instead of being ended at once (the worker's
// `quiesce` command).
const pending = new Set<Promise<unknown>>()
let coldStartPrograms = false

/** Pinned once by the render worker when the trusted desktop bridge forwards
 * `--core-gpu-cold-start-programs`. Never derived from document or request data. */
export function enableColdStartPrograms(): void {
  coldStartPrograms = true
}

export function coldStartProgramsEnabled(): boolean {
  return coldStartPrograms
}

/** Resolves, at a task boundary, once no program build is in flight: nothing
 * that the last build's continuations start is missed, and nothing else runs
 * between this resolving and the caller ending the worker. */
export async function programBuildsSettled(): Promise<void> {
  const boundary = () => new Promise<void>(resolve => setTimeout(resolve, 0))
  await boundary()
  while (pending.size) {
    await Promise.allSettled([...pending])
    await boundary()
  }
}

/** Counts every asynchronous pipeline build of this device until it settles. The programs are not changed. */
export function trackProgramBuilds<T extends GPUDevice>(device: T): T {
  for (const create of ['createRenderPipelineAsync', 'createComputePipelineAsync'] as const) {
    if (typeof device[create] !== 'function') continue
    const build = (device[create] as (descriptor: never) => Promise<unknown>).bind(device)
    const counted = (descriptor: GPURenderPipelineDescriptor | GPUComputePipelineDescriptor) => {
      const program = build(descriptor as never)
      pending.add(program)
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
