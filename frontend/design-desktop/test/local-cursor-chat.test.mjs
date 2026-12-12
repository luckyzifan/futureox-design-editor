import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import { createLocalCursorChat, validCursorChatText } from '../src/local-cursor-chat.mjs'

const doc = '00000000-0000-0000-0000-000000000001'
const otherDoc = '00000000-0000-0000-0000-000000000002'
const page = '00000000-0000-0000-0000-000000000003'
const otherPage = '00000000-0000-0000-0000-000000000004'
const owner = '00000000-0000-0000-0000-000000000005'
const first = '00000000-0000-0000-0000-000000000006'
const second = '00000000-0000-0000-0000-000000000007'
const third = '00000000-0000-0000-0000-000000000008'

function endpoint() {
  const peer = new EventEmitter()
  peer.connected = true
  peer.messages = []
  peer.send = (message, callback) => { peer.messages.push(message); callback() }
  return peer
}

test('same-document peers receive ephemeral chat while document grants and sender IDs stay host-owned', () => {
  const received = [], a = endpoint(), b = endpoint(), foreign = endpoint()
  const relay = createLocalCursorChat({ sessionId: owner, deliver: message => received.push(message), now: () => 1000 })
  relay.setView(doc, page)
  relay.attach(a, first, doc)
  relay.attach(b, second, doc)
  relay.attach(foreign, third, otherDoc)
  const scope = { documentId: doc, pageId: page }
  assert.equal(relay.post('stale page', { ...scope, pageId: otherPage }), false)
  assert.equal(relay.post('Hello', scope), true)
  assert.equal(a.messages.length, 1)
  assert.equal(b.messages.length, 1)
  assert.equal(foreign.messages.length, 0)
  const request = { ...a.messages[0], sessionId: first, text: 'Reply', expiresAt: 100_000 }
  a.emit('message', { ...request, sessionId: third })
  a.emit('message', { ...request, documentId: otherDoc })
  a.emit('message', { ...request, text: 'x'.repeat(53) })
  assert.equal(received.length, 0)
  assert.equal(b.messages.length, 1)
  a.emit('message', request)
  assert.deepEqual(received, [{ ...scope, sessionId: first, text: 'Reply', expiresAt: 6000 }])
  assert.equal(b.messages[1].expiresAt, 6000)
  assert.equal(a.messages.length, 1)
  assert.equal(foreign.messages.length, 0)
  relay.setView(doc, otherPage)
  assert.equal(a.messages[1].text, '')
  assert.equal(a.messages[1].pageId, page)
  a.emit('message', request)
  assert.equal(received.length, 1)
  a.emit('disconnect')
  a.emit('message', request)
  assert.equal(b.messages.length, 4)
})

test('child chat validates its grant, scope, expiration, and character bounds', () => {
  const parent = endpoint(), visible = []
  let time = 1000
  const relay = createLocalCursorChat({ sessionId: first, peerDocumentId: doc, parent,
    deliver: message => visible.push(message), now: () => time })
  const scope = { documentId: doc, pageId: page }
  assert.equal(validCursorChatText('😀'.repeat(52)), true)
  assert.equal(validCursorChatText('😀'.repeat(53)), false)
  assert.equal(validCursorChatText('line\nfeed'), false)
  relay.setView(otherDoc, page)
  assert.equal(relay.post('Host grant required', { documentId: otherDoc, pageId: page }), false)
  relay.setView(doc, page)
  assert.equal(relay.post('Hello', scope), true)
  const notification = { ...parent.messages[0], sessionId: owner, expiresAt: 6000 }
  relay.receiveFromParent({ ...notification, expiresAt: 6001 })
  relay.receiveFromParent({ ...notification, pageId: otherPage })
  relay.receiveFromParent({ ...notification, documentId: otherDoc })
  assert.equal(visible.length, 0)
  relay.receiveFromParent(notification)
  assert.deepEqual(visible, [{ ...scope, sessionId: owner, text: 'Hello', expiresAt: 6000 }])
  time = 6000
  relay.receiveFromParent(notification)
  assert.equal(visible.length, 1)
})
