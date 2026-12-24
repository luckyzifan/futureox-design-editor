import assert from 'node:assert/strict'
import test from 'node:test'
import { createDesktopPluginHost } from '../src/ipc-plugin-handlers.mjs'
import { desktopText } from '../src/native-locale.mjs'

function createPluginDialogHost({ locale, mode, includeMode = true }) {
  const handlers = new Map()
  const calls = []
  const current = { locale, mode }
  const host = createDesktopPluginHost({
    app: { getPath: () => '/tmp/futureox-plugin-dialog-test' },
    BrowserWindow: class {},
    dialog: {
      async showOpenDialog(options) {
        calls.push(options)
        return { canceled: true, filePaths: [] }
      },
    },
    ipcMain: { on() {}, handle() {} },
    session: {},
    here: '/tmp',
    register: (name, fn) => handlers.set(name, fn),
    sqliteCodec: null,
    getBackend: () => ({ request: async () => [] }),
    getWindow: () => ({ isDestroyed: () => true, webContents: { send() {} } }),
    getProfileRoot: () => '/tmp/futureox-plugin-dialog-test',
    getInterfaceLocale: () => current.locale,
    ...(includeMode ? { getInterfaceMode: () => current.mode } : {}),
    isRendererReady: () => false,
    isClosingOrQuitting: () => false,
    isQuitRequested: () => false,
    rebuildApplicationMenu: () => {},
    sendCommand: () => {},
  })
  return { host, handlers, calls, current }
}

const EXPECTED = {
  'zh-CN': {
    figma: {
      folderTitle: '打开 Figma / 原生插件文件夹',
      archiveTitle: '加载 Figma / 原生插件压缩包',
      filter: '插件文件',
    },
    sketch: {
      folderTitle: '打开 Sketch / 原生插件文件夹',
      archiveTitle: '加载 Sketch / 原生插件压缩包',
      filter: '插件文件',
    },
  },
  en: {
    figma: {
      folderTitle: 'Open Figma / native plugin folder',
      archiveTitle: 'Load Figma / native plugin archive',
      filter: 'Plugins',
    },
    sketch: {
      folderTitle: 'Open Sketch / native plugin folder',
      archiveTitle: 'Load Sketch / native plugin archive',
      filter: 'Plugins',
    },
  },
}

test('#3953: plugin folder and archive dialogs use distinct localized titles, layout-aware Sketch wording, and localized filter names', async () => {
  const { host, handlers, calls, current } = createPluginDialogHost({ locale: 'zh-CN', mode: 'figma' })
  try {
    for (const locale of ['zh-CN', 'en']) {
      for (const mode of ['figma', 'sketch']) {
        current.locale = locale
        current.mode = mode
        const expected = EXPECTED[locale][mode]
        calls.length = 0

        const folderResult = await handlers.get('plugins-pick')()
        assert.deepEqual(folderResult, { status: 'cancelled' })
        assert.equal(calls.length, 1)
        assert.equal(calls[0].title, expected.folderTitle)
        assert.deepEqual(calls[0].properties, ['openDirectory'])

        const archiveResult = await handlers.get('plugins-pick-archive')()
        assert.deepEqual(archiveResult, { status: 'cancelled' })
        assert.equal(calls.length, 2)
        assert.equal(calls[1].title, expected.archiveTitle)
        assert.deepEqual(calls[1].properties, ['openFile'])
        assert.deepEqual(calls[1].filters, [{
          name: expected.filter,
          extensions: ['zip', 'figma', 'sketchplugin', 'nativeplugin'],
        }])
      }
    }

    // Chinese UI must not show the English filter name; archive titles must not
    // call it a folder; Sketch titles must not mention Figma.
    assert.doesNotMatch(EXPECTED['zh-CN'].figma.filter, /Plugins/i)
    assert.doesNotMatch(EXPECTED['zh-CN'].sketch.archiveTitle, /文件夹/)
    assert.doesNotMatch(EXPECTED['zh-CN'].sketch.folderTitle, /Figma/i)
    assert.doesNotMatch(EXPECTED['zh-CN'].sketch.archiveTitle, /Figma/i)
    assert.doesNotMatch(EXPECTED.en.figma.archiveTitle, /folder/i)
    assert.doesNotMatch(EXPECTED.en.sketch.archiveTitle, /figma/i)
    assert.doesNotMatch(EXPECTED.en.sketch.folderTitle, /figma/i)
  } finally {
    host.onWindowClosed()
    await host.closeWatcher()
  }
})

test('#3953: plugin dialog callbacks remain backward-compatible when no layout callback is provided and keep the legacy openPlugin key', async () => {
  for (const catalog of Object.values(desktopText)) {
    assert.equal(typeof catalog.openPlugin, 'string')
    assert.ok(catalog.openPlugin.length > 0)
    for (const key of ['openPluginFolderFigma', 'openPluginFolderSketch', 'openPluginArchiveFigma', 'openPluginArchiveSketch', 'pluginArchiveFilter']) {
      assert.equal(typeof catalog[key], 'string')
      assert.ok(catalog[key].length > 0)
    }
  }
  const { host, handlers, calls } = createPluginDialogHost({ locale: 'en', mode: 'sketch', includeMode: false })
  try {
    await handlers.get('plugins-pick')()
    await handlers.get('plugins-pick-archive')()
    assert.equal(calls[0].title, EXPECTED.en.figma.folderTitle)
    assert.equal(calls[1].title, EXPECTED.en.figma.archiveTitle)
    assert.equal(calls[1].filters[0].name, EXPECTED.en.figma.filter)
  } finally {
    host.onWindowClosed()
    await host.closeWatcher()
  }
})
