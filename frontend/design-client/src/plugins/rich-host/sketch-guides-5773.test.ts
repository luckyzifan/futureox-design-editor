// Sketch Guides 2.5.2 restricted local support (#5773).
//
// The original luvmex/Sketch-Guides 9e4e93db package failed on every command
// with `PluginApiError: not a function`. Empirical probing against the
// untrusted original package located the first missing calls in SG.init:
// page.currentArtboard(), coscript.setShouldKeepAround(bool), the ruler data
// surface (verticalRulerData/horizontalRulerData/addGuideWithGuide/
// numberOfGuides/removeGuideAt/base) and layer.parentObject()/
// convertRect_toCoordinateSpace_(rect, nil) plus frame().rect() and
// NSClassFromString("MSPage"/"MSArtboardGroup"). This suite replays the same
// legacy CocoaScript call pattern with a minimal inline fixture (the original
// package is never committed) and asserts the FD guide model outcome: new
// guides keep old lines, removal is scoped to the current owner, and the
// result is undoable and survives a cold FD reopen.
import { strToU8, zipSync, strFromU8 } from 'fflate'
import { expect, test } from 'vitest'
import { Editor } from '../../engine'
import { blank, node, uid, type DesignDocument } from '../../model'
import { encodeDocumentBinary, decodeDocumentBinary } from '../../kernel/binfmt'
import { openPlugin, pluginBundleFromZip, pluginBundleFromFiles } from './index'

const MANIFEST = {
  name: 'Sketch Guides (fixture)',
  identifier: 'qa.sketch.guides.5773',
  version: '2.5.2',
  commands: [
    { name: 'Launch Control Bar', identifier: 'controlBar', handler: 'controlBar', script: 'guides.js' },
    { name: 'Top Guide', identifier: 'topGuide', handler: 'topGuide', script: 'guides.js' },
    { name: 'Right Guide', identifier: 'rightGuide', handler: 'rightGuide', script: 'guides.js' },
    { name: 'Bottom Guide', identifier: 'bottomGuide', handler: 'bottomGuide', script: 'guides.js' },
    { name: 'Left Guide', identifier: 'leftGuide', handler: 'leftGuide', script: 'guides.js' },
    { name: 'Vertically Center Guide', identifier: 'vCenterGuide', handler: 'vCenterGuide', script: 'guides.js' },
    { name: 'Horizontally Center Guide', identifier: 'hCenterGuide', handler: 'hCenterGuide', script: 'guides.js' },
    { name: 'TopBottom Guides', identifier: 'topBottomGuides', handler: 'topBottomGuides', script: 'guides.js' },
    { name: 'RightLeft Guides', identifier: 'rightLeftGuides', handler: 'rightLeftGuides', script: 'guides.js' },
    { name: 'Triple Guides', identifier: 'tripleGuides', handler: 'tripleGuides', script: 'guides.js' },
    { name: 'Remove All Guides', identifier: 'removeAllGuides', handler: 'removeAllGuides', script: 'guides.js' },
  ],
}

// Minimal inline replay of the Sketch Guides CocoaScript call pattern: the
// same SG.init flow, rect/distance helpers, ruler data calls, and top-level
// `var` command handlers as the original package's guides.js + library/common.js.
const GUIDES_PROGRAM = `
var SG = {
  extend: function (options, target) {
    var target = target || this
    for (var key in options) target[key] = options[key]
    return target
  },
}
SG.extend({
  init: function (context, command) {
    this.context = context
    this.doc = context.document
    this.docData = this.doc.documentData()
    this.page = this.doc.currentPage()
    this.artboard = this.page.currentArtboard()
    this.current = this.artboard || this.page
    this.extend(context)
    this.pluginRoot = this.scriptPath
      .stringByDeletingLastPathComponent()
      .stringByDeletingLastPathComponent()
      .stringByDeletingLastPathComponent()
    coscript.setShouldKeepAround(true)
    if (command && command == 'controlbar') {
      this.ControlBar()
      return false
    }
    switch (command) {
      case 'top-guide': this.topGuide(); break
      case 'right-guide': this.rightGuide(); break
      case 'bottom-guide': this.bottomGuide(); break
      case 'left-guide': this.leftGuide(); break
      case 'v-center-guide': this.vCenterGuide(); break
      case 'h-center-guide': this.hCenterGuide(); break
      case 'top-bottom-guides': this.topBottomGuides(); break
      case 'right-left-guides': this.rightLeftGuides(); break
      case 'triple-guides': this.tripleGuides(); break
      case 'remove-all-guides': this.removeAllGuides(); break
    }
  },
})
SG.extend({
  getRect: function (layer) {
    var rect = function () {
      if (layer.isKindOfClass(NSClassFromString('MSPage')) || layer.isKindOfClass(NSClassFromString('MSArtboardGroup'))) {
        return layer.frame().rect()
      }
      let parent = layer.parentObject()
      let relativeRect = layer.frame().rect()
      return parent.convertRect_toCoordinateSpace_(relativeRect, nil)
    }()
    return {
      x: Math.round(rect.origin.x),
      y: Math.round(rect.origin.y),
      width: Math.round(rect.size.width),
      height: Math.round(rect.size.height),
      maxX: Math.round(rect.origin.x + rect.size.width),
      maxY: Math.round(rect.origin.y + rect.size.height),
    }
  },
  getBase: function (layer) {
    var base = layer.rulerBase()
    return {
      x: Math.round(base.x.integerValue()),
      y: Math.round(base.y.integerValue()),
    }
  },
})
SG.extend({
  getDistance: function (targetRect, containerRect) {
    var containerRect = containerRect || this.getRect(this.current)
    return {
      top: targetRect.y - containerRect.y,
      right: (targetRect.x - containerRect.x) + targetRect.width,
      bottom: (targetRect.y - containerRect.y) + targetRect.height,
      left: targetRect.x - containerRect.x,
      vCenter: (targetRect.x - containerRect.x) + (targetRect.width / 2),
      hCenter: (targetRect.y - containerRect.y) + (targetRect.height / 2),
    }
  },
})
SG.extend({
  selectError: function () {
    var selection = this.selection
    if (selection.count() <= 0) {
      this.message('You need to select at least one layer, group or artboard')
      return false
    }
    if (selection.count() == 2) {
      this.message("You can't select mutiple element.")
      return false
    }
    return true
  },
  message: function (message) {
    this.doc.showMessage(message)
  },
})
SG.extend({
  checkBaseline: function () {
    var artboard = this.artboard
    var verticalBase = artboard.verticalRulerData()
    var horizontalBase = artboard.horizontalRulerData()
    if (verticalBase.base() || horizontalBase.base() !== 0) {
      verticalBase.base = 0
      horizontalBase.base = 0
    }
  },
  setInArtboard: function () {
    var selection = this.selection
    var layer = selection.firstObject()
    var targetRect = this.getRect(layer)
    var containerRect = this.getRect(this.artboard)
    return this.getDistance(targetRect, containerRect)
  },
  setNoArtboard: function () {
    var selection = this.selection
    var page = this.page
    var layer = selection.firstObject()
    var targetRect = this.getRect(layer)
    var containerRect = this.getBase(page)
    return this.getDistance(targetRect, containerRect)
  },
})
SG.extend({
  topGuide: function () {
    var inArtboard = false
    if (!this.selectError()) return
    if (inArtboard || !this.artboard) {
      this.page.verticalRulerData().addGuideWithGuide(this.setNoArtboard().top)
    } else {
      this.checkBaseline()
      this.artboard.verticalRulerData().addGuideWithGuide(this.setInArtboard().top)
    }
  },
  rightGuide: function () {
    var inArtboard = false
    if (!this.selectError()) return
    if (inArtboard || !this.artboard) {
      this.page.horizontalRulerData().addGuideWithGuide(this.setNoArtboard().right)
    } else {
      this.checkBaseline()
      this.artboard.horizontalRulerData().addGuideWithGuide(this.setInArtboard().right)
    }
  },
  bottomGuide: function () {
    var inArtboard = false
    if (!this.selectError()) return
    if (inArtboard || !this.artboard) {
      this.page.verticalRulerData().addGuideWithGuide(this.setNoArtboard().bottom)
    } else {
      this.checkBaseline()
      this.artboard.verticalRulerData().addGuideWithGuide(this.setInArtboard().bottom)
    }
  },
  leftGuide: function () {
    var inArtboard = false
    if (!this.selectError()) return
    if (inArtboard || !this.artboard) {
      this.page.horizontalRulerData().addGuideWithGuide(this.setNoArtboard().left)
    } else {
      this.checkBaseline()
      this.artboard.horizontalRulerData().addGuideWithGuide(this.setInArtboard().left)
    }
  },
  vCenterGuide: function () {
    var inArtboard = false
    if (!this.selectError()) return
    if (inArtboard || !this.artboard) {
      this.page.horizontalRulerData().addGuideWithGuide(this.setNoArtboard().vCenter)
    } else {
      this.checkBaseline()
      this.artboard.horizontalRulerData().addGuideWithGuide(this.setInArtboard().vCenter)
    }
  },
  hCenterGuide: function () {
    var inArtboard = false
    if (!this.selectError()) return
    if (inArtboard || !this.artboard) {
      this.page.verticalRulerData().addGuideWithGuide(this.setNoArtboard().hCenter)
    } else {
      this.checkBaseline()
      this.artboard.verticalRulerData().addGuideWithGuide(this.setInArtboard().hCenter)
    }
  },
  topBottomGuides: function () {
    var inArtboard = false
    if (!this.selectError()) return
    if (inArtboard || !this.artboard) {
      this.page.verticalRulerData().addGuideWithGuide(this.setNoArtboard().top)
      this.page.verticalRulerData().addGuideWithGuide(this.setNoArtboard().bottom)
    } else {
      this.checkBaseline()
      this.artboard.verticalRulerData().addGuideWithGuide(this.setInArtboard().top)
      this.artboard.verticalRulerData().addGuideWithGuide(this.setInArtboard().bottom)
    }
  },
  rightLeftGuides: function () {
    var inArtboard = false
    if (!this.selectError()) return
    if (inArtboard || !this.artboard) {
      this.page.horizontalRulerData().addGuideWithGuide(this.setNoArtboard().right)
      this.page.horizontalRulerData().addGuideWithGuide(this.setNoArtboard().left)
    } else {
      this.checkBaseline()
      this.artboard.horizontalRulerData().addGuideWithGuide(this.setInArtboard().right)
      this.artboard.horizontalRulerData().addGuideWithGuide(this.setInArtboard().left)
    }
  },
  tripleGuides: function () {
    var inArtboard = false
    if (!this.selectError()) return
    if (inArtboard || !this.artboard) {
      this.page.horizontalRulerData().addGuideWithGuide(this.setNoArtboard().right)
      this.page.horizontalRulerData().addGuideWithGuide(this.setNoArtboard().vCenter)
      this.page.horizontalRulerData().addGuideWithGuide(this.setNoArtboard().left)
    } else {
      this.checkBaseline()
      this.artboard.horizontalRulerData().addGuideWithGuide(this.setInArtboard().right)
      this.artboard.horizontalRulerData().addGuideWithGuide(this.setInArtboard().vCenter)
      this.artboard.horizontalRulerData().addGuideWithGuide(this.setInArtboard().left)
    }
  },
  removeAllGuides: function () {
    var inArtboard = false
    if (inArtboard || !this.artboard) {
      var horizontalGuideCount = this.page.horizontalRulerData().numberOfGuides()
      var verticalGuideCount = this.page.verticalRulerData().numberOfGuides()
      while (verticalGuideCount > 0) {
        this.page.verticalRulerData().removeGuideAt(0)
        verticalGuideCount = this.page.verticalRulerData().numberOfGuides()
      }
      while (horizontalGuideCount > 0) {
        this.page.horizontalRulerData().removeGuideAt(0)
        horizontalGuideCount = this.page.horizontalRulerData().numberOfGuides()
      }
    } else {
      var artboardHorizontalCount = this.artboard.horizontalRulerData().numberOfGuides()
      var artboardVerticalCount = this.artboard.verticalRulerData().numberOfGuides()
      while (artboardVerticalCount > 0) {
        this.artboard.verticalRulerData().removeGuideAt(0)
        artboardVerticalCount = this.artboard.verticalRulerData().numberOfGuides()
      }
      while (artboardHorizontalCount > 0) {
        this.artboard.horizontalRulerData().removeGuideAt(0)
        artboardHorizontalCount = this.artboard.horizontalRulerData().numberOfGuides()
      }
    }
  },
})
SG.extend({
  ControlBar: function () {
    var panel = NSPanel.alloc().init()
    panel.setStyleMask(NSTitledWindowMask + NSFullSizeContentViewWindowMask)
    panel.setBackgroundColor(NSColor.colorWithRed_green_blue_alpha(0.99, 0.99, 0.99, 1))
    panel.setTitleVisibility(NSWindowTitleHidden)
    panel.setTitlebarAppearsTransparent(true)
    panel.setFrame_display(NSMakeRect(0, 0, 720, 50), false)
    panel.setMovableByWindowBackground(true)
    panel.setHasShadow(true)
    panel.setLevel(NSFloatingWindowLevel)
    var button = NSButton.alloc().initWithFrame(NSMakeRect(100, 10, 30, 30))
    button.setImage(NSImage.alloc().initWithContentsOfURL(NSURL.fileURLWithPath(this.pluginResources + '/icons/top-guide.png')))
    button.setBordered(false)
    button.sizeToFit()
    button.setButtonType(NSMomentaryChangeButton)
    button.setCOSJSTargetFunction(function (sender) { coscript.setShouldKeepAround(false) })
    button.setAction('callAction:')
    panel.contentView().addSubview(button)
    panel.center()
    panel.makeKeyAndOrderFront(nil)
  },
})
var topGuide = function (context) { SG.init(context, 'top-guide') }
var rightGuide = function (context) { SG.init(context, 'right-guide') }
var bottomGuide = function (context) { SG.init(context, 'bottom-guide') }
var leftGuide = function (context) { SG.init(context, 'left-guide') }
var vCenterGuide = function (context) { SG.init(context, 'v-center-guide') }
var hCenterGuide = function (context) { SG.init(context, 'h-center-guide') }
var topBottomGuides = function (context) { SG.init(context, 'top-bottom-guides') }
var rightLeftGuides = function (context) { SG.init(context, 'right-left-guides') }
var tripleGuides = function (context) { SG.init(context, 'triple-guides') }
var removeAllGuides = function (context) { SG.init(context, 'remove-all-guides') }
var controlBar = function (context) { SG.init(context, 'controlbar') }
`

const PREFIX = 'Guides.sketchplugin/Contents/Sketch/'
const ENTRIES = {
  [`${PREFIX}manifest.json`]: strToU8(JSON.stringify(MANIFEST)),
  [`${PREFIX}guides.js`]: strToU8(GUIDES_PROGRAM),
}

const packaging = async (route: 'zip' | 'directory') => route === 'zip'
  ? pluginBundleFromZip(zipSync(ENTRIES))
  : pluginBundleFromFiles(Object.entries(ENTRIES).map(([name, bytes]) => ({
    name,
    webkitRelativePath: name,
    size: bytes.length,
    text: async () => strFromU8(bytes),
    arrayBuffer: async () => bytes.slice().buffer,
  })))

type GuideRow = { axis: 'x' | 'y'; position: number }
const pageGuides = (d: DesignDocument): GuideRow[] =>
  (d.pages[0].guides ?? []).map(g => ({ axis: g.axis, position: g.position }))
const frameGuides = (d: DesignDocument, id: string): GuideRow[] =>
  (d.nodes[id].guides ?? []).map(g => ({ axis: g.axis, position: g.position }))

function pageDocument(): DesignDocument {
  const d = blank('Guides fixture')
  d.schemaVersion = 38
  d.pages[0].guides = [
    { id: 'seed-x', axis: 'x', position: 7 },
    { id: 'seed-y', axis: 'y', position: 9 },
  ]
  const rect = node('rectangle', 20, 30, 80, 40)
  d.nodes[rect.id] = rect
  d.pages[0].children = [rect.id]
  return d
}

function frameDocument(): { d: DesignDocument; frameId: string; rectId: string } {
  const d = blank('Guides frame fixture')
  d.schemaVersion = 38
  const frame = node('frame', 200, 100, 300, 220)
  const rect = node('rectangle', 40, 40, 80, 40)
  d.nodes[frame.id] = frame
  d.nodes[rect.id] = rect
  frame.children = [rect.id]
  d.pages[0].children = [frame.id]
  d.pages[0].guides = [{ id: 'seed-x', axis: 'x', position: 7 }]
  return { d, frameId: frame.id, rectId: rect.id }
}

const single = async (d: DesignDocument, route: 'zip' | 'directory', command: string) => {
  const editor = new Editor(d)
  const bundle = await packaging(route)
  let run: Awaited<ReturnType<typeof openPlugin>> | undefined
  try {
    editor.select(d.pages[0].children)
    run = await openPlugin(editor, bundle, { command })
    try { await new Promise(r => setTimeout(r, 20)) } finally { run.close() }
    return editor
  } catch (error) {
    editor.dispose()
    throw error
  }
}

const sorted = (rows: GuideRow[]) => [...rows]
  .sort((a, b) => (a.axis === b.axis ? a.position - b.position : a.axis < b.axis ? -1 : 1))
  .map(r => `${r.axis}:${r.position}`)

for (const route of ['zip', 'directory'] as const) {
  test(`page-scope guide commands preserve old guides and land on FD page guides (${route})`, async () => {
    const d = pageDocument()
    const editor = await single(d, route, 'topGuide')
    try {
      expect(sorted(pageGuides(editor.authoredDocument))).toEqual(['x:7', 'y:9', 'y:30'])
      editor.dispose()
    } catch (error) { editor.dispose(); throw error }
  })
}

test('page-scope guide commands preserve old guides and land on FD page guides', async () => {
  // One editor per command, seeded with the issue's existing x=7 / y=9 guides.
  const expectations: Record<string, string[]> = {
    topGuide: ['x:7', 'y:9', 'y:30'],
    rightGuide: ['x:7', 'x:100', 'y:9'],
    bottomGuide: ['x:7', 'y:9', 'y:70'],
    leftGuide: ['x:7', 'x:20', 'y:9'],
    vCenterGuide: ['x:7', 'x:60', 'y:9'],
    hCenterGuide: ['x:7', 'y:9', 'y:50'],
    topBottomGuides: ['x:7', 'y:9', 'y:30', 'y:70'],
    rightLeftGuides: ['x:7', 'x:20', 'x:100', 'y:9'],
    tripleGuides: ['x:7', 'x:20', 'x:60', 'x:100', 'y:9'],
  }
  for (const [command, want] of Object.entries(expectations)) {
    const editor = await single(pageDocument(), 'zip', command)
    try {
      expect(sorted(pageGuides(editor.authoredDocument))).toEqual(want)
    } finally { editor.dispose() }
  }
})

test('removeAllGuides clears only the page scope and keeps other pages', async () => {
  const d = pageDocument()
  d.pages.push({ id: uid(), name: 'Other page', children: [], background: '#f5f5f5', guides: [{ id: 'other-y', axis: 'y', position: 3 }] })
  const editor = await single(d, 'zip', 'removeAllGuides')
  try {
    expect(editor.authoredDocument.pages[0].guides ?? []).toEqual([])
    expect(editor.authoredDocument.pages[1].guides ?? []).toEqual([{ id: 'other-y', axis: 'y', position: 3 }])
  } finally { editor.dispose() }
})

test('artboard-scope guides land on the frame with positions relative to the frame origin', async () => {
  const { d, frameId, rectId } = frameDocument()
  const editor = new Editor(d)
  const bundle = await packaging('zip')
  let run: Awaited<ReturnType<typeof openPlugin>> | undefined
  try {
    editor.select([rectId])
    run = await openPlugin(editor, bundle, { command: 'tripleGuides' })
    try { await new Promise(r => setTimeout(r, 20)) } finally { run.close() }
    expect(sorted(frameGuides(editor.authoredDocument, frameId))).toEqual(['x:40', 'x:80', 'x:120'])
    expect(sorted(pageGuides(editor.authoredDocument))).toEqual(['x:7'])
  } finally { run?.close(); editor.dispose() }
})

test('artboard removeAllGuides clears only the frame scope and keeps page guides', async () => {
  const { d, frameId, rectId } = frameDocument()
  const editor = new Editor(d)
  const bundle = await packaging('zip')
  let run: Awaited<ReturnType<typeof openPlugin>> | undefined
  try {
    editor.select([rectId])
    run = await openPlugin(editor, bundle, { command: 'removeAllGuides' })
    try { await new Promise(r => setTimeout(r, 20)) } finally { run.close() }
    expect(frameGuides(editor.authoredDocument, frameId)).toEqual([])
    expect(sorted(pageGuides(editor.authoredDocument))).toEqual(['x:7'])
  } finally { run?.close(); editor.dispose() }
})

test('empty and multi selections report instead of adding guides', async () => {
  const empty = pageDocument()
  const emptyEditor = new Editor(empty)
  try {
    const run = await openPlugin(emptyEditor, await packaging('zip'), { command: 'topGuide' })
    try { await new Promise(r => setTimeout(r, 20)) } finally { run.close() }
    expect(sorted(pageGuides(emptyEditor.authoredDocument))).toEqual(['x:7', 'y:9'])
  } finally { emptyEditor.dispose() }

  const multi = pageDocument()
  const second = node('rectangle', 150, 160, 30, 30)
  multi.nodes[second.id] = second
  multi.pages[0].children.push(second.id)
  const multiEditor = new Editor(multi)
  try {
    multiEditor.select(multi.pages[0].children)
    const run = await openPlugin(multiEditor, await packaging('zip'), { command: 'topGuide' })
    try { await new Promise(r => setTimeout(r, 20)) } finally { run.close() }
    expect(sorted(pageGuides(multiEditor.authoredDocument))).toEqual(['x:7', 'y:9'])
  } finally { multiEditor.dispose() }
})

test('guide changes are undoable, redoable and survive a cold FD reopen', async () => {
  const d = pageDocument()
  const editor = await single(d, 'zip', 'topGuide')
  try {
    const afterBytes = encodeDocumentBinary(editor.authoredDocument)
    expect(sorted(pageGuides(editor.authoredDocument))).toEqual(['x:7', 'y:9', 'y:30'])
    editor.undo()
    expect(sorted(pageGuides(editor.authoredDocument))).toEqual(['x:7', 'y:9'])
    editor.redo()
    expect(sorted(pageGuides(editor.authoredDocument))).toEqual(['x:7', 'y:9', 'y:30'])
    const cold = decodeDocumentBinary(afterBytes) as DesignDocument
    expect(encodeDocumentBinary(cold)).toEqual(afterBytes)
    expect(sorted(cold.pages[0].guides ?? [])).toEqual(['x:7', 'y:9', 'y:30'])
  } finally { editor.dispose() }
})

test('other open editors are untouched by guide changes', async () => {
  const d = pageDocument()
  const editor = new Editor(d)
  const other = new Editor(blank('Other'))
  const otherBefore = encodeDocumentBinary(other.authoredDocument)
  let run: Awaited<ReturnType<typeof openPlugin>> | undefined
  try {
    editor.select(editor.authoredDocument.pages[0].children)
    run = await openPlugin(editor, await packaging('zip'), { command: 'tripleGuides' })
    try { await new Promise(r => setTimeout(r, 20)) } finally { run.close() }
    expect(sorted(pageGuides(editor.authoredDocument))).toEqual(['x:7', 'x:20', 'x:60', 'x:100', 'y:9'])
    expect(encodeDocumentBinary(other.authoredDocument)).toEqual(otherBefore)
  } finally { run?.close(); editor.dispose(); other.dispose() }
})

test('controlBar fails closed with an explicit native UI error', async () => {
  const editor = new Editor(pageDocument())
  let code = ''
  let message = ''
  try {
    const run = await openPlugin(editor, await packaging('zip'), { command: 'controlBar' })
    try { await new Promise(r => setTimeout(r, 20)) } finally { run.close() }
  } catch (error) {
    code = (error as { code?: string }).code ?? ''
    message = (error as Error).message
  } finally { editor.dispose() }
  expect(code).toBe('unsupported_api')
  expect(message).toContain('setCOSJSTargetFunction')
})

test('rotated ancestors are rejected instead of silently misplacing guides', async () => {
  const d = blank('Rotated fixture')
  d.schemaVersion = 38
  const group = node('group', 100, 100, 200, 200)
  group.transform = [0, 1, -1, 0, 100, 100]
  const rect = node('rectangle', 120, 120, 40, 40)
  d.nodes[group.id] = group
  d.nodes[rect.id] = rect
  group.children = [rect.id]
  d.pages[0].children = [group.id]
  const editor = new Editor(d)
  let code = ''
  let message = ''
  try {
    editor.select([rect.id])
    const run = await openPlugin(editor, await packaging('zip'), { command: 'topGuide' })
    try { await new Promise(r => setTimeout(r, 20)) } finally { run.close() }
  } catch (error) {
    code = (error as { code?: string }).code ?? ''
    message = (error as Error).message
  } finally { editor.dispose() }
  expect(code).toBe('unsupported_api')
  expect(message).toContain('rotated ancestors')
})

for (const route of ['zip', 'directory'] as const) {
  for (const scenario of ['scale', 'mirror', 'owner-scale'] as const) {
    test(`axis-aligned ancestor guide coordinates or explicit owner rejection (${route}/${scenario})`, async () => {
      const d = blank('Axis-aligned rulers')
      d.schemaVersion = 38
      const frame = node('frame', 100, 100, 400, 300)
      const group = node('group', 40, 50, 200, 120)
      const rect = node('rectangle', 20, 30, 80, 40)
      if (scenario === 'scale') group.transform = [2, 0, 0, 1.5, 40, 50]
      if (scenario === 'mirror') group.transform = [-1, 0, 0, 1, 160, 50]
      if (scenario === 'owner-scale') frame.transform = [2, 0, 0, 2, 100, 100]
      group.children = [rect.id]
      frame.children = [group.id]
      for (const n of [frame, group, rect]) d.nodes[n.id] = n
      d.pages[0].children = [frame.id]
      const editor = new Editor(d)
      try {
        editor.select([rect.id])
        const before = encodeDocumentBinary(editor.authoredDocument)
        const bundle = await packaging(route)
        if (scenario === 'owner-scale') {
          await expect(openPlugin(editor, bundle, { command: 'leftGuide' })).rejects.toThrow('scaled or mirrored artboard owner')
          expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
          return
        }
        const run = await openPlugin(editor, bundle, { command: 'tripleGuides' })
        run.close()
        const want = scenario === 'scale' ? ['x:80', 'x:160', 'x:240'] : ['x:60', 'x:100', 'x:140']
        expect(sorted(frameGuides(editor.authoredDocument, frame.id))).toEqual(want)
        const after = encodeDocumentBinary(editor.authoredDocument)
        editor.undo()
        expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
        editor.redo()
        expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(after)
      } finally { editor.dispose() }
    })
  }
}
