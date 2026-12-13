// Graceful parent <-> child (--local-peer) quit coordination over Node IPC.
// Dirty child windows show their normal save-confirmation flow instead of being
// force-killed with taskkill /F /T or left orphaned on macOS.
import { randomUUID } from 'node:crypto'

export const LOCAL_PEER_LIFECYCLE_CHANNEL = 'futureox:local-peer-lifecycle'
const REQUEST_ID = /^[A-Za-z0-9_-]{1,128}$/

export function parsePeerLifecycleMessage(value) {
  if (!value || typeof value !== 'object' || value.channel !== LOCAL_PEER_LIFECYCLE_CHANNEL) return null
  if (!['quit-request', 'quit-cancelled'].includes(value.type)) return null
  if (typeof value.requestId !== 'string' || !REQUEST_ID.test(value.requestId)) return null
  return { channel: LOCAL_PEER_LIFECYCLE_CHANNEL, type: value.type, requestId: value.requestId }
}

export function sendPeerLifecycleMessage(target, type, requestId) {
  if (!target?.connected || typeof target.send !== 'function') return false
  try {
    target.send({ channel: LOCAL_PEER_LIFECYCLE_CHANNEL, type, requestId }, () => {})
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
