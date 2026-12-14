import { EventEmitter } from 'node:events'
import test from 'node:test'
import assert from 'node:assert/strict'
import { APP_URL } from '../src/security.mjs'
import { createAssistantWindow } from '../src/assistant-window.mjs'

function fixture() {
  const received = [], childSent = [], handlers = new Map()
  let child
  const parent = {
    isDestroyed: () => false,
    webContents: { mainFrame: { url: APP_URL }, send: (_, value) => received.push(value) },
  }
  const host = createAssistantWindow({
    session: { fromPartition: () => ({
      setPermissionCheckHandler() {}, setPermissionRequestHandler() {}, on() {},
      protocol: { handle() {} }, webRequest: { onBeforeRequest() {} },
    }) },
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    BrowserWindow: class extends EventEmitter {
      constructor() {
        super()
        child = this
        this.destroyed = false
        this.webContents = Object.assign(new EventEmitter(), {
          mainFrame: {}, send: (_, value) => childSent.push(value), setIgnoreMenuShortcuts() {}, setWindowOpenHandler() {},
        })
      }
      isDestroyed() { return this.destroyed }
      isMinimized() { return false }
      loadURL(url) { this.webContents.mainFrame.url = url }
      show() {}
      focus() {}
      destroy() { this.destroyed = true; this.emit('closed') }
    },
    root: '/tmp/assistant-window-test',
    preload: '/tmp/assistant-preload.cjs',
    mime: {},
    getWindow: () => parent,
  })
  const state = {
    locale: 'zh-CN', title: '设计助手', context: 'doc · Page · 已选 2 层',
    messages: [{ id: 'm1', role: 'user', text: '把按钮放大' }],
    draft: '未发送的提示', busy: false,
  }
  return {
    host, state, received, childSent, handlers,
    sender: () => ({ sender: child.webContents }),
    child: () => child,
  }
}

test('assistant window mirrors snapshots and relays prompts without resending history', async () => {
  const { host, state, received, childSent, handlers, sender, child } = fixture()
  assert.equal((await host.open(state)).status, 'ok')
  assert.equal(child().webContents.mainFrame.url, 'design-app://app/assistant.html')
  const read = handlers.get('design-assistant:read')
  const event = handlers.get('design-assistant:event')
  assert.deepEqual(read(sender()), state)
  const update = host.update({ ...state, messages: [...state.messages, { id: 'm2', role: 'assistant', text: '已放大' }], busy: true })
  assert.equal(update.status, 'ok')
  assert.equal(childSent.at(-1).messages.at(-1).text, '已放大')
  event(sender(), { kind: 'prompt', text: '再加一点圆角' })
  assert.deepEqual(received.at(-1), { kind: 'prompt', text: '再加一点圆角' })
  event(sender(), { kind: 'draft', text: '保留这段草稿' })
  assert.deepEqual(received.at(-1), { kind: 'draft', text: '保留这段草稿' })
  await assert.rejects(async () => event({ sender: {} }, { kind: 'prompt', text: 'x' }), /active assistant/)
  event(sender(), { kind: 'close' })
  assert.equal(child().isDestroyed(), true)
  assert.equal(host.update(state).status, 'cancelled')
})

test('assistant snapshots are bounded and reject unknown fields', async () => {
  const { host, state } = fixture()
  await assert.rejects(host.open({ ...state, extra: true }), /Invalid desktop request/)
  await assert.rejects(host.open({ ...state, draft: 'x'.repeat(20_001) }), /Invalid assistant draft/)
  await assert.rejects(host.open({ ...state, messages: [{ id: 'bad id', role: 'user', text: 'x' }] }), /message id/)
  await assert.rejects(host.open({ ...state, messages: Array.from({ length: 201 }, (_, i) => ({ id: `m${i}`, role: 'user', text: 'x' })) }), /transcript/)
  await assert.rejects(host.open({ ...state, locale: 'fr' }), /locale/)
})
