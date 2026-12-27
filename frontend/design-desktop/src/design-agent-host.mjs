// Electron-side client for the Tokio design-agent. The binary serves loopback
// HTTP; this module is the only process that stores provider secrets on disk.
// The kernel chooses the active connection. This process persists that choice
// with the remaining secrets, and does not report success when the write fails.
// Spawn failures stay inside the returned DesktopResult. A ChildProcess 'error'
// event with no listener becomes an uncaught exception, so the listener is
// attached synchronously before the first await.
import { spawn } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { writeFileAtomic } from './atomic-replace.mjs'
import { sanitizeChildEnvironment, windowsDocumentChildEnvironment } from './document-capacity.mjs'
import { killProcessTree } from './process-tree.mjs'
import { hasHostPathOrOsError } from './security.mjs'

export const MAX_STREAM_CARRY_BYTES = 2 * 1024 * 1024
export const MAX_STREAM_TEXT_BYTES = 8 * 1024 * 1024
export const MAX_STREAM_ERROR_BYTES = 64 * 1024
export const MAX_ACTIVE_STREAMS = 8

const fail = (error, code = error?.code || 'AGENT') => {
  const raw = typeof error?.message === 'string' ? error.message : ''
  const message = !raw || hasHostPathOrOsError(raw) ? '设计助手不可用' : raw.slice(0, 500)
  return {
    status: 'error',
    code: typeof code === 'string' && code ? code : 'AGENT',
    message,
  }
}

export function resolveDesignAgentBinary({ env = process.env, resourcesRoot, platform = process.platform } = {}) {
  const override = env?.DESIGN_AGENT_BIN
  if (override !== undefined && override !== '') {
    if (typeof override !== 'string' || !override.trim() || /[\0\r\n]/.test(override)) {
      throw new TypeError('DESIGN_AGENT_BIN must be a non-empty path without NUL or control characters')
    }
    return override.trim()
  }
  const filename = `futureox-design-agent${platform === 'win32' ? '.exe' : ''}`
  return path.join(resourcesRoot, 'bin', filename)
}

function classifySpawn(error) {
  if (error?.code === 'ENOENT') {
    return Object.assign(new Error('未找到设计助手程序。请重新构建桌面版。'), { code: 'AGENT_BIN' })
  }
  return Object.assign(new Error('设计助手无法启动。'), { code: 'AGENT_SPAWN' })
}

function classifyExit(info, stderr, port) {
  const text = String(stderr || '').trim()
  if (/AGENT_PORT|EADDRINUSE|address already in use|AddrInUse/i.test(text)) {
    return Object.assign(new Error(`设计助手端口 ${port} 已被占用（AGENT_PORT）。`), { code: 'AGENT_PORT' })
  }
  const exitTag = info?.code ?? info?.signal ?? 'unknown'
  return Object.assign(new Error(`设计助手已退出（退出码 ${exitTag}）。`), { code: 'AGENT_EXIT' })
}

async function readBoundedText(response, maxBytes) {
  if (response?.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let totalBytes = 0
    let text = ''
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value || value.byteLength === 0) continue
        totalBytes += value.byteLength
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => {})
          throw Object.assign(new Error('设计助手响应超过大小上限。'), { code: 'AGENT_STREAM_LIMIT' })
        }
        text += decoder.decode(value, { stream: true })
      }
      text += decoder.decode()
      return text
    } finally {
      reader.releaseLock?.()
    }
  }
  if (typeof response?.text === 'function') {
    const text = await response.text()
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw Object.assign(new Error('设计助手响应超过大小上限。'), { code: 'AGENT_STREAM_LIMIT' })
    }
    return text
  }
  return ''
}

export function createDesignAgentHost({ bin, port = 3927, storePath, configPath, usagePath, fetchImpl = globalThis.fetch, env = windowsDocumentChildEnvironment(process.env), readyTimeoutMs = 8000, pollMs = 40, platform = process.platform, killTree = killProcessTree, spawnProcess = spawn } = {}) {
  let child = null
  let base = ''
  let authToken = ''
  let starting = null
  let tail = Promise.resolve()
  let generation = 0
  let lastCorruptConfigRaw = null
  const activeStreams = new Map()
  const root = () => `http://127.0.0.1:${port}`
  const authHeaders = (extra = {}, tokenOverride = authToken) => (
    tokenOverride ? { ...extra, authorization: `Bearer ${tokenOverride}` } : { ...extra }
  )
  const store = () => typeof storePath === 'function' ? storePath() : storePath
  const cfgFile = () => (typeof configPath === 'function' ? configPath() : configPath) || (store() ? path.join(path.dirname(store()), 'design-agent-config.json') : '')
  const usageFile = () => (typeof usagePath === 'function' ? usagePath() : usagePath) || (store() ? path.join(path.dirname(store()), 'design-agent-usage.json') : '')
  const pidFile = () => (store() ? path.join(path.dirname(store()), 'design-agent-pid.json') : '')
  const enqueue = task => {
    const run = tail.then(task, task)
    tail = run.then(() => undefined, () => undefined)
    return run
  }

  function isPidAlive(pid) {
    if (!Number.isInteger(pid) || pid <= 0) return false
    try {
      process.kill(pid, 0)
      return true
    } catch (error) {
      return error?.code === 'EPERM'
    }
  }

  function validRecordedToken(raw) {
    if (typeof raw !== 'string') return ''
    const token = raw.trim()
    if (token.length < 16 || token.length > 512) return ''
    if (/[\u0000-\u001f\u007f]/.test(token)) return ''
    return token
  }

  async function readRecordedPid() {
    const file = pidFile()
    if (!file) return null
    const raw = await readFile(file, 'utf8').catch(() => '')
    if (!raw) return null
    try {
      const parsed = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object') return null
      if (!Number.isInteger(parsed.pid) || parsed.pid <= 0) return null
      if (!Number.isInteger(parsed.parentPid) || parsed.parentPid <= 0) return null
      if (parsed.port !== port) return null
      const token = validRecordedToken(parsed.token) || validRecordedToken(parsed.authToken)
      return { pid: parsed.pid, parentPid: parsed.parentPid, port: parsed.port, token }
    } catch {
      return null
    }
  }

  async function writeRecordedPid(pid, token) {
    const file = pidFile()
    if (!file || !Number.isInteger(pid) || pid <= 0) return
    const authToken = validRecordedToken(token)
    await writeJsonAtomic(file, { pid, parentPid: process.pid, port, ...(authToken ? { token: authToken } : {}) }).catch(() => {})
  }

  async function clearRecordedPid(expectedPid) {
    const file = pidFile()
    if (!file) return
    if (expectedPid !== undefined) {
      const current = await readRecordedPid()
      if (current && current.pid !== expectedPid) return
    }
    await rm(file, { force: true }).catch(() => {})
  }

  async function probePortHolder(token = '') {
    const attempt = new AbortController()
    const timer = setTimeout(() => attempt.abort(), 350)
    try {
      const response = await fetchImpl(`${root()}/health`, {
        headers: authHeaders({}, token),
        signal: attempt.signal,
      })
      if (response.status === 401) return { pid: null, unauthorized: true }
      if (!response.ok) return { pid: null, unauthorized: false }
      const body = await response.json().catch(() => null)
      if (body?.ok === true && body?.service === 'futureox-design-agent' && Number.isSafeInteger(body.pid)) {
        return { pid: body.pid, unauthorized: false }
      }
      return { pid: null, unauthorized: false }
    } catch {
      return { pid: null, unauthorized: false }
    } finally {
      clearTimeout(timer)
    }
  }

  async function reapRecordedOrphan(reportedPid = null) {
    const recorded = await readRecordedPid()
    if (!recorded) return false
    // Never terminate an agent owned by a still-living host process.
    if (recorded.parentPid === process.pid || isPidAlive(recorded.parentPid)) return false
    let holderPid = reportedPid
    if (holderPid == null) {
      const probe = await probePortHolder(recorded.token)
      holderPid = probe.pid
      // Legacy pid files did not store the per-launch token. If the loopback
      // health endpoint proves an authenticated agent is listening (401) and
      // the recorded daemon is still alive under a dead host, it is the only
      // provable orphan candidate.
      if (holderPid == null && probe.unauthorized && !recorded.token && isPidAlive(recorded.pid)) {
        holderPid = recorded.pid
      }
    }
    if (holderPid !== recorded.pid) return false
    if (platform === 'win32') {
      await killTree(recorded.pid).catch(() => {})
    } else {
      try { process.kill(recorded.pid, 'SIGTERM') } catch {}
    }
    const deadline = Date.now() + 1000
    while (Date.now() < deadline && isPidAlive(recorded.pid)) {
      await new Promise(resolve => setTimeout(resolve, 25))
    }
    if (isPidAlive(recorded.pid)) {
      if (platform === 'win32') await killTree(recorded.pid).catch(() => {})
      else { try { process.kill(recorded.pid, 'SIGKILL') } catch {} }
    }
    await clearRecordedPid(recorded.pid)
    return !isPidAlive(recorded.pid)
  }

  function stop(proc) {
    if (proc && proc.exitCode == null && proc.signalCode == null) {
      try { proc.stdin?.end() } catch {}
      if (platform === 'win32' && Number.isInteger(proc.pid)) void killTree(proc.pid).catch(() => {})
      proc.kill()
    }
  }

  async function waitUntilReady(read, launchToken) {
    const deadline = Date.now() + readyTimeoutMs
    const summary = `设计助手没有在 ${Math.max(1, Math.round(readyTimeoutMs / 1000))} 秒内就绪`
    let last = summary
    await new Promise(resolve => setImmediate(resolve))
    while (Date.now() < deadline) {
      const snap = read()
      if (snap.spawnError) throw classifySpawn(snap.spawnError)
      if (snap.closed) throw classifyExit(snap.closed, snap.stderr, port)
      const attempt = new AbortController()
      const attemptTimer = setTimeout(() => attempt.abort(), Math.min(400, Math.max(50, deadline - Date.now())))
      try {
        const response = await fetchImpl(`${root()}/health`, {
          headers: authHeaders({}, launchToken),
          signal: attempt.signal,
        })
        if (response.status === 401) {
          throw Object.assign(
            new Error(`设计助手端口 ${port} 已被另一个进程占用，健康检查鉴权不匹配。`),
            { code: 'AGENT_PORT', holderPid: null },
          )
        }
        if (!response.ok) throw Object.assign(new Error(`设计助手健康检查返回 ${response.status}`), { code: 'AGENT_HEALTH' })
        const body = await response.json().catch(() => null)
        if (body?.ok === true && body?.service === 'futureox-design-agent') {
          if (Number.isSafeInteger(body.pid) && body.pid === snap.pid) return
          throw Object.assign(new Error(`设计助手端口 ${port} 已被另一个进程占用，健康检查不属于本次启动的程序。`), { code: 'AGENT_PORT', holderPid: Number.isSafeInteger(body.pid) ? body.pid : null })
        }
        throw Object.assign(new Error('设计助手健康检查返回了无法识别的内容'), { code: 'AGENT_HEALTH' })
      } catch (error) {
        if (error?.code === 'AGENT_HEALTH' || error?.code === 'AGENT_PORT') throw error
        const aborted = error?.name === 'AbortError' || error?.name === 'TimeoutError'
        if (!aborted && !hasHostPathOrOsError(error?.message)) last = error?.message || last
      } finally {
        clearTimeout(attemptTimer)
      }
      const again = read()
      if (again.spawnError) throw classifySpawn(again.spawnError)
      if (again.closed) throw classifyExit(again.closed, again.stderr, port)
      await new Promise(resolve => setTimeout(resolve, pollMs))
    }
    const snap = read()
    if (snap.spawnError) throw classifySpawn(snap.spawnError)
    if (snap.closed) throw classifyExit(snap.closed, snap.stderr, port)
    const detail = last && last !== summary ? `${summary}。${last}` : summary
    throw Object.assign(new Error(detail), { code: 'AGENT_TIMEOUT' })
  }

  async function startOnce(token) {
    if (token !== generation) throw Object.assign(new Error('设计助手已关闭'), { code: 'AGENT_EXIT' })
    if (typeof bin !== 'string' || !bin.trim() || /[\0\r\n]/.test(bin)) {
      throw Object.assign(new Error('未找到设计助手程序。请重新构建桌面版。'), { code: 'AGENT_BIN' })
    }
    // Generate a fresh per-launch 256-bit bearer token and pass it exclusively
    // over the private stdin pipe (never via world-readable CLI arguments or
    // process environ). Keeping stdin open also delivers immediate EOF to
    // design-agent if Electron crashes or is killed via Task Manager.
    const launchToken = randomBytes(32).toString('hex')
    const childEnv = { ...sanitizeChildEnvironment(env), DESIGN_AGENT_WATCH_STDIN: '1', DESIGN_AGENT_AUTH_STDIN: '1' }
    delete childEnv.DESIGN_AGENT_AUTH_TOKEN
    const proc = spawnProcess(bin, ['serve', '--bind', `127.0.0.1:${port}`], { env: childEnv, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    child = proc
    let stderr = ''
    let spawnError = null
    let closed = null
    proc.on('error', error => { if (!spawnError) spawnError = error })
    proc.stdin?.on('error', () => {})
    proc.stdout?.on('error', () => {})
    proc.stderr?.on('error', () => {})
    try { proc.stdin?.write(`${launchToken}\n`) } catch {}
    proc.stdout?.resume()
    proc.stderr?.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-800) })
    proc.on('close', (code, signal) => {
      closed = { code, signal }
      if (child === proc) {
        child = null
        if (base) base = ''
        authToken = ''
      }
    })
    try {
      await waitUntilReady(() => ({ spawnError, closed, stderr, pid: proc.pid }), launchToken)
      if (token !== generation) throw Object.assign(new Error('设计助手已关闭'), { code: 'AGENT_EXIT' })
      await writeRecordedPid(proc.pid, launchToken)
      if (token !== generation) throw Object.assign(new Error('设计助手已关闭'), { code: 'AGENT_EXIT' })
      authToken = launchToken
      base = root()
      await restore()
      if (token !== generation) throw Object.assign(new Error('设计助手已关闭'), { code: 'AGENT_EXIT' })
      return base
    } catch (error) {
      if (child === proc || token === generation) {
        if (child === proc) child = null
        base = ''
        authToken = ''
      }
      await clearRecordedPid(proc.pid)
      stop(proc)
      // On Windows kill() can return while the failed launch still owns
      // its listener. Keep concurrent retries on the same startup promise
      // until this child exits, without waiting on inherited stdio handles.
      if (platform === 'win32' && Number.isInteger(proc.pid) && !closed &&
          proc.exitCode == null && proc.signalCode == null) {
        await new Promise(resolve => {
          const timer = setTimeout(done, 2000)
          function done() {
            clearTimeout(timer)
            proc.off('exit', done)
            resolve()
          }
          proc.once('exit', done)
        })
      }
      throw error
    }
  }

  async function start() {
    const token = generation
    try {
      return await startOnce(token)
    } catch (error) {
      if (error?.code === 'AGENT_PORT' && token === generation) {
        const reaped = await reapRecordedOrphan(error.holderPid ?? null)
        if (reaped && token === generation) {
          return startOnce(token)
        }
      }
      throw error
    }
  }

  async function ensure() {
    if (base) return base
    if (!starting) {
      const pending = start()
      starting = pending
      const clear = () => { if (starting === pending) starting = null }
      pending.then(clear, clear)
    }
    return starting
  }

  async function request(method, pathname, body) {
    const url = `${await ensure()}${pathname}`
    const headers = authHeaders(body === undefined ? {} : { 'content-type': 'application/json' })
    const response = await fetchImpl(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
    const payload = await response.json().catch(() => ({}))
    if (!response.ok) throw Object.assign(new Error(payload.error || `设计助手返回 ${response.status}`), { code: 'AGENT' })
    return payload
  }

  async function postDirect(pathname, body) {
    const response = await fetchImpl(`${base}${pathname}`, {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify(body),
    })
    if (!response.ok) throw new Error(`设计助手返回 ${response.status}`)
  }

  async function restore() {
    const file = store()
    if (file && base) {
      const saved = await readSaved(file)
      if (saved.providers.length) {
        await Promise.all(saved.providers.map(provider => postDirect('/v1/providers', provider).catch(() => {})))
        if (saved.active) {
          const row = saved.providers.find(item => item?.id === saved.active)
          const body = { id: saved.active }
          if (row?.profile_id) body.profile_id = row.profile_id
          await postDirect('/v1/providers/activate', body).catch(() => {})
        }
      }
    }
    const cfile = cfgFile()
    if (cfile && base) {
      // Corrupt privacy configuration must never fall through to the daemon's
      // empty default privacy policy: quarantine, preserve the original file,
      // and fail closed with a structured error.
      const savedCfg = await readConfigSaved(cfile)
      if (Object.keys(savedCfg).length) await postDirect('/v1/config', savedCfg)
    }
    const ufile = usageFile()
    if (ufile && base) {
      const rawUsage = await readFile(ufile, 'utf8').catch(() => '')
      if (rawUsage) {
        try {
          const parsed = JSON.parse(rawUsage)
          if (Array.isArray(parsed?.records) && parsed.records.length) {
            await postDirect('/v1/usage/hydrate', { records: parsed.records })
          }
        } catch {}
      }
    }
  }

  async function writeJsonAtomic(file, data) {
    if (!file) return
    await writeFileAtomic(file, JSON.stringify(data), { mode: 0o600 })
  }

  async function persistUsageSnapshot() {
    const ufile = usageFile()
    if (!ufile || !base) return
    try {
      const data = await request('GET', '/v1/usage')
      if (Array.isArray(data?.records)) {
        await writeJsonAtomic(ufile, { records: data.records })
      }
    } catch {}
  }

  async function readSaved(file) {
    let raw
    try {
      raw = await readFile(file, 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') return { providers: [], active: '' }
      throw Object.assign(new Error('无法读取本机连接配置，没有继续更改。'), { code: 'AGENT_STORE' })
    }
    if (!raw) return { providers: [], active: '' }
    let parsed
    try { parsed = JSON.parse(raw) }
    catch { throw Object.assign(new Error('本机连接配置已损坏，没有继续更改。'), { code: 'AGENT_STORE' }) }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw Object.assign(new Error('本机连接配置已损坏，没有继续更改。'), { code: 'AGENT_STORE' })
    }
    return {
      providers: Array.isArray(parsed.providers) ? parsed.providers : [],
      active: typeof parsed.active === 'string' ? parsed.active : '',
    }
  }

  async function readConfigSaved(file) {
    let raw
    try {
      raw = await readFile(file, 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') return {}
      throw Object.assign(new Error('无法读取本机隐私配置，没有继续更改。'), { code: 'AGENT_CONFIG_STORE' })
    }
    if (!raw.trim()) return {}
    let parsed
    try { parsed = JSON.parse(raw) }
    catch {
      await quarantineCorruptConfig(file, raw)
      throw Object.assign(new Error('本机隐私配置已损坏，已保留原文件与备份，没有继续更改。'), { code: 'AGENT_CONFIG_CORRUPT' })
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      await quarantineCorruptConfig(file, raw)
      throw Object.assign(new Error('本机隐私配置格式无效，已保留原文件与备份，没有继续更改。'), { code: 'AGENT_CONFIG_CORRUPT' })
    }
    lastCorruptConfigRaw = null
    return parsed
  }

  async function quarantineCorruptConfig(file, raw) {
    if (lastCorruptConfigRaw === raw) return
    lastCorruptConfigRaw = raw
    try { await writeFileAtomic(`${file}.corrupt-${Date.now()}.bak`, raw, { mode: 0o600 }) } catch {}
  }

  async function writeSaved(file, saved) {
    await writeFileAtomic(file, JSON.stringify({ providers: saved.providers, active: saved.active }), { mode: 0o600 })
  }

  function hasNonEmptySecret(provider) {
    if (!provider || typeof provider !== 'object') return false
    if (typeof provider.secret === 'string' && provider.secret.trim().length > 0) return true
    return Array.isArray(provider.secrets) && provider.secrets.some(s => typeof s === 'string' && s.trim().length > 0)
  }

  async function replay(saved) {
    for (const provider of saved.providers) {
      const body = provider && typeof provider === 'object' && !hasNonEmptySecret(provider) && provider.kind !== 'ccswitch'
        ? { ...provider, clear_secret: true }
        : provider
      await postDirect('/v1/providers', body)
    }
    if (!saved.active) return
    const row = saved.providers.find(item => item?.id === saved.active)
    const body = { id: saved.active }
    if (row?.profile_id) body.profile_id = row.profile_id
    await postDirect('/v1/providers/activate', body)
  }

  return {
    async status() {
      try {
        const [providers, ccswitch] = await Promise.all([
          request('GET', '/v1/providers'),
          request('GET', '/v1/ccswitch'),
        ])
        const rows = providers.providers || []
        const active = rows.find(item => item.active)
        const mode = providers.mode || (active?.kind === 'local' ? 'local' : active ? 'configured' : 'unavailable')
        const label = providers.label || (mode === 'local' ? '本机模式' : active?.name || '')
        return { status: 'ok', providers: rows, mode, label, ccswitch }
      } catch (error) { return fail(error) }
    },
    async turn(value) {
      try { return { status: 'ok', turn: await request('POST', '/v1/turn', value) } }
      catch (error) { return fail(error) }
    },
    async upsert(value) {
      return enqueue(async () => {
        try {
          const file = store()
          const saved = file ? await readSaved(file) : null
          const explicitClear = Boolean(value && typeof value === 'object' && value.clear_secret === true)
          const requestBody = value && typeof value === 'object' ? { ...value } : value
          if (requestBody && typeof requestBody === 'object') {
            if (explicitClear) {
              requestBody.clear_secret = true
              requestBody.secret = ''
              delete requestBody.secrets
            } else {
              delete requestBody.clear_secret
            }
          }
          const upsertPayload = await request('POST', '/v1/providers', requestBody)
          if (file) {
            const existing = saved.providers.find(item => item?.id === value?.id)
            const persisted = value && typeof value === 'object' ? { ...value } : value
            if (persisted && typeof persisted === 'object') {
              delete persisted.clear_secret
              if (explicitClear) {
                persisted.secret = ''
                delete persisted.secrets
              } else if (existing && persisted.kind !== 'local') {
                const incomingSecret = typeof persisted.secret === 'string' ? persisted.secret.trim() : ''
                const incomingSecrets = Array.isArray(persisted.secrets)
                  ? persisted.secrets.filter(s => typeof s === 'string' && s.trim().length > 0)
                  : []
                if (!incomingSecret && incomingSecrets.length === 0) {
                  if (typeof existing.secret === 'string' && existing.secret.trim()) {
                    persisted.secret = existing.secret
                  }
                  if (Array.isArray(existing.secrets) && existing.secrets.some(s => typeof s === 'string' && s.trim().length > 0)) {
                    persisted.secrets = existing.secrets
                  }
                }
              }
              if (
                existing &&
                (!Array.isArray(persisted.models) || persisted.models.length === 0) &&
                Array.isArray(existing.models) &&
                existing.models.length > 0
              ) {
                persisted.models = existing.models
              }
            }
            const providers = saved.providers.filter(item => item?.id !== value?.id)
            providers.push(persisted)
            // Upsert must not report an edited connection as active: prefer the
            // kernel's reported active id, then the saved one (the Rust kernel
            // only changes the active connection via /activate).
            const reportedActive = typeof upsertPayload?.active === 'string' && upsertPayload.active
              ? upsertPayload.active
              : ''
            const active = reportedActive || (typeof saved.active === 'string' && saved.active
              ? saved.active
              : (typeof value?.id === 'string' && value.id ? value.id : (typeof existing?.id === 'string' ? existing.id : '')))
            try {
              await writeSaved(file, { providers, active })
            } catch {
              try {
                if (!existing && typeof value?.id === 'string' && value.id) {
                  await postDirect('/v1/providers/remove', { id: value.id }).catch(() => {})
                }
                await replay(saved)
              } catch {
                return fail(Object.assign(new Error('连接没有保存：本机配置写入失败，内存也未能恢复。'), { code: 'AGENT_STORE' }))
              }
              return fail(Object.assign(new Error('连接没有保存：本机配置写入失败。原配置已保留。'), { code: 'AGENT_STORE' }))
            }
          }
          return { status: 'ok' }
        } catch (error) { return fail(error) }
      })
    },
    async activate(value) {
      return enqueue(async () => {
        try {
          const file = store()
          const saved = file && value?.id ? await readSaved(file) : null
          await request('POST', '/v1/providers/activate', value)
          if (file && value?.id) {
            const providers = saved.providers.map(item => (item && typeof item === 'object' ? { ...item } : item))
            if (value.profile_id) {
              const row = providers.find(item => item?.id === value.id)
              if (row) row.profile_id = value.profile_id
              else providers.push({ id: value.id, name: 'CC Switch', kind: 'ccswitch', base_url: 'http://127.0.0.1:15721/v1', model: '', secret: '', wire: 'openai_chat', profile_id: value.profile_id })
            }
            try {
              await writeSaved(file, { providers, active: value.id })
            } catch {
              try {
                await replay(saved)
              } catch {
                return fail(Object.assign(new Error('连接切换未保存：本机配置写入失败，内存也未能恢复。'), { code: 'AGENT_STORE' }))
              }
              return fail(Object.assign(new Error('连接切换未保存：本机配置写入失败。原配置已保留。'), { code: 'AGENT_STORE' }))
            }
          }
          return { status: 'ok' }
        } catch (error) { return fail(error) }
      })
    },
    async remove(value) {
      return enqueue(async () => {
        const file = store()
        try {
          const saved = file ? await readSaved(file) : null
          const payload = await request('POST', '/v1/providers/remove', value)
          if (!file) return { status: 'ok' }
          const id = typeof value?.id === 'string' ? value.id : ''
          let active = typeof payload?.active === 'string' ? payload.active : ''
          if (!active || active === id) {
            const listed = await request('GET', '/v1/providers')
            active = (listed.providers || []).find(item => item.active)?.id || ''
          }
          if (!active || active === id) active = 'local'
          const providers = saved.providers.filter(item => item?.id !== id)
          try {
            await writeSaved(file, { providers, active })
          } catch {
            const stored = saved.providers.some(item => item?.id === id)
            try {
              await replay(saved)
              if (stored) {
                const listed = await request('GET', '/v1/providers')
                if (!(listed.providers || []).some(item => item.id === id)) {
                  return fail(Object.assign(new Error('连接没有删除：本机配置写入失败，内存也未能恢复。'), { code: 'AGENT_STORE' }))
                }
              }
            } catch {
              return fail(Object.assign(new Error('连接没有删除：本机配置写入失败，内存也未能恢复。'), { code: 'AGENT_STORE' }))
            }
            const kept = stored ? '原连接仍在。' : '这条连接原先不在配置文件里，当前进程里的副本未能保留。'
            return fail(Object.assign(new Error(`连接没有删除：本机配置写入失败。${kept}`), { code: 'AGENT_STORE' }))
          }
          return { status: 'ok' }
        } catch (error) { return fail(error) }
      })
    },
    async cancel(value) {
      try { await request('POST', '/v1/cancel', value); return { status: 'ok' } }
      catch (error) { return fail(error) }
    },
    async presets() {
      try { return { status: 'ok', ...(await request('GET', '/v1/presets')) } }
      catch (error) { return fail(error) }
    },
    async probe(value) {
      try { return { status: 'ok', probe: await request('POST', '/v1/providers/probe', value) } }
      catch (error) { return fail(error) }
    },
    async models(value) {
      try { return { status: 'ok', ...(await request('POST', '/v1/providers/models', value)) } }
      catch (error) { return fail(error) }
    },
    async getConfig() {
      try { return { status: 'ok', config: await request('GET', '/v1/config') } }
      catch (error) { return fail(error) }
    },
    async setConfig(value) {
      return enqueue(async () => {
        try {
          const cfile = cfgFile()
          const prev = cfile ? await readConfigSaved(cfile) : null
          const prevPrivacy = prev?.privacy || {}
          let nextSecrets = Array.isArray(value?.privacy?.customSecrets)
            ? value.privacy.customSecrets
            : (Array.isArray(prevPrivacy.customSecrets) ? prevPrivacy.customSecrets : undefined)
          if (Array.isArray(value?.privacy?.appendCustomSecrets)) {
            const appended = [...(nextSecrets || [])]
            for (const raw of value.privacy.appendCustomSecrets) {
              const secret = typeof raw === 'string' ? raw.trim() : ''
              if (secret && !appended.includes(secret)) appended.push(secret)
            }
            nextSecrets = appended
          }
          let nextAllowlist = Array.isArray(value?.privacy?.allowlist)
            ? value.privacy.allowlist
            : (Array.isArray(prevPrivacy.allowlist) ? prevPrivacy.allowlist : undefined)
          if (Array.isArray(value?.privacy?.appendAllowlist)) {
            const appended = [...(nextAllowlist || [])]
            for (const raw of value.privacy.appendAllowlist) {
              const entry = typeof raw === 'string' ? raw.trim() : ''
              if (entry && !appended.includes(entry)) appended.push(entry)
            }
            nextAllowlist = appended
          }
          const mergedPrivacy = { ...prevPrivacy, ...(value?.privacy || {}) }
          delete mergedPrivacy.appendCustomSecrets
          delete mergedPrivacy.appendAllowlist
          if (nextSecrets !== undefined) mergedPrivacy.customSecrets = nextSecrets
          if (nextAllowlist !== undefined) mergedPrivacy.allowlist = nextAllowlist
          const merged = prev ? { ...prev, ...value, privacy: mergedPrivacy } : null
          const view = await request('POST', '/v1/config', value)
          if (cfile && merged) {
            try {
              await writeJsonAtomic(cfile, merged)
            } catch {
              await postDirect('/v1/config', prev).catch(() => {})
              return fail(Object.assign(new Error('本机隐私配置写入失败，未修改现有配置。'), { code: 'AGENT_CONFIG_STORE' }))
            }
          }
          return { status: 'ok', config: view }
        } catch (error) { return fail(error) }
      })
    },
    async testPrivacy(value) {
      try { return { status: 'ok', ...(await request('POST', '/v1/privacy/test', value)) } }
      catch (error) { return fail(error) }
    },
    async usage() {
      try {
        const data = await request('GET', '/v1/usage')
        return { status: 'ok', summary: data.summary }
      } catch (error) { return fail(error) }
    },
    async resetUsage() {
      return enqueue(async () => {
        try {
          await request('POST', '/v1/usage/reset', {})
          const ufile = usageFile()
          if (ufile) await writeJsonAtomic(ufile, { records: [] })
          return { status: 'ok' }
        } catch (error) { return fail(error) }
      })
    },
    abortStream(streamId) {
      const controller = activeStreams.get(streamId)
      if (controller) {
        activeStreams.delete(streamId)
        try { controller.abort() } catch {}
      }
      return { status: 'ok' }
    },
    async stream(value, onEvent) {
      if (activeStreams.size >= MAX_ACTIVE_STREAMS) {
        return fail(Object.assign(new Error('并发流式请求已达上限，请等待当前生成结束。'), { code: 'AGENT_STREAM_LIMIT' }))
      }
      const streamId = typeof value?.streamId === 'string' && value.streamId ? value.streamId : `stream-${randomUUID()}`
      if (activeStreams.has(streamId)) {
        return fail(Object.assign(new Error('重复的流式请求标识。'), { code: 'AGENT_STREAM_LIMIT' }))
      }
      const payload = value && typeof value === 'object' ? { ...value } : {}
      delete payload.streamId
      const controller = new AbortController()
      const { signal } = controller
      activeStreams.set(streamId, controller)
      try {
        const url = `${await ensure()}/v1/chat/stream`
        signal.throwIfAborted()
        const response = await fetchImpl(url, {
          method: 'POST',
          headers: authHeaders({ 'content-type': 'application/json', accept: 'text/event-stream' }),
          body: JSON.stringify(payload),
          signal,
        })
        signal.throwIfAborted()
        if (!response.ok) {
          const errRaw = await readBoundedText(response, MAX_STREAM_ERROR_BYTES).catch(() => '')
          let errBody = {}
          try { errBody = errRaw ? JSON.parse(errRaw) : {} } catch {}
          throw Object.assign(new Error(errBody.error || `设计助手流式接口返回 ${response.status}`), { code: 'AGENT' })
        }
        if (!response.body || typeof response.body.getReader !== 'function') {
          const text = await readBoundedText(response, MAX_STREAM_TEXT_BYTES)
          signal.throwIfAborted()
          emitSseChunk(text, onEvent)
          return { status: 'ok' }
        }
        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        let carry = ''
        let carryBytes = 0
        let totalStreamBytes = 0
        try {
          while (true) {
            const { done, value: chunk } = await reader.read()
            signal.throwIfAborted()
            if (done) break
            if (!chunk || chunk.byteLength === 0) continue
            totalStreamBytes += chunk.byteLength
            if (totalStreamBytes > MAX_STREAM_TEXT_BYTES) {
              throw Object.assign(new Error('设计助手响应超过大小上限。'), { code: 'AGENT_STREAM_LIMIT' })
            }
            if (carryBytes + chunk.byteLength > MAX_STREAM_CARRY_BYTES) {
              throw Object.assign(new Error('设计助手流式事件超过单条大小上限。'), { code: 'AGENT_STREAM_LIMIT' })
            }
            carry += decoder.decode(chunk, { stream: true })
            const parts = carry.split(/\r?\n\r?\n/)
            carry = parts.pop() || ''
            carryBytes = Buffer.byteLength(carry, 'utf8')
            if (carryBytes > MAX_STREAM_CARRY_BYTES) {
              throw Object.assign(new Error('设计助手流式事件超过单条大小上限。'), { code: 'AGENT_STREAM_LIMIT' })
            }
            for (const block of parts) emitSseBlock(block, onEvent)
          }
          carry += decoder.decode()
          if (Buffer.byteLength(carry, 'utf8') > MAX_STREAM_CARRY_BYTES) {
            throw Object.assign(new Error('设计助手流式事件超过单条大小上限。'), { code: 'AGENT_STREAM_LIMIT' })
          }
          if (carry.trim()) emitSseBlock(carry, onEvent)
        } catch (error) {
          try { await reader.cancel() } catch { /* retain the original failure */ }
          throw error
        } finally {
          reader.releaseLock?.()
        }
        return { status: 'ok' }
      } catch (error) {
        if (signal.aborted) {
          // An aborted request can finish unwinding after a retry owns this ID.
          const current = activeStreams.get(streamId)
          if (!current || current === controller) {
            onEvent?.({ type: 'error', code: 'cancelled', message: '已停止生成。' })
          }
          return { status: 'ok' }
        }
        return fail(error)
      } finally {
        if (activeStreams.get(streamId) === controller) activeStreams.delete(streamId)
        void persistUsageSnapshot()
      }
    },
    dispose() {
      generation += 1
      for (const controller of activeStreams.values()) {
        try { controller.abort() } catch {}
      }
      activeStreams.clear()
      const proc = child
      child = null
      base = ''
      authToken = ''
      starting = null
      if (proc?.pid) void clearRecordedPid(proc.pid)
      stop(proc)
    },
  }
}

function emitSseBlock(block, onEvent) {
  if (!onEvent) return
  const dataLines = []
  for (const line of block.split(/\r?\n/)) {
    if (line.startsWith('data:')) {
      const val = line.slice(5)
      dataLines.push(val.startsWith(' ') ? val.slice(1) : val)
    }
  }
  if (!dataLines.length) return
  const raw = dataLines.join('\n').trim()
  if (!raw || raw === '[DONE]') return
  let event
  try { event = JSON.parse(raw) } catch { return }
  onEvent(event)
}

function emitSseChunk(text, onEvent) {
  for (const block of String(text || '').split(/\r?\n\r?\n/)) {
    emitSseBlock(block, onEvent)
  }
}
