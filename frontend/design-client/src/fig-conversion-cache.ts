import type { DocumentPreparationRuntime } from './document-preparation-identity'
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

export async function readFigConversion(key: string): Promise<Conversion | undefined> {
  const record = await readStartupArtifact('fig', key) as CachedConversion | undefined
  if (!(record?.compressed instanceof Blob) || record.compressed.size > COMPRESSED_BYTES ||
      !Array.isArray(record.warnings) || record.warnings.some(warning => typeof warning !== 'string') ||
      !/^[0-9a-f]{64}$/.test(record.digest)) return
  try {
    if (await conversionDigest(record) !== record.digest) return
    let bytes = 0
    const bounded = new TransformStream<Uint8Array, Uint8Array>({ transform(chunk, controller) {
      bytes += chunk.byteLength
      if (bytes > CONVERSION_BYTES) throw new Error('FIG conversion cache exceeds the decoded limit')
      controller.enqueue(chunk)
    } })
    const json = await new Response(record.compressed.stream().pipeThrough(new DecompressionStream('gzip')).pipeThrough(bounded)).text()
    return { json, warnings: record.warnings, droppedOccurrences: record.droppedOccurrences }
  } catch { /* Rebuild from the original FIG on a bad cache payload. */ }
}

export async function writeFigConversion(key: string, conversion: Conversion) {
  if (conversion.json.length > CONVERSION_BYTES) return
  const { json, ...metadata } = conversion
  const blob = new Blob([json])
  if (blob.size > CONVERSION_BYTES) return
  try {
    const compressed = await new Response(blob.stream().pipeThrough(new CompressionStream('gzip'))).blob()
    if (compressed.size > COMPRESSED_BYTES) return
    const record = { ...metadata, compressed }
    const digest = await conversionDigest(record)
    const bytes = compressed.size + 2 * (JSON.stringify(metadata).length + 128)
    if (digest) await writeStartupArtifact('fig', key, { ...record, digest }, bytes)
  } catch { /* The import remains usable without this optional artifact. */ }
}
