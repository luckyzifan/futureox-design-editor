// Focused host contract for #6042 Data "Show in Finder": picked files carry an
// opaque per-pick reveal token, never a renderer-supplied filesystem path.
import assert from 'node:assert/strict'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { registerHostFilePicker } from '../src/host-file-picker.mjs'

test('#6042 picked files expose an opaque reveal token and reveal the host-verified source', async () => {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'forma-picked-reveal-')))
  try {
    const file = path.join(dir, 'people.txt')
    await writeFile(file, 'Ada\nGrace')
    const handlers = new Map()
    const revealed = []
    registerHostFilePicker({
      register: (name, handler) => handlers.set(name, handler),
      fileDialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [file] }) },
      getWindow: () => ({}),
      getLocale: () => 'zh-CN',
      getText: () => ({
        allFilesFilter: '所有文件', chooseFolderTitle: '选择文件夹', chooseFilesTitle: '选择文件', chooseFileTitle: '选择文件',
        chooseFolderAction: '打开', chooseFilesAction: '打开', chooseFileAction: '打开',
      }),
      record: () => ({}),
      cancelled: () => ({ status: 'cancelled' }),
      admitPickedFilePath: async raw => realpath(raw),
      shell: { showItemInFolder: target => revealed.push(target) },
    })
    const picked = await handlers.get('pick-files')({})
    assert.equal(picked.status, 'ok')
    assert.equal(picked.files.length, 1)
    assert.equal(picked.files[0].displayName, 'people.txt')
    assert.equal('sourcePath' in picked.files[0], false)
    assert.match(picked.files[0].revealToken, /^[0-9a-f-]{36}$/)
    assert.deepEqual(await handlers.get('picked-file-reveal')({ token: picked.files[0].revealToken }), { status: 'ok' })
    assert.deepEqual(revealed, [file])

    await assert.rejects(() => handlers.get('picked-file-reveal')({ token: '../etc/passwd' }), /Invalid reveal token/)
    await assert.rejects(() => handlers.get('picked-file-reveal')({ token: picked.files[0].revealToken, path: file }), /Invalid reveal token/)
    const unknown = await handlers.get('picked-file-reveal')({ token: '00000000-0000-4000-8000-000000000000' })
    assert.equal(unknown.status, 'error')
    assert.equal(unknown.code, 'REVEAL_UNAVAILABLE')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
