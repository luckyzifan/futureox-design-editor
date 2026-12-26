import { describe, expect, test } from 'vitest'
import { zipSync, strToU8 } from 'fflate'
import { Editor } from './engine'
import { blank, node, paint, stroke, uid, validateDocument, type DesignDocument, type Paint } from './model'
import { emptySystem, installLibrary, publishLibrary, uninstallLibrary } from './design-system'
import { defineProperty, insertInstance, stampKeys } from './components'
import { assignSlot, declareSlot } from './component-slots'
import { interfacePreference } from './interface-preference'
import {
  makeSolidAvatarPngDataUrl,
  parseTxtDataset,
  populateSketchData,
  populateSketchDataOverride,
  refreshSketchData,
  registerSketchDataset,
} from './sketch-data'
import { syncInstanceOverrideTextStyle } from './sketch-library-resources'
import {
  previewLibraryResources,
  previewLibrarySwaps,
  replaceLibraryInstances,
  replaceSingleLibraryWithPackage,
} from './sketch-library-replacement'
import { sketchMaskWithShapeActionExtension, sketchMaskExtension } from './plugins/rich-host/sketch-masking'
import { PluginApiError } from './plugins/rich-host/errors'
import { openPlugin, parsePluginManifest, pluginBundleFromZip } from './plugins/rich-host'

const IMG_A = makeSolidAvatarPngDataUrl([220, 38, 38], [254, 226, 226])
const IMG_B = makeSolidAvatarPngDataUrl([22, 163, 74], [220, 252, 231])
const IMG_C = makeSolidAvatarPngDataUrl([37, 99, 235], [219, 234, 254])

function makeImagePaint(dataUrl: string, visible = true): Paint {
  return { ...paint('#ffffff', 'image'), image: dataUrl, fit: 'cover', visible }
}

function makeSketchBundle(script: string) {
  const manifest = {
    name: 'Mask Action Test',
    identifier: 'test.mask.action.7320',
    version: '1.0.0',
    commands: [{ name: 'Run', identifier: 'run', script: 'script.js', handler: 'onRun' }],
  }
  return pluginBundleFromZip(
    zipSync({
      'Plugin.sketchplugin/Contents/Sketch/manifest.json': strToU8(JSON.stringify(manifest)),
      'Plugin.sketchplugin/Contents/Sketch/script.js': strToU8(script),
    }),
  )
}

function findMaterialized(doc: DesignDocument, ownerId: string, key: string) {
  return Object.values(doc.nodes).find(
    n => n.instanceOrigin?.owner === ownerId && n.instanceOrigin.key === key,
  )
}

describe('Issue #7323: Sketch Data nested swaps, nested properties, stacked images, and text variable bindings', () => {
  test('populates text inside swapComponent-replaced and instance-swap-replaced nested symbols without ghost overrides', () => {
    const doc = blank('Swapped nested symbol populate')
    doc.schemaVersion = 38
    const pageId = doc.pages[0].id

    const symA = node('frame', 0, 0, 120, 40)
    symA.name = 'SymA'
    symA.component = { variants: {}, properties: {} }
    const txtA = node('text', 0, 0, 100, 20)
    txtA.name = 'name'
    txtA.text = 'DefaultA'
    txtA.componentKey = 'text-a'
    symA.children = [txtA.id]

    const symB = node('frame', 200, 0, 120, 40)
    symB.name = 'SymB'
    symB.component = { variants: {}, properties: {} }
    const txtB = node('text', 0, 0, 100, 20)
    txtB.name = 'name'
    txtB.text = 'SwappedB_Untouched'
    txtB.componentKey = 'text-b'
    symB.children = [txtB.id]

    const card = node('frame', 400, 0, 160, 60)
    card.name = 'OuterCard'
    card.component = { variants: {}, properties: {} }

    doc.nodes[symA.id] = symA
    doc.nodes[txtA.id] = txtA
    doc.nodes[symB.id] = symB
    doc.nodes[txtB.id] = txtB
    doc.nodes[card.id] = card
    doc.pages[0].children.push(symA.id, symB.id, card.id)

    stampKeys(doc, symA.id)
    stampKeys(doc, symB.id)

    const slotInstId = insertInstance(doc, symA.id, pageId, { x: 10, y: 10 }, card.id)
    doc.nodes[slotInstId].componentKey = 'slot-badge'
    stampKeys(doc, card.id)
    const swapPropId = defineProperty(doc, slotInstId, 'instance-swap', 'Badge')

    // Instance 1: swapped via overrides['slot-badge'].swapComponent
    const instSwapOverrideId = insertInstance(doc, card.id, pageId, { x: 0, y: 120 })
    doc.nodes[instSwapOverrideId].instance!.overrides['slot-badge'] = { swapComponent: symB.id }

    // Instance 2: swapped via instance-swap component property value
    const instSwapPropId = insertInstance(doc, card.id, pageId, { x: 200, y: 120 })
    doc.nodes[instSwapPropId].instance!.propertyValues[swapPropId] = symB.id

    const editor = new Editor(doc)
    try {
      const matBefore1 = findMaterialized(editor.authoredDocument, instSwapOverrideId, 'slot-badge/text-b')
      expect(matBefore1?.text).toBe('SwappedB_Untouched')
      const matBefore2 = findMaterialized(editor.authoredDocument, instSwapPropId, 'slot-badge/text-b')
      expect(matBefore2?.text).toBe('SwappedB_Untouched')

      const res = populateSketchData(editor, {
        datasetId: 'builtin-team-json',
        targetIds: [instSwapOverrideId, instSwapPropId],
        order: 'sequential',
        field: 'name',
      })
      expect(res.populated).toBe(2)

      const after = editor.authoredDocument
      validateDocument(after)

      // Both instances must update SymB's materialized text and must NOT write ghost overrides against SymA's text-a
      const matAfter1 = findMaterialized(after, instSwapOverrideId, 'slot-badge/text-b')
      expect(matAfter1?.text).toBe('林知夏')
      expect(after.nodes[instSwapOverrideId].instance!.overrides['slot-badge/text-a']).toBeUndefined()
      expect(after.nodes[instSwapOverrideId].instance!.overrides['slot-badge/text-b']?.text).toBe('林知夏')

      const matAfter2 = findMaterialized(after, instSwapPropId, 'slot-badge/text-b')
      expect(matAfter2?.text).toBe('陈叙白')
      expect(after.nodes[instSwapPropId].instance!.overrides['slot-badge/text-a']).toBeUndefined()
      expect(after.nodes[instSwapPropId].instance!.overrides['slot-badge/text-b']?.text).toBe('陈叙白')
    } finally {
      editor.dispose()
    }
  })

  test('writes nested component text property into overrides[nestedKey].propertyValues without polluting outer instance.propertyValues', () => {
    const doc = blank('Nested component text prop')
    doc.schemaVersion = 38
    const pageId = doc.pages[0].id

    const inner = node('frame', 0, 0, 120, 40)
    inner.name = 'InnerBadge'
    inner.component = { variants: {}, properties: {} }
    const innerLabel = node('text', 0, 0, 100, 20)
    innerLabel.name = 'name'
    innerLabel.text = 'OldInner'
    innerLabel.componentKey = 'inner-label'
    inner.children = [innerLabel.id]

    const outer = node('frame', 200, 0, 180, 60)
    outer.name = 'OuterCard'
    outer.component = { variants: {}, properties: {} }

    doc.nodes[inner.id] = inner
    doc.nodes[innerLabel.id] = innerLabel
    doc.nodes[outer.id] = outer
    doc.pages[0].children.push(inner.id, outer.id)

    stampKeys(doc, inner.id)
    const nestedPropId = defineProperty(doc, innerLabel.id, 'text', 'Label')

    const nestedInstId = insertInstance(doc, inner.id, pageId, { x: 10, y: 10 }, outer.id)
    doc.nodes[nestedInstId].componentKey = 'badge'
    stampKeys(doc, outer.id)

    const outerInstId = insertInstance(doc, outer.id, pageId, { x: 0, y: 120 })
    const editor = new Editor(doc)
    try {
      const res = populateSketchData(editor, {
        datasetId: 'builtin-team-json',
        targetIds: [outerInstId],
        order: 'sequential',
        field: 'name',
      })
      expect(res.populated).toBe(1)

      const after = editor.authoredDocument
      validateDocument(after)
      const outerInst = after.nodes[outerInstId].instance!
      expect(outerInst.propertyValues[nestedPropId]).toBeUndefined()
      expect((outerInst.overrides.badge?.propertyValues as Record<string, unknown> | undefined)?.[nestedPropId]).toBe('林知夏')
      expect(outerInst.overrides['badge/inner-label']?.text).toBe('林知夏')
      expect(findMaterialized(after, outerInstId, 'badge/inner-label')?.text).toBe('林知夏')
    } finally {
      editor.dispose()
    }
  })

  test('clears componentOverrides.<propId> and overrides[*].bindings.text when populating variable-bound instances', () => {
    const doc = blank('Variable bound instance populate')
    doc.schemaVersion = 38
    const pageId = doc.pages[0].id
    const sys = (doc.designSystem = emptySystem())
    sys.collections.c1 = { name: 'Tokens', modes: ['Default'], defaultMode: 'Default' }
    sys.activeModes.c1 = 'Default'
    sys.variables['v-str'] = { name: 'LockedName', kind: 'string', collection: 'c1', values: { Default: 'VAR_LOCKED_NAME' } }
    sys.variables['v-col'] = { name: 'Ink', kind: 'color', collection: 'c1', values: { Default: '#112233' } }

    const inner = node('frame', 0, 0, 120, 40)
    inner.name = 'Inner'
    inner.component = { variants: {}, properties: {} }
    const innerText = node('text', 0, 0, 100, 20)
    innerText.name = 'role'
    innerText.text = 'DefaultRole'
    innerText.componentKey = 'inner-role'
    inner.children = [innerText.id]

    const card = node('frame', 200, 0, 160, 80)
    card.name = 'Card'
    card.component = { variants: {}, properties: {} }
    const title = node('text', 0, 0, 140, 24)
    title.name = 'name'
    title.text = 'Placeholder'
    title.componentKey = 'title'
    const city = node('text', 0, 56, 140, 20)
    city.name = 'city'
    city.text = 'DefaultCity'
    city.componentKey = 'city'
    card.children = [title.id, city.id]

    doc.nodes[inner.id] = inner
    doc.nodes[innerText.id] = innerText
    doc.nodes[card.id] = card
    doc.nodes[title.id] = title
    doc.nodes[city.id] = city
    doc.pages[0].children.push(inner.id, card.id)

    stampKeys(doc, inner.id)
    const nestedPropId = defineProperty(doc, innerText.id, 'text', 'Role')

    const nestedInstId = insertInstance(doc, inner.id, pageId, { x: 0, y: 30 }, card.id)
    doc.nodes[nestedInstId].componentKey = 'nested'
    stampKeys(doc, card.id)
    const titlePropId = defineProperty(doc, title.id, 'text', 'Name')

    // Instance 1: outer componentOverrides.<propId> binding + nested componentOverrides.<nestedPropId> binding
    const inst1Id = insertInstance(doc, card.id, pageId, { x: 0, y: 120 })
    doc.nodes[inst1Id].bindings = { [`componentOverrides.${titlePropId}`]: 'v-str' }
    doc.nodes[inst1Id].instance!.overrides.nested = {
      bindings: { [`componentOverrides.${nestedPropId}`]: 'v-str' },
    }

    // Instance 2: overrides['title'].bindings.text + overrides['city'].bindings.text (no prop, so variable locks text directly)
    const inst2Id = insertInstance(doc, card.id, pageId, { x: 200, y: 120 })
    doc.nodes[inst2Id].instance!.overrides.title = {
      bindings: { text: 'v-str', 'fills.0.color': 'v-col' },
    }
    doc.nodes[inst2Id].instance!.overrides.city = {
      bindings: { text: 'v-str', 'fills.0.color': 'v-col' },
    }

    const editor = new Editor(doc)
    try {
      expect(findMaterialized(editor.authoredDocument, inst1Id, 'title')?.text).toBe('VAR_LOCKED_NAME')
      expect(findMaterialized(editor.authoredDocument, inst1Id, 'nested/inner-role')?.text).toBe('VAR_LOCKED_NAME')
      expect(findMaterialized(editor.authoredDocument, inst2Id, 'city')?.text).toBe('VAR_LOCKED_NAME')

      const res = populateSketchData(editor, {
        datasetId: 'builtin-team-json',
        targetIds: [inst1Id, inst2Id],
        order: 'sequential',
      })
      expect(res.populated).toBe(2)

      const after = editor.authoredDocument
      validateDocument(after)

      // Instance 1 bindings removed and text resolved to populated values
      expect(after.nodes[inst1Id].bindings?.[`componentOverrides.${titlePropId}`]).toBeUndefined()
      expect(
        (after.nodes[inst1Id].instance!.overrides.nested?.bindings as Record<string, string> | undefined)?.[
          `componentOverrides.${nestedPropId}`
        ],
      ).toBeUndefined()
      expect(findMaterialized(after, inst1Id, 'title')?.text).toBe('林知夏')
      expect(findMaterialized(after, inst1Id, 'nested/inner-role')?.text).toBe('首席产品设计师')

      // Instance 2 text bindings removed while unrelated fills.0.color bindings preserved
      const inst2TitleBindings = after.nodes[inst2Id].instance!.overrides.title?.bindings as Record<string, string> | undefined
      expect(inst2TitleBindings?.text).toBeUndefined()
      expect(inst2TitleBindings?.['fills.0.color']).toBe('v-col')
      expect(findMaterialized(after, inst2Id, 'title')?.text).toBe('陈叙白')
      const inst2CityBindings = after.nodes[inst2Id].instance!.overrides.city?.bindings as Record<string, string> | undefined
      expect(inst2CityBindings?.text).toBeUndefined()
      expect(inst2CityBindings?.['fills.0.color']).toBe('v-col')
      expect(findMaterialized(after, inst2Id, 'city')?.text).toBe('深圳 · 南山')
    } finally {
      editor.dispose()
    }
  })

  test('replaces the topmost visible image fill across plain shapes, component instances, and override targets', () => {
    const doc = blank('Stacked image fills')
    doc.schemaVersion = 38
    const pageId = doc.pages[0].id

    // 1. Plain shape with [bottomVisible, topVisible, topHidden]
    const shape = node('rectangle', 0, 0, 80, 80)
    shape.name = 'avatar'
    shape.fills = [makeImagePaint(IMG_A, true), makeImagePaint(IMG_B, true), makeImagePaint(IMG_C, false)]

    // 2. Component with stacked image fills
    const comp = node('frame', 120, 0, 80, 80)
    comp.name = 'AvatarCard'
    comp.component = { variants: {}, properties: {} }
    const compImg = node('rectangle', 0, 0, 80, 80)
    compImg.name = 'avatar'
    compImg.componentKey = 'avatar-rect'
    compImg.fills = [makeImagePaint(IMG_A, true), makeImagePaint(IMG_B, true)]
    comp.children = [compImg.id]

    doc.nodes[shape.id] = shape
    doc.nodes[comp.id] = comp
    doc.nodes[compImg.id] = compImg
    doc.pages[0].children.push(shape.id, comp.id)
    stampKeys(doc, comp.id)

    const inst1Id = insertInstance(doc, comp.id, pageId, { x: 0, y: 120 })
    const inst2Id = insertInstance(doc, comp.id, pageId, { x: 120, y: 120 })

    const editor = new Editor(doc)
    try {
      // Plain shape + instance populate
      const res = populateSketchData(editor, {
        datasetId: 'builtin-avatars',
        targetIds: [shape.id, inst1Id],
        order: 'sequential',
      })
      expect(res.populated).toBe(2)

      // Materialized override populate on inst2
      const mat2 = findMaterialized(editor.authoredDocument, inst2Id, 'avatar-rect')!
      const ovRes = populateSketchDataOverride(editor, mat2.id, {
        datasetId: 'builtin-avatars',
        order: 'sequential',
      })
      expect(ovRes.populated).toBe(1)

      const after = editor.authoredDocument
      validateDocument(after)

      // Plain shape: bottom fill[0] untouched, topmost visible fill[1] updated, hidden fill[2] untouched
      expect(after.nodes[shape.id].fills[0].image).toBe(IMG_A)
      expect(after.nodes[shape.id].fills[1].image).not.toBe(IMG_B)
      expect(after.nodes[shape.id].fills[2].image).toBe(IMG_C)
      expect(after.nodes[shape.id].fills[2].visible).toBe(false)

      // Instance populate: bottom fill[0] untouched, top fill[1] updated
      const inst1Fills = after.nodes[inst1Id].instance!.overrides['avatar-rect'].fills as Paint[]
      expect(inst1Fills[0].image).toBe(IMG_A)
      expect(inst1Fills[1].image).not.toBe(IMG_B)

      // Materialized override populate: bottom fill[0] untouched, top fill[1] updated
      const mat2After = findMaterialized(after, inst2Id, 'avatar-rect')!
      expect(mat2After.fills[0].image).toBe(IMG_A)
      expect(mat2After.fills[1].image).not.toBe(IMG_B)
    } finally {
      editor.dispose()
    }
  })
})

describe('Issue #7319: Sequential refreshSketchData rotates when target count is a multiple of dataset size', () => {
  test('rotates 6 text cards bound to 6-item builtin-team-json on every refresh and preserves undo/redo', () => {
    const doc = blank('Sequential 6x6 team json')
    const ids = Array.from({ length: 6 }, (_, i) => {
      const layer = node('text', i * 100, 0, 85, 20)
      layer.name = 'name'
      layer.text = `Card ${i}`
      doc.nodes[layer.id] = layer
      return layer.id
    })
    doc.pages[0].children = ids
    const editor = new Editor(doc)
    const texts = () => ids.map(id => editor.authoredDocument.nodes[id].text)
    const cursor = () => editor.authoredDocument.nodes[ids[0]].sketchData?.cursor
    try {
      populateSketchData(editor, {
        datasetId: 'builtin-team-json',
        targetIds: ids,
        order: 'sequential',
        field: 'name',
      })
      const afterPop = texts()
      expect(afterPop).toEqual(['林知夏', '陈叙白', '苏晚晴', '周予安', 'Alex Morgan', 'Maya Lin'])
      expect(cursor()).toBe(1)

      refreshSketchData(editor, ids)
      const afterRefresh1 = texts()
      expect(afterRefresh1).toEqual(['陈叙白', '苏晚晴', '周予安', 'Alex Morgan', 'Maya Lin', '林知夏'])
      expect(afterRefresh1).not.toEqual(afterPop)
      expect(cursor()).toBe(2)

      refreshSketchData(editor, ids)
      const afterRefresh2 = texts()
      expect(afterRefresh2).toEqual(['苏晚晴', '周予安', 'Alex Morgan', 'Maya Lin', '林知夏', '陈叙白'])
      expect(afterRefresh2).not.toEqual(afterRefresh1)
      expect(cursor()).toBe(3)

      editor.undo()
      expect(texts()).toEqual(afterRefresh1)
      editor.redo()
      expect(texts()).toEqual(afterRefresh2)
    } finally {
      editor.dispose()
    }
  })

  test('rotates 6 shapes bound to builtin-avatars and builtin-tile-patterns, plus 12 targets on 6-item dataset', () => {
    for (const datasetId of ['builtin-avatars', 'builtin-tile-patterns'] as const) {
      const doc = blank(`Sequential 6x6 ${datasetId}`)
      const ids = Array.from({ length: 6 }, (_, i) => {
        const rect = node('rectangle', i * 80, 0, 60, 60)
        rect.name = 'avatar'
        doc.nodes[rect.id] = rect
        return rect.id
      })
      doc.pages[0].children = ids
      const editor = new Editor(doc)
      const images = () => ids.map(id => editor.authoredDocument.nodes[id].fills.at(-1)?.image)
      try {
        populateSketchData(editor, { datasetId, targetIds: ids, order: 'sequential' })
        const first = images()
        refreshSketchData(editor, ids)
        const second = images()
        expect(second).toEqual([...first.slice(1), first[0]])
        expect(second).not.toEqual(first)
      } finally {
        editor.dispose()
      }
    }

    // 12 targets on 6-item dataset (2x integer multiple) + 1-item degenerate dataset
    const doc12 = blank('Sequential 12x6')
    const ids12 = Array.from({ length: 12 }, (_, i) => {
      const t = node('text', (i % 6) * 80, Math.floor(i / 6) * 40, 70, 20)
      t.text = 'x'
      doc12.nodes[t.id] = t
      return t.id
    })
    doc12.pages[0].children = ids12
    const editor12 = new Editor(doc12)
    try {
      const ds = parseTxtDataset('Six', 'A\nB\nC\nD\nE\nF')
      registerSketchDataset(editor12, ds)
      populateSketchData(editor12, { datasetId: ds.id, targetIds: ids12, order: 'sequential' })
      const before = ids12.map(id => editor12.authoredDocument.nodes[id].text)
      expect(before).toEqual(['A', 'B', 'C', 'D', 'E', 'F', 'A', 'B', 'C', 'D', 'E', 'F'])
      refreshSketchData(editor12, ids12)
      const after = ids12.map(id => editor12.authoredDocument.nodes[id].text)
      expect(after).toEqual(['B', 'C', 'D', 'E', 'F', 'A', 'B', 'C', 'D', 'E', 'F', 'A'])
    } finally {
      editor12.dispose()
    }
  })
})

describe('Issue #7321: Sketch library replacement text-style underline crash and slotContents / nested propertyValues coverage', () => {
  async function buildLibrary(
    libId: string,
    name: string,
    opts: {
      fillColor: string
      textColor: string
      underline: boolean
      strikethrough: boolean
      swatchColor: string
    },
  ) {
    const doc = blank(name)
    doc.id = libId
    doc.schemaVersion = 38
    const sys = (doc.designSystem = emptySystem())
    sys.collections.SketchColors = { name: 'Colors', modes: ['Default'], defaultMode: 'Default' }
    sys.activeModes.SketchColors = 'Default'
    sys.variables['sw-accent'] = {
      name: 'Brand/Accent',
      kind: 'color',
      collection: 'SketchColors',
      values: { Default: opts.swatchColor },
    }
    sys.styles['ls-card'] = {
      name: 'CardSurface',
      kind: 'paint',
      value: [paint(opts.fillColor)],
      strokes: [],
    }
    sys.styles['ts-body'] = {
      name: 'Body',
      kind: 'text',
      value: {
        fontId: 'default',
        weight: 400,
        align: 'start',
        lineHeight: 1.35,
        letterSpacing: 0,
        wrap: true,
        fontSize: 16,
        color: opts.textColor,
        underline: opts.underline,
        strikethrough: opts.strikethrough,
      },
    }

    const icon = node('frame', 0, 0, 24, 24)
    icon.name = 'Icon'
    icon.component = { variants: {}, properties: {} }
    const glyph = node('rectangle', 0, 0, 24, 24)
    glyph.name = 'Glyph'
    glyph.componentKey = 'glyph'
    glyph.fills = [paint(opts.fillColor)]
    icon.children = [glyph.id]

    const badge = node('frame', 60, 0, 120, 40)
    badge.name = 'Badge'
    badge.component = { variants: {}, properties: {} }
    const label = node('text', 0, 0, 100, 20)
    label.name = 'Label'
    label.text = 'Hello Badge'
    label.componentKey = 'label'
    badge.children = [label.id]

    doc.nodes[icon.id] = icon
    doc.nodes[glyph.id] = glyph
    doc.nodes[badge.id] = badge
    doc.nodes[label.id] = label
    doc.pages[0].children.push(icon.id, badge.id)
    stampKeys(doc, icon.id)
    stampKeys(doc, badge.id)

    const pkg = await publishLibrary(doc, 1)
    return { pkg, iconId: icon.id, badgeId: badge.id }
  }

  test('syncInstanceOverrideTextStyle handles adding underline/strikethrough without TypeError and unblocks library replacement', async () => {
    const libAId = uid()
    const libBId = uid()
    const libA = await buildLibrary(libAId, 'LibA', {
      fillColor: '#112233',
      textColor: '#111111',
      underline: false,
      strikethrough: false,
      swatchColor: '#ff0000',
    })
    const libB = await buildLibrary(libBId, 'LibB', {
      fillColor: '#223344',
      textColor: '#222222',
      underline: true,
      strikethrough: true,
      swatchColor: '#00aa55',
    })

    const consumer = blank('TextStyle underline override replacement')
    consumer.schemaVersion = 38
    installLibrary(consumer, libA.pkg)
    installLibrary(consumer, libB.pkg)

    const localComp = node('frame', 0, 0, 120, 40)
    localComp.name = 'LocalCard'
    localComp.component = { variants: {}, properties: {} }
    const localText = node('text', 0, 0, 100, 20)
    localText.name = 'Copy'
    localText.text = 'Override copy'
    localText.componentKey = 'copy'
    localComp.children = [localText.id]
    consumer.nodes[localComp.id] = localComp
    consumer.nodes[localText.id] = localText
    consumer.pages[0].children.push(localComp.id)
    stampKeys(consumer, localComp.id)

    const instId = insertInstance(consumer, localComp.id, consumer.pages[0].id, { x: 10, y: 80 })
    // Override has styleRefs.textStyle but NO explicit ov.text (previously crashed scratch.text.length)
    consumer.nodes[instId].instance!.overrides.copy = {
      styleRefs: { textStyle: `${libAId}/ts-body` },
    }

    const editor = new Editor(consumer)
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    try {
      // Direct helper smoke check (including missing base fallback)
      const directProbe = structuredClone(editor.authoredDocument)
      expect(() =>
        syncInstanceOverrideTextStyle(
          directProbe,
          directProbe.nodes[instId],
          'copy',
          directProbe.designSystem!.styles[`${libAId}/ts-body`].value,
          directProbe.designSystem!.styles[`${libBId}/ts-body`].value,
          { preserveBindings: true },
        ),
      ).not.toThrow()
      expect(directProbe.nodes[instId].instance!.overrides.copy.textRuns).toEqual([
        { start: 0, end: 'Override copy'.length, underline: true, strikethrough: true },
      ])

      const base = editor.authoredDocument
      const rows = previewLibraryResources(base, libAId, libBId, 'all')
      expect(rows).toHaveLength(1)
      expect(rows[0].to).toBe(`${libBId}/ts-body`)

      expect(replaceLibraryInstances(editor, base, libAId, libBId, rows)).toBe(true)
      const after = editor.authoredDocument
      validateDocument(after)
      const ov = after.nodes[instId].instance!.overrides.copy
      expect((ov.styleRefs as Record<string, string> | undefined)?.textStyle).toBe(`${libBId}/ts-body`)
      expect(ov.textRuns).toEqual([
        { start: 0, end: 'Override copy'.length, underline: true, strikethrough: true },
      ])
    } finally {
      editor.dispose()
      interfacePreference.reset()
    }
  })

  test('previewLibrarySwaps, previewLibraryResources, replaceLibraryInstances, and replaceSingleLibraryWithPackage migrate slotContents and nested overrides[*].propertyValues cleanly', async () => {
    const libAId = uid()
    const libBId = uid()
    const libA = await buildLibrary(libAId, 'LibA', {
      fillColor: '#cc3333',
      textColor: '#111111',
      underline: false,
      strikethrough: false,
      swatchColor: '#ff0000',
    })
    const libB = await buildLibrary(libBId, 'LibB', {
      fillColor: '#3366cc',
      textColor: '#222222',
      underline: true,
      strikethrough: false,
      swatchColor: '#0066ff',
    })

    const buildConsumer = (installB: boolean) => {
      const doc = blank('Slot & nested propertyValues replacement')
      doc.schemaVersion = 38
      const pageId = doc.pages[0].id
      installLibrary(doc, libA.pkg)
      if (installB) installLibrary(doc, libB.pkg)

      const libAIcon = doc.designSystem!.libraries[libAId].nodeMap[libA.iconId]
      const libABadge = doc.designSystem!.libraries[libAId].nodeMap[libA.badgeId]

      // Local default icon + local nested component with instance-swap property
      const localIcon = node('frame', 0, 0, 24, 24)
      localIcon.name = 'LocalDefaultIcon'
      localIcon.component = { variants: {}, properties: {} }

      const localInner = node('frame', 40, 0, 100, 40)
      localInner.name = 'LocalInner'
      localInner.component = { variants: {}, properties: {} }

      // Local outer component with a declared slot AND a nested LocalInner instance
      const localCard = node('frame', 180, 0, 240, 160)
      localCard.name = 'LocalCard'
      localCard.component = { variants: {}, properties: {} }
      const slotFrame = node('frame', 10, 60, 220, 80)
      slotFrame.name = 'BodySlot'
      slotFrame.componentKey = 'body-slot'
      localCard.children = [slotFrame.id]

      doc.nodes[localIcon.id] = localIcon
      doc.nodes[localInner.id] = localInner
      doc.nodes[localCard.id] = localCard
      doc.nodes[slotFrame.id] = slotFrame
      doc.pages[0].children.push(localIcon.id, localInner.id, localCard.id)

      stampKeys(doc, localIcon.id)
      const innerIconInstId = insertInstance(doc, localIcon.id, pageId, { x: 0, y: 0 }, localInner.id)
      doc.nodes[innerIconInstId].componentKey = 'icon-slot'
      stampKeys(doc, localInner.id)
      const iconPropId = defineProperty(doc, innerIconInstId, 'instance-swap', 'Icon')

      const nestedInnerId = insertInstance(doc, localInner.id, pageId, { x: 10, y: 10 }, localCard.id)
      doc.nodes[nestedInnerId].componentKey = 'header-inner'
      stampKeys(doc, localCard.id)
      const slotId = declareSlot(doc, slotFrame.id, 'Body', 'body')

      // Authored slot content children using LibA instance, LibA layer style, and LibA text style + color variable
      const slotLibInstId = insertInstance(doc, libABadge, pageId, { x: 0, y: 0 })
      const slotStyledRect = node('rectangle', 0, 45, 80, 24)
      slotStyledRect.name = 'SlotStyledRect'
      slotStyledRect.styleRefs = { fills: `${libAId}/ls-card` }
      const slotStyledText = node('text', 90, 45, 80, 24)
      slotStyledText.name = 'SlotStyledText'
      slotStyledText.text = 'Slot Text'
      slotStyledText.styleRefs = { textStyle: `${libAId}/ts-body` }
      slotStyledText.bindings = { 'fills.0.color': `${libAId}/sw-accent` }
      doc.nodes[slotStyledRect.id] = slotStyledRect
      doc.nodes[slotStyledText.id] = slotStyledText
      doc.pages[0].children.push(slotStyledRect.id, slotStyledText.id)

      // Outer instance of LocalCard with slotContents AND nested overrides['header-inner'].propertyValues
      const cardInstId = insertInstance(doc, localCard.id, pageId, { x: 0, y: 200 })
      doc.nodes[cardInstId].instance!.overrides['header-inner'] = {
        propertyValues: { [iconPropId]: libAIcon },
      }
      assignSlot(doc, cardInstId, slotId, [slotLibInstId, slotStyledRect.id, slotStyledText.id])

      return { doc, cardInstId, slotLibInstId, slotStyledRectId: slotStyledRect.id, slotStyledTextId: slotStyledText.id, iconPropId, libAIcon }
    }

    // Flow 1: preview + replaceLibraryInstances + uninstallLibrary (two-step)
    const f1 = buildConsumer(true)
    const editor1 = new Editor(f1.doc)
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    try {
      const base = editor1.authoredDocument
      const libBIcon = base.designSystem!.libraries[libBId].nodeMap[libB.iconId]
      const libBBadge = base.designSystem!.libraries[libBId].nodeMap[libB.badgeId]

      const swapRows = previewLibrarySwaps(base, libAId, libBId)
      expect(swapRows.some(r => r.id === f1.slotLibInstId && r.to === libBBadge)).toBe(true)
      expect(
        swapRows.some(
          r =>
            r.id === f1.cardInstId &&
            r.overrideKey === 'header-inner' &&
            r.propertyKey === f1.iconPropId &&
            r.to === libBIcon,
        ),
      ).toBe(true)

      const allRows = previewLibraryResources(base, libAId, libBId, 'all')
      expect(allRows.every(r => r.to && !r.problem)).toBe(true)
      expect(allRows.some(r => r.id === f1.slotLibInstId && r.to === libBBadge)).toBe(true)
      expect(allRows.some(r => r.id === f1.slotStyledRectId && r.kind === 'layer' && r.to === `${libBId}/ls-card`)).toBe(true)
      expect(allRows.some(r => r.id === f1.slotStyledTextId && r.kind === 'text' && r.to === `${libBId}/ts-body`)).toBe(true)
      expect(allRows.some(r => r.id === f1.slotStyledTextId && r.kind === 'color' && r.to === `${libBId}/sw-accent`)).toBe(true)
      expect(
        allRows.some(
          r =>
            r.id === f1.cardInstId &&
            r.overrideKey === 'header-inner' &&
            r.propertyKey === f1.iconPropId &&
            r.to === libBIcon,
        ),
      ).toBe(true)

      // Selection-scoped preview on a single slot child and on a derived nested instance
      const scopedSlot = previewLibraryResources(base, libAId, libBId, 'all', [f1.slotLibInstId])
      expect(scopedSlot.map(r => r.id)).toEqual([f1.slotLibInstId])
      const matHeaderInner = findMaterialized(base, f1.cardInstId, 'header-inner')!
      const scopedNested = previewLibrarySwaps(base, libAId, libBId, [matHeaderInner.id])
      expect(scopedNested).toHaveLength(1)
      expect(scopedNested[0]).toMatchObject({
        id: f1.cardInstId,
        overrideKey: 'header-inner',
        propertyKey: f1.iconPropId,
        to: libBIcon,
      })

      expect(replaceLibraryInstances(editor1, base, libAId, libBId, allRows)).toBe(true)
      const uninstallResult = editor1.change('Uninstall LibA', draft => uninstallLibrary(draft, libAId))
      expect(uninstallResult.status).toBe('committed')
      expect(editor1.authoredDocument.designSystem?.libraries[libAId]).toBeUndefined()
      expect(editor1.authoredDocument.nodes[f1.slotLibInstId].instance?.componentId).toBe(libBBadge)
      expect(
        (editor1.authoredDocument.nodes[f1.cardInstId].instance!.overrides['header-inner']?.propertyValues as Record<string, string>)?.[
          f1.iconPropId
        ],
      ).toBe(libBIcon)
      validateDocument(editor1.authoredDocument)
    } finally {
      editor1.dispose()
      interfacePreference.reset()
    }

    // Flow 2: replaceSingleLibraryWithPackage (one-step install + replace + uninstall)
    const f2 = buildConsumer(false)
    const editor2 = new Editor(f2.doc)
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    try {
      const base = editor2.authoredDocument
      expect(replaceSingleLibraryWithPackage(editor2, base, libAId, libB.pkg)).toBe(true)
      const after = editor2.authoredDocument
      validateDocument(after)
      expect(after.designSystem?.libraries[libAId]).toBeUndefined()
      expect(after.designSystem?.libraries[libBId]).toBeDefined()
      const libBIcon = after.designSystem!.libraries[libBId].nodeMap[libB.iconId]
      const libBBadge = after.designSystem!.libraries[libBId].nodeMap[libB.badgeId]
      expect(after.nodes[f2.slotLibInstId].instance?.componentId).toBe(libBBadge)
      expect(after.nodes[f2.slotStyledRectId].styleRefs?.fills).toBe(`${libBId}/ls-card`)
      expect(after.nodes[f2.slotStyledTextId].styleRefs?.textStyle).toBe(`${libBId}/ts-body`)
      expect(after.nodes[f2.slotStyledTextId].bindings?.['fills.0.color']).toBe(`${libBId}/sw-accent`)
      expect(
        (after.nodes[f2.cardInstId].instance!.overrides['header-inner']?.propertyValues as Record<string, string>)?.[
          f2.iconPropId
        ],
      ).toBe(libBIcon)
      expect(findMaterialized(after, f2.cardInstId, 'header-inner/icon-slot')?.instance?.componentId).toBe(libBIcon)

      // Atomic undo restores LibA completely
      editor2.undo()
      expect(editor2.authoredDocument).toEqual(base)
    } finally {
      editor2.dispose()
      interfacePreference.reset()
    }
  })
})

describe('Issue #7320: Sketch MSMaskWithShapeAction blocks components/componentSets, preserves outer mask chain, and toggles off single masks', () => {
  test('blocks component and componentSet in single and multi-select, toggles single mask off, and protects outer mask chains', () => {
    const doc = blank('Sketch masking guards')
    doc.schemaVersion = 38
    const pageId = doc.pages[0].id

    const comp = node('frame', 0, 0, 100, 40)
    comp.name = 'ButtonMaster'
    comp.component = { variants: {}, properties: {} }
    const compChildA = node('rectangle', 5, 5, 30, 30)
    compChildA.name = 'InnerMaskShape'
    const compChildB = node('rectangle', 10, 10, 40, 20)
    compChildB.name = 'InnerContent'
    comp.children = [compChildA.id, compChildB.id]

    const compSet = node('section', 140, 0, 160, 100)
    compSet.name = 'Buttons'
    compSet.componentSet = true
    const variant = node('frame', 10, 10, 80, 40)
    variant.name = 'Primary'
    variant.component = { variants: { State: 'Default' }, properties: {} }
    compSet.children = [variant.id]

    const rect = node('rectangle', 0, 80, 80, 80)
    rect.name = 'Shape'

    const alreadyMasked = node('ellipse', 100, 80, 60, 60)
    alreadyMasked.name = 'MaskedOval'
    alreadyMasked.mask = true
    alreadyMasked.maskType = 'shape'
    alreadyMasked.maskChain = 'start'

    // Outer active mask chain: outerMask masks siblingA and siblingB; breakRect starts unmasked section
    const chainGroup = node('group', 200, 80, 120, 120)
    chainGroup.name = 'ChainHost'
    const outerMask = node('rectangle', 0, 0, 100, 100)
    outerMask.name = 'OuterMask'
    outerMask.mask = true
    outerMask.maskType = 'shape'
    const siblingA = node('rectangle', 10, 10, 40, 40)
    siblingA.name = 'SiblingA'
    const siblingB = node('rectangle', 20, 20, 40, 40)
    siblingB.name = 'SiblingB'
    const breakRect = node('rectangle', 30, 30, 40, 40)
    breakRect.name = 'BreakRect'
    breakRect.maskChain = 'break'
    const afterBreak = node('rectangle', 40, 40, 40, 40)
    afterBreak.name = 'AfterBreak'
    chainGroup.children = [outerMask.id, siblingA.id, siblingB.id, breakRect.id, afterBreak.id]

    for (const item of [
      comp, compChildA, compChildB, compSet, variant, rect, alreadyMasked,
      chainGroup, outerMask, siblingA, siblingB, breakRect, afterBreak,
    ]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children.push(comp.id, compSet.id, rect.id, alreadyMasked.id, chainGroup.id)
    validateDocument(doc)

    const ctx = () => ({ pageId, selection: [] as string[], createdIds: [] as string[] })

    // 1. Multi-select component + rect must reject with structured PluginApiError and leave doc untouched
    const docMultiComp = structuredClone(doc)
    let multiCompErr: unknown = null
    try {
      sketchMaskWithShapeActionExtension.execute(docMultiComp, { ids: [comp.id, rect.id], groupId: uid() }, ctx())
    } catch (err) {
      multiCompErr = err
    }
    expect(multiCompErr).toBeInstanceOf(PluginApiError)
    expect((multiCompErr as PluginApiError).code).toBe('instance_structure')
    expect(docMultiComp.nodes[comp.id].mask).toBe(false)
    expect(docMultiComp.pages[0].children).toEqual(doc.pages[0].children)

    // 2. Single-select component, componentSet, and setMask on component must reject
    for (const targetId of [comp.id, compSet.id]) {
      expect(() =>
        sketchMaskWithShapeActionExtension.execute(structuredClone(doc), { ids: [targetId], groupId: uid() }, ctx()),
      ).toThrow(PluginApiError)
      expect(() =>
        sketchMaskExtension.execute(structuredClone(doc), { id: targetId, masksSiblings: true }, ctx()),
      ).toThrow(PluginApiError)
    }
    expect(() =>
      sketchMaskWithShapeActionExtension.execute(structuredClone(doc), { ids: [compSet.id, rect.id], groupId: uid() }, ctx()),
    ).toThrow(PluginApiError)

    // 3. Single-select already-masked layer toggles mask OFF (clears mask, maskType, maskChain:'start'), and toggles back ON
    const docSingle = structuredClone(doc)
    const offRes = sketchMaskWithShapeActionExtension.execute(docSingle, { ids: [alreadyMasked.id], groupId: uid() }, ctx())
    expect(offRes).toEqual({ maskId: null, groupId: null })
    expect(docSingle.nodes[alreadyMasked.id].mask).toBe(false)
    expect(docSingle.nodes[alreadyMasked.id].maskType).toBeUndefined()
    expect(docSingle.nodes[alreadyMasked.id].maskChain).toBeUndefined()
    validateDocument(docSingle)

    const onRes = sketchMaskWithShapeActionExtension.execute(docSingle, { ids: [alreadyMasked.id], groupId: uid() }, ctx())
    expect(onRes).toEqual({ maskId: alreadyMasked.id, groupId: null })
    expect(docSingle.nodes[alreadyMasked.id].mask).toBe(true)
    expect(docSingle.nodes[alreadyMasked.id].maskType).toBe('shape')
    validateDocument(docSingle)

    // 4. Multi-select pulling an active outer mask away from unselected masked sibling must reject
    const docBreakOuter = structuredClone(doc)
    expect(() =>
      sketchMaskWithShapeActionExtension.execute(docBreakOuter, { ids: [outerMask.id, siblingA.id], groupId: uid() }, ctx()),
    ).toThrow(PluginApiError)
    expect(docBreakOuter.nodes[chainGroup.id].children).toEqual(doc.nodes[chainGroup.id].children)

    // 5. Wrapping [breakRect, afterBreak] transfers maskChain:'break' to the new Mask group so it stays outside outerMask
    const docPreserveBreak = structuredClone(doc)
    const newGroupId = uid()
    const breakRes = sketchMaskWithShapeActionExtension.execute(docPreserveBreak, {
      ids: [breakRect.id, afterBreak.id],
      groupId: newGroupId,
    }, ctx())
    expect(breakRes).toEqual({ maskId: breakRect.id, groupId: newGroupId })
    expect(docPreserveBreak.nodes[newGroupId].maskChain).toBe('break')
    expect(docPreserveBreak.nodes[breakRect.id].mask).toBe(true)
    expect(docPreserveBreak.nodes[breakRect.id].maskChain).toBeUndefined()
    validateDocument(docPreserveBreak)

    // 6. Normal child shapes inside a Symbol master CAN still be wrapped into a Mask group
    const docInner = structuredClone(doc)
    const innerGroupId = uid()
    const innerRes = sketchMaskWithShapeActionExtension.execute(docInner, {
      ids: [compChildA.id, compChildB.id],
      groupId: innerGroupId,
    }, ctx())
    expect(innerRes).toEqual({ maskId: compChildA.id, groupId: innerGroupId })
    expect(docInner.nodes[comp.id].children).toEqual([innerGroupId])
    expect(docInner.nodes[compChildA.id].mask).toBe(true)
    validateDocument(docInner)

    // Page sanity
    expect(doc.pages[0].id).toBe(pageId)
  })

  test('executes MSMaskWithShapeAction toggle-off end-to-end through Sketch plugin runtime', async () => {
    const doc = blank('Sketch plugin MSMaskWithShapeAction toggle')
    const masked = node('ellipse', 20, 20, 60, 60)
    masked.name = 'MaskedCircle'
    masked.mask = true
    masked.maskType = 'shape'
    masked.maskChain = 'start'
    doc.nodes[masked.id] = masked
    doc.pages[0].children.push(masked.id)

    const editor = new Editor(doc)
    editor.select([masked.id])
    const bundle = makeSketchBundle(`
      function onRun() {
        var doc = require('sketch').getSelectedDocument()
        doc.sketchObject.actionsController().actionForID("MSMaskWithShapeAction").performAction(nil)
      }
      module.exports = { onRun }
    `)
    const run = await openPlugin(editor, bundle, { command: 'run' })
    try {
      const after = editor.authoredDocument.nodes[masked.id]
      expect(after.mask).toBe(false)
      expect(after.maskType).toBeUndefined()
      expect(after.maskChain).toBeUndefined()
      validateDocument(editor.authoredDocument)
    } finally {
      run.close()
      editor.dispose()
    }
  }, 60000)
})

describe('Issue #7315: Figma plugin gradient stop variable bindings write, cleanup, and strokes readback', () => {
  const manifest = parsePluginManifest({
    name: 'Gradient stop variable bindings',
    id: 'qa.gradient.stop.bindings.7315',
    api: '1.0.0',
    main: 'main.js',
    editorType: ['figma'],
  })

  test('writes and cleans up gradient stop bindings on node.fills, node.strokes, and paintStyle.paints, and reads back node.strokes stop bindings', async () => {
    const doc = blank('Gradient stop write cleanup strokes')
    doc.schemaVersion = 38
    const sys = (doc.designSystem = emptySystem())
    sys.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    sys.activeModes.theme = 'Light'
    sys.variables.brand = { name: 'Brand', kind: 'color', collection: 'theme', values: { Light: '#ff0000', Dark: '#0000ff' } }
    sys.variables.accent = { name: 'Accent', kind: 'color', collection: 'theme', values: { Light: '#00ff00', Dark: '#ff00ff' } }
    sys.variables.w = { name: 'StrokeWidth', kind: 'number', collection: 'theme', values: { Light: 4, Dark: 6 } }

    const makeGrad = () => {
      const g = paint('#ff0000', 'linear')
      g.stops = [
        { offset: 0, color: '#ff0000' },
        { offset: 1, color: '#00ff00' },
      ]
      return g
    }

    // n1: unbound gradient fill -> plugin binds stop 0 to brand
    const n1 = node('rectangle', 0, 0, 80, 60)
    n1.name = 'N1_WriteFillStop'
    n1.fills = [makeGrad()]

    // n2: bound gradient fill -> plugin replaces with solid (must clear orphan stops bindings)
    const n2 = node('rectangle', 100, 0, 80, 60)
    n2.name = 'N2_ReplaceFillWithSolid'
    n2.fills = [makeGrad()]
    n2.bindings = { 'fills.0.stops.0.color': 'brand', 'fills.0.stops.1.color': 'accent' }

    // n3: gradient stroke with stop 0 bound + width bound -> plugin reads stop 0, adds stop 1, then replaces with solid on n4
    const n3 = node('rectangle', 200, 0, 80, 60)
    n3.name = 'N3_StrokeStopReadWrite'
    n3.strokes = [{ ...stroke('#ff0000', 4), paint: makeGrad() }]
    n3.bindings = { 'strokes.0.paint.stops.0.color': 'brand', 'strokes.0.width': 'w' }

    const n4 = node('rectangle', 300, 0, 80, 60)
    n4.name = 'N4_StrokeReplaceSolid'
    n4.strokes = [{ ...stroke('#ff0000', 4), paint: makeGrad() }]
    n4.bindings = { 'strokes.0.paint.stops.0.color': 'brand', 'strokes.0.paint.stops.1.color': 'accent' }

    // n5: stacked [solid, 3-stop gradient bound at stop 2] -> plugin reorders to [2-stop gradient with stop 0 bound, solid]
    const n5 = node('rectangle', 400, 0, 80, 60)
    n5.name = 'N5_ReorderAndShortenStops'
    const grad3 = paint('#ff0000', 'linear')
    grad3.stops = [
      { offset: 0, color: '#ff0000' },
      { offset: 0.5, color: '#888888' },
      { offset: 1, color: '#00ff00' },
    ]
    n5.fills = [paint('#333333'), grad3]
    n5.bindings = { 'fills.1.stops.2.color': 'accent' }

    // s1: paint style with bound gradient -> plugin replaces with solid (must clear orphan stops binding)
    sys.styles.s1 = {
      name: 'S1_ReplaceSolid',
      kind: 'paint',
      value: [makeGrad()],
      bindings: { 'fills.0.stops.0.color': 'brand' },
    }
    // s2: paint style with unbound gradient -> plugin writes stop 0 binding
    sys.styles.s2 = {
      name: 'S2_WriteStop',
      kind: 'paint',
      value: [makeGrad()],
    }

    doc.nodes = { [n1.id]: n1, [n2.id]: n2, [n3.id]: n3, [n4.id]: n4, [n5.id]: n5 }
    doc.pages[0].children = [n1.id, n2.id, n3.id, n4.id, n5.id]

    const editor = new Editor(doc)
    const messages: unknown[] = []
    try {
      const main = `
        const n1 = figma.getNodeById(${JSON.stringify(n1.id)});
        const f1 = JSON.parse(JSON.stringify(n1.fills));
        f1[0].gradientStops[0].boundVariables = { color: { type: 'VARIABLE_ALIAS', id: 'brand' } };
        n1.fills = f1;
        const n1ReadBack = n1.fills[0].gradientStops[0].boundVariables;

        const n2 = figma.getNodeById(${JSON.stringify(n2.id)});
        n2.fills = [{ type: 'SOLID', color: { r: 0.2, g: 0.4, b: 0.8 } }];

        const n3 = figma.getNodeById(${JSON.stringify(n3.id)});
        const n3StrokeBefore = n3.strokes[0].gradientStops[0].boundVariables;
        const s3 = JSON.parse(JSON.stringify(n3.strokes));
        s3[0].gradientStops[1].boundVariables = { color: { type: 'VARIABLE_ALIAS', id: 'accent' } };
        n3.strokes = s3;
        const n3StrokeAfter0 = n3.strokes[0].gradientStops[0].boundVariables;
        const n3StrokeAfter1 = n3.strokes[0].gradientStops[1].boundVariables;

        const n4 = figma.getNodeById(${JSON.stringify(n4.id)});
        n4.strokes = [{ type: 'SOLID', color: { r: 0.1, g: 0.2, b: 0.3 } }];

        const n5 = figma.getNodeById(${JSON.stringify(n5.id)});
        const f5 = JSON.parse(JSON.stringify(n5.fills));
        const movedGrad = f5[1];
        movedGrad.gradientStops = [
          { ...movedGrad.gradientStops[0], boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'brand' } } },
          { position: 1, color: movedGrad.gradientStops[2].color },
        ];
        n5.fills = [movedGrad, f5[0]];

        const st1 = figma.getStyleById('s1');
        st1.paints = [{ type: 'SOLID', color: { r: 0.2, g: 0.4, b: 0.8 } }];

        const st2 = figma.getStyleById('s2');
        const p2 = JSON.parse(JSON.stringify(st2.paints));
        p2[0].gradientStops[0].boundVariables = { color: { type: 'VARIABLE_ALIAS', id: 'brand' } };
        st2.paints = p2;
        const s2ReadBack = st2.paints[0].gradientStops[0].boundVariables;

        let badAliasRejected = false;
        try {
          const bad = JSON.parse(JSON.stringify(n1.fills));
          bad[0].gradientStops[0].boundVariables = { color: { type: 'VARIABLE_ALIAS', id: '' } };
          n1.fills = bad;
        } catch (err) {
          badAliasRejected = true;
        }

        figma.ui.postMessage({
          n1ReadBack,
          n3StrokeBefore,
          n3StrokeAfter0,
          n3StrokeAfter1,
          s2ReadBack,
          badAliasRejected,
        });
      `
      const run = await openPlugin(editor, { manifest, ui: null, main }, { onPostMessage: msg => messages.push(msg) })
      run.close()

      expect(messages).toHaveLength(1)
      const report = messages[0] as Record<string, unknown>
      expect(report.n1ReadBack).toEqual({ color: { type: 'VARIABLE_ALIAS', id: 'brand' } })
      expect(report.n3StrokeBefore).toEqual({ color: { type: 'VARIABLE_ALIAS', id: 'brand' } })
      expect(report.n3StrokeAfter0).toEqual({ color: { type: 'VARIABLE_ALIAS', id: 'brand' } })
      expect(report.n3StrokeAfter1).toEqual({ color: { type: 'VARIABLE_ALIAS', id: 'accent' } })
      expect(report.s2ReadBack).toEqual({ color: { type: 'VARIABLE_ALIAS', id: 'brand' } })
      expect(report.badAliasRejected).toBe(true)

      const after = editor.authoredDocument
      validateDocument(after)

      // n1 persisted stop binding
      expect(after.nodes[n1.id].bindings).toEqual({ 'fills.0.stops.0.color': 'brand' })

      // n2 replaced with solid and zero orphan stop bindings
      expect(after.nodes[n2.id].fills.map(f => f.kind)).toEqual(['solid'])
      expect(Object.keys(after.nodes[n2.id].bindings ?? {})).toEqual([])

      // n3 preserved stop 0 + width binding and wrote stop 1 binding
      expect(after.nodes[n3.id].bindings).toEqual({
        'strokes.0.paint.stops.0.color': 'brand',
        'strokes.0.paint.stops.1.color': 'accent',
        'strokes.0.width': 'w',
      })

      // n4 stroke replaced with solid and zero orphan stop bindings
      expect(after.nodes[n4.id].strokes.map(s => s.paint.kind)).toEqual(['solid'])
      expect(Object.keys(after.nodes[n4.id].bindings ?? {})).toEqual([])

      // n5 reordered fills + shortened stops cleanly unbound old fills.1.stops.2.color and bound fills.0.stops.0.color
      expect(after.nodes[n5.id].bindings).toEqual({ 'fills.0.stops.0.color': 'brand' })

      // s1 replaced with solid and zero orphan stop bindings
      const st1 = after.designSystem!.styles.s1
      expect((st1.value as Paint[]).map(p => p.kind)).toEqual(['solid'])
      expect(Object.keys(st1.bindings ?? {})).toEqual([])

      // s2 persisted stop binding
      const st2 = after.designSystem!.styles.s2
      expect(st2.bindings).toEqual({ 'fills.0.stops.0.color': 'brand' })

      // Undo/redo restores cleanly
      editor.undo()
      expect(editor.authoredDocument.nodes[n1.id].bindings).toBeUndefined()
      expect(editor.authoredDocument.nodes[n2.id].bindings).toEqual({
        'fills.0.stops.0.color': 'brand',
        'fills.0.stops.1.color': 'accent',
      })
      editor.redo()
      expect(editor.authoredDocument.nodes[n1.id].bindings).toEqual({ 'fills.0.stops.0.color': 'brand' })
      expect(Object.keys(editor.authoredDocument.nodes[n2.id].bindings ?? {})).toEqual([])
    } finally {
      editor.dispose()
    }
  }, 60000)
})
