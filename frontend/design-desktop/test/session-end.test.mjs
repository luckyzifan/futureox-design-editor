import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { handleQuerySessionEnd } from '../src/session-end.mjs'

const fakeEvent = () => {
  const event = { prevented: 0, preventDefault() { event.prevented += 1 } }
  return event
}

test('a Windows session query is refused once, flushed synchronously and then quit', () => {
  const order = []
  const event = fakeEvent()
  const handled = handleQuerySessionEnd(event, {
    platform: 'win32',
    flush: () => order.push('flush'),
    quitAfterFlush: () => order.push('quit'),
  })
  assert.equal(handled, true)
  assert.equal(event.prevented, 1)
  // The flush must happen before anything can take the process down.
  assert.deepEqual(order, ['flush', 'quit'])
})

test('a repeated query is left to the run that already owns the exit', () => {
  for (const overrides of [{ alreadyRefused: true }, { shutdownComplete: true }]) {
    const event = fakeEvent()
    let calls = 0
    assert.equal(handleQuerySessionEnd(event, {
      platform: 'win32', flush: () => { calls += 1 }, quitAfterFlush: () => { calls += 1 }, ...overrides,
    }), false)
    assert.equal(event.prevented, 0)
    assert.equal(calls, 0)
  }
})

test('other platforms keep their own shutdown and never refuse a query', () => {
  for (const platform of ['darwin', 'linux']) {
    const event = fakeEvent()
    let calls = 0
    assert.equal(handleQuerySessionEnd(event, { platform, flush: () => { calls += 1 }, quitAfterFlush: () => { calls += 1 } }), false)
    assert.equal(event.prevented, 0)
    assert.equal(calls, 0)
  }
})

test('a failing flush is reported but never keeps the user in a refused logoff', () => {
  const event = fakeEvent()
  const errors = []
  let quit = 0
  const handled = handleQuerySessionEnd(event, {
    platform: 'win32',
    flush: () => { throw new Error('disk full') },
    quitAfterFlush: () => { quit += 1 },
    warn: error => errors.push(error.message),
  })
  assert.equal(handled, true)
  assert.equal(event.prevented, 1)
  assert.deepEqual(errors, ['disk full'])
  assert.equal(quit, 1)
})

test('an event without preventDefault is not treated as a refused query', () => {
  let calls = 0
  assert.equal(handleQuerySessionEnd({}, { platform: 'win32', flush: () => { calls += 1 }, quitAfterFlush: () => { calls += 1 } }), false)
  assert.equal(calls, 0)
})

test('the host wires the query to a synchronous flush before its own shutdown', async () => {
  const main = await readFile(new URL('../src/main.mjs', import.meta.url), 'utf8')
  assert.match(main, /ownedWindow\.on\('query-session-end', event => \{\s*handleQuerySessionEnd\(event, \{/)
  const handler = main.slice(main.indexOf("ownedWindow.on('query-session-end'"), main.indexOf("window.on('closed'"))
  assert.ok(handler.indexOf('writeWindowStateSync(') < handler.indexOf('quitAfterFlush:'))
  assert.match(handler, /quitAfterFlush: \(\) => ownedWindow\.close\(\)/)
  // The flush is host-owned: no renderer IPC channel may trigger it.
  assert.doesNotMatch(main, /register\('session-end'/)
})