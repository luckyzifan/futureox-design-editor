import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { constants } from 'node:fs'
import { copyFile, mkdir, mkdtemp, open, readdir, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { copyFileAtomic } from '../src/atomic-replace.mjs'
import { configureIsolatedSession, publishStagedDownload } from '../src/isolated-session.mjs'
import { desktopText } from '../src/native-locale.mjs'

const coded = (code, message = `injected ${code}`) => Object.assign(new Error(message), { code })

async function waitFor(predicate, timeoutMs = 1000) {
  const deadline = Date.now() + timeoutMs
  while (!(await predicate()) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10))
  assert.ok(await predicate(), 'Timed out waiting for file publication')
}

test('#5980 copyFileAtomic copies into a target-directory temp file, fsyncs, and atomically replaces the target', async () => {
  const scratch = await realpath(await mkdtemp(path.join(os.tmpdir(), 'fx-atomic-copy-5980-')))
  try {
    const sourceDir = path.join(scratch, 'src')
    const targetDir = path.join(scratch, 'dst')
    await mkdir(sourceDir)
    await mkdir(targetDir)
    const source = path.join(sourceDir, 'staged.md')
    const target = path.join(targetDir, 'API.md')
    await writeFile(source, 'NEW_BYTES')
    await writeFile(target, 'OLD_BYTES')
    const events = []
    let tempPath = ''
    await copyFileAtomic(source, target, {
      copy: async (from, to, flags) => {
        events.push('copy')
        tempPath = to
        assert.equal(path.dirname(to), targetDir)
        assert.notEqual(to, target)
        assert.ok(flags & constants.COPYFILE_EXCL)
        await copyFile(from, to, flags)
      },
      openFile: async (file, flags) => {
        events.push('open')
        tempPath = file
        const handle = await open(file, flags)
        return {
          sync: async () => { events.push('sync'); await handle.sync() },
          close: async () => { events.push('close'); await handle.close() },
        }
      },
      rename: async (from, to) => {
        events.push('rename')
        assert.equal(from, tempPath)
        assert.equal(to, target)
        await rename(from, to)
      },
    })
    assert.deepEqual(events, ['copy', 'open', 'sync', 'close', 'rename'])
    assert.equal(await readFile(target, 'utf8'), 'NEW_BYTES')
    assert.deepEqual(await readdir(targetDir), ['API.md'])

    // A failure after copying keeps the previous destination intact and removes
    // the target-directory temp file.
    await writeFile(source, 'THIRD_BYTES')
    await assert.rejects(
      copyFileAtomic(source, target, { rename: async () => { throw new Error('injected rename failure') } }),
      /injected rename failure/,
    )
    assert.equal(await readFile(target, 'utf8'), 'NEW_BYTES')
    assert.deepEqual(await readdir(targetDir), ['API.md'])
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
})

test('#5980 publishStagedDownload uses the atomic copy only for EXDEV', async () => {
  const scratch = await realpath(await mkdtemp(path.join(os.tmpdir(), 'fx-publish-download-5980-')))
  try {
    const source = path.join(scratch, 'staged.md')
    const target = path.join(scratch, 'API.md')
    await writeFile(source, 'CROSS_DEVICE_BYTES')
    await writeFile(target, 'OLD_BYTES')
    let copyCalls = 0
    await publishStagedDownload(source, target, {
      renameFile: async () => { throw coded('EXDEV') },
      copyAtomic: async (from, to) => {
        copyCalls += 1
        await copyFileAtomic(from, to)
      },
    })
    assert.equal(copyCalls, 1)
    assert.equal(await readFile(target, 'utf8'), 'CROSS_DEVICE_BYTES')
    assert.deepEqual((await readdir(scratch)).sort(), ['API.md', 'staged.md'])

    // Non-EXDEV rename failures propagate without copying.
    await assert.rejects(
      publishStagedDownload(source, target, {
        renameFile: async () => { throw coded('EACCES') },
        copyAtomic: async () => { assert.fail('must not copy on non-EXDEV failures') },
      }),
      error => error.code === 'EACCES',
    )
    assert.equal(await readFile(target, 'utf8'), 'CROSS_DEVICE_BYTES')

    const directoryDest = path.join(scratch, 'directory.md')
    await mkdir(directoryDest)
    await assert.rejects(
      publishStagedDownload(source, directoryDest),
      /Refusing symlink or non-regular destination/,
    )
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
})

test('#5980 publishStagedDownload refuses a symlink destination before rename or copy', {
  skip: process.platform === 'win32',
}, async () => {
  const scratch = await realpath(await mkdtemp(path.join(os.tmpdir(), 'fx-publish-symlink-5980-')))
  try {
    const source = path.join(scratch, 'staged.md')
    await writeFile(source, 'CROSS_DEVICE_BYTES')
    const victim = path.join(scratch, 'victim.md')
    await writeFile(victim, 'UNTOUCHED')
    const link = path.join(scratch, 'link.md')
    await symlink(victim, link)
    await assert.rejects(
      publishStagedDownload(source, link, {
        copyAtomic: async () => { assert.fail('must not copy onto a symlink destination') },
      }),
      /Refusing symlink or non-regular destination/,
    )
    assert.equal(await readFile(victim, 'utf8'), 'UNTOUCHED')
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
})

test('#5980 isolated-session cross-page save path refuses a symlink destination and cleans the staged download', {
  skip: process.platform === 'win32',
}, async () => {
  const scratch = await realpath(await mkdtemp(path.join(os.tmpdir(), 'fx-save-dialog-5980-')))
  try {
    const recovery = path.join(scratch, 'recovery')
    await mkdir(recovery, { recursive: true })
    const isolated = Object.assign(new EventEmitter(), {
      setPermissionRequestHandler() {},
      setPermissionCheckHandler() {},
      setDevicePermissionHandler() {},
      webRequest: { onBeforeRequest() {} },
      protocol: { async handle() {} },
    })
    const messages = []
    const fakeWindow = {
      isDestroyed: () => false,
      webContents: {
        mainFrame: { url: 'design-app://app/' },
        isDestroyed: () => false,
        send() {},
      },
    }
    const selections = []
    const fakeDialog = {
      isAppDialogActive: () => true,
      async showSaveDialog() { return selections.shift() || { canceled: true } },
      async showMessageBox() { return { response: 0 } },
    }
    await configureIsolatedSession({
      isolated,
      appUrl: 'design-app://app/',
      csp: '',
      mimeTypes: {},
      rendererRoot: scratch,
      sharedFontsRoot: scratch,
      offlineFontPackRoot: scratch,
      isAppResource: () => false,
      resourcePath: async () => '',
      getWindow: () => fakeWindow,
      getLocale: () => 'zh-CN',
      desktopText,
      dialog: fakeDialog,
      messageBox: async (_window, options) => { messages.push(options.message) },
      recoveryDir: () => recovery,
    })

    const victim = path.join(scratch, 'victim.md')
    await writeFile(victim, 'UNTOUCHED')
    const link = path.join(scratch, 'API.md')
    await symlink(victim, link)
    let stagedPath = null
    const item = Object.assign(new EventEmitter(), {
      getFilename: () => 'API.md',
      getInitiatorOrigin: () => 'design-app://app',
      getURL: () => 'blob:design-app://app/33333333-3333-4333-8333-333333333333',
      getMimeType: () => 'text/markdown',
      getTotalBytes: () => 8,
      getReceivedBytes: () => 8,
      setSaveDialogOptions() {},
      setSavePath(value) { stagedPath = value },
      cancel() {},
    })
    isolated.emit('will-download', { preventDefault() { assert.fail('valid Markdown export was blocked') } }, item, fakeWindow.webContents)
    assert.ok(stagedPath && stagedPath.startsWith(path.join(recovery, 'pending-downloads')))
    await writeFile(stagedPath, '# Spec\n')
    selections.push({ canceled: false, filePath: link })
    item.emit('done', {}, 'completed')
    await waitFor(() => messages.length === 1)
    assert.equal(messages[0], desktopText['zh-CN'].exportInterrupted)
    assert.equal(await readFile(victim, 'utf8'), 'UNTOUCHED')
    await waitFor(async () => {
      try { await readFile(stagedPath); return false } catch { return true }
    })
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
})
