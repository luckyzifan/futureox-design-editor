import type { DocumentPreparationRuntime } from './document-preparation-identity'
import { utf8Bytes } from './document-capacity'
import { kernelResourceSha256 } from './kernel/module'
import { readStartupArtifact, writeStartupArtifact } from './startup-artifact-cache'

type Conversion = { json: string; warnings: string[]; droppedOccurrences?: number }
type CachedConversion = Omit<Conversion, 'json'> & { compressed: Blob; digest: string }
const CONVERSION_BYTES = 24 * 1024 ** 2
const COMPRESSED_BYTES = 8 * 1024 ** 2
const encoder = new TextEncoder()

async function conversionDigest(value: Omit<CachedConversion, 'digest'>) {
  const packed = await kernelResourceSha256(new Uint8Array(await value.compressed.arrayBuffer()))
  return packed ? kernelResourceSha256(encoder.encode(JSON.stringify([packed, value.warnings, value.droppedOccurrences]))) : undefined
}

export async function figConversionKey(bytes: Uint8Array, name: string, runtime: DocumentPreparationRuntime) {
  if (typeof indexedDB === 'undefined' || bytes.byteLength < 128 * 1024 || bytes.byteLength > 128 * 1024 ** 2) return
  const source = await kernelResourceSha256(bytes)
  if (source) return kernelResourceSha256(encoder.encode(JSON.stringify([1, source, name, runtime])))
}

// Stop consuming output before Response assembles an oversized blob or string.
function boundedConversion(limit: number) {
  let bytes = 0
  return new TransformStream<Uint8Array, Uint8Array>({ transform(chunk, controller) {
    bytes += chunk.byteLength
    if (bytes > limit) throw new Error('FIG conversion cache exceeds the byte limit')
    controller.enqueue(chunk)
  } })
}

export async function readFigConversion(key: string): Promise<Conversion | undefined> {
  const record = await readStartupArtifact('fig', key) as CachedConversion | undefined
  if (!(record?.compressed instanceof Blob) || record.compressed.size > COMPRESSED_BYTES ||
      !Array.isArray(record.warnings) || record.warnings.some(warning => typeof warning !== 'string') ||
      !/^[0-9a-f]{64}$/.test(record.digest)) return
  try {
    if (await conversionDigest(record) !== record.digest) return
    const decoded = record.compressed.stream().pipeThrough(new DecompressionStream('gzip'))
    const json = await new Response(decoded.pipeThrough(boundedConversion(CONVERSION_BYTES))).text()
    return { json, warnings: record.warnings, droppedOccurrences: record.droppedOccurrences }
  } catch { /* Rebuild from the original FIG on a bad cache payload. */ }
}

// Check in the worker, before transfer. A miss is still diagnostic evidence
// even when the renderer must not retain the wire for a deferred write.
export function figConversionMiss(key: string, json: string) {
  const fits = json.length <= CONVERSION_BYTES &&
    (json.length * 3 <= CONVERSION_BYTES || utf8Bytes(json) <= CONVERSION_BYTES)
  return fits ? { figCacheHit: false, figCacheKey: key } : { figCacheHit: false }
}

// Capture only the cache payload. Closing over a prepared worker reply here
// would pin its entire document graph until the idle task gets a turn.
export function deferFigConversion(key: string, conversion: Conversion) {
  return () => {
    const write = () => void writeFigConversion(key, conversion)
    if (typeof requestIdleCallback === 'function') requestIdleCallback(write, { timeout: 3000 })
    else setTimeout(write, 500)
  }
}

async function writeFigConversion(key: string, conversion: Conversion) {
  if (conversion.json.length > CONVERSION_BYTES) return
  try {
    const { json, ...metadata } = conversion
    const blob = new Blob([json])
    if (blob.size > CONVERSION_BYTES) return
    const stream = blob.stream().pipeThrough(new CompressionStream('gzip'))
    const compressed = await new Response(stream.pipeThrough(boundedConversion(COMPRESSED_BYTES))).blob()
    const record = { ...metadata, compressed }
    const digest = await conversionDigest(record)
    const bytes = compressed.size + 2 * (JSON.stringify(metadata).length + 128)
    if (digest) await writeStartupArtifact('fig', key, { ...record, digest }, bytes)
  } catch { /* The import remains usable without this optional artifact. */ }
}
