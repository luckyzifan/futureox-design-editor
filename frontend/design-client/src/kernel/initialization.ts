import { webPath } from '../web-path'
import { producerIdentityFields } from '../../../design-desktop/src/render-diagnostic-identity.mjs'

export function kernelAssetPath(path: '/kernel/design_kernel_bg.wasm' | `/fonts/${string}`) {
  const build = producerIdentityFields()
  const version = path.endsWith('.wasm') ? build.producerWasmInputSha256 : build.producerSourceSha256
  return webPath(build.producerIdentityStatus === 2 && version ? `${path}?v=${version}` : path)
}
export type InitializationLease = { signal: AbortSignal; assertCurrent(): void; commit(publish: () => void): void }
type Clock = {
  now(): number
  schedule(callback: () => void, milliseconds: number): ReturnType<typeof setTimeout>
  cancel(timer: ReturnType<typeof setTimeout>): void
}
const clock: Clock = {
  now: () => performance.now(),
  schedule: (callback, milliseconds) => setTimeout(callback, milliseconds),
  cancel: (timer) => clearTimeout(timer),
}

/** Bounds callers' wait and late adoption; it cannot terminate a WASM compilation. */
export class InitializationGate {
  private generation = 0
  private pending: Promise<void> | undefined
  private readonly milliseconds: number
  private readonly clock: Clock
  constructor(milliseconds = 30000, sourceClock: Clock = clock) {
    this.milliseconds = milliseconds
    this.clock = sourceClock
  }
  run(work: (lease: InitializationLease) => Promise<void>): Promise<void> {
    if (this.pending) return this.pending
    const generation = ++this.generation
    const controller = new AbortController()
    const deadline = this.clock.now() + this.milliseconds
    const expired = () => new Error('内核资源初始化超时或已过期；请重试')
    let timer: ReturnType<typeof setTimeout>
    let committed = false
    let resolveCommitted!: () => void
    const completion = new Promise<void>((resolve) => { resolveCommitted = resolve })
    const lease: InitializationLease = {
      signal: controller.signal,
      assertCurrent: () => {
        if (generation !== this.generation || controller.signal.aborted || this.clock.now() >= deadline)
          throw expired()
      },
      commit: (publish) => {
        lease.assertCurrent()
        if (committed) throw new Error('内核初始化已确认')
        publish()
        // Publication is the linearization point. There must be no await in
        // this callback; a trailing promise microtask cannot revoke this success.
        committed = true
        this.clock.cancel(timer!)
        resolveCommitted()
      },
    }
    const timeout = new Promise<never>((_, reject) => {
      timer = this.clock.schedule(() => { controller.abort(); reject(expired()) }, this.milliseconds)
    })
    const attempt = Promise.resolve().then(() => { lease.assertCurrent(); return work(lease) }).then(() => {
      if (!committed) throw new Error('内核初始化未确认完成')
    })
    this.pending = Promise.race([completion, attempt, timeout]).finally(() => {
      this.clock.cancel(timer!)
      controller.abort()
      if (generation === this.generation && !committed) this.pending = undefined
    })
    return this.pending
  }
}

/** Fixed same-origin build assets only; check actual streamed bytes, not just headers. */
export async function readKernelAsset(
  path: '/kernel/design_kernel_bg.wasm' | `/fonts/${string}`,
  limit: number,
  signal: AbortSignal,
): Promise<Uint8Array> {
  const response = await fetch(kernelAssetPath(path), { signal, mode: 'same-origin', redirect: 'error' })
  if (!response.ok) throw new Error(`无法载入内核资源：HTTP ${response.status}`)
  if (Number(response.headers.get('Content-Length')) > limit)
    throw new Error('内核资源超过大小限制')
  if (!response.body) throw new Error('内核资源内容为空')
  return readBoundedBody(response.body, limit, signal)
}

/** Bounded accumulation of one response branch; the byte limit is enforced on
 * actual streamed chunks, never on the Content-Length claim alone. */
async function readBoundedBody(
  body: ReadableStream<Uint8Array>,
  limit: number,
  signal: AbortSignal,
): Promise<Uint8Array> {
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (signal.aborted) throw new Error('内核资源读取已取消')
      if (done) break
      length += value.byteLength
      if (length > limit) throw new Error('内核资源超过大小限制')
      chunks.push(value)
    }
  } catch (error) {
    void reader.cancel().catch(() => {})
    throw error
  } finally {
    reader.releaseLock()
  }
  const bytes = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
  return bytes
}

/** Streaming WASM compilation: V8 compiles while bytes arrive instead of after
 * a full buffered download. The response is tee'd so the identity branch
 * accumulates the exact same bytes for SHA-256 certification — the published
 * hash still proves the compiled module, not a build label. Returns undefined
 * whenever this realm cannot stream or the streaming attempt fails; the caller
 * then falls back to the buffered compile+hash path, which stays the canonical
 * error producer. Fetch/HTTP/limit failures propagate with the same bounded
 * messages as readKernelAsset. */
export async function compileKernelAssetStreaming(
  path: '/kernel/design_kernel_bg.wasm',
  limit: number,
  signal: AbortSignal,
  sha256: (bytes: Uint8Array) => Promise<string | undefined>,
): Promise<{ module: WebAssembly.Module; wasmSha256: string | undefined } | undefined> {
  if (typeof WebAssembly.compileStreaming !== 'function' || typeof TransformStream !== 'function') return undefined
  const response = await fetch(kernelAssetPath(path), { signal, mode: 'same-origin', redirect: 'error' })
  if (!response.ok) throw new Error(`无法载入内核资源：HTTP ${response.status}`)
  if (Number(response.headers.get('Content-Length')) > limit)
    throw new Error('内核资源超过大小限制')
  if (!response.body) throw new Error('内核资源内容为空')
  const mime = (response.headers.get('Content-Type') ?? '').split(';')[0].trim().toLowerCase()
  if (mime !== 'application/wasm' || typeof response.body.tee !== 'function') return undefined
  const [compileBody, identityBody] = response.body.tee()
  // Bound the compile branch by actual streamed bytes as well; a chunked
  // response must not compile past the admitted size on a small header claim.
  let streamed = 0
  const bounded = compileBody.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      streamed += chunk.byteLength
      if (streamed > limit) throw new Error('内核资源超过大小限制')
      controller.enqueue(chunk)
    },
  }))
  // A local abort stops the identity reader at its next chunk boundary and
  // releases its lock through readBoundedBody's own cancel path.
  const stop = new AbortController()
  const forwardAbort = () => stop.abort()
  if (signal.aborted) stop.abort()
  else signal.addEventListener('abort', forwardAbort, { once: true })
  try {
    const [module, wasmSha256] = await Promise.all([
      WebAssembly.compileStreaming(new Response(bounded, { headers: { 'Content-Type': 'application/wasm' } })),
      readBoundedBody(identityBody, limit, stop.signal).then(bytes => sha256(bytes)),
    ])
    return { module, wasmSha256 }
  } catch {
    stop.abort()
    void bounded.cancel().catch(() => {})
    return undefined
  } finally {
    signal.removeEventListener('abort', forwardAbort)
  }
}
