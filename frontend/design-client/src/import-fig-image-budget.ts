/** Bounded image-asset lookup and incremental raw-buffer release for `.fig`
 * imports. Enforces the session's `documentCapacity().documentBytes` ceiling on
 * cumulative unique referenced image data-URI expansion BEFORE base64 encoding,
 * and releases standalone DEFLATE image payloads immediately once encoded so
 * raw bytes and base64 strings are never held simultaneously. */
import { assertDocumentBytes, documentCapacity, type DocumentCapacity } from './document-capacity'
import { UnreadableFigImage, validateFigImageBytes } from './import-fig-image'
import { detachStandaloneBuffer } from './replace-root-document-id'

export type EncodedFigImage = { uri: string; width: number; height: number }
export type FigImageLookupResult =
  | { status: 'missing' }
  | { status: 'unreadable'; reason?: string }
  | { status: 'ok'; image: EncodedFigImage }

type CachedEntry =
  | { ok: true; image: EncodedFigImage }
  | { ok: false; reason?: string }

function encodedDataUriBytes(mime: string, rawByteLength: number): number {
  // `"data:"` (5) + mime + `";base64,"` (8) + base64 payload (4 * ceil(n / 3)).
  return 13 + mime.length + Math.ceil(rawByteLength / 3) * 4
}

export function createFigImageStore(
  files: Record<string, Uint8Array>,
  archiveBuffer: ArrayBufferLike,
  colorManaged: boolean,
  getBlob: (index: number) => Uint8Array,
  encodeBase64: (bytes: Uint8Array) => string,
  capacityPolicy?: DocumentCapacity,
) {
  const keyAliases = new Map<string, string>()
  const rawByKey = new Map<string, Uint8Array>()
  const encodedByKey = new Map<string, CachedEntry>()
  const encodedInline = new WeakMap<Uint8Array, CachedEntry>()
  let cumulativeUniqueEncodedBytes = 0

  for (const [entryPath, payload] of Object.entries(files)) {
    const lower = entryPath.toLowerCase()
    if (!lower.startsWith('images/')) continue
    rawByKey.set(entryPath, payload)
    keyAliases.set(entryPath, entryPath)
    const rest = lower.slice(7)
    if (!keyAliases.has(lower)) keyAliases.set(lower, entryPath)
    if (!keyAliases.has(rest)) keyAliases.set(rest, entryPath)
    const stripped = rest.replace(/\.(png|jpe?g|webp|gif|tiff?)$/, '')
    if (stripped !== rest) {
      if (!keyAliases.has(`images/${stripped}`)) keyAliases.set(`images/${stripped}`, entryPath)
      if (!keyAliases.has(stripped)) keyAliases.set(stripped, entryPath)
    }
  }

  const encodeUniqueBytes = (bytes: Uint8Array): CachedEntry => {
    try {
      const validated = validateFigImageBytes(bytes, colorManaged)
      const uriBytes = encodedDataUriBytes(validated.mime, bytes.byteLength)
      const policy = capacityPolicy ?? documentCapacity()
      assertDocumentBytes(cumulativeUniqueEncodedBytes + uriBytes, policy)
      cumulativeUniqueEncodedBytes += uriBytes
      return {
        ok: true,
        image: {
          uri: `data:${validated.mime};base64,${encodeBase64(bytes)}`,
          width: validated.width,
          height: validated.height,
        },
      }
    } catch (error) {
      if (!(error instanceof UnreadableFigImage)) throw error
      return { ok: false, reason: error.reason }
    }
  }

  const resolveArchiveKey = (key: string): FigImageLookupResult => {
    const cached = encodedByKey.get(key)
    if (cached) {
      return cached.ok
        ? { status: 'ok', image: cached.image }
        : { status: 'unreadable', reason: cached.reason }
    }
    const raw = rawByKey.get(key) ?? files[key]
    if (!raw) return { status: 'missing' }
    const entry = encodeUniqueBytes(raw)
    encodedByKey.set(key, entry)
    rawByKey.delete(key)
    delete files[key]
    detachStandaloneBuffer(raw, archiveBuffer)
    return entry.ok
      ? { status: 'ok', image: entry.image }
      : { status: 'unreadable', reason: entry.reason }
  }

  const resolveInlineBytes = (bytes: Uint8Array): FigImageLookupResult => {
    let cached = encodedInline.get(bytes)
    if (!cached) {
      cached = encodeUniqueBytes(bytes)
      encodedInline.set(bytes, cached)
    }
    return cached.ok
      ? { status: 'ok', image: cached.image }
      : { status: 'unreadable', reason: cached.reason }
  }

  const lookupArchiveKey = (img: Record<string, unknown>): string | undefined => {
    const hashValue = img.hash
    if (hashValue && typeof hashValue === 'object' && 'length' in hashValue) {
      const hash = Array.from(hashValue as ArrayLike<unknown>, v => Number(v).toString(16).padStart(2, '0')).join('').toLowerCase()
      if (hash) {
        const direct = `images/${hash}`
        if (rawByKey.has(direct) || encodedByKey.has(direct) || Object.hasOwn(files, direct)) return direct
        const alias = keyAliases.get(hash) ?? keyAliases.get(direct)
        if (alias) return alias
      }
    }
    for (const refKey of ['dataRef', 'bytesRef'] as const) {
      const ref = img[refKey]
      if (typeof ref === 'string' && ref) {
        if (rawByKey.has(ref) || encodedByKey.has(ref) || Object.hasOwn(files, ref)) return ref
        const norm = ref.replace(/^\.\//, '').toLowerCase()
        if (rawByKey.has(norm) || encodedByKey.has(norm) || Object.hasOwn(files, norm)) return norm
        const alias = keyAliases.get(norm) ?? keyAliases.get(`images/${norm}`)
        if (alias) return alias
      }
    }
    return undefined
  }

  const resolveOne = (img: unknown): FigImageLookupResult => {
    if (!img || typeof img !== 'object') return { status: 'missing' }
    const record = img as Record<string, unknown>
    if (record.bytes instanceof Uint8Array && record.bytes.length) {
      return resolveInlineBytes(record.bytes)
    }
    const key = lookupArchiveKey(record)
    if (key !== undefined) return resolveArchiveKey(key)
    if (record.dataBlob !== undefined) {
      return resolveInlineBytes(getBlob(record.dataBlob as number))
    }
    return { status: 'missing' }
  }

  return {
    resolve(primary: unknown, fallback?: unknown): FigImageLookupResult {
      const first = resolveOne(primary)
      if (first.status !== 'missing') return first
      return fallback !== undefined ? resolveOne(fallback) : first
    },
    releaseUnreferencedRaw(): void {
      for (const [key, raw] of rawByKey) {
        delete files[key]
        detachStandaloneBuffer(raw, archiveBuffer)
      }
      rawByKey.clear()
    },
  }
}
