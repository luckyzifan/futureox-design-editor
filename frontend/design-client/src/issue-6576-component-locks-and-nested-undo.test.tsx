// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { blank, node } from './model'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { PendingEditContext } from './pending-edit-context'
import { ComponentPanel } from './ComponentPanel'
import { AssetsPanel } from './AssetsPanel'
import { Inspector } from './Inspector'
import { SketchSmartLayoutEditor, applySketchSmartLayoutDirection } from './SketchSmartLayoutEditor'
import { bindLayerToComponentProperty } from './components'
import { declareSlot } from './component-slots'

let host: HTMLDivElement
let root: Root
const editors: Editor[] = []

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) await act(async () => root.unmount())
  host.remove()
  for (const editor of editors.splice(0)) editor.dispose()
  localStorage.clear()
  interfacePreference.reset()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

function makeEditor(doc = blank('Test 6576')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

async function render(element: React.ReactNode) {
  await act(async () => { root.render(element) })
  await act(async () => { await Promise.resolve() })
}

describe('#6576 Component lock guards, slot ancestor-lock filtering/i18n, and Sketch nested symbol atomic undo', () => {
  test('Figma ComponentPanel and engine block addVariant, expose nested instances, and property binding on locked master/set', async () => {
    const doc = blank('Locked component edits')
    const iconMaster = node('frame', 0, 0, 24, 24)
    iconMaster.name = 'IconMaster'
    iconMaster.component = { variants: {}, properties: {} }

    const compA = node('frame', 60, 0, 140, 60)
    compA.name = 'CompA'
    compA.locked = true
    compA.component = {
      variants: {},
      properties: {
        titleProp: { name: 'TitleProp', kind: 'text', targetKey: '', unbound: true, defaultValue: 'Hello' },
      },
    }
    const labelA = node('text', 8, 8, 80, 20)
    labelA.name = 'LabelA'
    labelA.componentKey = 'k_label_a'
    const nestedInMaster = node('frame', 100, 8, 24, 24)
    nestedInMaster.name = 'NestedIcon'
    nestedInMaster.componentKey = 'k_nested_icon'
    nestedInMaster.instance = { componentId: iconMaster.id, overrides: {}, propertyValues: {} }
    compA.children = [labelA.id, nestedInMaster.id]

    const btnSet = node('section', 0, 100, 200, 100)
    btnSet.name = 'BtnSet'
    btnSet.componentSet = true
    btnSet.locked = true
    const variant1 = node('frame', 16, 16, 120, 48)
    variant1.name = 'State=Default'
    variant1.component = { variants: { State: 'Default' }, properties: {} }
    const nestedInSet = node('frame', 8, 8, 24, 24)
    nestedInSet.name = 'NestedIconSet'
    nestedInSet.componentKey = 'k_nested_set'
    nestedInSet.instance = { componentId: iconMaster.id, overrides: {}, propertyValues: {} }
    variant1.children = [nestedInSet.id]
    btnSet.children = [variant1.id]

    for (const n of [iconMaster, compA, labelA, nestedInMaster, btnSet, variant1, nestedInSet]) doc.nodes[n.id] = n
    doc.pages[0].children = [iconMaster.id, compA.id, btnSet.id]

    const editor = makeEditor(doc)

    // 1. Locked master component: "Add variant" & master "Expose nested instances" disabled; engine.addVariant blocked.
    editor.select([compA.id])
    await render(
      <PendingEditContext.Provider value={editor}>
        <ComponentPanel editor={editor} node={editor.state.doc.nodes[compA.id]} ids={[compA.id]} />
      </PendingEditContext.Provider>,
    )
    const addVariantBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('添加变体'))
    expect(addVariantBtn?.disabled).toBe(true)
    const masterExpose = host.querySelector<HTMLInputElement>('[data-testid="exposed-instances-editor"] input[type="checkbox"]')
    expect(masterExpose?.disabled).toBe(true)
    expect(editor.addVariant(compA.id)).toBe('')
    expect(editor.state.doc.pages[0].children).toContain(compA.id)
    expect(Object.values(editor.state.doc.nodes).some(n => n.componentSet && n.children.includes(compA.id))).toBe(false)

    // 2. Locked component set: "Expose nested instances" checkbox disabled and guarded.
    editor.select([btnSet.id])
    await render(
      <PendingEditContext.Provider value={editor}>
        <ComponentPanel editor={editor} node={editor.state.doc.nodes[btnSet.id]} ids={[btnSet.id]} />
      </PendingEditContext.Provider>,
    )
    const setExpose = host.querySelector<HTMLInputElement>('[data-testid="exposed-instances-editor"] input[type="checkbox"]')
    expect(setExpose?.disabled).toBe(true)
    expect(editor.state.doc.nodes[variant1.id].component?.exposedInstances).toBeUndefined()

    // 3. Child inside locked master: bind-existing-component-property disabled AND model helper refuses.
    editor.select([labelA.id])
    await render(
      <PendingEditContext.Provider value={editor}>
        <ComponentPanel editor={editor} node={editor.state.doc.nodes[labelA.id]} ids={[labelA.id]} />
      </PendingEditContext.Provider>,
    )
    const bindTrigger = host.querySelector<HTMLButtonElement>('[data-testid="bind-existing-component-property"]')
    expect(bindTrigger?.disabled).toBe(true)
    expect(bindLayerToComponentProperty(editor.state.doc, labelA.id, 'titleProp')).toBe(false)
    expect(editor.state.doc.nodes[compA.id].component?.properties.titleProp.targetKey).toBe('')
  })

  test('Instance slot candidate dropdown omits ancestor-locked layers and localizes lock refusal error', async () => {
    const doc = blank('Slot ancestor lock')
    doc.schemaVersion = 15
    const master = node('frame', 0, 0, 120, 80)
    master.name = 'SlotCard'
    master.component = { variants: {}, properties: {} }
    const slotHost = node('frame', 8, 8, 100, 60)
    slotHost.componentKey = 'body'
    master.children = [slotHost.id]

    const inst = node('frame', 160, 0, 120, 80)
    inst.name = 'SlotCardInst'
    inst.instance = { componentId: master.id, overrides: {}, propertyValues: {} }

    const lockedOuter = node('frame', 0, 120, 120, 80)
    lockedOuter.name = 'LockedOuter'
    lockedOuter.locked = true
    const lockedBoxChild = node('frame', 8, 8, 60, 40)
    lockedBoxChild.name = 'LockedBoxChild'
    lockedOuter.children = [lockedBoxChild.id]

    const freeBox = node('frame', 160, 120, 60, 40)
    freeBox.name = 'FreeBox'

    for (const n of [master, slotHost, inst, lockedOuter, lockedBoxChild, freeBox]) doc.nodes[n.id] = n
    doc.pages[0].children = [master.id, inst.id, lockedOuter.id, freeBox.id]
    declareSlot(doc, slotHost.id, 'Body', 'body')

    const editor = makeEditor(doc)
    editor.select([inst.id])
    await render(
      <PendingEditContext.Provider value={editor}>
        <ComponentPanel editor={editor} node={editor.state.doc.nodes[inst.id]} ids={[inst.id]} />
      </PendingEditContext.Provider>,
    )
    const slotTrigger = host.querySelector<HTMLButtonElement>('button[aria-label="向插槽 Body 添加内容"]')
    expect(slotTrigger).not.toBeNull()
    await act(async () => { slotTrigger?.click() })
    const optionTexts = [...document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')].map(el => el.textContent)
    expect(optionTexts).toContain('FreeBox')
    expect(optionTexts).not.toContain('LockedBoxChild')

    // Backend refusal is localized in zh-CN and English in en.
    await act(async () => {
      interfacePreference.set({ locale: 'zh-CN' })
      editor.assignComponentSlot(inst.id, 'body', [lockedBoxChild.id])
    })
    expect(editor.state.message).toBe('插槽内容或其父级已锁定')

    await act(async () => {
      interfacePreference.set({ locale: 'en' })
      editor.assignComponentSlot(inst.id, 'body', [lockedBoxChild.id])
    })
    expect(editor.state.message).toBe('Slot content or ancestor is locked')
  })

  test('AssetsPanel, boolean inspector, and SketchSmartLayoutEditor respect ancestor locks', async () => {
    const doc = blank('Ancestor lock panels')
    doc.schemaVersion = 4
    const lockedOuter = node('frame', 0, 0, 300, 300)
    lockedOuter.name = 'LockedOuter'
    lockedOuter.locked = true

    const compInsideLocked = node('frame', 10, 10, 80, 40)
    compInsideLocked.name = 'CompInsideLocked'
    compInsideLocked.component = { variants: {}, properties: {} }

    const boolInLocked = node('vector', 10, 80, 80, 80)
    boolInLocked.name = 'BoolInLocked'
    boolInLocked.booleanOperation = 'union'
    const opA = node('rectangle', 0, 0, 40, 40)
    const opB = node('rectangle', 20, 20, 40, 40)
    boolInLocked.children = [opA.id, opB.id]

    const smartFrame = node('frame', 120, 10, 100, 60)
    smartFrame.name = 'SmartChild'

    lockedOuter.children = [compInsideLocked.id, boolInLocked.id, smartFrame.id]
    for (const n of [lockedOuter, compInsideLocked, boolInLocked, opA, opB, smartFrame]) doc.nodes[n.id] = n
    doc.pages[0].children = [lockedOuter.id]
    applySketchSmartLayoutDirection(doc, smartFrame, 'ltr', { minSize: 40, maxSize: 200 })

    const editor = makeEditor(doc)

    // 1. AssetsPanel context menu disables Rename / Duplicate / Delete for ancestor-locked master.
    await render(
      <PendingEditContext.Provider value={editor}>
        <AssetsPanel editor={editor} />
      </PendingEditContext.Provider>,
    )
    const assetCard = host.querySelector<HTMLButtonElement>('button.component-asset[aria-label="CompInsideLocked"]')
    expect(assetCard).not.toBeNull()
    await act(async () => {
      assetCard?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }))
    })
    for (const cmd of ['rename-component', 'duplicate-component', 'delete-component']) {
      const item = document.querySelector<HTMLButtonElement>(`[data-menu-command="${cmd}"]`)
      expect(item?.disabled).toBe(true)
    }

    // 2. Boolean inspector disables all 4 boolean ops, ungroup, and flatten under locked ancestor.
    editor.select([boolInLocked.id])
    await render(
      <PendingEditContext.Provider value={editor}>
        <Inspector editor={editor} />
      </PendingEditContext.Provider>,
    )
    const boolButtons = [...host.querySelectorAll<HTMLButtonElement>('[data-boolean-op]')]
    expect(boolButtons).toHaveLength(4)
    expect(boolButtons.every(btn => btn.disabled)).toBe(true)
    expect(host.querySelector<HTMLButtonElement>('[data-testid="boolean-flatten"]')?.disabled).toBe(true)
    const ungroupBtn = [...host.querySelectorAll<HTMLButtonElement>('.boolean-actions-row button')]
      .find(btn => btn.getAttribute('data-testid') !== 'boolean-flatten')
    expect(ungroupBtn?.disabled).toBe(true)

    // 3. SketchSmartLayoutEditor disables MenuSelect and limit inputs under locked ancestor.
    interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
    await render(
      <PendingEditContext.Provider value={editor}>
        <SketchSmartLayoutEditor
          editor={editor}
          doc={editor.state.doc}
          node={editor.state.doc.nodes[smartFrame.id]}
          ids={[smartFrame.id]}
        />
      </PendingEditContext.Provider>,
    )
    const smartTrigger = host.querySelector<HTMLButtonElement>('[data-testid="sketch-smart-layout-editor"] .menu-select-trigger')
    expect(smartTrigger?.disabled).toBe(true)
    expect(host.querySelector<HTMLInputElement>('[data-testid="sketch-smart-layout-min-size"]')?.disabled).toBe(true)
    expect(host.querySelector<HTMLInputElement>('[data-testid="sketch-smart-layout-max-size"]')?.disabled).toBe(true)
  })

  test('Sketch swapping a hidden nested symbol to another symbol commits in one undo step', async () => {
    interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
    const doc = blank('Sketch hidden nested symbol undo')
    const iconA = node('frame', 0, 0, 24, 24)
    iconA.name = 'IconA'
    iconA.component = { variants: {}, properties: {} }
    const iconB = node('frame', 40, 0, 24, 24)
    iconB.name = 'IconB'
    iconB.component = { variants: {}, properties: {} }

    const cardMaster = node('frame', 0, 60, 120, 48)
    cardMaster.name = 'CardMaster'
    cardMaster.component = { variants: {}, properties: {} }
    const iconSlot = node('frame', 8, 12, 24, 24)
    iconSlot.name = 'IconSlot'
    iconSlot.componentKey = 'icon_slot'
    iconSlot.instance = { componentId: iconA.id, overrides: {}, propertyValues: {} }
    cardMaster.children = [iconSlot.id]

    for (const n of [iconA, iconB, cardMaster, iconSlot]) doc.nodes[n.id] = n
    doc.pages[0].children = [iconA.id, iconB.id, cardMaster.id]

    const editor = makeEditor(doc)
    const cardInstId = editor.insertComponent(cardMaster.id, { x: 160, y: 60 })
    expect(cardInstId).toBeTruthy()
    editor.select([cardInstId])

    const findNestedChild = () =>
      Object.values(editor.state.doc.nodes).find(
        n => n.instanceOrigin?.owner === cardInstId && n.instanceOrigin.key === 'icon_slot',
      )

    await render(
      <PendingEditContext.Provider value={editor}>
        <ComponentPanel editor={editor} node={editor.state.doc.nodes[cardInstId]} ids={[cardInstId]} />
      </PendingEditContext.Provider>,
    )

    // Step 1: Switch nested symbol from IconA to None (Hidden).
    const openAndSelect = async (optionText: string) => {
      const trigger = host.querySelector<HTMLButtonElement>('.sketch-override-symbol-row button[role="combobox"]')
      expect(trigger).not.toBeNull()
      await act(async () => { trigger?.click() })
      const opt = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')]
        .find(el => el.textContent?.includes(optionText))
      expect(opt).toBeTruthy()
      await act(async () => { opt?.click() })
      await render(
        <PendingEditContext.Provider value={editor}>
          <ComponentPanel editor={editor} node={editor.state.doc.nodes[cardInstId]} ids={[cardInstId]} />
        </PendingEditContext.Provider>,
      )
    }

    await openAndSelect('None (Hidden)')
    expect(findNestedChild()?.visible).toBe(false)
    expect(findNestedChild()?.instance?.componentId).toBe(iconA.id)

    // Step 2: Switch from None (Hidden) to IconB -> single atomic commit.
    await openAndSelect('IconB')
    expect(findNestedChild()?.visible).toBe(true)
    expect(findNestedChild()?.instance?.componentId).toBe(iconB.id)

    // Step 3: ONE Undo must revert BOTH the swapped component AND visibility back to hidden IconA.
    await act(async () => { editor.undo() })
    expect(findNestedChild()?.instance?.componentId).toBe(iconA.id)
    expect(findNestedChild()?.visible).toBe(false)

    // Redo restores both visible and IconB in one step.
    await act(async () => { editor.redo() })
    expect(findNestedChild()?.instance?.componentId).toBe(iconB.id)
    expect(findNestedChild()?.visible).toBe(true)
  })
})
