// @vitest-environment jsdom
import { afterEach, describe, expect, test } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Editor } from './engine'
import { blank, node, paint, validateDocument, type DesignDocument, type DesignNode } from './model'
import { emptySystem, setNodeVariableMode } from './design-system'
import { insertInstance, setOverride } from './components'
import { ComponentPanel } from './ComponentPanel'
import { interfacePreference } from './interface-preference'
import { resolveVariantAxisBinding, effectiveVariantModes } from './variant-bindings'
import { VARIANT_BINDING_PREFIX, renameVariantAxisBindingPaths } from './variant-binding-paths'
import { export_fig_report_json } from './generated/design-kernel/design_kernel'
import { importFig } from './import-fig'
import { executeDesignSystemOperation, validateDesignSystemDocument } from './automation/design-system'
import { parseDocumentJson, serializeDocumentJson } from './document-compact-json'
import { prepareDocumentForEditing } from './kernel/picking'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const mounts: { host: HTMLElement; root: Root }[] = []
const editors: Editor[] = []
afterEach(() => {
  while (mounts.length) {
    const { host, root } = mounts.pop()!
    act(() => root.unmount())
    host.remove()
  }
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
})

function mount(element: React.ReactElement) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  act(() => { root.render(element) })
  mounts.push({ host, root })
  return {
    host,
    rerender: (next: React.ReactElement) => act(() => { root.render(next) }),
  }
}

type VariantFixture = {
  set: DesignNode
  members: Record<string, DesignNode>
  childByValue: Record<string, DesignNode>
}

function variantSet(doc: DesignDocument, name: string, axis: string, values: [string, string][], options?: { sharedKey?: boolean; fills?: [string, string] }): VariantFixture {
  const set = node('section', 0, 0, 300, 180)
  set.name = name
  set.componentSet = true
  set.fills = []
  const members: Record<string, DesignNode> = {}
  const childByValue: Record<string, DesignNode> = {}
  values.forEach(([value, label], index) => {
    const member = node('frame', 20 + index * 140, 40, 100, 80)
    member.name = `${name}/${label}`
    member.component = { variants: { [axis]: value }, properties: {} }
    const child = node('rectangle', 10, 10, 60, 40)
    child.name = 'Chip'
    if (options?.sharedKey !== false) child.componentKey = `${name}-chip`
    child.fills = [paint(options?.fills?.[index] ?? (index === 0 ? '#ff0000' : '#0000ff'))]
    doc.nodes[child.id] = child
    member.children = [child.id]
    doc.nodes[member.id] = member
    set.children.push(member.id)
    members[label] = member
    childByValue[value] = child
  })
  doc.nodes[set.id] = set
  doc.pages[0].children.push(set.id)
  return { set, members, childByValue }
}

function makeEditor(options?: { sharedKey?: boolean }) {
  const doc = blank('Variant variable binding #5594')
  doc.schemaVersion = 39
  const system = (doc.designSystem = emptySystem())
  system.collections.modes = { name: 'Modes', modes: ['A', 'B'], defaultMode: 'A' }
  system.activeModes.modes = 'A'
  system.variables.tone = { name: 'Tone', collection: 'modes', kind: 'string', values: { A: 'Light', B: 'Dark' } }
  system.variables.count = { name: 'Count', collection: 'modes', kind: 'number', values: { A: 1, B: 2 } }
  system.variables.enabled = { name: 'Enabled', collection: 'modes', kind: 'boolean', values: { A: false, B: true } }
  const tone = variantSet(doc, 'ToneSet', 'Tone', [['Light', 'Light'], ['Dark', 'Dark']], { sharedKey: options?.sharedKey })
  const count = variantSet(doc, 'CountSet', 'Count', [['1', 'One'], ['2', 'Two']], { sharedKey: options?.sharedKey })
  const enabled = variantSet(doc, 'EnabledSet', 'Enabled', [['false', 'Off'], ['true', 'On']], { sharedKey: options?.sharedKey })
  const page = doc.pages[0].id
  const toneInstance = insertInstance(doc, tone.members.Light.id, page, { x: 0, y: 240 })
  const countInstance = insertInstance(doc, count.members.One.id, page, { x: 160, y: 240 })
  const enabledInstance = insertInstance(doc, enabled.members.Off.id, page, { x: 320, y: 240 })
  validateDocument(doc)
  return { doc, system, tone, count, enabled, toneInstance, countInstance, enabledInstance }
}

function generatedChild(editor: Editor, ownerId: string, sourceId?: string) {
  return Object.values(editor.state.doc.nodes).find(node =>
    node.instanceOrigin?.owner === ownerId && (sourceId === undefined || node.instanceOrigin.source === sourceId))
}

describe('#5594 variant axis variable bindings', () => {
  test('ComponentPanel exposes assignment controls for string, number and boolean axes and switches with modes with undo/redo', () => {
    const fixture = makeEditor()
    const editor = new Editor(fixture.doc)
    editors.push(editor)
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const toneId = fixture.toneInstance
    const countId = fixture.countInstance
    const enabledId = fixture.enabledInstance
    const panel = () => <ComponentPanel editor={editor} node={editor.state.doc.nodes[toneId]} ids={[toneId]} />
    const { host, rerender } = mount(panel())

    // All three instance types expose a variable binding entry, including the boolean switch.
    expect(host.querySelector(`[data-testid="variant-variable-assign-${toneId}-Tone"]`)).toBeTruthy()
    const countPanel = mount(<ComponentPanel editor={editor} node={editor.state.doc.nodes[countId]} ids={[countId]} />)
    expect(countPanel.host.querySelector(`[data-testid="variant-variable-assign-${countId}-Count"]`)).toBeTruthy()
    const enabledPanel = mount(<ComponentPanel editor={editor} node={editor.state.doc.nodes[enabledId]} ids={[enabledId]} />)
    expect(enabledPanel.host.querySelector('input[role="switch"][aria-label="Variant Enabled"]')).toBeTruthy()
    expect(enabledPanel.host.querySelector(`[data-testid="variant-variable-assign-${enabledId}-Enabled"]`)).toBeTruthy()
    const select = host.querySelector<HTMLButtonElement>('button[aria-label="Assign variable to variant Tone"]')!
    expect(select).toBeTruthy()
    act(() => { select.click() })
    const toneOption = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(option => option.textContent?.includes('Modes / Tone'))!
    expect(toneOption).toBeTruthy()
    act(() => { toneOption.click() })
    expect(editor.state.doc.nodes[toneId].instance?.componentId).toBe(fixture.tone.members.Light.id)
    expect(resolveVariantAxisBinding(editor.state.doc, toneId, 'Tone')?.variableId).toBe('tone')

    editor.bindVariantAxis(countId, 'Count', 'count')
    editor.bindVariantAxis(enabledId, 'Enabled', 'enabled')
    expect(editor.state.doc.nodes[countId].instance?.componentId).toBe(fixture.count.members.One.id)
    expect(editor.state.doc.nodes[enabledId].instance?.componentId).toBe(fixture.enabled.members.Off.id)

    editor.change('Mode B', draft => {
      setNodeVariableMode(draft, toneId, 'modes', 'B')
      setNodeVariableMode(draft, countId, 'modes', 'B')
      setNodeVariableMode(draft, enabledId, 'modes', 'B')
    })
    expect(editor.state.doc.nodes[toneId].instance?.componentId).toBe(fixture.tone.members.Dark.id)
    expect(editor.state.doc.nodes[countId].instance?.componentId).toBe(fixture.count.members.Two.id)
    expect(editor.state.doc.nodes[enabledId].instance?.componentId).toBe(fixture.enabled.members.On.id)
    const rendered = Object.values(editor.state.doc.nodes).find(n =>
      n.instanceOrigin?.owner === toneId && n.kind === 'rectangle')
    expect(rendered?.fills[0].color).toBe('#0000ff')

    editor.undo()
    expect(editor.state.doc.nodes[toneId].instance?.componentId).toBe(fixture.tone.members.Light.id)
    expect(editor.state.doc.nodes[countId].instance?.componentId).toBe(fixture.count.members.One.id)
    expect(editor.state.doc.nodes[enabledId].instance?.componentId).toBe(fixture.enabled.members.Off.id)
    editor.redo()
    expect(editor.state.doc.nodes[toneId].instance?.componentId).toBe(fixture.tone.members.Dark.id)
    expect(editor.state.doc.nodes[countId].instance?.componentId).toBe(fixture.count.members.Two.id)
    expect(editor.state.doc.nodes[enabledId].instance?.componentId).toBe(fixture.enabled.members.On.id)
    validateDocument(editor.state.doc)

    // Unmatched values explicitly keep the authored variant and surface a status.
    editor.change('Unmatched tone', draft => {
      draft.designSystem!.variables.tone.values.B = 'Purple'
    })
    expect(editor.state.doc.nodes[toneId].instance?.componentId).toBe(fixture.tone.members.Dark.id)
    const resolved = resolveVariantAxisBinding(editor.state.doc, toneId, 'Tone')
    expect(resolved?.status).toBe('unmatched')
    expect(resolved?.value).toBe('Purple')
    rerender(panel())
    expect(host.querySelector(`[data-testid="variant-variable-mismatch-${toneId}-Tone"]`)?.textContent).toContain('Purple')

    editor.change('Restore tone', draft => {
      draft.designSystem!.variables.tone.values.B = 'Dark'
    })
    expect(editor.state.doc.nodes[toneId].instance?.componentId).toBe(fixture.tone.members.Dark.id)
    expect(resolveVariantAxisBinding(editor.state.doc, toneId, 'Tone')?.status).toBe('matched')
  })

  test('design-system automation binds and unbinds compatible variant axes and rejects invalid targets', () => {
    const fixture = makeEditor()
    fixture.system.variables.accent = { name: 'Accent', collection: 'modes', kind: 'color', values: { A: '#112233', B: '#445566' } }
    const draft = structuredClone(fixture.doc)
    const created = executeDesignSystemOperation(draft, 'variable.bind', {
      nodeId: fixture.toneInstance, path: 'componentVariants.Tone', variableId: 'tone',
    })
    expect(created.result).toMatchObject({ path: 'componentVariants.Tone', variableId: 'tone' })
    validateDocument(draft)
    validateDesignSystemDocument(draft)
    expect(resolveVariantAxisBinding(draft, fixture.toneInstance, 'Tone')?.variableId).toBe('tone')
    expect(() => executeDesignSystemOperation(draft, 'variable.bind', {
      nodeId: fixture.toneInstance, path: 'componentVariants.Tone', variableId: 'accent',
    })).toThrow()
    expect(() => executeDesignSystemOperation(draft, 'variable.bind', {
      nodeId: fixture.toneInstance, path: 'componentVariants.Missing', variableId: 'tone',
    })).toThrow()
    const removed = executeDesignSystemOperation(draft, 'variable.unbind', {
      nodeId: fixture.toneInstance, path: 'componentVariants.Tone',
    })
    expect(removed.result).toMatchObject({ path: 'componentVariants.Tone' })
    expect(resolveVariantAxisBinding(draft, fixture.toneInstance, 'Tone')).toBeUndefined()
    validateDocument(draft)
    validateDesignSystemDocument(draft)
  })

  test('binding undo, variable value edits and deleting a variant axis stay atomic', () => {
    const fixture = makeEditor()
    const editor = new Editor(fixture.doc)
    editors.push(editor)
    const id = fixture.toneInstance
    editor.change('Mode B before bind', draft => { setNodeVariableMode(draft, id, 'modes', 'B') })
    expect(editor.state.doc.nodes[id].instance?.componentId).toBe(fixture.tone.members.Light.id)
    editor.bindVariantAxis(id, 'Tone', 'tone')
    expect(editor.state.doc.nodes[id].instance?.componentId).toBe(fixture.tone.members.Dark.id)
    editor.undo()
    expect(resolveVariantAxisBinding(editor.state.doc, id, 'Tone')).toBeUndefined()
    expect(editor.state.doc.nodes[id].instance?.componentId).toBe(fixture.tone.members.Light.id)
    editor.redo()
    expect(editor.state.doc.nodes[id].instance?.componentId).toBe(fixture.tone.members.Dark.id)
    editor.change('Edit variable cell', draft => {
      draft.designSystem!.variables.tone.values.B = 'Light'
    })
    expect(editor.state.doc.nodes[id].instance?.componentId).toBe(fixture.tone.members.Light.id)
    editor.change('Restore cell', draft => {
      draft.designSystem!.variables.tone.values.B = 'Dark'
    })
    expect(editor.state.doc.nodes[id].instance?.componentId).toBe(fixture.tone.members.Dark.id)
    editor.change('Rename axis', draft => {
      for (const member of Object.values(fixture.tone.members)) {
        const component = draft.nodes[member.id]?.component
        if (!component) continue
        const value = component.variants.Tone
        delete component.variants.Tone
        component.variants.Hue = value
      }
      renameVariantAxisBindingPaths(draft, fixture.tone.set.id, 'Tone', 'Hue')
    })
    expect(resolveVariantAxisBinding(editor.state.doc, id, 'Hue')?.variableId).toBe('tone')
    expect(editor.state.doc.nodes[id].instance?.componentId).toBe(fixture.tone.members.Dark.id)
    editor.change('Add second axis', draft => {
      for (const [label, member] of Object.entries(fixture.tone.members)) {
        const component = draft.nodes[member.id]?.component
        if (component) component.variants.Other = label === 'Light' ? 'X' : 'Y'
      }
    })
    editor.removeVariantAxis(fixture.tone.set.id, 'Hue')
    expect(resolveVariantAxisBinding(editor.state.doc, id, 'Hue')).toBeUndefined()
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
    editor.undo()
    expect(resolveVariantAxisBinding(editor.state.doc, id, 'Hue')?.variableId).toBe('tone')
    expect(editor.state.doc.nodes[fixture.tone.set.id].componentSet).toBe(true)
  })

  test('manual switch clears the axis binding and undo restores it', () => {
    const fixture = makeEditor()
    const editor = new Editor(fixture.doc)
    editors.push(editor)
    const id = fixture.toneInstance
    editor.bindVariantAxis(id, 'Tone', 'tone')
    expect(editor.state.doc.nodes[id].instance?.componentId).toBe(fixture.tone.members.Light.id)
    editor.switchVariant(id, 'Tone', 'Dark')
    expect(editor.state.doc.nodes[id].instance?.componentId).toBe(fixture.tone.members.Dark.id)
    const bindings = [
      ...Object.entries(editor.state.doc.nodes[id].bindings || {}),
      ...Object.entries((editor.state.doc.nodes[id].instance?.overrides.$root?.bindings as Record<string, string>) || {}),
    ]
    expect(bindings.some(([path]) => path.startsWith(VARIANT_BINDING_PREFIX))).toBe(false)
    editor.undo()
    expect(editor.state.doc.nodes[id].instance?.componentId).toBe(fixture.tone.members.Light.id)
    expect(resolveVariantAxisBinding(editor.state.doc, id, 'Tone')?.variableId).toBe('tone')
    editor.redo()
    expect(editor.state.doc.nodes[id].instance?.componentId).toBe(fixture.tone.members.Dark.id)
    expect(resolveVariantAxisBinding(editor.state.doc, id, 'Tone')).toBeUndefined()
  })

  test('overrides survive an automatic variant switch across different variant layer keys', () => {
    const fixture = makeEditor({ sharedKey: false })
    const editor = new Editor(fixture.doc)
    editors.push(editor)
    const id = fixture.toneInstance
    const lightChild = fixture.tone.childByValue.Light
    editor.change('Override chip fill', draft => {
      setOverride(draft, id, lightChild.id, { fills: [paint('#00ff00')] })
    })
    expect(generatedChild(editor, id, lightChild.id)?.fills[0].color).toBe('#00ff00')
    editor.bindVariantAxis(id, 'Tone', 'tone')
    editor.change('Mode B', draft => { setNodeVariableMode(draft, id, 'modes', 'B') })
    expect(editor.state.doc.nodes[id].instance?.componentId).toBe(fixture.tone.members.Dark.id)
    const darkChild = fixture.tone.childByValue.Dark
    const child = Object.values(editor.state.doc.nodes).find(n => n.instanceOrigin?.owner === id && n.kind === 'rectangle')
    expect(child?.fills[0].color).toBe('#00ff00')
    expect(editor.state.doc.nodes[id].instance?.overrides[darkChild.id]).toMatchObject({ fills: [{ color: '#00ff00' }] })
    editor.undo()
    expect(editor.state.doc.nodes[id].instance?.componentId).toBe(fixture.tone.members.Light.id)
    expect(editor.state.doc.nodes[id].instance?.overrides[lightChild.id]).toMatchObject({ fills: [{ color: '#00ff00' }] })
    validateDocument(editor.state.doc)
  })

  test('page and ancestor modes select variants and explicit instance modes override them', () => {
    const fixture = makeEditor()
    const editor = new Editor(fixture.doc)
    editors.push(editor)
    const id = fixture.toneInstance
    editor.bindVariantAxis(id, 'Tone', 'tone')
    editor.change('Page B', draft => {
      draft.pages[0].variableModes = { modes: 'B' }
    })
    expect(editor.state.doc.nodes[id].instance?.componentId).toBe(fixture.tone.members.Dark.id)
    editor.change('Instance A', draft => {
      setNodeVariableMode(draft, id, 'modes', 'A')
    })
    expect(editor.state.doc.nodes[id].instance?.componentId).toBe(fixture.tone.members.Light.id)
    editor.undo()
    expect(editor.state.doc.nodes[id].instance?.componentId).toBe(fixture.tone.members.Dark.id)
    validateDocument(editor.state.doc)
  })

  test('binding a materialized nested instance stores an override and preserves it through reopen', () => {
    const fixture = makeEditor()
    const outerMain = node('frame', 0, 380, 160, 120)
    outerMain.name = 'Card'
    outerMain.component = { variants: {}, properties: {} }
    const nested = node('frame', 10, 10, 120, 80)
    nested.name = 'Badge'
    nested.componentKey = 'nested'
    nested.instance = { componentId: fixture.tone.members.Light.id, overrides: {}, propertyValues: {} }
    fixture.doc.nodes[nested.id] = nested
    outerMain.children = [nested.id]
    fixture.doc.nodes[outerMain.id] = outerMain
    fixture.doc.pages[0].children.push(outerMain.id)
    const outerInstance = insertInstance(fixture.doc, outerMain.id, fixture.doc.pages[0].id, { x: 480, y: 240 })
    validateDocument(fixture.doc)
    const editor = new Editor(fixture.doc)
    editors.push(editor)
    const nestedGenerated = () => Object.values(editor.state.doc.nodes).find(n => n.instanceOrigin?.owner === outerInstance && n.instance)!
    const nestedId = nestedGenerated().id
    editor.bindVariantAxis(nestedId, 'Tone', 'tone')
    const owner = editor.state.doc.nodes[outerInstance]
    expect((owner.instance?.overrides[nestedGenerated().instanceOrigin?.key || 'nested'] as { bindings?: Record<string, string> } | undefined)?.bindings?.['componentVariants.Tone']).toBe('tone')
    editor.change('Outer B', draft => { setNodeVariableMode(draft, outerInstance, 'modes', 'B') })
    expect(Object.values(editor.state.doc.nodes).find(n => n.instanceOrigin?.owner === outerInstance && n.instance)?.instance?.componentId)
      .toBe(fixture.tone.members.Dark.id)
    const reopened = new Editor(JSON.parse(JSON.stringify(editor.authoredDocument)))
    editors.push(reopened)
    expect(Object.values(reopened.state.doc.nodes).find(n => n.instanceOrigin?.owner === outerInstance && n.instance)?.instance?.componentId)
      .toBe(fixture.tone.members.Dark.id)
    reopened.change('Outer A', draft => { setNodeVariableMode(draft, outerInstance, 'modes', 'A') })
    expect(Object.values(reopened.state.doc.nodes).find(n => n.instanceOrigin?.owner === outerInstance && n.instance)?.instance?.componentId)
      .toBe(fixture.tone.members.Light.id)
    validateDocument(reopened.state.doc)

    // The nested instance override binding survives a FIG round trip as well.
    editor.change('Outer B for FIG', draft => { setNodeVariableMode(draft, outerInstance, 'modes', 'B') })
    const [bytes] = export_fig_report_json(JSON.stringify(editor.authoredDocument), undefined, undefined) as [Uint8Array, string[], string[]]
    const imported = importFig(bytes)
    const importedEditor = new Editor(imported.document)
    editors.push(importedEditor)
    const importedOuter = Object.values(importedEditor.state.doc.nodes).find(n => n.instance && !n.instanceOrigin &&
      n.name.startsWith('Card'))!
    expect(importedOuter).toBeTruthy()
    const importedNested = Object.values(importedEditor.state.doc.nodes).find(n => n.instanceOrigin?.owner === importedOuter.id && n.instance)
    expect(importedNested).toBeTruthy()
    expect(importedEditor.state.doc.nodes[importedNested!.instance!.componentId].component?.variants.Tone).toBe('Dark')
    validateDocument(importedEditor.state.doc)
  })

  test('FD and FIG round trips preserve scalar axis bindings and resolve after reopening', () => {
    const fixture = makeEditor()
    const editor = new Editor(fixture.doc)
    editors.push(editor)
    const id = fixture.toneInstance
    editor.bindVariantAxis(id, 'Tone', 'tone')
    editor.bindVariantAxis(fixture.countInstance, 'Count', 'count')
    editor.bindVariantAxis(fixture.enabledInstance, 'Enabled', 'enabled')
    editor.change('Mode B', draft => { setNodeVariableMode(draft, id, 'modes', 'B') })
    expect(editor.state.doc.nodes[id].instance?.componentId).toBe(fixture.tone.members.Dark.id)

    const [bytes, _, notes] = export_fig_report_json(JSON.stringify(editor.authoredDocument), undefined, undefined) as [Uint8Array, string[], string[]]
    expect(notes.filter(note => /variant|variant|消费表|不能执行/.test(note))).toEqual([])
    const imported = importFig(bytes)
    const reimported = new Editor(imported.document)
    editors.push(reimported)
    const toneInstance = Object.values(reimported.state.doc.nodes).find(n =>
      n.instance && reimported.state.doc.nodes[n.instance.componentId]?.component?.variants &&
      Object.hasOwn(reimported.state.doc.nodes[n.instance.componentId].component!.variants, 'Tone'))!
    expect(resolveVariantAxisBinding(reimported.state.doc, toneInstance.id, 'Tone')?.variableId).toBeTruthy()
    expect(toneInstance.instance?.componentId).toBeTruthy()
    const countInstance = Object.values(reimported.state.doc.nodes).find(n =>
      n.instance && reimported.state.doc.nodes[n.instance.componentId]?.component?.variants &&
      Object.hasOwn(reimported.state.doc.nodes[n.instance.componentId].component!.variants, 'Count'))!
    const enabledInstance = Object.values(reimported.state.doc.nodes).find(n =>
      n.instance && reimported.state.doc.nodes[n.instance.componentId]?.component?.variants &&
      Object.hasOwn(reimported.state.doc.nodes[n.instance.componentId].component!.variants, 'Enabled'))!
    const boundVariableName = (nodeId: string, axis: string) => {
      const resolved = resolveVariantAxisBinding(reimported.state.doc, nodeId, axis)
      return resolved ? reimported.state.doc.designSystem?.variables[resolved.variableId]?.name : undefined
    }
    expect(boundVariableName(countInstance.id, 'Count')).toBe('Count')
    expect(boundVariableName(enabledInstance.id, 'Enabled')).toBe('Enabled')
    const modesCollection = Object.keys(reimported.state.doc.designSystem!.collections)[0]
    reimported.change('Imported A', draft => { setNodeVariableMode(draft, toneInstance.id, modesCollection, 'A') })
    expect(reimported.state.doc.nodes[reimported.state.doc.nodes[toneInstance.id].instance!.componentId]
      .component?.variants.Tone).toBe('Light')
    reimported.change('Imported B', draft => {
      setNodeVariableMode(draft, toneInstance.id, modesCollection, 'B')
      setNodeVariableMode(draft, countInstance.id, modesCollection, 'B')
      setNodeVariableMode(draft, enabledInstance.id, modesCollection, 'B')
    })
    const toneSource = reimported.state.doc.nodes[reimported.state.doc.nodes[toneInstance.id].instance!.componentId]
    expect(toneSource.component?.variants.Tone).toBe('Dark')
    const countSource = reimported.state.doc.nodes[reimported.state.doc.nodes[countInstance.id].instance!.componentId]
    expect(countSource.component?.variants.Count).toBe('2')
    const enabledSource = reimported.state.doc.nodes[reimported.state.doc.nodes[enabledInstance.id].instance!.componentId]
    expect(enabledSource.component?.variants.Enabled).toBe('true')
    validateDocument(reimported.state.doc)
  })

  test('nested variant switches remap differently-keyed child overrides', () => {
    const fixture = makeEditor({ sharedKey: false })
    const outerMain = node('frame', 0, 380, 160, 120)
    outerMain.name = 'Card'
    outerMain.component = { variants: {}, properties: {} }
    const nested = node('frame', 10, 10, 120, 80)
    nested.name = 'Badge'
    nested.componentKey = 'nested'
    nested.instance = { componentId: fixture.tone.members.Light.id, overrides: {}, propertyValues: {} }
    fixture.doc.nodes[nested.id] = nested
    outerMain.children = [nested.id]
    fixture.doc.nodes[outerMain.id] = outerMain
    fixture.doc.pages[0].children.push(outerMain.id)
    const outerInstance = insertInstance(fixture.doc, outerMain.id, fixture.doc.pages[0].id, { x: 480, y: 240 })
    const lightChildId = fixture.tone.childByValue.Light.id
    fixture.doc.nodes[outerInstance].instance!.overrides[`nested/${lightChildId}`] = { fills: [paint('#00ff00')] }
    validateDocument(fixture.doc)
    const editor = new Editor(fixture.doc)
    editors.push(editor)
    const nestedGenerated = () => Object.values(editor.state.doc.nodes).find(n => n.instanceOrigin?.owner === outerInstance && n.instance)!
    const nestedChild = () => Object.values(editor.state.doc.nodes).find(n => n.instanceOrigin?.owner === outerInstance && n.kind === 'rectangle')
    expect(nestedChild()?.fills[0].color).toBe('#00ff00')
    editor.bindVariantAxis(nestedGenerated().id, 'Tone', 'tone')
    editor.change('Outer B', draft => { setNodeVariableMode(draft, outerInstance, 'modes', 'B') })
    expect(nestedGenerated().instance?.componentId).toBe(fixture.tone.members.Dark.id)
    expect(nestedChild()?.fills[0].color).toBe('#00ff00')
    const darkChildId = fixture.tone.childByValue.Dark.id
    expect((editor.state.doc.nodes[outerInstance].instance?.overrides[`nested/${darkChildId}`] as { fills?: Array<{ color?: string }> } | undefined)?.fills?.[0]?.color)
      .toBe('#00ff00')
    const reopened = new Editor(JSON.parse(JSON.stringify(editor.authoredDocument)))
    editors.push(reopened)
    expect(Object.values(reopened.state.doc.nodes).find(n => n.instanceOrigin?.owner === outerInstance && n.instance)?.instance?.componentId)
      .toBe(fixture.tone.members.Dark.id)
    expect(Object.values(reopened.state.doc.nodes).find(n => n.instanceOrigin?.owner === outerInstance && n.kind === 'rectangle')?.fills[0].color)
      .toBe('#00ff00')
    validateDocument(reopened.state.doc)
  })

  test('nested instances resolve inherited modes, preserve overrides, duplicate and reopen', () => {
    const fixture = makeEditor()
    const outerMain = node('frame', 0, 380, 160, 120)
    outerMain.name = 'Card'
    outerMain.component = { variants: {}, properties: {} }
    const nested = node('frame', 10, 10, 120, 80)
    nested.name = 'Badge'
    nested.componentKey = 'nested'
    nested.instance = { componentId: fixture.tone.members.Light.id, overrides: {}, propertyValues: {} }
    nested.bindings = { 'componentVariants.Tone': 'tone' }
    fixture.doc.nodes[nested.id] = nested
    outerMain.children = [nested.id]
    fixture.doc.nodes[outerMain.id] = outerMain
    fixture.doc.pages[0].children.push(outerMain.id)
    const outerInstance = insertInstance(fixture.doc, outerMain.id, fixture.doc.pages[0].id, { x: 480, y: 240 })
    fixture.doc.nodes[outerInstance].instance!.overrides['nested/ToneSet-chip'] = { fills: [paint('#00ff00')] }
    validateDocument(fixture.doc)
    const editor = new Editor(fixture.doc)
    editors.push(editor)
    const nestedGenerated = () => Object.values(editor.state.doc.nodes).find(n => n.instanceOrigin?.owner === outerInstance && n.instance)
    expect(nestedGenerated()?.instance?.componentId).toBe(fixture.tone.members.Light.id)
    const nestedChild = () => Object.values(editor.state.doc.nodes).find(n => n.instanceOrigin?.owner === outerInstance && n.kind === 'rectangle')
    expect(nestedChild()?.fills[0].color).toBe('#00ff00')
    editor.change('Outer mode B', draft => { setNodeVariableMode(draft, outerInstance, 'modes', 'B') })
    expect(effectiveVariantModes(editor.state.doc, nestedGenerated()!.id)['modes']).toBe('B')
    expect(nestedGenerated()?.instance?.componentId).toBe(fixture.tone.members.Dark.id)
    expect(nestedChild()?.fills[0].color).toBe('#00ff00')
    // Authored template nested instance stays on its base variant for other placements.
    expect(editor.state.doc.nodes[nested.id].instance?.componentId).toBe(fixture.tone.members.Light.id)

    // Duplicate copies the binding and switches with modes.
    editor.bindVariantAxis(fixture.toneInstance, 'Tone', 'tone')
    editor.select([fixture.toneInstance])
    editor.duplicate()
    const copyId = editor.state.selection[0]
    expect(copyId).not.toBe(fixture.toneInstance)
    expect(resolveVariantAxisBinding(editor.state.doc, copyId, 'Tone')?.variableId).toBe('tone')

    // Save/reopen (compact FD wire) recomputes the variant from the persisted binding and mode.
    const savedWire = serializeDocumentJson(editor.authoredDocument)
    const reopened = new Editor(prepareDocumentForEditing(parseDocumentJson(savedWire)))
    editors.push(reopened)
    expect(reopened.state.doc.nodes[fixture.toneInstance].instance?.componentId).toBe(fixture.tone.members.Light.id)
    reopened.change('Saved mode B', draft => { setNodeVariableMode(draft, fixture.toneInstance, 'modes', 'B') })
    expect(reopened.state.doc.nodes[fixture.toneInstance].instance?.componentId).toBe(fixture.tone.members.Dark.id)
    reopened.change('Saved mode A', draft => { setNodeVariableMode(draft, fixture.toneInstance, 'modes', 'A') })
    expect(reopened.state.doc.nodes[fixture.toneInstance].instance?.componentId).toBe(fixture.tone.members.Light.id)
    validateDocument(reopened.state.doc)
  })
})
