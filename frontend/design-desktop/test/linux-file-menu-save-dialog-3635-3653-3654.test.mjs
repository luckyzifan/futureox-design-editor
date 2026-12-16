import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { configureIsolatedSession } from '../src/isolated-session.mjs'
import { desktopText } from '../src/native-locale.mjs'

async function waitFor(predicate, timeoutMs = 500) {
  const deadline = Date.now() + timeoutMs
  while (!(await predicate()) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10))
  assert.ok(await predicate(), 'Timed out waiting for isolated-session save completion')
}

test('#3653/#3654 Linux File menu .fig/.sketch Blob exports open the app save dialog and write the generated file', async () => {
  const scratch = await realpath(await mkdtemp(path.join(os.tmpdir(), 'fx-linux-file-menu-save-')))
  try {
    const recovery = path.join(scratch, 'recovery')
    const outputDir = path.join(scratch, 'out')
    await mkdir(recovery, { recursive: true })
    await mkdir(outputDir, { recursive: true })
    const isolated = Object.assign(new EventEmitter(), {
      setPermissionRequestHandler() {},
      setPermissionCheckHandler() {},
      setDevicePermissionHandler() {},
      webRequest: { onBeforeRequest() {} },
      protocol: { async handle() {} },
    })
    const sent = []
    const fakeWindow = {
      isDestroyed: () => false,
      webContents: {
        mainFrame: { url: 'design-app://app/' },
        isDestroyed: () => false,
        send(channel, payload) { sent.push([channel, payload]) },
      },
    }
    const saveCalls = []
    const selections = []
    const fakeDialog = {
      isAppDialogActive: () => true,
      async showSaveDialog(_win, options) {
        saveCalls.push(options)
        return selections.shift() || { canceled: true }
      },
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
      recoveryDir: () => recovery,
    })

    const runDownload = async ({ filename, bytes, selection }) => {
      let stagedPath = null
      let saveOptions = null
      const item = Object.assign(new EventEmitter(), {
        getFilename: () => filename,
        getInitiatorOrigin: () => 'design-app://app',
        getURL: () => 'blob:design-app://app/22222222-2222-4222-8222-222222222222',
        getTotalBytes: () => bytes.length,
        getReceivedBytes: () => bytes.length,
        setSaveDialogOptions(options) { saveOptions = options },
        setSavePath(value) { stagedPath = value },
        cancel() {},
      })
      isolated.emit('will-download', { preventDefault() { assert.fail('Valid blob export was blocked') } }, item, fakeWindow.webContents)
      assert.ok(stagedPath && stagedPath.startsWith(path.join(recovery, 'pending-downloads')))
      await writeFile(stagedPath, bytes)
      const before = saveCalls.length
      selections.push(selection)
      item.emit('done', {}, 'completed')
      await waitFor(() => saveCalls.length === before + 1)
      return { stagedPath, saveOptions }
    }

    const targetDir = path.join(outputDir, 'nested')
    await mkdir(targetDir, { recursive: true })
    for (const [filename, bytes, targetName, ext] of [
      ['117.fig', 'FIG_GENERATED_BYTES', '117-export.fig', 'fig'],
      ['117.sketch', 'SKETCH_GENERATED_BYTES', '117-export.sketch', 'sketch'],
    ]) {
      const target = path.join(targetDir, targetName)
      sent.length = 0
      const { stagedPath, saveOptions } = await runDownload({
        filename,
        bytes,
        selection: { canceled: false, filePath: target },
      })
      assert.equal(saveOptions.title, desktopText['zh-CN'].exportDesign)
      assert.equal(saveOptions.defaultPath, filename)
      assert.deepEqual(saveOptions.filters, [{
        name: desktopText['zh-CN'].exportFileFilter,
        extensions: [ext],
      }])
      assert.equal(saveCalls.at(-1).defaultPath, filename)
      await waitFor(async () => {
        try { return (await readFile(target, 'utf8')) === bytes } catch { return false }
      })
      await waitFor(async () => {
        try { await readFile(stagedPath); return false } catch { return true }
      })
      if (ext === 'sketch') {
        await waitFor(() => sent.length === 1)
        assert.deepEqual(sent, [[
          'design-desktop:sketch-download',
          { url: 'blob:design-app://app/22222222-2222-4222-8222-222222222222', completed: true },
        ]])
      }
    }

    // Negative control: cancelling the host save dialog leaves no output file
    // and removes the staged Blob download.
    const cancelledTarget = path.join(targetDir, 'cancelled.fig')
    sent.length = 0
    const cancelled = await runDownload({
      filename: 'cancelled.fig',
      bytes: 'CANCELLED_FIG_BYTES',
      selection: { canceled: true },
    })
    assert.equal(cancelled.saveOptions.defaultPath, 'cancelled.fig')
    await waitFor(async () => {
      try { await readFile(cancelled.stagedPath); return false } catch { return true }
    })
    await assert.rejects(() => readFile(cancelledTarget))
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
})
