import { parseDocumentJson } from './document-compact-json'
import { expect, test } from 'vitest'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { export_fig_report_json, forma_decode_json, forma_encode_json } from './generated/design-kernel/design_kernel'
import { createImportedCopy } from './import-identity'
import { decodeFig, importFig } from './import-fig'
import { prepareDocumentForEditing } from './kernel/picking'
import { blank, defaultTextStyle, node, validateDocument, type DesignDocument, type TextStyle } from './model'

function exportFig(doc: DesignDocument): Uint8Array {
  const [bytes, omitted] = export_fig_report_json(JSON.stringify(doc), undefined, undefined) as [Uint8Array, string[]]
  expect(omitted).toEqual([])
  return new Uint8Array(bytes)
}

function componentWithInstances(name: string, overrides: Record<string, Record<string, unknown>>, style: Partial<TextStyle> = {}) {
  const doc = blank(name)
  doc.schemaVersion = 37
  doc.designSystem = emptySystem()
  const master = node('frame', 0, 0, 108, 120)
  master.name = 'Master'
  master.component = { variants: {}, properties: {} }
  const label = node('text', 0, 0, 108, 120)
  label.name = 'Label'
  label.text = 'alpha beta gamma delta epsilon zeta'
  label.fontSize = 20
  label.textStyle = { ...defaultTextStyle(), wrap: true, ...style }
  master.children = [label.id]
  const instances = Object.entries(overrides).map(([instanceName, fields], index) => {
    const instance = node('frame', 160 + index * 130, 0, 108, 120)
    instance.name = instanceName
    instance.instance = { componentId: master.id, overrides: { [label.id]: fields }, propertyValues: {} }
    return instance
  })
  doc.nodes = { [master.id]: master, [label.id]: label, ...Object.fromEntries(instances.map(instance => [instance.id, instance])) }
  doc.pages[0].children = [master.id, ...instances.map(instance => instance.id)]
  return { doc, master, label, instances }
}

test('#3713 ordinary italic FIG text imports at schema 27, edits, saves FD and survives export/reopen', () => {
  const doc = blank('Italic FIG roundtrip')
  doc.schemaVersion = 39
  const text = node('text', 12, 16, 220, 48)
  text.name = 'Italic label'
  text.text = 'alpha beta'
  text.fontSize = 20
  text.textStyle = defaultTextStyle()
  text.textRuns = [{ start: 0, end: 5, italic: true }]
  doc.nodes = { [text.id]: text }
  doc.pages[0].children = [text.id]
  validateDocument(doc)

  const imported = importFig(exportFig(doc), 'italic-3713.fig')
  expect(imported.document.schemaVersion).toBe(27)
  const importedText = Object.values(imported.document.nodes).find(n => n.kind === 'text')!
  expect(importedText.textRuns).toHaveLength(1)
  expect(importedText.textRuns?.[0]).toMatchObject({ start: 0, end: 5, italic: true })
  const prepared = prepareDocumentForEditing(createImportedCopy(imported.document))
  expect(prepared.schemaVersion).toBe(27)

  const editor = new Editor(prepared)
  try {
    const id = Object.keys(editor.state.doc.nodes).find(key => editor.state.doc.nodes[key].kind === 'text')!
    expect(editor.change('Append italic text', d => { d.nodes[id].text = 'alpha beta!' }).status).toBe('committed')

    const fd = forma_encode_json(JSON.stringify(editor.state.doc))
    const reopenedFd = prepareDocumentForEditing(parseDocumentJson(forma_decode_json(fd)))
    expect(reopenedFd.schemaVersion).toBe(27)
    expect(reopenedFd.nodes[id].text).toBe('alpha beta!')
    expect(reopenedFd.nodes[id].textRuns?.[0]).toMatchObject({ start: 0, end: 5, italic: true })

    const again = importFig(exportFig(editor.authoredDocument), 'italic-3713-again.fig')
    expect(again.document.schemaVersion).toBe(27)
    const reopenedAgain = prepareDocumentForEditing(createImportedCopy(again.document))
    const againText = Object.values(reopenedAgain.nodes).find(n => n.kind === 'text')!
    expect(againText.text).toBe('alpha beta!')
    expect(againText.textRuns?.[0]).toMatchObject({ start: 0, end: 5, italic: true })
  } finally {
    editor.dispose()
  }
})

test('#3713 negative controls keep plain text at schema 4 and preserve schema/grapheme gates', () => {
  const plainDoc = blank('Plain text')
  plainDoc.schemaVersion = 39
  const plain = node('text', 0, 0, 160, 32)
  plain.name = 'Plain label'
  plain.text = 'alpha beta'
  plain.fontSize = 20
  plain.textStyle = defaultTextStyle()
  plain.textRuns = [{ start: 0, end: 5, italic: false }, { start: 5, end: 10 }]
  plainDoc.nodes = { [plain.id]: plain }
  plainDoc.pages[0].children = [plain.id]
  validateDocument(plainDoc)
  const imported = importFig(exportFig(plainDoc), 'plain-3713.fig')
  expect(imported.document.schemaVersion).toBe(4)
  expect(Object.values(imported.document.nodes).find(n => n.kind === 'text')?.textRuns?.some(run => run.italic === true)).toBe(false)
  expect(() => prepareDocumentForEditing(createImportedCopy(imported.document))).not.toThrow()

  const underDeclared = blank('Under-declared italic')
  underDeclared.schemaVersion = 4
  const italic = node('text', 0, 0, 120, 32)
  italic.text = 'alpha'
  italic.textRuns = [{ start: 0, end: 5, italic: true }]
  underDeclared.nodes = { [italic.id]: italic }
  underDeclared.pages[0].children = [italic.id]
  expect(() => validateDocument(underDeclared)).toThrow('斜体文字区间需要设计文件版本 27')
  expect(() => validateDocument(underDeclared)).not.toThrow('文字样式区间必须位于完整字素边界')

  const splitGrapheme = blank('Split grapheme italic')
  splitGrapheme.schemaVersion = 27
  const combined = node('text', 0, 0, 120, 32)
  combined.text = 'e\u0301x'
  combined.textRuns = [{ start: 0, end: 1, italic: true }]
  splitGrapheme.nodes = { [combined.id]: combined }
  splitGrapheme.pages[0].children = [combined.id]
  expect(() => validateDocument(splitGrapheme)).toThrow('文字样式区间必须位于完整字素边界')
})

test('#3713 instance override run spacing imports at schema 21 while other overrides stay schema 4', () => {
  for (const [field, value] of [['letterSpacing', 2], ['lineHeight', 1.5]] as const) {
    const { doc } = componentWithInstances('Instance run spacing', {
      Spaced: { textRuns: [{ start: 0, end: 5, [field]: value }] },
    })
    doc.schemaVersion = 21
    validateDocument(doc)
    const imported = importFig(exportFig(doc), `instance-${field}-3713.fig`)
    expect(imported.document.schemaVersion).toBe(21)
    const instance = Object.values(imported.document.nodes).find(n => n.name === 'Spaced')!
    const override = Object.values(instance.instance!.overrides)[0] as { textRuns?: Array<Record<string, unknown>> }
    expect(override.textRuns?.[0]).toMatchObject({ start: 0, end: 5, [field]: value })
    expect(() => prepareDocumentForEditing(createImportedCopy(imported.document))).not.toThrow()
  }

  const control = componentWithInstances('Instance font-size control', {
    Resized: { textRuns: [{ start: 0, end: 5, fontSize: 18 }] },
  })
  control.doc.schemaVersion = 4
  validateDocument(control.doc)
  expect(importFig(exportFig(control.doc), 'instance-font-size-control-3713.fig').document.schemaVersion).toBe(4)
})

test('#3713 manual overlay position raises the imported schema floor to 12', () => {
  const doc = blank('Overlay schema floor')
  doc.schemaVersion = 12
  const origin = node('frame', 0, 0, 120, 80)
  origin.name = 'Origin'
  const overlay = node('frame', 200, 0, 100, 60)
  overlay.name = 'Overlay'
  doc.nodes = { [origin.id]: origin, [overlay.id]: overlay }
  doc.pages[0].children = [origin.id, overlay.id]
  doc.prototype = {
    interactions: {
      [origin.id]: [{
        trigger: 'click',
        actions: [{
          kind: 'overlay', target: overlay.id, durationMs: 0,
          overlayPosition: { origin: 'manual', x: 17.25, y: 45.5, padding: 0, background: true },
        }],
      }],
    },
  }
  validateDocument(doc)
  const imported = importFig(exportFig(doc), 'overlay-position-3713.fig')
  // Manual overlay position requires >= 12 (#3713); #6667 also preserves explicit
  // overlay transitionStyle ('none' for instant), which requires schema >= 20.
  expect(imported.document.schemaVersion).toBe(20)
  const importedOrigin = Object.values(imported.document.nodes).find(n => n.name === 'Origin')!
  const action = imported.document.prototype?.interactions[importedOrigin.id]?.[0]?.actions[0]
  expect(action?.transitionStyle).toBe('none')
  expect(action?.overlayPosition).toMatchObject({ origin: 'manual', x: 17.25, y: 45.5 })
  expect(() => prepareDocumentForEditing(createImportedCopy(imported.document))).not.toThrow()

  const control = blank('Prototype without overlay position')
  control.schemaVersion = 4
  const start = node('frame', 0, 0, 80, 60)
  control.nodes = { [start.id]: start }
  control.pages[0].children = [start.id]
  control.prototype = {
    interactions: {
      [start.id]: [{ trigger: 'click', actions: [{ kind: 'close-overlay' }] }],
    },
  }
  validateDocument(control)
  expect(importFig(exportFig(control), 'prototype-control-3713.fig').document.schemaVersion).toBe(4)
})

test('#3710 clearing an instance maxLines override exports maxLines:0 and survives FIG reopen', () => {
  const baseStyle: TextStyle = { ...defaultTextStyle(), wrap: true, truncation: 'ending', maxLines: 1 }
  const clearedStyle: TextStyle = { ...baseStyle }
  delete clearedStyle.maxLines
  const disabledStyle: TextStyle = { ...clearedStyle }
  delete disabledStyle.truncation
  const { doc } = componentWithInstances('Cleared max lines', {
    Cleared: { textStyle: clearedStyle },
    Inherited: { text: 'alpha beta gamma delta epsilon zeta!' },
    ExplicitTwo: { textStyle: { ...baseStyle, maxLines: 2 } },
    Disabled: { textStyle: disabledStyle },
  }, baseStyle)
  validateDocument(doc)

  const bytes = exportFig(doc)
  const rows = decodeFig(bytes).data.nodeChanges as Array<{ name?: string; symbolData?: { symbolOverrides?: Array<Record<string, unknown>> } }>
  const overrideRow = (name: string) => {
    const row = rows.find(item => item.name === name)!
    return row.symbolData!.symbolOverrides!.find(override => override.textTruncation !== undefined || override.maxLines !== undefined)!
  }
  expect(overrideRow('Cleared')).toMatchObject({ maxLines: 0 })
  expect(overrideRow('Cleared').textTruncation ?? 'ENDING').toBe('ENDING')
  const inheritedFields = rows.find(item => item.name === 'Inherited')?.symbolData?.symbolOverrides ?? []
  expect(inheritedFields.every(override => (override.maxLines === undefined || override.maxLines === 1) && (override.textTruncation === undefined || override.textTruncation === 'ENDING'))).toBe(true)
  expect(overrideRow('ExplicitTwo')).toMatchObject({ maxLines: 2 })
  expect(overrideRow('ExplicitTwo').textTruncation ?? 'ENDING').toBe('ENDING')
  expect(overrideRow('Disabled').textTruncation).toBe('DISABLED')
  expect(overrideRow('Disabled').maxLines).toBeUndefined()

  const imported = importFig(bytes, 'cleared-max-lines-3710.fig')
  expect(imported.document.schemaVersion).toBeGreaterThanOrEqual(37)
  const importedLabel = Object.values(imported.document.nodes).find(n => n.name === 'Label')!
  expect(importedLabel.textStyle?.maxLines).toBe(1)
  const instanceIds = Object.fromEntries(
    Object.values(imported.document.nodes).filter(n => n.instance).map(n => [n.name, n.id]),
  )
  const prepared = prepareDocumentForEditing(createImportedCopy(imported.document))
  const generated = (instanceName: string) =>
    Object.values(prepared.nodes).find(n => n.kind === 'text' && n.instanceOrigin?.owner === instanceIds[instanceName])!
  expect(generated('Cleared').textStyle).toMatchObject({ truncation: 'ending' })
  expect(generated('Cleared').textStyle?.maxLines).toBeUndefined()
  expect(generated('Inherited').textStyle?.maxLines).toBe(1)
  expect(generated('ExplicitTwo').textStyle?.maxLines).toBe(2)
  expect(generated('Disabled').textStyle?.truncation).toBeUndefined()
  expect(generated('Disabled').textStyle?.maxLines).toBeUndefined()

  const edited = createImportedCopy(imported.document)
  const clearedInstance = Object.values(edited.nodes).find(n => n.name === 'Cleared')!
  clearedInstance.transform = [1, 0, 0, 1, 140, 10]
  const again = exportFig(edited)
  const againRows = decodeFig(again).data.nodeChanges as typeof rows
  const againOverride = againRows
    .flatMap(row => row.symbolData?.symbolOverrides ?? [])
    .find(override => override.maxLines === 0)!
  expect(againOverride).toMatchObject({ maxLines: 0 })
  expect(againOverride.textTruncation ?? 'ENDING').toBe('ENDING')
  const reopened = importFig(again, 'cleared-max-lines-again-3710.fig')
  const reopenedInstance = Object.values(reopened.document.nodes).find(n => n.name === 'Cleared')!
  expect((Object.values(reopenedInstance.instance!.overrides)[0].textStyle as TextStyle).maxLines).toBeUndefined()
})
