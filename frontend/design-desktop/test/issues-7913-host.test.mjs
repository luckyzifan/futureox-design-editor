import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { createHostMessageBox } from '../src/dialog-box.mjs'
import { createGpuCrashTracker } from '../src/gpu-crash-policy.mjs'
import { createOpenFileDialogHandler } from '../src/open-file-dialog.mjs'
import { selectRendererMaxOldSpaceMb } from '../src/renderer-memory-policy.mjs'
import { selectHostResourceLimits } from '../src/resource-budget.mjs'
import { sketchManifestAccelerator } from '../src/shortcut-platform.mjs'

const paths = ['a', 'b', 'c'].map(name => path.resolve(name + '.png'))
function openBatch(last) {
  const recent = [], released = []
  const selected = index => ({ status: 'ok', kind: 'import', handle: String(index), resolvedPath: paths[index] + '.resolved' })
  const open = createOpenFileDialogHandler({
    fileDialog: { showOpenDialog: async () => ({ filePaths: paths }) },
    getWindow: () => ({}), getLocale: () => 'en', desktopText: { en: {} }, openFileFilters: () => [],
    noteRecent: file => recent.push(file),
    releaseGrant: async handle => released.push(handle),
    readNativeImport: async file => {
      assert.deepEqual(recent, [])
      if (file === paths[2] && last) return last()
      return selected(paths.indexOf(file))
    },
  })
  return { open, recent, released }
}
test('multi-open commits recents only after all reads and never sends resolved paths', async () => {
  const { open, recent, released } = openBatch()
  const result = await open()
  assert.equal(result.files.length, 3)
  assert.ok(result.files.every(file => !('resolvedPath' in file)))
  assert.deepEqual(recent, paths.map(file => file + '.resolved'))
  assert.deepEqual(released, [])
})
test('multi-open releases every staged grant on thrown and returned failures', async () => {
  for (const throws of [true, false]) {
    const { open, recent, released } = openBatch(() => {
      if (throws) throw new Error('rejected')
      return { status: 'cancelled' }
    })
    if (throws) await assert.rejects(open(), /rejected/)
    else assert.deepEqual(await open(), { status: 'cancelled' })
    assert.deepEqual(released, ['0', '1'])
    assert.deepEqual(recent, [])
  }
})
test('Sketch menu shortcuts distinguish Command and Control only on macOS', () => {
  for (const platform of ['win32', 'linux', 'windows']) assert.equal(sketchManifestAccelerator(platform, 'cmd ctrl r'), undefined)
  assert.equal(sketchManifestAccelerator('darwin', 'cmd ctrl r'), 'CmdOrCtrl+Control+R')
  for (const direction of ['Up', 'Down', 'Left', 'Right']) {
    for (const prefix of ['', 'Arrow']) assert.equal(sketchManifestAccelerator('mac', 'cmd ' + prefix + direction), 'CmdOrCtrl+' + direction)
  }
})
test('GPU crash snapshots expire events without releasing the disable latch', () => {
  for (const invalid of [0, Infinity, -1, 0.5, null]) {
    assert.throws(() => createGpuCrashTracker({ threshold: invalid }), TypeError)
    assert.throws(() => createGpuCrashTracker({ windowMs: invalid }), TypeError)
  }
  let now = 0
  const tracker = createGpuCrashTracker({ threshold: 2, windowMs: 20, now: () => now })
  tracker.record('crashed')
  tracker.record('oom')
  now = 21
  assert.deepEqual(tracker.snapshot(), { crashCount: 0, gpuDisabled: true })
})
test('an explicit renderer heap ceiling is bound by every known host limit', () => {
  const GiB = 1024 ** 3
  for (const key of ['total', 'constrained', 'available']) {
    assert.throws(() => selectRendererMaxOldSpaceMb('8192', { platform: 'linux', total: 64 * GiB, [key]: GiB }), TypeError)
    assert.equal(selectRendererMaxOldSpaceMb('512', { platform: 'linux', [key]: GiB }), 512)
  }
})
test('history and motion audio respect even a completely full volume', () => {
  for (const diskAvailableBytes of [0, 10, 65536]) {
    const limits = selectHostResourceLimits({ memoryBytes: 512 * 1024 ** 2, diskAvailableBytes, diskTotalBytes: 1024 ** 3 })
    assert.ok(limits.maxMotionAudioBytes <= diskAvailableBytes)
    assert.ok(limits.maxSketchHistoryBytes <= diskAvailableBytes)
  }
})
test('malformed app dialog responses cancel and synchronous failures return rejected promises', async () => {
  const ask = fn => createHostMessageBox({ appDialog: { ask: fn } })({ cancelId: 1, buttons: ['Yes', 'Cancel'] })
  for (const value of [{}, { response: -1 }, { response: 2 }, { response: '0' }]) assert.deepEqual(await ask(() => value), { response: 1 })
  await assert.rejects(ask(() => { throw new Error('failed') }), /failed/)
})
