import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { afterEach, expect, test, vi } from 'vitest'
import * as identity from './document-preparation-identity'
import { figConversionMiss, readFigConversion } from './fig-conversion-cache'
import { FIG_WARNINGS_TRUNCATED } from './import-warnings'
import { blank } from './model'
import { prepareDesignInWorker, takePreparedDocument } from './prepared-document'
import * as artifacts from './startup-artifact-cache'
import { installTestGlobals } from './test-dom'

const key = 'a'.repeat(64)
const runtime = {
  build: { sourceSha256: key, wasmInputSha256: 'b'.repeat(64) },
  wasmSha256: 'b'.repeat(64), fontSha256: 'c'.repeat(64),
}
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('a cache miss still reports the lookup but offers no write above 24 MiB of UTF-8', () => {
  const limit = 24 * 1024 ** 2
  const eligible = { figCacheHit: false, figCacheKey: key }
  expect(figConversionMiss(key, 'a'.repeat(limit))).toEqual(eligible)
  expect(figConversionMiss(key, 'a'.repeat(limit + 1))).toStrictEqual({ figCacheHit: false })
  const text = '文'.repeat(limit / 3 - 2) + 'ab🌱'
  expect(figConversionMiss(key, text)).toEqual(eligible)
  expect(figConversionMiss(key, text + 'c')).toStrictEqual({ figCacheHit: false })
})

const warnings = ['font', FIG_WARNINGS_TRUNCATED]
async function prepare(cache: { figCacheKey?: string; figCacheHit?: boolean }) {
  let reference!: WeakRef<object>
  let queued: (() => void) | undefined
  class Worker {
    onmessage?: (event: { data: unknown }) => void
    terminate() {}
    postMessage(job: { format?: string }) {
      if (job.format !== 'fig') return
      const document = blank('figure')
      const prepared = { document, runtime, validatedJson: JSON.stringify(document), warnings, droppedOccurrences: 3, ...cache }
      reference = new WeakRef(document)
      this.onmessage!({ data: { prepared } })
    }
  }
  installTestGlobals({ Worker, requestIdleCallback: (run: () => void) => { queued = run } })
  vi.spyOn(identity, 'documentPreparationRuntime').mockReturnValue(runtime)
  const result = await prepareDesignInWorker(new File(['file'], 'sample.fig'), 'fig', runtime, new AbortController().signal, () => true)
  const document = takePreparedDocument(result.prepared)!
  expect(document.name).toBe('figure')
  expect(queued).toBeUndefined()
  result.saveConversion?.()
  return { queued, reference, json: JSON.stringify(document) }
}

test('deferred writes release the adopted graph and still round-trip the exact conversion and warnings', async () => {
  const write = vi.spyOn(artifacts, 'writeStartupArtifact').mockResolvedValue(undefined)
  const { queued, reference, json } = await prepare({ figCacheKey: key, figCacheHit: false })
  // Leave the WeakRef creation job while the idle callback is still pending.
  await new Promise(resolve => setTimeout(resolve, 0))
  const gc = (globalThis as { gc?: () => void }).gc ?? (() => {
    setFlagsFromString('--expose_gc')
    try { return runInNewContext('gc') as () => void }
    finally { setFlagsFromString('--no-expose_gc') }
  })()
  gc()
  expect(reference.deref()).toBeUndefined()
  expect(write).not.toHaveBeenCalled()
  queued!()
  await vi.waitFor(() => expect(write).toHaveBeenCalledOnce())
  const [kind, storedKey, payload] = write.mock.calls[0]
  expect([kind, storedKey]).toEqual(['fig', key])
  const read = vi.spyOn(artifacts, 'readStartupArtifact').mockResolvedValue(payload)
  expect(await readFigConversion(key)).toEqual({ json, warnings, droppedOccurrences: 3 })
  read.mockResolvedValueOnce({ ...payload as object, droppedOccurrences: 4 })
  expect(await readFigConversion(key)).toBeUndefined()
  installTestGlobals({ DecompressionStream: oversizedOutput(24 * 1024 ** 2) })
  expect(await readFigConversion(key)).toBeUndefined()
})

test('hits and misses without a writable key schedule nothing', async () => {
  expect((await prepare({ figCacheHit: true })).queued).toBeUndefined()
  expect((await prepare({ figCacheHit: false })).queued).toBeUndefined()
})

function oversizedOutput(limit: number) {
  return class extends TransformStream<Uint8Array, Uint8Array> {
    constructor() {
      super({ transform() {}, flush(controller) {
        controller.enqueue(new Uint8Array(limit))
        controller.enqueue(Uint8Array.of(0))
      } })
    }
  }
}

test('the cache stops gzip output over 8 MiB before constructing an oversized blob', async () => {
  const write = vi.spyOn(artifacts, 'writeStartupArtifact').mockResolvedValue(undefined)
  const { queued } = await prepare({ figCacheKey: key, figCacheHit: false })
  installTestGlobals({ CompressionStream: oversizedOutput(8 * 1024 ** 2) })
  const blob = vi.spyOn(Response.prototype, 'blob')
  queued!()
  await expect(blob.mock.results[0].value).rejects.toThrow('FIG conversion cache exceeds')
  expect(write).not.toHaveBeenCalled()
})
