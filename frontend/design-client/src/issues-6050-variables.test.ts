import { afterEach, describe, expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, node, paint, validateDocument, type DesignDocument } from './model'
import { emptySystem, publishLibrary } from './design-system'
import { addVariableMode, createVariable, createVariableCollection } from './variable-editing'
import { decodeDocumentBinary, encodeDocumentBinary } from './kernel/binfmt'
import { export_fig_json } from './generated/design-kernel/design_kernel'
import { decodeFig, importFig } from './import-fig'
import { figCollectionModes } from './import-fig-document'
import { exportLibraryTokens } from './library-token-export'
import { openPlugin, parsePluginManifest, type PluginBundle } from './plugins/rich-host/index'

const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

function roundtrip(document: DesignDocument) {
  return validateDocument(decodeDocumentBinary(encodeDocumentBinary(document)))
}

function hiddenFixture() {
  const doc = blank('Hidden 6050')
  doc.schemaVersion = 38
  const component = node('frame', 0, 0, 120, 80)
  component.name = 'Card'
  component.component = { variants: {}, properties: {} }
  component.fills = [paint('#ff0000')]
  component.bindings = { 'fills.0.color': 'hiddenVar' }
  component.styleRefs = { fills: 'hiddenStyle' }
  doc.nodes = { [component.id]: component }
  doc.pages[0].children = [component.id]
  doc.pages[0].variableModes = { private: 'Only' }
  const system = doc.designSystem = emptySystem()
  system.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  system.collections.private = { name: 'Private', modes: ['Only'], defaultMode: 'Only', hiddenFromPublishing: true }
  system.activeModes.theme = 'Light'
  system.activeModes.private = 'Only'
  system.variables.visibleVar = {
    name: 'Visible', kind: 'color', collection: 'theme', values: { Light: '#000000', Dark: '#ffffff' },
  }
  system.variables.hiddenVar = {
    name: 'Hidden', kind: 'color', collection: 'theme',
    values: { Light: '#ff0000', Dark: '#00ff00' }, hiddenFromPublishing: true,
  }
  system.variables.privateVar = {
    name: 'Private only', kind: 'number', collection: 'private', values: { Only: 4 },
  }
  system.styles.visibleStyle = { name: 'Visible Style', kind: 'paint', value: [paint('#000000')] }
  system.styles.hiddenStyle = {
    name: 'Hidden Style', kind: 'paint', value: [paint('#ff0000')], hiddenFromPublishing: true,
  }
  return { doc, component }
}

function bundle(main: string): PluginBundle {
  return {
    manifest: parsePluginManifest({
      name: 'hiddenFromPublishing #6050',
      id: 'local.test.figma.hidden-from-publishing-6050',
      api: '1.0.0',
      main: 'code.js',
      ui: 'ui.html',
      editorType: ['figma'],
      networkAccess: { allowedDomains: ['none'] },
    }),
    main,
    ui: '<p>ui</p>',
  }
}

describe('#6050 variable mode 40 limit and lossless persistence', () => {
  test('creates 40 modes, rejects a 41st, and survives FD and FIG round-trips', () => {
    const doc = blank('Modes 40')
    doc.schemaVersion = 6
    const collectionId = createVariableCollection(doc, 'Theme', true, 'en')
    for (let index = 1; index < 40; index++) addVariableMode(doc, collectionId, `Mode ${index}`)
    expect(doc.designSystem!.collections[collectionId].modes).toHaveLength(40)
    const variableId = createVariable(doc, collectionId, 'color', true, 'en')
    expect(Object.keys(doc.designSystem!.variables[variableId].values)).toHaveLength(40)
    expect(() => addVariableMode(doc, collectionId, 'One too many')).toThrow(/模式上限/)

    const reopened = roundtrip(doc)
    const collection = reopened.designSystem!.collections[collectionId]
    expect(collection.modes).toHaveLength(40)
    expect(collection.modes[39]).toBe('Mode 39')
    expect(Object.keys(reopened.designSystem!.variables[variableId].values)).toHaveLength(40)

    const bytes = export_fig_json(JSON.stringify(doc))
    const raw = decodeFig(bytes).data.nodeChanges as Array<Record<string, any>>
    const rawSet = raw.find(change => change.type === 'VARIABLE_SET')!
    expect(rawSet.variableSetModes).toHaveLength(40)
    const reimported = importFig(bytes).document
    const importedCollection = Object.values(reimported.designSystem!.collections)
      .find(item => item.name === 'Theme')!
    expect(importedCollection.modes).toHaveLength(40)
    expect(importedCollection.modes[39]).toBe('Mode 39')
  })

  test('fig collection parsing keeps 40 unique modes and truncates only above 40', () => {
    const record = {
      variableSetModes: Array.from({ length: 40 }, (_, index) => ({ name: `M${index}`, id: { sessionID: 1, localID: index } })),
    }
    expect(figCollectionModes(record).modes).toHaveLength(40)
    expect(figCollectionModes(record).truncated).toBe(false)
    const over = {
      variableSetModes: Array.from({ length: 41 }, (_, index) => ({ name: `M${index}`, id: { sessionID: 1, localID: index } })),
    }
    const parsed = figCollectionModes(over)
    expect(parsed.modes).toHaveLength(40)
    expect(parsed.truncated).toBe(true)
  })
})

describe('#6050 hiddenFromPublishing end-to-end', () => {
  test('model validation, FD persistence, FIG publish flags and library consumption filters agree', async () => {
    const { doc, component } = hiddenFixture()
    validateDocument(doc)
    const invalid = structuredClone(doc)
    ;(invalid.designSystem!.variables.hiddenVar as { hiddenFromPublishing?: unknown }).hiddenFromPublishing = 'yes'
    expect(() => validateDocument(invalid)).toThrow('变量隐藏发布标记无效')

    const reopened = roundtrip(doc)
    expect(reopened.designSystem!.collections.private.hiddenFromPublishing).toBe(true)
    expect(reopened.designSystem!.variables.hiddenVar.hiddenFromPublishing).toBe(true)
    expect(reopened.designSystem!.variables.privateVar.hiddenFromPublishing).toBeUndefined()
    expect(reopened.designSystem!.styles.hiddenStyle.hiddenFromPublishing).toBe(true)

    const bytes = export_fig_json(JSON.stringify(doc))
    const raw = decodeFig(bytes).data.nodeChanges as Array<Record<string, any>>
    const rawSet = (name: string) => raw.find(change => change.type === 'VARIABLE_SET' && change.name === name)!
    const rawVar = (name: string) => raw.find(change => change.type === 'VARIABLE' && change.name === name)!
    const rawStyle = (name: string) => raw.find(change => change.styleType === 'FILL' && change.name === name)!
    expect(rawSet('Private').isPublishable).toBe(false)
    expect(rawSet('Theme').isPublishable).toBe(true)
    expect(rawVar('Hidden').isPublishable).toBe(false)
    expect(rawVar('Visible').isPublishable).toBe(true)
    expect(rawVar('Private only').isPublishable).toBe(true)
    expect(rawStyle('Hidden Style').isPublishable).toBe(false)
    expect(rawStyle('Visible Style').isPublishable).toBe(true)

    const imported = importFig(bytes).document
    const importedCollections = Object.values(imported.designSystem!.collections)
    const importedVariables = Object.values(imported.designSystem!.variables)
    const importedStyles = Object.values(imported.designSystem!.styles)
    expect(importedCollections.find(item => item.name === 'Private')?.hiddenFromPublishing).toBe(true)
    expect(importedCollections.find(item => item.name === 'Theme')?.hiddenFromPublishing).toBeUndefined()
    expect(importedVariables.find(item => item.name === 'Hidden')?.hiddenFromPublishing).toBe(true)
    expect(importedVariables.find(item => item.name === 'Visible')?.hiddenFromPublishing).toBeUndefined()
    expect(importedStyles.find(item => item.name === 'Hidden Style')?.hiddenFromPublishing).toBe(true)
    expect(importedStyles.find(item => item.name === 'Visible Style')?.hiddenFromPublishing).toBeUndefined()

    const pkg = await publishLibrary(doc, 1)
    const published = pkg.document
    expect(published.designSystem!.collections.private).toBeUndefined()
    expect(published.designSystem!.variables.hiddenVar).toBeUndefined()
    expect(published.designSystem!.variables.privateVar).toBeUndefined()
    expect(published.designSystem!.styles.hiddenStyle).toBeUndefined()
    expect(published.designSystem!.variables.visibleVar).toBeDefined()
    expect(published.designSystem!.styles.visibleStyle).toBeDefined()
    expect(published.designSystem!.collections.theme).toBeDefined()
    expect(published.nodes[component.id].bindings?.['fills.0.color']).toBeUndefined()
    expect(published.nodes[component.id].styleRefs?.fills).toBeUndefined()
    expect(published.pages[0].variableModes?.private).toBeUndefined()

    const tokens = JSON.parse(exportLibraryTokens(doc, 'theme').json) as Record<string, any>
    expect(tokens.variables.Light.Visible).toBeDefined()
    expect(tokens.variables.Light.Hidden).toBeUndefined()
    expect(tokens.styles.paint['Visible Style']).toBeDefined()
    expect(tokens.styles.paint['Hidden Style']).toBeUndefined()
  })

  test('plugin API writes hiddenFromPublishing and reads the exact boolean back across FD reopen', async () => {
    const editor = new Editor(blank('Plugin hidden 6050'))
    editors.push(editor)
    const posted: unknown[] = []
    const run = await openPlugin(editor, bundle(`
      ;(async function () {
        const collection = figma.variables.createVariableCollection('Tokens')
        const brand = figma.variables.createVariable('Brand', collection, 'COLOR')
        const style = figma.createPaintStyle()
        style.name = 'Brand/Base'
        const ids = { collectionId: collection.id, brandId: brand.id, styleId: style.id }
        const before = [collection.hiddenFromPublishing, brand.hiddenFromPublishing, style.hiddenFromPublishing]
        collection.hiddenFromPublishing = true
        brand.hiddenFromPublishing = true
        style.hiddenFromPublishing = true
        const setTrue = [collection.hiddenFromPublishing, brand.hiddenFromPublishing, style.hiddenFromPublishing]
        collection.hiddenFromPublishing = false
        brand.hiddenFromPublishing = false
        style.hiddenFromPublishing = false
        const setFalse = [collection.hiddenFromPublishing, brand.hiddenFromPublishing, style.hiddenFromPublishing]
        collection.hiddenFromPublishing = true
        brand.hiddenFromPublishing = true
        style.hiddenFromPublishing = true
        const setAgain = [collection.hiddenFromPublishing, brand.hiddenFromPublishing, style.hiddenFromPublishing]
        figma.ui.postMessage({ ids, before, setTrue, setFalse, setAgain })
        figma.closePlugin('done')
      })()
    `), { onPostMessage: value => posted.push(value) })
    try {
      const report = posted[0] as {
        ids: { collectionId: string; brandId: string; styleId: string }
        before: boolean[]
        setTrue: boolean[]
        setFalse: boolean[]
        setAgain: boolean[]
      }
      expect(report.before).toEqual([false, false, false])
      expect(report.setTrue).toEqual([true, true, true])
      expect(report.setFalse).toEqual([false, false, false])
      expect(report.setAgain).toEqual([true, true, true])
      const reopened = roundtrip(editor.authoredDocument)
      expect(reopened.designSystem!.collections[report.ids.collectionId].hiddenFromPublishing).toBe(true)
      expect(reopened.designSystem!.variables[report.ids.brandId].hiddenFromPublishing).toBe(true)
      expect(reopened.designSystem!.styles[report.ids.styleId].hiddenFromPublishing).toBe(true)
      const invalid: unknown[] = []
      const runInvalid = await openPlugin(editor, bundle(`
        const collection = figma.variables.getLocalVariableCollections()[0]
        let rejected = false
        try { collection.hiddenFromPublishing = 'yes' } catch (error) { rejected = String(error).includes('invalid_value') }
        figma.ui.postMessage({ rejected })
        figma.closePlugin('done')
      `), { onPostMessage: value => invalid.push(value) })
      expect((invalid[0] as { rejected: boolean }).rejected).toBe(true)
      runInvalid.close()
    } finally {
      run.close()
    }
  })
})
