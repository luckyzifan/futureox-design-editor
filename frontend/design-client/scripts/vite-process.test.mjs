import assert from 'node:assert/strict'
import test from 'node:test'
import {
  VITE_ENTRY,
  VITE_SERVER_ARGS,
  viteNodeExecutable,
  viteServerArgs,
  viteSpawnCommand,
} from './lib/vite-process.ts'

test('Vite child process uses Node even when the verification script runs under Bun', () => {
  assert.equal(viteNodeExecutable({}, '/opt/homebrew/bin/bun', 'darwin'), 'node')
  assert.equal(viteNodeExecutable({}, 'C:\\Users\\dev\\.bun\\bin\\bun.exe', 'win32'), 'node.exe')
  assert.equal(viteNodeExecutable({}, '/opt/homebrew/Cellar/node/24.0.0/bin/node', 'darwin'), '/opt/homebrew/Cellar/node/24.0.0/bin/node')
  assert.equal(viteNodeExecutable({ FUTUREOX_VITE_NODE: '/custom/node' }, '/usr/bin/bun', 'linux'), '/custom/node')
})

test('shared Vite command keeps the loopback strict-port contract', () => {
  const command = viteSpawnCommand([], {}, '/opt/homebrew/bin/bun', 'darwin')
  assert.equal(command.command, 'node')
  assert.deepEqual(command.args, [VITE_ENTRY, ...VITE_SERVER_ARGS])
  assert.deepEqual(viteServerArgs(['--debug']), [VITE_ENTRY, ...VITE_SERVER_ARGS, '--debug'])
})
