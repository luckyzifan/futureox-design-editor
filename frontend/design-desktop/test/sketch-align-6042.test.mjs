import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createDesktopPluginHost } from '../src/ipc-plugin-handlers.mjs'
import { safeModeRequested } from '../src/safe-mode.mjs'

test('#6042 Safe Mode is host-owned and only enables on explicit launch signals', () => {
  assert.equal(safeModeRequested({ argv: ['electron', '--safe-mode'], env: {}, platform: 'linux' }), true)
  assert.equal(safeModeRequested({ argv: [], env: { FUTUREOX_SAFE_MODE: '1' }, platform: 'win32' }), true)
  assert.equal(safeModeRequested({ argv: [], env: {}, platform: 'darwin', shiftHeld: true }), true)
  assert.equal(safeModeRequested({ argv: [], env: {}, platform: 'darwin', shiftHeld: false, probeShift: () => true }), false)
  assert.equal(safeModeRequested({ argv: [], env: {}, platform: 'darwin', probeShift: () => true }), true)
  assert.equal(safeModeRequested({ argv: [], env: {}, platform: 'darwin', probeShift: () => false }), false)
  assert.equal(safeModeRequested({ argv: [], env: {}, platform: 'linux', probeShift: () => true }), false)
  assert.equal(safeModeRequested({ argv: [], env: {}, platform: 'darwin', probeShift: () => { throw new Error('probe failed') } }), false)
  assert.equal(safeModeRequested({ argv: [], env: {}, platform: 'darwin' }), false)
})

test('#6042 Safe Mode blocks local plugin discovery/launch while normal hosts can reveal a grant', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-safe-mode-6042-'))
  const pluginRoot = path.join(root, 'plugins', 'Local')
  await mkdir(pluginRoot, { recursive: true })
  await writeFile(path.join(pluginRoot, 'manifest.json'), JSON.stringify({ name: 'Local', id: 'local.6042', api: '1.0.0', main: 'code.js', editorType: ['figma'] }))
  await writeFile(path.join(pluginRoot, 'code.js'), 'figma.closePlugin()')
  const makeHost = (safeMode, revealed) => {
    const handlers = new Map()
    const messages = []
    const win = { isDestroyed: () => false, webContents: { send: (...args) => messages.push(args) } }
    const host = createDesktopPluginHost({
      app: { getPath: () => root }, BrowserWindow: class {},
      dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
      ipcMain: { on() {}, handle() {} }, session: {}, here: root,
      register: (name, fn) => handlers.set(name, fn), sqliteCodec: null,
      getBackend: () => ({ request: async () => null }), getWindow: () => win,
      getProfileRoot: () => root, getInterfaceLocale: () => 'en', isRendererReady: () => true,
      isClosingOrQuitting: () => false, isQuitRequested: () => false,
      shell: { showItemInFolder: target => revealed.push(target), openPath: async () => '' },
      rebuildApplicationMenu() {}, sendCommand: command => messages.push(['command', command]), safeMode,
    })
    return { host, handlers, messages, close: () => { host.closeWatcher(); host.onWindowClosed() } }
  }

  const safe = makeHost(true, [])
  try {
    assert.deepEqual(await safe.handlers.get('plugins-list')(undefined), { status: 'ok', plugins: [], safeMode: true })
    assert.deepEqual(safe.host.getLocalPlugins(), [])
    assert.equal(safe.host.safeMode, true)
    await assert.rejects(safe.handlers.get('plugins-reveal')({ grant: '00000000-0000-4000-8000-000000000001' }), { code: 'PLUGIN_SAFE_MODE' })
    await assert.rejects(safe.handlers.get('plugins-read')({ grant: '00000000-0000-4000-8000-000000000001', paths: ['code.js'] }), { code: 'PLUGIN_GRANT' })
  } finally { safe.close() }

  const revealed = []
  const normal = makeHost(false, revealed)
  try {
    const listed = await normal.handlers.get('plugins-list')(undefined)
    assert.equal(listed.status, 'ok')
    assert.equal(listed.safeMode, undefined)
    assert.equal(listed.plugins.length, 1)
    const grant = listed.plugins[0].grant
    assert.equal((await normal.handlers.get('plugins-reveal')({ grant })).status, 'ok')
    assert.equal(revealed.length, 1)
    assert.equal(await realpath(revealed[0]), await realpath(pluginRoot))
    await assert.rejects(normal.handlers.get('plugins-reveal')({ grant: 'not-a-grant' }), { code: 'PLUGIN_REVEAL_INVALID' })
    await assert.rejects(normal.handlers.get('plugins-reveal')({ grant: '00000000-0000-4000-8000-000000000001' }))
  } finally { normal.close(); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 25 }) }
})
