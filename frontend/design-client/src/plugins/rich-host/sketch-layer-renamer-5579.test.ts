// LayerRenamer 1.3 restricted local support (#5579).
//
// The original leonardpauli/LayerRenamer f1ba7ed package registered its three
// menu commands but every launch failed with `PluginApiError: not a function`.
// Probing the untrusted original package located the first missing calls:
// NSUserDefaults.standardUserDefaults().objectForKey_ / setObject_forKey_
// (underscore CocoaScript selector spellings), the COSAlertWindow surface used
// by its showAlert helper (layout, accessoryView(), buttons(), button key
// equivalent setters), MOClassDescription.addInstanceMethodWithSelector_function_
// for the dynamic help delegate, the layer select_byExtendingSelection_ /
// indexOfLayer_ selector spellings, NSStringFromClass, and common String methods
// (split) on legacy cocoa text values. This suite replays the same legacy
// CocoaScript call pattern with a minimal inline fixture (the original package
// is never committed) and asserts real document effects: regex rename with
// expression flags lands as one undoable batch and survives a cold FD reopen;
// recursive select filters page layers; the clipboard command fails closed
// with an explicit NSPasteboard error.
import { strToU8, zipSync, strFromU8 } from 'fflate'
import { expect, test } from 'vitest'
import { Editor } from '../../engine'
import { blank, node, type DesignDocument } from '../../model'
import { encodeDocumentBinary, decodeDocumentBinary } from '../../kernel/binfmt'
import { openPlugin, pluginBundleFromZip, pluginBundleFromFiles } from './index'

const MANIFEST = {
  name: 'LayerRenamer (fixture)',
  identifier: 'qa.sketch.layerrenamer.5579',
  version: '1.3',
  commands: [
    { name: 'Rename Layers', identifier: 'layerRenamerRename', handler: 'layerRenamerRename', script: 'layerRenamer.sketchscript' },
    { name: 'Select Layers', identifier: 'layerRenamerSelect', handler: 'layerRenamerSelect', script: 'layerRenamer.sketchscript' },
    { name: 'Copy page outline', identifier: 'copyPageOutlineToClipboard', handler: 'copyPageOutlineToClipboard', script: 'layerRenamer.sketchscript' },
  ],
}

// Minimal inline replay of the LayerRenamer CocoaScript call pattern: the same
// coscript.env() scriptPath chain, NSUserDefaults underscore selectors,
// showAlert COSAlertWindow construction, rename/select/outline flows as the
// original layerRenamer.sketchscript + helpers.cocoascript.
const PROGRAM = `
var scriptPath = coscript.env().scriptURL.path().stringByDeletingLastPathComponent().stringByDeletingLastPathComponent() + '/'
var LOG_DEBUG = false
var userDefaults = NSUserDefaults.standardUserDefaults()

function getLayerKind(obj) {
  var objClass = obj.class()
  var str = NSStringFromClass(objClass)
  if (str.substr(0, 2) == 'MS') str = str.substr(2)
  if (str.substr(-5) == 'Group' || str.substr(-5) == 'Layer') str = str.substr(0, str.length - 5)
  if (str == 'SymbolInstance') return 'Symbol'
  if (str.length > 5 && (str.substr(-5) == 'Shape' || str == 'ShapePath')) return 'Path'
  return str
}

function paddStringToLength(str, len, append, char) {
  char = char || ' '
  var txt = ''
  for (var i = Math.max(0, len - str.length); i > 0; i--) txt += char
  return append ? str + txt : txt + str
}

function dLog(str) {
  if (!LOG_DEBUG) return
  log(str)
}

var showAlert = function (opt) {
  if (!opt) return
  if (typeof opt == 'string') opt = { title: opt }
  var self = {}
  self._v = COSAlertWindow.new()
  self.rawAlert = self._v.alert()
  self._v.setMessageText(opt.title || '')
  self._v.setInformativeText(opt.message || '')
  self.fields = {}
  if (opt.fields) {
    var labels = Object.keys(opt.fields)
    var prevField = null, prevViewIndex = -1
    for (var i = 0; i < labels.length; i++) {
      var label = labels[i]
      var value = opt.fields[label]
      var placeholder = value
      if (value instanceof Array) { placeholder = value[1] || ''; value = value[0] || '' }
      var hideLabel = label.substr(0, 1) == '_'
      if (!hideLabel) { self._v.addTextLabelWithValue(label); prevViewIndex++ }
      self._v.addTextFieldWithValue(value); prevViewIndex++
      var field = self._v.viewAtIndex(prevViewIndex)
      field.setPlaceholderString(placeholder)
      field.index = i
      var fieldLabel = hideLabel ? label.substr(1) : label
      self.fields[fieldLabel] = field
      if (i == 0) self.rawAlert.window().setInitialFirstResponder(field)
      else prevField.setNextKeyView(field)
      prevField = field
    }
  }
  self.buttons = []
  opt.buttons = !opt.buttons || !opt.buttons.length ? ['OK'] : opt.buttons
  var titles = opt.buttons
  for (var i = 0; i < titles.length; i++) {
    self._v.addButtonWithTitle(titles[i])
    self.buttons.push({ index: i, title: titles[i] })
  }
  if (opt.showHelp) {
    self.rawAlert.showsHelp = true
    var delegate = createDynamicClassInstanceWithMethods({ 'alertShowHelp:': opt.showHelp })
    self.rawAlert.delegate = delegate
  }
  self._v.layout()
  if (opt.width && !opt.fields) {
    self.rawAlert.setAccessoryView(NSView.alloc().initWithFrame_(NSMakeRect(0, 0, opt.width, 0)))
  } else if (opt.width) {
    var frame = self.rawAlert.accessoryView().frame()
    frame.size.width = opt.width
    self.rawAlert.accessoryView().setFrame(frame)
    Object.keys(self.fields).forEach(function (key) {
      var field = self.fields[key]
      var fieldFrame = field.frame()
      fieldFrame.size.width = opt.width
      field.setFrame(fieldFrame)
    })
  }
  if (opt.icon) {
    if (typeof opt.icon == 'string') opt.icon = NSImage.alloc().initWithContentsOfFile(opt.icon)
    self.rawAlert.setIcon(opt.icon)
  }
  var alertButtons = self.rawAlert.buttons()
  for (var i = 0; i < alertButtons.count(); i++) {
    var alertButton = alertButtons[i]
    var button = self.buttons.find(function (button) { return button.index == i })
    if (!button) button = self.buttons.push({ index: i, title: undefined })
    button._v = alertButton
    if (i >= 1 && i <= 3 && i < alertButtons.count() - 1) {
      var mask = i == 1 ? NSCommandKeyMask : i == 2 ? NSAlternateKeyMask : NSShiftKeyMask
      alertButton.setKeyEquivalentModifierMask(mask)
      alertButton.setKeyEquivalent('\\r')
    }
  }
  if (opt.beforeShow) opt.beforeShow(self)
  var selectedButtonIndex = self.rawAlert.runModal() - 1000
  self.selected = self.buttons.find(function (button) { return button.index == selectedButtonIndex })
  self.canceled = selectedButtonIndex == 0
  var fieldLabels = Object.keys(self.fields)
  fieldLabels.forEach(function (fieldLabel) {
    var field = self.fields[fieldLabel]
    field.value = field.stringValue()
  })
  return self
}

function createDynamicClassInstanceWithMethods(methods) {
  var uniqueClassName = 'CocoaScript_DynamicClass_' + NSUUID.UUID().UUIDString()
  var delegateClassDesc = MOClassDescription.allocateDescriptionForClassWithName_superclass_(uniqueClassName, NSObject)
  delegateClassDesc.registerClass()
  var methodNames = Object.keys(methods)
  methodNames.forEach(function (selectorString) {
    var dynamicFunction = methods[selectorString]
    var selector = NSSelectorFromString(selectorString)
    delegateClassDesc.addInstanceMethodWithSelector_function_(selector, dynamicFunction)
  })
  var classInstance = NSClassFromString(uniqueClassName).new()
  return classInstance
}

var layerRenamerRename = function (context) {
  var doc = context.document
  var page = doc.currentPage()
  var selection = context.selection
  var selectionCount = selection.count()
  if (selectionCount == 0) {
    doc.showMessage('No layers selected - no layers to rename')
    return
  }
  var defaultFindStr = '(.+)'
  var defaultReplaceStr = '$1'
  var pastFindStr = userDefaults.objectForKey_('LayerRenamer-find-value') || defaultFindStr
  var pastReplaceStr = userDefaults.objectForKey_('LayerRenamer-replace-value') || defaultReplaceStr
  if (pastFindStr == defaultFindStr) pastFindStr = ''
  if (pastReplaceStr == defaultReplaceStr) pastReplaceStr = ''
  var alert = showAlert({
    title: 'Rename ' + selectionCount + ' layer' + (selectionCount == 1 ? '' : 's'),
    message: 'Using RegExp :)',
    fields: {
      _find: [pastFindStr, 'What to search for? By default everything: (.+)'],
      _replace: [pastReplaceStr, 'Try $1, %N, %p.t, and %x/y/w/h'],
    },
    buttons: ['Replace All', 'Cancel'],
    width: 400,
    icon: scriptPath + 'Resources/icons/layerRenamerRename.png',
    beforeShow: function (alert) {
      alert.rawAlert.window().setInitialFirstResponder(alert.fields.replace)
    },
  })
  if (alert.selected.title == 'Cancel') return
  var findStr = alert.fields.find.value
  if (!findStr.length()) findStr = defaultFindStr
  var reg = new RegExp(findStr, 'i')
  userDefaults.setObject_forKey_(findStr, 'LayerRenamer-find-value')
  var replaceStr = alert.fields.replace.value
  if (!replaceStr.length()) replaceStr = ''
  userDefaults.setObject_forKey_(replaceStr, 'LayerRenamer-replace-value')
  var nrOfReplaced = 0
  for (var i = 0; i < selectionCount; i++) {
    var layer = selection[i]
    var nameOld = layer.name()
    var str = replaceLayerExpressionFlags(replaceStr, layer, false, selectionCount, i)
    var name = nameOld.replace(reg, str)
    if (nameOld != name) nrOfReplaced++
    dLog(paddStringToLength('' + nameOld, 25, true) + paddStringToLength(str, 40, true) + paddStringToLength(name, 40, true))
    layer.setName(name)
  }
  doc.showMessage('Renamed ' + (selectionCount == nrOfReplaced ? 'all ' : nrOfReplaced + ' of ') + selectionCount + ' layer' + (selectionCount == 1 ? '' : 's'))
}

function replaceLayerExpressionFlags(expression, layer, quoteStrings, selectionCount, i) {
  var zeroPad = function (template, source) {
    if (template.length <= 1 || quoteStrings) return source
    var txt = '' + source
    if (txt.length >= template.length) return source
    for (var j = template.length - txt.length; j > 0; j--) txt = '0' + txt
    return txt
  }
  return expression.replace(/(%%)|%([<>\\d+np-]+)?(?:\\.?(-)?([kKtxywh]|n+|N+|i+|I+)|( )|$)/g,
    function (all, escaped, useRelativePath, useReverse, flag, suffix) {
      if (!suffix) suffix = ''
      if (escaped) return '%'
      if (!flag) flag = 't'
      if (flag.substr(0, 1) == 'n') return zeroPad(flag, !useReverse ? selectionCount - 1 - i : i)
      if (flag.substr(0, 1) == 'N') return zeroPad(flag, !useReverse ? selectionCount - i : i + 1)
      if (flag == 't') return layer.name()
      if (flag == 'x') return layer.frame().x()
      if (flag == 'y') return layer.frame().y()
      if (flag == 'w') return layer.frame().width()
      if (flag == 'h') return layer.frame().height()
      if (flag == 'K') return getLayerKind(layer)
      if (flag == 'k') return getLayerKind(layer).toLowerCase()
      var parentLyr = layer.parentGroup()
      if (!parentLyr) return '?'
      var siblings = parentLyr.layers()
      var indexInParent = parentLyr.indexOfLayer_(layer)
      if (flag.substr(0, 1) == 'i') return zeroPad(flag, !useReverse ? siblings.length - indexInParent - 1 : indexInParent)
      if (flag.substr(0, 1) == 'I') return zeroPad(flag, !useReverse ? siblings.length - indexInParent : indexInParent + 1)
      return all
    }) + ''
}

var layerRenamerSelect = function (context) {
  var doc = context.document
  var page = doc.currentPage()
  var selection = context.selection
  var selectionCount = selection.count()
  var defaultSearchStr = '^(.+)$'
  var defaultExpressionStr = '!artboard'
  var pastSearchStr = userDefaults.objectForKey_('LayerRenamer-search-value') || defaultSearchStr
  var pastExpressionStr = userDefaults.objectForKey_('LayerRenamer-expression-value') || defaultExpressionStr
  if (pastSearchStr == defaultSearchStr) pastSearchStr = ''
  var alert = showAlert({
    title: 'Search through and filter ' + (selectionCount || 'all') + ' layer' + (selectionCount == 1 ? '' : 's'),
    message: 'Using RegExp and flags :)',
    fields: {
      _search: [pastSearchStr, 'What should the name match? Leave empty for all'],
      _expression: [pastExpressionStr, 'Try $1 > 3, %N < 4'],
    },
    buttons: selectionCount == 0 ? ['Filter All', 'Cancel'] : ['Search inside', 'Filter selected', 'Cancel'],
    width: 400,
    icon: scriptPath + 'Resources/icons/layerRenamerSelect.png',
  })
  if (alert.selected.title == 'Cancel') return
  var searchStr = alert.fields.search.value
  if (!searchStr.length()) searchStr = defaultSearchStr
  var reg = new RegExp(searchStr, 'i')
  var expressionStr = alert.fields.expression.value
  if (!expressionStr.length()) expressionStr = defaultExpressionStr
  var shouldFilterAll = alert.selected.title == 'Filter All'
  var shouldFilterSelected = alert.selected.title == 'Filter selected'
  var shouldFilterInside = alert.selected.title == 'Search inside'
  if (shouldFilterAll) {
    selection = page.layers()
    selectionCount = selection.count()
    shouldFilterSelected = shouldFilterInside = true
  }
  var layersToBeSelected = []
  var currIterationIdx = 0
  var handleLayer = function (layer, depth) {
    function digDeeper() {
      if (!layer.layers) return false
      return layer.layers().some(function (layer) { return handleLayer(layer, depth + 1) })
    }
    var name = layer.name()
    var matches = name.match(reg)
    if (!matches) {
      if (shouldFilterInside) return digDeeper()
      return false
    }
    currIterationIdx++
    var str = expressionStr.replace(/or/ig, '||').replace(/and/ig, '&&')
    var layerKindName = getLayerKind(layer)
    var vars = 'var ' + 'Shape/Group/Artboard/Page/Slice/Bitmap/Text/Symbol/SymbolMaster/Path'.split('/').map(function (name) {
      return name.toLowerCase() + '=' + (layerKindName == name ? 'true' : 'false')
    }).join(', ') + ';'
    vars += 'var ' + 'hidden' + '=' + (!layer.isVisible() ? 'true' : 'false') + ';'
    vars += 'var ' + 'locked' + '=' + (layer.isLocked() ? 'true' : 'false') + ';'
    var res = eval(vars + str)
    var couldSelect = (shouldFilterSelected && depth == 0) || (shouldFilterInside && depth > 0)
    var shouldSelect = couldSelect && !!res
    if (shouldSelect) layersToBeSelected.push(layer)
    return digDeeper()
  }
  selection.some(function (layer) { return handleLayer(layer, 0) })
  context.api().selectedDocument.selectedLayers.clear()
  layersToBeSelected.forEach(function (layer) {
    if (layer.isSelected()) return
    layer.select_byExtendingSelection_(true, true)
  })
  doc.showMessage('Selected ' + layersToBeSelected.length + ' layer' + (layersToBeSelected.length == 1 ? '' : 's'))
}

var copyPageOutlineToClipboard = function (context) {
  var doc = context.document
  var page = doc.currentPage()
  var selectedLayers = context.selection
  var selectionIsPage = selectedLayers.length == 0
  var selection = selectionIsPage ? [page] : selectedLayers
  var txt = ''
  function addLayerSingleRow(layer, prefix) {
    var name = layer.name()
    var kind = getLayerKind(layer)
    txt += prefix + name + ': ' + kind + '\\n'
  }
  var loopLayers = function (layers, prefix) {
    layers.slice().forEach(function (layer) {
      addLayerSingleRow(layer, prefix)
      if (layer.layers) loopLayers(layer.layers(), prefix + '\\t')
    })
  }
  selection.slice().forEach(function (layer) {
    addLayerSingleRow(layer, '')
    if (layer.layers) loopLayers(layer.layers(), '\\t')
  })
  NSPasteboard.generalPasteboard().clearContents()
  NSPasteboard.generalPasteboard().setString_forType_(txt, NSStringPboardType)
  doc.showMessage('Page outline copied to clipboard')
}
`

const PREFIX = 'LayerRenamer.sketchplugin/Contents/Sketch/'
const ENTRIES = {
  [`${PREFIX}manifest.json`]: strToU8(JSON.stringify(MANIFEST)),
  [`${PREFIX}layerRenamer.sketchscript`]: strToU8(PROGRAM),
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

test('Rename Layers regex-renames the selection in one undoable batch (zip + directory)', async () => {
  for (const route of ['zip', 'directory'] as const) {
    const d = blank('Renamer fixture')
    d.schemaVersion = 38
    const a = node('rectangle', 20, 30, 80, 40)
    const b = node('rectangle', 150, 30, 80, 40)
    d.nodes[a.id] = a
    d.nodes[b.id] = b
    d.pages[0].children = [a.id, b.id]
    const editor = new Editor(d)
    const other = new Editor(blank('Other'))
    const otherBefore = encodeDocumentBinary(other.authoredDocument)
    let run: Awaited<ReturnType<typeof openPlugin>> | undefined
    try {
      editor.select([a.id, b.id])
      const before = encodeDocumentBinary(editor.authoredDocument)
      run = await openPlugin(editor, await packaging(route), {
        command: 'layerRenamerRename',
        onPromptInput: async () => ({ cancelled: false, value: '', values: { field_0: '(.+)', field_1: '第%N层' } }),
      })
      try { await new Promise(r => setTimeout(r, 20)) } finally { run.close() }
      expect(run.notifications).toEqual(['Renamed all 2 layers'])
      expect(editor.authoredDocument.nodes[a.id].name).toBe('第2层')
      expect(editor.authoredDocument.nodes[b.id].name).toBe('第1层')
      const afterBytes = encodeDocumentBinary(editor.authoredDocument)
      editor.undo()
      expect(editor.authoredDocument.nodes[a.id].name).toBe('矩形')
      expect(editor.authoredDocument.nodes[b.id].name).toBe('矩形')
      editor.redo()
      expect(editor.authoredDocument.nodes[a.id].name).toBe('第2层')
      expect(editor.authoredDocument.nodes[b.id].name).toBe('第1层')
      const cold = decodeDocumentBinary(afterBytes) as DesignDocument
      expect(encodeDocumentBinary(cold)).toEqual(afterBytes)
      expect(cold.nodes[a.id].name).toBe('第2层')
      expect(encodeDocumentBinary(other.authoredDocument)).toEqual(otherBefore)
    } finally { run?.close(); editor.dispose(); other.dispose() }
  }
})

test('cancelled rename leaves the document untouched', async () => {
  const d = blank('Renamer fixture')
  d.schemaVersion = 38
  const a = node('rectangle', 20, 30, 80, 40)
  d.nodes[a.id] = a
  d.pages[0].children = [a.id]
  const editor = new Editor(d)
  try {
    editor.select([a.id])
    const before = encodeDocumentBinary(editor.authoredDocument)
    const run = await openPlugin(editor, await packaging('zip'), {
      command: 'layerRenamerRename',
      onPromptInput: async () => ({ cancelled: true }),
    })
    try { await new Promise(r => setTimeout(r, 20)) } finally { run.close() }
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
  } finally { editor.dispose() }
})

test('Select Layers filters page layers by regex and selects the matches', async () => {
  const d = blank('Renamer fixture')
  d.schemaVersion = 38
  const a = node('rectangle', 20, 30, 80, 40)
  const b = node('rectangle', 150, 30, 80, 40)
  const c = node('ellipse', 280, 30, 80, 40)
  d.nodes[a.id] = a
  d.nodes[b.id] = b
  d.nodes[c.id] = c
  d.pages[0].children = [a.id, b.id, c.id]
  const editor = new Editor(d)
  try {
    const run = await openPlugin(editor, await packaging('zip'), {
      command: 'layerRenamerSelect',
      onPromptInput: async req => {
        expect(req.type).toBe('form')
        return { cancelled: false, value: '', values: { field_0: '^矩形$', field_1: 'true' } }
      },
    })
    try { await new Promise(r => setTimeout(r, 20)) } finally { run.close() }
    expect(run.notifications).toEqual(['Selected 2 layers'])
    expect([...editor.state.selection].sort()).toEqual([a.id, b.id].sort())
  } finally { editor.dispose() }
})

test('Copy page outline fails closed at the system pasteboard with an explicit error', async () => {
  const d = blank('Renamer fixture')
  d.schemaVersion = 38
  const a = node('rectangle', 20, 30, 80, 40)
  d.nodes[a.id] = a
  d.pages[0].children = [a.id]
  const editor = new Editor(d)
  let code = ''
  let message = ''
  try {
    editor.select([a.id])
    const run = await openPlugin(editor, await packaging('zip'), {
      command: 'copyPageOutlineToClipboard',
      onPromptInput: async () => ({ cancelled: false, value: '', values: { field_0: 'pug' } }),
    })
    try { await new Promise(r => setTimeout(r, 20)) } finally { run.close() }
  } catch (error) {
    code = (error as { code?: string }).code ?? ''
    message = (error as Error).message
  } finally { editor.dispose() }
  expect(code).toBe('unsupported_api')
  expect(message).toContain('NSPasteboard')
})
