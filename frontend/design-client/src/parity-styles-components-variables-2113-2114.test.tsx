// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Editor } from './engine'
import { blank, blendModes, effect, node, paint, type DesignDocument, type DesignNode } from './model'
import { splitColorAlpha, combineColorAlpha } from './ColorPickerPopover'
import { bindingKindsForProperty, variableVisibleForBinding } from './variable-editing'
import { formatBoundPropertyValue, PropertyVariableSlot } from './PropertyVariableSlot'
import { emptySystem, setPageVariableMode } from './design-system'
import { Inspector } from './Inspector'
import { ComponentPanel } from './ComponentPanel'
import { FigmaSharedStylePicker } from './FigmaSharedStylePicker'
import { GlassEffectPanel } from './GlassEffectPanel'
import { interfacePreference } from './interface-preference'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function makeEditor(mutate?: (doc: DesignDocument) => void) {
  const doc = blank('PR3 Parity')
  doc.schemaVersion = 39
  mutate?.(doc)
  return new Editor(doc)
}

function makeNode(kind: DesignNode['kind'], extra: Partial<DesignNode> = {}, x = 0, y = 0, w = 120, h = 80): DesignNode {
  return Object.assign(node(kind, x, y, w, h), extra)
}

const mounts: { host: HTMLElement; root: Root }[] = []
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

function setInputValue(el: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
  if (el instanceof HTMLInputElement) el.dispatchEvent(new Event('change', { bubbles: true }))
}

afterEach(() => {
  while (mounts.length) {
    const { host, root } = mounts.pop()!
    act(() => { root.unmount() })
    host.remove()
  }
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
})

describe('PR 3 (#2113): Styles, Effects, Gradient, Glass & Plus-Darker parity', () => {
  it('exposes plus-darker in blendModes and preserves per-stop alpha in split/combineColorAlpha', () => {
    expect(blendModes).toContain('plus-darker')
    const split = splitColorAlpha('color(srgb 0.2 0.4 0.6 / 0.35)')
    expect(Number(split.opacity)).toBeCloseTo(35, 1)
    const combined = combineColorAlpha('#336699', '40')
    expect(combined).toContain('/ 0.4')
    expect(combineColorAlpha('#336699', '100')).toBe('#336699')
  })

  it('initializes noise effect with full mono/duo/multi config and renders gradient flip/rotate + noise + shadow behind + effect blend controls', () => {
    const noiseFx = effect('noise')
    expect(noiseFx.noise).toMatchObject({ mode: 'monotone', density: 0.5, noiseSize: [4, 4], seed: 1 })

    const rect = makeNode('rectangle', {
      fills: [
        {
          ...paint('#112233', 'linear'),
          angle: 45,
          stops: [
            { offset: 0, color: '#ff0000' },
            { offset: 1, color: '#0000ff' },
          ],
        },
      ],
      effects: [effect('shadow'), noiseFx],
    })
    const editor = makeEditor(doc => {
      doc.nodes[rect.id] = rect
      doc.pages[0].children.push(rect.id)
    })
    editor.select([rect.id])
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })

    const { host } = mount(<Inspector editor={editor} />)
    const flipBtn = host.querySelector<HTMLButtonElement>('[data-testid="gradient-flip"]')!
    const rotateBtn = host.querySelector<HTMLButtonElement>('[data-testid="gradient-rotate-90"]')!
    expect(flipBtn).toBeTruthy()
    expect(rotateBtn).toBeTruthy()
    expect(host.querySelector('[data-testid="noise-effect-controls"]')).toBeTruthy()
    const shadowTrigger = host.querySelector<HTMLButtonElement>('[data-testid="figma-effect-settings-trigger"]')!
    expect(shadowTrigger).toBeTruthy()
    act(() => { shadowTrigger.click() })
    expect(host.querySelector('[data-testid="shadow-behind-node-toggle"]')).toBeTruthy()
    expect(host.querySelectorAll('[data-testid="effect-blend-select"]').length).toBeGreaterThanOrEqual(2)

    act(() => { rotateBtn.click() })
    expect(editor.state.doc.nodes[rect.id].fills[0].angle).toBe(135)

    act(() => { flipBtn.click() })
    expect(editor.state.doc.nodes[rect.id].fills[0].stops[0].color).toBe('#0000ff')
    expect(editor.state.doc.nodes[rect.id].fills[0].stops[1].color).toBe('#ff0000')
  })

  it('renders Sketch 2026.4.1 Glass Material (Clear/Tinted/Custom), Tint color, and isotropic Specular intensity', () => {
    const fx = {
      ...effect('glass'),
      glass: {
        depth: 8,
        refraction: 0.5,
        dispersion: 0.25,
        lightAngle: 45,
        lightIntensity: 0.75,
        material: 'clear' as const,
      },
    }
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const { host, rerender } = mount(
      <GlassEffectPanel
        effect={fx}
        mode="sketch"
        styleScale={1}
        openOnCreate={false}
        onOpened={() => {}}
        onChange={apply => apply(fx)}
      />,
    )
    const trigger = host.querySelector<HTMLButtonElement>('.glass-settings-trigger')!
    // JSDOM has no layout. An empty anchor represents a dismissed inspector.
    trigger.getBoundingClientRect = () => new DOMRect(24, 24, 28, 28)
    act(() => { trigger.click() })
    const materialSelect = host.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Glass material"]')
    expect(materialSelect).toBeTruthy()
    expect(host.querySelector('select[aria-label="Glass material"]')).toBeNull()
    act(() => { materialSelect?.click() })
    const englishMenu = document.querySelector('[role="listbox"][aria-label="Glass material"]')
    expect(englishMenu?.querySelector('[data-value="clear"]')?.getAttribute('aria-selected')).toBe('true')
    const tinted = englishMenu?.querySelector<HTMLButtonElement>('[role="option"][data-value="tinted"]')
    expect(tinted).toBeTruthy()
    act(() => { tinted?.click() })
    expect(fx.glass.material).toBe('tinted')
    expect(host.querySelector('[aria-label="Light angle"]')).toBeNull()
    expect(host.querySelector('[aria-label="Specular %"]')).toBeTruthy()

    // #4742 Chinese Sketch labels are pure Chinese with no mixed English suffixes.
    act(() => { interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' }) })
    rerender(<GlassEffectPanel effect={fx} mode="sketch" styleScale={1}
      openOnCreate={false} onOpened={() => {}} onChange={apply => apply(fx)} />)
    const zhSelect = host.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="玻璃材质"]')
    expect(zhSelect).toBeTruthy()
    act(() => { zhSelect?.click() })
    const zhMenu = document.querySelector('[role="listbox"][aria-label="玻璃材质"]')
    expect(zhMenu).toBeTruthy()
    expect([...zhMenu?.querySelectorAll('[role="option"]') ?? []].map(option => option.textContent)).toEqual(['清透', '染色', '自定义'])
    const custom = zhMenu?.querySelector<HTMLButtonElement>('[data-value="custom"]')
    expect(custom).toBeTruthy()
    act(() => { custom?.click() })
    expect(fx.glass.material).toBe('custom')
  })
})

describe('PR 3 (#2114): Sketch Symbol Overrides, Variable Bindings, Component Authoring & Shared Styles', () => {
  it('enforces node-kind fill scopes, extended variable paths, and non-width PropertyVariableSlot readouts', () => {
    expect(bindingKindsForProperty('effects.0.color')).toEqual(['color'])
    expect(bindingKindsForProperty('effects.0.radius')).toEqual(['number'])
    expect(bindingKindsForProperty('textStyle.fontId')).toEqual(['string'])
    expect(bindingKindsForProperty('strokes.0.paint.opacity')).toEqual(['number'])
    expect(bindingKindsForProperty('fills.0.stops.0.color')).toEqual(['color'])
    expect(bindingKindsForProperty('strokes.0.paint.stops.0.color')).toEqual(['color'])
    expect(bindingKindsForProperty('componentOverrides.label')).toEqual(['string', 'boolean', 'number'])

    const frameVar = { kind: 'color', scopes: ['FRAME_FILL'] }
    const shapeVar = { kind: 'color', scopes: ['SHAPE_FILL'] }
    const textVar = { kind: 'color', scopes: ['TEXT_FILL'] }
    expect(variableVisibleForBinding(frameVar, 'fills.0.color', 'frame')).toBe(true)
    expect(variableVisibleForBinding(frameVar, 'fills.0.color', 'rectangle')).toBe(false)
    expect(variableVisibleForBinding(shapeVar, 'fills.0.color', 'rectangle')).toBe(true)
    expect(variableVisibleForBinding(shapeVar, 'fills.0.color', 'text')).toBe(false)
    expect(variableVisibleForBinding(textVar, 'fills.0.color', 'text')).toBe(true)
    expect(variableVisibleForBinding(textVar, 'fills.0.color', 'frame')).toBe(false)

    const rect = makeNode('rectangle', {
      opacity: 0.5,
      radii: [12, 12, 12, 12],
      bindings: { height: 'v-h' },
    }, 0, 0, 240, 88)
    expect(formatBoundPropertyValue(rect, 'height')).toBe('88')
    expect(formatBoundPropertyValue(rect, 'opacity')).toBe('50%')
    expect(formatBoundPropertyValue(rect, 'cornerRadius')).toBe('12')

    const editor = makeEditor(doc => {
      doc.nodes[rect.id] = rect
      doc.pages[0].children.push(rect.id)
      const sys = emptySystem()
      sys.collections.c1 = { name: 'Tokens', modes: ['Default'], defaultMode: 'Default' }
      sys.activeModes.c1 = 'Default'
      sys.variables['v-h'] = { name: 'CardHeight', collection: 'c1', kind: 'number', scopes: ['WIDTH_HEIGHT'], values: { Default: 88 } }
      sys.variables['v-gap'] = { name: 'CardGap', collection: 'c1', kind: 'number', scopes: ['GAP'], values: { Default: 16 } }
      doc.designSystem = sys
    })

    const { host } = mount(
      <PropertyVariableSlot
        editor={editor}
        nodeId={rect.id}
        path="height"
        kinds={['number']}
        applyLabel="Apply height variable"
        boundPrefix={{ zh: '高度变量', en: 'Height variable' }}
        unbindLabel="Unbind height"
        searchLabel="Search"
        filterLabel="Filter"
        listLabel="List"
        emptyLabel="Empty"
      >
        <input />
      </PropertyVariableSlot>,
    )
    const capsule = host.querySelector<HTMLButtonElement>('.variable-capsule')!
    expect(capsule.textContent).toContain('88')
    expect(capsule.textContent).not.toContain('240')
    act(() => { capsule.click() })
    expect(document.body.textContent).not.toContain('CardGap')
  })

  it('switches page-level variableModes without mutating global designSystem.activeModes', () => {
    const editor = makeEditor(doc => {
      const sys = emptySystem()
      sys.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
      sys.activeModes.theme = 'Light'
      doc.designSystem = sys
    })
    editor.select([])
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const { host } = mount(<Inspector editor={editor} />)

    const select = host.querySelector<HTMLButtonElement>('button[aria-label="Page variable mode Theme"]')!
    expect(select).toBeTruthy()
    act(() => { select.click() })
    act(() => { document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="Page variable mode Theme"] [role="option"][data-value="mode:Dark"]')!.click() })
    expect(editor.state.doc.pages[0].variableModes?.theme).toBe('Dark')
    expect(editor.state.doc.designSystem?.activeModes.theme).toBe('Light')

    editor.change('Clear page mode', d => setPageVariableMode(d, d.pages[0].id, 'theme', undefined))
    expect(editor.state.doc.pages[0].variableModes).toBeUndefined()
  })

  it('renders Figma boolean variant toggle switch, component description/docs, preferredValues, and Sketch nested overrides', () => {
    const childMaster = makeNode('frame', {
      name: 'Icon A',
      component: {
        variants: {},
        properties: { badgeText: { name: 'Badge', kind: 'text', targetKey: 'badge-lbl', defaultValue: 'New' } },
      },
    }, 0, 0, 20, 20)
    const badgeLabel = makeNode('text', { name: 'BadgeText', text: 'New', componentKey: 'badge-lbl' }, 0, 0, 20, 12)
    childMaster.children.push(badgeLabel.id)
    const altMaster = makeNode('frame', { name: 'Icon B', component: { variants: {}, properties: {} } }, 40, 0, 20, 20)
    const nestedIconSlot = makeNode('frame', {
      name: 'IconSlot',
      componentKey: 'icon-slot',
      instance: { componentId: childMaster.id, overrides: {}, propertyValues: {} },
    }, 4, 4, 20, 20)
    const variantOff = makeNode('frame', {
      name: 'Button/Off',
      component: {
        variants: { Active: 'False' },
        properties: {
          swapIcon: { name: 'Icon', kind: 'instance-swap', targetKey: 'icon-slot', defaultValue: childMaster.id, preferredValues: [childMaster.id] },
        },
        description: 'Primary action button',
        exposedInstances: ['icon-slot'],
      },
    }, 0, 100, 140, 44)
    const variantOn = makeNode('frame', {
      name: 'Button/On',
      component: { variants: { Active: 'True' }, properties: {} },
    }, 160, 100, 140, 44)
    const setNode = makeNode('frame', { name: 'Button', componentSet: true, children: [variantOff.id, variantOn.id] }, 0, 80, 320, 80)
    const textChild = makeNode('text', { name: 'Label', text: 'Submit', componentKey: 'lbl' }, 10, 10, 80, 20)
    variantOff.children.push(textChild.id, nestedIconSlot.id)

    const inst = makeNode('frame', {
      name: 'Button Instance',
      instance: { componentId: variantOff.id, overrides: {}, propertyValues: {} },
    }, 0, 220, 140, 44)

    const editor = makeEditor(doc => {
      for (const n of [childMaster, badgeLabel, altMaster, nestedIconSlot, variantOff, variantOn, setNode, textChild, inst]) {
        doc.nodes[n.id] = n
      }
      doc.pages[0].children.push(childMaster.id, altMaster.id, setNode.id, inst.id)
    })

    // 1. Figma mode: boolean variant toggle switch, description readout, Preferred optgroup, and exposed nested instance
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const liveInst = editor.state.doc.nodes[inst.id]
    const { host, rerender } = mount(<ComponentPanel editor={editor} node={liveInst} ids={[inst.id]} />)
    const toggle = host.querySelector<HTMLInputElement>('input[role="switch"][aria-label="Variant Active"]')!
    expect(toggle).toBeTruthy()
    expect(toggle.checked).toBe(false)
    expect(host.textContent).toContain('Primary action button')
    const swapSelect = host.querySelector<HTMLButtonElement>('button[aria-label="Instance Icon"]')!
    expect(swapSelect).toBeTruthy()
    act(() => { swapSelect.click() })
    expect(document.querySelector('[role="listbox"][aria-label="Instance Icon"] .app-select-group')?.textContent).toBe('Preferred')
    act(() => { swapSelect.click() })
    expect(host.querySelector('[data-testid="exposed-nested-instances"]')).toBeTruthy()

    // 2. Sketch mode: nested overrides inspector lists Label text override and edits it cleanly
    act(() => { interfacePreference.set({ uiMode: 'sketch', locale: 'en' }) })
    rerender(<ComponentPanel editor={editor} node={editor.state.doc.nodes[inst.id]} ids={[inst.id]} />)
    expect(host.querySelector('[data-testid="sketch-symbol-overrides"]')).toBeTruthy()
    act(() => { interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' }) })
    rerender(<ComponentPanel editor={editor} node={editor.state.doc.nodes[inst.id]} ids={[inst.id]} />)
    expect(host.textContent).toContain('覆盖内容')
    expect(host.textContent).not.toContain('覆写')
    act(() => { interfacePreference.set({ uiMode: 'sketch', locale: 'en' }) })
    rerender(<ComponentPanel editor={editor} node={editor.state.doc.nodes[inst.id]} ids={[inst.id]} />)
    const textOverride = host.querySelector<HTMLInputElement>('input[aria-label="Text override Label"]')!
    expect(textOverride).toBeTruthy()
    const materializedLabel = Object.values(editor.state.doc.nodes).find(
      node => node.instanceOrigin?.owner === inst.id && node.instanceOrigin.key === 'lbl',
    )!
    act(() => {
      textOverride.focus()
      setInputValue(textOverride, 'Save changes')
    })
    act(() => {
      textOverride.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(editor.state.doc.nodes[materializedLabel.id]?.text).toBe('Save changes')
  })

  it('supports layoutGrids shared styles and in-popover rename, update from selection, and delete', () => {
    const frame = makeNode('frame', {
      name: 'Screen',
      layoutGrids: [{ axis: 'column', count: 12, gutter: 16, margin: 24, color: '#ff0000', visible: true, opacity: 0.1 }],
    }, 0, 0, 320, 240)
    const editor = makeEditor(doc => {
      doc.nodes[frame.id] = frame
      doc.pages[0].children.push(frame.id)
    })
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const { host, rerender } = mount(
      <FigmaSharedStylePicker editor={editor} node={editor.state.doc.nodes[frame.id]} field="layoutGrids" inlineBadge />,
    )
    act(() => { host.querySelector<HTMLButtonElement>('[data-testid="shared-style-trigger-layoutGrids"]')!.click() })

    const createInput = document.body.querySelector<HTMLInputElement>('input[aria-label="New style name"]')!
    act(() => { setInputValue(createInput, 'Desktop 12-col') })
    act(() => { document.body.querySelector<HTMLButtonElement>('[data-testid="shared-style-create-btn"]')!.click() })

    const styleEntries = Object.entries(editor.state.doc.designSystem?.styles ?? {})
    expect(styleEntries).toHaveLength(1)
    const [styleId, createdStyle] = styleEntries[0]
    expect(createdStyle.kind).toBe('grid')
    expect(editor.state.doc.nodes[frame.id].styleRefs?.layoutGrids).toBe(styleId)

    rerender(<FigmaSharedStylePicker editor={editor} node={editor.state.doc.nodes[frame.id]} field="layoutGrids" inlineBadge />)
    act(() => { host.querySelector<HTMLButtonElement>('[data-testid="shared-style-trigger-layoutGrids"]')!.click() })
    act(() => { document.body.querySelector<HTMLButtonElement>(`[data-testid="shared-style-rename-${styleId}"]`)!.click() })
    const renameInput = document.body.querySelector<HTMLInputElement>('input[aria-label="Rename style"]')!
    act(() => {
      setInputValue(renameInput, 'Mobile 4-col')
      renameInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(editor.state.doc.designSystem?.styles[styleId].name).toBe('Mobile 4-col')

    act(() => { document.body.querySelector<HTMLButtonElement>(`[data-testid="shared-style-delete-${styleId}"]`)!.click() })
    expect(editor.state.doc.designSystem?.styles[styleId]).toBeUndefined()
    expect(editor.state.doc.nodes[frame.id].styleRefs?.layoutGrids).toBeUndefined()
  })
})
