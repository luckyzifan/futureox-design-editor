/** Resource admission, never document metadata or an automation permission.
 * The 8x reserve is a heuristic, not an application RSS promise.
 * The pinned budget is shared by the main thread, preparation and rendering.
 */
export const DOCUMENT_REPRESENTATION_RESERVE = 8
export const WASM_ADDRESS_BYTES = 2 ** 32
export const UNKNOWN_RUNTIME_MEMORY_BYTES = 512 * 1024 * 1024
export type DocumentCapacity = Readonly<{ memoryBytes: number; documentBytes: number; nodeCount: number; pageCount: number; source: string }>
let pinned: DocumentCapacity | undefined
function checkedMemory(value: number) {
  if (!Number.isSafeInteger(value) || value < DOCUMENT_REPRESENTATION_RESERVE || value > WASM_ADDRESS_BYTES)
    throw new Error('Invalid trusted document memory budget')
  return value
}
export function capacityFromMemory(memoryBytes: number, source = 'trusted-host'): DocumentCapacity {
  checkedMemory(memoryBytes)
  return Object.freeze({ memoryBytes, documentBytes: Math.floor(memoryBytes / DOCUMENT_REPRESENTATION_RESERVE),
    nodeCount: Math.floor(memoryBytes / 4096), pageCount: Math.floor(memoryBytes / 1024), source })
}
/** Bootstrap-only. Worker messages carry the already pinned host policy, never
 * document properties. Later calls cannot increase or change an active policy. */
export function pinDocumentCapacity(memoryBytes: number, source = 'trusted-host') {
  const next = capacityFromMemory(memoryBytes, source)
  if (pinned && pinned.memoryBytes !== next.memoryBytes) throw new Error('Document capacity is already pinned for this process')
  return pinned ??= next
}
export function macosAvailableMemoryBytes(text: string): number | undefined {
  const size = /page size of ([0-9]+) bytes/.exec(text.split('\n')[0] || '')?.[1]
  if (!size) return undefined
  const page = Number(size)
  if (!Number.isSafeInteger(page) || page < 4096 || page > 65536 || (page & (page - 1)) !== 0) return undefined
  const pages = (label: string) => {
    const value = text.split('\n').find(line => line.startsWith(label))?.slice(label.length).trim()
    return value && /^[0-9]+\.$/.test(value) ? BigInt(value.slice(0, -1)) : undefined
  }
  const free = pages('Pages free:'), inactive = pages('Pages inactive:')
  if (free === undefined || inactive === undefined) return undefined
  const bytes = (free + inactive) * BigInt(page)
  return bytes > 0n && bytes <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(bytes) : undefined
}
let cachedNodeAvailableMemory: { resolved: boolean; bytes: number | undefined } | undefined
function nodeAvailableMemoryBytes(): number | undefined {
  if (typeof process === 'undefined' || process.release?.name !== 'node') return undefined
  if (cachedNodeAvailableMemory?.resolved) return cachedNodeAvailableMemory.bytes
  if (process.platform === 'darwin') {
    // Node's free-memory reading omits reclaimable inactive queues on macOS.
    // Match capacity.rs and document-capacity.mjs using the fixed OS executable.
    try {
      const getBuiltin = (process as typeof process & { getBuiltinModule?: (id: string) => unknown }).getBuiltinModule
      const childProcess = getBuiltin?.('node:child_process') as { execFileSync?: (file: string, args: string[], options: object) => string } | undefined
      const out = childProcess?.execFileSync?.('/usr/bin/vm_stat', [], { encoding: 'utf8', env: { LC_ALL: 'C' }, timeout: 1000, maxBuffer: 16 * 1024 })
      const available = out ? macosAvailableMemoryBytes(out) : undefined
      if (available) {
        cachedNodeAvailableMemory = { resolved: true, bytes: available }
        return available
      }
    } catch { /* Fall back to process.availableMemory when vm_stat is unavailable. */ }
  }
  const available = process.availableMemory?.()
  const bytes = Number.isSafeInteger(available) && available! > 0 ? available : undefined
  cachedNodeAvailableMemory = { resolved: true, bytes }
  return bytes
}
function detectDocumentCapacity(): DocumentCapacity {
  const bridge = typeof window === 'undefined' ? undefined : window.coreDesktop
  if (bridge?.documentCapacity) return capacityFromMemory(bridge.documentCapacity.memoryBytes, 'desktop-startup-resource-budget')
  // Node is used by actual WASM/Editor tests and other trusted local hosts.
  // No browser process shim or document-supplied object is consulted.
  if (typeof process !== 'undefined' && process.release?.name === 'node') {
    const override = process.env.CORE_DOCUMENT_MEMORY_BYTES
    if (override !== undefined) return capacityFromMemory(Number(override), 'trusted-launch')
    const available = nodeAvailableMemoryBytes()
    if (available !== undefined) {
      // Match design-desktop/src/document-capacity.mjs: keep half on constrained
      // hosts, and as availability grows reserve at least 1 GiB and one third.
      const reserve = Math.max(Math.ceil(available / 3), Math.min(1024 * 1024 * 1024, Math.ceil(available / 2)))
      return capacityFromMemory(Math.max(DOCUMENT_REPRESENTATION_RESERVE, Math.min(WASM_ADDRESS_BYTES, available - reserve)), 'runtime-available-memory')
    }
  }
  const hints: number[] = []
  const heap = (typeof performance === 'undefined' ? undefined : (performance as Performance & { memory?: { jsHeapSizeLimit?: number } }).memory?.jsHeapSizeLimit)
  if (heap && Number.isSafeInteger(heap) && heap > 0) hints.push(heap)
  const deviceGiB = typeof navigator === 'undefined' ? undefined : (navigator as Navigator & { deviceMemory?: number }).deviceMemory
  if (deviceGiB && Number.isFinite(deviceGiB) && deviceGiB > 0) hints.push(Math.floor(deviceGiB * 1024 ** 3))
  if (hints.length) return capacityFromMemory(Math.max(16, Math.min(WASM_ADDRESS_BYTES, Math.floor(Math.min(...hints) / 2))), 'browser-reported-resource-headroom')
  // This is deliberately fail-safe, not a claim that wasm32 has 4 GiB free.
  return capacityFromMemory(UNKNOWN_RUNTIME_MEMORY_BYTES, 'unknown-runtime-conservative-fallback')
}
/** Side-effect-free capacity snapshot for module-load callers before a worker
 * or test host pins its trusted startup budget via `pinDocumentCapacity`. */
export function peekDocumentCapacity(): Readonly<{ capacity: DocumentCapacity; pinned: boolean }> {
  if (pinned) return { capacity: pinned, pinned: true }
  return { capacity: detectDocumentCapacity(), pinned: false }
}
export function documentCapacity(): DocumentCapacity {
  if (pinned) return pinned
  const detected = detectDocumentCapacity()
  return pinDocumentCapacity(detected.memoryBytes, detected.source)
}
const utf8Encoder = typeof TextEncoder === 'function' ? new TextEncoder() : undefined
let utf8Scratch: Uint8Array | undefined
/** Exact UTF-8 count without allocating a second document-sized byte array. */
export function utf8Bytes(value: string): number {
  const encoder = utf8Encoder
  if (encoder && typeof encoder.encodeInto === 'function') {
    const scratch = utf8Scratch ??= new Uint8Array(64 * 1024)
    let bytes = 0
    let at = 0
    while (at < value.length) {
      let end = Math.min(value.length, at + 16 * 1024)
      if (end < value.length) {
        const last = value.charCodeAt(end - 1)
        // Never split a surrogate pair across encodeInto chunks.
        if (last >= 0xd800 && last <= 0xdbff) end--
      }
      const { read, written } = encoder.encodeInto(value.slice(at, end), scratch)
      bytes += written
      if (read === 0) break
      at += read
    }
    if (at === value.length) return bytes
    // encodeInto could not consume a unit (only possible with a tiny custom
    // encoder); fall back to the exact scalar count for the remaining suffix.
    return bytes + utf8BytesScalar(value, at)
  }
  return utf8BytesScalar(value, 0)
}
function utf8BytesScalar(value: string, at: number): number {
  let bytes = 0
  for (let i = at; i < value.length; i++) {
    const c = value.charCodeAt(i)
    if (c < 0x80) bytes++
    else if (c < 0x800) bytes += 2
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < value.length && value.charCodeAt(i + 1) >= 0xdc00 && value.charCodeAt(i + 1) <= 0xdfff) { bytes += 4; i++ }
    else bytes += 3
  }
  return bytes
}
/** Serialized export input is already in the renderer and rehydrates into a
 * single model with no draft/history copy. Mirror the kernel's trusted 3/4
 * export allowance so admitted large archives do not hit a fixed 64 MiB cliff. */
export function exportDocumentBytes(policy = documentCapacity()) {
  return Math.max(policy.documentBytes, Math.floor(policy.memoryBytes * 3 / 4))
}
export function assertDocumentBytes(bytes: number, policy = documentCapacity()) {
  if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > policy.documentBytes)
    throw new Error(`DOCUMENT_RESOURCE_LIMIT: ${bytes} serialized bytes exceed this session's ${policy.documentBytes}-byte document allowance (${policy.memoryBytes}-byte working-memory budget; ${DOCUMENT_REPRESENTATION_RESERVE}x heuristic reserve; ${policy.source})`)
}
export function assertDocumentJson(source: string) { assertDocumentBytes(utf8Bytes(source)) }
export function assertDocumentStructure(nodes: number, pages: number) {
  const policy = documentCapacity()
  if (!Number.isSafeInteger(nodes) || nodes < 0 || !Number.isSafeInteger(pages))
    throw new Error('DOCUMENT_STRUCTURE_INVALID: document node and page counts must be non-negative integers')
  if (pages < 1)
    throw new Error('DOCUMENT_STRUCTURE_INVALID: a document must contain at least one page')
  if (pages > policy.pageCount || nodes > policy.nodeCount)
    throw new Error(`DOCUMENT_RESOURCE_LIMIT: document structure exceeds this session's memory allowance (${policy.nodeCount} nodes, ${policy.pageCount} pages; ${policy.source})`)
}
/** Mirror design-desktop/src/document-capacity.mjs: decide when to route a
 * local `.json` / `.sketch` file to the disk-backed LargeDocument source lane
 * before a single in-memory import string dominates renderer memory. */
export function useFileBackedSource(extension: string, size: number, allowance = documentCapacity().documentBytes): boolean {
  if (extension === '.json') return size > allowance
  if (extension !== '.sketch') return false
  return size * 2 + Math.ceil(size / 3) * 8 > allowance
}
