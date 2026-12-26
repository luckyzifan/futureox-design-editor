import { afterEach, describe, expect, it } from 'vitest'
import { createDesignAutomation } from '../../automation/core'
import { insertInstance, stampKeys } from '../../components'
import { emptySystem } from '../../design-system'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import {
  blank,
  defaultLayout,
  defaultSizing,
  defaultTextStyle,
  effect,
  node,
  paint,
  uid,
  validateDocument,
  type DesignDocument,
} from '../../model'
import { figmaColorToDocumentColor } from './colors'
import { toFigmaEffects } from './figma-paints'
import { figmaPluginGroupExtension } from './figma-plugin-group'
import { openPlugin, parsePluginManifest } from './index'
import {
  planSetInstancePropertiesOps,
  readComponentPropertiesOp,
  readComponentPropertyDefinitionsOp,
} from './session-component-ops'
import { sketch2026Extension } from './sketch-2026-host'
import { sketchInstanceOverrideExtension } from './sketch-instance-overrides'
import { buildSketchPluginBundle } from './sketch-plugin'
import { readTextRangeFontNames, readTextRangeProperty, styledTextSegments } from './text-segments'

const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

function mount(doc: DesignDocument) {
  const editor = new Editor(validateDocument(doc))
  editors.push(editor)
  return editor
}

function roundtrip(doc: DesignDocument): DesignDocument {
  return validateDocument(decodeDocumentBinary(encodeDocumentBinary(doc)) as DesignDocument)
}

function bytesOf(editor: Editor): Uint8Array {
  return encodeDocumentBinary(editor.authoredDocument)
}

const figmaManifest = parsePluginManifest({
  name: 'R17c Plugin Host Regressions',
  id: 'qa.r17c.plugin-host',
  api: '1.0.0',
  main: 'code.js',
  editorType: ['figma'],
  networkAccess: { allowedDomains: ['none'] },
})

async function runFigma(editor: Editor, main: string) {
  const messages: unknown[] = []
  const errors: unknown[] = []
  const plugin = await openPlugin(editor, { manifest: figmaManifest, main, ui: null }, {
    onPostMessage: message => messages.push(message),
    onError: error => errors.push(error),
  })
  try {
    return { messages, errors, closeMessage: plugin.closeMessage }
  } finally {
    plugin.close()
  }
}

async function runSketch(editor: Editor, source: string) {
  const bundle = buildSketchPluginBundle({
    name: 'R17c Sketch Host Regressions',
    identifier: 'qa.r17c.sketch-host',
    commands: [{ name: 'Run', identifier: 'run', script: 'code.js', handler: 'onRun' }],
  }, new Map([['code.js', `function onRun(context) {\n${source}\n}`]]))
  const controller = await openPlugin(editor, bundle, { onPostMessage: () => {} })
  try {
    return [...controller.logs]
  } finally {
    controller.close()
  }
}

const PNG_1X1_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg=='

describe('Issue #7354: figma-paints.ts and text-segments.ts', () => {
  it('honors ImagePaint scalingFactor, emits scalingFactor and imageTransform on readback, and preserves rotated FILL/FIT scaleMode', async () => {
    const editor = mount(blank('Issue 7354 image paints'))
    const { messages, errors } = await runFigma(editor, `
      const img = figma.createImage(figma.base64Decode(${JSON.stringify(PNG_1X1_BASE64)}))

      const tileRect = figma.createRectangle()
      tileRect.name = 'TileRect'
      tileRect.fills = [{ type: 'IMAGE', imageHash: img.hash, scaleMode: 'TILE', scalingFactor: 0.5, rotation: 30 }]
      const tileRead = tileRect.fills[0]

      // Legacy scale fallback still works, and scalingFactor takes precedence when both exist
      const legacyTile = figma.createRectangle()
      legacyTile.name = 'LegacyTile'
      legacyTile.fills = [{ type: 'IMAGE', imageHash: img.hash, scaleMode: 'TILE', scale: 0.25 }]
      const legacyRead = legacyTile.fills[0]

      // Shallow copy updating opacity on an origin-tracked TILE fill preserves tile metadata
      tileRect.fills = [{ ...tileRead, opacity: 0.6 }]
      const tileAfterOpacity = tileRect.fills[0]

      // Mutating scalingFactor on an origin-tracked TILE fill fails closed
      let tileMutateErr = null
      try {
        tileRect.fills = [{ ...tileAfterOpacity, scalingFactor: 0.25 }]
      } catch (err) {
        tileMutateErr = String(err)
      }

      const cropMatrix = [[0.5, 0, 0.25], [0, 0.5, 0.1]]
      const cropRect = figma.createRectangle()
      cropRect.name = 'CropRect'
      cropRect.fills = [{ type: 'IMAGE', imageHash: img.hash, scaleMode: 'CROP', imageTransform: cropMatrix }]
      const cropRead = cropRect.fills[0]

      const rotFill = figma.createRectangle()
      rotFill.name = 'RotFill'
      rotFill.fills = [{ type: 'IMAGE', imageHash: img.hash, scaleMode: 'FILL', rotation: 90 }]
      const rotFillRead = rotFill.fills[0]

      const rotFit = figma.createRectangle()
      rotFit.name = 'RotFit'
      rotFit.fills = [{ type: 'IMAGE', imageHash: img.hash, scaleMode: 'FIT', rotation: 45 }]
      const rotFitRead = rotFit.fills[0]

      figma.ui.postMessage({
        tileId: tileRect.id,
        tileRead,
        legacyRead,
        tileAfterOpacity,
        tileMutateErr,
        cropRead,
        rotFillRead,
        rotFitRead,
      })
      figma.closePlugin('ok')
    `)

    expect(errors).toEqual([])
    const report = messages[0] as Record<string, any>
    expect(report.tileRead).toMatchObject({ type: 'IMAGE', scaleMode: 'TILE', scalingFactor: 0.5, rotation: 30 })
    expect(report.legacyRead).toMatchObject({ type: 'IMAGE', scaleMode: 'TILE', scalingFactor: 0.25 })
    expect(report.tileAfterOpacity).toMatchObject({ scaleMode: 'TILE', scalingFactor: 0.5, opacity: 0.6 })
    expect(report.tileMutateErr).toMatch(/Editing crop, tiling, or image filters/)
    expect(report.cropRead.scaleMode).toBe('CROP')
    expect(report.cropRead.imageTransform).toEqual([[0.5, 0, 0.25], [0, 0.5, 0.1]])
    expect(report.rotFillRead.scaleMode).toBe('FILL')
    expect(report.rotFillRead.rotation).toBeCloseTo(90, 3)
    expect(report.rotFillRead.imageTransform).toBeUndefined()
    expect(report.rotFitRead.scaleMode).toBe('FIT')
    expect(report.rotFitRead.rotation).toBeCloseTo(45, 3)
    expect(report.rotFitRead.imageTransform).toBeUndefined()

    const saved = roundtrip(editor.authoredDocument)
    const tileNode = saved.nodes[report.tileId]
    expect(tileNode.fills[0].tile?.scale).toBeCloseTo(0.5, 6)
    expect(tileNode.fills[0].tile?.rotation).toBeCloseTo(30, 6)
  })

  it('preserves explicit opacity equal to defaultAlpha when node resolves a different mode alpha', async () => {
    const doc = blank('Issue 7354 dark mode bound opacity')
    doc.schemaVersion = 38
    const system = (doc.designSystem = emptySystem())
    system.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    system.activeModes.theme = 'Light'
    system.variables.brand = {
      name: 'Brand',
      kind: 'color',
      collection: 'theme',
      values: {
        Light: figmaColorToDocumentColor({ r: 1, g: 0, b: 0, a: 0.5 }),
        Dark: figmaColorToDocumentColor({ r: 0, g: 0, b: 1, a: 1.0 }),
      },
    }
    const darkFrame = node('frame', 0, 0, 120, 80)
    darkFrame.name = 'DarkFrame'
    darkFrame.variableModes = { theme: 'Dark' }
    const darkRect = node('rectangle', 10, 10, 40, 40)
    darkRect.name = 'DarkRect'
    darkRect.fills = [paint('#0000ff')]
    darkRect.bindings = { 'fills.0.color': 'brand' }
    darkFrame.children = [darkRect.id]

    const lightRect = node('rectangle', 140, 10, 40, 40)
    lightRect.name = 'LightRect'
    lightRect.fills = [paint('#ff0000')]

    doc.nodes = { [darkFrame.id]: darkFrame, [darkRect.id]: darkRect, [lightRect.id]: lightRect }
    doc.pages[0].children = [darkFrame.id, lightRect.id]

    const editor = mount(doc)
    const { messages, errors } = await runFigma(editor, `
      const dark = figma.getNodeById(${JSON.stringify(darkRect.id)})
      const light = figma.getNodeById(${JSON.stringify(lightRect.id)})
      const brand = figma.variables.getVariableById('brand')

      // Dark mode has effectiveAlpha = 1.0 while defaultAlpha (Light) = 0.5.
      // Writing opacity: 0.5 must keep independent multiplier 0.5, NOT snap back to 1.
      dark.fills = [{
        type: 'SOLID',
        color: { r: 0, g: 0, b: 1 },
        opacity: 0.5,
        boundVariables: { color: { type: 'VARIABLE_ALIAS', id: brand.id } },
      }]
      const darkRead = dark.fills[0]

      // Control: Light (default) mode binding with setBoundVariableForPaint still collapses to multiplier 1.
      light.fills = [figma.variables.setBoundVariableForPaint(light.fills[0], 'color', brand)]
      const lightRead = light.fills[0]

      figma.ui.postMessage({ darkOpacity: darkRead.opacity, lightOpacity: lightRead.opacity })
      figma.closePlugin('ok')
    `)

    expect(errors).toEqual([])
    const report = messages[0] as { darkOpacity: number; lightOpacity: number }
    expect(report.darkOpacity).toBeCloseTo(0.5, 5)
    expect(report.lightOpacity).toBeCloseTo(0.5, 5)
    expect(editor.authoredDocument.nodes[darkRect.id].fills[0].opacity).toBeCloseTo(0.5, 5)
    expect(editor.authoredDocument.nodes[darkRect.id].bindings).toEqual({ 'fills.0.color': 'brand' })
    expect(editor.authoredDocument.nodes[lightRect.id].fills[0].opacity).toBeCloseTo(1, 5)
    expect(roundtrip(editor.authoredDocument).nodes[darkRect.id].fills[0].opacity).toBeCloseTo(0.5, 5)
  })

  it('preserves plus-lighter/plus-darker effect blends and multiplies color channel alpha with effect opacity', async () => {
    // Direct unit check with both 8-digit hex (#rrggbbaa) and CSS Color 4 alpha syntax
    const hexDrop = effect('shadow')
    hexDrop.color = '#ff000080'
    hexDrop.opacity = 0.5
    hexDrop.blend = 'plus-lighter'
    const directHex = toFigmaEffects([hexDrop]) as Array<Record<string, any>>
    expect(directHex[0].blendMode).toBe('LINEAR_DODGE')
    expect(directHex[0].color.a).toBeCloseTo(0.5 * (128 / 255), 5)

    // Full validated document + QuickJS plugin check with CSS Color 4 alpha colors
    const doc = blank('Issue 7354 effects')
    doc.schemaVersion = 38
    const box = node('rectangle', 10, 10, 80, 60)
    const drop = effect('shadow')
    drop.color = figmaColorToDocumentColor({ r: 1, g: 0, b: 0, a: 0.5 })
    drop.opacity = 0.5
    drop.blend = 'plus-lighter'
    const inner = effect('inner-shadow')
    inner.color = figmaColorToDocumentColor({ r: 0, g: 1, b: 0, a: 0.5 })
    inner.opacity = 0.5
    inner.blend = 'plus-darker'
    const noiseFx = effect('noise')
    noiseFx.color = figmaColorToDocumentColor({ r: 0, g: 0, b: 1, a: 0.5 })
    noiseFx.opacity = 0.5
    noiseFx.blend = 'plus-lighter'
    noiseFx.noise = { mode: 'monotone', density: 0.4, noiseSize: [4, 4] }
    box.effects = [drop, inner, noiseFx]
    doc.nodes = { [box.id]: box }
    doc.pages[0].children = [box.id]

    const direct = toFigmaEffects(box.effects) as Array<Record<string, any>>
    expect(direct[0].blendMode).toBe('LINEAR_DODGE')
    expect(direct[0].color.a).toBeCloseTo(0.25, 5)
    expect(direct[1].blendMode).toBe('LINEAR_BURN')
    expect(direct[1].color.a).toBeCloseTo(0.25, 5)
    expect(direct[2].blendMode).toBe('LINEAR_DODGE')
    expect(direct[2].color.a).toBeCloseTo(0.25, 5)

    const editor = mount(doc)
    const { messages, errors } = await runFigma(editor, `
      const box = figma.getNodeById(${JSON.stringify(box.id)})
      figma.ui.postMessage(box.effects)
      figma.closePlugin('ok')
    `)
    expect(errors).toEqual([])
    const read = messages[0] as Array<Record<string, any>>
    expect(read[0].blendMode).toBe('LINEAR_DODGE')
    expect(read[0].color.a).toBeCloseTo(0.25, 5)
    expect(read[1].blendMode).toBe('LINEAR_BURN')
    expect(read[1].color.a).toBeCloseTo(0.25, 5)
    expect(read[2].blendMode).toBe('LINEAR_DODGE')
    expect(read[2].color.a).toBeCloseTo(0.25, 5)
  })

  it('normalizes Regular Italic to Italic consistently across styledTextSegments and readTextRangeFontNames with custom styleNameOf', () => {
    const t = node('text', 0, 0, 120, 40)
    t.text = 'Hello Bold'
    t.textStyle = { ...defaultTextStyle(), fontId: 'inter', weight: 400, italic: true }
    t.textRuns = [{ start: 6, end: 10, fontId: 'inter', weight: 700, italic: true }]
    const customHelpers = {
      familyOf: (id: string) => (id === 'inter' ? 'Inter' : id),
      styleNameOf: (weight: number) => (weight >= 700 ? 'Bold' : 'Regular'),
    }

    const segments = styledTextSegments(t, ['fontName'], 0, t.text.length, customHelpers) as unknown as Array<{ fontName: { family: string; style: string } }>
    const rangeNames = readTextRangeFontNames(t, 0, t.text.length, customHelpers)
    const firstRangeProp = readTextRangeProperty(t, 'fontName', 0, 5, customHelpers)

    expect(segments[0].fontName).toEqual({ family: 'Inter', style: 'Italic' })
    expect(segments[1].fontName).toEqual({ family: 'Inter', style: 'Bold Italic' })
    expect(rangeNames).toEqual([
      { family: 'Inter', style: 'Italic' },
      { family: 'Inter', style: 'Bold Italic' },
    ])
    expect(firstRangeProp).toEqual({ mixed: false, value: { family: 'Inter', style: 'Italic' } })
  })
})

describe('Issue #7353: sketch-instance-overrides.ts and sketch-2026-host.ts', () => {
  it('unbinds componentOverrides.<propId> and overrides[key].bindings.text when writing Sketch text overrides', async () => {
    const doc = blank('Issue 7353 text override unbind')
    doc.schemaVersion = 6
    const master = node('frame', 0, 0, 120, 40)
    master.name = 'ButtonMaster'
    const label = node('text', 8, 8, 80, 20)
    label.name = 'Label'
    label.text = 'Default Label'
    label.componentKey = 'label'
    const subtitle = node('text', 8, 28, 80, 16)
    subtitle.name = 'Subtitle'
    subtitle.text = 'Default Sub'
    subtitle.componentKey = 'subtitle'
    master.children = [label.id, subtitle.id]
    master.component = {
      variants: {},
      properties: {
        pLabel: { name: 'Label', kind: 'text', targetKey: 'label', defaultValue: 'Default Label' },
      },
    }
    doc.nodes = { [master.id]: master, [label.id]: label, [subtitle.id]: subtitle }
    doc.pages[0].children = [master.id]
    stampKeys(doc, master.id)

    const system = (doc.designSystem = emptySystem())
    system.collections.copy = { name: 'Copy', modes: ['Default'], defaultMode: 'Default' }
    system.activeModes.copy = 'Default'
    system.variables['v-label'] = {
      name: 'LabelVar',
      collection: 'copy',
      kind: 'string',
      values: { Default: 'Variable Label' },
    }

    const inst1Id = insertInstance(doc, master.id, doc.pages[0].id, { x: 160, y: 0 })
    doc.nodes[inst1Id].bindings = { 'componentOverrides.pLabel': 'v-label' }

    const inst2Id = insertInstance(doc, master.id, doc.pages[0].id, { x: 320, y: 0 })
    doc.nodes[inst2Id].instance!.overrides.subtitle = { bindings: { text: 'v-label' } }

    const editor = mount(doc)
    // Confirm variables are initially driving both instances before the plugin write
    const initialChild1 = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === inst1Id && n.instanceOrigin.key === 'label',
    )
    const initialChild2 = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === inst2Id && n.instanceOrigin.key === 'subtitle',
    )
    expect(initialChild1?.text).toBe('Variable Label')
    expect(initialChild2?.text).toBe('Variable Label')

    const before = bytesOf(editor)
    const logs = await runSketch(editor, `
      const sketch = require('sketch')
      const doc = sketch.getSelectedDocument()
      const i1 = doc.getLayerWithID(${JSON.stringify(inst1Id)})
      const i2 = doc.getLayerWithID(${JSON.stringify(inst2Id)})
      const o1 = i1.overrides.find(o => o.property === 'stringValue' && o.affectedLayer.name === 'Label')
      const o2 = i2.overrides.find(o => o.property === 'stringValue' && o.affectedLayer.name === 'Subtitle')
      o1.value = 'Plugin Text 1'
      o2.value = 'Plugin Text 2'
      console.log(JSON.stringify({
        after1: i1.overrides.find(o => o.property === 'stringValue' && o.affectedLayer.name === 'Label').value,
        after2: i2.overrides.find(o => o.property === 'stringValue' && o.affectedLayer.name === 'Subtitle').value,
      }))
    `)
    expect(JSON.parse(logs[0])).toEqual({ after1: 'Plugin Text 1', after2: 'Plugin Text 2' })

    const afterChild1 = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === inst1Id && n.instanceOrigin.key === 'label',
    )
    const afterChild2 = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === inst2Id && n.instanceOrigin.key === 'subtitle',
    )
    expect(afterChild1?.text).toBe('Plugin Text 1')
    expect(afterChild2?.text).toBe('Plugin Text 2')
    expect(editor.authoredDocument.nodes[inst1Id].bindings?.['componentOverrides.pLabel']).toBeUndefined()
    expect(editor.authoredDocument.nodes[inst2Id].instance?.overrides.subtitle?.bindings).toBeUndefined()

    const reloaded = roundtrip(editor.authoredDocument)
    const reloadedEditor = mount(reloaded)
    const reloadedChild1 = Object.values(reloadedEditor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === inst1Id && n.instanceOrigin.key === 'label',
    )
    expect(reloadedChild1?.text).toBe('Plugin Text 1')

    editor.undo()
    expect(bytesOf(editor)).toEqual(before)
  })

  it('resetOverride rematerializes nested symbol swaps to default and rejects locked instances and locked ancestors', async () => {
    const doc = blank('Issue 7353 resetOverride nested symbol + lock')
    doc.schemaVersion = 6

    const defaultBtn = node('frame', 0, 0, 80, 32)
    defaultBtn.name = 'DefaultButton'
    const defaultTxt = node('text', 4, 4, 60, 20)
    defaultTxt.name = 'DefaultLabel'
    defaultTxt.text = 'DefaultBtn'
    defaultBtn.children = [defaultTxt.id]
    defaultBtn.component = { variants: {}, properties: {} }

    const altBtn = node('frame', 100, 0, 80, 32)
    altBtn.name = 'AltButton'
    const altTxt = node('text', 4, 4, 60, 20)
    altTxt.name = 'AltLabel'
    altTxt.text = 'AltBtn'
    altBtn.children = [altTxt.id]
    altBtn.component = { variants: {}, properties: {} }

    const outerMaster = node('frame', 200, 0, 120, 60)
    outerMaster.name = 'OuterMaster'
    outerMaster.component = { variants: {}, properties: {} }

    doc.nodes = {
      [defaultBtn.id]: defaultBtn,
      [defaultTxt.id]: defaultTxt,
      [altBtn.id]: altBtn,
      [altTxt.id]: altTxt,
      [outerMaster.id]: outerMaster,
    }
    doc.pages[0].children = [defaultBtn.id, altBtn.id, outerMaster.id]
    stampKeys(doc, defaultBtn.id)
    stampKeys(doc, altBtn.id)

    const nestedSlotId = insertInstance(doc, defaultBtn.id, doc.pages[0].id, { x: 10, y: 10 }, outerMaster.id)
    doc.nodes[nestedSlotId].componentKey = 'btn'
    stampKeys(doc, outerMaster.id)

    const outerInstId = insertInstance(doc, outerMaster.id, doc.pages[0].id, { x: 0, y: 100 })
    doc.nodes[outerInstId].instance!.overrides.btn = { swapComponent: altBtn.id }

    const lockedInstId = insertInstance(doc, outerMaster.id, doc.pages[0].id, { x: 160, y: 100 })
    doc.nodes[lockedInstId].instance!.overrides.btn = { swapComponent: altBtn.id }
    doc.nodes[lockedInstId].locked = true

    const lockedGroup = node('group', 320, 100, 120, 60)
    lockedGroup.name = 'LockedAncestor'
    lockedGroup.locked = true
    doc.nodes[lockedGroup.id] = lockedGroup
    doc.pages[0].children.push(lockedGroup.id)
    const ancestorLockedInstId = insertInstance(doc, outerMaster.id, doc.pages[0].id, { x: 0, y: 0 }, lockedGroup.id)
    doc.nodes[ancestorLockedInstId].instance!.overrides.btn = { swapComponent: altBtn.id }

    const editor = mount(doc)
    const beforeNested = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === outerInstId && n.instanceOrigin.key === 'btn',
    )
    expect(beforeNested?.instance?.componentId).toBe(altBtn.id)

    const logs = await runSketch(editor, `
      const sketch = require('sketch')
      const doc = sketch.getSelectedDocument()
      const inst = doc.getLayerWithID(${JSON.stringify(outerInstId)})
      const symOv = inst.overrides.find(o => o.property === 'symbolID')
      const beforeVal = symOv.value
      const beforeDefault = symOv.isDefault
      symOv.reset()
      const afterRowVal = symOv.value
      const afterRowDefault = symOv.isDefault
      const freshOv = inst.overrides.find(o => o.property === 'symbolID')

      const lockedInst = doc.getLayerWithID(${JSON.stringify(lockedInstId)})
      const lockedSymOv = lockedInst.overrides.find(o => o.property === 'symbolID')
      let lockedResetErr = null
      try { lockedSymOv.reset() } catch (e) { lockedResetErr = String(e) }

      const ancLockedInst = doc.getLayerWithID(${JSON.stringify(ancestorLockedInstId)})
      const ancSymOv = ancLockedInst.overrides.find(o => o.property === 'symbolID')
      let ancLockedResetErr = null
      try { ancSymOv.reset() } catch (e) { ancLockedResetErr = String(e) }

      console.log(JSON.stringify({ beforeVal, beforeDefault, afterRowVal, afterRowDefault }))
      console.log(JSON.stringify({ freshVal: freshOv.value, freshDefault: freshOv.isDefault }))
      console.log(JSON.stringify({ lockedResetErr, ancLockedResetErr }))
    `)

    const r0 = JSON.parse(logs[0])
    const r1 = JSON.parse(logs[1])
    const r2 = JSON.parse(logs[2])
    expect(r0.beforeVal).toBe(altBtn.id)
    expect(r0.beforeDefault).toBe(false)
    expect(r0.afterRowVal).toBe(defaultBtn.id)
    expect(r0.afterRowDefault).toBe(true)
    expect(r1.freshVal).toBe(defaultBtn.id)
    expect(r1.freshDefault).toBe(true)
    expect(r2.lockedResetErr).toMatch(/locked/i)
    expect(r2.ancLockedResetErr).toMatch(/locked/i)

    const afterNested = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === outerInstId && n.instanceOrigin.key === 'btn',
    )
    expect(afterNested?.instance?.componentId).toBe(defaultBtn.id)
    const afterNestedText = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === outerInstId && n.kind === 'text',
    )
    expect(afterNestedText?.text).toBe('DefaultBtn')
    expect(editor.authoredDocument.nodes[lockedInstId].instance?.overrides.btn?.swapComponent).toBe(altBtn.id)
    expect(editor.authoredDocument.nodes[ancestorLockedInstId].instance?.overrides.btn?.swapComponent).toBe(altBtn.id)
    expect(() => roundtrip(editor.authoredDocument)).not.toThrow()
  })

  it('convertContainer clears illegal grid/auto-layout metadata and child sizing when converting to group or section', async () => {
    const doc = blank('Issue 7353 convertContainer')
    doc.schemaVersion = 38
    const gridToGroup = node('frame', 0, 0, 200, 120)
    gridToGroup.name = 'GridToGroup'
    gridToGroup.layout = { ...defaultLayout(), mode: 'grid', columns: 2 }
    gridToGroup.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
    const child1 = node('rectangle', 0, 0, 80, 40)
    child1.name = 'GridChild1'
    child1.sizing = {
      ...defaultSizing(),
      width: 'fill',
      height: 'fill',
      columnSpan: 2,
      rowSpan: 2,
      columnStart: 1,
      rowStart: 1,
      absolute: true,
    }
    gridToGroup.children = [child1.id]

    const gridToSection = node('frame', 240, 0, 200, 120)
    gridToSection.name = 'GridToSection'
    gridToSection.layout = { ...defaultLayout(), mode: 'grid', columns: 2 }
    gridToSection.sizing = { ...defaultSizing(), width: 'hug', height: 'fixed' }
    const child2 = node('rectangle', 0, 0, 80, 40)
    child2.name = 'GridChild2'
    child2.sizing = { ...defaultSizing(), width: 'fill', columnSpan: 2 }
    gridToSection.children = [child2.id]

    doc.nodes = {
      [gridToGroup.id]: gridToGroup,
      [child1.id]: child1,
      [gridToSection.id]: gridToSection,
      [child2.id]: child2,
    }
    doc.pages[0].children = [gridToGroup.id, gridToSection.id]

    const editor = mount(doc)
    const logs = await runSketch(editor, `
      const sketch = require('sketch')
      const doc = sketch.getSelectedDocument()
      const g = doc.getLayerWithID(${JSON.stringify(gridToGroup.id)})
      const s = doc.getLayerWithID(${JSON.stringify(gridToSection.id)})
      console.log(JSON.stringify({ gOk: g.convertToGroup(), sOk: s.convertToSection() }))
    `)
    expect(JSON.parse(logs[0])).toEqual({ gOk: true, sOk: true })

    const saved = roundtrip(editor.authoredDocument)
    const groupNode = saved.nodes[gridToGroup.id]
    expect(groupNode.kind).toBe('group')
    expect(groupNode.layout).toBeUndefined()
    expect(groupNode.sizing?.width).toBe('fixed')
    expect(groupNode.sizing?.height).toBe('fixed')
    expect(saved.nodes[child1.id].sizing?.width).toBe('fixed')
    expect(saved.nodes[child1.id].sizing?.height).toBe('fixed')
    expect(saved.nodes[child1.id].sizing?.columnSpan).toBe(1)
    expect(saved.nodes[child1.id].sizing?.rowSpan).toBe(1)
    expect(saved.nodes[child1.id].sizing?.columnStart).toBeUndefined()
    expect(saved.nodes[child1.id].sizing?.rowStart).toBeUndefined()
    expect(saved.nodes[child1.id].sizing?.absolute).toBe(false)

    const sectionNode = saved.nodes[gridToSection.id]
    expect(sectionNode.kind).toBe('section')
    expect(sectionNode.layout).toBeUndefined()
    expect(sectionNode.sizing?.width).toBe('fixed')
    expect(saved.nodes[child2.id].sizing?.width).toBe('fixed')
    expect(saved.nodes[child2.id].sizing?.columnSpan).toBe(1)
  })

  it('setVariantProperties migrates instance componentVariants.* bindings on axis rename and removal without Rust rejection', async () => {
    const doc = blank('Issue 7353 setVariantProperties binding migration')
    doc.schemaVersion = 6
    const set = node('section', 0, 0, 240, 120)
    set.name = 'ButtonSet'
    set.componentSet = true
    const vDefault = node('frame', 10, 10, 80, 40)
    vDefault.name = 'Default'
    vDefault.component = { variants: { State: 'Default', Size: 'M' }, properties: {} }
    const vHover = node('frame', 110, 10, 80, 40)
    vHover.name = 'Hover'
    vHover.component = { variants: { State: 'Hover', Size: 'M' }, properties: {} }
    set.children = [vDefault.id, vHover.id]
    doc.nodes = { [set.id]: set, [vDefault.id]: vDefault, [vHover.id]: vHover }
    doc.pages[0].children = [set.id]

    const system = (doc.designSystem = emptySystem())
    system.collections.ui = { name: 'UI', modes: ['Light'], defaultMode: 'Light' }
    system.activeModes.ui = 'Light'
    system.variables['v-state'] = { name: 'StateVar', collection: 'ui', kind: 'string', values: { Light: 'Hover' } }
    system.variables['v-size'] = { name: 'SizeVar', collection: 'ui', kind: 'string', values: { Light: 'M' } }

    const instId = insertInstance(doc, vDefault.id, doc.pages[0].id, { x: 0, y: 160 })
    doc.nodes[instId].bindings = {
      'componentVariants.State': 'v-state',
      'componentVariants.Size': 'v-size',
    }

    const editor = mount(doc)
    const api = createDesignAutomation(editor, [sketch2026Extension, sketchInstanceOverrideExtension])
    const renameRes = api.execute({
      method: 'batch.apply',
      documentId: editor.state.doc.id,
      session: editor.sessionGeneration,
      expectedRevision: editor.state.version,
      params: {
        operations: [{
          method: 'plugin.sketch.compat2026',
          params: {
            action: 'setVariantProperties',
            id: set.id,
            properties: [
              { name: 'Status', values: ['Default', 'Hover'] },
              { name: 'Size', values: ['M'] },
            ],
          },
        }],
      },
    })
    expect(renameRes.ok).toBe(true)
    expect(editor.authoredDocument.nodes[instId].bindings).toEqual({
      'componentVariants.Status': 'v-state',
      'componentVariants.Size': 'v-size',
    })
    expect(editor.authoredDocument.nodes[vHover.id].component?.variants).toEqual({ Status: 'Hover', Size: 'M' })

    // Also remove Size axis: componentVariants.Size must be dropped cleanly
    const removeAxisRes = api.execute({
      method: 'batch.apply',
      documentId: editor.state.doc.id,
      session: editor.sessionGeneration,
      expectedRevision: editor.state.version,
      params: {
        operations: [{
          method: 'plugin.sketch.compat2026',
          params: {
            action: 'setVariantProperties',
            id: set.id,
            properties: [{ name: 'Status', values: ['Default', 'Hover'] }],
          },
        }],
      },
    })
    expect(removeAxisRes.ok).toBe(true)
    expect(editor.authoredDocument.nodes[instId].bindings).toEqual({
      'componentVariants.Status': 'v-state',
    })
    expect(() => roundtrip(editor.authoredDocument)).not.toThrow()
  })

  it('variantSets only enumerates visible userPages and never leaks external read-only libraries or hidden internal pages', async () => {
    const doc = blank('Issue 7353 variantSets page isolation')
    doc.schemaVersion = 6

    const localSet = node('section', 0, 0, 160, 80)
    localSet.name = 'LocalVariantSet'
    localSet.componentSet = true
    const localVar = node('frame', 10, 10, 60, 40)
    localVar.name = 'Default'
    localVar.component = { variants: { State: 'Default' }, properties: {} }
    localSet.children = [localVar.id]
    doc.pages[0].children = [localSet.id]

    const libPageId = uid()
    const extSet = node('section', 0, 0, 160, 80)
    extSet.name = 'ExtLibVariantSet'
    extSet.componentSet = true
    const extVar = node('frame', 10, 10, 60, 40)
    extVar.name = 'Default'
    extVar.component = { variants: { State: 'Default' }, properties: {} }
    extSet.children = [extVar.id]

    const internalPageId = uid()
    const hiddenSet = node('section', 0, 0, 160, 80)
    hiddenSet.name = 'HiddenInternalVariantSet'
    hiddenSet.componentSet = true
    const hiddenVar = node('frame', 10, 10, 60, 40)
    hiddenVar.name = 'Default'
    hiddenVar.component = { variants: { State: 'Default' }, properties: {} }
    hiddenSet.children = [hiddenVar.id]

    doc.pages.push(
      { id: libPageId, name: 'External Library', background: '#f5f5f5', children: [extSet.id] },
      { id: internalPageId, name: 'Internal', background: '#f5f5f5', children: [hiddenSet.id] },
    )
    doc.nodes = {
      [localSet.id]: localSet,
      [localVar.id]: localVar,
      [extSet.id]: extSet,
      [extVar.id]: extVar,
      [hiddenSet.id]: hiddenSet,
      [hiddenVar.id]: hiddenVar,
    }
    doc.designSystem = {
      ...emptySystem(),
      libraries: {
        ext: {
          name: 'External Read-Only Lib',
          version: 1,
          digest: 'digest-ext',
          pageId: libPageId,
          componentIds: [extVar.id],
          nodeMap: { remoteExtSet: extSet.id, remoteExtVar: extVar.id },
        },
      },
      sketchContainers: {
        figDocument: { source: 'figma', internalPages: [internalPageId] },
      },
    }

    const editor = mount(doc)
    const logs = await runSketch(editor, `
      const sketch = require('sketch')
      const doc = sketch.getSelectedDocument()
      const localNames = doc.getVariantSets().map(s => s.name)
      const libRefs = sketch.Library.getImportableVariantSetReferencesForDocument(doc).map(r => r.name)
      console.log(JSON.stringify({ localNames, libRefs }))
    `)
    const report = JSON.parse(logs[0])
    expect(report.localNames).toEqual(['LocalVariantSet'])
    expect(report.libRefs).toEqual(['ExtLibVariantSet'])
  })
})

describe('Issue #7352: session-component-ops.ts', () => {
  it('exposes VARIANT boundVariables and unbinds componentVariants.* on literal setProperties without snapping back', async () => {
    const doc = blank('Issue 7352 variant binding unbind')
    doc.schemaVersion = 6
    const set = node('section', 0, 0, 220, 80)
    set.name = 'StateButton'
    set.componentSet = true
    const vDefault = node('frame', 10, 10, 80, 40)
    vDefault.name = 'State=Default'
    vDefault.component = { variants: { State: 'Default' }, properties: {} }
    const vHover = node('frame', 110, 10, 80, 40)
    vHover.name = 'State=Hover'
    vHover.component = { variants: { State: 'Hover' }, properties: {} }
    set.children = [vDefault.id, vHover.id]
    doc.nodes = { [set.id]: set, [vDefault.id]: vDefault, [vHover.id]: vHover }
    doc.pages[0].children = [set.id]

    const system = (doc.designSystem = emptySystem())
    system.collections.modes = { name: 'Modes', modes: ['A', 'B'], defaultMode: 'A' }
    system.activeModes.modes = 'A'
    system.variables['var-state'] = {
      name: 'StateVar',
      collection: 'modes',
      kind: 'string',
      values: { A: 'Default', B: 'Default' },
    }

    const instId = insertInstance(doc, vDefault.id, doc.pages[0].id, { x: 0, y: 120 })
    doc.nodes[instId].bindings = { 'componentVariants.State': 'var-state' }

    const editor = mount(doc)
    const before = bytesOf(editor)

    const { messages, errors } = await runFigma(editor, `
      const inst = figma.getNodeById(${JSON.stringify(instId)})
      const beforeProps = inst.componentProperties
      // Invalid variant must fail closed and leave binding intact
      let badErr = null
      try { inst.setProperties({ State: 'Missing' }) } catch (e) { badErr = String(e) }
      const afterBadProps = inst.componentProperties
      // Literal switch must unbind componentVariants.State and stay on Hover
      inst.setProperties({ State: 'Hover' })
      const afterProps = inst.componentProperties
      figma.ui.postMessage({
        beforeProps,
        badErr,
        afterBadProps,
        afterProps,
        mainId: inst.mainComponent.id,
      })
      figma.closePlugin('ok')
    `)

    expect(errors).toEqual([])
    const report = messages[0] as Record<string, any>
    expect(report.beforeProps.State).toEqual({
      type: 'VARIANT',
      value: 'Default',
      boundVariables: { value: { type: 'VARIABLE_ALIAS', id: 'var-state' } },
    })
    expect(report.badErr).toMatch(/No variant matches/)
    expect(report.afterBadProps.State.boundVariables).toEqual({
      value: { type: 'VARIABLE_ALIAS', id: 'var-state' },
    })
    expect(report.afterProps.State).toEqual({ type: 'VARIANT', value: 'Hover' })
    expect(report.mainId).toBe(vHover.id)
    expect(editor.state.doc.nodes[instId].instance?.componentId).toBe(vHover.id)
    expect(editor.authoredDocument.nodes[instId].bindings?.['componentVariants.State']).toBeUndefined()

    const reloaded = roundtrip(editor.authoredDocument)
    expect(reloaded.nodes[instId].instance?.componentId).toBe(vHover.id)
    expect(reloaded.nodes[instId].bindings?.['componentVariants.State']).toBeUndefined()

    editor.undo()
    expect(bytesOf(editor)).toEqual(before)
  })

  it('supports ComponentSet -> Section -> Variant for reading properties, definitions, variantGroupProperties, and setProperties switching', async () => {
    const doc = blank('Issue 7352 section grouped variants')
    doc.schemaVersion = 6
    const set = node('section', 0, 0, 300, 140)
    set.name = 'GroupedButton'
    set.componentSet = true
    const groupSection = node('section', 20, 20, 260, 100)
    groupSection.name = 'GroupSection'

    const vDefault = node('frame', 10, 10, 80, 40)
    vDefault.name = 'State=Default'
    const labelDefault = node('text', 4, 4, 60, 20)
    labelDefault.text = 'Submit'
    labelDefault.componentKey = 'label'
    vDefault.children = [labelDefault.id]
    vDefault.component = { variants: { State: 'Default' }, properties: {} }

    const vHover = node('frame', 110, 10, 80, 40)
    vHover.name = 'State=Hover'
    const labelHover = node('text', 4, 4, 60, 20)
    labelHover.text = 'Submit'
    labelHover.componentKey = 'label'
    vHover.children = [labelHover.id]
    vHover.component = { variants: { State: 'Hover' }, properties: {} }

    set.componentSetProperties = {
      pLabel: { name: 'Label', kind: 'text', targetKey: 'label', defaultValue: 'Submit' },
    }
    groupSection.children = [vDefault.id, vHover.id]
    set.children = [groupSection.id]
    doc.nodes = {
      [set.id]: set,
      [groupSection.id]: groupSection,
      [vDefault.id]: vDefault,
      [labelDefault.id]: labelDefault,
      [vHover.id]: vHover,
      [labelHover.id]: labelHover,
    }
    doc.pages[0].children = [set.id]
    stampKeys(doc, vDefault.id)
    stampKeys(doc, vHover.id)

    const instId = insertInstance(doc, vDefault.id, doc.pages[0].id, { x: 0, y: 180 })
    const editor = mount(doc)

    // Direct helper assertions
    expect(readComponentPropertiesOp(editor.state.doc, { id: instId })).toEqual({
      'Label#pLabel': { type: 'TEXT', value: 'Submit' },
      State: { type: 'VARIANT', value: 'Default' },
    })
    expect(readComponentPropertyDefinitionsOp(editor.state.doc, { id: set.id }, 'variantGroupProperties', 500)).toEqual({
      State: { values: ['Default', 'Hover'] },
    })
    expect(readComponentPropertyDefinitionsOp(editor.state.doc, { id: set.id }, 'componentPropertyDefinitions', 500)).toEqual({
      'Label#pLabel': { type: 'TEXT', defaultValue: 'Submit' },
      State: { type: 'VARIANT', defaultValue: 'Default', variantOptions: ['Default', 'Hover'] },
    })
    expect(planSetInstancePropertiesOps(editor.state.doc, { id: instId, properties: { State: 'Hover' } })).toEqual([
      { method: 'component.swap', params: { nodeId: instId, componentId: vHover.id } },
    ])

    // Full QuickJS Figma plugin end-to-end verification
    const { messages, errors } = await runFigma(editor, `
      const setNode = figma.getNodeById(${JSON.stringify(set.id)})
      const inst = figma.getNodeById(${JSON.stringify(instId)})
      const beforeProps = inst.componentProperties
      const beforeVariantProps = inst.variantProperties
      const groupProps = setNode.variantGroupProperties
      const defs = setNode.componentPropertyDefinitions
      inst.setProperties({ State: 'Hover' })
      const afterProps = inst.componentProperties
      const afterVariantProps = inst.variantProperties
      figma.ui.postMessage({
        beforeProps,
        beforeVariantProps,
        groupProps,
        defs,
        afterProps,
        afterVariantProps,
        mainId: inst.mainComponent.id,
      })
      figma.closePlugin('ok')
    `)
    expect(errors).toEqual([])
    const report = messages[0] as Record<string, any>
    expect(report.beforeProps).toEqual({
      'Label#pLabel': { type: 'TEXT', value: 'Submit' },
      State: { type: 'VARIANT', value: 'Default' },
    })
    expect(report.beforeVariantProps).toEqual({ State: 'Default' })
    expect(report.groupProps).toEqual({ State: { values: ['Default', 'Hover'] } })
    expect(report.defs).toEqual({
      'Label#pLabel': { type: 'TEXT', defaultValue: 'Submit' },
      State: { type: 'VARIANT', defaultValue: 'Default', variantOptions: ['Default', 'Hover'] },
    })
    expect(report.afterProps).toEqual({
      'Label#pLabel': { type: 'TEXT', value: 'Submit' },
      State: { type: 'VARIANT', value: 'Hover' },
    })
    expect(report.afterVariantProps).toEqual({ State: 'Hover' })
    expect(report.mainId).toBe(vHover.id)
    expect(roundtrip(editor.authoredDocument).nodes[instId].instance?.componentId).toBe(vHover.id)
  })
})

describe('Issue #7351: figma-plugin-group.ts', () => {
  it('fails closed atomically on cross-parent figma.group() with locked target without deleting source group or moving children', async () => {
    const doc = blank('Issue 7351 atomic cross-parent group')
    const frameA = node('frame', 0, 0, 200, 200)
    frameA.name = 'FrameA'
    const lockedInA = node('rectangle', 10, 10, 40, 40)
    lockedInA.name = 'LockedInA'
    lockedInA.locked = true
    frameA.children = [lockedInA.id]

    const groupB = node('group', 240, 0, 60, 60)
    groupB.name = 'GroupB'
    const rectInB = node('rectangle', 5, 5, 40, 40)
    rectInB.name = 'RectInB'
    groupB.children = [rectInB.id]

    doc.nodes = {
      [frameA.id]: frameA,
      [lockedInA.id]: lockedInA,
      [groupB.id]: groupB,
      [rectInB.id]: rectInB,
    }
    doc.pages[0].children = [frameA.id, groupB.id]

    const editor = mount(doc)
    const before = bytesOf(editor)

    await expect(runFigma(editor, `
      const frameA = figma.getNodeById(${JSON.stringify(frameA.id)})
      const lockedInA = figma.getNodeById(${JSON.stringify(lockedInA.id)})
      const rectInB = figma.getNodeById(${JSON.stringify(rectInB.id)})
      figma.group([lockedInA, rectInB], frameA)
      figma.closePlugin('unexpected')
    `)).rejects.toThrow(/locked/i)

    expect(editor.authoredDocument.nodes[groupB.id]).toBeDefined()
    expect(editor.authoredDocument.nodes[groupB.id].children).toEqual([rectInB.id])
    expect(editor.authoredDocument.nodes[frameA.id].children).toEqual([lockedInA.id])
    expect(bytesOf(editor)).toEqual(before)
    expect(editor.canUndo).toBe(false)
  })

  it('computes exact target insertion slot for cross-parent figma.group(nodes, parent, index) and cleans emptied source groups atomically', async () => {
    const doc = blank('Issue 7351 cross-parent index')
    const r0 = node('rectangle', 0, 0, 30, 20); r0.name = 'R0'
    const r1 = node('rectangle', 40, 0, 30, 20); r1.name = 'R1'
    const r2 = node('rectangle', 80, 0, 30, 20); r2.name = 'R2'
    const other = node('frame', 140, 0, 80, 60); other.name = 'Other'
    const rOther = node('text', 10, 12, 40, 20); rOther.name = 'ROther'; rOther.text = 'Hello'
    other.children = [rOther.id]
    doc.nodes = { [r0.id]: r0, [r1.id]: r1, [r2.id]: r2, [other.id]: other, [rOther.id]: rOther }
    doc.pages[0].children = [r0.id, r1.id, r2.id, other.id]

    const editor = mount(doc)
    const before = bytesOf(editor)

    const { messages, errors } = await runFigma(editor, `
      const page = figma.currentPage
      const r0 = figma.getNodeById(${JSON.stringify(r0.id)})
      const rOther = figma.getNodeById(${JSON.stringify(rOther.id)})
      const grp = figma.group([r0, rOther], page, 2)
      grp.name = 'Grouped'
      figma.ui.postMessage({
        groupId: grp.id,
        order: page.children.map(n => n.name),
        childIds: grp.children.map(n => n.id),
      })
      figma.closePlugin('ok')
    `)

    expect(errors).toEqual([])
    const report = messages[0] as { groupId: string; order: string[]; childIds: string[] }
    expect(report.order).toEqual(['R1', 'Grouped', 'R2', 'Other'])
    expect(report.childIds).toEqual([r0.id, rOther.id])

    const saved = roundtrip(editor.authoredDocument)
    const grp = saved.nodes[report.groupId]
    const movedOther = saved.nodes[rOther.id]
    // World position of rOther was (140 + 10, 0 + 12) = (150, 12)
    expect(grp.transform[4] + movedOther.transform[4]).toBeCloseTo(150, 3)
    expect(grp.transform[5] + movedOther.transform[5]).toBeCloseTo(12, 3)

    editor.undo()
    expect(bytesOf(editor)).toEqual(before)

    // Cross-parent grouping that empties a source GroupNode deletes it atomically on success
    const doc2 = blank('Issue 7351 cross-parent empties group')
    const keep = node('rectangle', 0, 0, 20, 20); keep.name = 'Keep'
    const srcGroup = node('group', 60, 0, 40, 40); srcGroup.name = 'SrcGroup'
    const lone = node('rectangle', 5, 5, 20, 20); lone.name = 'Lone'
    srcGroup.children = [lone.id]
    doc2.nodes = { [keep.id]: keep, [srcGroup.id]: srcGroup, [lone.id]: lone }
    doc2.pages[0].children = [keep.id, srcGroup.id]
    const editor2 = mount(doc2)
    const before2 = bytesOf(editor2)

    const res2 = await runFigma(editor2, `
      const page = figma.currentPage
      const grp = figma.group([figma.getNodeById(${JSON.stringify(keep.id)}), figma.getNodeById(${JSON.stringify(lone.id)})], page, 0)
      grp.name = 'Merged'
      figma.ui.postMessage({ order: page.children.map(n => n.name) })
      figma.closePlugin('ok')
    `)
    expect(res2.errors).toEqual([])
    expect((res2.messages[0] as { order: string[] }).order).toEqual(['Merged'])
    expect(editor2.authoredDocument.nodes[srcGroup.id]).toBeUndefined()
    editor2.undo()
    expect(bytesOf(editor2)).toEqual(before2)
  })

  it('rejects out-of-bounds index=99 on component/instance roots in both figma.group() and plugin.figma.group', async () => {
    const doc = blank('Issue 7351 component root oob index')
    const comp = node('frame', 10, 10, 80, 40)
    comp.name = 'Comp'
    comp.component = { variants: {}, properties: {} }
    doc.nodes = { [comp.id]: comp }
    doc.pages[0].children = [comp.id]

    const editor = mount(doc)
    const before = bytesOf(editor)

    await expect(runFigma(editor, `
      const comp = figma.getNodeById(${JSON.stringify(comp.id)})
      figma.group([comp], figma.currentPage, 99)
      figma.closePlugin('unexpected')
    `)).rejects.toThrow(/index/i)
    expect(bytesOf(editor)).toEqual(before)
    expect(editor.canUndo).toBe(false)

    // Direct plugin.figma.group extension call must also fail closed with invalid_value
    const api = createDesignAutomation(editor, [figmaPluginGroupExtension])
    const directRes = api.execute({
      method: 'batch.apply',
      documentId: editor.state.doc.id,
      session: editor.sessionGeneration,
      expectedRevision: editor.state.version,
      params: {
        operations: [{
          method: 'plugin.figma.group',
          params: {
            ids: [comp.id],
            parentId: doc.pages[0].id,
            id: 'grp-oob',
            index: 99,
          },
        }],
      },
    })
    expect(directRes.ok).toBe(false)
    if (!directRes.ok) {
      expect(directRes.error.code).toBe('invalid_value')
      expect(directRes.error.message).toMatch(/index/i)
    }
    expect(bytesOf(editor)).toEqual(before)

    // Valid index=1 on component root succeeds cleanly
    const valid = await runFigma(editor, `
      const comp = figma.getNodeById(${JSON.stringify(comp.id)})
      const grp = figma.group([comp], figma.currentPage, 1)
      grp.name = 'CompGroup'
      figma.ui.postMessage({ id: grp.id, order: figma.currentPage.children.map(n => n.name) })
      figma.closePlugin('ok')
    `)
    expect(valid.errors).toEqual([])
    expect((valid.messages[0] as { order: string[] }).order).toEqual(['CompGroup'])
  })
})
