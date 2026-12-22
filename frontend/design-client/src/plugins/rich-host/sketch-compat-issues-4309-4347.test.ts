import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { strToU8, zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, paint, validateDocument, type DesignDocument } from '../../model'
import { blankStroke } from './figma-paints'
import { openPlugin, pluginBundleFromFiles, pluginBundleFromZip, type PluginFile } from './index'
import { detectCocoaScriptObjCSyntax } from './sketch-syntax'

const fixtureRoot = fileURLToPath(new URL('../../../../../testing/fixtures/regression/plugin-compat-20261219/', import.meta.url))
const editors: Editor[] = []
afterEach(() => {
  for (const ed of editors.splice(0)) ed.dispose()
})

function makeEditor(doc: DesignDocument = blank('Sketch compat issues')) {
  const ed = new Editor(doc)
  editors.push(ed)
  return ed
}

function roundtrip(doc: DesignDocument): DesignDocument {
  return validateDocument(decodeDocumentBinary(encodeDocumentBinary(doc)))
}

function walk(directory: string, base: string, out: string[] = []) {
  for (const name of readdirSync(directory)) {
    const full = join(directory, name)
    if (statSync(full).isDirectory()) walk(full, base, out)
    else if (statSync(full).isFile()) out.push(relative(base, full).replaceAll('\\', '/'))
  }
  return out.sort()
}

function fixtureFolder(relativeDir: string): PluginFile[] {
  const dir = join(fixtureRoot, relativeDir)
  return walk(dir, dir).map(name => {
    const full = join(dir, name)
    const bytes = readFileSync(full)
    return {
      name,
      webkitRelativePath: name,
      size: bytes.byteLength,
      text: async () => readFileSync(full, 'utf8'),
      arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    }
  })
}

function fixtureZip(relativeDir: string): Uint8Array {
  const dir = join(fixtureRoot, relativeDir)
  return zipSync(Object.fromEntries(walk(dir, dir).map(name => [name, new Uint8Array(readFileSync(join(dir, name)))])))
}

function makeSketchEntries(manifest: Record<string, unknown>, scripts: Record<string, string>) {
  const entries: Record<string, Uint8Array> = {
    'Plugin.sketchplugin/Contents/Sketch/manifest.json': strToU8(JSON.stringify(manifest)),
  }
  for (const [name, content] of Object.entries(scripts)) {
    entries[`Plugin.sketchplugin/Contents/Sketch/${name}`] = strToU8(content)
  }
  return entries
}

function makeFolderFiles(entries: Record<string, Uint8Array>): PluginFile[] {
  return Object.entries(entries).map(([name, bytes]) => ({
    name,
    webkitRelativePath: name,
    size: bytes.byteLength,
    text: async () => new TextDecoder().decode(bytes),
    arrayBuffer: async () => bytes.slice().buffer,
  }))
}

describe('Sketch plugin compatibility & masking API regressions (#4347, #4343, #4338, #4336, #4325, #4323, #4315, #4309)', () => {
  it('#4347 runs real Paddy 1.0.7 autoApplyPadding on a group with text and a standalone rectangle (folder & ZIP)', async () => {
    const folderBundle = await pluginBundleFromFiles(fixtureFolder('sketch/paddy/Paddy.sketchplugin'))
    const zipBundle = pluginBundleFromZip(fixtureZip('sketch/paddy/Paddy.sketchplugin'))

    for (const bundle of [folderBundle, zipBundle]) {
      // 1. Group containing a visible text layer
      const doc = blank('Paddy Group')
      const group = node('group', 20, 30, 80, 24)
      group.name = 'Button'
      const label = node('text', 0, 0, 80, 24)
      label.name = 'Label'
      label.text = 'Submit'
      group.children.push(label.id)
      doc.nodes[group.id] = group
      doc.nodes[label.id] = label
      doc.pages[0].children.push(group.id)

      const ed = makeEditor(doc)
      ed.select([group.id])
      const beforeFd = encodeDocumentBinary(ed.authoredDocument)
      const run = await openPlugin(ed, bundle, { command: 'autoApplyPadding' })
      try {
        expect(run.closed).toBe(true)
        const after = roundtrip(ed.authoredDocument)
        const afterGroup = after.nodes[group.id]!
        expect(afterGroup.children.length).toBe(2)
        const bg = after.nodes[afterGroup.children[0]]!
        expect(bg.kind).toBe('rectangle')
        expect(bg.name).toBe('Background [10 20]')
        expect(bg.width).toBeCloseTo(120, 2)
        expect(bg.height).toBeCloseTo(44, 2)
        ed.undo()
        expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(beforeFd)
      } finally {
        run.close()
      }

      // 2. Standalone rectangle
      const rectDoc = blank('Paddy Rect')
      const rect = node('rectangle', 10, 15, 60, 30)
      rect.name = 'Card'
      rectDoc.nodes[rect.id] = rect
      rectDoc.pages[0].children.push(rect.id)
      const rectEd = makeEditor(rectDoc)
      rectEd.select([rect.id])
      const rectBefore = encodeDocumentBinary(rectEd.authoredDocument)
      const rectRun = await openPlugin(rectEd, bundle, { command: 'autoApplyPadding' })
      try {
        expect(rectRun.closed).toBe(true)
        const afterRect = roundtrip(rectEd.authoredDocument).nodes[rect.id]!
        expect(afterRect.name).toContain('Card [')
        rectEd.undo()
        expect(encodeDocumentBinary(rectEd.authoredDocument)).toEqual(rectBefore)
      } finally {
        rectRun.close()
      }
    }
  })

  it('#4343 runs Batch Create Symbols via bounded local MSSymbolCreator with FD roundtrip and single Undo', async () => {
    const entries = makeSketchEntries(
      {
        name: 'Batch Create Symbols',
        identifier: 'com.example.sketch-batch-create-symbols',
        version: '3.0.0',
        commands: [{ name: 'Use Layer Names', identifier: 'create-symbols', script: 'batch.js', handler: 'createSymbols' }],
      },
      {
        'batch.js': `
          const sketch = require('sketch')
          function createSymbols(context) {
            const selections = Array.from(context.selection)
            if (!selections.length) { sketch.UI.message('Please choose a layer or artboard.'); return }
            selections.map(selection => {
              MSSymbolCreator.createSymbolFromLayers_withName_onSymbolsPage([selection], selection.name(), true)
            })
          }
          module.exports = { createSymbols }
        `,
      },
    )
    const zipBundle = pluginBundleFromZip(zipSync(entries))
    const folderBundle = await pluginBundleFromFiles(makeFolderFiles(entries))

    for (const bundle of [zipBundle, folderBundle]) {
      const doc = blank('Batch Symbols')
      const alpha = node('rectangle', 10, 20, 40, 30)
      alpha.name = 'Alpha'
      alpha.fills = [paint('#ff3344')]
      const beta = node('ellipse', 80, 20, 50, 50)
      beta.name = 'Beta'
      beta.fills = [paint('#3355ff')]
      doc.nodes[alpha.id] = alpha
      doc.nodes[beta.id] = beta
      doc.pages[0].children.push(alpha.id, beta.id)

      const ed = makeEditor(doc)
      const beforeFd = encodeDocumentBinary(ed.authoredDocument)

      // Empty-selection control notifies and leaves FD unchanged
      const emptyRun = await openPlugin(ed, bundle, { command: 'create-symbols' })
      expect(emptyRun.notifications).toContain('Please choose a layer or artboard.')
      expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(beforeFd)
      emptyRun.close()

      // Non-empty selection creates two masters on Symbols page and two linked instances in place
      ed.select([alpha.id, beta.id])
      const run = await openPlugin(ed, bundle, { command: 'create-symbols' })
      try {
        const after = roundtrip(ed.authoredDocument)
        const symbolsPage = after.pages.find(p => p.name === 'Symbols')!
        expect(symbolsPage).toBeDefined()
        expect(symbolsPage.children).toHaveLength(2)
        const masters = symbolsPage.children.map(id => after.nodes[id]!)
        expect(masters.map(m => m.name)).toEqual(['Alpha', 'Beta'])
        expect(masters.every(m => Boolean(m.component))).toBe(true)

        const workChildren = after.pages[0].children.map(id => after.nodes[id]!)
        expect(workChildren).toHaveLength(2)
        expect(workChildren[0].instance?.componentId).toBe(masters[0].id)
        expect(workChildren[0].transform[4]).toBe(10)
        expect(workChildren[0].transform[5]).toBe(20)
        expect(workChildren[1].instance?.componentId).toBe(masters[1].id)
        expect(workChildren[1].transform[4]).toBe(80)
        expect(workChildren[1].transform[5]).toBe(20)

        ed.undo()
        expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(beforeFd)
        expect(ed.canUndo).toBe(false)
      } finally {
        run.close()
      }
    }
  })

  it('#4338 persists Sketch public JS masking API (Layer.MaskMode, masksSiblings, maskMode, breaksMaskChain, closestMaskingLayer)', async () => {
    const doc = blank('Sketch Masking API')
    const mask = node('rectangle', 0, 0, 50, 50)
    mask.name = 'MaskRect'
    const mid = node('rectangle', 10, 10, 40, 40)
    mid.name = 'MaskedMid'
    const tail = node('rectangle', 20, 20, 40, 40)
    tail.name = 'BrokenTail'
    for (const item of [mask, mid, tail]) doc.nodes[item.id] = item
    doc.pages[0].children.push(mask.id, mid.id, tail.id)

    const ed = makeEditor(doc)
    const beforeFd = encodeDocumentBinary(ed.authoredDocument)

    const entries = makeSketchEntries(
      {
        name: 'Mask API', identifier: 'test.mask.api', version: '1.0.0',
        commands: [{ name: 'Run', identifier: 'run', script: 'mask.js', handler: 'onRun' }],
      },
      {
        'mask.js': `
          const sketch = require('sketch')
          function onRun() {
            const doc = sketch.getSelectedDocument()
            const [a, b, c] = doc.selectedPage.layers
            a.masksSiblings = true
            const outlineState = {
              enumOutline: sketch.Layer.MaskMode.Outline,
              enumAlpha: sketch.Layer.MaskMode.Alpha,
              masks: a.masksSiblings,
              mode: a.maskMode,
              midClosest: b.closestMaskingLayer() && b.closestMaskingLayer().id,
              tailClosestBeforeBreak: c.closestMaskingLayer() && c.closestMaskingLayer().id,
            }
            a.maskMode = sketch.Layer.MaskMode.Alpha
            c.breaksMaskChain = true
            sketch.UI.message(JSON.stringify({
              ...outlineState,
              alphaMode: a.maskMode,
              breaks: c.breaksMaskChain,
              tailClosestAfterBreak: c.closestMaskingLayer() || null,
            }))
          }
          module.exports = { onRun }
        `,
      },
    )
    const run = await openPlugin(ed, pluginBundleFromZip(zipSync(entries)), { command: 'run' })
    try {
      const report = JSON.parse(run.notifications[0])
      expect(report).toEqual({
        enumOutline: 'outline',
        enumAlpha: 'alpha',
        masks: true,
        mode: 'outline',
        midClosest: mask.id,
        tailClosestBeforeBreak: mask.id,
        alphaMode: 'alpha',
        breaks: true,
        tailClosestAfterBreak: null,
      })
      const after = roundtrip(ed.authoredDocument)
      expect(after.nodes[mask.id].mask).toBe(true)
      expect(after.nodes[mask.id].maskType).toBe('alpha')
      expect(after.nodes[mask.id].maskChain).toBe('start')
      expect(after.nodes[tail.id].maskChain).toBe('break')
      ed.undo()
      expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(beforeFd)
    } finally {
      run.close()
    }

    // Also verify masking API inside an ordinary group and fail-closed invalid maskMode.
    const grpDoc = blank('Sketch Group Masking')
    const grp = node('group', 0, 0, 100, 100)
    const gMask = node('rectangle', 0, 0, 40, 40)
    const gChild = node('rectangle', 10, 10, 40, 40)
    grp.children.push(gMask.id, gChild.id)
    for (const item of [grp, gMask, gChild]) grpDoc.nodes[item.id] = item
    grpDoc.pages[0].children.push(grp.id)
    const grpEd = makeEditor(grpDoc)
    const grpBefore = encodeDocumentBinary(grpEd.authoredDocument)
    const grpEntries = makeSketchEntries(
      {
        name: 'Group Mask', identifier: 'test.group.mask', version: '1.0.0',
        commands: [
          { name: 'Apply', identifier: 'apply', script: 'mask.js', handler: 'apply' },
          { name: 'Invalid', identifier: 'invalid', script: 'mask.js', handler: 'invalid' },
        ],
      },
      {
        'mask.js': `
          const sketch = require('sketch')
          function apply() {
            const g = sketch.getSelectedDocument().selectedPage.layers[0]
            g.layers[0].masksSiblings = true
            sketch.UI.message(g.layers[1].closestMaskingLayer().id)
          }
          function invalid() {
            const g = sketch.getSelectedDocument().selectedPage.layers[0]
            g.layers[0].maskMode = 'InvalidMode'
          }
          module.exports = { apply, invalid }
        `,
      },
    )
    const grpBundle = pluginBundleFromZip(zipSync(grpEntries))
    await expect(openPlugin(grpEd, grpBundle, { command: 'invalid' })).rejects.toMatchObject({ code: 'invalid_value' })
    expect(encodeDocumentBinary(grpEd.authoredDocument)).toEqual(grpBefore)
    const grpRun = await openPlugin(grpEd, grpBundle, { command: 'apply' })
    try {
      expect(grpRun.notifications).toEqual([gMask.id])
      expect(roundtrip(grpEd.authoredDocument).nodes[gMask.id].mask).toBe(true)
      grpEd.undo()
      expect(encodeDocumentBinary(grpEd.authoredDocument)).toEqual(grpBefore)
    } finally {
      grpRun.close()
    }
  })

  it('#4336 executes Mask Selection via confined MSMaskWithShapeAction and leaves zero stray layers on unsupported actions', async () => {
    const maskSelectionScript = `
      var onRun = function(context) {
        let sketch = require('sketch')
        let ShapePath = sketch.ShapePath
        let Group = sketch.Group
        let document = sketch.getSelectedDocument()
        let selection = document.selectedLayers.layers
        if (selection.length > 1) {
          let group = new Group({ layers: selection, parent: selection[0].parent })
          group.adjustToFit()
          document.selectedLayers.clear()
          group.selected = true
          selection = [group]
        }
        let mask = new ShapePath({
          name: "Mask",
          frame: selection[0].frame,
          style: { fills: [], borders: [] },
          parent: selection[0].parent
        })
        mask.moveBackward()
        mask.selected = true
        document.sketchObject.actionsController().actionForID("MSMaskWithShapeAction").performAction(nil)
        document.selectedLayers.clear()
        mask.selected = true
      }
      module.exports = { onRun }
    `
    const bundle = pluginBundleFromZip(zipSync(makeSketchEntries(
      {
        name: 'Mask Selection', identifier: 'com.kevingutowski.maskselection', version: '1.0.2',
        commands: [{ name: 'Mask Selection', identifier: 'run', script: 'script.js', handler: 'onRun' }],
      },
      { 'script.js': maskSelectionScript },
    )))

    // Test on 1 rectangle, 2 sibling rectangles, and 2 rectangles inside an existing group
    for (const scenario of ['single', 'pair', 'in-group'] as const) {
      const doc = blank(`Mask Selection ${scenario}`)
      const ids: string[] = []
      const count = scenario === 'single' ? 1 : 2
      const hostGroup = scenario === 'in-group' ? node('group', 0, 0, 120, 80) : null
      if (hostGroup) {
        doc.nodes[hostGroup.id] = hostGroup
        doc.pages[0].children.push(hostGroup.id)
      }
      for (let i = 0; i < count; i++) {
        const r = node('rectangle', i * 30, 10, 40, 40)
        r.name = `Rect ${i + 1}`
        doc.nodes[r.id] = r
        if (hostGroup) hostGroup.children.push(r.id)
        else doc.pages[0].children.push(r.id)
        ids.push(r.id)
      }
      const ed = makeEditor(doc)
      ed.select(ids)
      const beforeFd = encodeDocumentBinary(ed.authoredDocument)
      const run = await openPlugin(ed, bundle, { command: 'run' })
      try {
        const after = roundtrip(ed.authoredDocument)
        const activeMasks = Object.values(after.nodes).filter(n => n.mask)
        expect(activeMasks).toHaveLength(1)
        expect(activeMasks[0].name).toBe('Mask')
        expect(activeMasks[0].maskType).toBe('shape')
        expect(ed.state.selection).toEqual([activeMasks[0].id])
        ed.undo()
        expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(beforeFd)
      } finally {
        run.close()
      }
    }

    // Failing legacy action must NOT leave a stray Mask layer or changed selection!
    const failingBundle = pluginBundleFromZip(zipSync(makeSketchEntries(
      {
        name: 'Bad Action', identifier: 'test.bad.action', version: '1.0.0',
        commands: [{ name: 'Run', identifier: 'run', script: 'script.js', handler: 'onRun' }],
      },
      {
        'script.js': `
          function onRun() {
            const sketch = require('sketch')
            const doc = sketch.getSelectedDocument()
            const target = doc.selectedLayers.layers[0]
            const mask = new sketch.ShapePath({ name: 'Mask', frame: target.frame, parent: target.parent })
            mask.selected = true
            doc.sketchObject.actionsController().actionForID('MSArbitraryPrivateAction').performAction(nil)
          }
          module.exports = { onRun }
        `,
      },
    )))
    const failDoc = blank('Fail Atomic')
    const r = node('rectangle', 0, 0, 40, 40)
    failDoc.nodes[r.id] = r
    failDoc.pages[0].children.push(r.id)
    const failEd = makeEditor(failDoc)
    failEd.select([r.id])
    const failBefore = encodeDocumentBinary(failEd.authoredDocument)
    await expect(openPlugin(failEd, failingBundle, { command: 'run' })).rejects.toMatchObject({ code: 'unsupported_api' })
    expect(encodeDocumentBinary(failEd.authoredDocument)).toEqual(failBefore)
    expect(failEd.state.selection).toEqual([r.id])
    expect(failEd.canUndo).toBe(false)
    expect(failEd.canRedo).toBe(false)
  })

  it('#4325 runs Sketch Invert Colors using select_byExpandingSelection, MSColor, and legacy style colors', async () => {
    const invertColorsCode = `
      var invertColors = function(context) {
        var sels = context.selection;
        if (sels.length > 0) {
          var sets = checkClass(sels);
          for (var i = 0; i < sets.items.length; i++) {
            checkColors(sets.items[i].style().fills());
            checkColors(sets.items[i].style().borders());
          }
          for (var i = 0; i < sels.length; i++) {
            sels[i].select_byExpandingSelection(true, true);
          }
        }
        function checkColors(f) {
          for (var i = 0; i < f.length; i++) {
            var tarF = f[i];
            tarF.color = MSColor.colorWithRed_green_blue_alpha(1 - tarF.color().red(), 1 - tarF.color().green(), 1 - tarF.color().blue(), tarF.color().alpha());
            for (var g = 0; g < tarF.gradient().stops().length; g++) {
              var tarG = tarF.gradient().stops()[g];
              tarG.color = MSColor.colorWithRed_green_blue_alpha(1 - tarG.color().red(), 1 - tarG.color().green(), 1 - tarG.color().blue(), tarG.color().alpha());
            }
          }
        }
        function checkClass(tar) {
          var texts = [], items = [], arbds = [];
          for (var i = 0; i < tar.length; i++) {
            tar[i].select_byExpandingSelection(false, true);
            if (tar[i].class() === MSLayerGroup) {
              var gro = tar[i].layers();
              for (var j = 0; j < gro.length; j++) items.push(gro[j]);
            } else if (tar[i].class() === MSArtboardGroup) arbds.push(tar[i]);
            else if (tar[i].class() === MSTextLayer) texts.push(tar[i]);
            else items.push(tar[i]);
          }
          return { texts, items, arbds };
        }
      };
    `
    const bundle = pluginBundleFromZip(zipSync(makeSketchEntries(
      {
        name: 'Invert Colors', identifier: 'com.onthehead.invert-colors', version: '1.0',
        commands: [{ name: 'Invert Colors', identifier: 'invert-colors', script: 'action.js', handler: 'invertColors' }],
      },
      { 'action.js': invertColorsCode },
    )))

    const doc = blank('Invert Colors')
    const r1 = node('rectangle', 0, 0, 50, 50)
    r1.fills = [{ ...paint('#ff0000'), opacity: 0.5 }]
    r1.strokes = [{ ...blankStroke(2), paint: paint('#00ff00') }]
    doc.nodes[r1.id] = r1
    doc.pages[0].children.push(r1.id)

    const ed = makeEditor(doc)
    ed.select([r1.id])
    const beforeFd = encodeDocumentBinary(ed.authoredDocument)
    const run = await openPlugin(ed, bundle, { command: 'invert-colors' })
    try {
      const after = roundtrip(ed.authoredDocument)
      expect(after.nodes[r1.id].fills[0].color).toBe('#00ffff')
      expect(after.nodes[r1.id].fills[0].opacity).toBeCloseTo(0.5, 2)
      expect(after.nodes[r1.id].strokes[0].paint.color).toBe('#ff00ff')
      expect(ed.state.selection).toEqual([r1.id])
      ed.undo()
      expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(beforeFd)
    } finally {
      run.close()
    }

    // Also verify masking API inside an ordinary group and fail-closed invalid maskMode.
    const grpDoc = blank('Sketch Group Masking')
    const grp = node('group', 0, 0, 100, 100)
    const gMask = node('rectangle', 0, 0, 40, 40)
    const gChild = node('rectangle', 10, 10, 40, 40)
    grp.children.push(gMask.id, gChild.id)
    for (const item of [grp, gMask, gChild]) grpDoc.nodes[item.id] = item
    grpDoc.pages[0].children.push(grp.id)
    const grpEd = makeEditor(grpDoc)
    const grpBefore = encodeDocumentBinary(grpEd.authoredDocument)
    const grpEntries = makeSketchEntries(
      {
        name: 'Group Mask', identifier: 'test.group.mask', version: '1.0.0',
        commands: [
          { name: 'Apply', identifier: 'apply', script: 'mask.js', handler: 'apply' },
          { name: 'Invalid', identifier: 'invalid', script: 'mask.js', handler: 'invalid' },
        ],
      },
      {
        'mask.js': `
          const sketch = require('sketch')
          function apply() {
            const g = sketch.getSelectedDocument().selectedPage.layers[0]
            g.layers[0].masksSiblings = true
            sketch.UI.message(g.layers[1].closestMaskingLayer().id)
          }
          function invalid() {
            const g = sketch.getSelectedDocument().selectedPage.layers[0]
            g.layers[0].maskMode = 'InvalidMode'
          }
          module.exports = { apply, invalid }
        `,
      },
    )
    const grpBundle = pluginBundleFromZip(zipSync(grpEntries))
    await expect(openPlugin(grpEd, grpBundle, { command: 'invalid' })).rejects.toMatchObject({ code: 'invalid_value' })
    expect(encodeDocumentBinary(grpEd.authoredDocument)).toEqual(grpBefore)
    const grpRun = await openPlugin(grpEd, grpBundle, { command: 'apply' })
    try {
      expect(grpRun.notifications).toEqual([gMask.id])
      expect(roundtrip(grpEd.authoredDocument).nodes[gMask.id].mask).toBe(true)
      grpEd.undo()
      expect(encodeDocumentBinary(grpEd.authoredDocument)).toEqual(grpBefore)
    } finally {
      grpRun.close()
    }
  })

  it('#4315 reports an explicit unsupported_api diagnostic for Cocoa NSOpenPanel without mutating the document', async () => {
    const entries = makeSketchEntries(
      {
        name: 'Color Magic', identifier: 'com.freddieharrison.color-magic', version: '1.0.0',
        commands: [{ name: 'Import Colors...', identifier: 'import-colors', script: 'import-colors.js', handler: 'onImportColors' }],
      },
      {
        'import-colors.js': `
          function onImportColors() {
            const panel = NSOpenPanel.openPanel()
            panel.runModal()
          }
          module.exports = { onImportColors }
        `,
      },
    )
    for (const bundle of [pluginBundleFromZip(zipSync(entries)), await pluginBundleFromFiles(makeFolderFiles(entries))]) {
      const ed = makeEditor()
      const beforeFd = encodeDocumentBinary(ed.authoredDocument)
      await expect(openPlugin(ed, bundle, { command: 'import-colors' })).rejects.toMatchObject({
        code: 'unsupported_api',
        message: expect.stringContaining('NSOpenPanel'),
      })
      expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(beforeFd)
      expect(ed.canUndo).toBe(false)
    }
  })

  it('#5214 reports the unsupported native NSOpenPanel file chooser for RecursiveExport-style brackets without mutating state', async () => {
    const recursiveExportScript = `${Array(9).fill('// RecursiveExport fixture context').join('\n')}
      var onRun = function(context) {
        var sketch = require('sketch')
        const UI = require("sketch/ui");
        var exportDir = "";
        function browseForDirectory() {
          var title = 'Select a directory for export');
          var openDialog = [NSOpenPanel openPanel];
          [openDialog setCanChooseFiles:false];
          [openDialog setCanChooseDirectories:true];
          [openDialog setAllowsMultipleSelection:false];
          [openDialog setCanCreateDirectories:true];
          [openDialog setTitle:title];
          if( [openDialog runModal] == NSOKButton ) {
            var url = [[openDialog URLs] firstObject];
            exportDir = url.absoluteString();
          }
        }
        UI.message("Please select some layers to recurse and export");
      }
    `
    const entries = makeSketchEntries(
      {
        name: 'RecursiveExport',
        identifier: 'com.example.sketch.6a1d451c-3dd8-470e-8768-c1e784d9e0e1',
        version: 1.0,
        commands: [{ script: 'script.js', name: 'RecursiveExport', handlers: { run: 'onRun' }, identifier: 'run' }],
      },
      { 'script.js': recursiveExportScript },
    )
    expect(detectCocoaScriptObjCSyntax('[NSOpenPanel openPanel]')).toMatchObject({
      line: 1, snippet: '[NSOpenPanel openPanel]', receiver: 'NSOpenPanel', selector: 'openPanel',
    })
    for (const bundle of [pluginBundleFromZip(zipSync(entries)), await pluginBundleFromFiles(makeFolderFiles(entries))]) {
      const doc = blank('RecursiveExport')
      const shape = node('rectangle', 0, 0, 40, 40)
      doc.nodes[shape.id] = shape
      doc.pages[0].children.push(shape.id)
      const ed = makeEditor(doc)
      ed.select([shape.id])
      const beforeFd = encodeDocumentBinary(ed.authoredDocument)
      await expect(openPlugin(ed, bundle, { command: 'run' })).rejects.toMatchObject({
        code: 'unsupported_api',
        message: expect.stringMatching(/script\.js.*line 16.*NSOpenPanel.*not supported/i),
      })
      expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(beforeFd)
      expect(ed.state.selection).toEqual([shape.id])
      expect(ed.canUndo).toBe(false)
    }
  })

  it('#4309 surfaces an explicit unsupported_api diagnostic for CocoaScript Objective-C bracket selector syntax on both commands', async () => {
    const entries = makeSketchEntries(
      {
        name: 'Symbol Organizer', identifier: 'com.sonburn.symbol-organizer', version: '14.2',
        commands: [
          { name: 'Run Symbol Organizer', identifier: 'run', script: 'script.cocoascript', handler: 'organize' },
          { name: 'Configure Symbol Organizer', identifier: 'config', script: 'script.cocoascript', handler: 'config' },
        ],
      },
      {
        'script.cocoascript': `
          @import 'functions.js'
          function organize(context) {
            context.command.setValue_forKey_onLayer([groupGranularityValue indexOfSelectedItem], "groupDepth", page);
          }
          function config(context) {
            context.command.setValue_forKey_onLayer([[groupDirectionValue selectedCell] tag], "sortDirection", page);
          }
        `,
        'functions.js': `
          function cleanup(symbolListInnerFrame, removeSymbols) {
            if ([symbolListInnerFrame subviews][0].state() == 1) return true
            return false
          }
        `,
      },
    )
    expect(detectCocoaScriptObjCSyntax('const x = [a, b, typeof c, a in b, new Foo(), obj[key]]')).toBeNull()
    expect(detectCocoaScriptObjCSyntax('const s = "[not objc]" // [comment objc]')).toBeNull()
    expect(detectCocoaScriptObjCSyntax('var v = [groupGranularityValue indexOfSelectedItem]')).not.toBeNull()

    for (const bundle of [pluginBundleFromZip(zipSync(entries)), await pluginBundleFromFiles(makeFolderFiles(entries))]) {
      for (const command of ['run', 'config']) {
        const ed = makeEditor()
        const beforeFd = encodeDocumentBinary(ed.authoredDocument)
        await expect(openPlugin(ed, bundle, { command })).rejects.toMatchObject({
          code: 'unsupported_api',
          message: expect.stringMatching(/CocoaScript Objective-C selector syntax/),
        })
        expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(beforeFd)
        expect(ed.canUndo).toBe(false)
      }
    }
  })

  it('#4323 preserves numeric version fields in valid-JSON legacy Sketch manifests', async () => {
    const entries = makeSketchEntries(
      {
        name: 'Name Artboards', identifier: 'com.tarngerine.name-artboards', version: 1.4,
        commands: [{ name: 'Run', identifier: 'run', script: 'run.js', handler: 'onRun' }],
      },
      {
        'run.js': 'function onRun(context) { context.document.showMessage(context.plugin.version()) }',
      },
    )
    const ed = makeEditor()
    const run = await openPlugin(ed, pluginBundleFromZip(zipSync(entries)), { command: 'run' })
    try {
      expect(run.notifications).toEqual(['1.4'])
    } finally {
      run.close()
    }
  })
})
