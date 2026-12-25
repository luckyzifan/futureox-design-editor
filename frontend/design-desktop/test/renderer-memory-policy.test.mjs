import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  MAX_RENDERER_MAX_OLD_SPACE_MB,
  MIN_RENDERER_MAX_OLD_SPACE_MB,
  defaultRendererMaxOldSpaceMb,
  parseRendererMaxOldSpaceMb,
  rendererJsFlags,
  selectRendererMaxOldSpaceMb,
} from '../src/renderer-memory-policy.mjs'

const GiB = 1024 ** 3
const MIB = 1024 * 1024

test('unset and auto keep the launch byte-identical outside Windows', () => {
  assert.equal(parseRendererMaxOldSpaceMb(undefined), undefined)
  assert.equal(parseRendererMaxOldSpaceMb('auto'), undefined)
  assert.equal(selectRendererMaxOldSpaceMb(undefined, { platform: 'darwin', total: 32 * GiB, available: 16 * GiB }), undefined)
  assert.deepEqual(rendererJsFlags(undefined), [])
})

test('an explicit ceiling applies on every platform', () => {
  assert.equal(selectRendererMaxOldSpaceMb('2048', { platform: 'darwin' }), 2048)
  assert.equal(selectRendererMaxOldSpaceMb('512', { platform: 'linux' }), 512)
  assert.deepEqual(rendererJsFlags(2048), ['--max-old-space-size=2048'])
})

test('invalid ceilings fail closed instead of selecting a fallback', () => {
  for (const value of ['', '0', '511', String(MAX_RENDERER_MAX_OLD_SPACE_MB + 1), '2048.5', ' 2048', '0x800', 2048]) {
    assert.throws(() => parseRendererMaxOldSpaceMb(value), TypeError, String(value))
  }
})

test('Windows derives a bounded default from the trusted startup sample', () => {
  assert.equal(defaultRendererMaxOldSpaceMb({ platform: 'darwin', total: 32 * GiB, available: 16 * GiB }), undefined)
  assert.equal(defaultRendererMaxOldSpaceMb({ platform: 'win32', total: 32 * GiB, available: 16 * GiB }), 4096)
  assert.equal(defaultRendererMaxOldSpaceMb({ platform: 'win32', total: 8 * GiB, available: 6 * GiB }), 2048)
  assert.equal(defaultRendererMaxOldSpaceMb({ platform: 'win32', total: 2 * GiB, available: 512 * MIB }), 1024)
  assert.equal(defaultRendererMaxOldSpaceMb({ platform: 'win32' }), undefined)
  assert.equal(selectRendererMaxOldSpaceMb('auto', { platform: 'win32', total: 32 * GiB, available: 16 * GiB }), 4096)
  assert.ok(MIN_RENDERER_MAX_OLD_SPACE_MB <= 1024)
})

test('main applies the host-owned flag before any window is created', () => {
  const main = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/main.mjs'), 'utf8')
  assert.match(main, /selectRendererMaxOldSpaceMb\(process\.env\.CORE_RENDERER_MAX_OLD_SPACE_MB/)
  assert.match(main, /app\.commandLine\.appendSwitch\('js-flags'/)
  assert.match(main, /details\?\.reason === 'oom'/)
  assert.ok(main.indexOf("appendSwitch('js-flags'") < main.indexOf('function createWindow'))
})
