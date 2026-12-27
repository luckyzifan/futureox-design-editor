// Trusted startup policy, never authored metadata or a renderer/MCP parameter.
import { totalmem, freemem } from 'node:os'
import { readFileSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
const MIB = 1024 * 1024
const WASM_ADDRESS_BYTES = 4 * 1024 * MIB
/** Pure macOS vm_stat accounting (free + inactive pages), matching the client
 * and Rust parsers: capacity.rs deliberately excludes the speculative and
 * purgeable counters, and compressed pages are already outside both counted
 * queues. Shared by the async startup sampler and the cross-implementation
 * negative-control tests. */
export function macosAvailableMemoryBytes(text) {
  const size=/page size of ([0-9]+) bytes/.exec(text.split('\n')[0])?.[1]
  if(!size)return undefined
  const page=Number(size)
  if(!Number.isSafeInteger(page)||page<4096||page>65536||(page&(page-1))!==0)return undefined
  const pages=label=>{const value=text.split('\n').find(line=>line.startsWith(label))?.slice(label.length).trim();return value&&/^[0-9]+\.$/.test(value)?BigInt(value.slice(0,-1)):undefined}
  const free=pages('Pages free:'),inactive=pages('Pages inactive:')
  if(free===undefined||inactive===undefined)return undefined
  const bytes=(free+inactive)*BigInt(page)
  return bytes>0n&&bytes<=BigInt(Number.MAX_SAFE_INTEGER)?Number(bytes):undefined
}
export function selectDocumentMemoryBytes({ total, available, constrained = 0, configured } = {}) {
  const usable = [total, available, constrained].filter(value => Number.isSafeInteger(value) && value > 0)
  let ceiling = 512 * MIB
  if (usable.length) {
    const availableBytes = Math.min(...usable)
    // Keep half on constrained hosts. As availability grows, reserve at
    // least 1 GiB and a third of the available memory for other work.
    const reserve = Math.max(Math.ceil(availableBytes / 3), Math.min(1024 * MIB, Math.ceil(availableBytes / 2)))
    // Apply the wasm32 address ceiling to the working allowance itself.
    ceiling = Math.min(WASM_ADDRESS_BYTES, availableBytes - reserve)
  }
  if (configured === undefined || configured === '') return ceiling
  if (!/^[1-9][0-9]*$/.test(configured)) throw new TypeError('CORE_DOCUMENT_MEMORY_BYTES must be a positive decimal integer')
  const value = Number(configured)
  if (!Number.isSafeInteger(value) || value < MIB || value > ceiling)
    throw new TypeError('CORE_DOCUMENT_MEMORY_BYTES exceeds the detected startup memory allowance')
  return value
}
const execFileAsync = promisify(execFile)
// Fixed OS utility only: no shell, no PATH resolution, bounded output (16 KiB)
// and lifetime (1 s), matching the former synchronous spawn's bounds.
const runVmStat = async () => (await execFileAsync('/usr/bin/vm_stat', [], {
  encoding: 'utf8', env: { LC_ALL: 'C' }, timeout: 1000, maxBuffer: 16 * 1024, windowsHide: true,
})).stdout
/** Async macOS sample. An unavailable utility, timeout, or invalid output
 * yields undefined so the in-process fallback chain decides the allowance;
 * the event loop is never blocked while the child runs. */
export async function sampleMacosAvailableMemory(run = runVmStat) {
  try { return macosAvailableMemoryBytes(await run()) } catch { return undefined }
}
async function availableMemory() {
  if (process.platform === 'darwin') {
    // Keep the original free+inactive accounting (parity with capacity.rs and
    // the client parser) without the synchronous execFileSync startup stall:
    // vm_stat runs asynchronously while Electron startup proceeds, and the
    // top-level await below pins the result before any importer evaluates.
    const available = await sampleMacosAvailableMemory()
    if (available) return available
  }
  const reported = typeof process.availableMemory === 'function' ? process.availableMemory() : 0
  if (Number.isSafeInteger(reported) && reported > 0) return reported
  if (process.platform === 'linux') {
    try { const match = /^MemAvailable:\s+(\d+) kB$/m.exec(readFileSync('/proc/meminfo', 'utf8')); if (match) return Number(match[1]) * 1024 } catch {}
  }
  return freemem()
}
// Sample once. Free-memory fluctuation must not change a document's accepted
// capacity halfway through an atomic edit/save/reopen operation. The top-level
// await finalizes the pinned sample before importers (sidecar wire limits,
// security bounds, host launch policy) evaluate; children inherit the exact
// bytes and never resample.
const inherited = process.env.CORE_DOCUMENT_MEMORY_INHERITED === '1'
const inheritedBytes = Number(process.env.CORE_DOCUMENT_MEMORY_BYTES)
if (inherited && (!Number.isSafeInteger(inheritedBytes) || inheritedBytes < MIB || inheritedBytes > WASM_ADDRESS_BYTES)) throw new TypeError('Invalid inherited document memory policy')
const rawConstrainedMemory = typeof process.constrainedMemory === 'function' ? process.constrainedMemory() : 0
export const STARTUP_MEMORY = Object.freeze(inherited ? {} : {
  total: totalmem(),
  available: await availableMemory(),
  ...(Number.isSafeInteger(rawConstrainedMemory) && rawConstrainedMemory > 0 ? { constrained: rawConstrainedMemory } : {}),
})
export const DOCUMENT_MEMORY_BYTES = inherited ? inheritedBytes : selectDocumentMemoryBytes({
  ...STARTUP_MEMORY, configured: process.env.CORE_DOCUMENT_MEMORY_BYTES,
})
// Matches kernel REPRESENTATION_RESERVE and document-capacity.ts.
export const DOCUMENT_REPRESENTATION_RESERVE = 8
export const DOCUMENT_BYTE_LIMIT = Math.floor(DOCUMENT_MEMORY_BYTES / DOCUMENT_REPRESENTATION_RESERVE)

// Decide how to open, never whether to open. The normal import worker needs
// both sides of the byte transfer and can retain base64 media in the mapped
// document and the editing snapshot. Use the disk-backed source route before
// a single JS string becomes the bottleneck. No document can raise the budget.
export function useFileBackedSource(extension, size, allowance = DOCUMENT_BYTE_LIMIT) {
  if (typeof extension !== 'string') return false
  extension = extension.toLowerCase()
  if (extension === '.json') return size > allowance
  if (extension !== '.sketch') return false
  return size * 2 + Math.ceil(size / 3) * 8 > allowance
}

export const DOCUMENT_TRANSFER_BYTES = DOCUMENT_BYTE_LIMIT * 2 + 64 * 1024
// Strip dynamic-loader, Node runtime injection, and Electron host variables
// before spawning native child processes.
const DANGEROUS_CHILD_ENV_RE = /^(?:ELECTRON_.*|NODE_OPTIONS|NODE_EXTRA_CA_CERTS|OPENSSL_(?:CONF|MODULES|ENGINES)|LD_AUDIT|LD_PRELOAD|LD_LIBRARY_PATH|DYLD_.*)$/i
export const sanitizeChildEnvironment = env => Object.fromEntries(
  Object.entries(env || {}).filter(([key]) => !DANGEROUS_CHILD_ENV_RE.test(key)),
)
// Children inherit this exact admission, rather than independently resampling,
// and default to the compiled-in SIMD JSON (`sonic-rs`) and zero-copy `rkyv`
// mapped source snapshot (`mapped`) accelerators unless explicitly overridden.
export const documentChildEnvironment = env => {
  const clean = sanitizeChildEnvironment(env)
  return {
    ...clean,
    CORE_NATIVE_JSON_DECODER: clean.CORE_NATIVE_JSON_DECODER || 'sonic',
    CORE_SOURCE_SNAPSHOT_FORMAT: clean.CORE_SOURCE_SNAPSHOT_FORMAT || 'mapped',
    CORE_DOCUMENT_MEMORY_BYTES: String(DOCUMENT_MEMORY_BYTES),
    CORE_DOCUMENT_MEMORY_INHERITED: '1',
  }
}
// New Windows launch paths share the pinned allowance. Existing native
// launchers on other hosts keep their sanitized environment.
export const windowsDocumentChildEnvironment = (env, platform = process.platform) =>
  platform === 'win32' ? documentChildEnvironment(env) : sanitizeChildEnvironment(env)

// Count the plain JSON carrier before allocating its serialized string. This is
// deliberately a codec check, not document validation or a second scene model.
const STRING_SCAN_BLOCK = 32768
const UTF16_JSON_TABLE = new Uint32Array(65536)
for (let u = 0; u < 65536; u++) {
  let bytes
  if (u === 8 || u === 9 || u === 10 || u === 12 || u === 13 || u === 34 || u === 92) bytes = 2
  else if (u < 0x20) bytes = 6
  else if (u < 0x80) bytes = 1
  else if (u < 0x800) bytes = 2
  else if (u >= 0xd800 && u <= 0xdfff) bytes = 6
  else bytes = 3
  const highSurrogateFlag = u >= 0xd800 && u <= 0xdbff ? (1 << 20) : 0
  UTF16_JSON_TABLE[u] = bytes | highSurrogateFlag
}
const ucs2Scratch = Buffer.allocUnsafeSlow(STRING_SCAN_BLOCK * 2)
const ucs2Units = new Uint16Array(ucs2Scratch.buffer, 0, STRING_SCAN_BLOCK)
// All code units that JSON.stringify emits as one UTF-8 byte: printable ASCII
// except the mandatory quote (0x22) and backslash (0x5c) escapes.
const PLAIN_JSON_ASCII = /^[\x20-\x21\x23-\x5b\x5d-\x7e]*$/

export function jsonStringBytes(value, limit = DOCUMENT_BYTE_LIMIT) {
  if (!Number.isSafeInteger(limit) || limit < 0) throw new TypeError('Invalid document working-memory allowance')
  const len = value.length
  if (len + 2 > limit) throw Error('Document exceeds the available working-memory allowance')
  let count = 2
  if (len < 256) {
    for (let i = 0; i < len; i++) {
      const unit = value.charCodeAt(i)
      count += UTF16_JSON_TABLE[unit] & 0xff
      if (unit >= 0xd800 && unit <= 0xdbff && i + 1 < len) {
        const next = value.charCodeAt(i + 1)
        if (next >= 0xdc00 && next <= 0xdfff) { count -= 2; i++ }
      }
    }
    if (count > limit) throw Error('Document exceeds the available working-memory allowance')
    return count
  }
  // Long plain ASCII runs (base64 images, ids, paths) need no UTF-16 scratch
  // copy or escape table: the native regex certifies every unit in one pass.
  if (PLAIN_JSON_ASCII.test(value)) return len + 2
  let pendingHigh = false
  for (let offset = 0; offset < len; offset += STRING_SCAN_BLOCK) {
    const n = Math.min(STRING_SCAN_BLOCK, len - offset)
    ucs2Scratch.ucs2Write(offset === 0 && n === len ? value : value.slice(offset, offset + n), 0, n * 2)
    let startK = 0
    if (pendingHigh) {
      pendingHigh = false
      if (ucs2Units[0] >= 0xdc00 && ucs2Units[0] <= 0xdfff) {
        count -= 8
        startK = 1
      }
    }
    let acc = 0
    let j = 0
    const n8 = n - (n & 7)
    for (; j < n8; j += 8) {
      acc += UTF16_JSON_TABLE[ucs2Units[j]] + UTF16_JSON_TABLE[ucs2Units[j + 1]] +
        UTF16_JSON_TABLE[ucs2Units[j + 2]] + UTF16_JSON_TABLE[ucs2Units[j + 3]] +
        UTF16_JSON_TABLE[ucs2Units[j + 4]] + UTF16_JSON_TABLE[ucs2Units[j + 5]] +
        UTF16_JSON_TABLE[ucs2Units[j + 6]] + UTF16_JSON_TABLE[ucs2Units[j + 7]]
    }
    for (; j < n; j++) acc += UTF16_JSON_TABLE[ucs2Units[j]]
    count += acc & 0xfffff
    // Use numeric comparison instead of `acc >>> 20`: 4096 high surrogates in a
    // 32 KiB block accumulate 4096 * (1 << 20) === 2^32, which wraps to 0 under
    // 32-bit unsigned right shift and skips surrogate-pair byte adjustment.
    if (acc >= 0x100000) {
      for (let k = startK; k < n; k++) {
        const unit = ucs2Units[k]
        if (unit >= 0xd800 && unit <= 0xdbff) {
          if (k + 1 < n) {
            if (ucs2Units[k + 1] >= 0xdc00 && ucs2Units[k + 1] <= 0xdfff) {
              count -= 8
              k++
            }
          } else {
            pendingHigh = true
          }
        }
      }
    }
    if (count > limit) throw Error('Document exceeds the available working-memory allowance')
  }
  return count
}

export function assertDocumentSerialization(value, limit = DOCUMENT_BYTE_LIMIT) {
  if (!Number.isSafeInteger(limit) || limit < 0) throw new TypeError('Invalid document working-memory allowance')
  let bytes = 0
  const ancestors = new Set()
  // Parallel value/flag stacks avoid allocating an object per visited node.
  // Flag 0 = object value, 1 = array element, 2 = container exit marker.
  const values = [value], flags = [0]
  const add = count => { bytes += count; if (!Number.isSafeInteger(bytes) || bytes > limit) throw Error('Document exceeds the available working-memory allowance') }
  while (values.length) {
    const current = values.pop(), flag = flags.pop()
    if (flag === 2) { ancestors.delete(current); continue }
    if (current === null || (current === undefined && flag === 1)) { add(4); continue }
    if (typeof current === 'string') { add(jsonStringBytes(current, limit)); continue }
    if (typeof current === 'number') { add(Number.isFinite(current) ? String(current).length : 4); continue }
    if (typeof current === 'boolean') { add(current ? 4 : 5); continue }
    if (!current || typeof current !== 'object' || ancestors.has(current)) throw Error('Invalid plain document JSON')
    if (!Array.isArray(current)) {
      const prototype = Object.getPrototypeOf(current)
      if (prototype !== Object.prototype && prototype !== null) throw Error('Invalid plain document JSON')
    }
    ancestors.add(current); values.push(current); flags.push(2); add(2)
    if (Array.isArray(current)) {
      add(Math.max(0, current.length - 1))
      for (let i = current.length - 1; i >= 0; i--) { values.push(current[i]); flags.push(1) }
    } else {
      let count = 0
      for (const key in current) {
        if (!Object.hasOwn(current, key)) continue
        const prop = current[key]
        if (prop === undefined) continue
        count++
        add(jsonStringBytes(key, limit) + 1)
        values.push(prop); flags.push(0)
      }
      if (count > 1) add(count - 1)
    }
  }
  return bytes
}
