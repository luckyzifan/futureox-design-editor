import test from 'node:test'
import assert from 'node:assert/strict'
import { killProcessTree } from '../src/process-tree.mjs'

test('windows tree kill uses taskkill on the process tree', async () => {
  let captured
  const attempted = await killProcessTree(1234, {
    platform: 'win32',
    env: { SystemRoot: 'C:\\Windows' },
    execFileImpl: (file, args, options, callback) => {
      captured = { file, args, options }
      callback(null, '', '')
    },
  })
  assert.equal(attempted, true)
  assert.equal(captured.file, 'C:\\Windows\\System32\\taskkill.exe')
  assert.deepEqual(captured.args, ['/PID', '1234', '/T', '/F'])
  assert.equal(captured.options.windowsHide, true)
})

test('non-windows and missing pid never spawn taskkill', async () => {
  let called = false
  const execFileImpl = () => { called = true }
  assert.equal(await killProcessTree(1234, { platform: 'darwin', execFileImpl }), false)
  assert.equal(await killProcessTree(undefined, { platform: 'win32', execFileImpl }), false)
  assert.equal(called, false)
})