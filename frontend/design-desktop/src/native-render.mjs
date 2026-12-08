'use strict'
// design-render serve-mode bridge for the Electron main process. This is the
// .mjs port of frontend/design-client/src/kernel/electron/native-render-main.ts
// — the desktop main process is plain ESM and cannot import the TS modules.
// JSON lines remain the default. CORE_NATIVE_RENDER_PROTOCOL=frb1 explicitly
// selects versioned binary replies; legacy TypeScript bridge clients stay JSON.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { NativeRenderFrame } from './native-render-frame.mjs'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { MAX_FRAME_BYTES } from './security.mjs'
import { documentChildEnvironment } from './document-capacity.mjs'
import { killProcessTree } from './process-tree.mjs'
import { platformFontFallbackSpec } from './font-fallbacks.mjs'
import { DEFAULT_NATIVE_RENDER_TIMEOUT_MS } from './gpu-preference.mjs'

export const NATIVE_RENDER_MAX_PENDING = 8
export const NATIVE_RENDER_MAX_PENDING_BYTES = 96 * 1024 * 1024

export function nativeRenderPaths(resourcesRoot) {
  return {
    binary: path.join(resourcesRoot, 'bin', `design-render${process.platform === 'win32' ? '.exe' : ''}`),
    font: path.join(resourcesRoot, 'fonts', 'NotoSansSC.ttf'),
  }
}

export class NativeRenderProcess {
  constructor(binaryPath, fontPath, backend, { timeoutMs = DEFAULT_NATIVE_RENDER_TIMEOUT_MS, spawnProcess = spawn, protocol = 'json', platform = process.platform, killTree = killProcessTree } = {}) {
    if (protocol !== 'json' && protocol !== 'frb1') throw new Error('Unknown native render protocol')
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) throw new Error('Invalid native render request timeout')
    this.protocol = protocol
    this.platform = platform
    this.killTree = killTree
    this.sessionId = randomUUID()
    this.nextId = 1
    this.binaryFrame = undefined
    this.binaryPath = binaryPath
    this.fontPath = fontPath
    this.backend = backend
    this.proc = undefined
    this.spawn = spawnProcess
    this.timeoutMs = timeoutMs
    this.parts = []
    this.bufferBytes = 0
    this.pending = undefined
    this.queue = []
    this.pendingBytes = 0
    this.writeBlocked = false
    this.closed = false
  }

  get available() {
    return !this.closed && this.proc !== undefined && this.proc.exitCode === null && this.proc.signalCode === null
  }

  spawnProcess() {
    const args = ['--serve', '--backend', this.backend]
    if (this.protocol === 'frb1') args.push('--serve-protocol', 'frb1')
    if (this.fontPath) args.push('--font', this.fontPath)
    const fontFallbacks = platformFontFallbackSpec({ platform: this.platform })
    // The renderer expands component documents under the same trusted startup
    // budget as the backend/preparation children. Without this, a Windows host
    // has no runtime reading and the kernel falls back to 512 MiB.
    this.proc = this.spawn(this.binaryPath, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      ...(this.platform === 'win32' ? {
        windowsHide: true,
        env: {
          ...documentChildEnvironment(process.env),
          ...(fontFallbacks ? { FUTUREOX_FONT_FALLBACKS: fontFallbacks } : {}),
        },
      } : {}),
    })
    const fail = error => { void this.stop(error) }
    this.proc.stdout.on('data', chunk => this.consume(chunk))
    this.proc.stdout.on('error', fail)
    // A full stderr pipe must never stall rendering. Do not expose document diagnostics.
    this.proc.stderr.on('data', () => {})
    this.proc.stderr.on('error', fail)
    this.proc.stdin.on('error', fail)
    this.proc.stdin.on('drain', () => { this.writeBlocked = false; this.flush() })
    this.proc.on('error', fail)
    // stdout can still contain the final reply after exit; settle only on close.
    this.proc.on('close', () => fail(new Error('Native render process exited')))
  }

  consume(chunk) {
    if (this.closed) return
    if (this.protocol === 'frb1') {
      try {
        if (!this.pending) throw new Error('Unsolicited native render response')
        this.binaryFrame ||= new NativeRenderFrame()
        if (this.binaryFrame.append(chunk)) {
          const message = this.binaryFrame.decode({ session: this.sessionId, id: this.pending.id, kind: this.pending.kind })
          this.binaryFrame = undefined
          this.dispatch(message)
        }
      } catch (error) { void this.stop(error) }
      return
    }
    let offset = 0
    while (offset < chunk.length) {
      const newline = chunk.indexOf(10, offset)
      const end = newline < 0 ? chunk.length : newline
      const part = chunk.subarray(offset, end)
      if (this.bufferBytes + part.length > MAX_FRAME_BYTES) {
        void this.stop(new Error('Native render response exceeded limit')); return
      }
      this.parts.push(part); this.bufferBytes += part.length
      if (newline < 0) return
      const line = Buffer.concat(this.parts, this.bufferBytes)
      this.parts = []; this.bufferBytes = 0; offset = newline + 1
      if (!line.length) continue
      try { this.dispatch(JSON.parse(line.toString('utf8'))) }
      catch { void this.stop(new Error('Malformed native render response')); return }
      if (this.closed) return
    }
  }

  settle(request, error, value) {
    clearTimeout(request.timer)
    this.pendingBytes -= request.bytes
    if (error) request.reject(error)
    else request.resolve(value)
  }

  flush() {
    if (this.closed || this.pending || this.writeBlocked || !this.queue.length) return
    const request = this.queue.shift()
    this.pending = request
    try {
      this.writeBlocked = !this.proc.stdin.write(request.frame, error => {
        if (error) void this.stop(error)
      })
    } catch (error) { void this.stop(error) }
  }

  dispatch(msg) {
    const pending = this.pending
    if (!pending || !msg || (msg.type !== 'error' && msg.type !== pending.kind))
      throw new Error('Unexpected native render response')
    this.pending = undefined
    this.settle(pending, msg.type === 'error' ? new Error(msg.message || 'Native render error') : undefined, msg)
    this.flush()
  }

  request(kind, msg) {
    if (!this.available) throw new Error('Native render process is not running')
    if (this.queue.length + Number(!!this.pending) >= NATIVE_RENDER_MAX_PENDING)
      return Promise.reject(new Error('Native render queue full'))
    if (!Number.isSafeInteger(this.nextId)) return Promise.reject(new Error('Native render sequence exhausted'))
    const id = this.nextId++
    const command = this.protocol === 'frb1' ? { ...msg, session: this.sessionId, id } : msg
    const frame = JSON.stringify(command) + '\n'
    const bytes = Buffer.byteLength(frame)
    if (bytes - 1 > MAX_FRAME_BYTES || this.pendingBytes + bytes > NATIVE_RENDER_MAX_PENDING_BYTES)
      return Promise.reject(new Error('Native render request byte budget exceeded'))
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { void this.stop(new Error('Native render timed out')) }, this.timeoutMs)
      this.pendingBytes += bytes
      this.queue.push({ resolve, reject, kind, frame, bytes, timer, id })
      this.flush()
    })
  }

  async load(documentJson) {
    if (this.closed) throw new Error('Native render bridge closed')
    if (!this.available) {
      // Do not replace an exited child until its stdout/close boundary settles.
      if (this.proc) throw new Error('Native render process is exiting')
      this.spawnProcess()
    }
    await this.request('loaded', { cmd: 'load', document: documentJson })
  }

  async frame(options, pan = 0) {
    const msg = await this.request('frame', { cmd: 'frame', options, pan })
    return { width: msg.width, height: msg.height, rgba: msg.rgba, stats: msg.stats, ...(this.protocol === 'frb1' ? { encoding: 'rgba8' } : {}) }
  }

  async stats() {
    const msg = await this.request('stats', { cmd: 'stats' })
    return msg.stats || {}
  }

  stop(error = new Error('Bridge stopped')) {
    if (this.stopping) return this.stopping
    this.closed = true
    const child = this.proc
    this.proc = undefined
    this.parts = []; this.bufferBytes = 0; this.binaryFrame = undefined
    if (this.pending) this.settle(this.pending, error)
    this.pending = undefined
    for (const request of this.queue) this.settle(request, error)
    this.queue = []
    if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve()
    this.stopping = new Promise(resolve => {
      const useTreeKill = this.platform === 'win32' && Number.isInteger(child.pid) && child.pid > 0
      const force = setTimeout(() => child.kill('SIGKILL'), useTreeKill ? 5000 : 2000)
      force.unref()
      child.once('close', () => { clearTimeout(force); resolve() })
      // Stop is an ownership boundary: do not queue a graceful command behind
      // an expensive frame and leave a closed window's renderer alive.
      if (useTreeKill) {
        void this.killTree(child.pid).catch(() => {})
      } else {
        child.kill('SIGTERM')
      }
    })
    return this.stopping
  }
}

/**
 * Register the native-render:* IPC handlers. `resourcesRoot` is the directory
 * that holds bin/design-render and fonts/NotoSansSC.ttf (dist in development,
 * process.resourcesPath when packaged). A missing binary is not fatal: the
 * handlers report { ok: false } and the renderer keeps its WASM worker path.
 */
export function registerNativeRender(ipcMain, { resourcesRoot, cpuOnly = false, timeoutMs, assertSender }) {
  const { binary, font } = nativeRenderPaths(resourcesRoot)
  const binaryPath = existsSync(binary) ? binary : undefined
  if (!binaryPath) console.warn(`原生渲染桥:design-render 未安装于 ${binary},native-render:* 调用将返回错误`)
  const fontPath = existsSync(font) ? font : undefined
  const backend = cpuOnly ? 'cpu' : process.platform === 'darwin' ? 'metal' : 'auto'
  if (timeoutMs !== undefined && (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0))
    throw new Error('Invalid native render request timeout')
  let bridge
  let owner
  const retiring = new Set()
  const retire = () => {
    const previous = bridge
    bridge = undefined
    owner = undefined
    if (previous) {
      const done = previous.stop()
      retiring.add(done)
      void done.finally(() => retiring.delete(done))
    }
    return Promise.all([...retiring])
  }
  const owners = new Set()
  const observeOwner = event => {
    const sender = event.sender
    if (owner !== undefined && owner !== sender.id) void retire()
    owner = sender.id
    if (owners.has(sender.id)) return
    owners.add(sender.id)
    sender.once('destroyed', () => {
      owners.delete(sender.id)
      if (owner === sender.id) void retire()
    })
    sender.on('did-start-navigation', (_event, _url, inPlace, isMainFrame) => {
      if (isMainFrame && !inPlace && owner === sender.id) void retire()
    })
  }
  const session = () => {
    if (!binaryPath) throw new Error(`design-render binary not installed at ${binary}`)
    if (!bridge) bridge = new NativeRenderProcess(binaryPath, fontPath, backend, {
      protocol: process.env.CORE_NATIVE_RENDER_PROTOCOL ?? 'json',
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    })
    return bridge
  }
  const handle = (name, action) => {
    ipcMain.handle(`native-render:${name}`, async (event, ...args) => {
      try {
        assertSender?.(event)
        if (bridge?.closed) void retire()
        observeOwner(event)
        return { ok: true, ...(await action(...args)) }
      } catch (error) {
        return { ok: false, error: String(error) }
      }
    })
  }
  handle('load', async (documentJson) => {
    if (typeof documentJson !== 'string' || !documentJson) throw new Error('Invalid document')
    await session().load(documentJson)
    return {}
  })
  handle('frame', async (options, pan) => {
    const result = await session().frame(options, typeof pan === 'number' ? pan : 0)
    return result
  })
  handle('stats', async () => ({ stats: await session().stats() }))
  handle('stop', async () => { await retire(); return {} })
  return retire
}
