import { expect, test } from 'vitest'
import {
  blank,
  defaultTextStyle,
  node,
  paint,
  stroke,
  validateDocument,
  type DesignDocument,
  type DesignNode,
} from './model'
import { Editor } from './engine'
import { appendDocument } from './append-document'
import { declareSlot, assignSlot } from './component-slots'
import { emptySystem } from './design-system'
import { createClip } from './animation'
import { prepareDocumentForEditing } from './kernel/picking'
import { parseDocumentJson } from './document-compact-json'
import { importFig } from './import-fig'
import type { Interaction } from './prototype'
import {
  VectorEngine,
  export_fig_json,
  export_fig_relaxed_report_json,
} from './generated/design-kernel/design_kernel'

function resolveViaWasm(doc: DesignDocument): DesignDocument {
  const engine = new VectorEngine()
  try {
    const delta = parseDocumentJson(engine.resolve_components(JSON.stringify(doc))) as {
      nodes: Record<string, DesignNode>
      removed: string[]
    }
    const merged: Record<string, DesignNode> = { ...doc.nodes }
    for (const id of delta.removed) delete merged[id]
    Object.assign(merged, delta.nodes)
    return { ...doc, nodes: merged }
  } finally {
    engine.free()
  }
}

function descendantsByName(doc: DesignDocument, rootId: string, name: string, authoredOnly = false): DesignNode[] {
  const out: DesignNode[] = []
  const stack = [rootId]
  const seen = new Set<string>()
  while (stack.length) {
    const id = stack.pop()!
    if (seen.has(id)) continue
    seen.add(id)
    const current = doc.nodes[id]
    if (!current) continue
    if (current.name === name && (!authoredOnly || !current.instanceOrigin)) out.push(current)
    for (const child of current.children) stack.push(child)
  }
  return out
}

test('#6621 defect 1: appendDocument preserves unstamped (.fig-style) and nested/swapped component overrides across WASM resolve_components and .fig export', () => {
  const source = blank('FigUnstamped')
  source.schemaVersion = 12

  // Main Button component with unstamped Label child (100% .fig-imported pattern).
  const buttonMaster = node('frame', 0, 0, 140, 44)
  buttonMaster.name = 'Button'
  buttonMaster.component = { variants: {}, properties: {} }
  const buttonLabel = node('text', 12, 10, 116, 24)
  buttonLabel.name = 'Label'
  buttonLabel.text = 'Default Text'
  buttonLabel.textStyle = defaultTextStyle()
  buttonLabel.fills = [paint('#111111')]
  buttonMaster.children = [buttonLabel.id]

  // Alternate unstamped component for nested swapComponent + override.
  const altMaster = node('frame', 0, 80, 140, 44)
  altMaster.name = 'AltButton'
  altMaster.component = { variants: {}, properties: {} }
  const altLabel = node('text', 12, 10, 116, 24)
  altLabel.name = 'AltLabel'
  altLabel.text = 'Alt Default'
  altLabel.textStyle = defaultTextStyle()
  altMaster.children = [altLabel.id]

  // Outer unstamped Card component containing an unstamped nested instance of Button.
  const cardMaster = node('frame', 0, 160, 220, 100)
  cardMaster.name = 'Card'
  cardMaster.component = { variants: {}, properties: {} }
  const nestedBtn = node('frame', 20, 20, 140, 44)
  nestedBtn.name = 'NestedButton'
  nestedBtn.instance = {
    componentId: buttonMaster.id,
    propertyValues: {},
    overrides: {},
  }
  cardMaster.children = [nestedBtn.id]

  // Top-level instances with direct, nested, and swapped overrides keyed by source UUIDs.
  const buttonInst = node('frame', 260, 0, 140, 44)
  buttonInst.name = 'ButtonInstance'
  buttonInst.instance = {
    componentId: buttonMaster.id,
    propertyValues: {},
    overrides: {
      $root: { name: 'ButtonInstance' },
      [buttonLabel.id]: {
        text: 'OVERRIDDEN TEXT',
        fills: [paint('#00aa55')],
      },
    },
  }

  const cardInst = node('frame', 260, 160, 220, 100)
  cardInst.name = 'CardInstance'
  cardInst.instance = {
    componentId: cardMaster.id,
    propertyValues: {},
    overrides: {
      $root: { name: 'CardInstance' },
      [`${nestedBtn.id}/${buttonLabel.id}`]: {
        text: 'NESTED OVERRIDE',
      },
    },
  }

  const swappedCardInst = node('frame', 520, 160, 220, 100)
  swappedCardInst.name = 'SwappedCardInstance'
  swappedCardInst.instance = {
    componentId: cardMaster.id,
    propertyValues: {},
    overrides: {
      $root: { name: 'SwappedCardInstance' },
      [nestedBtn.id]: {
        swapComponent: altMaster.id,
      },
      [`${nestedBtn.id}/${altLabel.id}`]: {
        text: 'SWAPPED NESTED OVERRIDE',
      },
    },
  }

  for (const item of [
    buttonMaster,
    buttonLabel,
    altMaster,
    altLabel,
    cardMaster,
    nestedBtn,
    buttonInst,
    cardInst,
    swappedCardInst,
  ]) {
    expect(item.componentKey).toBeUndefined()
    source.nodes[item.id] = item
  }
  source.pages[0].children = [
    buttonMaster.id,
    altMaster.id,
    cardMaster.id,
    buttonInst.id,
    cardInst.id,
    swappedCardInst.id,
  ]
  const sourceSnapshot = JSON.stringify(source)

  // 1) Direct appendDocument + real WASM VectorEngine.resolve_components
  const directTarget = blank('DirectTarget')
  const directGroups = appendDocument(directTarget, source, directTarget.pages[0].id)
  expect(directGroups).toHaveLength(1)
  validateDocument(directTarget)

  const targetButtonInst = descendantsByName(directTarget, directGroups[0], 'ButtonInstance')[0]
  const targetButtonLabel = descendantsByName(directTarget, directGroups[0], 'Label', true)[0]
  expect(targetButtonLabel.id).not.toBe(buttonLabel.id)
  expect(targetButtonLabel.componentKey).toBe(buttonLabel.id)
  expect(targetButtonInst.instance?.overrides[buttonLabel.id]).toMatchObject({
    text: 'OVERRIDDEN TEXT',
    fills: [{ color: '#00aa55' }],
  })
  expect(targetButtonInst.instance?.overrides[targetButtonLabel.id]).toBeUndefined()

  const resolvedDirect = resolveViaWasm(directTarget)
  const resolvedBtnInst = descendantsByName(resolvedDirect, directGroups[0], 'ButtonInstance')[0]
  const resolvedBtnLabel = resolvedDirect.nodes[resolvedBtnInst.children[0]]
  expect(resolvedBtnLabel.text).toBe('OVERRIDDEN TEXT')
  expect(resolvedBtnLabel.fills[0].color).toBe('#00aa55')

  const resolvedCardInst = descendantsByName(resolvedDirect, directGroups[0], 'CardInstance')[0]
  const resolvedNestedLabel = descendantsByName(resolvedDirect, resolvedCardInst.id, 'Label')[0]
  expect(resolvedNestedLabel.text).toBe('NESTED OVERRIDE')

  const resolvedSwappedCard = descendantsByName(resolvedDirect, directGroups[0], 'SwappedCardInstance')[0]
  const resolvedSwappedLabel = descendantsByName(resolvedDirect, resolvedSwappedCard.id, 'AltLabel')[0]
  expect(resolvedSwappedLabel.text).toBe('SWAPPED NESTED OVERRIDE')

  // 2) Editor.appendDocument twice + strict/relaxed .fig export + undo/redo
  const editor = new Editor(prepareDocumentForEditing(blank('EditorTarget')))
  try {
    const first = editor.appendDocument(source)
    const afterFirst = editor.state.doc
    const second = editor.appendDocument(source)
    const afterSecond = editor.state.doc

    for (const groupId of [first[0], second[0]]) {
      const btnInst = descendantsByName(afterSecond, groupId, 'ButtonInstance')[0]
      const btnText = afterSecond.nodes[btnInst.children[0]]
      expect(btnText.text).toBe('OVERRIDDEN TEXT')
      expect(btnText.fills[0].color).toBe('#00aa55')

      const cInst = descendantsByName(afterSecond, groupId, 'CardInstance')[0]
      expect(descendantsByName(afterSecond, cInst.id, 'Label')[0].text).toBe('NESTED OVERRIDE')

      const sInst = descendantsByName(afterSecond, groupId, 'SwappedCardInstance')[0]
      expect(descendantsByName(afterSecond, sInst.id, 'AltLabel')[0].text).toBe('SWAPPED NESTED OVERRIDE')
    }

    const strictBytes = export_fig_json(JSON.stringify(afterSecond))
    expect(strictBytes.length).toBeGreaterThan(0)
    const [relaxedBytes] = export_fig_relaxed_report_json(JSON.stringify(afterSecond))
    expect(relaxedBytes.length).toBeGreaterThan(0)

    const reopened = resolveViaWasm(importFig(strictBytes).document)
    const reopenedTexts = Object.values(reopened.nodes)
      .filter(n => n.kind === 'text' && n.text === 'OVERRIDDEN TEXT')
    expect(reopenedTexts.length).toBeGreaterThanOrEqual(2)

    editor.undo()
    expect(editor.state.doc).toEqual(afterFirst)
    editor.redo()
    expect(Object.keys(editor.state.doc.nodes)).toHaveLength(Object.keys(afterSecond.nodes).length)
    expect(JSON.stringify(source)).toBe(sourceSnapshot)
  } finally {
    editor.dispose()
  }
})

test('#6621 defect 1: appendDocument preserves stamped componentKey, UUID slotContents keys, and componentSetProperties swap targets', () => {
  const source = blank('StampedAndSlots')
  source.schemaVersion = 25

  // 1) Stamped component whose explicit componentKey must NOT be clobbered by original.id
  const stampedMaster = node('frame', 0, 0, 120, 40)
  stampedMaster.name = 'StampedMaster'
  stampedMaster.component = { variants: {}, properties: {} }
  const stampedLabel = node('text', 8, 8, 104, 24)
  stampedLabel.name = 'StampedLabel'
  stampedLabel.componentKey = 'explicit-label-key'
  stampedLabel.text = 'Base Stamped'
  stampedLabel.textStyle = defaultTextStyle()
  stampedMaster.children = [stampedLabel.id]

  const stampedInst = node('frame', 160, 0, 120, 40)
  stampedInst.name = 'StampedInst'
  stampedInst.instance = {
    componentId: stampedMaster.id,
    propertyValues: {},
    overrides: {
      $root: { name: 'StampedInst' },
      'explicit-label-key': { text: 'KEEP STAMPED OVERRIDE' },
    },
  }

  // 2) Unstamped component with a free-content slot keyed by slotContainer.id (a UUID)
  const slotMaster = node('frame', 0, 80, 180, 80)
  slotMaster.name = 'SlotMaster'
  slotMaster.component = { variants: {}, properties: {} }
  const slotContainer = node('frame', 10, 10, 160, 60)
  slotContainer.name = 'SlotHost'
  slotMaster.children = [slotContainer.id]

  const slotInst = node('frame', 220, 80, 180, 80)
  slotInst.name = 'SlotInst'
  slotInst.instance = {
    componentId: slotMaster.id,
    propertyValues: {},
    overrides: { $root: { name: 'SlotInst' } },
  }
  const slottedRect = node('rectangle', 240, 100, 40, 20)
  slottedRect.name = 'SlottedChild'

  // 3) ComponentSet with instance-swap preferredValues and variantValues
  const iconA = node('frame', 0, 200, 24, 24)
  iconA.name = 'IconA'
  iconA.component = { variants: {}, properties: {} }
  const iconB = node('frame', 40, 200, 24, 24)
  iconB.name = 'IconB'
  iconB.component = { variants: {}, properties: {} }

  const setNode = node('frame', 100, 200, 220, 60)
  setNode.name = 'ButtonSet'
  setNode.componentSet = true
  const variant1 = node('frame', 10, 10, 90, 40)
  variant1.name = 'State=Default'
  variant1.component = {
    variants: { State: 'Default' },
    properties: {
      localSwap: {
        name: 'LocalIcon',
        kind: 'instance-swap',
        targetKey: '',
        unbound: true,
        defaultValue: iconA.id,
        preferredValues: [iconA.id, iconB.id],
      },
    },
  }
  const variant2 = node('frame', 110, 10, 90, 40)
  variant2.name = 'State=Active'
  variant2.component = { variants: { State: 'Active' }, properties: {} }
  setNode.children = [variant1.id, variant2.id]
  setNode.componentSetProperties = {
    setSwap: {
      name: 'SetIcon',
      kind: 'instance-swap',
      targetKey: '',
      unbound: true,
      defaultValue: iconA.id,
      preferredValues: [iconA.id, iconB.id],
      variantValues: {
        [variant1.id]: iconA.id,
        [variant2.id]: iconB.id,
      },
    },
  }

  for (const item of [
    stampedMaster,
    stampedLabel,
    stampedInst,
    slotMaster,
    slotContainer,
    slotInst,
    slottedRect,
    iconA,
    iconB,
    setNode,
    variant1,
    variant2,
  ]) {
    source.nodes[item.id] = item
  }
  source.pages[0].children = [
    stampedMaster.id,
    stampedInst.id,
    slotMaster.id,
    slotInst.id,
    slottedRect.id,
    iconA.id,
    iconB.id,
    setNode.id,
  ]

  // Declare slot using slotContainer.id (UUID) as slotId and assign slottedRect.
  declareSlot(source, slotContainer.id, 'Body', slotContainer.id)
  const preparedSource = prepareDocumentForEditing(source)
  assignSlot(preparedSource, slotInst.id, slotContainer.id, [slottedRect.id])
  validateDocument(preparedSource)

  const editor = new Editor(prepareDocumentForEditing(blank('Target')))
  try {
    const [groupId] = editor.appendDocument(preparedSource)
    const after = editor.state.doc
    validateDocument(after)

    // Stamped componentKey is preserved (not overwritten with original.id)
    const copiedStampedLabel = descendantsByName(after, groupId, 'StampedLabel', true)[0]
    expect(copiedStampedLabel.componentKey).toBe('explicit-label-key')
    const copiedStampedInst = descendantsByName(after, groupId, 'StampedInst')[0]
    expect(after.nodes[copiedStampedInst.children[0]].text).toBe('KEEP STAMPED OVERRIDE')

    // Slot contents key stays slotContainer.id (matching component.slots), while root node ID is remapped
    const copiedSlotMaster = descendantsByName(after, groupId, 'SlotMaster')[0]
    const copiedSlotInst = descendantsByName(after, groupId, 'SlotInst')[0]
    const copiedSlotted = descendantsByName(after, groupId, 'SlottedChild')[0]
    expect(copiedSlotMaster.component?.slots?.[slotContainer.id]?.targetKey).toBe(slotContainer.id)
    expect(copiedSlotInst.instance?.slotContents?.[slotContainer.id]).toEqual([copiedSlotted.id])
    expect(copiedSlotted.id).not.toBe(slottedRect.id)

    // Component and ComponentSet instance-swap preferredValues & variantValues are remapped to target IDs
    const copiedIconA = descendantsByName(after, groupId, 'IconA')[0]
    const copiedIconB = descendantsByName(after, groupId, 'IconB')[0]
    const copiedVariant1 = descendantsByName(after, groupId, 'State=Default')[0]
    const copiedVariant2 = descendantsByName(after, groupId, 'State=Active')[0]
    const copiedSet = descendantsByName(after, groupId, 'ButtonSet')[0]

    expect(copiedVariant1.component?.properties.localSwap.defaultValue).toBe(copiedIconA.id)
    expect(copiedVariant1.component?.properties.localSwap.preferredValues).toEqual([copiedIconA.id, copiedIconB.id])
    expect(copiedSet.componentSetProperties?.setSwap.defaultValue).toBe(copiedIconA.id)
    expect(copiedSet.componentSetProperties?.setSwap.preferredValues).toEqual([copiedIconA.id, copiedIconB.id])
    expect(copiedSet.componentSetProperties?.setSwap.variantValues).toEqual({
      [copiedVariant1.id]: copiedIconA.id,
      [copiedVariant2.id]: copiedIconB.id,
    })
  } finally {
    editor.dispose()
  }
})

test('#6621 defect 2 (part 1): appendDocument remaps instance override prototypeInteractions targets, variables, collections, and clips without dangling IDs', () => {
  const source = blank('ProtoOverridesSource')
  source.schemaVersion = 36

  const colId = crypto.randomUUID()
  const modeColId = crypto.randomUUID()
  const counterVarId = crypto.randomUUID()
  const durVarId = crypto.randomUUID()
  const easeVarId = crypto.randomUUID()
  source.designSystem = {
    ...emptySystem(),
    collections: {
      [colId]: { name: 'Tokens', modes: ['Default'], defaultMode: 'Default' },
      [modeColId]: { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' },
    },
    activeModes: { [colId]: 'Default', [modeColId]: 'Light' },
    variables: {
      [counterVarId]: { name: 'count', collection: colId, kind: 'number', values: { Default: 1 } },
      [durVarId]: { name: 'dur', collection: colId, kind: 'timing', values: { Default: 240 } },
      [easeVarId]: { name: 'ease', collection: colId, kind: 'easing', values: { Default: 'ease-out' } },
    },
  }

  const targetScreen = node('frame', 0, 0, 320, 240)
  targetScreen.name = 'TargetScreen'
  const modalScreen = node('frame', 360, 0, 200, 160)
  modalScreen.name = 'ModalScreen'
  const scrollAnchor = node('rectangle', 20, 120, 80, 40)
  scrollAnchor.name = 'ScrollAnchor'
  targetScreen.children = [scrollAnchor.id]

  const variantSetNode = node('frame', 0, 300, 260, 80)
  variantSetNode.name = 'ToggleSet'
  variantSetNode.componentSet = true
  const variantA = node('frame', 10, 10, 100, 44)
  variantA.name = 'State=Off'
  variantA.component = { variants: { State: 'Off' }, properties: {} }
  const btnChild = node('rectangle', 8, 8, 84, 28)
  btnChild.name = 'TriggerRect'
  variantA.children = [btnChild.id]

  const variantB = node('frame', 130, 10, 100, 44)
  variantB.name = 'State=On'
  variantB.component = { variants: { State: 'On' }, properties: {} }
  variantSetNode.children = [variantA.id, variantB.id]

  for (const item of [
    targetScreen,
    modalScreen,
    scrollAnchor,
    variantSetNode,
    variantA,
    btnChild,
    variantB,
  ]) {
    source.nodes[item.id] = item
  }
  const clip = createClip(source, source.pages[0].id, [targetScreen.id])
  source.animations = [clip]

  const richOverrideEvents: Interaction[] = [
    {
      trigger: 'click',
      condition: { variable: counterVarId, equals: 1 },
      actions: [
        {
          kind: 'navigate',
          target: targetScreen.id,
          transitionStyle: 'dissolve',
          durationMs: 300,
          transitionDurationVar: durVarId,
          transitionEasingVar: easeVarId,
        },
        { kind: 'overlay', target: modalScreen.id },
        { kind: 'scroll-to', target: scrollAnchor.id },
        { kind: 'change-to', target: variantB.id },
        {
          kind: 'set-variable',
          target: counterVarId,
          expression: {
            kind: 'binary',
            op: 'add',
            left: { kind: 'variable', id: counterVarId },
            right: { kind: 'literal', value: 1 },
          },
        },
        {
          kind: 'set-variable',
          targetVariableSetId: modeColId,
          targetVariableModeId: 'Dark',
        },
        {
          kind: 'if',
          expression: {
            kind: 'binary',
            op: 'gt',
            left: { kind: 'variable', id: counterVarId },
            right: { kind: 'literal', value: 0 },
          },
          thenActions: [{ kind: 'swap-with', target: targetScreen.id }],
          elseActions: [{ kind: 'set-visibility', target: scrollAnchor.id, value: false }],
        },
        { kind: 'play-animation', clipId: clip.id },
      ],
      endActions: [{ kind: 'stop-animation', clipId: clip.id }],
    },
  ]

  const instRich = node('frame', 360, 220, 100, 44)
  instRich.name = 'RichProtoInstance'
  instRich.instance = {
    componentId: variantA.id,
    propertyValues: {},
    overrides: {
      $root: {
        name: 'RichProtoInstance',
        prototypeInteractions: [{ trigger: 'click', actions: [{ kind: 'navigate', target: targetScreen.id }] }],
      },
      [btnChild.id]: {
        prototypeInteractions: structuredClone(richOverrideEvents),
      },
    },
  }

  const instEmpty = node('frame', 480, 220, 100, 44)
  instEmpty.name = 'EmptyOverrideInstance'
  instEmpty.instance = {
    componentId: variantA.id,
    propertyValues: {},
    overrides: {
      $root: { name: 'EmptyOverrideInstance' },
      [btnChild.id]: { prototypeInteractions: [] },
    },
  }

  const rawFigPayload = [
    { event: { interactionType: 'ON_CLICK' }, actions: [{ navigationType: 'NAVIGATE' }] },
  ]
  const instRaw = node('frame', 600, 220, 100, 44)
  instRaw.name = 'RawFigOverrideInstance'
  instRaw.instance = {
    componentId: variantA.id,
    propertyValues: {},
    overrides: {
      $root: { name: 'RawFigOverrideInstance' },
      [btnChild.id]: { prototypeInteractions: structuredClone(rawFigPayload) },
    },
  }

  for (const item of [instRich, instEmpty, instRaw]) {
    source.nodes[item.id] = item
  }
  source.pages[0].children = [
    targetScreen.id,
    modalScreen.id,
    variantSetNode.id,
    instRich.id,
    instEmpty.id,
    instRaw.id,
  ]
  const sourceSnapshot = JSON.stringify(source)

  const editor = new Editor(prepareDocumentForEditing(blank('ProtoTarget')))
  try {
    // Append twice to verify colliding variable/collection/clip/node IDs are all independently remapped.
    const [group1] = editor.appendDocument(source)
    const [group2] = editor.appendDocument(source)
    const after = editor.state.doc
    validateDocument(after)

    const seenVars = new Set<string>()
    const seenClips = new Set<string>()
    for (const [copyIndex, groupId] of [group1, group2].entries()) {
      const copiedTarget = descendantsByName(after, groupId, 'TargetScreen')[0]
      const copiedModal = descendantsByName(after, groupId, 'ModalScreen')[0]
      const copiedAnchor = descendantsByName(after, groupId, 'ScrollAnchor')[0]
      const copiedVariantB = descendantsByName(after, groupId, 'State=On')[0]
      const copiedRich = descendantsByName(after, groupId, 'RichProtoInstance')[0]
      const copiedEmpty = descendantsByName(after, groupId, 'EmptyOverrideInstance')[0]
      const copiedRaw = descendantsByName(after, groupId, 'RawFigOverrideInstance')[0]

      // Root override navigate target remapped to this copy's TargetScreen
      const rootEvents = copiedRich.instance?.overrides.$root.prototypeInteractions as Interaction[]
      expect(rootEvents[0].actions[0].target).toBe(copiedTarget.id)
      expect(rootEvents[0].actions[0].target).not.toBe(targetScreen.id)

      // Child override kept source key btnChild.id and remapped all node/var/collection/clip references
      const childEvents = copiedRich.instance?.overrides[btnChild.id]?.prototypeInteractions as Interaction[]
      expect(childEvents).toHaveLength(1)
      const ev = childEvents[0]
      expect(ev.condition?.variable).toBeTruthy()
      expect(after.designSystem?.variables[ev.condition!.variable]).toBeTruthy()
      const mappedCounter = ev.condition!.variable
      if (copyIndex === 1) expect(mappedCounter).not.toBe(counterVarId)
      expect(seenVars.has(mappedCounter)).toBe(false)
      seenVars.add(mappedCounter)

      const [nav, ovl, scroll, changeTo, setVar, setMode, ifAct, startAnim] = ev.actions
      expect(nav.target).toBe(copiedTarget.id)
      expect(after.nodes[nav.target!]).toBeTruthy()
      expect(nav.transitionDurationVar && after.designSystem?.variables[nav.transitionDurationVar]).toBeTruthy()
      expect(nav.transitionEasingVar && after.designSystem?.variables[nav.transitionEasingVar]).toBeTruthy()
      expect(ovl.target).toBe(copiedModal.id)
      expect(scroll.target).toBe(copiedAnchor.id)
      expect(changeTo.target).toBe(copiedVariantB.id)
      expect(setVar.target).toBe(mappedCounter)
      expect(
        setVar.expression?.kind === 'binary' &&
        setVar.expression.left.kind === 'variable' &&
        setVar.expression.left.id,
      ).toBe(mappedCounter)
      expect(setMode.targetVariableSetId && after.designSystem?.collections[setMode.targetVariableSetId]).toBeTruthy()
      expect(
        ifAct.expression?.kind === 'binary' &&
        ifAct.expression.left.kind === 'variable' &&
        ifAct.expression.left.id,
      ).toBe(mappedCounter)
      expect(ifAct.thenActions?.[0].target).toBe(copiedTarget.id)
      expect(ifAct.elseActions?.[0].target).toBe(copiedAnchor.id)
      expect(startAnim.clipId).toBeTruthy()
      expect(startAnim.clipId).not.toBe(clip.id)
      expect(after.animations?.some(c => c.id === startAnim.clipId)).toBe(true)
      expect(ev.endActions?.[0].clipId).toBe(startAnim.clipId)
      expect(seenClips.has(startAnim.clipId!)).toBe(false)
      seenClips.add(startAnim.clipId!)

      // Explicit empty override & raw FIG payload remain intact
      expect(copiedEmpty.instance?.overrides[btnChild.id]?.prototypeInteractions).toEqual([])
      expect(copiedRaw.instance?.overrides[btnChild.id]?.prototypeInteractions).toEqual(rawFigPayload)
    }

    // Real WASM strict & relaxed .fig export succeeds on appended prototype override targets
    const figSource = blank('FigProtoClean')
    const s1 = node('frame', 0, 0, 200, 200)
    s1.name = 'Screen1'
    const s2 = node('frame', 260, 0, 200, 200)
    s2.name = 'Screen2'
    const comp = node('frame', 0, 240, 100, 40)
    comp.name = 'NavComp'
    comp.component = { variants: {}, properties: {} }
    const hit = node('rectangle', 4, 4, 92, 32)
    hit.name = 'Hit'
    comp.children = [hit.id]
    const inst = node('frame', 20, 20, 100, 40)
    inst.name = 'NavInst'
    inst.instance = {
      componentId: comp.id,
      propertyValues: {},
      overrides: {
        $root: { name: 'NavInst' },
        [hit.id]: {
          prototypeInteractions: [{ trigger: 'click', actions: [{ kind: 'navigate', target: s2.id }] }],
        },
      },
    }
    s1.children = [inst.id]
    for (const item of [s1, s2, comp, hit, inst]) figSource.nodes[item.id] = item
    figSource.pages[0].children = [s1.id, s2.id, comp.id]

    const figTarget = new Editor(prepareDocumentForEditing(blank('FigTarget')))
    try {
      const [figGroup] = figTarget.appendDocument(figSource)
      const figDoc = figTarget.state.doc
      const copiedS2 = descendantsByName(figDoc, figGroup, 'Screen2')[0]
      const copiedInst = descendantsByName(figDoc, figGroup, 'NavInst')[0]
      const navTarget = (copiedInst.instance?.overrides[hit.id]?.prototypeInteractions as Interaction[])[0].actions[0].target
      expect(navTarget).toBe(copiedS2.id)
      expect(figDoc.nodes[navTarget!]).toBeTruthy()
      expect(export_fig_json(JSON.stringify(figDoc)).length).toBeGreaterThan(0)
      const [relaxedFigBytes] = export_fig_relaxed_report_json(JSON.stringify(figDoc))
      expect(relaxedFigBytes.length).toBeGreaterThan(0)
    } finally {
      figTarget.dispose()
    }

    expect(JSON.stringify(source)).toBe(sourceSnapshot)
  } finally {
    editor.dispose()
  }
})

test('#6621 defect 2 (part 2): appendDocument remaps pattern paint sourceNodeId in shared designSystem styles (fills and strokes) across repeated appends', () => {
  const source = blank('SharedPatternStyles')
  source.schemaVersion = 42

  const tileFill = node('rectangle', 0, 0, 32, 32)
  tileFill.name = 'PatternTileFill'
  tileFill.fills = [paint('#e11d48')]

  const tileStroke = node('rectangle', 48, 0, 32, 32)
  tileStroke.name = 'PatternTileStroke'
  tileStroke.fills = [paint('#2563eb')]

  const fillStyleId = crypto.randomUUID()
  const strokeStyleId = crypto.randomUUID()
  source.designSystem = {
    ...emptySystem(),
    styles: {
      [fillStyleId]: {
        name: 'Pattern Fill Style',
        kind: 'paint',
        value: [{ ...paint('#ffffff', 'pattern'), sourceNodeId: tileFill.id }],
      },
      [strokeStyleId]: {
        name: 'Pattern Stroke Style',
        kind: 'paint',
        value: [paint('#f8fafc')],
        strokes: [
          {
            ...stroke('#ffffff', 4),
            paint: { ...paint('#ffffff', 'pattern'), sourceNodeId: tileStroke.id },
          },
        ],
      },
    },
  }

  const styledRect = node('rectangle', 100, 0, 120, 80)
  styledRect.name = 'StyledRect'
  styledRect.styleRefs = { fills: fillStyleId }

  // Also test a shared pattern style referenced only from an unstamped instance override.
  const boxComp = node('frame', 0, 100, 100, 60)
  boxComp.name = 'BoxComp'
  boxComp.component = { variants: {}, properties: {} }
  const boxChild = node('rectangle', 8, 8, 84, 44)
  boxChild.name = 'BoxChild'
  boxComp.children = [boxChild.id]

  const boxInst = node('frame', 140, 100, 100, 60)
  boxInst.name = 'BoxInst'
  boxInst.instance = {
    componentId: boxComp.id,
    propertyValues: {},
    overrides: {
      $root: { name: 'BoxInst' },
      [boxChild.id]: {
        styleRefs: { fills: strokeStyleId },
      },
    },
  }

  for (const item of [tileFill, tileStroke, styledRect, boxComp, boxChild, boxInst]) {
    source.nodes[item.id] = item
  }
  source.pages[0].children = [tileFill.id, tileStroke.id, styledRect.id, boxComp.id, boxInst.id]
  const sourceSnapshot = JSON.stringify(source)

  const editor = new Editor(prepareDocumentForEditing(blank('PatternTarget')))
  try {
    const [group1] = editor.appendDocument(source)
    const afterFirst = editor.state.doc
    const [group2] = editor.appendDocument(source)
    const after = editor.state.doc
    validateDocument(after)

    // No shared style may still reference the old source document tile UUIDs
    for (const style of Object.values(after.designSystem?.styles ?? {})) {
      if (style.kind !== 'paint') continue
      const fillPaints = Array.isArray(style.value) ? style.value : [style.value]
      for (const p of fillPaints) {
        if (p && typeof p === 'object' && 'sourceNodeId' in p && typeof p.sourceNodeId === 'string') {
          expect(p.sourceNodeId).not.toBe(tileFill.id)
          expect(p.sourceNodeId).not.toBe(tileStroke.id)
          expect(after.nodes[p.sourceNodeId]).toBeTruthy()
        }
      }
      for (const s of style.strokes ?? []) {
        if (s.paint.sourceNodeId) {
          expect(s.paint.sourceNodeId).not.toBe(tileFill.id)
          expect(s.paint.sourceNodeId).not.toBe(tileStroke.id)
          expect(after.nodes[s.paint.sourceNodeId]).toBeTruthy()
        }
      }
    }

    const seenFillStyles = new Set<string>()
    const seenStrokeStyles = new Set<string>()
    for (const groupId of [group1, group2]) {
      const copiedTileFill = descendantsByName(after, groupId, 'PatternTileFill')[0]
      const copiedTileStroke = descendantsByName(after, groupId, 'PatternTileStroke')[0]
      const copiedRect = descendantsByName(after, groupId, 'StyledRect')[0]
      const copiedInst = descendantsByName(after, groupId, 'BoxInst')[0]

      const mappedFillStyleId = copiedRect.styleRefs?.fills
      expect(mappedFillStyleId).toBeTruthy()
      expect(seenFillStyles.has(mappedFillStyleId!)).toBe(false)
      seenFillStyles.add(mappedFillStyleId!)
      const mappedFillStyle = after.designSystem?.styles[mappedFillStyleId!]
      expect((mappedFillStyle?.value as Array<{ sourceNodeId?: string }>)[0].sourceNodeId).toBe(copiedTileFill.id)

      const mappedStrokeStyleId = (copiedInst.instance?.overrides[boxChild.id]?.styleRefs as Record<string, string>)?.fills
      expect(mappedStrokeStyleId).toBeTruthy()
      expect(seenStrokeStyles.has(mappedStrokeStyleId!)).toBe(false)
      seenStrokeStyles.add(mappedStrokeStyleId!)
      const mappedStrokeStyle = after.designSystem?.styles[mappedStrokeStyleId!]
      expect(mappedStrokeStyle?.strokes?.[0].paint.sourceNodeId).toBe(copiedTileStroke.id)
    }

    // Verify real WASM engine loads, renders, and exports cleanly
    const engine = new VectorEngine()
    try {
      engine.load_document(JSON.stringify(after))
      const rgba = engine.render_rgba(JSON.stringify({
        pageId: after.pages[0].id,
        width: 120,
        height: 120,
        view: { x: 0, y: 0, zoom: 1 },
        transparent: true,
        grid: false,
        rasterProfile: 'analytic',
      }))
      expect(rgba.length).toBe(120 * 120 * 4)
    } finally {
      engine.free()
    }
    const [relaxedBytes] = export_fig_relaxed_report_json(JSON.stringify(after))
    expect(relaxedBytes.length).toBeGreaterThan(0)

    editor.undo()
    expect(editor.state.doc).toEqual(afterFirst)
    editor.redo()
    expect(Object.keys(editor.state.doc.nodes)).toHaveLength(Object.keys(after.nodes).length)
    expect(JSON.stringify(source)).toBe(sourceSnapshot)
  } finally {
    editor.dispose()
  }
})
