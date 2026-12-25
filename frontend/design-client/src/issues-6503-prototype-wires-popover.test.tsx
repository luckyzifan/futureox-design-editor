// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { CanvasPrototypeInteractionPopover } from './CanvasPrototypeInteractionPopover'
import { PrototypeWire } from './PrototypeWire'
import { canvasStatusLabel } from './canvas-status-label'
import { prototypeLinks, resolveSelectedPrototypeInteraction } from './canvas-navigation'
import { Editor } from './engine'
import { scene } from './geometry'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'
import { translateProfessional } from './professional-dialog-messages'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root | undefined
let editor: Editor | undefined

beforeEach(() => {
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  if (!HTMLElement.prototype.setPointerCapture) {
    Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', { configurable: true, value: () => {} })
  }
  if (!HTMLElement.prototype.releasePointerCapture) {
    Object.defineProperty(HTMLElement.prototype, 'releasePointerCapture', { configurable: true, value: () => {} })
  }
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = undefined
  editor?.dispose()
  editor = undefined
  host.remove()
  document.body.replaceChildren()
  interfacePreference.reset()
})

function variantWireFixture() {
  const doc = blank('Prototype wires #6503')
  doc.schemaVersion = 39
  const set = node('section', 0, 0, 260, 140)
  set.name = 'ToggleSet'
  set.componentSet = true
  const stateA = node('frame', 20, 20, 100, 100)
  stateA.name = 'State=A'
  stateA.component = { variants: { State: 'A' }, properties: {} }
  const stateB = node('frame', 140, 20, 100, 100)
  stateB.name = 'State=B'
  stateB.component = { variants: { State: 'B' }, properties: {} }
  set.children = [stateA.id, stateB.id]

  const otherSet = node('section', 0, 200, 140, 140)
  otherSet.name = 'OtherSet'
  otherSet.componentSet = true
  const stateX = node('frame', 20, 20, 100, 100)
  stateX.name = 'State=X'
  stateX.component = { variants: { State: 'X' }, properties: {} }
  otherSet.children = [stateX.id]

  const detail = node('frame', 340, 20, 160, 160)
  detail.name = 'Detail'
  const detailChild = node('rectangle', 10, 10, 40, 40)
  detailChild.name = 'DetailChild'
  detail.children = [detailChild.id]

  const button = node('rectangle', 10, 10, 60, 30)
  button.name = 'CTA'
  const home = node('frame', 560, 20, 160, 160)
  home.name = 'Home'
  home.children = [button.id]

  for (const item of [set, stateA, stateB, otherSet, stateX, detail, detailChild, home, button]) {
    doc.nodes[item.id] = item
  }
  doc.pages[0].children = [set.id, otherSet.id, detail.id, home.id]
  return { doc, set, stateA, stateB, otherSet, stateX, detail, detailChild, home, button }
}

function chooseAppSelect(ariaLabel: string, value: string) {
  const trigger = host.querySelector<HTMLButtonElement>(`button[role="combobox"][aria-label="${ariaLabel}"]`)
  expect(trigger).not.toBeNull()
  act(() => { trigger?.click() })
  const option = document.querySelector<HTMLButtonElement>(`[role="listbox"] [role="option"][data-value="${value}"]`)
  expect(option).not.toBeNull()
  act(() => { option?.click() })
}

function dispatchPointer(target: EventTarget, type: string, clientX: number, clientY: number) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY, button: 0 })
  Object.defineProperties(event, {
    pointerId: { value: 11 },
    isPrimary: { value: true },
    pointerType: { value: 'mouse' },
  })
  target.dispatchEvent(event)
  return event
}

describe('#6503 prototype interaction popover and canvas wires', () => {
  test('switching navigate -> change-to on a component variant retargets to a sibling variant cleanly without error bounce', async () => {
    const { doc, stateA, stateB, detail } = variantWireFixture()
    doc.prototype = {
      interactions: {
        [stateA.id]: [{
          trigger: 'click',
          actions: [{ kind: 'navigate', target: detail.id, transitionStyle: 'slide-left', durationMs: 300 }],
        }],
      },
    }
    editor = new Editor(doc)
    const link = {
      id: `${stateA.id}:0:0`,
      sourceId: stateA.id,
      targetId: detail.id,
      from: { x: 120, y: 70 },
      to: { x: 340, y: 100 },
      c1: { x: 180, y: 70 },
      c2: { x: 280, y: 100 },
      offPage: false,
    }
    const renderPopover = async () => {
      const interaction = editor!.state.doc.prototype!.interactions[stateA.id][0]
      await act(async () => {
        root?.render(
          <CanvasPrototypeInteractionPopover
            editor={editor!}
            link={link}
            interaction={interaction}
            action={interaction.actions[0]}
            sourceId={stateA.id}
            eventIdx={0}
            actionIdx={0}
            document={editor!.state.doc}
            displayView={{ x: 0, y: 0, zoom: 1 }}
            size={{ width: 1200, height: 800 }}
            uiMode="figma"
            rulers={false}
            locale="zh-CN"
            onClose={() => {}}
          />,
        )
      })
    }

    await renderPopover()
    chooseAppSelect('动作', 'change-to')
    await renderPopover()

    const changed = editor.state.doc.prototype?.interactions[stateA.id]?.[0]?.actions[0]
    expect(changed?.kind).toBe('change-to')
    expect(changed?.target).toBe(stateB.id)
    expect(changed?.transitionStyle).toBeUndefined()
    expect(editor.state.message).not.toContain('Prototype change-to destination must be a component')
    expect(host.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="动作"]')?.dataset.value).toBe('change-to')

    // Switching back from change-to to navigate retargets cleanly to a page frame.
    chooseAppSelect('动作', 'navigate')
    await renderPopover()
    const reverted = editor.state.doc.prototype?.interactions[stateA.id]?.[0]?.actions[0]
    expect(reverted?.kind).toBe('navigate')
    expect([detail.id, editor.state.doc.pages[0].children[3]]).toContain(reverted?.target)
  })

  test('switching navigate -> scroll-to drops incompatible external frame target and validation errors localize cleanly', async () => {
    const { doc, detail, home, button } = variantWireFixture()
    doc.prototype = {
      interactions: {
        [home.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: detail.id }] }],
      },
    }
    editor = new Editor(doc)
    const link = {
      id: `${home.id}:0:0`,
      sourceId: home.id,
      targetId: detail.id,
      from: { x: 720, y: 100 },
      to: { x: 340, y: 100 },
      c1: { x: 640, y: 100 },
      c2: { x: 420, y: 100 },
      offPage: false,
    }
    const renderPopover = async () => {
      const interaction = editor!.state.doc.prototype!.interactions[home.id][0]
      await act(async () => {
        root?.render(
          <CanvasPrototypeInteractionPopover
            editor={editor!}
            link={link}
            interaction={interaction}
            action={interaction.actions[0]}
            sourceId={home.id}
            eventIdx={0}
            actionIdx={0}
            document={editor!.state.doc}
            displayView={{ x: 0, y: 0, zoom: 1 }}
            size={{ width: 1200, height: 800 }}
            uiMode="figma"
            rulers={false}
            locale="zh-CN"
            onClose={() => {}}
          />,
        )
      })
    }

    await renderPopover()
    chooseAppSelect('动作', 'scroll-to')
    await renderPopover()
    expect(editor.state.doc.prototype?.interactions[home.id]?.[0]?.actions[0]).toMatchObject({
      kind: 'scroll-to',
      target: button.id,
    })

    // Non-component frame attempting change-to fails atomically with a localized Chinese status label.
    chooseAppSelect('动作', 'change-to')
    expect(editor.state.doc.prototype?.interactions[home.id]?.[0]?.actions[0]?.kind).toBe('scroll-to')
    expect(canvasStatusLabel(editor.state.message)).toBe('无法应用交互：未找到有效的原型目标')
    expect(translateProfessional(canvasStatusLabel(editor.state.message), 'en')).toBe('Action target not found')
    expect(canvasStatusLabel('Prototype change-to destination must be a component')).toBe('无法切换变体：目标必须是组件变体')
    expect(translateProfessional(canvasStatusLabel('Prototype change-to destination must be a component'), 'en')).toBe('Prototype change-to destination must be a component')
  })

  test('re-dragging a change-to wire head onto a regular frame or different set switches to navigate, and dragging back onto a sibling variant switches to change-to', async () => {
    const { doc, stateA, stateB, stateX, detail } = variantWireFixture()
    doc.prototype = {
      interactions: {
        [stateA.id]: [{
          trigger: 'click',
          actions: [{ kind: 'change-to', target: stateB.id, transitionStyle: 'dissolve' }],
        }],
      },
    }
    editor = new Editor(doc)
    editor.select([stateA.id])
    const linked = vi.fn()
    const renderWire = async () => {
      const entries = scene(editor!.state.doc, editor!.state.page)
      await act(async () => {
        root?.render(
          <PrototypeWire
            editor={editor!}
            entries={entries}
            view={{ x: 0, y: 0, zoom: 1 }}
            locale="zh-CN"
            onWireLinked={linked}
          />,
        )
      })
    }

    await renderWire()
    const wireLayer = host.querySelector<HTMLDivElement>('.prototype-wire-layer')
    expect(wireLayer).not.toBeNull()
    vi.spyOn(wireLayer!, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1200, 800))

    // Drag change-to arrow head from State=B onto regular frame Detail (center at 420, 100).
    const headToDetail = host.querySelector<HTMLButtonElement>('[data-testid="prototype-wire-head"]')
    expect(headToDetail).not.toBeNull()
    await act(async () => {
      dispatchPointer(headToDetail!, 'pointerdown', 140, 70)
      dispatchPointer(headToDetail!, 'pointermove', 420, 100)
      dispatchPointer(headToDetail!, 'pointerup', 420, 100)
    })
    expect(editor.state.doc.prototype?.interactions[stateA.id]?.[0]?.actions[0]).toMatchObject({
      kind: 'navigate',
      target: detail.id,
      transitionStyle: 'dissolve',
    })
    expect(linked).toHaveBeenLastCalledWith(stateA.id, 0, 0)

    // Convert to overlay with directional transition, then drag head back to sibling variant State=B (center 190, 70).
    editor.change('Setup overlay directional', draft => {
      draft.prototype!.interactions[stateA.id][0].actions[0] = {
        kind: 'overlay',
        target: detail.id,
        transitionStyle: 'slide-left',
        overlayPosition: { origin: 'center', padding: 0, background: true },
      }
    })
    await renderWire()
    const headBackToVariant = host.querySelector<HTMLButtonElement>('[data-testid="prototype-wire-head"]')
    expect(headBackToVariant).not.toBeNull()
    await act(async () => {
      dispatchPointer(headBackToVariant!, 'pointerdown', 340, 100)
      dispatchPointer(headBackToVariant!, 'pointermove', 190, 70)
      dispatchPointer(headBackToVariant!, 'pointerup', 190, 70)
    })
    const backToVariant = editor.state.doc.prototype?.interactions[stateA.id]?.[0]?.actions[0]
    expect(backToVariant?.kind).toBe('change-to')
    expect(backToVariant?.target).toBe(stateB.id)
    expect(backToVariant?.overlayPosition).toBeUndefined()
    expect(backToVariant?.transitionStyle).toBeUndefined()

    // Per #6669, variants in a DIFFERENT component set (State=X, center 70, 270) are excluded wire targets,
    // so dropping a wire head there disconnects rather than linking across component sets.
    await renderWire()
    const headToOtherSet = host.querySelector<HTMLButtonElement>('[data-testid="prototype-wire-head"]')
    expect(headToOtherSet).not.toBeNull()
    await act(async () => {
      dispatchPointer(headToOtherSet!, 'pointerdown', 140, 70)
      dispatchPointer(headToOtherSet!, 'pointermove', 70, 270)
      dispatchPointer(headToOtherSet!, 'pointerup', 70, 270)
    })
    expect(editor.state.doc.prototype?.interactions[stateA.id]).toBeUndefined()
  })

  test('choosing Open URL or Back from the + wire menu immediately invokes onWireLinked and resolves for the interaction popover', async () => {
    const { doc, button } = variantWireFixture()
    editor = new Editor(doc)
    editor.select([button.id])
    const linked = vi.fn()
    const renderWire = async () => {
      const entries = scene(editor!.state.doc, editor!.state.page)
      await act(async () => {
        root?.render(
          <PrototypeWire
            editor={editor!}
            entries={entries}
            view={{ x: 0, y: 0, zoom: 1 }}
            locale="zh-CN"
            onWireLinked={linked}
          />,
        )
      })
    }

    const pickFromPlusMenu = async (value: string) => {
      await renderWire()
      const handle = host.querySelector<HTMLButtonElement>('[data-testid="prototype-wire-handle"]')
      expect(handle).not.toBeNull()
      await act(async () => { handle?.click() })
      const choice = host.querySelector<HTMLButtonElement>('.prototype-wire-choice [role="combobox"]')
      expect(choice).not.toBeNull()
      await act(async () => { choice?.click() })
      const option = document.querySelector<HTMLButtonElement>(`[role="listbox"] [role="option"][data-value="${value}"]`)
      expect(option).not.toBeNull()
      await act(async () => { option?.click() })
    }

    await pickFromPlusMenu('__url__')
    expect(linked).toHaveBeenCalledWith(button.id, 0, 0)
    expect(editor.state.doc.prototype?.interactions[button.id]?.[0]?.actions[0]).toMatchObject({
      kind: 'open-link',
      url: 'https://example.com',
      openInNewTab: true,
    })
    const entriesAfterUrl = scene(editor.state.doc, editor.state.page)
    const resolvedUrl = resolveSelectedPrototypeInteraction(
      editor.state.doc,
      entriesAfterUrl,
      prototypeLinks(editor.state.doc, editor.state.page, entriesAfterUrl, true),
      `${button.id}:0:0`,
      true,
    )
    expect(resolvedUrl?.action.kind).toBe('open-link')
    expect(resolvedUrl?.sourceId).toBe(button.id)

    await pickFromPlusMenu('__back__')
    expect(linked).toHaveBeenCalledWith(button.id, 1, 0)
    expect(editor.state.doc.prototype?.interactions[button.id]?.[1]?.actions[0]).toMatchObject({
      kind: 'back',
      transitionStyle: 'none',
    })
    const entriesAfterBack = scene(editor.state.doc, editor.state.page)
    const resolvedBack = resolveSelectedPrototypeInteraction(
      editor.state.doc,
      entriesAfterBack,
      prototypeLinks(editor.state.doc, editor.state.page, entriesAfterBack, true),
      `${button.id}:1:0`,
      true,
    )
    expect(resolvedBack?.action.kind).toBe('back')
  })
})
