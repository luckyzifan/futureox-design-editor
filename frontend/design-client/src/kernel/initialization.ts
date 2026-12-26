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
  const hint = Number(response.headers.get('Content-Length'))
  if (hint > limit)
    throw new Error('内核资源超过大小限制')
  if (!response.body) throw new Error('内核资源内容为空')
  return readBoundedBody(response.body, limit, signal, hint)
}

/** The desktop protocol supplies an exact length for local assets. Copy each
 * chunk into its final position immediately, so the complete response and
 * its concatenation need not coexist. A length is only an allocation hint.
 * An absent or inaccurate hint still uses the exact bytes actually read. */
async function readBoundedBody(
  body: ReadableStream<Uint8Array>,
  limit: number,
  signal: AbortSignal,
  hint: number,
  consume?: (chunk: Uint8Array) => void,
): Promise<Uint8Array> {
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let length = 0
  let target: Uint8Array | undefined
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (signal.aborted) throw new Error('内核资源读取已取消')
      if (done) break
      if (!value.byteLength) continue
      const end = length + value.byteLength
      if (end > limit) throw new Error('内核资源超过大小限制')
      if (!length && Number.isSafeInteger(hint) && hint >= end && hint <= limit)
        target = new Uint8Array(hint)
      if (target && end > target.length) {
        chunks.push(target.subarray(0, length))
        target = undefined
      }
      if (target) {
        target.set(value, length)
        consume?.(target.subarray(length, end))
      } else {
        chunks.push(value)
        consume?.(value)
      }
      length = end
    }
  } catch (error) {
    void reader.cancel().catch(() => {})
    throw error
  } finally {
    reader.releaseLock()
  }
  // Buffered compilation consumes the entire backing ArrayBuffer.
  if (target) return length === target.length ? target : target.slice(0, length)
  const bytes = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
  return bytes
}

/** Compile while the response arrives and certify those exact bytes. If the
 * streaming compiler rejects them or the server uses a generic MIME, the
 * buffered compiler receives the same admitted body. */
export async function compileKernelAssetStreaming(
  path: '/kernel/design_kernel_bg.wasm',
  limit: number,
  signal: AbortSignal,
  sha256: (bytes: Uint8Array) => Promise<string | undefined>,
): Promise<{ module: WebAssembly.Module; wasmSha256: string | undefined } | undefined> {
  if (typeof WebAssembly.compileStreaming !== 'function' || typeof ReadableStream !== 'function') return undefined
  const response = await fetch(kernelAssetPath(path), { signal, mode: 'same-origin', redirect: 'error' })
  if (!response.ok) throw new Error(`无法载入内核资源：HTTP ${response.status}`)
  const hint = Number(response.headers.get('Content-Length'))
  if (hint > limit)
    throw new Error('内核资源超过大小限制')
  if (!response.body) throw new Error('内核资源内容为空')
  const mime = (response.headers.get('Content-Type') ?? '').split(';')[0].trim().toLowerCase()
  // One reader owns admission, cancellation and the fallback bytes. The
  // compiler receives views into the admitted body, with no transform/tee
  // queues. A compiler that stops consuming must not cancel the local read.
  let sink: ReadableStreamDefaultController<Uint8Array> | undefined
  let streamed: Promise<WebAssembly.Module | undefined> | undefined
  if (mime === 'application/wasm') {
    const input = new ReadableStream<Uint8Array>({
      start(controller) { sink = controller },
      cancel() { sink = undefined },
    })
    streamed = Promise.resolve().then(() => WebAssembly.compileStreaming(
      new Response(input, { headers: { 'Content-Type': 'application/wasm' } }),
    )).catch(() => {
      sink = undefined
      void input.cancel().catch(() => {})
      return undefined
    })
  }
  let bytes: Uint8Array
  try {
    bytes = await readBoundedBody(response.body, limit, signal, hint, chunk => sink?.enqueue(chunk))
    sink?.close()
  } catch (error) {
    sink?.error(error)
    throw error
  }
  const compilation = Promise.resolve(streamed).then(module => {
    if (signal.aborted) throw new Error('内核资源读取已取消')
    return module ?? WebAssembly.compile(bytes.buffer as ArrayBuffer)
  })
  const [module, wasmSha256] = await Promise.all([compilation, sha256(bytes)])
  return { module, wasmSha256 }
}
