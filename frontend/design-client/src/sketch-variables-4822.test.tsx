// @vitest-environment jsdom
import { createRef } from 'react'
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { VariablesPanel } from './VariablesPanel'
import { SketchAssetInspector } from './SketchAssetInspector'
import { SolidFillColorInput } from './ColorPickerPopover'
import { PendingEditContext } from './pending-edit-context'
import { Editor } from './engine'
import { defaultColorSettings } from './color'
import { blank, node, paint } from './model'
import { emptySystem } from './design-system'
import { interfacePreference } from './interface-preference'
import { createSketchSwatch, syncSketchSwatchTables } from './sketch-swatch'
import { unlinkAsset } from './sketch-library-links'
import { makeSketchColorsAdaptive } from './SketchSwatchActions'

const PRIMARY = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA'
const SECONDARY = 'BBBBBBBB-BBBB-4BBB-8BBB-BBBBBBBBBBBB'
const WIRE_PRIMARY = 'CCCCCCCC-CCCC-4CCC-8CCC-CCCCCCCCCCCC'
const WIRE_SECONDARY = 'DDDDDDDD-DDDD-4DDD-8DDD-DDDDDDDDDDDD'
const editors: Editor[] = []
let root: Root | undefined
let host: HTMLDivElement | undefined

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  if (!('ResizeObserver' in globalThis)) {
    Object.defineProperty(globalThis, 'ResizeObserver', {
      configurable: true,
      value: class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    })
  }
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  const currentRoot = root
  if (currentRoot) await act(async () => currentRoot.unmount())
  root = undefined
  host?.remove()
  host = undefined
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
  localStorage.clear()
  vi.restoreAllMocks()
})

function makeEditor(doc = blank('Variables 4822')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function swatchDoc() {
  const doc = blank('Sketch colors')
  doc.schemaVersion = 4
  const system = doc.designSystem = emptySystem()
  system.collections.SketchColors = { name: 'Colors', modes: ['Default', 'Dark'], defaultMode: 'Default' }
  system.activeModes.SketchColors = 'Default'
  system.variables[PRIMARY] = {
    name: 'Brand/Primary', collection: 'SketchColors', kind: 'color',
    values: { Default: '#ff0000', Dark: '#aa0000' },
  }
  system.variables[SECONDARY] = {
    name: 'Brand/Secondary', collection: 'SketchColors', kind: 'color',
    values: { Default: '#00ff00', Dark: '#008800' },
  }
  system.sketchContainers = {
    sketchSwatchVariables: { [PRIMARY]: WIRE_PRIMARY, [SECONDARY]: WIRE_SECONDARY },
  }
  syncSketchSwatchTables(doc)
  const shape = node('rectangle', 0, 0, 80, 60)
  shape.name = 'Card'
  shape.fills = [paint('#ff0000')]
  shape.bindings = { 'fills.0.color': PRIMARY }
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  return { doc, shape }
}

test('createSketchSwatch supports multi-mode color collections and initializes every mode', () => {
  const doc = blank('Multi mode')
  doc.schemaVersion = 4
  const system = doc.designSystem = emptySystem()
  system.collections.SketchColors = { name: 'Colors', modes: ['Default', 'Dark'], defaultMode: 'Default' }
  system.activeModes.SketchColors = 'Default'
  const id = createSketchSwatch(doc, 'Brand/Secondary', '#123456')
  expect(doc.designSystem!.variables[id].values).toEqual({ Default: '#123456', Dark: '#123456' })
  expect(doc.designSystem!.sketchContainers!.sketchSwatchVariables).toMatchObject({ [id]: id })
  const objects = (doc.designSystem!.sketchContainers!.sharedSwatches as { objects: { do_objectID: string; name: string }[] }).objects
  expect(objects.some(entry => entry.do_objectID === id && entry.name === 'Brand/Secondary')).toBe(true)
})

test('unlinking an adaptive foreign color variable keeps Light and Dark values without error', () => {
  const doc = blank('Foreign adaptive')
  doc.schemaVersion = 4
  const system = doc.designSystem = emptySystem()
  const foreignKey = 'lib-adaptive/swatch-1'
  system.collections['lib-adaptive/SketchColors'] = { name: 'Adaptive', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  system.activeModes['lib-adaptive/SketchColors'] = 'Light'
  system.variables[foreignKey] = {
    name: 'Surface/Card', collection: 'lib-adaptive/SketchColors', kind: 'color',
    values: { Light: '#ffffff', Dark: '#111111' },
  }
  system.variables['lib-adaptive/alias'] = {
    name: 'Surface/Alias', collection: 'lib-adaptive/SketchColors', kind: 'color',
    values: { Light: { alias: foreignKey }, Dark: { alias: foreignKey } },
  }
  system.sketchContainers = {
    foreignSwatches: [{
      libraryID: 'LIB-ADAPTIVE',
      remoteSwatchID: 'EEEEEEEE-EEEE-4EEE-8EEE-EEEEEEEEEEEE',
      localSwatch: { do_objectID: WIRE_PRIMARY, name: 'Surface/Card', value: {} },
    }],
  }
  const shape = node('rectangle', 0, 0, 40, 40)
  shape.fills = [paint('#ffffff')]
  shape.bindings = { 'fills.0.color': foreignKey }
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const editor = makeEditor(doc)
  const base = editor.authoredDocument
  const linked = unlinkAsset(editor, base, { library: 'lib-adaptive', category: 'color', id: foreignKey, remote: 'swatch-1' })
  expect(linked).toBeTruthy()
  const local = editor.authoredDocument.designSystem!.variables[linked!]
  expect(local.collection).toBe('SketchColors')
  expect(local.values).toEqual({ Light: '#ffffff', Dark: '#111111' })
  expect(editor.authoredDocument.nodes[shape.id].bindings?.['fills.0.color']).toBe(linked)
  expect(editor.authoredDocument.designSystem!.collections.SketchColors.modes).toEqual(['Light', 'Dark'])
})

test('VariablesPanel localizes variable creation buttons and keeps native swatches in sync on create and delete', async () => {
  const { doc } = swatchDoc()
  const editor = makeEditor(doc)
  await act(async () => {
    root!.render(<VariablesPanel editor={editor} />)
  })
  const labels = [...host!.querySelectorAll<HTMLButtonElement>('.variables-add button')]
    .map(button => button.textContent)
    .filter(label => label?.startsWith('+'))
  expect(labels).toEqual(['+ 颜色', '+ 数值', '+ 布尔', '+ 文字', '+ 时长', '+ 缓动'])
  const before = Object.keys(editor.authoredDocument.designSystem!.variables).length
  await act(async () => {
    host!.querySelector<HTMLButtonElement>('.variables-add button')!.click()
  })
  expect(Object.keys(editor.authoredDocument.designSystem!.variables)).toHaveLength(before + 1)
  const createdId = Object.keys(editor.authoredDocument.designSystem!.variables).find(id => id !== PRIMARY && id !== SECONDARY)!
  const created = editor.authoredDocument.designSystem!.variables[createdId]
  expect(created.collection).toBe('SketchColors')
  expect(created.values).toEqual({ Default: '#7755dd', Dark: '#7755dd' })
  const wires = editor.authoredDocument.designSystem!.sketchContainers!.sketchSwatchVariables as Record<string, string>
  expect(wires[createdId]).toBeTruthy()
  const objects = (editor.authoredDocument.designSystem!.sketchContainers!.sharedSwatches as { objects: { do_objectID: string }[] }).objects
  expect(objects.some(entry => entry.do_objectID === wires[createdId])).toBe(true)
  await act(async () => {
    host!.querySelector<HTMLButtonElement>(`button[aria-label="删除变量 ${created.name}"]`)!.click()
  })
  await act(async () => {
    const confirm = [...host!.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '确认删除')!
    confirm.click()
  })
  expect(editor.authoredDocument.designSystem!.variables[createdId]).toBeUndefined()
  expect((editor.authoredDocument.designSystem!.sketchContainers!.sketchSwatchVariables as Record<string, string>)[createdId]).toBeUndefined()
  const remaining = (editor.authoredDocument.designSystem!.sketchContainers!.sharedSwatches as { objects: { do_objectID: string }[] }).objects
  expect(remaining.some(entry => entry.do_objectID === wires[createdId])).toBe(false)

  interfacePreference.set({ locale: 'en' })
  await act(async () => {
    root!.unmount()
  })
  root = createRoot(host!)
  await act(async () => {
    root!.render(<VariablesPanel editor={editor} />)
  })
  expect([...host!.querySelectorAll<HTMLButtonElement>('.variables-add button')]
    .map(button => button.textContent)
    .filter(label => label?.startsWith('+')))
    .toEqual(['+ Color', '+ Number', '+ Boolean', '+ String', '+ Timing', '+ Easing'])
})

test('Sketch color asset inspector offers and edits adaptive Light/Dark variables', async () => {
  const { doc, shape } = swatchDoc()
  const editor = makeEditor(doc)
  const { doc: singleModeDoc } = swatchDoc()
  singleModeDoc.designSystem!.collections.SketchColors = { name: 'Colors', modes: ['Default'], defaultMode: 'Default' }
  singleModeDoc.designSystem!.activeModes.SketchColors = 'Default'
  for (const variable of Object.values(singleModeDoc.designSystem!.variables))
    variable.values = { Default: '#ff0000' }
  syncSketchSwatchTables(singleModeDoc)
  const local = makeEditor(singleModeDoc)
  const renderInspector = async (current = local) => {
    const items = [{
      id: PRIMARY,
      name: current.authoredDocument.designSystem!.variables[PRIMARY].name,
      color: '#ff0000',
    }]
    await act(async () => {
      root!.render(
        <PendingEditContext.Provider value={current}>
          <SketchAssetInspector
            items={items}
            doc={current.authoredDocument}
            editor={current}
            en={false}
            title="Colors"
            nameRef={createRef<HTMLInputElement>()}
            rename={() => true}
            describe={() => true}
            editable
            finish={() => {}}
          />
        </PendingEditContext.Provider>,
      )
    })
  }
  await renderInspector()
  const makeAdaptive = host!.querySelector<HTMLButtonElement>('[data-testid="sketch-make-adaptive-color"]')!
  expect(makeAdaptive).not.toBeNull()
  await act(async () => makeAdaptive.click())
  expect(local.authoredDocument.designSystem!.collections.SketchColors.modes).toEqual(['Light', 'Dark'])
  expect(local.authoredDocument.designSystem!.variables[PRIMARY].values).toEqual({ Light: '#ff0000', Dark: '#ff0000' })
  await renderInspector()
  expect(host!.querySelector('button[aria-label="浅色值"]')).not.toBeNull()
  expect(host!.querySelector('button[aria-label="深色值"]')).not.toBeNull()
  expect(makeSketchColorsAdaptive(editor, editor.authoredDocument)).toBe(true)
  expect(editor.authoredDocument.designSystem!.collections.SketchColors.modes).toEqual(['Light', 'Dark'])
  expect(shape.bindings?.['fills.0.color']).toBe(PRIMARY)
})

test('adaptive color swatches preserve translucent sRGB and Display P3 values', async () => {
  const { doc } = swatchDoc()
  doc.schemaVersion = 4
  doc.rasterProfile = 'figma'
  doc.colorManagement = { ...defaultColorSettings(), documentSpace: 'display-p3', compositingSpace: 'display-p3' }
  const system = doc.designSystem!
  system.collections.SketchColors = { name: 'Colors', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  system.activeModes.SketchColors = 'Light'
  system.variables[SECONDARY].values = { Light: '#00ff00', Dark: '#008800' }
  const light = 'color(srgb 1 0.2 0.4 / 0.5)'
  const dark = 'color(display-p3 1 0.2 0.1)'
  system.variables[PRIMARY] = {
    name: 'Brand/Primary', collection: 'SketchColors', kind: 'color', values: { Light: light, Dark: dark },
  }
  syncSketchSwatchTables(doc)
  const editor = makeEditor(doc)
  await act(async () => {
    root!.render(
      <PendingEditContext.Provider value={editor}>
        <SketchAssetInspector
          items={[{ id: PRIMARY, name: 'Brand/Primary', color: light }]}
          doc={editor.authoredDocument}
          editor={editor}
          en={false}
          title="Colors"
          nameRef={createRef<HTMLInputElement>()}
          rename={() => true}
          describe={() => true}
          editable
          finish={() => {}}
        />
      </PendingEditContext.Provider>,
    )
  })
  const lightSwatch = host!.querySelector<HTMLButtonElement>('button[aria-label="浅色值"]')!
  const darkSwatch = host!.querySelector<HTMLButtonElement>('button[aria-label="深色值"]')!
  expect(lightSwatch.dataset.color).toBe(light)
  expect(darkSwatch.dataset.color).toBe(dark)
  const lightStyle = lightSwatch.getAttribute('style') ?? ''
  const darkStyle = darkSwatch.getAttribute('style') ?? ''
  expect(`${lightStyle} ${darkStyle}`).not.toMatch(/#000000|rgba?\(0,\s*0,\s*0/)
  expect(lightStyle).toContain('color(srgb 1 0.2 0.4 / 0.5)')
  expect(darkStyle).toContain('color(display-p3 1 0.2 0.1)')
  expect(lightSwatch.closest('.asset-adaptive-mode')?.querySelector<HTMLInputElement>('input')?.value).toBe(light)
  expect(darkSwatch.closest('.asset-adaptive-mode')?.querySelector<HTMLInputElement>('input')?.value).toBe(dark)
})

test('bound color picker keeps fill-type toolbar, switches variables, and protects library variables', async () => {
  const { doc, shape } = swatchDoc()
  doc.designSystem!.collections['lib/SketchColors'] = { name: 'Library', modes: ['Default'], defaultMode: 'Default' }
  doc.designSystem!.activeModes['lib/SketchColors'] = 'Default'
  doc.designSystem!.variables['lib/foreign'] = {
    name: 'Library/Accent', collection: 'lib/SketchColors', kind: 'color',
    values: { Default: '#0000ff' },
  }
  const editor = makeEditor(doc)
  editor.select([shape.id])
  let current = editor.authoredDocument
  const selectVariable = (variableId: string) => {
    editor.select([shape.id])
    current = editor.authoredDocument
  }
  function Harness() {
    const state = useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
    const nodeState = state.doc.nodes[shape.id]
    return <PendingEditContext.Provider value={editor}>
      <SolidFillColorInput
        target={{ kind: 'solid-fill', nodeId: shape.id, fillId: nodeState.fills[0].id, fillIndex: 0 }}
        value={nodeState.fills[0].color}
        label="颜色"
        kind="solid"
        onKind={() => {}}
      />
    </PendingEditContext.Provider>
  }
  await act(async () => {
    root!.render(<Harness />)
  })
  const trigger = () => host!.querySelector<HTMLButtonElement>('.color-swatch-trigger')!
  await act(async () => trigger().click())
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
  expect(dialog.querySelector('.property-color-kinds')).not.toBeNull()
  const varsTab = [...dialog.querySelectorAll<HTMLButtonElement>('.property-color-tabs [role="tab"]')]
    .find(tab => tab.textContent === '颜色变量')!
  expect(varsTab).toBeTruthy()
  await act(async () => varsTab.click())
  const option = [...document.querySelectorAll<HTMLButtonElement>('[role="option"][data-variable-id]')]
    .find(button => button.dataset.variableId === SECONDARY)!
  expect(option).toBeTruthy()
  await act(async () => option.click())
  expect(editor.authoredDocument.nodes[shape.id].bindings?.['fills.0.color']).toBe(SECONDARY)
  expect(current).toBeTruthy()
  selectVariable(SECONDARY)

  // Library variable update/rename must be guarded and disabled.
  editor.change('bind foreign', draft => {
    draft.nodes[shape.id].bindings = { 'fills.0.color': 'lib/foreign' }
  })
  await act(async () => {
    document.body.click()
  })
  await act(async () => trigger().click())
  const libraryDialog = document.querySelector<HTMLElement>('[role="dialog"]')!
  const update = [...libraryDialog.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '更新变量')!
  const rename = [...libraryDialog.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '重命名')!
  expect(update.disabled).toBe(true)
  expect(rename.disabled).toBe(true)
  expect(editor.authoredDocument.designSystem!.variables['lib/foreign'].values.Default).toBe('#0000ff')
  expect(editor.authoredDocument.designSystem!.variables['lib/foreign'].name).toBe('Library/Accent')
})

test('Sketch picker Color variables + creates a native color variable instead of a paint style', async () => {
  const doc = blank('Plus variable')
  doc.schemaVersion = 4
  const shape = node('rectangle', 0, 0, 50, 50)
  shape.fills = [paint('#112233')]
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const editor = makeEditor(doc)
  editor.select([shape.id])
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  function Harness() {
    const state = useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
    const n = state.doc.nodes[shape.id]
    return <PendingEditContext.Provider value={editor}>
      <SolidFillColorInput
        target={{ kind: 'solid-fill', nodeId: shape.id, fillId: n.fills[0].id, fillIndex: 0 }}
        value={n.fills[0].color}
        label="Fill"
        kind="solid"
      />
    </PendingEditContext.Provider>
  }
  await act(async () => {
    root!.render(<Harness />)
  })
  await act(async () => host!.querySelector<HTMLButtonElement>('.color-swatch-trigger')!.click())
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
  const variablesTab = [...dialog.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(button => button.textContent === 'Color variables')
  expect(variablesTab).toBeDefined()
  await act(async () => variablesTab!.click())
  expect(variablesTab!.getAttribute('aria-selected')).toBe('true')
  const add = dialog.querySelector<HTMLButtonElement>('button[aria-label="New local color variable"]')!
  expect(add).not.toBeNull()
  await act(async () => add.click())
  const input = dialog.querySelector<HTMLInputElement>('form input')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Brand/Accent')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => {
    dialog.querySelector<HTMLFormElement>('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })
  const variables = Object.values(editor.authoredDocument.designSystem?.variables ?? {})
  expect(variables.some(variable => variable.name === 'Brand/Accent' && variable.collection === 'SketchColors')).toBe(true)
  expect(editor.authoredDocument.designSystem?.styles ?? {}).toEqual({})
  const id = Object.keys(editor.authoredDocument.designSystem!.variables).find(key => editor.authoredDocument.designSystem!.variables[key].name === 'Brand/Accent')!
  expect(editor.authoredDocument.nodes[shape.id].bindings?.['fills.0.color']).toBe(id)
  const objects = (editor.authoredDocument.designSystem!.sketchContainers!.sharedSwatches as { objects: { do_objectID: string }[] }).objects
  expect(objects.some(entry => entry.do_objectID.toUpperCase() === (editor.authoredDocument.designSystem!.sketchContainers!.sketchSwatchVariables as Record<string, string>)[id].toUpperCase())).toBe(true)
})
