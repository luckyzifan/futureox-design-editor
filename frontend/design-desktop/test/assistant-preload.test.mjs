import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

const source = await readFile(new URL('../src/assistant-preload.cjs', import.meta.url), 'utf8')

function load() {
  const calls = []
  let api
  const ipcRenderer = {
    invoke: async (...args) => { calls.push(structuredClone(args)); return { status: 'ok' } },
    on() {},
    removeListener() {},
  }
  const contextBridge = {
    exposeInMainWorld: (name, value) => {
      assert.equal(name, 'coreAssistant')
      api = value
    },
  }
  const context = vm.createContext({
    require: name => {
      assert.equal(name, 'electron', 'Sandboxed assistant preload must load no filesystem/process library')
      return { ipcRenderer, contextBridge }
    },
  })
  vm.runInContext(source, context, { filename: 'assistant-preload.cjs', timeout: 1000 })
  return { api, calls }
}

// #6010: undo events carry the single-use undoToken; the old 1-key check blocked
// every detached undo before it reached the main process.
test('#6010 assistant preload accepts undo with a valid token and rejects malformed undo events', async () => {
  const { api, calls } = load()
  assert.equal(Object.isFrozen(api), true)
  const token = 'ab57ce6e-7293-4633-80d6-65303edc452e'
  await api.event({ kind: 'undo', undoToken: token })
  assert.deepEqual(calls.at(-1), ['design-assistant:event', { kind: 'undo', undoToken: token }])
  for (const invalid of [
    { kind: 'undo' },
    { kind: 'undo', undoToken: 'stale' },
    { kind: 'undo', undoToken: 42 },
    { kind: 'undo', undoToken: token, extra: true },
  ]) {
    assert.throws(() => api.event(invalid), /Invalid assistant window event/)
  }
})

test('#6010 assistant preload validates stop, permission and write decision events', async () => {
  const { api, calls } = load()
  await api.event({ kind: 'stop' })
  assert.deepEqual(calls.at(-1), ['design-assistant:event', { kind: 'stop' }])
  for (const decision of ['allow', 'allow-session', 'deny']) {
    await api.event({ kind: 'permission-decision', decision })
    assert.deepEqual(calls.at(-1), ['design-assistant:event', { kind: 'permission-decision', decision }])
  }
  for (const allow of [true, false]) {
    await api.event({ kind: 'write-decision', allow })
    assert.deepEqual(calls.at(-1), ['design-assistant:event', { kind: 'write-decision', allow }])
  }
  for (const invalid of [
    { kind: 'stop', extra: true },
    { kind: 'permission-decision' },
    { kind: 'permission-decision', decision: 'maybe' },
    { kind: 'permission-decision', decision: 'allow', extra: true },
    { kind: 'write-decision' },
    { kind: 'write-decision', allow: 'yes' },
    { kind: 'write-decision', allow: true, extra: true },
    { kind: 'close', extra: true },
    { kind: 'plan-dismiss', extra: true },
  ]) {
    assert.throws(() => api.event(invalid), /Invalid assistant window event/)
  }
  assert.throws(() => api.event({ kind: 'prompt', text: 'x'.repeat(20_001) }), /Invalid assistant window event/)
  assert.throws(() => api.event({ kind: 'draft', text: 'x', extra: true }), /Invalid assistant window event/)
  assert.throws(() => api.event({ kind: 'unknown' }), /Invalid assistant window event/)
})

test('assistant sends an independent validated snapshot and rejects accessor events', async () => {
  const { api, calls } = load()
  let reads = 0
  assert.throws(() => api.event({
    kind: 'prompt',
    get text() { return ++reads < 3 ? 'ok' : 'A'.repeat(20001) },
  }), /Invalid assistant window event/)
  assert.equal(reads, 0)
  assert.equal(calls.length, 0)
  const event = { kind: 'draft', text: 'ok' }
  await api.event(event)
  event.text = 'changed'
  assert.equal(calls[0][1].text, 'ok')
})
