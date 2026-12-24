import { afterEach, expect, test } from 'vitest'
import { commandSearchEntries, runCommandSearch } from './command-search'
import { emptySystem, type DesignSystem } from './design-system'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, effect, node, paint, stroke, type DesignDocument, type DesignNode } from './model'
import { toggleSketchPaintVisibility } from './sketch-paint-commands'
import { defaultSketchFade, readSharedStyleFade, writeSharedStyleFade } from './sketch-shared-fade'
import { replaceSketchSelection, replacementSelection } from './sketch-replace-selection'
import type { ShortcutContext } from './shortcut-profiles'

afterEach(() => interfacePreference.reset())

const sketchMac: ShortcutContext = { profile: 'sketch-like', platform: 'mac', uiMode: 'sketch', profileExplicit: true }

/** A rectangle linked to a full CardStyle (fills + border + shadow + fade). */
function linkedFixture() {
  const doc = blank('5837 linked style')
  doc.schemaVersion = 38
  doc.designSystem = emptySystem()
  const rect = node('rectangle', 0, 0, 100, 100)
  rect.fills = [paint('#facc15')]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const styleId = 'card-style'
  doc.designSystem.styles[styleId] = {
    kind: 'paint', name: 'CardStyle', value: [paint('#2563eb')],
    strokes: [{ ...stroke('#ef4444', 6) }], effects: [effect('shadow')],
  }
  rect.styleRefs = { fills: styleId }
  return { rect, styleId, editor: new Editor(doc) }
}

/** A plain rectangle with a yellow fill, red border, shadow and radial fade. */
function plainDoc() {
  const doc = blank('5837 command style')
  doc.schemaVersion = 38
  doc.designSystem = emptySystem()
  const rect = node('rectangle', 0, 0, 80, 80)
  rect.fills = [paint('#facc15')]
  rect.strokes = [{ ...stroke('#ef4444', 6) }]
  rect.effects = [effect('shadow')]
  rect.sketchFade = { ...defaultSketchFade(), radial: true }
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  return doc
}

function addStyle(doc: DesignDocument, id: string, style: DesignSystem['styles'][string]) {
  doc.designSystem!.styles[id] = style
}

test('#5837 menu style-add-fill on a linked layer marks the local override instead of bouncing back', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const { editor, rect, styleId } = linkedFixture()
  try {
    editor.select([rect.id])
    await dispatchEditorCommand(editor, 'style-add-fill')
    const after = editor.authoredDocument.nodes[rect.id]
    // The commit must survive kernel resolution: the edit owns a local
    // override, exactly like an inspector edit on the same layer.
    expect(after.sketchLayerStyleOverridden).toBe(true)
    expect(after.fills).toHaveLength(2)
    expect(after.styleRefs?.fills).toBe(styleId)
    expect(editor.authoredDocument.schemaVersion).toBeGreaterThanOrEqual(26)
    // The undo step written for the command is no longer empty.
    editor.undo()
    const restored = editor.authoredDocument.nodes[rect.id]
    expect(restored.fills).toHaveLength(1)
    expect(restored.sketchLayerStyleOverridden).toBeUndefined()
  } finally { editor.dispose() }
})

test('#5837 menu style-add-border and style-add-shadow mark the local override', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const { editor, rect, styleId } = linkedFixture()
  try {
    editor.select([rect.id])
    const strokeCount = editor.authoredDocument.nodes[rect.id].strokes.length
    await dispatchEditorCommand(editor, 'style-add-border')
    expect(editor.authoredDocument.nodes[rect.id].strokes).toHaveLength(strokeCount + 1)
    expect(editor.authoredDocument.nodes[rect.id].sketchLayerStyleOverridden).toBe(true)
    editor.undo()
    const effectCount = editor.authoredDocument.nodes[rect.id].effects.length
    await dispatchEditorCommand(editor, 'style-add-shadow')
    expect(editor.authoredDocument.nodes[rect.id].effects).toHaveLength(effectCount + 1)
    expect(editor.authoredDocument.nodes[rect.id].sketchLayerStyleOverridden).toBe(true)
    expect(editor.authoredDocument.nodes[rect.id].styleRefs?.fills).toBe(styleId)
  } finally { editor.dispose() }
})

test('#5837 the F shortcut toggles fill visibility on a linked layer without a prior override', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const { editor, rect, styleId } = linkedFixture()
  try {
    editor.select([rect.id])
    await dispatchEditorCommand(editor, 'toggle-sketch-fills')
    const after = editor.authoredDocument.nodes[rect.id]
    expect(after.fills.every(fill => !fill.visible)).toBe(true)
    expect(after.sketchLayerStyleOverridden).toBe(true)
    expect(after.styleRefs?.fills).toBe(styleId)
    editor.undo()
    expect(editor.authoredDocument.nodes[rect.id].fills.every(fill => fill.visible)).toBe(true)
  } finally { editor.dispose() }
})

test('#5837 toggleSketchPaintVisibility admits the linked fills directly', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const { editor, rect } = linkedFixture()
  try {
    editor.select([rect.id])
    toggleSketchPaintVisibility(editor, 'fills')
    const after = editor.authoredDocument.nodes[rect.id]
    expect(after.fills.every(fill => !fill.visible)).toBe(true)
    expect(after.sketchLayerStyleOverridden).toBe(true)
  } finally { editor.dispose() }
})

test('#5837 command-bar style application replaces the whole Sketch layer style stack', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = plainDoc()
  const fillOnly = 'fill-only-blue'
  addStyle(doc, fillOnly, { kind: 'paint', name: 'FillOnlyBlue', value: [paint('#2563eb')] })
  const fadelessCard = 'fadeless-card'
  addStyle(doc, fadelessCard, {
    kind: 'paint', name: 'FadelessCard', value: [paint('#16a34a')],
    strokes: [{ ...stroke('#0ea5e9', 2) }], effects: [],
  })
  const editor = new Editor(doc)
  const rect: DesignNode = editor.authoredDocument.nodes[Object.keys(doc.nodes).find(id => doc.nodes[id].kind === 'rectangle')!]
  try {
    editor.select([rect.id])
    const entries = commandSearchEntries(editor, sketchMac, 'en')
    const fillEntry = entries.find(entry => entry.id === `apply-style-${fillOnly}`)
    expect(fillEntry).toBeTruthy()
    await runCommandSearch(editor, { ...fillEntry!, disabled: false }, sketchMac)
    const afterFillOnly = editor.authoredDocument.nodes[rect.id]
    // A fill-only layer style must clear the previous border, shadow and fade
    // (desktop Sketch replaces the whole style stack).
    expect(afterFillOnly.fills.map(fill => fill.kind === 'solid' ? fill.color : undefined)).toEqual(['#2563eb'])
    expect(afterFillOnly.strokes).toEqual([])
    expect(afterFillOnly.effects).toEqual([])
    expect(afterFillOnly.sketchFade).toBeUndefined()
    expect(afterFillOnly.styleRefs).toEqual({ fills: fillOnly })
    // A style carrying borders applies them under the single layer-style ref.
    const cardEntry = commandSearchEntries(editor, sketchMac, 'en').find(entry => entry.id === `apply-style-${fadelessCard}`)
    expect(cardEntry).toBeTruthy()
    await runCommandSearch(editor, { ...cardEntry!, disabled: false }, sketchMac)
    const afterCard = editor.authoredDocument.nodes[rect.id]
    expect(afterCard.strokes.map(border => border.paint.kind === 'solid' ? border.paint.color : undefined)).toEqual(['#0ea5e9'])
    expect(afterCard.styleRefs).toEqual({ fills: fadelessCard })
  } finally { editor.dispose() }
})

test('#5837 replace layer style adopts the replacement fade and drops the old one', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = plainDoc()
  const replacement = 'flat-style'
  addStyle(doc, replacement, { kind: 'paint', name: 'FlatStyle', value: [paint('#16a34a')] })
  const replacementFade = { ...defaultSketchFade(), radial: false, ellipse: 3 }
  writeSharedStyleFade(doc, replacement, replacementFade)
  const editor = new Editor(doc)
  const rect: DesignNode = editor.authoredDocument.nodes[Object.keys(doc.nodes).find(id => doc.nodes[id].kind === 'rectangle')!]
  try {
    editor.select([rect.id])
    const target = replacementSelection(editor, 'paint')
    expect(target).toBeTruthy()
    const message = replaceSketchSelection(editor, target!, replacement)
    expect(message ?? '').toBe('')
    const after = editor.authoredDocument.nodes[rect.id]
    expect(after.fills.map(fill => fill.kind === 'solid' ? fill.color : undefined)).toEqual(['#16a34a'])
    expect(after.strokes).toEqual([])
    expect(after.effects).toEqual([])
    expect(after.sketchFade).toEqual(replacementFade)
    expect(after.styleRefs).toEqual({ fills: replacement })
    expect(readSharedStyleFade(editor.authoredDocument, replacement)).toEqual(replacementFade)
  } finally { editor.dispose() }
})
