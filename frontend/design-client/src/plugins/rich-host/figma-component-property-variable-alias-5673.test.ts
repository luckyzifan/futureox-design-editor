import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, node, validateDocument, type DesignDocument } from '../../model'
import { insertInstance, stampKeys } from '../../components'
import { emptySystem } from '../../design-system'
import { applyDesignSystemOperation } from '../../automation/design-system'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { openPlugin, parsePluginManifest, type PluginBundle } from './index'

const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

function makeEditor(document: DesignDocument) {
  const editor = new Editor(document)
  editors.push(editor)
  return editor
}

function bundle(main: string): PluginBundle {
  return {
    manifest: parsePluginManifest({
      name: 'Component property variable alias #5673',
      id: 'local.test.figma.component-property-alias-5673',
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

async function startPlugin(editor: Editor, main: string) {
  const messages: unknown[] = []
  const errors: unknown[] = []
  const run = await openPlugin(editor, bundle(main), {
    onPostMessage: message => messages.push(message),
    onError: error => errors.push(error),
  })
  return { run, messages, errors }
}

function roundtrip(document: DesignDocument) {
  return validateDocument(decodeDocumentBinary(encodeDocumentBinary(document)))
}

function seed() {
  const doc = blank('Component property alias #5673')
  doc.schemaVersion = 6
  const main = node('frame', 0, 0, 200, 80)
  main.name = 'ChoiceCard'
  main.component = { variants: {}, properties: {} }
  const label = node('text', 10, 10, 100, 30)
  label.name = 'Choice label'
  label.text = 'Buy'
  const badge = node('frame', 120, 10, 40, 20)
  badge.name = 'Badge'
  badge.visible = true
  main.children = [label.id, badge.id]
  doc.nodes = { [main.id]: main, [label.id]: label, [badge.id]: badge }
  doc.pages[0].children = [main.id]
  stampKeys(doc, main.id)
  main.component.properties = {
    choiceText: { name: 'ChoiceText', kind: 'text', targetKey: label.id, defaultValue: 'Buy' },
    choiceVisible: { name: 'ChoiceVisible', kind: 'boolean', targetKey: badge.id, defaultValue: true },
  }
  const system = (doc.designSystem = emptySystem())
  system.collections.choices = { name: 'Choices', modes: ['A', 'B'], defaultMode: 'A' }
  system.activeModes.choices = 'A'
  system.variables.choiceText = {
    name: 'Choice label', collection: 'choices', kind: 'string',
    values: { A: 'Buy', B: '购买' },
  }
  system.variables.choiceVisible = {
    name: 'Choice visible', collection: 'choices', kind: 'boolean',
    values: { A: true, B: false },
  }
  system.variables.choiceNumber = {
    name: 'Choice number', collection: 'choices', kind: 'number',
    values: { A: 1, B: 2 },
  }
  const instanceId = insertInstance(doc, main.id, doc.pages[0].id, { x: 0, y: 120 })
  return { doc, mainId: main.id, labelId: label.id, badgeId: badge.id, instanceId }
}

function generatedChildValues(doc: DesignDocument, instanceId: string) {
  const children = Object.values(doc.nodes).filter(item => item.instanceOrigin?.owner === instanceId)
  return {
    text: children.find(item => item.kind === 'text')?.text,
    visible: children.find(item => item.name === 'Badge')?.visible,
  }
}

const TEXT_KEY = 'ChoiceText#choiceText'
const BOOL_KEY = 'ChoiceVisible#choiceVisible'

function bindScript(instanceId: string) {
  return `
    const instance = figma.getNodeById(${JSON.stringify(instanceId)})
    const textVariable = figma.variables.getVariableById('choiceText')
    const boolVariable = figma.variables.getVariableById('choiceVisible')
    instance.setProperties({
      ${JSON.stringify(TEXT_KEY)}: figma.variables.createVariableAlias(textVariable),
      ${JSON.stringify(BOOL_KEY)}: figma.variables.createVariableAlias(boolVariable),
    })
    figma.ui.postMessage({ properties: instance.componentProperties, bound: instance.boundVariables })
    figma.closePlugin('done')
  `
}

function readScript(instanceId: string) {
  return `
    const instance = figma.getNodeById(${JSON.stringify(instanceId)})
    figma.ui.postMessage({ properties: instance.componentProperties, bound: instance.boundVariables })
    figma.closePlugin('done')
  `
}

describe('issue 5673 ordinary component property variable aliases', () => {
  it('binds TEXT and BOOLEAN aliases from the standard plugin API and follows explicit modes', async () => {
    const editor = makeEditor(blank('Component property alias #5673'))
    const { run, messages, errors } = await startPlugin(editor, `
      ;(async function () {
        const component = figma.createComponent()
        component.name = 'ChoiceCard'
        const label = figma.createText()
        label.characters = 'Buy'
        label.name = 'Choice label'
        component.appendChild(label)
        const badge = figma.createFrame()
        badge.name = 'Badge'
        badge.resize(20, 20)
        component.appendChild(badge)
        const textKey = component.addComponentProperty('ChoiceText', 'TEXT', 'Buy')
        const boolKey = component.addComponentProperty('ChoiceVisible', 'BOOLEAN', true)
        label.componentPropertyReferences = { characters: textKey }
        badge.componentPropertyReferences = { visible: boolKey }
        const refsRead = { label: label.componentPropertyReferences, badge: badge.componentPropertyReferences }
        const definitions = component.componentPropertyDefinitions
        const collection = figma.variables.createVariableCollection('Choices')
        const originalMode = collection.defaultModeId
        collection.renameMode(originalMode, 'A')
        const modeA = collection.modes[0].modeId
        const modeB = collection.addMode('B')
        const textVariable = figma.variables.createVariable('Choice label', collection, 'STRING')
        textVariable.setValueForMode(modeA, 'Buy')
        textVariable.setValueForMode(modeB, '购买')
        const boolVariable = figma.variables.createVariable('Choice visible', collection, 'BOOLEAN')
        boolVariable.setValueForMode(modeA, true)
        boolVariable.setValueForMode(modeB, false)
        const instance = component.createInstance()
        instance.name = 'Choice instance'
        instance.setProperties({
          [textKey]: figma.variables.createVariableAlias(textVariable),
          [boolKey]: figma.variables.createVariableAlias(boolVariable),
        })
        const boundA = instance.componentProperties
        const nodeBoundA = instance.boundVariables
        await instance.setExplicitVariableModeForCollection(collection, modeB)
        const boundB = instance.componentProperties
        const childB = {
          text: instance.findOne(node => node.type === 'TEXT').characters,
          visible: instance.findOne(node => node.name === 'Badge').visible,
        }
        await instance.setExplicitVariableModeForCollection(collection, modeA)
        const boundBackA = instance.componentProperties
        const childA = {
          text: instance.findOne(node => node.type === 'TEXT').characters,
          visible: instance.findOne(node => node.name === 'Badge').visible,
        }
        figma.ui.postMessage({
          componentId: component.id, instanceId: instance.id,
          textKey, boolKey, refsRead, definitions,
          boundA, nodeBoundA, boundB, childB, boundBackA, childA,
          textVariableId: textVariable.id, boolVariableId: boolVariable.id,
        })
        figma.closePlugin('done')
      })()
    `)
    expect(errors).toEqual([])
    expect(run.closeMessage).toBe('done')
    run.close()
    const report = messages[0] as {
      componentId: string; instanceId: string
      textKey: string; boolKey: string
      refsRead: Record<string, unknown>
      definitions: Record<string, unknown>
      boundA: Record<string, any>; nodeBoundA: Record<string, any>
      boundB: Record<string, any>; childB: { text: string; visible: boolean }
      boundBackA: Record<string, any>; childA: { text: string; visible: boolean }
      textVariableId: string; boolVariableId: string
    }
    expect(report.refsRead).toEqual({
      label: { characters: report.textKey },
      badge: { visible: report.boolKey },
    })
    expect(report.definitions[report.textKey]).toMatchObject({ type: 'TEXT', defaultValue: 'Buy' })
    expect(report.definitions[report.boolKey]).toMatchObject({ type: 'BOOLEAN', defaultValue: true })
    expect(report.boundA[report.textKey]).toEqual({
      type: 'TEXT', value: 'Buy',
      boundVariables: { value: { type: 'VARIABLE_ALIAS', id: report.textVariableId } },
    })
    expect(report.boundA[report.boolKey]).toEqual({
      type: 'BOOLEAN', value: true,
      boundVariables: { value: { type: 'VARIABLE_ALIAS', id: report.boolVariableId } },
    })
    expect(report.nodeBoundA.componentProperties).toEqual({
      [report.textKey]: { type: 'VARIABLE_ALIAS', id: report.textVariableId },
      [report.boolKey]: { type: 'VARIABLE_ALIAS', id: report.boolVariableId },
    })
    expect(report.boundB[report.textKey]).toMatchObject({ value: '购买' })
    expect(report.boundB[report.boolKey]).toMatchObject({ value: false })
    expect(report.childB).toEqual({ text: '购买', visible: false })
    expect(report.boundBackA[report.textKey]).toMatchObject({ value: 'Buy' })
    expect(report.boundBackA[report.boolKey]).toMatchObject({ value: true })
    expect(report.childA).toEqual({ text: 'Buy', visible: true })
    const state = editor.authoredDocument
    expect(state.nodes[report.instanceId].instance?.propertyValues).toMatchObject({
      [report.textKey.split('#')[1]]: 'Buy',
      [report.boolKey.split('#')[1]]: true,
    })
    expect(state.nodes[report.instanceId].bindings).toMatchObject({
      [`componentOverrides.${report.textKey.split('#')[1]}`]: report.textVariableId,
      [`componentOverrides.${report.boolKey.split('#')[1]}`]: report.boolVariableId,
    })
    expect(generatedChildValues(state, report.instanceId)).toEqual({ text: 'Buy', visible: true })
  })

  it('clears aliases on literal overwrite and explicit unbind, and rejects invalid aliases atomically', async () => {
    const { doc, instanceId } = seed()
    const editor = makeEditor(doc)
    const initialChild = generatedChildValues(editor.authoredDocument, instanceId)
    expect(initialChild).toEqual({ text: 'Buy', visible: true })
    let result = await startPlugin(editor, bindScript(instanceId))
    expect(result.errors).toEqual([])
    result.run.close()
    expect(generatedChildValues(editor.authoredDocument, instanceId)).toEqual({ text: 'Buy', visible: true })

    const literal = await startPlugin(editor, `
      const instance = figma.getNodeById(${JSON.stringify(instanceId)})
      instance.setProperties({ ${JSON.stringify(TEXT_KEY)}: 'Plain', ${JSON.stringify(BOOL_KEY)}: false })
      const properties = instance.componentProperties
      const bound = instance.boundVariables
      figma.ui.postMessage({ properties, bound })
      figma.closePlugin('done')
    `)
    expect(literal.errors).toEqual([])
    literal.run.close()
    const literalReport = literal.messages[0] as { properties: Record<string, any>; bound: Record<string, unknown> }
    expect(literalReport.properties[TEXT_KEY]).toEqual({ type: 'TEXT', value: 'Plain' })
    expect(literalReport.properties[BOOL_KEY]).toEqual({ type: 'BOOLEAN', value: false })
    expect(literalReport.bound.componentProperties).toBeUndefined()
    expect(generatedChildValues(editor.authoredDocument, instanceId)).toEqual({ text: 'Plain', visible: false })
    expect(editor.authoredDocument.nodes[instanceId].bindings?.['componentOverrides.choiceText']).toBeUndefined()
    expect(editor.authoredDocument.nodes[instanceId].bindings?.['componentOverrides.choiceVisible']).toBeUndefined()
    editor.change('Switch mode B after literal', draft => {
      draft.designSystem!.activeModes.choices = 'B'
    })
    const literalRead = await startPlugin(editor, readScript(instanceId))
    literalRead.run.close()
    expect((literalRead.messages[0] as { properties: Record<string, any> }).properties[TEXT_KEY])
      .toEqual({ type: 'TEXT', value: 'Plain' })
    expect(generatedChildValues(editor.authoredDocument, instanceId)).toEqual({ text: 'Plain', visible: false })

    result = await startPlugin(editor, bindScript(instanceId))
    expect(result.errors).toEqual([])
    result.run.close()
    expect(generatedChildValues(editor.authoredDocument, instanceId)).toEqual({ text: '购买', visible: false })
    const unbind = await startPlugin(editor, `
      const instance = figma.getNodeById(${JSON.stringify(instanceId)})
      instance.setProperties({ ${JSON.stringify(TEXT_KEY)}: null, ${JSON.stringify(BOOL_KEY)}: null })
      figma.ui.postMessage({ properties: instance.componentProperties, bound: instance.boundVariables })
      figma.closePlugin('done')
    `)
    expect(unbind.errors).toEqual([])
    unbind.run.close()
    const unbindReport = unbind.messages[0] as { properties: Record<string, any>; bound: Record<string, unknown> }
    expect(unbindReport.properties[TEXT_KEY]).toEqual({ type: 'TEXT', value: '购买' })
    expect(unbindReport.properties[BOOL_KEY]).toEqual({ type: 'BOOLEAN', value: false })
    expect(unbindReport.bound.componentProperties).toBeUndefined()
    expect(editor.authoredDocument.nodes[instanceId].bindings?.['componentOverrides.choiceText']).toBeUndefined()
    expect(editor.authoredDocument.nodes[instanceId].bindings?.['componentOverrides.choiceVisible']).toBeUndefined()
    expect(generatedChildValues(editor.authoredDocument, instanceId)).toEqual({ text: '购买', visible: false })
    editor.change('Switch mode A after unbind', draft => {
      draft.designSystem!.activeModes.choices = 'A'
    })
    const unboundRead = await startPlugin(editor, readScript(instanceId))
    unboundRead.run.close()
    expect((unboundRead.messages[0] as { properties: Record<string, any> }).properties[TEXT_KEY])
      .toEqual({ type: 'TEXT', value: '购买' })
    expect(generatedChildValues(editor.authoredDocument, instanceId)).toEqual({ text: '购买', visible: false })

    const beforeErrors = encodeDocumentBinary(editor.authoredDocument)
    const invalid = await startPlugin(editor, `
      const instance = figma.getNodeById(${JSON.stringify(instanceId)})
      const text = figma.variables.getVariableById('choiceText')
      const flag = figma.variables.getVariableById('choiceVisible')
      const count = figma.variables.getVariableById('choiceNumber')
      const errors = {}
      const attempt = (name, fn) => { try { fn(); errors[name] = null } catch (error) { errors[name] = String(error) } }
      attempt('textWithBoolean', () => instance.setProperties({
        ${JSON.stringify(TEXT_KEY)}: figma.variables.createVariableAlias(flag),
      }))
      attempt('booleanWithString', () => instance.setProperties({
        ${JSON.stringify(BOOL_KEY)}: figma.variables.createVariableAlias(text),
      }))
      attempt('textWithNumber', () => instance.setProperties({
        ${JSON.stringify(TEXT_KEY)}: figma.variables.createVariableAlias(count),
      }))
      attempt('missing', () => instance.setProperties({
        ${JSON.stringify(TEXT_KEY)}: { type: 'VARIABLE_ALIAS', id: 'missing' },
      }))
      attempt('malformed', () => instance.setProperties({
        ${JSON.stringify(TEXT_KEY)}: { type: 'VARIABLE_ALIAS', id: '' },
      }))
      attempt('mixed', () => instance.setProperties({
        ${JSON.stringify(TEXT_KEY)}: figma.variables.createVariableAlias(text),
        ${JSON.stringify(BOOL_KEY)}: figma.variables.createVariableAlias(text),
      }))
      figma.ui.postMessage({ errors, properties: instance.componentProperties, bound: instance.boundVariables })
      figma.closePlugin('done')
    `)
    expect(invalid.errors).toEqual([])
    invalid.run.close()
    const invalidReport = invalid.messages[0] as {
      errors: Record<string, string | null>; properties: Record<string, any>; bound: Record<string, unknown>
    }
    for (const name of ['textWithBoolean', 'booleanWithString', 'textWithNumber', 'missing', 'malformed', 'mixed'])
      expect(invalidReport.errors[name], name).toMatch(/invalid|not_found|requires|must|Variable/i)
    expect(invalidReport.properties[TEXT_KEY]).toEqual({ type: 'TEXT', value: '购买' })
    expect(invalidReport.properties[BOOL_KEY]).toEqual({ type: 'BOOLEAN', value: false })
    expect(invalidReport.bound.componentProperties).toBeUndefined()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeErrors)
  })

  it('accepts component property VariableAliases through automation too', () => {
    const { doc, instanceId } = seed()
    const { document } = applyDesignSystemOperation(doc, 'component.setProperty', {
      nodeId: instanceId,
      propertyId: 'choiceText',
      value: { type: 'VARIABLE_ALIAS', id: 'choiceText' },
    })
    expect(document.nodes[instanceId].bindings?.['componentOverrides.choiceText']).toBe('choiceText')
    expect(document.nodes[instanceId].instance?.propertyValues.choiceText).toBeUndefined()
    expect(() => applyDesignSystemOperation(doc, 'component.setProperty', {
      nodeId: instanceId,
      propertyId: 'choiceText',
      value: { type: 'VARIABLE_ALIAS', id: 'choiceVisible' },
    })).toThrow(/requires a string variable/)
    expect(() => applyDesignSystemOperation(doc, 'component.setProperty', {
      nodeId: instanceId,
      propertyId: 'choiceVisible',
      value: { type: 'VARIABLE_ALIAS', id: 'missing' },
    })).toThrow(/Variable does not exist/)
  })

  it('supports undo/redo, inherited modes, JSON and cold FD persistence', async () => {
    const { doc, mainId, instanceId } = seed()
    const editor = makeEditor(doc)
    const beforeBind = encodeDocumentBinary(editor.authoredDocument)
    const bound = await startPlugin(editor, bindScript(instanceId))
    expect(bound.errors).toEqual([])
    bound.run.close()
    const afterBind = encodeDocumentBinary(editor.authoredDocument)
    expect(afterBind).not.toEqual(beforeBind)
    expect(generatedChildValues(editor.authoredDocument, instanceId)).toEqual({ text: 'Buy', visible: true })

    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBind)
    expect(editor.authoredDocument.nodes[instanceId].bindings).toBeUndefined()
    editor.redo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(afterBind)
    expect(generatedChildValues(editor.authoredDocument, instanceId)).toEqual({ text: 'Buy', visible: true })

    editor.change('Doc mode B', draft => { draft.designSystem!.activeModes.choices = 'B' })
    expect(generatedChildValues(editor.authoredDocument, instanceId)).toEqual({ text: '购买', visible: false })
    editor.undo()
    expect(generatedChildValues(editor.authoredDocument, instanceId)).toEqual({ text: 'Buy', visible: true })
    editor.redo()
    expect(generatedChildValues(editor.authoredDocument, instanceId)).toEqual({ text: '购买', visible: false })

    // Page and component template modes inherit; explicit instance mode overrides them.
    editor.change('Page mode B', draft => { draft.pages[0].variableModes = { choices: 'B' } })
    expect(generatedChildValues(editor.authoredDocument, instanceId)).toEqual({ text: '购买', visible: false })
    editor.change('Doc mode A, page stays B', draft => { draft.designSystem!.activeModes.choices = 'A' })
    expect(generatedChildValues(editor.authoredDocument, instanceId)).toEqual({ text: '购买', visible: false })
    editor.change('Component mode A overrides page mode B', draft => { draft.nodes[mainId].variableModes = { choices: 'A' } })
    expect(generatedChildValues(editor.authoredDocument, instanceId)).toEqual({ text: 'Buy', visible: true })
    const componentModeRead = await startPlugin(editor, readScript(instanceId))
    componentModeRead.run.close()
    expect((componentModeRead.messages[0] as { properties: Record<string, any> }).properties[TEXT_KEY])
      .toMatchObject({ value: 'Buy' })
    editor.change('Clear page mode', draft => { delete draft.pages[0].variableModes })
    expect(generatedChildValues(editor.authoredDocument, instanceId)).toEqual({ text: 'Buy', visible: true })

    const explicit = await startPlugin(editor, `
      ;(async function () {
        const instance = figma.getNodeById(${JSON.stringify(instanceId)})
        const collection = figma.variables.getLocalVariableCollections()[0]
        await instance.setExplicitVariableModeForCollection(collection, 'B')
        figma.ui.postMessage({ properties: instance.componentProperties })
        figma.closePlugin('done')
      })()
    `)
    expect(explicit.errors).toEqual([])
    explicit.run.close()
    expect((explicit.messages[0] as { properties: Record<string, any> }).properties[TEXT_KEY])
      .toMatchObject({ value: '购买' })
    expect(generatedChildValues(editor.authoredDocument, instanceId)).toEqual({ text: '购买', visible: false })

    const cold = makeEditor(roundtrip(editor.authoredDocument))
    expect(generatedChildValues(cold.authoredDocument, instanceId)).toEqual({ text: '购买', visible: false })
    const coldRead = await startPlugin(cold, readScript(instanceId))
    coldRead.run.close()
    expect((coldRead.messages[0] as { properties: Record<string, any> }).properties[TEXT_KEY]).toEqual({
      type: 'TEXT', value: '购买',
      boundVariables: { value: { type: 'VARIABLE_ALIAS', id: 'choiceText' } },
    })
    const coldSwitch = await startPlugin(cold, `
      ;(async function () {
        const instance = figma.getNodeById(${JSON.stringify(instanceId)})
        const collection = figma.variables.getLocalVariableCollections()[0]
        await instance.setExplicitVariableModeForCollection(collection, 'A')
        figma.ui.postMessage({ properties: instance.componentProperties })
        figma.closePlugin('done')
      })()
    `)
    coldSwitch.run.close()
    expect(generatedChildValues(cold.authoredDocument, instanceId)).toEqual({ text: 'Buy', visible: true })

    const json = validateDocument(JSON.parse(JSON.stringify(editor.authoredDocument)))
    const jsonEditor = makeEditor(json)
    expect(generatedChildValues(jsonEditor.authoredDocument, instanceId)).toEqual({ text: '购买', visible: false })
    expect(jsonEditor.authoredDocument.nodes[instanceId].bindings).toMatchObject({
      'componentOverrides.choiceText': 'choiceText',
      'componentOverrides.choiceVisible': 'choiceVisible',
    })
  })
})
