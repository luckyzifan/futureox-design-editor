/** Safe buffer detachment and top-level JSON `"id"` rewriting helpers that
 * avoid retaining duplicate multi-hundred-MiB buffers or re-serializing huge
 * prepared documents during import and copy-fork workflows. */

type TransferableArrayBuffer = ArrayBuffer & {
  readonly detached?: boolean
  transfer?(newByteLength?: number): ArrayBuffer
}

/** Synchronously release an exclusively owned ArrayBuffer back to the allocator
 * when the runtime supports ES2024 `ArrayBuffer.prototype.transfer`. */
export function detachArrayBuffer(buffer: ArrayBuffer | null | undefined): boolean {
  if (!buffer) return false
  const candidate = buffer as TransferableArrayBuffer
  if (typeof candidate.transfer !== 'function' || candidate.detached) return false
  try {
    candidate.transfer(0)
    return true
  } catch {
    return false
  }
}

/** Detach a `Uint8Array`'s backing store only when it is an exclusive full-buffer
 * allocation distinct from a caller-owned `sharedBacking` buffer. */
export function detachStandaloneBuffer(
  view: Uint8Array | null | undefined,
  sharedBacking?: ArrayBufferLike,
): boolean {
  if (!view || !(view.buffer instanceof ArrayBuffer)) return false
  if (view.buffer === sharedBacking) return false
  if (view.byteOffset !== 0 || view.byteLength !== view.buffer.byteLength) return false
  return detachArrayBuffer(view.buffer)
}

function skipWhitespace(json: string, start: number): number {
  let i = start
  const len = json.length
  while (i < len) {
    const ch = json.charCodeAt(i)
    if (ch === 32 || ch === 9 || ch === 10 || ch === 13) i++
    else break
  }
  return i
}

function skipJsonString(json: string, start: number): number {
  const len = json.length
  if (start >= len || json.charCodeAt(start) !== 34) return -1
  let i = start + 1
  while (i < len) {
    const ch = json.charCodeAt(i)
    if (ch === 34) return i + 1
    if (ch === 92) {
      i += 2
      if (i > len) return -1
      continue
    }
    if (ch < 32) return -1
    i++
  }
  return -1
}

function skipJsonValue(json: string, start: number): number {
  const len = json.length
  if (start >= len) return -1
  const first = json.charCodeAt(start)
  if (first === 34) return skipJsonString(json, start)
  if (first === 123 || first === 91) {
    let depth = 1
    let i = start + 1
    while (i < len && depth > 0) {
      const ch = json.charCodeAt(i)
      if (ch === 34) {
        i = skipJsonString(json, i)
        if (i < 0) return -1
        continue
      }
      if (ch === 123 || ch === 91) depth++
      else if (ch === 125 || ch === 93) depth--
      i++
    }
    return depth === 0 ? i : -1
  }
  let i = start
  while (i < len) {
    const ch = json.charCodeAt(i)
    if (ch === 32 || ch === 9 || ch === 10 || ch === 13 || ch === 44 || ch === 125 || ch === 93) break
    i++
  }
  return i > start ? i : -1
}

function isTopLevelIdKey(json: string, start: number, end: number): boolean {
  if (end - start === 4) {
    return json.charCodeAt(start + 1) === 105 && json.charCodeAt(start + 2) === 100
  }
  const raw = json.slice(start, end)
  if (!raw.includes('\\')) return false
  try {
    return JSON.parse(raw) === 'id'
  } catch {
    return false
  }
}

/** Replace only the root JSON object's `"id"` string property.
 * Returns `undefined` (failing closed) if the root is not a JSON object, `"id"`
 * is missing/non-string/duplicated, `expectedId` does not match, or syntax is
 * invalid. When `canonical` is true (JSON produced by `JSON.stringify` of a
 * validated `DesignDocument`), splices in O(1) as soon as root `"id"` matches. */
export function replaceRootDocumentId(
  json: string,
  expectedId: string | undefined,
  nextId: string,
  options?: { canonical?: boolean },
): string | undefined {
  if (typeof nextId !== 'string' || !nextId.length) return undefined
  const span = rootIdSpan(json, expectedId, options?.canonical === true)
  if (span) return json.slice(0, span.start) + JSON.stringify(nextId) + json.slice(span.end)
}

/** Check an already validated workspace payload without parsing another copy of the graph. */
export function matchesRootDocumentId(json: string, id: string): boolean {
  return !!id && !!rootIdSpan(json, id, false)
}

function rootIdSpan(json: string, expectedId: string | undefined, canonical: boolean) {
  if (typeof json !== 'string') return undefined
  let pos = skipWhitespace(json, 0)
  if (pos >= json.length || json.charCodeAt(pos) !== 123) return undefined
  pos = skipWhitespace(json, pos + 1)
  if (pos >= json.length || json.charCodeAt(pos) === 125) return undefined
  let match: { start: number; end: number } | undefined
  while (pos < json.length) {
    if (json.charCodeAt(pos) !== 34) return undefined
    const keyEnd = skipJsonString(json, pos)
    if (keyEnd < 0) return undefined
    const isId = isTopLevelIdKey(json, pos, keyEnd)
    pos = skipWhitespace(json, keyEnd)
    if (pos >= json.length || json.charCodeAt(pos) !== 58) return undefined
    pos = skipWhitespace(json, pos + 1)
    if (isId) {
      if (match) return undefined
      if (pos >= json.length || json.charCodeAt(pos) !== 34) return undefined
      const valEnd = skipJsonString(json, pos)
      if (valEnd < 0) return undefined
      let parsed: unknown
      try {
        parsed = JSON.parse(json.slice(pos, valEnd))
      } catch {
        return undefined
      }
      if (typeof parsed !== 'string') return undefined
      if (expectedId !== undefined ? parsed !== expectedId : parsed.length === 0) return undefined
      match = { start: pos, end: valEnd }
      if (canonical) return match
      pos = valEnd
    } else {
      pos = skipJsonValue(json, pos)
      if (pos < 0) return undefined
    }
    pos = skipWhitespace(json, pos)
    if (pos >= json.length) return undefined
    const sep = json.charCodeAt(pos)
    if (sep === 44) {
      pos = skipWhitespace(json, pos + 1)
      continue
    }
    if (sep === 125) {
      pos = skipWhitespace(json, pos + 1)
      if (pos !== json.length) return undefined
      return match
    }
    return undefined
  }
}
