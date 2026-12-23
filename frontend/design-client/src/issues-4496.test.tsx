// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test } from 'vitest'
import { ComponentPanel } from './ComponentPanel'
import { canvasContextItems } from './canvas-menu-model'
import {
  insertInstance,
  instanceHasChanges,
  remapReferences,
  stampKeys,
} from './components'
import { originNode } from './component-fixtures'
import { prepareDesignLibrary, installLibrary } from './design-system'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayout, node, paint, uid, validateDocument, type DesignDocument } from './model'

function addComponentFrame(doc: DesignDocument, name: string, x: number, y: number, width: number, height: number) {
  const frame = node('frame', x, y, width, height)
  frame.name = name
  frame.component = { variants: {}, properties: {} }
  doc.nodes[frame.id] = frame
  doc.pages[0].children.push(frame.id)
  return frame
}

function nestedOverrideFixture() {
  const doc = blank('Nested overrides')
  doc.schemaVersion = 4
  const page = doc.pages[0]
  const button = addComponentFrame(doc, 'Button', 40, 0, 80, 40)
  const background = node('rectangle', 0, 0, 80, 40)
  background.componentKey = 'bg'
  background.fills = [paint('#0066ff')]
  doc.nodes[background.id] = background
  button.children = [background.id]
  stampKeys(doc, button.id)

  const card = addComponentFrame(doc, 'Card', 200, 0, 160, 60)
  const nestedButton = insertInstance(doc, button.id, page.id, { x: 8, y: 8 }, card.id)
  doc.nodes[nestedButton].componentKey = 'btn'
  stampKeys(doc, card.id)
  const cardInstance = insertInstance(doc, card.id, page.id, { x: 400, y: 0 })
  return { doc, button, background, card, nestedButton, cardInstance }
}

test('detaching an outer instance migrates nested overrides to each surviving nested instance', () => {
  const { doc, button, cardInstance } = nestedOverrideFixture()
  const editor = new Editor(doc)
  try {
    const nestedButton = originNode(editor.state.doc, cardInstance, 'btn')
    const nestedBackground = originNode(editor.state.doc, cardInstance, 'btn/bg')
    editor.update([nestedBackground.id], { fills: [paint('#aa00ff')] })
    editor.update([nestedButton.id], { opacity: 0.5 })
    const sourceOverrides = editor.state.doc.nodes[cardInstance].instance!.overrides as Record<string, { fills?: { color: string }[]; opacity?: number }>
    expect(sourceOverrides['btn/bg'].fills?.[0]?.color).toBe('#aa00ff')
    expect(sourceOverrides['btn'].opacity).toBe(0.5)
    expect(nestedButton.instance!.overrides).toEqual({})

    editor.detachInstance(cardInstance)
    expect(editor.state.doc.nodes[cardInstance].instance).toBeUndefined()
    const parents = editor.parentMap()
    const keptButton = Object.values(editor.state.doc.nodes).find(
      n => n.instance?.componentId === button.id && n.instanceOrigin === undefined && parents.get(n.id) === cardInstance,
    )
    expect(keptButton, editor.state.message).toBeTruthy()
    const keptOverrides = keptButton!.instance!.overrides as Record<string, { fills?: { color: string }[]; opacity?: number }>
    expect(keptOverrides.bg.fills?.[0]?.color).toBe('#aa00ff')
    expect(keptOverrides.$root.opacity).toBe(0.5)
    expect(originNode(editor.state.doc, keptButton!.id, 'bg').fills[0].color).toBe('#aa00ff')
    expect(editor.state.doc.nodes[keptButton!.id].opacity).toBe(0.5)
    expect(() => validateDocument(editor.state.doc)).not.toThrow()

    editor.resetInstance(keptButton!.id)
    expect(originNode(editor.state.doc, keptButton!.id, 'bg').fills[0].color).toBe('#0066ff')
    expect(editor.state.doc.nodes[keptButton!.id].opacity).toBe(1)
  } finally {
    editor.dispose()
  }
})

test('detaching a three-level outer instance keeps nested card and button override provenance', () => {
  const { doc, card, modalInstance } = threeLevelFixture()
  const editor = new Editor(doc)
  try {
    const fill = originNode(editor.state.doc, modalInstance, 'card/btn/shape')
    editor.update([fill.id], { fills: [paint('#ff0088')] })
    editor.detachInstance(modalInstance)
    const parents = editor.parentMap()
    const keptCard = Object.values(editor.state.doc.nodes).find(
      n => n.instance?.componentId === card.id && n.instanceOrigin === undefined && parents.get(n.id) === modalInstance,
    )
    expect(keptCard, editor.state.message).toBeTruthy()
    const cardOverrides = keptCard!.instance!.overrides as Record<string, { fills?: { color: string }[] }>
    expect(cardOverrides['btn/shape'].fills?.[0]?.color).toBe('#ff0088')
    expect(originNode(editor.state.doc, keptCard!.id, 'btn/shape').fills[0].color).toBe('#ff0088')
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  } finally {
    editor.dispose()
  }
})

test('deleting a nested master detaches the affected outer instance and keeps nested paint', () => {
  const { doc, button, cardInstance } = nestedOverrideFixture()
  const editor = new Editor(doc)
  try {
    const nestedBackground = originNode(editor.state.doc, cardInstance, 'btn/bg')
    editor.update([nestedBackground.id], { fills: [paint('#aa00ff')] })
    editor.select([button.id])
    editor.remove()
    expect(editor.state.doc.nodes[button.id]).toBeUndefined()
    expect(editor.state.doc.nodes[cardInstance].instance).toBeUndefined()
    const descendants = Object.values(editor.state.doc.nodes).filter(n => {
      for (let at = editor.parentMap().get(n.id); at; at = editor.parentMap().get(at))
        if (at === cardInstance) return true
      return false
    })
    expect(descendants.some(n => n.kind === 'rectangle' && n.fills[0]?.color === '#aa00ff')).toBe(true)
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  } finally {
    editor.dispose()
  }
})

test('deleting the outer master detaches its instance without wiping nested overrides', () => {
  const { doc, button, card, cardInstance } = nestedOverrideFixture()
  const editor = new Editor(doc)
  try {
    const nestedBackground = originNode(editor.state.doc, cardInstance, 'btn/bg')
    editor.update([nestedBackground.id], { fills: [paint('#aa00ff')] })
    editor.select([card.id])
    editor.remove()
    expect(editor.state.doc.nodes[card.id]).toBeUndefined()
    expect(editor.state.doc.nodes[cardInstance].instance).toBeUndefined()
    const keptButton = Object.values(editor.state.doc.nodes).find(
      n => n.instance?.componentId === button.id && n.instanceOrigin === undefined,
    )
    expect(keptButton, editor.state.message).toBeTruthy()
    expect(originNode(editor.state.doc, keptButton!.id, 'bg').fills[0].color).toBe('#aa00ff')
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  } finally {
    editor.dispose()
  }
})

function siblingPropertyFixture() {
  const doc = blank('Nested property provenance')
  doc.schemaVersion = 4
  const page = doc.pages[0]
  const button = addComponentFrame(doc, 'Button', 40, 0, 80, 40)
  const icon = node('rectangle', 0, 0, 24, 24)
  icon.componentKey = 'ico'
  icon.fills = [paint('#0066ff')]
  doc.nodes[icon.id] = icon
  button.children = [icon.id]
  const iconProperty = uid()
  button.component!.properties = {
    [iconProperty]: { name: 'Icon', kind: 'boolean', targetKey: 'ico', defaultValue: true },
  }
  stampKeys(doc, button.id)

  const card = addComponentFrame(doc, 'Card', 200, 0, 200, 60)
  const first = insertInstance(doc, button.id, page.id, { x: 8, y: 8 }, card.id)
  const second = insertInstance(doc, button.id, page.id, { x: 104, y: 8 }, card.id)
  doc.nodes[first].componentKey = 'btn1'
  doc.nodes[second].componentKey = 'btn2'
  stampKeys(doc, card.id)
  const cardInstance = insertInstance(doc, card.id, page.id, { x: 500, y: 0 })
  return { doc, button, iconProperty, cardInstance }
}

test('editing a nested property clears only its own stale override, never a sibling suffix match', () => {
  const { doc, iconProperty, cardInstance } = siblingPropertyFixture()
  const editor = new Editor(doc)
  try {
    const firstIcon = originNode(editor.state.doc, cardInstance, 'btn1/ico')
    const secondIcon = originNode(editor.state.doc, cardInstance, 'btn2/ico')
    const secondButton = originNode(editor.state.doc, cardInstance, 'btn2')
    editor.update([firstIcon.id], { visible: false })
    editor.update([secondIcon.id], { visible: false })
    expect(editor.state.doc.nodes[cardInstance].instance!.overrides['btn1/ico'].visible).toBe(false)
    expect(editor.state.doc.nodes[cardInstance].instance!.overrides['btn2/ico'].visible).toBe(false)

    editor.setComponentProperty(secondButton.id, iconProperty, true)
    const overrides = editor.state.doc.nodes[cardInstance].instance!.overrides
    expect(overrides['btn1/ico'].visible).toBe(false)
    expect(overrides['btn2/ico']).toBeUndefined()
    expect((overrides['btn2'].propertyValues as Record<string, boolean>)[iconProperty]).toBe(true)
    expect(originNode(editor.state.doc, cardInstance, 'btn1/ico').visible).toBe(false)
    expect(originNode(editor.state.doc, cardInstance, 'btn2/ico').visible).toBe(true)
  } finally {
    editor.dispose()
  }
})

function threeLevelFixture() {
  const doc = blank('Three-level expose')
  doc.schemaVersion = 4
  const page = doc.pages[0]
  const button = addComponentFrame(doc, 'Button', 20, 0, 60, 24)
  const fill = node('rectangle', 0, 0, 60, 24)
  fill.componentKey = 'shape'
  fill.fills = [paint('#1188ff')]
  doc.nodes[fill.id] = fill
  button.children = [fill.id]
  stampKeys(doc, button.id)

  const card = addComponentFrame(doc, 'Card', 120, 0, 120, 60)
  const nestedButton = insertInstance(doc, button.id, page.id, { x: 8, y: 8 }, card.id)
  doc.nodes[nestedButton].componentKey = 'btn'
  card.component!.exposedInstances = ['btn']
  card.component!.disabledOverrides = ['btn']
  stampKeys(doc, card.id)

  const modal = addComponentFrame(doc, 'Modal', 280, 0, 180, 100)
  const nestedCard = insertInstance(doc, card.id, page.id, { x: 12, y: 12 }, modal.id)
  doc.nodes[nestedCard].componentKey = 'card'
  modal.component!.exposedInstances = ['card']
  stampKeys(doc, modal.id)
  const modalInstance = insertInstance(doc, modal.id, page.id, { x: 520, y: 0 })
  return { doc, button, card, modal, modalInstance }
}

test('three-level nested exposure matches source-relative keys and enables reset', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const { doc, modalInstance } = threeLevelFixture()
  const editor = new Editor(doc)
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  try {
    const cardNode = originNode(editor.state.doc, modalInstance, 'card')
    const buttonFill = originNode(editor.state.doc, modalInstance, 'card/btn/shape')
    editor.update([buttonFill.id], { fills: [paint('#ff0088')] })
    const shapeOverride = editor.state.doc.nodes[modalInstance].instance!.overrides['card/btn/shape'] as { fills?: { color: string }[] }
    expect(shapeOverride.fills?.[0]?.color).toBe('#ff0088')
    expect(instanceHasChanges(editor.state.doc, cardNode.id)).toBe(true)
    editor.select([cardNode.id])
    const reset = canvasContextItems(
      editor,
      { profile: 'figma-like', platform: 'mac', desktop: true },
      'figma',
    ).find(item => item.command === 'reset-instance')
    expect(reset?.disabled).toBe(false)

    await act(async () => {
      root.render(<ComponentPanel editor={editor} node={editor.state.doc.nodes[cardNode.id]} ids={[cardNode.id]} />)
    })
    const exposed = host.querySelector('[data-testid="exposed-nested-instances"]')
    expect(exposed).toBeTruthy()
    expect(exposed?.textContent).toContain('Button')

    editor.resetInstance(cardNode.id)
    expect(originNode(editor.state.doc, modalInstance, 'card/btn/shape').fills[0].color).toBe('#1188ff')
  } finally {
    await act(async () => root.unmount())
    host.remove()
    editor.dispose()
  }
})

test('cross-document paste remaps bare UUID exposure and disabled override keys', () => {
  const doc = blank('Paste expose')
  doc.schemaVersion = 4
  const page = doc.pages[0]
  const button = addComponentFrame(doc, 'Button', 20, 0, 40, 20)
  const card = addComponentFrame(doc, 'Card', 100, 0, 80, 40)
  const nested = insertInstance(doc, button.id, page.id, { x: 4, y: 4 }, card.id)
  card.component!.exposedInstances = [nested]
  card.component!.disabledOverrides = [nested]
  const editor = new Editor(doc)
  try {
    editor.select([card.id])
    editor.copy()
    editor.load(blank('Target'))
    editor.paste()
    const pastedCard = Object.values(editor.state.doc.nodes).find(n => n.component && n.name === 'Card')
    expect(pastedCard, editor.state.message).toBeTruthy()
    const pastedNested = pastedCard!.children.map(id => editor.state.doc.nodes[id]).find(n => !!n.instance)
    expect(pastedNested, editor.state.message).toBeTruthy()
    const effectiveKey = pastedNested!.componentKey ?? pastedNested!.id
    expect(pastedCard!.component!.exposedInstances).toEqual([effectiveKey])
    expect(pastedCard!.component!.disabledOverrides).toEqual([effectiveKey])
  } finally {
    editor.dispose()
  }
})

test('library installation keeps remapped bare UUID exposure aligned with the installed template', async () => {
  const source = blank('Library source')
  source.schemaVersion = 4
  const page = source.pages[0]
  const button = addComponentFrame(source, 'Button', 20, 0, 40, 20)
  const card = addComponentFrame(source, 'Card', 100, 0, 80, 40)
  const nested = insertInstance(source, button.id, page.id, { x: 4, y: 4 }, card.id)
  source.nodes[nested].componentKey = 'nested-slot'
  card.component!.exposedInstances = [nested]
  card.component!.disabledOverrides = [nested]
  const target = blank('Library consumer')
  const library = await prepareDesignLibrary(source, target)
  installLibrary(target, library)
  const installedCard = target.nodes[target.designSystem!.libraries[source.id].nodeMap[card.id]]
  const installedNested = installedCard.children.map(id => target.nodes[id]).find(n => !!n.instance)
  expect(installedNested).toBeTruthy()
  expect(installedCard.component!.exposedInstances).toEqual([installedNested!.componentKey ?? installedNested!.id])
  expect(installedCard.component!.disabledOverrides).toEqual([installedNested!.componentKey ?? installedNested!.id])
})

function componentSetFixture() {
  const doc = blank('Component set')
  doc.schemaVersion = 15
  const page = doc.pages[0]
  const iconA = addComponentFrame(doc, 'Icon A', 0, 0, 20, 20)
  const iconB = addComponentFrame(doc, 'Icon B', 40, 0, 20, 20)
  const primary = node('frame', 100, 0, 100, 40)
  primary.name = 'State=Primary'
  primary.component = { variants: { State: 'Primary' }, properties: {} }
  doc.nodes[primary.id] = primary
  const primarySlot = insertInstance(doc, iconA.id, page.id, { x: 4, y: 4 }, primary.id)
  doc.nodes[primarySlot].componentKey = 'slot'
  stampKeys(doc, primary.id)
  const secondary = node('frame', 220, 0, 100, 40)
  secondary.name = 'State=Secondary'
  secondary.component = { variants: { State: 'Secondary' }, properties: {} }
  doc.nodes[secondary.id] = secondary
  stampKeys(doc, secondary.id)
  const set = node('section', 80, 100, 320, 100)
  set.componentSet = true
  set.children = [primary.id, secondary.id]
  doc.nodes[set.id] = set
  page.children = page.children.filter(id => id !== primary.id && id !== secondary.id)
  page.children.push(set.id)
  return { doc, iconA, iconB, primary, secondary, primarySlot, set }
}

test('component set property defaults sync to each variant main layer', () => {
  const doc = blank('Set defaults')
  doc.schemaVersion = 15
  const page = doc.pages[0]
  const makeVariant = (name: string, value: string) => {
    const variant = node('frame', 0, 0, 100, 40)
    variant.name = `State=${name}`
    variant.component = { variants: { State: name }, properties: {} }
    const label = node('text', 8, 8, 80, 20)
    label.componentKey = 'label'
    label.text = value
    variant.children = [label.id]
    doc.nodes[variant.id] = variant
    doc.nodes[label.id] = label
    return { variant, label }
  }
  const first = makeVariant('Primary', 'Primary text')
  const second = makeVariant('Secondary', 'Secondary text')
  const set = node('section', 0, 100, 240, 80)
  set.componentSet = true
  set.children = [first.variant.id, second.variant.id]
  const captionId = uid()
  set.componentSetProperties = {
    [captionId]: {
      name: 'Caption', kind: 'text', targetKey: 'label',
      variantTargets: { [first.variant.id]: ['label'], [second.variant.id]: ['label'] },
      defaultValue: 'Old default',
    },
  }
  doc.nodes[set.id] = set
  page.children = [set.id]
  const editor = new Editor(doc)
  try {
    expect(editor.state.doc.nodes[first.variant.id].children.map(id => editor.state.doc.nodes[id].text))
      .toEqual(['Old default'])
    expect(editor.state.doc.nodes[second.variant.id].children.map(id => editor.state.doc.nodes[id].text))
      .toEqual(['Old default'])
    editor.change('Update set default', draft => {
      draft.nodes[set.id].componentSetProperties![captionId].defaultValue = 'New default'
    })
    expect(editor.state.doc.nodes[first.variant.id].children.map(id => editor.state.doc.nodes[id].text))
      .toEqual(['New default'])
    expect(editor.state.doc.nodes[second.variant.id].children.map(id => editor.state.doc.nodes[id].text))
      .toEqual(['New default'])
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  } finally {
    editor.dispose()
  }
})

test('swapping a nested instance updates the parent set-level instance-swap property', () => {
  const { doc, iconA, iconB, primary, set } = componentSetFixture()
  const swapId = uid()
  set.componentSetProperties = {
    [swapId]: {
      name: 'Swap', kind: 'instance-swap', targetKey: 'slot',
      variantTargets: { [primary.id]: ['slot'] }, defaultValue: iconA.id,
    },
  }
  const editor = new Editor(doc)
  try {
    const instance = editor.insertComponent(primary.id, { x: 500, y: 0 })
    const nested = originNode(editor.state.doc, instance, 'slot')
    editor.swapInstance(nested.id, iconB.id)
    expect(editor.state.doc.nodes[instance].instance!.propertyValues[swapId]).toBe(iconB.id)
    expect(originNode(editor.state.doc, instance, 'slot').instance!.componentId).toBe(iconB.id)
  } finally {
    editor.dispose()
  }
})

test('ComponentPanel adds an instance-swap set property with an external non-cyclic default', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const { doc, iconA, set } = componentSetFixture()
  const editor = new Editor(doc)
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  try {
    const render = () => root.render(<ComponentPanel editor={editor} node={editor.state.doc.nodes[set.id]} ids={[set.id]} />)
    await act(async () => render())
    const nameInput = host.querySelector<HTMLInputElement>('input[aria-label="New component property name"]')
    const kindSelect = host.querySelector<HTMLButtonElement>('button[aria-label="Component property kind"]')
    expect(nameInput).toBeTruthy()
    expect(kindSelect).toBeTruthy()
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      setter?.call(nameInput, 'Swap')
      nameInput!.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => { kindSelect!.click() })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="Component property kind"] [role="option"][data-value="instance-swap"]')!.click()
    })
    const add = [...host.querySelectorAll('button')].find(button => button.textContent === 'Add set property')
    expect(add?.disabled).toBe(false)
    await act(async () => { add!.click() })
    const props = editor.state.doc.nodes[set.id].componentSetProperties ?? {}
    const added = Object.values(props).find(property => property.name === 'Swap')
    expect(added, editor.state.message).toBeTruthy()
    expect(added!.kind).toBe('instance-swap')
    expect(added!.defaultValue).toBe(iconA.id)
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  } finally {
    await act(async () => root.unmount())
    host.remove()
    editor.dispose()
  }
})

test('component insertion enters the auto-layout container under the pointer or selected context', () => {
  const doc = blank('Auto layout insertion')
  doc.schemaVersion = 4
  const page = doc.pages[0]
  const master = addComponentFrame(doc, 'Chip', 400, 0, 80, 32)
  const frame = node('frame', 0, 0, 300, 200)
  frame.layout = { ...defaultLayout(), mode: 'horizontal' }
  const freeChild = node('frame', 20, 20, 100, 60)
  frame.children = [freeChild.id]
  doc.nodes[frame.id] = frame
  doc.nodes[freeChild.id] = freeChild
  page.children = [frame.id, master.id]
  const editor = new Editor(doc)
  try {
    const dropped = editor.insertComponent(master.id, { x: 60, y: 50 })
    expect(editor.parentMap().get(dropped)).toBe(frame.id)
    expect(editor.state.doc.nodes[frame.id].children).toContain(dropped)
    expect(editor.state.doc.pages[0].children).not.toContain(dropped)

    editor.select([frame.id])
    const clicked = editor.insertComponent(master.id)
    expect(editor.parentMap().get(clicked)).toBe(frame.id)
    expect(editor.state.doc.nodes[frame.id].children.filter(id => id === clicked)).toHaveLength(1)

    editor.update([frame.id], { locked: true })
    expect(editor.state.doc.nodes[frame.id].locked).toBe(true)
    const outside = editor.insertComponent(master.id, { x: 60, y: 50 })
    expect(editor.parentMap().get(outside)).toBe(editor.state.page)
    expect(editor.state.doc.pages[0].children).toContain(outside)
  } finally {
    editor.dispose()
  }
})

test('remapReferences maps template keys from both node IDs and component aliases', () => {
  const source = blank('Remap metadata')
  const master = node('frame')
  master.component = { variants: {}, properties: {}, exposedInstances: [], disabledOverrides: [] }
  const child = node('frame')
  child.componentKey = 'slot-alias'
  const nested = node('frame')
  nested.instance = { componentId: master.id, overrides: {}, propertyValues: {} }
  nested.componentKey = 'nested'
  master.children = [nested.id, child.id]
  source.nodes[master.id] = master
  source.nodes[nested.id] = nested
  source.nodes[child.id] = child
  master.component.exposedInstances = [nested.id, 'nested']
  master.component.disabledOverrides = [child.id, 'slot-alias']
  const copy = structuredClone(master)
  remapReferences(copy, new Map([[master.id, 'copy-master'], [nested.id, 'copy-nested'], [child.id, 'copy-child']]), source)
  expect(copy.component!.exposedInstances).toEqual(['nested', 'nested'])
  expect(copy.component!.disabledOverrides).toEqual(['slot-alias', 'slot-alias'])

  const unstamped = blank('Unstamped remap')
  const plainMaster = node('frame')
  plainMaster.component = { variants: {}, properties: {}, exposedInstances: [], disabledOverrides: [] }
  const bare = node('frame')
  bare.instance = { componentId: plainMaster.id, overrides: {}, propertyValues: {} }
  plainMaster.children = [bare.id]
  unstamped.nodes[plainMaster.id] = plainMaster
  unstamped.nodes[bare.id] = bare
  plainMaster.component.exposedInstances = [bare.id]
  plainMaster.component.disabledOverrides = [bare.id]
  const bareCopy = structuredClone(plainMaster)
  remapReferences(bareCopy, new Map([[plainMaster.id, 'copy-master'], [bare.id, 'copy-bare']]), unstamped)
  expect(bareCopy.component!.exposedInstances).toEqual(['copy-bare'])
  expect(bareCopy.component!.disabledOverrides).toEqual(['copy-bare'])
})
