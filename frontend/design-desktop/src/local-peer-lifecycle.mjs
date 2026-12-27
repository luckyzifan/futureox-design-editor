// Graceful parent <-> child (--local-peer) quit coordination over Node IPC.
// Dirty child windows show their normal save-confirmation flow instead of being
// force-killed with taskkill /F /T or left orphaned on macOS.
import { randomUUID } from 'node:crypto'
import { extname, isAbsolute } from 'node:path'

export const LOCAL_PEER_LIFECYCLE_CHANNEL = 'futureox:local-peer-lifecycle'
const REQUEST_ID = /^[A-Za-z0-9_-]{1,128}$/
const WORKSPACE_DOCUMENT_ID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/
const MAX_MERGE_DOCUMENTS = 64
const MAX_DOCUMENT_NAME = 200
const MAX_SOURCE_PATH = 32 * 1024
const MAX_SOURCE_HASH = 512
const SIMPLE_TYPES = new Set(['quit-request', 'quit-ready', 'quit-commit', 'quit-abort', 'quit-cancelled', 'merge-request', 'merge-commit', 'merge-abort'])

/** Builds a peer window's launch arguments from trusted host policy flags only.
 * A strict CPU launch never forwards GPU/display policy bits. */
export function localWindowLaunchArguments({ packaged, appPath, peerId, cpuOnly, hdrDisplay, displayDither, imageMips, imageAtlas }) {
  return [
    ...(packaged ? [] : [appPath]),
    `--local-peer=${peerId}`,
    ...(cpuOnly ? ['--core-cpu-only'] : []),
    ...(!cpuOnly && hdrDisplay ? ['--desktop-hdr-display'] : []),
    ...(!cpuOnly && displayDither ? ['--desktop-display-dither'] : []),
    ...(!cpuOnly && imageMips ? ['--desktop-image-mips'] : []),
    ...(!cpuOnly && imageAtlas ? ['--desktop-image-atlas'] : []),
  ]
}

/** Renderer -> peer host only names an opaque, previously granted source handle. */
export function sanitizeRendererSourceReference(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  if (Object.keys(value).some(key => key !== 'handle' && key !== 'dirty' && key !== 'externalChanged')) return null
  if (typeof value.handle !== 'string' || !WORKSPACE_DOCUMENT_ID.test(value.handle)) return null
  if (value.dirty !== undefined && typeof value.dirty !== 'boolean') return null
  if (value.externalChanged !== undefined && typeof value.externalChanged !== 'boolean') return null
  return { handle: value.handle, dirty: !!value.dirty, externalChanged: !!value.externalChanged }
}

/** Host -> host transfer descriptor. The native path never crosses back into the renderer. */
export function sanitizeHostSourceTransfer(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  if (Object.keys(value).some(key => !['path', 'hash', 'readonly', 'immutable', 'externalLock', 'dirty', 'externalChanged'].includes(key))) return null
  if (typeof value.path !== 'string' || !value.path || value.path.length > MAX_SOURCE_PATH ||
      /[\u0000-\u001f\u007f]/.test(value.path) || !isAbsolute(value.path) || extname(value.path).toLowerCase() !== '.fd') return null
  if (value.hash !== null && value.hash !== undefined &&
      (typeof value.hash !== 'string' || value.hash.length > MAX_SOURCE_HASH || /[\u0000-\u001f\u007f]/.test(value.hash))) return null
  for (const key of ['readonly', 'immutable', 'externalLock', 'dirty', 'externalChanged']) {
    if (value[key] !== undefined && typeof value[key] !== 'boolean') return null
  }
  return {
    path: value.path, hash: value.hash ?? null,
    readonly: !!value.readonly, immutable: !!value.immutable, externalLock: !!value.externalLock,
    dirty: !!value.dirty, externalChanged: !!value.externalChanged,
  }
}

export function sanitizeInitialSourceBinding(value) {
  const encoded = value
  if (typeof encoded !== 'string' || encoded.length > 48 * 1024 || !/^[A-Za-z0-9_-]+$/.test(encoded)) return null
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'))
    return sanitizeHostSourceTransfer(parsed)
  } catch { return null }
}

function documentName(value) {
  if (typeof value !== 'string') return null
  const name = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, MAX_DOCUMENT_NAME)
  return name || null
}

/** Strictly admit bounded {id,name,source?} workspace tab descriptors from a renderer. */
export function sanitizePeerMergeDocuments(value) {
  if (!Array.isArray(value) || value.length > MAX_MERGE_DOCUMENTS) return null
  const documents = []
  const seen = new Set()
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null
    if (Object.keys(item).some(key => key !== 'id' && key !== 'name' && key !== 'source')) return null
    if (typeof item.id !== 'string' || !WORKSPACE_DOCUMENT_ID.test(item.id)) return null
    const name = documentName(item.name)
    if (!name) return null
    let source
    if (item.source !== undefined) {
      source = sanitizeRendererSourceReference(item.source)
      if (!source) return null
    }
    if (seen.has(item.id)) continue
    seen.add(item.id)
    documents.push(source ? { id: item.id, name, source } : { id: item.id, name })
  }
  return documents
}

/** Parent host admits peer host transfer descriptors (never raw renderer input). */
export function sanitizeTransferredPeerMergeDocuments(value) {
  if (!Array.isArray(value) || value.length > MAX_MERGE_DOCUMENTS) return null
  const documents = []
  const seen = new Set()
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null
    if (Object.keys(item).some(key => key !== 'id' && key !== 'name' && key !== 'source')) return null
    if (typeof item.id !== 'string' || !WORKSPACE_DOCUMENT_ID.test(item.id)) return null
    const name = documentName(item.name)
    if (!name) return null
    let source
    if (item.source !== undefined) {
      source = sanitizeHostSourceTransfer(item.source)
      if (!source) return null
    }
    if (seen.has(item.id)) continue
    seen.add(item.id)
    documents.push(source ? { id: item.id, name, source } : { id: item.id, name })
  }
  return documents
}

export function parsePeerLifecycleMessage(value) {
  if (!value || typeof value !== 'object' || value.channel !== LOCAL_PEER_LIFECYCLE_CHANNEL) return null
  if (typeof value.requestId !== 'string' || !REQUEST_ID.test(value.requestId)) return null
  if (SIMPLE_TYPES.has(value.type)) {
    return { channel: LOCAL_PEER_LIFECYCLE_CHANNEL, type: value.type, requestId: value.requestId }
  }
  if (value.type !== 'merge-response' || typeof value.ok !== 'boolean') return null
  if (!value.ok) return { channel: LOCAL_PEER_LIFECYCLE_CHANNEL, type: value.type, requestId: value.requestId, ok: false, documents: [] }
  const documents = sanitizeTransferredPeerMergeDocuments(value.documents)
  if (!documents) return null
  return { channel: LOCAL_PEER_LIFECYCLE_CHANNEL, type: value.type, requestId: value.requestId, ok: true, documents }
}

export function sendPeerLifecycleMessage(target, type, requestId, extra, onError) {
  if (!target?.connected || typeof target.send !== 'function') return false
  try {
    const message = {
      ...(extra && typeof extra === 'object' ? extra : {}),
      channel: LOCAL_PEER_LIFECYCLE_CHANNEL,
      type,
      requestId,
    }
    let callbackInvoked = false
    let syncError = null
    const sent = target.send(message, error => {
      callbackInvoked = true
      if (error) {
        syncError = error
        if (typeof onError === 'function') {
          try { onError(error) } catch {}
        }
      }
    })
    if (sent === false || (callbackInvoked && syncError)) return false
    return true
  } catch {
    return false
  }
}

function isRunningChild(child) {
  return !!child && child.exitCode === null && child.signalCode === null
}

/** Asks every live IPC-connected peer child to close gracefully (allowing each
 * child to prompt for unsaved changes). No child closes until every live peer
 * reports `quit-ready`; a cancellation or timeout sends `quit-abort` so clean
 * siblings stay open. Resolves `{ ok: true, cancelled: false }` once all
 * children exit after `quit-commit`. Never force-kills unsaved child windows. */
export function requestPeerChildrenQuit(children, { requestId = randomUUID(), timeoutMs = 0 } = {}) {
  const live = [...children].filter(child => isRunningChild(child) && child.connected && typeof child.send === 'function')
  if (!live.length) return Promise.resolve({ ok: true, cancelled: false, asked: 0 })

  return new Promise(resolve => {
    const remaining = new Set(live)
    const ready = new Set()
    const cleanups = []
    let committed = false
    let settled = false
    let timer

    const finish = result => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      for (const cleanup of cleanups) cleanup()
      resolve(result)
    }
    const abort = () => {
      if (committed || settled) return
      for (const child of remaining) {
        if (isRunningChild(child) && child.connected) sendPeerLifecycleMessage(child, 'quit-abort', requestId)
      }
      finish({ ok: false, cancelled: true, asked: live.length })
    }
    const commitIfReady = () => {
      if (committed || remaining.size === 0) return
      for (const child of remaining) if (!ready.has(child)) return
      committed = true
      for (const child of [...remaining]) {
        if (!isRunningChild(child) || !child.connected || !sendPeerLifecycleMessage(child, 'quit-commit', requestId)) {
          remaining.delete(child)
          ready.delete(child)
        }
      }
      if (remaining.size === 0) finish({ ok: true, cancelled: false, asked: live.length })
    }

    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      timer = setTimeout(() => {
        if (!committed) abort()
        else finish({ ok: false, cancelled: false, timedOut: true, asked: live.length })
      }, timeoutMs)
    }

    for (const child of live) {
      const done = () => {
        if (!remaining.delete(child)) return
        ready.delete(child)
        if (remaining.size === 0) finish({ ok: true, cancelled: false, asked: live.length })
        else commitIfReady()
      }
      const onMessage = value => {
        const parsed = parsePeerLifecycleMessage(value)
        if (!parsed || parsed.requestId !== requestId) return
        if (parsed.type === 'quit-cancelled') {
          if (!committed) abort()
        } else if (parsed.type === 'quit-ready') {
          ready.add(child)
          commitIfReady()
        }
      }
      const onExit = () => done()
      const onDisconnect = () => {
        // A disconnected child that already exited is done; if it disconnected
        // without sending cancel during shutdown, stop blocking forever.
        if (!isRunningChild(child) || !child.connected) done()
      }
      child.on('message', onMessage)
      child.once('exit', onExit)
      child.once('error', onExit)
      child.once('disconnect', onDisconnect)
      cleanups.push(() => {
        child.off?.('message', onMessage)
        child.off?.('exit', onExit)
        child.off?.('error', onExit)
        child.off?.('disconnect', onDisconnect)
      })
      if (!sendPeerLifecycleMessage(child, 'quit-request', requestId, undefined, () => done())) done()
    }
  })
}

/** Two-phase host-mediated merge: ask every peer to flush and report all open
 * tabs, then only after every peer is ready send merge-commit. Any error,
 * cancellation, disconnect or timeout sends merge-abort so no window closes
 * or tab moves partially. */
export function mergePeerWindows(children, { requestId = randomUUID(), timeoutMs = 15_000, prepareDocuments } = {}) {
  const live = [...children].filter(child => isRunningChild(child) && child.connected && typeof child.send === 'function')
  if (!live.length) return Promise.resolve({ ok: true, cancelled: false, documents: [], asked: 0 })

  return new Promise(resolve => {
    const remaining = new Set(live)
    const committedPeers = new Set()
    const documents = []
    const seenDocuments = new Set()
    const cleanups = []
    let settled = false
    let timer

    const cleanup = () => {
      if (timer) clearTimeout(timer)
      for (const cleanupListener of cleanups) cleanupListener()
    }
    const finish = result => {
      if (settled) return
      settled = true
      cleanup()
      resolve({ ...result, asked: live.length })
    }
    const abort = (result = { ok: false, cancelled: true }) => {
      for (const child of live) {
        if (!committedPeers.has(child) && isRunningChild(child) && child.connected) {
          sendPeerLifecycleMessage(child, 'merge-abort', requestId)
        }
      }
      finish(result)
    }
    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      timer = setTimeout(() => abort({ ok: false, cancelled: false, timedOut: true }), timeoutMs)
    }

    for (const child of live) {
      const failPending = () => {
        if (!settled && remaining.has(child)) abort({ ok: false, cancelled: true })
      }
      const onMessage = value => {
        const parsed = parsePeerLifecycleMessage(value)
        if (!parsed || parsed.requestId !== requestId || parsed.type !== 'merge-response') return
        if (!parsed.ok) {
          abort({ ok: false, cancelled: true })
          return
        }
        if (!remaining.has(child)) return
        remaining.delete(child)
        for (const document of parsed.documents) {
          if (seenDocuments.has(document.id)) continue
          seenDocuments.add(document.id)
          documents.push(document)
        }
        if (remaining.size === 0) {
          // Commit only after every peer is still present and ready. A peer
          // that vanished after replying aborts before any commit is sent.
          if (live.some(peer => !isRunningChild(peer) || !peer.connected)) {
            abort({ ok: false, cancelled: true })
            return
          }
          // The parent must be able to retain all source bindings before
          // asking the peers to close their tabs.
          let prepared
          try {
            prepared = prepareDocuments ? prepareDocuments(documents) : documents
            if (!Array.isArray(prepared) || prepared.length !== documents.length) throw new Error('Incomplete merge')
          } catch {
            abort({ ok: false, cancelled: false })
            return
          }
          for (const peer of live) {
            if (!sendPeerLifecycleMessage(peer, 'merge-commit', requestId)) {
              abort({
                ok: false,
                cancelled: false,
                ...(committedPeers.size > 0 ? { partialCommit: true } : {}),
              })
              return
            }
            committedPeers.add(peer)
          }
          finish({ ok: true, cancelled: false, documents: prepared })
        }
      }
      const onExit = () => failPending()
      child.on('message', onMessage)
      child.once('exit', onExit)
      child.once('error', onExit)
      child.once('disconnect', onExit)
      cleanups.push(() => {
        child.off?.('message', onMessage)
        child.off?.('exit', onExit)
        child.off?.('error', onExit)
        child.off?.('disconnect', onExit)
      })
      if (!sendPeerLifecycleMessage(child, 'merge-request', requestId, undefined, () => failPending())) {
        abort({ ok: false, cancelled: true })
        return
      }
    }
  })
}
