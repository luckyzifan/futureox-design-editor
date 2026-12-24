import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { writeFile } from 'node:fs/promises'
import { runHostPrint } from '../src/window-integration.mjs'
import { desktopText } from '../src/native-locale.mjs'

// #5828 path A: the PDF overwrite confirmation inside runHostPrint must go
// through the app-owned host message box, never Electron's native
// dialog.showMessageBox (#5436/#5450 migrated every other call site; this
// one still fell through the fileDialog proxy to the OS dialog).

function printStubWindow() {
  class StubWindow extends EventEmitter {
    constructor() {
      super()
      this.destroyed = false
      this.webContents = Object.assign(new EventEmitter(), {
        setWindowOpenHandler() {},
        printToPDF: async () => Buffer.from('%PDF-1.4\n%%EOF\n'),
      })
    }
    isDestroyed() { return this.destroyed }
    async loadURL() {}
    destroy() { this.destroyed = true }
  }
  return {
    parentWindow: {
      isDestroyed: () => false,
      setProgressBar() {},
      webContents: new StubWindow().webContents,
    },
    BrowserWindow: StubWindow,
  }
}

async function pdfConflictFixture() {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'forma-5828-print-')))
  // The save dialog returns a name without .pdf whose appended target already
  // exists, which is exactly the path that used to raise the native dialog.
  // The pre-existing bytes differ from the stub PDF so replacement is observable.
  const target = path.join(root, 'test.pdf')
  await writeFile(target, Buffer.from('previous-file-content'))
  return {
    root,
    target,
    dialog: {
      showSaveDialog: async () => ({ canceled: false, filePath: path.join(root, 'test') }),
    },
  }
}

const run = overrides => runHostPrint({
  session: { partition: 'isolated' },
  text: desktopText.en,
  value: { mode: 'pdf', html: '<!doctype html><html><body><p>Sheet</p></body></html>' },
  writeFile,
  ...overrides,
})

test('#5828 print PDF overwrite confirmation uses the host message box, not the native dialog', async () => {
  const { parentWindow, BrowserWindow } = printStubWindow()
  const { root, target, dialog } = await pdfConflictFixture()
  try {
    const nativePrompts = []
    const hostPrompts = []
    let hostResponse = 0
    const messageBox = {
      showMessageBox: async (_window, prompt) => {
        hostPrompts.push(prompt)
        return { response: hostResponse }
      },
    }
    // A native dialog stub must stay untouched: its use is the regression.
    const dialogWithNative = {
      ...dialog,
      showMessageBox: async (_window, prompt) => {
        nativePrompts.push(prompt)
        return { response: 1 }
      },
    }
    const declined = await run({ BrowserWindow, dialog: dialogWithNative, messageBox, parentWindow })
    assert.deepEqual(declined, { status: 'cancelled' })
    assert.equal(hostPrompts.length, 1, 'the host message box must ask before replacing')
    assert.equal(nativePrompts.length, 0, 'the OS-native dialog must never be used')
    assert.equal(hostPrompts[0].buttons.length, 2)
    const before = await readFile(target)

    hostResponse = 1
    const replaced = await run({ BrowserWindow, dialog: dialogWithNative, messageBox, parentWindow })
    assert.deepEqual(replaced, { status: 'ok', displayName: 'test.pdf' })
    assert.equal(hostPrompts.length, 2)
    assert.equal(nativePrompts.length, 0)
    assert.notDeepEqual(await readFile(target), before)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('#5828 print PDF overwrite confirmation fails closed when no host message box is wired', async () => {
  const { parentWindow, BrowserWindow } = printStubWindow()
  const { root, target } = await pdfConflictFixture()
  try {
    const nativePrompts = []
    const dialog = {
      showSaveDialog: async () => ({ canceled: false, filePath: path.join(root, 'test') }),
      // Even when a caller injects a native-looking dialog, without the host
      // message box the conflict must surface as a structured error instead
      // of silently falling back to the OS dialog.
      showMessageBox: async (_window, prompt) => {
        nativePrompts.push(prompt)
        return { response: 1 }
      },
    }
    const refused = await run({ BrowserWindow, dialog, parentWindow })
    assert.equal(refused.status, 'error')
    assert.equal(refused.code, 'PRINT_PDF_EXTENSION')
    assert.equal(nativePrompts.length, 0, 'no dialog may pop when the host message box is missing')
    await readFile(target)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('#5828 print sources never reach the OS-native showMessageBox and main wires the host box', async () => {
  const { readFile: read } = await import('node:fs/promises')
  const integration = await read(new URL('../src/window-integration.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(integration, /dialog\.showMessageBox(?:Sync)?\b/,
    'runHostPrint must confirm overwrites through the host message box, not the native dialog')
  const main = await read(new URL('../src/main.mjs', import.meta.url), 'utf8')
  assert.match(main, /register\('print-document', async value => runHostPrint\(\{[\s\S]*?messageBox: hostMessageBox/,
    "the 'print-document' handler must pass the app-owned hostMessageBox")
})
