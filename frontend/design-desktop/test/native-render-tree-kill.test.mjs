import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { NativeRenderProcess } from '../src/native-render.mjs'

function fakeChild() {
  return Object.assign(new EventEmitter(), {
    pid: 4242,
    exitCode: null,
    signalCode: null,
    signal: undefined,
    kill(signal) {
      this.signal = signal
      this.emit('close', 0, signal)
    },
  })
}

test('windows stop reaps the render process tree before fallback', async () => {
  let reaped
  let child
  const bridge = new NativeRenderProcess('render', 'font', 'auto', {
    platform: 'win32',
    killTree: async pid => {
      reaped = pid
      child.emit('close', 0, null)
    },
  })
  child = fakeChild()
  bridge.proc = child
  await bridge.stop()
  assert.equal(reaped, 4242)
  assert.equal(child.signal, undefined)
})

test('non-windows stop keeps the graceful signal path', async () => {
  let reaped = false
  const bridge = new NativeRenderProcess('render', 'font', 'auto', {
    platform: 'linux',
    killTree: async () => { reaped = true },
  })
  const child = fakeChild()
  bridge.proc = child
  await bridge.stop()
  assert.equal(reaped, false)
  assert.equal(child.signal, 'SIGTERM')
})