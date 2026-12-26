import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, realpath, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { desktopText } from '../src/native-locale.mjs'
import { registerExports } from '../src/register-exports.mjs'

const MP4_BYTES = Buffer.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
  0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
  0x69, 0x73, 0x6f, 0x6d, 0x69, 0x73, 0x6f, 0x32,
  0x00, 0x00, 0x00, 0x08, 0x6d, 0x6f, 0x6f, 0x76,
])
const WEBM_BYTES = Buffer.from([
  0x1a, 0x45, 0xdf, 0xa3, 0x9f,
  0x42, 0x86, 0x81, 0x01,
  0x42, 0xf7, 0x81, 0x01,
  0x42, 0xf2, 0x81, 0x04,
  0x42, 0xf3, 0x81, 0x08,
  0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d,
  0x42, 0x87, 0x81, 0x02,
  0x42, 0x85, 0x81, 0x02,
  0x18, 0x53, 0x80, 0x67, 0xff, 0x15, 0x49, 0xa9, 0x66, 0x80, // streaming Segment with Info
])

function createExportHost(dialogImpl, locale = 'zh-CN') {
  const handlers = new Map()
  registerExports({
    register: (name, handler) => { handlers.set(name, handler) },
    fileDialog: { showSaveDialog: dialogImpl, showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
    cancelled: () => ({ status: 'cancelled', saved: false, cancelled: true }),
    app: { getPath: () => os.tmpdir() },
    dialog: {},
    messageBox: async () => ({ response: 0 }),
    nativeImage: { createFromBuffer: () => ({ isEmpty: () => true }) },
    shell: { showItemInFolder: () => {} },
    currentWindow: () => ({ isDestroyed: () => false }),
    currentLocale: () => locale,
  })
  return handlers.get('save-export-file')
}

test('#5941 save-export-file writes MP4/WebM through the same atomic single-export path as ExportPanel', async () => {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'futureox-export-video-host-')))
  try {
    const dialogCalls = []
    const selections = [
      { canceled: false, filePath: path.join(dir, 'clip-once.mp4') },
      { canceled: false, filePath: path.join(dir, 'clip-once.webm') },
    ]
    const saveExportFile = createExportHost(async (_window, options) => {
      dialogCalls.push(options)
      return selections.shift()
    })

    const savedMp4 = await saveExportFile({
      defaultName: 'clip-once.mp4',
      bytes: MP4_BYTES,
      filters: [{ name: 'MP4 视频', extensions: ['mp4'] }],
    })
    assert.equal(savedMp4.status, 'ok')
    assert.equal(savedMp4.saved, true)
    assert.equal(savedMp4.displayName, 'clip-once.mp4')
    assert.equal(typeof savedMp4.revealToken, 'string')
    assert.equal('path' in savedMp4, false)
    assert.deepEqual(await readFile(path.join(dir, 'clip-once.mp4')), MP4_BYTES)
    assert.equal(dialogCalls[0].defaultPath, 'clip-once.mp4')
    assert.deepEqual(dialogCalls[0].filters, [{ name: 'MP4 视频', extensions: ['mp4'] }])

    const savedWebm = await saveExportFile({
      defaultName: 'clip-once.webm',
      bytes: WEBM_BYTES,
      filters: [{ name: 'WebM 视频', extensions: ['webm'] }],
    })
    assert.equal(savedWebm.status, 'ok')
    assert.equal(savedWebm.saved, true)
    assert.equal(savedWebm.displayName, 'clip-once.webm')
    assert.deepEqual(await readFile(path.join(dir, 'clip-once.webm')), WEBM_BYTES)
    assert.equal(dialogCalls[1].defaultPath, 'clip-once.webm')
    assert.deepEqual(dialogCalls[1].filters, [{ name: 'WebM 视频', extensions: ['webm'] }])
    assert.deepEqual((await readdir(dir)).sort(), ['clip-once.mp4', 'clip-once.webm'])

    const rejected = await saveExportFile({
      defaultName: 'renamed.mp4',
      bytes: WEBM_BYTES,
      filters: [{ name: 'MP4 视频', extensions: ['mp4'] }],
    })
    assert.equal(rejected.status, 'error')
    assert.equal(rejected.code, 'EXPORT_SAVE_REJECTED')
    assert.equal(rejected.message, desktopText['zh-CN'].exportSaveRejected)
    assert.equal(dialogCalls.length, 2)
    assert.deepEqual((await readdir(dir)).sort(), ['clip-once.mp4', 'clip-once.webm'])

    const truncated = await saveExportFile({
      defaultName: 'truncated.webm',
      bytes: WEBM_BYTES.subarray(0, 4),
      filters: [{ name: 'WebM 视频', extensions: ['webm'] }],
    })
    assert.equal(truncated.status, 'error')
    assert.equal(truncated.code, 'EXPORT_SAVE_REJECTED')
    assert.equal(dialogCalls.length, 2)
    assert.deepEqual((await readdir(dir)).sort(), ['clip-once.mp4', 'clip-once.webm'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('unrecognized locale keys use English export labels', async () => {
  for (const locale of ['fr-FR', 'constructor']) {
    const save = createExportHost(async (_, options) => {
      assert.equal(options.title, desktopText.en.exportDesign)
      return { canceled: true }
    }, locale)
    assert.equal((await save({ defaultName: 'clip.mp4', bytes: MP4_BYTES })).status, 'cancelled')
  }
})
