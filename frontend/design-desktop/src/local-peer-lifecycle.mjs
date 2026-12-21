// Graceful parent <-> child (--local-peer) quit coordination over Node IPC.
// Dirty child windows show their normal save-confirmation flow instead of being
// force-killed with taskkill /F /T or left orphaned on macOS.
import { randomUUID } from 'node:crypto'

export const LOCAL_PEER_LIFECYCLE_CHANNEL = 'futureox:local-peer-lifecycle'
const REQUEST_ID = /^[A-Za-z0-9_-]{1,128}$/
const WORKSPACE_DOCUMENT_ID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/
const MAX_MERGE_DOCUMENTS = 64
const MAX_DOCUMENT_NAME = 200
const SIMPLE_TYPES = new Set(['quit-request', 'quit-cancelled', 'merge-request', 'merge-commit', 'merge-abort'])

/** Strictly admit only bounded {id,name} workspace tab descriptors from a peer. */
export function sanitizePeerMergeDocuments(value) {
  if (!Array.isArray(value) || value.length > MAX_MERGE_DOCUMENTS) return null
  const documents = []
  const seen = new Set()
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null
    if (Object.keys(item).some(key => key !== 'id' && key !== 'name')) return null
    if (typeof item.id !== 'string' || !WORKSPACE_DOCUMENT_ID.test(item.id)) return null
    if (typeof item.name !== 'string') return null
    const name = item.name.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, MAX_DOCUMENT_NAME)
    if (!name) return null
    if (seen.has(item.id)) continue
    seen.add(item.id)
    documents.push({ id: item.id, name })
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
  const documents = sanitizePeerMergeDocuments(value.documents)
  if (!documents) return null
  return { channel: LOCAL_PEER_LIFECYCLE_CHANNEL, type: value.type, requestId: value.requestId, ok: true, documents }
}

export function sendPeerLifecycleMessage(target, type, requestId, extra) {
  if (!target?.connected || typeof target.send !== 'function') return false
  try {
    const message = {
      ...(extra && typeof extra === 'object' ? extra : {}),
      channel: LOCAL_PEER_LIFECYCLE_CHANNEL,
      type,
      requestId,
    }
    target.send(message, () => {})
    return true
  } catch {
    return false
  }
}

function isRunningChild(child) {
  return !!child && child.exitCode === null && child.signalCode === null
}

/** Asks every live IPC-connected peer child to close gracefully (allowing each
 * child to prompt for unsaved changes). Resolves `{ ok: false, cancelled: true }`
 * immediately if any child cancels quit, or `{ ok: true, cancelled: false }` once
 * all connected children exit. Never force-kills unsaved child windows. */
export function requestPeerChildrenQuit(children, { requestId = randomUUID(), timeoutMs = 0 } = {}) {
  const live = [...children].filter(child => isRunningChild(child) && child.connected && typeof child.send === 'function')
  if (!live.length) return Promise.resolve({ ok: true, cancelled: false, asked: 0 })

  return new Promise(resolve => {
    const remaining = new Set(live)
    const cleanups = []
    let settled = false
    let timer

    const finish = result => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      for (const cleanup of cleanups) cleanup()
      resolve(result)
    }

    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      timer = setTimeout(() => finish({ ok: false, cancelled: false, timedOut: true, asked: live.length }), timeoutMs)
    }

    for (const child of live) {
      const done = () => {
        remaining.delete(child)
        if (remaining.size === 0) finish({ ok: true, cancelled: false, asked: live.length })
      }
      const onMessage = value => {
        const parsed = parsePeerLifecycleMessage(value)
        if (parsed && parsed.type === 'quit-cancelled' && parsed.requestId === requestId) {
          finish({ ok: false, cancelled: true, asked: live.length })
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
      if (!sendPeerLifecycleMessage(child, 'quit-request', requestId)) done()
    }
  })
}

/** Two-phase host-mediated merge: ask every peer to flush and report all open
 * tabs, then only after every peer is ready send merge-commit. Any error,
 * cancellation, disconnect or timeout sends merge-abort so no window closes
 * or tab moves partially. */
export function mergePeerWindows(children, { requestId = randomUUID(), timeoutMs = 15_000 } = {}) {
  const live = [...children].filter(child => isRunningChild(child) && child.connected && typeof child.send === 'function')
  if (!live.length) return Promise.resolve({ ok: true, cancelled: false, documents: [], asked: 0 })

  return new Promise(resolve => {
    const remaining = new Set(live)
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
        if (isRunningChild(child) && child.connected) sendPeerLifecycleMessage(child, 'merge-abort', requestId)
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
          for (const peer of live) {
            if (!sendPeerLifecycleMessage(peer, 'merge-commit', requestId)) {
              abort({ ok: false, cancelled: true })
              return
            }
          }
          finish({ ok: true, cancelled: false, documents })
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
      if (!sendPeerLifecycleMessage(child, 'merge-request', requestId)) {
        abort({ ok: false, cancelled: true })
        return
      }
    }
  })
}
