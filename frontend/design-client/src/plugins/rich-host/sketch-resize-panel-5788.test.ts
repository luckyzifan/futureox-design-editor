import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, type DesignDocument } from '../../model'
import { openPlugin } from './index'
import { buildSketchPluginBundle } from './sketch-plugin'

const editors: Editor[] = []

function makeEditor(doc?: DesignDocument) {
  const ed = new Editor(doc ?? blank('Resize 5788'))
  editors.push(ed)
  return ed
}

// Minimal call-for-call replica of the unmodified Resize 2.1.0 bundle
// (com.sketch.resize): sketch-module-web-view BrowserWindow construction over
// the host NSPanel/WKWebView bridge, with cocoascript-class dynamic delegate
// classes built through the trailing-underscore selector form.
const RESIZE_PLUGIN_SCRIPT = `
const sketch = require('sketch')
const EventEmitter = require('events')

function ObjCClassReplica(defn) {
  const className = (defn.classname || defn.className || 'ObjCClass') + NSUUID.UUID().UUIDString()
  const superclass = defn.superclass || NSObject
  const cls = MOClassDescription.allocateDescriptionForClassWithName_superclass_(className, superclass)
  const ivars = []
  for (var key in defn) {
    const v = defn[key]
    if (typeof v === 'function' && key !== 'init') {
      cls.addInstanceMethodWithSelector_function_(NSSelectorFromString(key), v)
    } else if (key !== 'classname' && key !== 'className' && key !== 'superclass') {
      ivars.push(key)
      cls.addInstanceVariableWithName_typeEncoding(key, '@')
    }
  }
  cls.addInstanceMethodWithSelector_function_(NSSelectorFromString('init'), function () { return this })
  return cls.registerClass()
}

function addEdgeConstraint(edge, subview, view, constant) {
  view.addConstraint(NSLayoutConstraint.constraintWithItem_attribute_relatedBy_toItem_attribute_multiplier_constant(subview, edge, NSLayoutRelationEqual, view, edge, 1, constant))
}
function fitSubviewToView(subview, view, constants) {
  constants = constants || []
  subview.setTranslatesAutoresizingMaskIntoConstraints(false)
  addEdgeConstraint(NSLayoutAttributeLeft, subview, view, constants[0] || 0)
  addEdgeConstraint(NSLayoutAttributeTop, subview, view, constants[1] || 0)
  addEdgeConstraint(NSLayoutAttributeRight, subview, view, constants[2] || 0)
  addEdgeConstraint(NSLayoutAttributeBottom, subview, view, constants[3] || 0)
}

let WindowDelegateClass = null
let NavigationDelegateClass = null
let WebScriptHandlerClass = null

function BrowserWindow(options) {
  const identifier = options.identifier || String(NSUUID.UUID().UUIDString())
  const threadDictionary = NSThread.mainThread().threadDictionary()
  if (threadDictionary[identifier]) return threadDictionary[identifier].browserWindow
  const browserWindow = new EventEmitter()
  browserWindow.id = identifier
  const fiber = coscript.createFiber()
  const width = options.width || 800
  const height = options.height || 600
  const mainScreenRect = NSScreen.screens().firstObject().frame()
  const cocoaBounds = NSMakeRect(Math.round((NSWidth(mainScreenRect) - width) / 2), NSHeight(mainScreenRect) - options.y, width, height)
  if (options.titleBarStyle && options.titleBarStyle !== 'default') options.frame = false
  const panel = NSPanel.alloc().initWithContentRect_styleMask_backing_defer(
    cocoaBounds,
    NSTitledWindowMask | NSMiniaturizableWindowMask | NSClosableWindowMask | NSResizableWindowMask,
    NSBackingStoreBuffered,
    true,
  )
  const config = WKWebViewConfiguration.alloc().init()
  const webView = WKWebView.alloc().initWithFrame_configuration(CGRectMake(0, 0, options.width || 800, options.height || 600), config)
  webView.configuration().userContentController().addUserScript(WKUserScript.alloc().initWithSource_injectionTime_forMainFrameOnly(
    'window.originalPostMessage = window.postMessage;' +
    'window.postMessage = function(actionName) {' +
    'if (!actionName) { throw new Error("missing action name") }' +
    'window.webkit.messageHandlers.__skpm_sketchBridge.postMessage(JSON.stringify([].slice.call(arguments))); }',
    0, true,
  ))
  webView.setAutoresizingMask(NSViewWidthSizable | NSViewHeightSizable)

  const webContents = new EventEmitter()
  webContents.send = function () {
    const script = 'window.postMessage({isSketchMessage:true, origin:"' + String(__command.identifier()) + '", args:' + JSON.stringify([].slice.call(arguments)) + '}, "*")'
    webView.evaluateJavaScript_completionHandler(script, null)
  }
  browserWindow.webContents = webContents
  browserWindow.isClosable = function () { return panel.isClosable() }
  browserWindow.show = function () {
    NSApp.activateIgnoringOtherApps(true)
    if (panel.delegate().utils.parentWindow) return panel
    return panel.makeKeyAndOrderFront(null)
  }
  browserWindow.close = function () {
    if (!browserWindow.isClosable()) return
    return panel.performClose(null)
  }
  browserWindow.setSize = function (w, h) {
    const frame = panel.frame()
    return panel.setFrame_display_animate(NSMakeRect(frame.x, frame.y, w, h))
  }
  browserWindow.center = function () { return panel.center() }
  browserWindow.setAlwaysOnTop = function (top) { return panel.setLevel(top ? NSFloatingWindowLevel : NSNormalWindowLevel) }
  browserWindow.setFullScreenable = function () {}
  browserWindow._setBackgroundColor = function () {}
  browserWindow.loadURL = function (url) {
    if (/^file:\\/\\/.*\\.html?$/.test(url)) {
      webView.loadFileURL_allowingReadAccessToURL(NSURL.fileURLWithPath(url), NSURL.fileURLWithPath('file:///'))
      return
    }
    throw new Error('unsupported_api: only packaged file URLs are supported')
  }

  if (!WindowDelegateClass) {
    WindowDelegateClass = ObjCClassReplica({
      classname: 'WindowDelegateClass', utils: null, panel: null,
      'windowDidResize:': function () { this.utils.emit('resize') },
      'windowDidMiniaturize:': function () { this.utils.emit('minimize') },
      'windowDidDeminiaturize:': function () { this.utils.emit('restore') },
      'windowDidMove:': function () { this.utils.emit('move'); this.utils.emit('moved') },
      'windowShouldClose:': function () {
        var shouldClose = true
        this.utils.emit('close', { get defaultPrevented() { return !shouldClose }, preventDefault: function () { shouldClose = false } })
        return shouldClose
      },
      'windowWillClose:': function () { this.utils.emit('closed') },
      'windowDidBecomeKey:': function () { this.utils.emit('focus', this.panel.currentEvent()) },
      'windowDidResignKey:': function () { this.utils.emit('blur') },
    })
  }
  if (!NavigationDelegateClass) {
    NavigationDelegateClass = ObjCClassReplica({
      classname: 'NavigationDelegateClass',
      state: NSMutableDictionary.dictionaryWithDictionary({ wasReady: 0 }),
      utils: null,
      'webView:didCommitNavigation:': function (view) { this.utils.emit('will-navigate', {}, String(String(view.URL()))) },
      'webView:didFinishNavigation:': function () {
        if (this.state.wasReady == 0) {
          this.state.setObject_forKey(1, 'wasReady')
          this.utils.emitBrowserEvent('ready-to-show')
        }
        this.utils.emit('did-navigate')
        this.utils.emit('did-finish-load')
      },
    })
  }
  if (!WebScriptHandlerClass) {
    WebScriptHandlerClass = ObjCClassReplica({
      classname: 'WebScriptHandlerClass', utils: null,
      'userContentController:didReceiveScriptMessage:': function (_, message) {
        var args = null
        try { args = JSON.parse(String(message.body())) } catch (e) { args = null }
        if (!args || args.constructor !== Array || args.length == 0) return
        if (!args[0] || typeof args[0] !== 'string') return
        args[0] = String(args[0])
        this.utils.emit.apply(this, args)
      },
    })
  }
  const navigationDelegate = NavigationDelegateClass.new()
  navigationDelegate.utils = NSDictionary.dictionaryWithDictionary({
    emitBrowserEvent: function () { browserWindow.emit.apply(browserWindow, arguments) },
    emit: function () { webContents.emit.apply(webContents, arguments) },
  })
  navigationDelegate.state = NSMutableDictionary.dictionaryWithDictionary({ wasReady: 0 })
  webView.setNavigationDelegate(navigationDelegate)
  const webScriptHandler = WebScriptHandlerClass.new()
  webScriptHandler.utils = NSDictionary.dictionaryWithDictionary({
    emit: function () { webContents.emit.apply(webContents, arguments) },
  })
  webView.configuration().userContentController().addScriptMessageHandler_name(webScriptHandler, '__skpm_sketchBridge')
  const windowDelegate = WindowDelegateClass.new()
  windowDelegate.utils = NSDictionary.dictionaryWithDictionary({
    emit: function () { browserWindow.emit.apply(browserWindow, arguments) },
  })
  windowDelegate.panel = panel
  panel.setDelegate(windowDelegate)

  const contentView = panel.contentView()
  contentView.setAutoresizingMask(NSViewWidthSizable | NSViewHeightSizable)
  fitSubviewToView(contentView, contentView.superview())
  webView.setFrame(contentView.bounds())
  contentView.addSubview(webView)
  if (options.titleBarStyle === 'hiddenInset') {
    const toolbar = NSToolbar.alloc().initWithIdentifier('titlebarStylingToolbar')
    toolbar.setShowsBaselineSeparator(false)
    panel.setToolbar(toolbar)
  }
  browserWindow.setSize(width, height)
  if (options.center) browserWindow.center()
  if (options.alwaysOnTop) browserWindow.setAlwaysOnTop(true)
  browserWindow.setFullScreenable(!!options.fullscreenable)
  browserWindow._setBackgroundColor(NSColor.windowBackgroundColor())
  webView.configuration().preferences().setValue_forKey(true, 'developerExtrasEnabled')
  webView.configuration().preferences().setValue_forKey(true, 'javaScriptEnabled')
  browserWindow.on('closed', function () {
    threadDictionary.removeObjectForKey(identifier)
    fiber.cleanup()
  })
  threadDictionary[identifier] = { browserWindow: browserWindow, panel: panel, webview: webView }
  return browserWindow
}

// Original Resize action: width/height expressions with %w/%h substitution, frame x/y kept.
function resize(selection, dimensions) {
  for (const layer of selection.layers) {
    const frame = layer.frame
    const finalDimensions = process(dimensions, frame.width, frame.height)
    frame.width = finalDimensions.width
    frame.height = finalDimensions.height
  }
  sketch.UI.message('Resized ' + selection.length + ' layer(s)')
}
function process(dimensions, originalWidth, originalHeight) {
  return {
    width: eval(sanitize(dimensions.width, originalWidth, originalHeight)),
    height: eval(sanitize(dimensions.height, originalWidth, originalHeight)),
  }
}
function sanitize(string, w, h) {
  return string.replace(/%w/gi, w).replace(/%h/gi, h)
}
function close(webview) {
  webview.close()
  webview = null
}

function onRun(context) {
  const document = sketch.getSelectedDocument()
  const selection = document.selectedLayers
  if (selection.isEmpty) {
    sketch.UI.message('No layer(s) selected!')
    return
  }
  const options = {
    identifier: 'sketch.resize',
    width: 480,
    height: 316,
    center: true,
    show: false,
    backgroundColor: '#181818',
    titleBarStyle: 'hiddenInset',
    alwaysOnTop: true,
    resizable: false,
    fullscreenable: false,
    maximizable: false,
    minimizable: false,
  }
  const webview = BrowserWindow(options)
  const webcontent = webview.webContents
  webview.once('ready-to-show', function () { return webview.show() })
  webcontent.on('cancel', function () { return close(webview) })
  webcontent.on('submit', function (dimensions) { resize(selection, dimensions); close(webview) })
  webview.loadURL('file://' + context.plugin.urlForResourceNamed('resize-panel.html').path())
}
`

function resizeBundle() {
  return buildSketchPluginBundle(
    {
      name: 'Resize',
      identifier: 'com.sketch.resize',
      commands: [{ identifier: 'main', name: 'Resize Elements', script: 'main.js', handler: 'onRun' }],
    },
    new Map([['main.js', RESIZE_PLUGIN_SCRIPT]]),
    new Map([['resize-panel.html', encoder.encode('<!doctype html><html><body><div id="root">Resize</div></body></html>')]]),
  )
}

const encoder = new TextEncoder()

function twoRectsEditor() {
  const doc = blank('Resize 5788')
  const first = node('rectangle', 10, 20, 30, 40); first.name = 'A'
  const second = node('rectangle', 100, 50, 8, 6); second.name = 'B'
  doc.nodes[first.id] = first
  doc.nodes[second.id] = second
  doc.pages[0].children = [first.id, second.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([first.id, second.id])
  return editor
}

function frameOf(editor: Editor, id: string) {
  const live = editor.state.doc.nodes[id]
  return { x: live.transform[4], y: live.transform[5], width: live.width, height: live.height }
}

function panelIdFrom(html: string) {
  const match = /var panelId=("sketch-panel-\d+")/.exec(html)
  expect(match).toBeTruthy()
  return JSON.parse(match![1]) as string
}

describe('Sketch Resize restricted local panel (#5788)', () => {
  afterEach(() => {
    for (const ed of editors.splice(0)) ed.dispose()
  })

  it('builds the sketch-module-web-view panel, resizes %w/%h expressions across layers, and closes on submit', async () => {
    const editor = twoRectsEditor()
    const [firstId, secondId] = editor.state.doc.pages[0].children as string[]
    const uis: Array<{ html: string; visible: boolean; width: number; height: number }> = []
    const run = await openPlugin(editor, resizeBundle(), {
      command: 'main',
      onUi: ui => { uis.push(ui) },
    })
    try {
      // BrowserWindow construction reaches the packaged panel UI (480x316, initially hidden).
      expect(uis).toHaveLength(1)
      expect(uis[0].width).toBe(480)
      expect(uis[0].height).toBe(316)
      expect(uis[0].visible).toBe(false)
      const panelId = panelIdFrom(uis[0].html)

      // Panel ready dispatches didFinishNavigation -> ready-to-show -> show.
      await run.deliver({ __futureoxSketchPanel: { panelId, kind: 'ready' } })
      expect(uis.some(ui => ui.visible)).toBe(true)

      // Panel submits the original width/height expressions: %w*2 and %h+5 keep x/y.
      await run.deliver({
        __futureoxSketchPanel: { panelId, kind: 'bridge', body: JSON.stringify(['submit', { width: '%w*2', height: '%h+5' }]) },
      })
      expect(frameOf(editor, firstId)).toEqual({ x: 10, y: 20, width: 60, height: 45 })
      expect(frameOf(editor, secondId)).toEqual({ x: 100, y: 50, width: 16, height: 11 })
      expect(run.notifications).toEqual(['Resized 2 layer(s)'])
      expect(editor.undo()?.status).toBe('committed')
    } finally { run.close() }
  })

  it('closes the panel on cancel without resizing and keeps the empty-selection guard', async () => {
    const editor = twoRectsEditor()
    const before = encodeDocumentBinary(editor.authoredDocument)
    const uis: Array<{ html: string }> = []
    const run = await openPlugin(editor, resizeBundle(), { command: 'main', onUi: ui => { uis.push(ui) } })
    const panelId = panelIdFrom(uis[0].html)
    await run.deliver({ __futureoxSketchPanel: { panelId, kind: 'bridge', body: JSON.stringify(['cancel']) } })
    run.close()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    expect(editor.canUndo).toBe(false)
    expect(run.notifications).toEqual([])

    // Empty selection keeps the original pre-panel guard message; no UI is opened.
    const emptyEditor = makeEditor()
    const emptyRun = await openPlugin(emptyEditor, resizeBundle(), { command: 'main' })
    expect(emptyRun.notifications).toEqual(['No layer(s) selected!'])
    emptyRun.close()
    expect(emptyEditor.canUndo).toBe(false)
  })

  it('registers the cocoascript-class delegates through the trailing-underscore selector form', async () => {
    // Pin the previously failing call: addInstanceMethodWithSelector_function_ inside
    // ObjCClass during BrowserWindow construction must register and dispatch (#5788).
    const editor = makeEditor()
    const run = await openPlugin(editor, buildSketchPluginBundle(
      { name: 'Delegate Pin', identifier: 'sketch.test.delegate-pin', commands: [{ identifier: 'run', name: 'Run', script: 'command.js', handler: 'onRun' }] },
      new Map([['command.js', `
        const EventEmitter = require('events')
        function onRun() {
          const cls = MOClassDescription.allocateDescriptionForClassWithName_superclass_('PinnedDelegate_' + NSUUID.UUID().UUIDString(), NSObject)
          cls.addInstanceMethodWithSelector_function_(NSSelectorFromString('windowWillClose:'), function () { return 42 })
          cls.addInstanceVariableWithName_typeEncoding('utils', '@')
          const DelegateClass = cls.registerClass()
          const delegate = DelegateClass.new()
          delegate.utils = NSDictionary.dictionaryWithDictionary({ marker: 'kept' })
          const panel = NSPanel.alloc().initWithContentRect_styleMask_backing_defer(NSMakeRect(0, 0, 100, 80), NSTitledWindowMask, NSBackingStoreBuffered, true)
          panel.setDelegate(delegate)
          panel.performClose(null)
          console.log(JSON.stringify({ dispatched: delegate['windowWillClose:'](null) === 42, utilsKept: String(delegate.utils.marker) === 'kept', rootSuperview: panel.contentView().superview() !== null }))
        }
      `]]),
    ))
    expect(JSON.parse(run.logs[0])).toEqual({ dispatched: true, utilsKept: true, rootSuperview: true })
    run.close()
  })
})
