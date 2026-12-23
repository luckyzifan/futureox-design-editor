import { describe, expect, it, vi } from 'vitest'
import { Editor } from '../../engine'
import { blank, node } from '../../model'
import { installDom } from '../../test-dom'
import { openPlugin } from './index'
import { buildSketchPluginBundle } from './sketch-plugin'

const encoder = new TextEncoder()

const PANEL_HELPER = `
const EventEmitter = require('events')
function __testDelegateClass(selectors) {
  const unique = 'TestSketchDelegate_' + String(NSUUID.UUID().UUIDString())
  const desc = MOClassDescription.allocateDescriptionForClassWithName_superclass_(unique, NSObject)
  Object.keys(selectors).forEach(function (selector) {
    desc.addInstanceMethodWithSelector_function(NSSelectorFromString(selector), selectors[selector])
  })
  desc.registerClass()
  return NSClassFromString(unique)
}
function createTestBrowserWindow(options) {
  options = options || {}
  const identifier = options.identifier || String(NSUUID.UUID().UUIDString())
  const threadDictionary = NSThread.mainThread().threadDictionary()
  const existing = threadDictionary[identifier]
  if (existing) return existing.browserWindow
  const win = new EventEmitter()
  win.id = identifier
  const fiber = coscript.createFiber()
  const bounds = NSMakeRect(0, 0, options.width || 300, options.height || 200)
  const panel = NSPanel.alloc().initWithContentRect_styleMask_backing_defer(
    bounds,
    NSTitledWindowMask | NSClosableWindowMask | NSResizableWindowMask | NSMiniaturizableWindowMask,
    NSBackingStoreBuffered,
    true,
  )
  const config = WKWebViewConfiguration.alloc().init()
  const webview = WKWebView.alloc().initWithFrame_configuration(CGRectMake(0, 0, options.width || 300, options.height || 200), config)
  webview.setAutoresizingMask(NSViewWidthSizable | NSViewHeightSizable)
  const contentView = panel.contentView()
  webview.setFrame(contentView.bounds())
  contentView.addSubview(webview)
  ;(options.userScripts || []).forEach(function (source) {
    const script = WKUserScript.alloc().initWithSource_injectionTime_forMainFrameOnly(source, 0, true)
    config.userContentController().addUserScript(script)
  })
  const webContents = new EventEmitter()
  const navDelegate = __testDelegateClass({
    'webView:didFinishNavigation:': function () {
      win.emit('ready-to-show')
      webContents.emit('did-finish-load')
    },
  }).new()
  webview.setNavigationDelegate(navDelegate)
  const scriptDelegateClass = options.onScriptMessage
    ? __testDelegateClass({
        'userContentController:didReceiveScriptMessage:': function (_, message) {
          const args = JSON.parse(String(message.body()))
          const type = String(args[1])
          const rest = args.slice(2)
          webContents.emit.apply(webContents, [type].concat(rest))
          if (typeof options.onScriptMessage === 'function') options.onScriptMessage(args)
          webview.evaluateJavaScript_completionHandler('__skpm_sketchBridge_success' + String(args[0]) + '([true])', null)
        },
      })
    : __testDelegateClass({
        'userContentController:didReceiveScriptMessage:': function (_, message) {
          const args = JSON.parse(String(message.body()))
          webContents.emit.apply(webContents, [String(args[1])].concat(args.slice(2)))
          webview.evaluateJavaScript_completionHandler('__skpm_sketchBridge_success' + String(args[0]) + '([true])', null)
        },
      })
  config.userContentController().addScriptMessageHandler_name(scriptDelegateClass.new(), '__skpm_sketchBridge')
  webContents.executeJavaScript = function (script) {
    const requestId = Math.random()
    webview.evaluateJavaScript_completionHandler('window.__skpm_executeJS(' + requestId + ', ' + JSON.stringify(script) + ')', null)
    return Promise.resolve()
  }
  const windowDelegate = __testDelegateClass({
    'windowShouldClose:': function () { return 1 },
    'windowWillClose:': function () {
      webContents.emit('closed')
      win.emit('closed')
      fiber.cleanup()
    },
  }).new()
  windowDelegate.utils = { emit: function (name) { win.emit.apply(win, arguments) } }
  windowDelegate.panel = panel
  panel.setDelegate(windowDelegate)
  if (options.title) panel.setTitle(options.title)
  win.panel = panel
  win.webview = webview
  win.webContents = webContents
  win.show = function () { panel.makeKeyAndOrderFront(null) }
  win.close = function () { panel.performClose(null) }
  if (options.show !== false) win.show()
  const stored = { browserWindow: win, panel: panel, webview: webview }
  Object.defineProperty(threadDictionary, identifier, {
    configurable: true,
    writable: true,
    enumerable: true,
    value: stored,
  })
  return win
}
`

function sketchBundle(
  manifest: Record<string, unknown>,
  script: string,
  resources: Record<string, string | Uint8Array> = {},
) {
  const resourceMap = new Map<string, Uint8Array>()
  for (const [name, content] of Object.entries(resources)) {
    resourceMap.set(name, typeof content === 'string' ? encoder.encode(content) : content)
  }
  return buildSketchPluginBundle(manifest, new Map([['main.js', `${PANEL_HELPER}\n${script}`]]), resourceMap)
}

function panelIdFrom(html: string) {
  const match = /var panelId=("sketch-panel-\d+")/.exec(html)
  expect(match).toBeTruthy()
  return JSON.parse(match![1]) as string
}

function evalScripts(posts: unknown[]) {
  return posts
    .map(post => (post as { __futureoxSketchPanel?: { kind?: string; script?: string } })?.__futureoxSketchPanel)
    .filter((panel): panel is { kind: string; script: string } => panel?.kind === 'eval' && typeof panel.script === 'string')
    .map(panel => panel.script)
}

describe('#5303/#5304/#5305 bounded Sketch NSPanel/WKWebView host panels', () => {
  it('opens an IMVIA-style NSPanel resource UI, dispatches ready/show, bridge events, and HandleURL sketch URLs', async () => {
    const editor = new Editor(blank('Sketch NSPanel'))
    const uis: Array<{ html: string; width: number; height: number; title: string; visible: boolean; closed?: boolean }> = []
    const posts: unknown[] = []
    const run = await openPlugin(editor, sketchBundle({
      name: 'IMVIA-style Panel',
      identifier: 'com.example.imvia-panel',
      commands: [{
        name: 'Open Panel',
        identifier: 'open-panel',
        script: 'main.js',
        handlers: { run: 'onRun', actions: { HandleURL: 'handleURL' } },
      }],
    }, `
      var panelWindow = null
      var shellVerified = false
      function onRun(context) {
        const win = createTestBrowserWindow({
          identifier: 'com.example.panel.window',
          width: 300,
          height: 400,
          show: false,
          userScripts: ['window.__clientBridge = "installed"'],
        })
        panelWindow = win
        win.webContents.on('did-finish-load', function () {
          shellVerified = true
          win.webview.evaluateJavaScript_completionHandler(
            "window.__receiveMainMessage && window.__receiveMainMessage({ type: 'panel-session' })",
            null,
          )
          win.show()
        })
        win.webContents.on('panel-event', function (value) {
          figma.createRectangle().name = 'bridge:' + String(value)
        })
        win.on('closed', function () {
          panelWindow = null
          shellVerified = false
        })
        const resource = __command.pluginBundle().urlForResourceNamed('panel.html')
        const encoded = NSString.alloc().initWithString('file://' + resource.path())
          .stringByAddingPercentEncodingWithAllowedCharacters(NSCharacterSet.URLQueryAllowedCharacterSet())
        win.webview.loadFileURL_allowingReadAccessToURL(NSURL.URLWithString(encoded), NSURL.URLWithString('file:///'))
      }
      function handleURL(context) {
        const raw = String(context.actionContext.query.payload || '')
        const message = JSON.parse(decodeURIComponent(raw))
        const page = require('sketch').getSelectedDocument().selectedPage
        new (require('sketch').ShapePath)({
          parent: page,
          name: 'url:' + message.type,
          frame: { x: 0, y: 0, width: 12, height: 12 },
        })
      }
    `, {
      'panel.html': '<!doctype html><html><head><title>Panel</title></head><body><div id="root">IMVIA-style</div><script>window.__panelLoaded = true</script></body></html>',
    }), {
      command: 'open-panel',
      onUi: ui => { uis.push(ui) },
      onPostMessage: message => { posts.push(message) },
      onNotify: message => { throw new Error(`unexpected notify: ${message}`) },
    })
    try {
      expect(uis.length).toBeGreaterThan(0)
      const initial = uis[0]
      expect(initial.visible).toBe(false)
      expect(initial.title).toBe('IMVIA-style Panel')
      expect(initial.width).toBe(300)
      expect(initial.height).toBe(400)
      expect(initial.html).toContain('IMVIA-style')
      expect(initial.html).toContain('window.__clientBridge = "installed"')
      expect(initial.html).toContain('window.webkit.messageHandlers.__skpm_sketchBridge')
      const panelId = panelIdFrom(initial.html)
      await run.deliver({ __futureoxSketchPanel: { panelId, kind: 'ready' } })
      expect(uis.some(ui => ui.visible && ui.html === initial.html)).toBe(true)
      expect(evalScripts(posts).some(script => script.includes('__receiveMainMessage'))).toBe(true)

      await run.deliver({
        __futureoxSketchPanel: {
          panelId,
          kind: 'bridge',
          body: JSON.stringify(['ui-1', 'panel-event', 'hello']),
        },
      })
      expect(Object.values(editor.authoredDocument.nodes).some(node => node.name === 'bridge:hello')).toBe(true)
      expect(evalScripts(posts).some(script => script.includes('__skpm_sketchBridge_successui-1'))).toBe(true)

      const envelope = { type: 'ui-ready' }
      const payload = encodeURIComponent(JSON.stringify(envelope))
      await run.dispatchSketchUrl(`sketch://plugin/com.example.imvia-panel/open-panel?payload=${payload}`)
      expect(Object.values(editor.authoredDocument.nodes).some(node => node.name === 'url:ui-ready')).toBe(true)
    } finally {
      run.close()
      editor.dispose()
    }
  })

  it('opens a Glyph Palette-style >512 KiB file URL UI, emits appReady eval commands, and inserts through the bridge', async () => {
    const editor = new Editor(blank('Sketch Glyph'))
    const uis: Array<{ html: string; width: number; height: number; title: string; visible: boolean }> = []
    const posts: unknown[] = []
    const bigHtml = `<!doctype html><html><head><title>Glyph Palette</title></head><body>
      <script>window.__glyphPaletteMounted = true</script>
      <div data-glyph-root>Glyph Palette</div>
      <!-- ${'glyph-panel-padding '.repeat(32_000)} -->
    </body></html>`
    const run = await openPlugin(editor, sketchBundle({
      name: 'Glyph Palette Test',
      identifier: 'studio.example.glyph-palette',
      commands: [
        { name: 'Open Plugin', identifier: 'openPlugin', script: 'main.js', handler: 'onOpen' },
        { name: 'About', identifier: 'about', script: 'main.js', handler: 'onAbout' },
      ],
    }, `
      var browserWindow = null
      function onOpen(context) {
        const win = createTestBrowserWindow({
          identifier: 'studio.example.glyph-palette.webview',
          width: 512,
          height: 516,
          show: false,
        })
        browserWindow = win
        win.webContents.once('appReady', function () {
          win.webContents.executeJavaScript('window.initialSettings = { size: 24 }; window.dispatchEvent(new CustomEvent("settingsReady"))')
        })
        win.webContents.on('insertIcon', function (svg, name, size, library) {
          if (!svg || !name) throw new Error('invalid insert payload')
          figma.createRectangle().name = library + '/' + name + '/' + size
        })
        const scriptPath = context.scriptPath
        const pluginPath = scriptPath.split('/Contents/Sketch/')[0]
        win.webview.loadFileURL_allowingReadAccessToURL(
          NSURL.URLWithString('file://' + pluginPath + '/Contents/Resources/ui/dist/index.html'),
          NSURL.URLWithString('file:///'),
        )
        win.once('ready-to-show', function () { win.show() })
      }
      function onAbout() {}
    `, {
      'ui/dist/index.html': bigHtml,
    }), {
      command: 'openPlugin',
      onUi: ui => { uis.push(ui) },
      onPostMessage: message => { posts.push(message) },
    })
    try {
      expect(bigHtml.length).toBeGreaterThan(512 * 1024)
      expect(uis.length).toBeGreaterThan(0)
      const initial = uis[0]
      expect(initial.visible).toBe(false)
      expect(initial.title).toBe('Glyph Palette Test')
      expect(initial.html.length).toBeGreaterThan(512 * 1024)
      expect(initial.html).toContain('Glyph Palette')
      const panelId = panelIdFrom(initial.html)
      await run.deliver({ __futureoxSketchPanel: { panelId, kind: 'ready' } })
      expect(uis.some(ui => ui.visible && ui.html === initial.html)).toBe(true)
      await run.deliver({
        __futureoxSketchPanel: { panelId, kind: 'bridge', body: JSON.stringify(['glyph-1', 'appReady']) },
      })
      expect(evalScripts(posts).some(script => script.includes('initialSettings'))).toBe(true)
      await run.deliver({
        __futureoxSketchPanel: {
          panelId,
          kind: 'bridge',
          body: JSON.stringify(['glyph-2', 'insertIcon', '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="24" height="24"/></svg>', 'star', '24', 'lucide']),
        },
      })
      expect(Object.values(editor.authoredDocument.nodes).some(node => node.name === 'lucide/star/24')).toBe(true)
    } finally {
      run.close()
      editor.dispose()
    }
  })

  it('opens a Color Blindless-style panel with a local relative script inlined and dispatches colorBlindness/queryPreviewImage', async () => {
    const doc = blank('Sketch Color')
    const rect = node('rectangle', 10, 20, 40, 30)
    rect.name = 'Color Target'
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = new Editor(doc)
    editor.select([rect.id])
    const uis: Array<{ html: string; width: number; height: number; title: string; visible: boolean }> = []
    const posts: unknown[] = []
    const notes: string[] = []
    const run = await openPlugin(editor, sketchBundle({
      name: 'Color Blindless Test',
      identifier: 'color-blindless',
      commands: [{ name: 'Preview', identifier: 'color-blindless.preview', script: 'main.js', handlers: { run: 'onRun', actions: { Shutdown: 'onShutdown' } } }],
    }, `
      var browserWindow = null
      function onRun() {
        const identifier = 'template-webview.webview'
        const win = createTestBrowserWindow({ identifier: identifier, width: 500, height: 320, show: false })
        browserWindow = win
        win.webContents.on('colorBlindness', function (layerId) {
          const selected = require('sketch').getSelectedDocument().selectedLayers.layers[0]
          const target = layerId ? String(layerId) : selected.id
          win.webview.evaluateJavaScript_completionHandler(
            "getPreviewImage('data:image/png;base64,AAAA', '" + target + "')",
            null,
          )
        })
        win.webContents.on('queryPreviewImage', function () {
          require('sketch/ui').message('queryPreviewImage')
        })
        win.once('ready-to-show', function () { win.show() })
        const scriptPath = String(context.scriptPath)
        const pluginPath = scriptPath.split('.sketchplugin/Contents/Sketch')[0]
        const url = 'file://' + pluginPath + '.sketchplugin/Contents/Resources/_webpack_resources/panel%20view.html'
        const encoded = NSString.alloc().initWithString(url)
          .stringByAddingPercentEncodingWithAllowedCharacters(NSCharacterSet.URLQueryAllowedCharacterSet())
        win.webview.loadFileURL_allowingReadAccessToURL(NSURL.URLWithString(encoded), NSURL.URLWithString('file:///'))
        const stored = NSThread.mainThread().threadDictionary()[identifier]
        if (!stored || stored.panel !== win.panel) throw new Error('panel was not stored in the thread dictionary')
      }
      function onShutdown() {
        if (browserWindow) browserWindow.close()
      }
    `, {
      '_webpack_resources/panel view.html': '<!doctype html><html><head><title>Color Blindness</title></head><body><div id="root"></div><script src="../resources_index.js"></script></body></html>',
      'resources_index.js': 'window.__colorBundleLoaded = true; window.getPreviewImage = function () {};',
    }), {
      onUi: ui => { uis.push(ui) },
      onPostMessage: message => { posts.push(message) },
      onNotify: message => { notes.push(message) },
    })
    try {
      expect(uis.length).toBeGreaterThan(0)
      const initial = uis[0]
      expect(initial.visible).toBe(false)
      expect(initial.title).toBe('Color Blindless Test')
      expect(initial.html).toContain('window.__colorBundleLoaded = true')
      expect(initial.html).not.toContain('src="../resources_index.js"')
      const panelId = panelIdFrom(initial.html)
      await run.deliver({ __futureoxSketchPanel: { panelId, kind: 'ready' } })
      expect(uis.some(ui => ui.visible && ui.html === initial.html)).toBe(true)
      await run.deliver({
        __futureoxSketchPanel: { panelId, kind: 'bridge', body: JSON.stringify(['color-1', 'colorBlindness', '']) },
      })
      expect(evalScripts(posts).some(script => script.includes('getPreviewImage'))).toBe(true)
      await run.deliver({
        __futureoxSketchPanel: { panelId, kind: 'bridge', body: JSON.stringify(['color-2', 'queryPreviewImage']) },
      })
      expect(notes).toContain('queryPreviewImage')
    } finally {
      run.close()
      editor.dispose()
    }
  })

  it('imports Glyph Palette-style SVG layers through sketch.createLayerFromData and sketchObject.multiplyBy', async () => {
    const dom = installDom(['DOMParser'])
    const editor = new Editor(blank('Sketch SVG panel command'))
    try {
      const run = await openPlugin(editor, sketchBundle({
        name: 'Glyph Palette Insert',
        identifier: 'studio.example.glyph-insert',
        commands: [{ name: 'Insert', identifier: 'insert', script: 'main.js', handler: 'onRun' }],
      }, `
        function onRun() {
          const sketch = require('sketch')
          const page = sketch.getSelectedDocument().selectedPage
          const layer = sketch.createLayerFromData(
            '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="24" height="24"/></svg>',
            'svg',
          )
          layer.name = 'glyphs/star'
          layer.sketchObject.multiplyBy(2)
          page.layers.push(layer)
        }
      `), { command: 'insert' })
      expect(run.closed).toBe(true)
      const layer = Object.values(editor.authoredDocument.nodes).find(item => item.name === 'glyphs/star')
      expect(layer).toBeTruthy()
      expect(layer).toMatchObject({ width: 48, height: 48 })
      await expect(openPlugin(editor, sketchBundle({
        name: 'Unsupported Data Import',
        identifier: 'studio.example.unsupported-import',
        commands: [{ name: 'Run', identifier: 'run', script: 'main.js', handler: 'onRun' }],
      }, `
        function onRun() { require('sketch').createLayerFromData('not svg', 'pdf') }
      `), { command: 'run' })).rejects.toMatchObject({ code: 'unsupported_api', message: expect.stringContaining('createLayerFromData') })
    } finally {
      dom.window.close()
      vi.unstubAllGlobals()
      editor.dispose()
    }
  })

  it('fails closed for non-package panel URLs, path escapes, and oversized panel documents', async () => {
    const editor = new Editor(blank('Sketch panel limits'))
    const manifest = {
      name: 'Unsupported Panel URL',
      identifier: 'com.example.unsupported-panel',
      commands: [{ name: 'Run', identifier: 'run', script: 'main.js', handler: 'onRun' }],
    }
    await expect(openPlugin(editor, sketchBundle(manifest, `
      function onRun() {
        const win = createTestBrowserWindow({ width: 200, height: 200, show: false })
        win.webview.loadRequest(NSURLRequest.requestWithURL(NSURL.URLWithString('https://example.invalid/panel.html')))
      }
    `))).rejects.toMatchObject({ code: 'unsupported_api', message: expect.stringContaining('Contents/Resources') })
    await expect(openPlugin(editor, sketchBundle(manifest, `
      function onRun() {
        const win = createTestBrowserWindow({ width: 200, height: 200, show: false })
        win.webview.loadFileURL_allowingReadAccessToURL(
          NSURL.URLWithString('file:///Contents/Resources/../secret.html'),
          NSURL.URLWithString('file:///'),
        )
      }
    `, { 'secret.html': '<p>secret</p>', 'panel.html': '<p>ok</p>' }))).rejects.toMatchObject({
      code: 'invalid_value',
      message: expect.stringContaining('Contents/Resources'),
    })
    const oversized = 'x'.repeat(2 * 1024 * 1024 + 64)
    await expect(openPlugin(editor, sketchBundle(manifest, `
      function onRun() {
        const win = createTestBrowserWindow({ width: 200, height: 200, show: false })
        win.webview.loadFileURL_allowingReadAccessToURL(
          NSURL.URLWithString('file:///Contents/Resources/huge.html'),
          NSURL.URLWithString('file:///'),
        )
      }
    `, { 'huge.html': oversized }))).rejects.toMatchObject({
      code: 'plugin_limit',
      message: expect.stringContaining('Sketch panel'),
    })
    editor.dispose()
  })

  it('#5323/#5324/#5325 loads IMVIA, Glyph Palette, and color-blindless package resource layouts', async () => {
    const editor = new Editor(blank('Sketch real package layouts'))
    try {
      const imviaUis: Array<{ html: string; width: number; height: number; title: string; visible: boolean }> = []
      const imvia = await openPlugin(editor, sketchBundle({
        name: 'IMVIA Creative Bridge',
        identifier: 'com.imvia.creative-bridge.sketch',
        commands: [{ name: 'Open IMVIA Creative Bridge', identifier: 'open-imvia-creative-bridge', script: 'main.js', handler: 'onRun' }],
      }, `
        function onRun() {
          const win = createTestBrowserWindow({ width: 300, height: 533, show: false })
          win.webContents.on('did-finish-load', function () { win.show() })
          const url = 'file://' + __command.pluginBundle().urlForResourceNamed('ui.html').path()
          if (/^file:\\/\\/.*\\.html?$/.test(url)) {
            const encoded = NSString.alloc().initWithString(url)
              .stringByAddingPercentEncodingWithAllowedCharacters(NSCharacterSet.URLQueryAllowedCharacterSet())
            win.webview.loadFileURL_allowingReadAccessToURL(
              NSURL.URLWithString(encoded),
              NSURL.URLWithString('file:///'),
            )
          }
        }
      `, {
        'ui.html': '<!doctype html><html><head><title>IMVIA</title></head><body><div>IMVIA Creative Bridge</div><script src="ui/panel.js?cache=1"></script></body></html>',
        'ui/panel.js': 'window.__imviaPanelLoaded = true',
      }), { command: 'open-imvia-creative-bridge', onUi: ui => { imviaUis.push(ui) }, onPostMessage: () => {} })
      try {
        expect(imviaUis.length).toBeGreaterThan(0)
        expect(imviaUis[0].html).toContain('IMVIA Creative Bridge')
        expect(imviaUis[0].html).toContain('window.__imviaPanelLoaded = true')
        expect(imviaUis[0].html).not.toContain('src="ui/panel.js')
        const panelId = panelIdFrom(imviaUis[0].html)
        await imvia.deliver({ __futureoxSketchPanel: { panelId, kind: 'ready' } })
        expect(imviaUis.some(ui => ui.visible && ui.html === imviaUis[0].html)).toBe(true)
      } finally { imvia.close() }

      const glyphUis: Array<{ html: string; width: number; height: number; title: string; visible: boolean }> = []
      const glyph = await openPlugin(editor, sketchBundle({
        name: 'Glyph Palette',
        identifier: 'studio.workingon.glyph-palette',
        commands: [{ name: 'Open Plugin', identifier: 'openPlugin', script: 'main.js', handler: 'onOpen' }],
      }, `
        function onOpen(context) {
          const win = createTestBrowserWindow({ width: 512, height: 516, show: false })
          win.once('ready-to-show', function () { win.show() })
          const pluginPath = context.scriptPath.split('/Contents/Sketch/')[0]
          const htmlPath = pluginPath + '/Contents/Resources/ui/dist/index.html'
          win.webview.loadFileURL_allowingReadAccessToURL(
            NSURL.URLWithString('file://' + htmlPath),
            NSURL.URLWithString('file:///'),
          )
        }
      `, {
        'ui/dist/index.html': '<!doctype html><html><head><title>Glyph Palette</title></head><body><div data-glyph-root>Glyph Palette</div><script src="./assets/icons.js?v=2"></script></body></html>',
        'ui/dist/assets/icons.js': 'window.__glyphPaletteMounted = true',
      }), { command: 'openPlugin', onUi: ui => { glyphUis.push(ui) }, onPostMessage: () => {} })
      try {
        expect(glyphUis.length).toBeGreaterThan(0)
        expect(glyphUis[0].html).toContain('Glyph Palette')
        expect(glyphUis[0].html).toContain('window.__glyphPaletteMounted = true')
        expect(glyphUis[0].html).not.toContain('src="./assets/icons.js')
        const panelId = panelIdFrom(glyphUis[0].html)
        await glyph.deliver({ __futureoxSketchPanel: { panelId, kind: 'ready' } })
        expect(glyphUis.some(ui => ui.visible && ui.html === glyphUis[0].html)).toBe(true)
      } finally { glyph.close() }

      const colorUis: Array<{ html: string; width: number; height: number; title: string; visible: boolean }> = []
      const color = await openPlugin(editor, sketchBundle({
        name: 'color-blindless',
        identifier: 'color-blindless',
        commands: [{ name: 'Preview', identifier: 'color-blindless.my-command-identifier', script: 'main.js', handlers: { run: 'onRun' } }],
      }, `
        function onRun() {
          const win = createTestBrowserWindow({ width: 1350, height: 520, show: false })
          win.once('ready-to-show', function () { win.show() })
          win.webContents.on('colorBlindness', function () { figma.createRectangle().name = 'color-preview-requested' })
          const pluginPath = String(context.scriptPath).split('.sketchplugin/Contents/Sketch')[0]
          const url = 'file://' + pluginPath + '.sketchplugin/Contents/Resources/_webpack_resources/d61bf5fd90bff2b5823a452c005015db.html'
          win.webview.loadFileURL_allowingReadAccessToURL(
            NSURL.URLWithString(url),
            NSURL.URLWithString('file:///'),
          )
        }
      `, {
        '_webpack_resources/d61bf5fd90bff2b5823a452c005015db.html': '<!doctype html><html><head><title>Color Blindness</title></head><body><div id="root"></div><script src="../resources_index.js?v=1#hash"></script><script src="/Contents/Resources/shared.js"></script><script src="https://example.invalid/external.js"></script></body></html>',
        'resources_index.js': 'window.__colorBundleLoaded = true',
        'shared.js': 'window.__sharedPanelLoaded = true',
      }), { command: 'color-blindless.my-command-identifier', onUi: ui => { colorUis.push(ui) }, onPostMessage: () => {} })
      try {
        expect(colorUis.length).toBeGreaterThan(0)
        expect(colorUis[0].html).toContain('Color Blindness')
        expect(colorUis[0].html).toContain('window.__colorBundleLoaded = true')
        expect(colorUis[0].html).toContain('window.__sharedPanelLoaded = true')
        expect(colorUis[0].html).not.toContain('src="../resources_index.js')
        expect(colorUis[0].html).toContain('src="https://example.invalid/external.js"')
        const panelId = panelIdFrom(colorUis[0].html)
        await color.deliver({ __futureoxSketchPanel: { panelId, kind: 'ready' } })
        await color.deliver({
          __futureoxSketchPanel: { panelId, kind: 'bridge', body: JSON.stringify(['color-1', 'colorBlindness', '']) },
        })
        expect(Object.values(editor.authoredDocument.nodes).some(node => node.name === 'color-preview-requested')).toBe(true)
      } finally { color.close() }
    } finally {
      editor.dispose()
    }
  })

  it('#5323/#5324 handles encoded, case-varied, relative, and root-relative packaged UI URLs', async () => {
    const editor = new Editor(blank('Sketch encoded panel resources'))
    const manifest = {
      name: 'Encoded Panel Resource',
      identifier: 'com.example.encoded-panel',
      commands: [{ name: 'Run', identifier: 'run', script: 'main.js', handler: 'onRun' }],
    }
    try {
      const encodedUis: Array<{ html: string; title: string }> = []
      const encoded = await openPlugin(editor, sketchBundle(manifest, `
        function onRun() {
          const win = createTestBrowserWindow({ width: 300, height: 200, show: false })
          win.webview.loadFileURL_allowingReadAccessToURL(
            NSURL.URLWithString('FILE:///tmp/My%20Plugin.sketchplugin/Contents%2FResources%2FUI%2Fpanel%20view.HTML?v=1#frag'),
            NSURL.URLWithString('file:///'),
          )
        }
      `, {
        'UI/panel view.HTML': '<!doctype html><html><body>Encoded UI</body></html>',
      }), { command: 'run', onUi: ui => { encodedUis.push(ui) }, onPostMessage: () => {} })
      try {
        expect(encodedUis.length).toBe(1)
        expect(encodedUis[0].html).toContain('Encoded UI')
      } finally { encoded.close() }

      const relativeUis: Array<{ html: string; title: string }> = []
      const relative = await openPlugin(editor, sketchBundle(manifest, `
        function onRun() {
          const win = createTestBrowserWindow({ width: 300, height: 200, show: false })
          win.webview.loadFileURL_allowingReadAccessToURL(
            NSURL.URLWithString('ui.html'),
            NSURL.URLWithString('file:///'),
          )
        }
      `, {
        'ui.html': '<!doctype html><html><body>Relative UI</body></html>',
      }), { command: 'run', onUi: ui => { relativeUis.push(ui) }, onPostMessage: () => {} })
      try {
        expect(relativeUis.length).toBe(1)
        expect(relativeUis[0].html).toContain('Relative UI')
      } finally { relative.close() }

      const rootUis: Array<{ html: string; title: string }> = []
      const root = await openPlugin(editor, sketchBundle(manifest, `
        function onRun() {
          const win = createTestBrowserWindow({ width: 300, height: 200, show: false })
          win.webview.loadFileURL_allowingReadAccessToURL(
            NSURL.URLWithString('/Contents/Resources/nested/panel.html'),
            NSURL.URLWithString('file:///'),
          )
        }
      `, {
        'nested/panel.html': '<!doctype html><html><body><script src="/Contents/Resources/shared.js"></script>Root UI</body></html>',
        'nested/shared.js': 'window.__wrongBaseDir = true',
        'shared.js': 'window.__rightBaseDir = true',
      }), { command: 'run', onUi: ui => { rootUis.push(ui) }, onPostMessage: () => {} })
      try {
        expect(rootUis.length).toBe(1)
        expect(rootUis[0].html).toContain('Root UI')
        expect(rootUis[0].html).toContain('window.__rightBaseDir = true')
        expect(rootUis[0].html).not.toContain('window.__wrongBaseDir')
      } finally { root.close() }
    } finally {
      editor.dispose()
    }
  })

  it('#5323/#5324/#5325 rejects missing or escaping panel resources while preserving the 2 MiB panel budget', async () => {
    const editor = new Editor(blank('Sketch panel resource failures'))
    const manifest = {
      name: 'Panel Resource Failures',
      identifier: 'com.example.panel-failures',
      commands: [{ name: 'Run', identifier: 'run', script: 'main.js', handler: 'onRun' }],
    }
    const loadUrl = (url: string) => `
      function onRun() {
        const win = createTestBrowserWindow({ width: 300, height: 200, show: false })
        win.webview.loadFileURL_allowingReadAccessToURL(
          NSURL.URLWithString(${JSON.stringify(url)}),
          NSURL.URLWithString('file:///'),
        )
      }
    `
    try {
      await expect(openPlugin(editor, sketchBundle(manifest, loadUrl('file:///Contents/Resources/missing.html'), {
        'panel.html': '<p>ok</p>',
      }))).rejects.toMatchObject({
        code: 'not_found',
        message: expect.stringContaining('Sketch package resource is missing'),
      })
      await expect(openPlugin(editor, sketchBundle(manifest, loadUrl('file:///Contents/Resources/%2e%2e/secret.html'), {
        'secret.html': '<p>secret</p>',
        'panel.html': '<p>ok</p>',
      }))).rejects.toMatchObject({
        code: 'invalid_value',
        message: expect.stringContaining('Contents/Resources'),
      })
      await expect(openPlugin(editor, sketchBundle(manifest, loadUrl('file:///Contents/Resources/nested/panel.html'), {
        'nested/panel.html': '<!doctype html><html><body><script src="../../secret.js"></script></body></html>',
        'secret.js': 'window.__escaped = true',
      }))).rejects.toMatchObject({
        code: 'invalid_value',
        message: expect.stringContaining('Contents/Resources'),
      })
      await expect(openPlugin(editor, sketchBundle(manifest, loadUrl('data:text/html,<p>inline</p>')))).rejects.toMatchObject({
        code: 'unsupported_api',
        message: expect.stringContaining('Contents/Resources'),
      })
      await expect(openPlugin(editor, sketchBundle(manifest, loadUrl('file:///etc/passwd')))).rejects.toMatchObject({
        code: 'unsupported_api',
        message: expect.stringContaining('Contents/Resources'),
      })
      const oversized = 'x'.repeat(2 * 1024 * 1024 + 64)
      await expect(openPlugin(editor, sketchBundle(manifest, loadUrl('file:///Contents/Resources/panel.html'), {
        'panel.html': '<!doctype html><html><body><script src="huge.js"></script></body></html>',
        'huge.js': oversized,
      }))).rejects.toMatchObject({
        code: 'plugin_limit',
        message: expect.stringContaining('Sketch panel'),
      })
    } finally {
      editor.dispose()
    }
  })

  it('#5426 keeps setShouldKeepAround(true) panels open, inlines local stylesheets, and returns evaluateJavaScript values', async () => {
    const editor = new Editor(blank('Sketch panel 5426'))
    const uis: Array<{ html: string; width: number; height: number; title: string; visible: boolean }> = []
    const posts: unknown[] = []
    const run = await openPlugin(editor, sketchBundle({
      name: 'Panel 5426',
      identifier: 'com.example.panel-5426',
      commands: [{ name: 'Run', identifier: 'run', script: 'main.js', handler: 'onRun' }],
    }, `
      function onRun() {
        COScript.currentCOScript().setShouldKeepAround(true)
        const panel = NSPanel.alloc().initWithContentRect_styleMask_backing_defer(
          NSMakeRect(0, 0, 320, 220),
          NSTitledWindowMask | NSClosableWindowMask,
          NSBackingStoreBuffered,
          true,
        )
        const config = WKWebViewConfiguration.alloc().init()
        const webview = WKWebView.alloc().initWithFrame_configuration(CGRectMake(0, 0, 320, 220), config)
        panel.contentView().addSubview(webview)
        webview.loadFileURL_allowingReadAccessToURL(
          NSURL.URLWithString('file:///Contents/Resources/panel.html'),
          NSURL.URLWithString('file:///'),
        )
        webview.evaluateJavaScript_completionHandler('1 + 1', function (result, error) {
          figma.createRectangle().name = 'eval:' + String(result) + ':' + String(error)
        })
      }
    `, {
      'panel.html': '<!doctype html><html><head><link rel="stylesheet" href="styles/app.css"></head><body>Panel 5426</body></html>',
      'styles/app.css': 'body { color: rgb(12, 34, 56); }',
    }), { command: 'run', onUi: ui => { uis.push(ui) }, onPostMessage: message => { posts.push(message) } })
    try {
      expect(run.closed).toBe(false)
      expect(uis.length).toBeGreaterThan(0)
      const initial = uis[0]
      expect(initial.html).toContain('body { color: rgb(12, 34, 56); }')
      expect(initial.html).not.toContain('<link rel="stylesheet" href="styles/app.css">')
      expect(initial.html).toContain('kind:"evalResult"')
      const panelId = panelIdFrom(initial.html)
      const evalPost = posts
        .map(post => (post as { __futureoxSketchPanel?: { kind?: string; id?: string } })?.__futureoxSketchPanel)
        .find(message => message?.kind === 'eval')
      expect(evalPost?.id).toBeTruthy()
      await run.deliver({
        __futureoxSketchPanel: { panelId, kind: 'evalResult', id: evalPost!.id, value: JSON.stringify(2) },
      })
      expect(Object.values(editor.authoredDocument.nodes).some(node => node.name === 'eval:2:null')).toBe(true)
    } finally {
      run.close()
      editor.dispose()
    }
  })
})
