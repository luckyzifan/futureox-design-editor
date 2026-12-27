// @vitest-environment jsdom
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { initializePicking } from './kernel/picking'
import { createMeshPreset, resizeMeshGradient, type MeshGradient } from './mesh-gradient'
import { MeshGradientEditor } from './MeshGradientEditor'
import { blank, node, validateDocument } from './model'

let mounted: { host: HTMLDivElement; root: Root } | null = null
const editors: Editor[] = []

function mount(element: ReactElement) {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  if (mounted) {
    act(() => mounted!.root.unmount())
    mounted.host.remove()
  }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  act(() => root.render(element))
  mounted = { host, root }
  return { host, root }
}

function mockPadRect(pad: HTMLElement) {
  pad.getBoundingClientRect = () => ({
    left: 0,
    top: 0,
    width: 100,
    height: 100,
    right: 100,
    bottom: 100,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  })
}

function pointerEvent(type: string, init: { pointerId?: number; button?: number; clientX?: number; clientY?: number }) {
  const EventCtor = typeof PointerEvent !== 'undefined' ? PointerEvent : MouseEvent
  const event = new EventCtor(type, {
    bubbles: true,
    cancelable: true,
    button: init.button ?? 0,
    clientX: init.clientX ?? 0,
    clientY: init.clientY ?? 0,
  })
  Object.defineProperty(event, 'pointerId', { value: init.pointerId ?? 1 })
  Object.defineProperty(event, 'isPrimary', { value: true })
  return event
}

beforeAll(async () => {
  await initializePicking({
    wasm: readFileSync(resolve(process.cwd(), 'public/kernel/design_kernel_bg.wasm')),
    font: readFileSync(resolve(process.cwd(), 'public/fonts/NotoSansSC.ttf')),
  })
})

afterEach(() => {
  if (mounted) {
    act(() => mounted!.root.unmount())
    mounted.host.remove()
    mounted = null
  }
  while (editors.length) editors.pop()?.dispose()
  interfacePreference.reset()
})

describe('#7514 MeshGradientEditor lock/readOnly preview guards and 4x4 preset detection', () => {
  test('blocks transient canvas previews and mutations when dragging vertices on locked or readOnly layers', () => {
    const doc = blank('Mesh Lock Guard')
    doc.schemaVersion = 38
    const lockedRect = node('rectangle', 0, 0, 120, 120)
    lockedRect.locked = true
    const lockedMesh = createMeshPreset('aurora')
    lockedRect.fills = [{
      id: 'mesh-locked',
      kind: 'mesh',
      color: '#4f46e5',
      opacity: 1,
      angle: 0,
      stops: [],
      fit: 'cover',
      visible: true,
      blend: 'normal',
      mesh: lockedMesh,
    }]

    const unlockedRect = node('rectangle', 160, 0, 120, 120)
    const unlockedMesh = createMeshPreset('ocean')
    unlockedRect.fills = [{
      id: 'mesh-ro',
      kind: 'mesh',
      color: '#0f172a',
      opacity: 1,
      angle: 0,
      stops: [],
      fit: 'cover',
      visible: true,
      blend: 'normal',
      mesh: unlockedMesh,
    }]

    doc.nodes[lockedRect.id] = lockedRect
    doc.nodes[unlockedRect.id] = unlockedRect
    doc.pages[0].children = [lockedRect.id, unlockedRect.id]

    const editor = new Editor(validateDocument(doc))
    editors.push(editor)

    // 1. Locked layer in Sketch mode (Figma mode preserves inspector editability per #8178)
    interfacePreference.set({ uiMode: 'sketch' })
    editor.select([lockedRect.id])
    const onChangeLocked = vi.fn()
    const viewLocked = mount(
      <MeshGradientEditor
        editor={editor}
        nodeId={lockedRect.id}
        channel="fill"
        paintId="mesh-locked"
        mesh={editor.state.doc.nodes[lockedRect.id].fills[0].mesh}
        onChange={onChangeLocked}
      />,
    )
    const lockedPad = viewLocked.host.querySelector<HTMLElement>('[data-testid="mesh-gradient-pad"]')!
    mockPadRect(lockedPad)
    const lockedHandle = viewLocked.host.querySelector<HTMLButtonElement>('[data-mesh-point="0"]')!
    expect(lockedHandle.disabled).toBe(true)
    const beforePt = { ...editor.state.doc.nodes[lockedRect.id].fills[0].mesh!.points[0] }

    act(() => {
      lockedHandle.dispatchEvent(pointerEvent('pointerdown', { pointerId: 1, clientX: 0, clientY: 0 }))
      lockedPad.dispatchEvent(pointerEvent('pointermove', { pointerId: 1, clientX: 50, clientY: 50 }))
    })
    expect(editor.transientPreviewActive).toBe(false)
    expect(editor.state.doc.nodes[lockedRect.id].fills[0].mesh!.points[0]).toEqual(beforePt)
    act(() => {
      lockedPad.dispatchEvent(pointerEvent('pointerup', { pointerId: 1, clientX: 50, clientY: 50 }))
    })
    expect(onChangeLocked).not.toHaveBeenCalled()

    // 2. editor.readOnly === true on unlocked layer
    editor.select([unlockedRect.id])
    editor.setMutationRestriction('Read-only document')
    const onChangeRo = vi.fn()
    const viewRo = mount(
      <MeshGradientEditor
        editor={editor}
        nodeId={unlockedRect.id}
        channel="fill"
        paintId="mesh-ro"
        mesh={editor.state.doc.nodes[unlockedRect.id].fills[0].mesh}
        onChange={onChangeRo}
      />,
    )
    const roPad = viewRo.host.querySelector<HTMLElement>('[data-testid="mesh-gradient-pad"]')!
    mockPadRect(roPad)
    const roHandle = viewRo.host.querySelector<HTMLButtonElement>('[data-mesh-point="0"]')!
    expect(roHandle.disabled).toBe(true)
    const beforeRoPt = { ...editor.state.doc.nodes[unlockedRect.id].fills[0].mesh!.points[0] }

    act(() => {
      roHandle.dispatchEvent(pointerEvent('pointerdown', { pointerId: 2, clientX: 0, clientY: 0 }))
      roPad.dispatchEvent(pointerEvent('pointermove', { pointerId: 2, clientX: 60, clientY: 40 }))
    })
    expect(editor.transientPreviewActive).toBe(false)
    expect(editor.state.doc.nodes[unlockedRect.id].fills[0].mesh!.points[0]).toEqual(beforeRoPt)
    act(() => {
      roPad.dispatchEvent(pointerEvent('pointerup', { pointerId: 2, clientX: 60, clientY: 40 }))
    })
    expect(onChangeRo).not.toHaveBeenCalled()
  })

  test('preserves preset aria-pressed highlight on a 4x4 mesh after prop cloning/re-render and clears it once edited', () => {
    const initial4x4 = resizeMeshGradient(createMeshPreset('aurora'), 4, 4)
    let latest: MeshGradient = initial4x4
    const onChange = vi.fn((next: MeshGradient) => {
      latest = next
    })
    const { host, root } = mount(
      <MeshGradientEditor mesh={initial4x4} nodeId="mesh-node" paintId="mesh-fill" onChange={onChange} />,
    )
    expect(host.querySelector('[data-mesh-preset="aurora"]')?.getAttribute('aria-pressed')).toBe('true')

    const sunsetButton = host.querySelector<HTMLButtonElement>('[data-mesh-preset="sunset"]')!
    act(() => { sunsetButton.click() })
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(latest.rows).toBe(4)
    expect(latest.columns).toBe(4)

    // Re-render with a fresh structuredClone of the 4x4 Sunset mesh (simulating undo/redo/doc refresh)
    const clonedSunset = structuredClone(latest)
    act(() => {
      root.render(
        <MeshGradientEditor mesh={clonedSunset} nodeId="mesh-node" paintId="mesh-fill" onChange={onChange} />,
      )
    })
    expect(host.querySelector('[data-mesh-preset="sunset"]')?.getAttribute('aria-pressed')).toBe('true')
    expect(host.querySelector('[data-mesh-preset="aurora"]')?.getAttribute('aria-pressed')).toBe('false')

    // Editing a vertex breaks preset equivalence -> aria-pressed drops to false
    const edited = structuredClone(clonedSunset)
    edited.points[0].x = 0.2
    act(() => {
      root.render(
        <MeshGradientEditor mesh={edited} nodeId="mesh-node" paintId="mesh-fill" onChange={onChange} />,
      )
    })
    expect(host.querySelector('[data-mesh-preset="sunset"]')?.getAttribute('aria-pressed')).toBe('false')
  })
})

test('#7761 focusable mesh handles support fine/coarse keyboard changes and reject a busy editor',()=>{
  const doc=blank()
  const rect=node('rectangle')
  doc.nodes[rect.id]=rect
  doc.pages[0].children=[rect.id]
  const editor=new Editor(doc)
  editors.push(editor)
  const mesh=createMeshPreset('aurora')
  const change=vi.fn()
  const view=mount(<MeshGradientEditor editor={editor} nodeId={rect.id} mesh={mesh} onChange={change}/>)
  const point=view.host.querySelector<HTMLButtonElement>('[data-mesh-point="0"]')!
  act(()=>{point.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}))})
  expect(change.mock.calls.at(-1)?.[0].points[0].x).toBeCloseTo(mesh.points[0].x+.01)
  act(()=>{point.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,shiftKey:true}))})
  expect(change.mock.calls.at(-1)?.[0].points[0].y).toBeCloseTo(mesh.points[0].y+.1)
  act(()=>{editor.begin('Other gesture')})
  act(()=>{view.host.querySelector<HTMLButtonElement>('[data-mesh-preset="ocean"]')!.click()})
  expect(change).toHaveBeenCalledTimes(2)
  act(()=>{editor.cancel();editor.set({busy:true})})
  expect(point.disabled).toBe(true)
})
