import assert from 'node:assert/strict'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createDesktopPluginHost } from '../src/ipc-plugin-handlers.mjs'

function hostAt(root, shell) {
  const handlers = new Map()
  const host = createDesktopPluginHost({
    app: { getPath: () => root },
    BrowserWindow: class {},
    dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
    ipcMain: { on() {}, handle() {} },
    session: {},
    here: root,
    register: (name, fn) => handlers.set(name, fn),
    sqliteCodec: null,
    getBackend: () => ({ request: async () => [] }),
    getWindow: () => ({ isDestroyed: () => true, webContents: { send() {} } }),
    getProfileRoot: () => root,
    getInterfaceLocale: () => 'en',
    isRendererReady: () => false,
    isClosingOrQuitting: () => false,
    isQuitRequested: () => false,
    rebuildApplicationMenu: () => {},
    sendCommand: () => {},
    shell,
  })
  return { host, handlers }
}

test('#4754 plugins-show-folder creates and opens the profile plugins directory without returning paths', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-plugin-folder-4754-'))
  const opened = []
  const { host, handlers } = hostAt(root, { openPath: async target => { opened.push(target); return '' } })
  try {
    const handler = handlers.get('plugins-show-folder')
    assert.equal(typeof handler, 'function')
    const result = await handler(undefined)
    assert.deepEqual(result, { status: 'ok' })
    assert.deepEqual(opened, [path.join(root, 'plugins')])
    assert.equal((await stat(path.join(root, 'plugins'))).isDirectory(), true)

    const fallbackRoot = await mkdtemp(path.join(tmpdir(), 'futureox-plugin-folder-fallback-4754-'))
    const shown = []
    const fallback = hostAt(fallbackRoot, { showItemInFolder: target => shown.push(target) })
    try {
      assert.deepEqual(await fallback.handlers.get('plugins-show-folder')(undefined), { status: 'ok' })
      assert.deepEqual(shown, [path.join(fallbackRoot, 'plugins')])
    } finally {
      fallback.host.onWindowClosed(); await fallback.host.closeWatcher()
      await rm(fallbackRoot, { recursive: true, force: true })
    }
  } finally {
    host.onWindowClosed(); await host.closeWatcher()
    await rm(root, { recursive: true, force: true })
  }
})
