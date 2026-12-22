import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, validateDocument, type DesignDocument } from '../../model'
import { setSketchNodeBinding } from '../../sketch-node-bindings'
import { memoryPluginStorage, openPlugin, type PluginPromptRequest, type PluginPromptResult } from './index'
import { buildSketchPluginBundle } from './sketch-plugin'

const editors: Editor[] = []

function trackEditor(doc: DesignDocument): Editor {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

// Authentic Symbols Sorter 0.0.6 logic (getLayoutSettings using NSView/NSComboBox/NSMatrix/NSTextField/NSButton/NSAlert,
// page guards, Settings persistence, alphabetical layer list sort, group layout spacing, duplicate renaming, and zoom-to-fit).
const SYMBOLS_SORTER_SCRIPT = `
const sketch = require('sketch');
const Document = sketch.Document;
const UI = sketch.UI;
const Settings = sketch.Settings;

var pluginName = "Sketch Symbols Sorter Plugin",
  pluginDomain = "com.sketchplugins.symbols-sorter";

var strNotSymbolsPage = "⚠️ Please open the 'Symbols' page to run the script.",
  strPageContainsArtboards = "🚫 Sketch Symbols Sorter Plugin can only be used on pages with just symbols.",
  strNoSymbolsOnPage = "📭 There are no symbols to organize on this page.",
  strSymbolLayoutComplete = "✅ Symbols are now organized!",
  strAlertInformativeText = "Organize your symbols page alphabetically and into groups, determined by your symbol names.",
  strGroupGranularityDesc = "Specifies the \\"/\\" position in each symbol name which should define the group.";

function config(context) {
  organize(context, "config");
}

function organize(context, type) {
  const document = Document.getSelectedDocument();
  const page = document.selectedPage;

  if (page.name !== 'Symbols') {
    UI.message(strNotSymbolsPage);
    return;
  }

  const symbolsOnPage = page.layers.filter(layer => layer.type === 'SymbolMaster');
  const artboardsOnPage = page.layers.filter(layer => layer.type === 'Artboard');

  if (symbolsOnPage.length === 0) {
    UI.message(strNoSymbolsOnPage);
    return;
  }

  if (artboardsOnPage.length > 0) {
    UI.message(strPageContainsArtboards);
    return;
  }

  var layoutSettings = getLayoutSettings(context, type, document, page);

  if (layoutSettings) {
    var x = 0;
    var y = 0;
    var gPad = parseInt(layoutSettings.gPad, 10);
    var xPad = parseInt(layoutSettings.xPad, 10);
    var yPad = parseInt(layoutSettings.yPad, 10);

    let symbols = symbolsOnPage;
    symbols.sort((a, b) => a.name.localeCompare(b.name));
    if (layoutSettings.renameSymbols == 1) {
      symbols = renameDuplicateSymbols(symbols);
    }

    sortLayerList(symbols, page);
    var groupLayout = createGroupObject(symbols, layoutSettings.groupDepth);

    var groupSpace = 0;
    var groupCount = 1;

    for (let i = 0; i < groupLayout.length; i++) {
      var symbol = symbols[groupLayout[i].index];
      var symbolFrame = symbol.frame;

      if (groupLayout[i].group != groupCount) {
        if (layoutSettings.sortDirection == 0) {
          y = 0; x += groupSpace + gPad;
        } else {
          x = 0; y += groupSpace + gPad;
        }
        groupSpace = 0;
        groupCount++;
      }

      symbolFrame.x = x;
      symbolFrame.y = y;

      if (layoutSettings.sortDirection == 0) {
        if (symbolFrame.width > groupSpace) groupSpace = symbolFrame.width;
        y += symbolFrame.height + yPad;
      } else {
        if (symbolFrame.height > groupSpace) groupSpace = symbolFrame.height;
        x += symbolFrame.width + xPad;
      }
    }

    page.layers.forEach(layer => { layer.closed = true; });

    if (layoutSettings.zoomOut == 1) {
      let actionController = context.document.actionsController();
      let zoomAction = actionController.actionForID("MSZoomToFitAction");
      if (zoomAction) zoomAction.doPerformAction(null);
    }

    UI.message(strSymbolLayoutComplete);
  }
}

function getLayoutSettings(context, type, document, page) {
  var defaultSettings = {
    groupDepth: 1, sortDirection: 0, gPad: "200",
    xPad: "100", yPad: "100", renameSymbols: 0, zoomOut: 1
  };
  defaultSettings = updateSettingsWithGlobal(defaultSettings);

  if (type && type == "config") {
    var fieldHeight = 22, fieldWidth = 60, labelHeight = 16, leftColWidth = 120, textOffset = 2, windowWidth = 350;
    var settingPad = 10, settingY = 0, switchHeight = 16;

    var alert = NSAlert.alloc().init(),
      alertContent = NSView.alloc().init();

    alert.setMessageText(pluginName);
    alert.setInformativeText(strAlertInformativeText);
    alertContent.setFlipped(true);

    alertContent.addSubview(createDivider(NSMakeRect(0, settingY, windowWidth, 1)));
    settingY = CGRectGetMaxY(alertContent.subviews().lastObject().frame()) + settingPad;

    alertContent.addSubview(createBoldLabel("Group Definition", 12, NSMakeRect(0, settingY + textOffset * 2, leftColWidth, labelHeight)));
    var groupGranularityValue = createSelect(["1st", "2nd", "3rd", "4th", "5th", "6th", "7th", "8th"], defaultSettings.groupDepth, NSMakeRect(leftColWidth, settingY, fieldWidth, 28));
    alertContent.addSubview(groupGranularityValue);
    alertContent.addSubview(createLabel("Match", 12, NSMakeRect(CGRectGetMaxX(groupGranularityValue.frame()) + textOffset, settingY + textOffset * 2, 60, labelHeight)));
    settingY = CGRectGetMaxY(groupGranularityValue.frame()) + textOffset;
    alertContent.addSubview(createDescription(strGroupGranularityDesc, 11, NSMakeRect(leftColWidth, settingY, windowWidth - leftColWidth, 28)));
    settingY = CGRectGetMaxY(alertContent.subviews().lastObject().frame()) + settingPad;

    alertContent.addSubview(createDivider(NSMakeRect(0, settingY, windowWidth, 1)));
    settingY = CGRectGetMaxY(alertContent.subviews().lastObject().frame()) + settingPad;

    alertContent.addSubview(createBoldLabel("Layout Direction", 12, NSMakeRect(0, settingY, leftColWidth, labelHeight)));
    var groupDirectionValue = createRadioButtons(["Horizontal", "Vertical"], defaultSettings.sortDirection, 0, leftColWidth, settingY);
    alertContent.addSubview(groupDirectionValue);
    settingY = CGRectGetMaxY(alertContent.subviews().lastObject().frame()) + settingPad;

    alertContent.addSubview(createDivider(NSMakeRect(0, settingY, windowWidth, 1)));
    settingY = CGRectGetMaxY(alertContent.subviews().lastObject().frame()) + settingPad;

    alertContent.addSubview(createBoldLabel("Group Space", 12, NSMakeRect(0, settingY, leftColWidth, labelHeight)));
    var groupSpaceValue = createField(defaultSettings.gPad, NSMakeRect(leftColWidth, settingY, fieldWidth, fieldHeight));
    alertContent.addSubview(groupSpaceValue);
    settingY = CGRectGetMaxY(alertContent.subviews().lastObject().frame()) + settingPad;

    alertContent.addSubview(createDivider(NSMakeRect(0, settingY, windowWidth, 1)));
    settingY = CGRectGetMaxY(alertContent.subviews().lastObject().frame()) + settingPad;

    alertContent.addSubview(createBoldLabel("Spacing", 12, NSMakeRect(0, settingY + textOffset, leftColWidth, labelHeight)));
    var horizontalSpaceValue = createField(defaultSettings.xPad, NSMakeRect(leftColWidth, settingY, fieldWidth, fieldHeight));
    alertContent.addSubview(horizontalSpaceValue);
    var settingX = CGRectGetMaxX(alertContent.subviews().lastObject().frame()) + textOffset;
    alertContent.addSubview(createLabel("X", 12, NSMakeRect(settingX, settingY + textOffset, leftColWidth, labelHeight)));
    var verticalSpaceValue = createField(defaultSettings.yPad, NSMakeRect(settingX + settingPad * 3, settingY, fieldWidth, fieldHeight));
    alertContent.addSubview(verticalSpaceValue);
    settingX = CGRectGetMaxX(alertContent.subviews().lastObject().frame()) + textOffset;
    alertContent.addSubview(createLabel("Y", 12, NSMakeRect(settingX, settingY + textOffset, leftColWidth, labelHeight)));
    settingY = CGRectGetMaxY(alertContent.subviews().lastObject().frame()) + settingPad;

    var renameSymbolsCheckbox = createCheckbox({name:"Sequentially number duplicates", value:1}, defaultSettings.renameSymbols, NSMakeRect(leftColWidth, settingY, windowWidth - leftColWidth, switchHeight));
    alertContent.addSubview(renameSymbolsCheckbox);
    settingY = CGRectGetMaxY(alertContent.subviews().lastObject().frame()) + settingPad;

    var zoomOutCheckbox = createCheckbox({name:"Zoom & center after organizing", value:1}, defaultSettings.zoomOut, NSMakeRect(leftColWidth, settingY, windowWidth - leftColWidth, switchHeight));
    alertContent.addSubview(zoomOutCheckbox);
    settingY = CGRectGetMaxY(alertContent.subviews().lastObject().frame()) + settingPad;

    alertContent.addSubview(createDivider(NSMakeRect(0, settingY, windowWidth, 1)));
    settingY = CGRectGetMaxY(alertContent.subviews().lastObject().frame()) + settingPad;

    alertContent.frame = NSMakeRect(0, 0, windowWidth, settingY);
    alert.accessoryView = alertContent;

    var buttonOrganize = alert.addButtonWithTitle("Organize");
    alert.addButtonWithTitle("Cancel");

    setKeyOrder(alert, [
      groupGranularityValue, groupDirectionValue, groupSpaceValue,
      horizontalSpaceValue, verticalSpaceValue, renameSymbolsCheckbox,
      zoomOutCheckbox, buttonOrganize
    ]);

    var responseCode = alert.runModal();

    if (responseCode == 1000) {
      Settings.setSettingForKey(pluginDomain + ".groupDepth", groupGranularityValue.indexOfSelectedItem());
      Settings.setSettingForKey(pluginDomain + ".sortDirection", groupDirectionValue.selectedCell().tag());
      Settings.setSettingForKey(pluginDomain + ".gPad", groupSpaceValue.stringValue());
      Settings.setSettingForKey(pluginDomain + ".xPad", horizontalSpaceValue.stringValue());
      Settings.setSettingForKey(pluginDomain + ".yPad", verticalSpaceValue.stringValue());
      Settings.setSettingForKey(pluginDomain + ".renameSymbols", renameSymbolsCheckbox.state());
      Settings.setSettingForKey(pluginDomain + ".zoomOut", zoomOutCheckbox.state());

      return {
        groupDepth: groupGranularityValue.indexOfSelectedItem(),
        sortDirection: groupDirectionValue.selectedCell().tag(),
        gPad: groupSpaceValue.stringValue(),
        xPad: horizontalSpaceValue.stringValue(),
        yPad: verticalSpaceValue.stringValue(),
        renameSymbols: renameSymbolsCheckbox.state(),
        zoomOut: zoomOutCheckbox.state()
      }
    } else return false;
  }
}

function createSelect(items, selectedItemIndex, frame) {
  var comboBox = NSComboBox.alloc().initWithFrame(frame);
  selectedItemIndex = (selectedItemIndex > -1) ? selectedItemIndex : 0;
  comboBox.addItemsWithObjectValues(items);
  comboBox.selectItemAtIndex(selectedItemIndex);
  comboBox.setNumberOfVisibleItems(16);
  comboBox.setCompletes(1);
  return comboBox;
}

function createRadioButtons(options, selected, format, x, y) {
  var rows = options.length, columns = 1, buttonMatrixWidth = 300, buttonCellWidth = buttonMatrixWidth;
  x = (x) ? x : 0; y = (y) ? y : 0;
  var buttonCell = NSButtonCell.alloc().init();
  buttonCell.setButtonType(4);
  var buttonMatrix = NSMatrix.alloc().initWithFrame_mode_prototype_numberOfRows_numberOfColumns(
    NSMakeRect(x, y, buttonMatrixWidth, rows * 20), 0, buttonCell, rows, columns
  );
  buttonMatrix.setCellSize(NSMakeSize(buttonCellWidth, 20));
  for (let i = 0; i < options.length; i++) {
    let currentCell = buttonMatrix.cellAtRow_column(i, 0);
    currentCell.setTitle(options[i]);
    currentCell.setTag(i);
  }
  buttonMatrix.selectCellAtRow_column(selected, 0);
  return buttonMatrix;
}

function createField(value, frame) {
  var field = NSTextField.alloc().initWithFrame(frame);
  field.setStringValue(value);
  return field;
}
function createLabel(text, size, frame) {
  var label = NSTextField.alloc().initWithFrame(frame);
  label.setStringValue(text); label.setFont(NSFont.systemFontOfSize(size));
  label.setBezeled(false); label.setDrawsBackground(false); label.setEditable(false); label.setSelectable(false);
  return label;
}
function createBoldLabel(text, size, frame) {
  var label = NSTextField.alloc().initWithFrame(frame);
  label.setStringValue(text); label.setFont(NSFont.boldSystemFontOfSize(size));
  label.setBezeled(false); label.setDrawsBackground(false); label.setEditable(false); label.setSelectable(false);
  return label;
}
function createDescription(text, size, frame) {
  var label = NSTextField.alloc().initWithFrame(frame),
    textColor = (isUsingDarkTheme()) ? NSColor.lightGrayColor() : NSColor.darkGrayColor();
  label.setStringValue(text); label.setFont(NSFont.systemFontOfSize(size)); label.setTextColor(textColor);
  label.setBezeled(false); label.setDrawsBackground(false); label.setEditable(false); label.setSelectable(false);
  return label;
}
function createCheckbox(item, flag, frame) {
  var checkbox = NSButton.alloc().initWithFrame(frame);
  flag = (flag == false) ? 0 : 1;
  checkbox.setButtonType(3); checkbox.setBezelStyle(0);
  checkbox.setTitle(item.name); checkbox.setTag(item.value); checkbox.setState(flag);
  return checkbox;
}
function getCharPosition(string, match, count) {
  var actualCount = string.split(match).length - 1;
  return actualCount < count ? string.split(match, actualCount).join(match).length : string.split(match, count).join(match).length;
}
function isUsingDarkTheme() { return UI.getTheme() === 'dark'; }
function renameDuplicateSymbols(symbols) {
  let duplicateSymbolCount = 0; let lastSymbolName = "";
  symbols.forEach(symbol => {
    let thisSymbolName = symbol.name;
    if (thisSymbolName === lastSymbolName) { duplicateSymbolCount++; symbol.name = thisSymbolName + " Copy " + duplicateSymbolCount; }
    else { duplicateSymbolCount = 0; }
    lastSymbolName = thisSymbolName;
  });
  return symbols;
}
function setKeyOrder(alert, order) {
  for (let i = 0; i < order.length - 1; i++) {
    if (order[i] && order[i + 1] && order[i].setNextKeyView) order[i].setNextKeyView(order[i + 1]);
  }
  if (alert.window) alert.window().setInitialFirstResponder(order[0]);
}
function createGroupObject(symbols, depth) {
  var groupCount = 0, groupLayout = [];
  for (let i = 0; i < symbols.length; i++) {
    var symbolName = symbols[i].name, symbolGroup = 0;
    var breakPoint = (symbolName.indexOf("/") != -1) ? getCharPosition(symbolName, "/", depth + 1) : 0;
    var groupPrefix = ((breakPoint > 0) ? symbolName.slice(0, breakPoint) : symbolName).trim();
    for (let j = 0; j < groupLayout.length; j++) {
      if (symbolGroup == 0 && groupLayout[j].prefix.toLowerCase() == groupPrefix.toLowerCase()) symbolGroup = groupLayout[j].group;
    }
    if (symbolGroup == 0) { groupCount++; symbolGroup = groupCount; }
    groupLayout.push({ prefix: groupPrefix, group: symbolGroup, index: i });
  }
  groupLayout.sort(function(a, b) { return a.group - b.group; });
  return groupLayout;
}
function sortLayerList(symbols) { symbols.forEach((symbol, i) => { symbol.index = i; }); }
function createDivider(frame) {
  var divider = NSView.alloc().initWithFrame(frame);
  divider.setWantsLayer(1);
  divider.layer().setBackgroundColor(CGColorCreateGenericRGB(204/255, 204/255, 204/255, 1.0));
  return divider;
}
function updateSettingsWithGlobal(settings) {
  for (let i in settings) {
    let value = Settings.settingForKey(pluginDomain + "." + i);
    if (value !== undefined && value !== null) settings[i] = String(value);
  }
  return settings;
}
exports.config = config;
`

function makeSymbolsSorterBundle() {
  return buildSketchPluginBundle(
    {
      name: 'Sketch Symbols Sorter',
      identifier: 'com.sketchplugins.symbols-sorter',
      version: '0.0.6',
      commands: [{ name: 'Organize & Sort Symbols', identifier: 'run-symbols-sorter', script: 'script.js', handler: 'config' }],
    },
    new Map([['script.js', SYMBOLS_SORTER_SCRIPT]]),
  )
}

function makeSymbolsDoc() {
  const doc = blank('Symbols Sorter Real Model')
  doc.pages[0].name = 'Symbols'
  const iconClose = node('frame', 500, 400, 40, 40)
  iconClose.name = 'Icon/Close'
  iconClose.component = { variants: {}, properties: {}, description: '' }
  const btnSecondary = node('frame', 300, 200, 120, 44)
  btnSecondary.name = 'Button/Secondary'
  btnSecondary.component = { variants: {}, properties: {}, description: '' }
  const btnPrimary = node('frame', 200, 100, 100, 40)
  btnPrimary.name = 'Button/Primary'
  btnPrimary.component = { variants: {}, properties: {}, description: '' }
  const btnDup = node('frame', 600, 120, 100, 40)
  btnDup.name = 'Button/Primary'
  btnDup.component = { variants: {}, properties: {}, description: '' }
  for (const sym of [iconClose, btnSecondary, btnPrimary, btnDup]) {
    doc.nodes[sym.id] = sym
    doc.pages[0].children.push(sym.id)
  }
  return { doc, ids: { iconClose: iconClose.id, btnSecondary: btnSecondary.id, btnPrimary: btnPrimary.id, btnDup: btnDup.id } }
}

describe('#5017 Symbols Sorter 0.0.6 bounded NSView/NSComboBox/NSMatrix config dialog', () => {
  it('preserves page guards, fails closed without onPromptInput, supports Cancel without mutation, and sorts/groups/persists on Confirm', async () => {
    const bundle = makeSymbolsSorterBundle()

    // 1. Page guards: wrong page, empty Symbols page, mixed Artboard + SymbolMaster keep FD unchanged.
    const wrongPageEditor = trackEditor(blank('Wrong Page'))
    const wrongBefore = encodeDocumentBinary(wrongPageEditor.authoredDocument)
    const wrongRun = await openPlugin(wrongPageEditor, bundle)
    expect(wrongRun.notifications).toContain("⚠️ Please open the 'Symbols' page to run the script.")
    expect(encodeDocumentBinary(wrongPageEditor.authoredDocument)).toEqual(wrongBefore)
    wrongRun.close()

    const emptyDoc = blank('Empty Symbols')
    emptyDoc.pages[0].name = 'Symbols'
    const emptyEditor = trackEditor(emptyDoc)
    const emptyRun = await openPlugin(emptyEditor, bundle)
    expect(emptyRun.notifications).toContain('📭 There are no symbols to organize on this page.')
    emptyRun.close()

    const mixed = makeSymbolsDoc()
    const plainArtboard = node('frame', 0, 0, 100, 100)
    plainArtboard.name = 'Regular Artboard'
    mixed.doc.nodes[plainArtboard.id] = plainArtboard
    mixed.doc.pages[0].children.push(plainArtboard.id)
    const mixedEditor = trackEditor(mixed.doc)
    const mixedBefore = encodeDocumentBinary(mixedEditor.authoredDocument)
    const mixedRun = await openPlugin(mixedEditor, bundle)
    expect(mixedRun.notifications).toContain('🚫 Sketch Symbols Sorter Plugin can only be used on pages with just symbols.')
    expect(encodeDocumentBinary(mixedEditor.authoredDocument)).toEqual(mixedBefore)
    mixedRun.close()

    // 2. Headless host without onPromptInput MUST fail closed (NEVER auto-confirm silently).
    const headless = makeSymbolsDoc()
    const headlessEditor = trackEditor(headless.doc)
    const headlessBefore = encodeDocumentBinary(headlessEditor.authoredDocument)
    await expect(openPlugin(headlessEditor, bundle)).rejects.toMatchObject({ code: 'ui_input_unavailable' })
    expect(encodeDocumentBinary(headlessEditor.authoredDocument)).toEqual(headlessBefore)

    // 3. Cancel in dialog leaves document & FD bytes untouched.
    const { doc, ids } = makeSymbolsDoc()
    const editor = trackEditor(doc)
    const beforeCancelBytes = encodeDocumentBinary(editor.authoredDocument)
    const seenRequests: PluginPromptRequest[] = []
    const cancelRun = await openPlugin(editor, bundle, {
      onPromptInput: async (req): Promise<PluginPromptResult> => {
        seenRequests.push(req)
        return { cancelled: true }
      },
    })
    cancelRun.close()
    expect(seenRequests).toHaveLength(1)
    expect(seenRequests[0].type).toBe('form')
    expect(seenRequests[0].title).toBe('Sketch Symbols Sorter Plugin')
    expect(seenRequests[0].confirmLabel).toBe('Organize')
    expect(seenRequests[0].cancelLabel).toBe('Cancel')
    expect(seenRequests[0].fields?.map(f => [f.kind, f.label])).toEqual([
      ['select', 'Group Definition'],
      ['radio', 'Layout Direction'],
      ['text', 'Group Space'],
      ['text', 'Spacing (X)'],
      ['text', 'Spacing (Y)'],
      ['checkbox', 'Sequentially number duplicates'],
      ['checkbox', 'Zoom & center after organizing'],
    ])
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeCancelBytes)
    expect(editor.canUndo).toBe(false)

    // 4. Confirm with explicit settings: groupDepth=0 (1st '/'), Horizontal (0), gPad=240, xPad=80, yPad=60, renameSymbols=true, zoomOut=true.
    const storage = memoryPluginStorage()
    const confirmRun = await openPlugin(editor, bundle, {
      storage,
      onPromptInput: async (): Promise<PluginPromptResult> => ({
        cancelled: false,
        value: '',
        values: {
          field_0: 0,
          field_1: 0,
          field_2: '240',
          field_3: '80',
          field_4: '60',
          field_5: true,
          field_6: true,
        },
      }),
    })
    try {
      expect(confirmRun.notifications).toContain('✅ Symbols are now organized!')
      const after = editor.authoredDocument
      // Alphabetical layer list order: Button/Primary, Button/Primary Copy 1, Button/Secondary, Icon/Close
      const orderedNames = after.pages[0].children.map(id => after.nodes[id].name)
      expect(orderedNames).toEqual(['Button/Primary', 'Button/Primary Copy 1', 'Button/Secondary', 'Icon/Close'])

      // Group 1 (Button): stacked vertically at x=0 with yPad=60 -> y = 0, 100, 200
      const [firstId, secondId, thirdId, iconId] = after.pages[0].children
      expect(after.nodes[firstId].transform.slice(4)).toEqual([0, 0])
      expect(after.nodes[secondId].transform.slice(4)).toEqual([0, 100])
      expect(after.nodes[thirdId].transform.slice(4)).toEqual([0, 200])
      // Group 2 (Icon): x = maxGroupWidth(120) + gPad(240) = 360, y = 0
      expect(after.nodes[iconId].transform.slice(4)).toEqual([360, 0])

      // Cold binary .fd persistence check.
      const reopened = validateDocument(decodeDocumentBinary(encodeDocumentBinary(after)))
      expect(reopened.pages[0].children.map(id => reopened.nodes[id].name)).toEqual(orderedNames)
      expect(reopened.nodes[iconId].transform.slice(4)).toEqual([360, 0])

      // Second run loads persisted Settings into NSComboBox/NSMatrix/NSTextField/NSButton defaults!
      let secondPrompt: PluginPromptRequest | undefined
      const secondRun = await openPlugin(editor, bundle, {
        storage,
        onPromptInput: async (req): Promise<PluginPromptResult> => {
          secondPrompt = req
          return { cancelled: true }
        },
      })
      secondRun.close()
      expect(secondPrompt?.fields?.[0]).toMatchObject({ kind: 'select', selectedIndex: 0 })
      expect(secondPrompt?.fields?.[1]).toMatchObject({ kind: 'radio', selectedIndex: 0 })
      expect(secondPrompt?.fields?.[2]).toMatchObject({ kind: 'text', value: '240' })
      expect(secondPrompt?.fields?.[5]).toMatchObject({ kind: 'checkbox', checked: true })

      // Single atomic undo restores original order, names, and coordinates.
      editor.undo()
      expect(editor.authoredDocument.pages[0].children).toEqual([ids.iconClose, ids.btnSecondary, ids.btnPrimary, ids.btnDup])
      expect(editor.authoredDocument.nodes[ids.btnDup].name).toBe('Button/Primary')
      expect(editor.authoredDocument.nodes[ids.iconClose].transform.slice(4)).toEqual([500, 400])
    } finally {
      confirmRun.close()
    }
  })
})

// Authentic Case Converter v1.4.2 getSelection + getSelectedOverrides + convertLayers + convertOverrides logic.
const CASE_CONVERTER_SCRIPT = `
const sketch = require('sketch/dom')
const settings = require('sketch/settings')

const locale = settings.settingForKey('locale') || 'en-US'

function getSelectedOverrides() {
  return sketch.getSelectedDocument().sketchObject.documentData().selectedOverrides()
}

function hasTextLayer(selected) {
  return selected.layers.some(layer => layer.type == sketch.Types.Text)
}

function getSelection() {
  let selected = sketch.getSelectedDocument().selectedLayers
  let overrides = getSelectedOverrides()
  if (!selected.layers[0] && !overrides.length) {
    context.document.showMessage('Please select a symbol master, symbols or text layers.')
    return null
  }
  if (overrides.length > 0) {
    return { type: sketch.Types.Override, layers: selected.layers, overrides: overrides }
  }
  if (!hasTextLayer(selected)) {
    context.document.showMessage('Please select a symbol master, symbols or text layers.')
    return null
  }
  return {
    type: sketch.Types.Text,
    layers: selected.layers.filter(layer => layer.type == sketch.Types.Text),
  }
}

function sentenceCaseFunction(text, loc) {
  return text.toLocaleLowerCase(loc).replace(/^\\s*\\w|[.?!…(...)]\\s*./gu, s => s.toLocaleUpperCase(loc))
}
function titleCaseFunction(text, loc) {
  return text.replace(/([^\\s:-])([^\\s:-]*)/gu, ($0, $1, $2) => $1.toLocaleUpperCase(loc) + $2.toLocaleLowerCase(loc))
}
function upperCaseFunction(text, loc) { return text.toLocaleUpperCase(loc) }
function lowerCaseFunction(text, loc) { return text.toLocaleLowerCase(loc) }

function convertCommand(fn) {
  const selection = getSelection()
  if (!selection) return
  if (selection.type === sketch.Types.Text) {
    selection.layers.map(layer => { layer.text = fn(layer.text, locale) })
    context.document.showMessage(selection.layers.length + ' text layers converted.')
    return
  }
  if (selection.type === sketch.Types.Override) {
    let c = 0
    selection.layers.map(symbol => {
      for (let i = 0; i < selection.overrides.length; i++) {
        let override = symbol.overrides.find(
          o => selection.overrides[i] == symbol.id + '#' + o.id && o.property == 'stringValue'
        )
        if (override) {
          symbol.setOverrideValue(override, fn(override.value, locale))
          c++
        }
      }
    })
    context.document.showMessage(c + ' overrides in ' + selection.layers.length + ' symbols converted.')
  }
}

exports.sentenceCase = function () { convertCommand(sentenceCaseFunction) }
exports.titleCase = function () { convertCommand(titleCaseFunction) }
exports.upperCase = function () { convertCommand(upperCaseFunction) }
exports.lowerCase = function () { convertCommand(lowerCaseFunction) }
`

function makeCaseConverterBundle() {
  return buildSketchPluginBundle(
    {
      name: 'Case Converter',
      identifier: 'com.gunesozgur.sketch.case-converter',
      commands: [
        { name: "Convert to 'Sentence case'", identifier: 'sentence', script: 'command.js', handler: 'sentenceCase' },
        { name: "Convert To 'Title Case'", identifier: 'title', script: 'command.js', handler: 'titleCase' },
        { name: "Convert To 'UPPER CASE'", identifier: 'upper', script: 'command.js', handler: 'upperCase' },
        { name: "Convert To 'lower case'", identifier: 'lower', script: 'command.js', handler: 'lowerCase' },
      ],
    },
    new Map([['command.js', CASE_CONVERTER_SCRIPT]]),
  )
}

describe('#5028 Sketch Case Converter document.sketchObject.documentData().selectedOverrides()', () => {
  it('converts plain text layers across Sentence/Title/Upper/Lower while preserving empty/non-text guards, FD reopen, and undo', async () => {
    const doc = blank('Case Converter Plain Text')
    const txt = node('text', 20, 20, 200, 30)
    txt.name = 'Headline'
    txt.text = 'hello world. second sentence'
    const rect = node('rectangle', 20, 80, 100, 40)
    rect.name = 'Card'
    doc.nodes[txt.id] = txt
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [txt.id, rect.id]
    const editor = trackEditor(doc)
    const bundle = makeCaseConverterBundle()

    // Empty selection -> no mutation, FD unchanged.
    editor.select([])
    const emptyBytes = encodeDocumentBinary(editor.authoredDocument)
    const emptyRun = await openPlugin(editor, bundle, { command: 'upper' })
    expect(emptyRun.notifications).toContain('Please select a symbol master, symbols or text layers.')
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(emptyBytes)
    emptyRun.close()

    // Mixed text + rectangle selection -> converts only text layer across all 4 commands.
    editor.select([txt.id, rect.id])
    for (const [command, expected] of [
      ['upper', 'HELLO WORLD. SECOND SENTENCE'],
      ['lower', 'hello world. second sentence'],
      ['title', 'Hello World. Second Sentence'],
      ['sentence', 'Hello world. Second sentence'],
    ] as const) {
      const run = await openPlugin(editor, bundle, { command })
      expect(run.notifications).toContain('1 text layers converted.')
      expect(editor.authoredDocument.nodes[txt.id].text).toBe(expected)
      expect(editor.authoredDocument.nodes[rect.id].name).toBe('Card')
      run.close()
    }

    const reopened = validateDocument(decodeDocumentBinary(encodeDocumentBinary(editor.authoredDocument)))
    expect(reopened.nodes[txt.id].text).toBe('Hello world. Second sentence')

    editor.undo()
    expect(editor.authoredDocument.nodes[txt.id].text).toBe('Hello World. Second Sentence')
  })

  it('returns real selected overrides from local selection model, converts only selected override, preserves master/siblings/FD/undo, and enforces disabled/locked guards', async () => {
    const doc = blank('Case Converter Overrides')
    const master = node('frame', 0, 0, 240, 100)
    master.name = 'Card Symbol'
    master.component = { variants: {}, properties: {}, description: '' }
    const titleMaster = node('text', 12, 12, 200, 24)
    titleMaster.name = 'Title'
    titleMaster.text = 'hello override world'
    const subtitleMaster = node('text', 12, 48, 200, 24)
    subtitleMaster.name = 'Subtitle'
    subtitleMaster.text = 'untouched subtitle'
    master.children = [titleMaster.id, subtitleMaster.id]

    const inst = node('frame', 320, 0, 240, 100)
    inst.name = 'Card Instance'
    inst.instance = { componentId: master.id, overrides: {}, propertyValues: {} }

    doc.nodes[master.id] = master
    doc.nodes[titleMaster.id] = titleMaster
    doc.nodes[subtitleMaster.id] = subtitleMaster
    doc.nodes[inst.id] = inst
    doc.pages[0].children = [master.id, inst.id]

    const editor = trackEditor(doc)
    const materializedTitle = Object.values(editor.authoredDocument.nodes).find(
      n => n.instanceOrigin?.owner === inst.id && n.instanceOrigin.source === titleMaster.id,
    )
    const materializedSubtitle = Object.values(editor.authoredDocument.nodes).find(
      n => n.instanceOrigin?.owner === inst.id && n.instanceOrigin.source === subtitleMaster.id,
    )
    expect(materializedTitle).toBeTruthy()
    expect(materializedSubtitle).toBeTruthy()
    const titleChildId = materializedTitle?.id ?? ''
    const subtitleChildId = materializedSubtitle?.id ?? ''

    // Probe: selecting the materialized override text node MUST yield a real non-empty selectedOverrides() entry
    // matching "<inst.id>#<overrideId>", NOT a hardcoded constant empty array!
    editor.select([titleChildId])
    const probeBundle = buildSketchPluginBundle(
      {
        name: 'Override Probe',
        identifier: 'test.override-probe',
        commands: [{ name: 'Probe', identifier: 'probe', script: 'probe.js', handler: 'onRun' }],
      },
      new Map([[
        'probe.js',
        `
          const sketch = require('sketch/dom')
          function onRun() {
            const doc = sketch.getSelectedDocument()
            const fromSketchObj = doc.sketchObject.documentData().selectedOverrides()
            const fromDocData = doc.documentData().selectedOverrides()
            const layers = doc.selectedLayers.layers
            figma.closePlugin(JSON.stringify({
              fromSketchObj: Array.from(fromSketchObj),
              fromDocData: Array.from(fromDocData),
              layerIds: layers.map(l => l.id),
              layerTypes: layers.map(l => l.type),
              overrideIds: layers[0].overrides.map(o => o.id),
            }))
          }
          exports.onRun = onRun
        `,
      ]]),
    )
    const probeRun = await openPlugin(editor, probeBundle)
    const probe = JSON.parse(probeRun.closeMessage) as {
      fromSketchObj: string[]
      fromDocData: string[]
      layerIds: string[]
      layerTypes: string[]
      overrideIds: string[]
    }
    probeRun.close()
    expect(probe.fromSketchObj).toHaveLength(1)
    expect(probe.fromSketchObj).toEqual(probe.fromDocData)
    expect(probe.layerIds).toEqual([inst.id])
    expect(probe.layerTypes).toEqual(['SymbolInstance'])
    expect(probe.fromSketchObj[0]).toBe(`${inst.id}#${probe.overrideIds[0]}`)

    // Run Case Converter UPPER CASE and Title Case on the selected override.
    const ccBundle = makeCaseConverterBundle()
    const upperRun = await openPlugin(editor, ccBundle, { command: 'upper' })
    expect(upperRun.notifications).toContain('1 overrides in 1 symbols converted.')
    upperRun.close()

    expect(editor.authoredDocument.nodes[titleChildId].text).toBe('HELLO OVERRIDE WORLD')
    expect(editor.authoredDocument.nodes[subtitleChildId].text).toBe('untouched subtitle')
    expect(editor.authoredDocument.nodes[titleMaster.id].text).toBe('hello override world')

    const titleRun = await openPlugin(editor, ccBundle, { command: 'title' })
    expect(titleRun.notifications).toContain('1 overrides in 1 symbols converted.')
    titleRun.close()
    expect(editor.authoredDocument.nodes[titleChildId].text).toBe('Hello Override World')

    // Cold binary .fd reopen preserves converted override.
    const reopened = validateDocument(decodeDocumentBinary(encodeDocumentBinary(editor.authoredDocument)))
    expect(reopened.nodes[titleChildId].text).toBe('Hello Override World')
    expect(reopened.nodes[titleMaster.id].text).toBe('hello override world')

    // Atomic undo restores previous override text cleanly.
    editor.undo()
    expect(editor.authoredDocument.nodes[titleChildId].text).toBe('HELLO OVERRIDE WORLD')
    editor.undo()
    expect(editor.authoredDocument.nodes[titleChildId].text).toBe('hello override world')

    // Negative control: disabled override (canOverride: false) is never writable via setOverrideValue.
    const disabledDoc = blank('Disabled Override')
    const dMaster = node('frame', 0, 0, 200, 60)
    dMaster.name = 'Locked Override Master'
    dMaster.component = { variants: {}, properties: {}, description: '' }
    const dText = node('text', 8, 8, 160, 24)
    dText.name = 'Label'
    dText.text = 'original'
    dMaster.children = [dText.id]
    setSketchNodeBinding(disabledDoc, dMaster, 'sketchOverrideProperties', JSON.stringify([
      { _class: 'overrideProperty', overrideName: `${dText.id}_stringValue`, canOverride: false },
    ]))
    const dInst = node('frame', 240, 0, 200, 60)
    dInst.name = 'Disabled Inst'
    dInst.instance = { componentId: dMaster.id, overrides: {}, propertyValues: {} }
    disabledDoc.nodes[dMaster.id] = dMaster
    disabledDoc.nodes[dText.id] = dText
    disabledDoc.nodes[dInst.id] = dInst
    disabledDoc.pages[0].children = [dMaster.id, dInst.id]
    const disabledEditor = trackEditor(disabledDoc)
    const disabledChild = Object.values(disabledEditor.authoredDocument.nodes).find(
      n => n.instanceOrigin?.owner === dInst.id && n.instanceOrigin.source === dText.id,
    )
    disabledEditor.select([disabledChild?.id ?? dInst.id])
    const writeDisabledBundle = buildSketchPluginBundle(
      {
        name: 'Write Disabled Override',
        identifier: 'test.disabled-override',
        commands: [{ name: 'Run', identifier: 'run', script: 'run.js', handler: 'onRun' }],
      },
      new Map([[
        'run.js',
        `
          const sketch = require('sketch/dom')
          function onRun() {
            const doc = sketch.getSelectedDocument()
            const selOv = doc.sketchObject.documentData().selectedOverrides()
            if (selOv.length !== 0) throw new Error('disabled override should not be selectable')
            const inst = doc.selectedLayers.layers[0]
            inst.setOverrideValue(inst.overrides[0], 'HACKED')
          }
          exports.onRun = onRun
        `,
      ]]),
    )
    const disabledBefore = encodeDocumentBinary(disabledEditor.authoredDocument)
    await expect(openPlugin(disabledEditor, writeDisabledBundle)).rejects.toMatchObject({ code: 'unsupported_api' })
    expect(encodeDocumentBinary(disabledEditor.authoredDocument)).toEqual(disabledBefore)
  })
})
