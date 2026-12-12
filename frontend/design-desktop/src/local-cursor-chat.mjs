const channel = 'futureox:local-cursor-chat'
const identity = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const lifetime = 5000
const validId = value => typeof value === 'string' && identity.test(value)

export function validCursorChatText(text) {
  return typeof text === 'string' && text.length <= 104 && Array.from(text).length <= 52 &&
    !/[\u0000-\u001f\u007f]/.test(text)
}

function packet(value) {
  if (!value || value.channel !== channel || !validId(value.sessionId) ||
      !validId(value.documentId) || !validId(value.pageId) || !validCursorChatText(value.text)) return
  const { sessionId, documentId, pageId, text } = value
  return { channel, sessionId, documentId, pageId, text }
}

function send(process, message) {
  if (process?.connected && typeof process.send === 'function') {
    try { process.send(message, () => {}) } catch { /* Closing peer. */ }
  }
}

/** Local child processes have a document grant from their owner window.
 * The relay carries cursor text through memory and keeps no message history. */
export function createLocalCursorChat({ sessionId, peerDocumentId, parent, deliver, now = Date.now }) {
  const peers = new Map()
  let view
  let shared = false

  function deliverToView(message) {
    if (message.sessionId === sessionId || view?.documentId !== message.documentId || view.pageId !== message.pageId) return
    const { channel: _, ...notice } = message
    deliver(notice)
  }

  function broadcast(message, sender) {
    const delivery = { ...message, expiresAt: now() + lifetime }
    deliverToView(delivery)
    for (const [child, grant] of peers) {
      if (child !== sender && grant.documentId === message.documentId) send(child, delivery)
    }
  }

  function post(text, expected) {
    if (!view || !validCursorChatText(text) ||
        expected && (view.documentId !== expected.documentId || view.pageId !== expected.pageId)) return false
    if (!text && !shared) return true
    shared = !!text
    const message = { channel, sessionId, ...view, text }
    if (peerDocumentId) send(parent, message)
    else broadcast(message)
    return true
  }

  return {
    post,
    setView(documentId, pageId) {
      if (view?.documentId === documentId && view.pageId === pageId) return
      post('')
      view = validId(documentId) && validId(pageId) &&
        (!peerDocumentId || peerDocumentId === documentId) ? { documentId, pageId } : undefined
    },
    attach(child, id, documentId) {
      if (peerDocumentId || !validId(id) || !validId(documentId) || peers.has(child)) return
      const grant = { id, documentId }
      peers.set(child, grant)
      const receive = value => {
        const message = packet(value)
        if (peers.get(child) === grant && message?.sessionId === grant.id &&
            message.documentId === grant.documentId) broadcast(message, child)
      }
      const detach = () => {
        peers.delete(child)
        child.off('message', receive)
      }
      child.on('message', receive)
      child.once('disconnect', detach)
      child.once('exit', detach)
    },
    receiveFromParent(value) {
      const message = packet(value)
      if (!peerDocumentId || message?.documentId !== peerDocumentId ||
          !Number.isSafeInteger(value.expiresAt) || value.expiresAt <= now() ||
          value.expiresAt > now() + lifetime) return
      deliverToView({ ...message, expiresAt: value.expiresAt })
    },
  }
}
