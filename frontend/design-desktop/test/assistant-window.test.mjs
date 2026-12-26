import { EventEmitter } from 'node:events'
import test from 'node:test'
import assert from 'node:assert/strict'
import { APP_URL } from '../src/security.mjs'
import { createAssistantWindow } from '../src/assistant-window.mjs'

function fixture(platform = process.platform) {
  const received = [], childSent = [], handlers = new Map()
  let child
  let parent = {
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
      constructor(options) {
        super()
        child = this
        this.options = options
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
    getWindow: () => parent, platform,
  })
  const state = {
    locale: 'zh-CN', title: '设计助手', context: 'doc · Page · 已选 2 层',
    messages: [{ id: 'm1', role: 'user', text: '把按钮放大' }],
    draft: '未发送的提示', busy: false,
  }
  return {
    host, state, received, childSent, handlers,
    changeOwner: send => { parent = { ...parent, webContents: { ...parent.webContents, send } } },
    sender: () => ({ sender: child.webContents, senderFrame: child.webContents.mainFrame }),
    child: () => child,
  }
}

test('assistant window mirrors snapshots and relays prompts without resending history', async () => {
  const { host, state, received, childSent, handlers, sender, child } = fixture()
  assert.equal((await host.open(state)).status, 'ok')
  assert.equal(child().webContents.mainFrame.url, 'design-app://app/assistant.html')
  assert.equal(child().options.webPreferences.v8CacheOptions, 'bypassHeatCheck')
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

// #3069: the detached renderer needs bounded rich message/tool/plan data.
test('assistant snapshots carry bounded reasoning, tools, plan and undo state', async () => {
  const { host, state, childSent, handlers, sender } = fixture()
  const rich = {
    ...state,
    messages: [
      state.messages[0],
      {
        id: 'm2', role: 'assistant', text: '## 完成', reasoning: '先读取选区',
        tools: [{
          id: 't1', name: 'get_selection', server: 'futureox-design', readOnly: true,
          status: 'completed', durationMs: 12, output: 'ok', affectedNodeIds: ['n1'],
        }],
      },
    ],
    plan: { title: '执行计划', steps: [{ id: 's1', title: '读取选区', status: 'completed' }] },
    changeCount: 2,
    canUndo: true,
  }
  assert.equal((await host.open(rich)).status, 'ok')
  assert.deepEqual(handlers.get('design-assistant:read')(sender()), rich)
  assert.equal(host.update(rich).status, 'ok')
  assert.deepEqual(childSent.at(-1), rich)
})

test('#4860 assistant snapshots carry a bounded appearance preference', async () => {
  const { host, state, childSent, handlers, sender } = fixture()
  const themed = { ...state, appearance: 'dark' }
  assert.equal((await host.open(themed)).status, 'ok')
  assert.deepEqual(handlers.get('design-assistant:read')(sender()), themed)
  assert.equal(host.update({ ...themed, appearance: 'light' }).status, 'ok')
  assert.equal(childSent.at(-1).appearance, 'light')
  await assert.rejects(host.open({ ...state, appearance: 'blue' }), /Invalid assistant appearance/)
})

test('rich assistant payloads fail closed on unbounded or unknown fields', async () => {
  const { host, state } = fixture()
  const message = (tools, extra = {}) => ({ ...state, messages: [{ id: 'm1', role: 'assistant', text: 'x', tools, ...extra }] })
  await assert.rejects(host.open(message([{ id: 't1', name: 'n', server: 's', readOnly: true, status: 'completed', unknown: true }])), /Invalid desktop request/)
  await assert.rejects(host.open(message([{ id: 't1', name: 'n', server: 's', readOnly: true, status: 'lost' }])), /tool status/)
  await assert.rejects(host.open(message([{ id: 't1', name: 'n', server: 's', readOnly: true, status: 'completed', output: 'x'.repeat(4_001) }])), /tool output/)
  await assert.rejects(host.open(message(Array.from({ length: 41 }, (_, i) => ({ id: `t${i}`, name: 'n', server: 's', readOnly: true, status: 'completed' })))), /tool timeline/)
  await assert.rejects(host.open({ ...state, plan: { title: 'p', steps: Array.from({ length: 51 }, (_, i) => ({ id: `s${i}`, title: 's', status: 'pending' })) } }), /plan steps/)
  await assert.rejects(host.open({ ...state, plan: { title: 'p', steps: [{ id: 's1', title: 's', status: 'running' }] } }), /plan step status/)
  await assert.rejects(host.open({ ...state, changeCount: 1.5 }), /change count/)
  await assert.rejects(host.open({ ...state, canUndo: 'yes' }), /undo state/)
})

test('detached undo must match the current snapshot and cannot be replayed', async () => {
  const { host, state, received, handlers, sender } = fixture()
  await host.open(state)
  const event = handlers.get('design-assistant:event')
  const undoToken = 'ab57ce6e-7293-4633-80d6-65303edc452e'
  assert.throws(() => event(sender(), { kind: 'undo' }), /Stale assistant undo/)
  host.update({ ...state, canUndo: true, undoToken })
  assert.throws(() => event(sender(), { kind: 'undo', undoToken: 'old' }), /Stale assistant undo/)
  event(sender(), { kind: 'undo', undoToken })
  assert.deepEqual(received.at(-1), { kind: 'undo', undoToken })
  assert.throws(() => event(sender(), { kind: 'undo', undoToken }), /Stale assistant undo/)
  event(sender(), { kind: 'plan-dismiss' })
  assert.deepEqual(received.at(-1), { kind: 'plan-dismiss' })
  assert.throws(() => event(sender(), { kind: 'undo', text: 'extra' }), /Invalid desktop request/)
  assert.throws(() => event(sender(), { kind: 'unknown' }), /Invalid assistant event/)
})

// #6010: close/dock/Esc/Cmd+W must reliably notify the parent so popout state resets.
test('#6010 every close path sends exactly one closed event and clears the active window', async () => {
  const { host, state, received, handlers, sender, child } = fixture()
  await host.open(state)
  received.length = 0
  handlers.get('design-assistant:event')(sender(), { kind: 'close' })
  assert.equal(child().isDestroyed(), true)
  assert.deepEqual(received, [{ kind: 'closed' }])
  assert.equal(host.update(state).status, 'cancelled')

  await host.open(state)
  received.length = 0
  let prevented = false
  const modifier = process.platform === 'darwin' ? { meta: true } : { control: true }
  child().webContents.emit('before-input-event', { preventDefault() { prevented = true } }, {
    type: 'keyDown', isComposing: false, alt: false, shift: false, ...modifier, code: 'KeyW',
  })
  assert.equal(prevented, true)
  assert.equal(child().isDestroyed(), true)
  assert.deepEqual(received, [{ kind: 'closed' }])

  await host.open(state)
  received.length = 0
  assert.equal(host.close().status, 'ok')
  assert.equal(child().isDestroyed(), true)
  assert.deepEqual(received, [{ kind: 'closed' }])

  await host.open(state)
  received.length = 0
  child().destroy()
  assert.deepEqual(received, [{ kind: 'closed' }])
  assert.equal(host.update(state).status, 'cancelled')
})

test('#6010 snapshots mirror bounded transient state and relay detached actions', async () => {
  const { host, state, received, handlers, sender, childSent } = fixture()
  const permission = {
    id: 'p1', toolName: 'design_batch_apply', server: 'futureox-design', reason: '请求修改画布',
    expiresAt: Date.now() + 60_000, allowSession: true, summary: '{"ok":true}',
  }
  const transient = {
    ...state,
    error: '供应商报错',
    permission,
    writeConfirmation: { pageName: 'Page 1', summary: ['改标题'] },
  }
  assert.equal((await host.open(transient)).status, 'ok')
  assert.deepEqual(handlers.get('design-assistant:read')(sender()), transient)
  assert.equal(host.update(transient).status, 'ok')
  assert.equal(childSent.at(-1).error, '供应商报错')
  const event = handlers.get('design-assistant:event')
  event(sender(), { kind: 'stop' })
  assert.deepEqual(received.at(-1), { kind: 'stop' })
  event(sender(), { kind: 'permission-decision', decision: 'allow' })
  assert.deepEqual(received.at(-1), { kind: 'permission-decision', decision: 'allow' })
  event(sender(), { kind: 'write-decision', allow: false })
  assert.deepEqual(received.at(-1), { kind: 'write-decision', allow: false })
  assert.throws(() => event(sender(), { kind: 'permission-decision', decision: 'maybe' }), /Invalid assistant event/)
  assert.throws(() => event(sender(), { kind: 'write-decision', allow: 'yes' }), /Invalid assistant event/)
  assert.throws(() => event(sender(), { kind: 'stop', extra: true }), /Invalid desktop request/)
  await assert.rejects(host.open({ ...state, error: 'x'.repeat(2001) }), /assistant error/)
  await assert.rejects(host.open({ ...state, permission: { ...permission, id: 'bad id' } }), /permission id/)
  await assert.rejects(host.open({ ...state, permission: { ...permission, expiresAt: Number.NaN } }), /permission expiry/)
  await assert.rejects(host.open({ ...state, permission: { ...permission, summary: 'x'.repeat(601) } }), /permission summary/)
  await assert.rejects(host.open({ ...state, permission: { ...permission, extra: true } }), /Invalid desktop request/)
  await assert.rejects(host.open({ ...state, writeConfirmation: { pageName: 'p', summary: Array.from({ length: 21 }, () => 'x') } }), /write summary/)
  await assert.rejects(host.open({ ...state, writeConfirmation: { pageName: 'p', summary: ['x'.repeat(501)] } }), /write summary/)
  await assert.rejects(host.open({ ...state, writeConfirmation: { pageName: 'p', summary: ['ok'], extra: true } }), /Invalid desktop request/)
})

test('assistant rejects subframes and isolates prompts across editor owners', async () => {
  const { host, state, handlers, sender, child, changeOwner } = fixture('linux')
  await host.open(state)
  const old = sender()
  const events = []
  const read = handlers.get('design-assistant:read')
  assert.throws(() => read({ ...old, senderFrame: {} }), /active assistant/)
  assert.throws(() => read({ sender: old.sender }), /active assistant/)
  changeOwner((_, value) => events.push(value))
  await host.open({ ...state, draft: 'other' })
  assert.throws(() => read(old), /active assistant/)
  assert.equal(read(sender()).draft, 'other')
  handlers.get('design-assistant:event')(sender(), { kind: 'prompt', text: 'new' })
  assert.equal(events.at(-1).text, 'new')
  const prefs = child().options.webPreferences
  assert.equal(prefs.nodeIntegrationInWorker, false)
  assert.equal(prefs.nodeIntegrationInSubFrames, false)
  child().webContents.emit('before-input-event', { preventDefault() {} }, {
    type: 'keyDown', control: true, code: 'KeyW',
  })
  assert.ok(child().isDestroyed())
})
