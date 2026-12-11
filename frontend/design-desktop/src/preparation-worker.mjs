// All framing, JSON and binary conversion run in this host process, outside the
// renderer and the Electron main event loop. Under Electron this script is forked
// as a utilityProcess; under plain Node (tests) it runs as a worker_threads
// Worker. The owned Rust child performs CPU preparation.
import { parentPort, workerData } from 'node:worker_threads'
import { spawn } from 'node:child_process'
import { NativePreparationFrame } from './preparation-frame.mjs'
import { DOCUMENT_BYTE_LIMIT, DOCUMENT_TRANSFER_BYTES, documentChildEnvironment, assertDocumentSerialization } from './document-capacity.mjs'
import { documentWrites } from './document-transport.mjs'
import { platformFontFallbackSpec } from './font-fallbacks.mjs'
import { killProcessTree } from './process-tree.mjs'

// Normalized parent transport. worker_threads delivers messages directly and
// takes a transfer list; an Electron utilityProcess delivers MessageEvents and
// its parentPort is a MessagePortMain (postMessage accepts a transfer list).
const utilityPort = !parentPort && typeof process.parentPort === 'object' && process.parentPort ? process.parentPort : null
function postToHost(message, transfer) {
  if (parentPort) parentPort.postMessage(message, transfer)
  else if (utilityPort) utilityPort.postMessage(message, transfer)
}
function onHostMessage(handler) {
  if (parentPort) parentPort.on('message', handler)
  else if (utilityPort) utilityPort.on('message', event => handler(event.data))
}
function closeHostPort() {
  if (parentPort) parentPort.close()
  // A utilityProcess parentPort closes implicitly when the process exits.
}

const binary = workerData?.binary ?? process.env.FUTUREOX_PREP_BINARY
const font = workerData?.font ?? process.env.FUTUREOX_PREP_FONT
const fontFallbacks = platformFontFallbackSpec()
const childEnv = documentChildEnvironment(Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ELECTRON_|NODE_OPTIONS$|LD_PRELOAD$|DYLD_)/.test(k))))
if (fontFallbacks) childEnv.FUTUREOX_FONT_FALLBACKS = fontFallbacks
const child = spawn(binary, ['--font', font], { stdio: ['pipe', 'pipe', 'ignore'], shell: false, windowsHide: true, env: childEnv })
const queue = []; let active, queuedBytes = 0, frame = new NativePreparationFrame(), stopped = false
function fail(error) {
  if (stopped) return; stopped = true
  postToHost({ fatal: error.message || String(error) })
  if (process.platform === 'win32' && Number.isInteger(child.pid)) void killProcessTree(child.pid).catch(() => {})
  child.kill('SIGTERM'); const timer = setTimeout(() => child.kill('SIGKILL'), 2000); timer.unref()
  child.once('close', () => { clearTimeout(timer); closeHostPort() })
}
function progress(job, boundaryCode) {
  if (!job?.diagnostics) return
  const elapsed = performance.now() - job.receivedAt
  postToHost({ id: job.id, progress: { boundaryCode, ...(elapsed <= 120000 ? { boundaryDurationMs: elapsed } : {}) } })
}
function next() {
  if (stopped || active || !queue.length) return
  active = queue.shift()
  progress(active, 10)
  const writing = active
  const frames = documentWrites(writing.bytes, String(writing.id), 68 * 1024 * 1024)
  const send = () => {
    if (stopped || active !== writing) return
    const item = frames.next(); if (item.done) { writing.sent = true; if (writing.cancelled) child.stdin.write(JSON.stringify({ cancel: writing.id }) + '\n'); return }
    const accepted = child.stdin.write(item.value, error => { if (error) fail(error) })
    if (accepted) setImmediate(send); else child.stdin.once('drain', send)
  }
  send()
}
child.on('error', fail)
child.on('exit', (code, signal) => { if (!stopped) { stopped = true; postToHost({ fatal: `Native preparation exited (${code ?? signal})` }) } closeHostPort() })
child.stdin.on('error', fail); child.stdout.on('error', fail)
child.stdout.on('data', part => {
  try {
    if (active && !active.firstByte) { active.firstByte = true; progress(active, 11) }
    if (!frame.append(part)) return
    if (!active) throw Error('Unexpected native preparation frame')
    const { reply, transfers } = frame.decode(active.id)
    const job = active
    queuedBytes -= job.bytes.length
    active = undefined; frame = new NativePreparationFrame()
    postToHost({ id: job.id, reply }, transfers)
    next()
  } catch (error) { fail(error) }
})
const CHUNK_UTF16_UNITS = 65536
const LARGE_ARG0_CHARS = 4 * 1024 * 1024

// Build the exact request bytes. The admitting host already counted the precise
// serialized byte length before posting (the single authoritative pre-clone
// admission), so this encoder no longer re-walks the whole tree a second time for
// admission; it serializes once and the caller checks the resulting byte length.
function encodePreparationRequest(request) {
  const arg0 = Array.isArray(request.args) ? request.args[0] : undefined
  if (typeof arg0 !== 'string' || arg0.length < LARGE_ARG0_CHARS) {
    return Buffer.from(JSON.stringify(request), 'utf8')
  }
  const SENTINEL = '__FUTUREOX_PREP_ARG0_SENTINEL__'
  const shell = { ...request, args: [SENTINEL, ...request.args.slice(1)] }
  const shellText = JSON.stringify(shell)
  const token = JSON.stringify(SENTINEL)
  const idx = shellText.indexOf(token)
  if (idx < 0 || shellText.indexOf(token, idx + token.length) >= 0) {
    return Buffer.from(JSON.stringify(request), 'utf8')
  }
  const prefix = Buffer.from(shellText.slice(0, idx), 'utf8')
  const suffix = Buffer.from(shellText.slice(idx + token.length), 'utf8')
  // Quote the large string in chunks (surrogate-safe), then join once. This is
  // byte-identical to the previous pre-allocated exact-count encoder.
  const chunks = []
  let pos = 0
  while (pos < arg0.length) {
    let end = Math.min(arg0.length, pos + CHUNK_UTF16_UNITS)
    if (end < arg0.length) {
      const lead = arg0.charCodeAt(end - 1)
      if (lead >= 0xd800 && lead <= 0xdbff) {
        const trail = arg0.charCodeAt(end)
        if (trail >= 0xdc00 && trail <= 0xdfff) end -= 1
      }
    }
    chunks.push(Buffer.from(JSON.stringify(arg0.slice(pos, end)).slice(1, -1), 'utf8'))
    pos = end
  }
  const quote = Buffer.concat([Buffer.from('"'), ...chunks, Buffer.from('"')])
  return Buffer.concat([prefix, quote, suffix])
}

const cancellableMethod = method => method === 'compile_gpu_packet' || method === 'render_cpu_frame'
onHostMessage(message => {
  if (message.cancel) {
    const queued = queue.findIndex(job => job.id === message.cancel && cancellableMethod(job.method))
    if (queued >= 0) { const [job] = queue.splice(queued, 1); queuedBytes -= job.bytes.length; postToHost({ id: job.id, reply: { id: job.id, error: 'PREVIEW_CANCELLED' } }) }
    else if (active?.id === message.cancel && cancellableMethod(active.method)) {
      active.cancelled = true
      if (active.sent) child.stdin.write(JSON.stringify({ cancel: active.id }) + '\n')
    }
    return
  }
  if (message.stop) { fail(Error('Native preparation closed')); return }
  try {
    if (message.method === 'serialize') {
      if (stopped || message.args.length !== 1) throw Error('Invalid serialization request')
      const serializedBytes = assertDocumentSerialization(message.args[0])
      const value = JSON.stringify(message.args[0])
      if (typeof value !== 'string' || serializedBytes > DOCUMENT_BYTE_LIMIT || Buffer.byteLength(value) > DOCUMENT_BYTE_LIMIT) throw Error('Serialized document exceeds the available working-memory allowance')
      postToHost({ id: message.id, reply: { id: message.id, value } }); return
    }
    // Trace control never enters the strict Rust request or document payload.
    const { diagnostics, ...request } = message
    const receivedAt = performance.now()
    progress({ id: message.id, diagnostics, receivedAt }, 9)
    if (stopped) throw Error('Native preparation closed')
    const bytes = encodePreparationRequest(request)
    if (queue.length >= 32 || bytes.length > DOCUMENT_TRANSFER_BYTES || queuedBytes + bytes.length > DOCUMENT_TRANSFER_BYTES + 8 * 1024 * 1024)
      throw Error('Native preparation request budget exceeded')
    queue.push({ id: message.id, method: message.method, bytes, diagnostics, receivedAt })
    queuedBytes += bytes.length
    next()
  } catch (error) { postToHost({ id: message.id, reply: { id: message.id, error: error.message } }) }
})
if (parentPort) parentPort.on('close', () => { if (!stopped) { if (process.platform === 'win32' && Number.isInteger(child.pid)) void killProcessTree(child.pid).catch(() => {}); child.kill('SIGTERM') } })
