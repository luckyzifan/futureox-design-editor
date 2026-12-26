// @vitest-environment jsdom
import React, { act, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { installCanvasGestureDom } from './canvas-gesture-test-dom'

vi.mock('./kernel/client', async original => {
  const actual = await original<typeof import('./kernel/client')>()
  return {
    ...actual,
    backendPreference: () => 'cpu',
    renderExecutionPolicy: {
      ...actual.renderExecutionPolicy,
      desktopDisplay: false,
      desktopFullMath: true,
      cpuOnly: true,
      hdrCompositing: false,
    },
  }
})

const surfaceState = vi.hoisted(() => ({ presented: false }))
vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        if (surfaceState.presented) return
        surfaceState.presented = true
        props.onPresentation?.({
          ...props,
          epoch: props.presentationEpoch ?? 0,
          pixelRatio: 1,
          managed: false,
          preview: false,
          computeBackend: 'cpu',
        })
      }, [props])
      return <div className="kernel-presentation" data-presentation-ready="true" />
    },
  }
})

import { Canvas } from './Canvas'
import { CanvasContextMenu } from './CanvasContextMenu'
import { CanvasGuides } from './CanvasGuides'
import { Layers } from './Layers'
import { ScaleInspector } from './ScaleInspector'
import { ViewControls } from './ViewControls'
import { KeyboardProfileSettings } from './KeyboardProfileSettings'
import {
  canvasContentPixelAt,
  canvasContentPixelGrid,
  canvasPixelAt,
  canvasPixelGrid,
  useCanvasColorPicker,
} from './canvas-color-picker'
import {
  constrainShiftMoveDelta,
  dragPixelSnapEnabled,
  resolveConstrainedMoveSnap,
} from './canvas-drag-constrain'
import {
  isIgnoreConstraintsResizeModifier,
  resizeGestureArgs,
  resizeGestureKeepAspect,
  resolveFrameResizePatches,
} from './canvas-gesture-resize'
import { handleCanvasHandleDoubleClick, recordCanvasHandleTap } from './canvas-handle-double-click'
import { canvasContextItems } from './canvas-menu-model'
import { commandSearchEntries } from './command-search'
import { dispatchEditorCommand } from './editor-commands'
import { dispatchEditorShortcut } from './editor-shortcuts'
import { Editor } from './engine'
import { apply, scene } from './geometry'
import { interfacePreference } from './interface-preference'
import { registerContentPlane } from './kernel/content-plane'
import { initializePicking } from './kernel/picking'
import { blank, blankForLocale, defaultLayout, defaultSizing, node, paint, uid, type DesignDocument, type DesignNode } from './model'
import { PendingEditContext } from './pending-edit-context'
import {
  OPTIONAL_SHORTCUT_COMMANDS,
  resolveShortcut,
  shortcutLabel,
  type ShortcutContext,
} from './shortcut-profiles'
import { shortcutPreference } from './shortcut-preference'
import { withShortcutOverrides } from './shortcut-overrides'
import {
  computeScrubbyZoomCamera,
  hasScrubbyZoomActivated,
  resolveCanvasZoomRelease,
  scrubbyZoomFactor,
  updateCanvasZoomDrag,
} from './sketch-scrubby-zoom'
import { stepVectorEditAnchor } from './vector-multi-edit'
import { vectorVertexKey } from './vector-vertex-key'
import {
  isVectorVertexScaleActive,
  scaleNetworkVertices,
  scaleSelectedVectorVertices,
  selectedVectorScaleFrame,
  subpathVertexIds,
} from './vector-vertex-scale'

let dom: ReturnType<typeof installCanvasGestureDom>['dom']
let frames: Map<number, FrameRequestCallback>
let root: Root
let mount: HTMLDivElement
let editor: Editor
let consoleErrors: unknown[][]

beforeEach(async () => {
  surfaceState.presented = false
  ;({ dom, frames } = installCanvasGestureDom())
  consoleErrors = []
  const origError = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => {
    consoleErrors.push(args)
    origError(...args)
  })
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  shortcutPreference.set('figma-like')
  await initializePicking()
  editor = new Editor(blank())
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => {
    root.unmount()
  })
  editor.dispose()
  interfacePreference.reset()
  document.body.replaceChildren()
  dom.window.close()
  vi.useRealTimers()
  vi.restoreAllMocks()
  expect(consoleErrors).toEqual([])
})

function modernBlank(): DesignDocument {
  const doc = blank()
  doc.schemaVersion = 44
  return doc
}

function addNodes(doc: DesignDocument, ...items: DesignNode[]) {
  const page = doc.pages[0]
  for (const item of items) {
    doc.nodes[item.id] = item
    page.children.push(item.id)
  }
  return doc
}

function addChild(doc: DesignDocument, parent: DesignNode, child: DesignNode) {
  doc.nodes[child.id] = child
  parent.children.push(child.id)
  return child
}

function pointerEvent(
  type: string,
  x: number,
  y: number,
  options: MouseEventInit = {},
  target: Element,
  pointerId = 11,
) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    button: 0,
    ...options,
  })
  Object.defineProperties(event, {
    pointerId: { value: pointerId },
    isPrimary: { value: true },
    pointerType: { value: 'mouse' },
  })
  target.dispatchEvent(event)
  return event
}

async function flushFrames() {
  await act(async () => {
    const batch = [...frames.values()]
    frames.clear()
    for (const cb of batch) cb(performance.now())
  })
}

function nodeWorldBounds(doc: DesignDocument, id: string) {
  return scene(doc, doc.pages[0].id).find(entry => entry.id === id)?.bounds
}

async function mountCanvas(doc: DesignDocument, select: string[] = [], extra: Partial<Editor['state']> = {}) {
  surfaceState.presented = false
  editor.load(doc)
  if (select.length) editor.select(select)
  editor.set({
    view: { x: 0, y: 0, zoom: 1 },
    snap: false,
    snapPixels: false,
    ...extra,
  })
  await act(async () => {
    root.render(<Canvas editor={editor} />)
  })
  await flushFrames()
  const canvasHost = mount.querySelector<HTMLElement>('[data-testid="canvas"]')
  if (!canvasHost) throw new Error('canvas host not mounted')
  return canvasHost
}

function makeVectorNode(name: string, x: number, y: number): DesignNode {
  const vec = node('vector', x, y, 100, 100)
  vec.name = name
  vec.network = {
    vertices: [
      { id: 'v0', x: 0, y: 0 },
      { id: 'v1', x: 40, y: 0 },
      { id: 'v2', x: 40, y: 40 },
      { id: 'v3', x: 0, y: 40 },
      // Second disconnected subpath
      { id: 'v4', x: 60, y: 60 },
      { id: 'v5', x: 100, y: 60 },
      { id: 'v6', x: 100, y: 100 },
    ],
    edges: [
      { id: 'e0', from: 'v0', to: 'v1', c1: { x: 10, y: -10 }, c2: { x: 30, y: -10 } },
      { id: 'e1', from: 'v1', to: 'v2' },
      { id: 'e2', from: 'v2', to: 'v3' },
      { id: 'e3', from: 'v3', to: 'v0' },
      { id: 'e4', from: 'v4', to: 'v5' },
      { id: 'e5', from: 'v5', to: 'v6' },
      { id: 'e6', from: 'v6', to: 'v4' },
    ],
    fillRule: 'nonzero',
  }
  return vec
}

describe('Issue #6759 Section I — Figma Canvas Operations, Zoom, Vector Scale & Display P3 Eyedropper', () => {
  test('I.1: Cmd (macOS) / Ctrl (Win/Linux) while resizing a Figma frame ignores child constraints without breaking Sketch or Win/Linux Ctrl+Shift', async () => {
    expect(isIgnoreConstraintsResizeModifier({ metaKey: true, ctrlKey: false }, 'mac')).toBe(true)
    expect(isIgnoreConstraintsResizeModifier({ metaKey: false, ctrlKey: true }, 'mac')).toBe(false)
    expect(isIgnoreConstraintsResizeModifier({ metaKey: false, ctrlKey: true }, 'windows')).toBe(true)
    expect(isIgnoreConstraintsResizeModifier({ metaKey: false, ctrlKey: true }, 'linux')).toBe(true)
    expect(isIgnoreConstraintsResizeModifier({ metaKey: true, ctrlKey: false }, 'windows')).toBe(false)

    // Win/Linux Ctrl+Shift on a frame preserves proportional aspect lock while ignoring constraints.
    expect(resizeGestureKeepAspect(
      { kind: 'resize', commandCropFrame: 'frame-1' },
      { shiftKey: true, ctrlKey: true, metaKey: false },
      false,
      'windows',
    )).toBe(true)
    // macOS Ctrl still unlocks aspect lock when not ignoring constraints.
    expect(resizeGestureKeepAspect(
      { kind: 'resize', commandCropFrame: 'frame-1' },
      { shiftKey: true, ctrlKey: true, metaKey: false },
      false,
      'mac',
    )).toBe(false)

    const doc = modernBlank()
    const frame = node('frame', 100, 100, 200, 160)
    const childEnd = node('rectangle', 140, 100, 40, 40)
    childEnd.constraints = { horizontal: 'end', vertical: 'end' }
    const childStretch = node('rectangle', 20, 20, 160, 120)
    childStretch.constraints = { horizontal: 'stretch', vertical: 'stretch' }
    const childScale = node('rectangle', 40, 40, 60, 40)
    childScale.constraints = { horizontal: 'scale', vertical: 'scale' }
    addNodes(doc, frame)
    addChild(doc, frame, childEnd)
    addChild(doc, frame, childStretch)
    addChild(doc, frame, childScale)

    const beforeEnd = nodeWorldBounds(doc, childEnd.id)
    const beforeStretch = nodeWorldBounds(doc, childStretch.id)
    const beforeScale = nodeWorldBounds(doc, childScale.id)

    // Pure patch check: Windows Ctrl+resize from top-left shifts frame origin & size while preserving all child world bounds.
    const nextTransform: [number, number, number, number, number, number] = [1, 0, 0, 1, 60, 80]
    const winPatches = resolveFrameResizePatches(
      doc,
      { kind: 'resize', ids: [frame.id], commandCropFrame: frame.id },
      { [frame.id]: { width: 280, height: 220, transform: nextTransform } },
      'figma',
      { metaKey: false, ctrlKey: true },
      'windows',
    )
    expect(winPatches[childEnd.id]?.transform?.[4]).toBeCloseTo(180, 5)
    expect(winPatches[childEnd.id]?.transform?.[5]).toBeCloseTo(120, 5)
    expect(winPatches[childStretch.id]?.width).toBeUndefined()
    expect(winPatches[childScale.id]?.width).toBeUndefined()

    // Mounted Canvas resize drag with metaKey=true on macOS preserves every child's world bounds.
    const canvasHost = await mountCanvas(doc, [frame.id])
    const seHandle = mount.querySelector<SVGElement>('[data-testid="resize-2"]')
    expect(seHandle).not.toBeNull()
    await act(async () => {
      if (!seHandle) return
      pointerEvent('pointerdown', 300, 260, { metaKey: true }, seHandle)
      pointerEvent('pointermove', 380, 320, { metaKey: true }, canvasHost)
      pointerEvent('pointerup', 380, 320, { metaKey: true }, canvasHost)
    })
    const afterDoc = editor.state.doc
    expect(afterDoc.nodes[frame.id].width).toBeCloseTo(280, 1)
    expect(afterDoc.nodes[frame.id].height).toBeCloseTo(220, 1)
    expect(nodeWorldBounds(afterDoc, childEnd.id)).toEqual(beforeEnd)
    expect(nodeWorldBounds(afterDoc, childStretch.id)).toEqual(beforeStretch)
    expect(nodeWorldBounds(afterDoc, childScale.id)).toEqual(beforeScale)
  })

  test('I.2: Shift+Drag constrains movement to 8-way 0° / 45° / 90° octants', async () => {
    expect(constrainShiftMoveDelta(100, 10, true)).toMatchObject({ dx: 100, dy: 0, diagonal: false, axes: { x: true, y: false } })
    expect(constrainShiftMoveDelta(10, -100, true)).toMatchObject({ dx: 0, dy: -100, diagonal: false, axes: { x: false, y: true } })
    const diagNE = constrainShiftMoveDelta(80, -60, true)
    expect(diagNE.diagonal).toBe(true)
    expect(diagNE.dx).toBeCloseTo(70, 5)
    expect(diagNE.dy).toBeCloseTo(-70, 5)
    const diagSW = constrainShiftMoveDelta(-50, 70, true)
    expect(diagSW.diagonal).toBe(true)
    expect(diagSW.dx).toBeCloseTo(-60, 5)
    expect(diagSW.dy).toBeCloseTo(60, 5)

    const doc = modernBlank()
    const rect = node('rectangle', 50, 50, 40, 40)
    addNodes(doc, rect)
    const canvasHost = await mountCanvas(doc, [rect.id])
    await act(async () => {
      pointerEvent('pointerdown', 70, 70, {}, canvasHost)
      pointerEvent('pointermove', 140, 120, { shiftKey: true }, canvasHost)
      pointerEvent('pointerup', 140, 120, { shiftKey: true }, canvasHost)
    })
    const moved = editor.state.doc.nodes[rect.id]
    expect(moved.transform[4] - 50).toBeCloseTo(moved.transform[5] - 50, 4)
    expect(moved.transform[4] - 50).toBeCloseTo(60, 1)
  })

  test('I.3: Ctrl+Drag pauses pixel grid snapping in addition to object smart guides', async () => {
    expect(dragPixelSnapEnabled(true, false)).toBe(true)
    expect(dragPixelSnapEnabled(true, true)).toBe(false)
    expect(dragPixelSnapEnabled(false, false)).toBe(false)

    // Move snap helper skips both guides and pixel rounding when ctrlKey is true.
    let guideCalled = false
    const moveRes = resolveConstrainedMoveSnap({
      box: { x: 10.25, y: 20.75, width: 40, height: 40 },
      rawDx: 15.3,
      rawDy: 8.4,
      shiftKey: false,
      ctrlKey: true,
      snap: true,
      snapPixels: true,
      zoom: 1,
      snapGuides: () => {
        guideCalled = true
        return { dx: 2, dy: 2, guides: [null, null] }
      },
    })
    expect(guideCalled).toBe(false)
    expect(moveRes.snapped.x).toBeCloseTo(15.3, 5)
    expect(moveRes.snapped.y).toBeCloseTo(8.4, 5)

    // Resize args helper disables pixel snapping when ctrlKey is true.
    const doc = modernBlank()
    const rect = node('rectangle', 10.25, 20.25, 50, 50)
    addNodes(doc, rect)
    editor.load(doc)
    editor.set({ snap: true, snapPixels: true, view: { x: 0, y: 0, zoom: 1 } })
    const argsNoCtrl = resizeGestureArgs(
      editor,
      { kind: 'resize', ids: [rect.id], box: { x: 10.25, y: 20.25, width: 50, height: 50 }, handle: 2, start: { x: 60.25, y: 70.25 }, view: { x: 0, y: 0, zoom: 1 } } as never,
      { shiftKey: false, altKey: false, ctrlKey: false, metaKey: false },
      { x: 90.4, y: 100.6 },
    )
    const argsWithCtrl = resizeGestureArgs(
      editor,
      { kind: 'resize', ids: [rect.id], box: { x: 10.25, y: 20.25, width: 50, height: 50 }, handle: 2, start: { x: 60.25, y: 70.25 }, view: { x: 0, y: 0, zoom: 1 } } as never,
      { shiftKey: false, altKey: false, ctrlKey: true, metaKey: false },
      { x: 90.4, y: 100.6 },
    )
    expect(argsNoCtrl?.[7]).toBe(true)
    expect(argsWithCtrl?.[7]).toBe(false)

    // Mounted Canvas move with snapPixels=true & ctrlKey held during drag retains fractional coordinates.
    const canvasHost = await mountCanvas(doc, [rect.id], { snap: true, snapPixels: true })
    await act(async () => {
      pointerEvent('pointerdown', 30, 40, {}, canvasHost)
      pointerEvent('pointermove', 45.4, 52.6, { ctrlKey: true }, canvasHost)
      pointerEvent('pointerup', 45.4, 52.6, { ctrlKey: true }, canvasHost)
    })
    expect(editor.state.doc.nodes[rect.id].transform[4]).toBeCloseTo(10.25 + 15.4, 3)
    expect(editor.state.doc.nodes[rect.id].transform[5]).toBeCloseTo(20.25 + 12.6, 3)
  })

  test('I.4: Alt/Option + Double-click on Auto Layout child corner handles (0..3) atomically sets both width and height to Fill container', () => {
    const doc = modernBlank()
    const parent = node('frame', 0, 0, 320, 240)
    parent.layout = { ...defaultLayout(), mode: 'horizontal' }
    parent.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
    const child = node('rectangle', 0, 0, 80, 60)
    child.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
    addNodes(doc, parent)
    addChild(doc, parent, child)

    editor.load(doc)
    editor.select([child.id])

    const hostEl = document.createElement('div')
    const targetEl = document.createElement('span')
    hostEl.append(targetEl)
    const runAltDoubleClick = (handle: number) => {
      const dragStub = {
        kind: 'resize', handle, sampledMovement: false, moved: false,
        ids: [child.id], originSelection: [child.id],
        screen: { x: 10, y: 10 }, session: editor.sessionGeneration, page: editor.state.page,
      } as never
      const pointerStub = { button: 0, shiftKey: false, altKey: true, metaKey: false, ctrlKey: false }
      const first = recordCanvasHandleTap(null, dragStub, editor, 'figma', { x: 10, y: 10 }, pointerStub)
      const paired = recordCanvasHandleTap(first, dragStub, editor, 'figma', { x: 10, y: 10 }, pointerStub)
      const dbl = { button: 0, shiftKey: false, altKey: true, metaKey: false, ctrlKey: false, target: targetEl, preventDefault: () => {} } as unknown as React.MouseEvent<HTMLDivElement>
      return handleCanvasHandleDoubleClick({
        tap: paired,
        e: dbl,
        point: { x: 10, y: 10 },
        host: hostEl,
        editor,
        uiMode: 'figma',
        dragActive: false,
        pencilActive: false,
        originVisible: false,
        setOrigin: () => {},
        editSketchAnchors: () => {},
      })
    }

    // Corner handle 0 (top-left) sets both axes to 'fill' in one atomic undoable edit.
    expect(runAltDoubleClick(0)).toBe(true)
    expect(editor.state.doc.nodes[child.id].sizing).toMatchObject({ width: 'fill', height: 'fill' })
    // Figma Hug parent switches to Fixed on both axes so Fill child is well-defined.
    expect(editor.state.doc.nodes[parent.id].sizing).toMatchObject({ width: 'fixed', height: 'fixed' })

    // Single Undo reverts both axes cleanly.
    editor.undo()
    expect(editor.state.doc.nodes[child.id].sizing).toMatchObject({ width: 'fixed', height: 'fixed' })
    expect(editor.state.doc.nodes[parent.id].sizing).toMatchObject({ width: 'hug', height: 'hug' })

    // Corner handle 2 (bottom-right) also fills both axes.
    expect(runAltDoubleClick(2)).toBe(true)
    expect(editor.state.doc.nodes[child.id].sizing).toMatchObject({ width: 'fill', height: 'fill' })

    // Edge handle 5 (east) only sets horizontal axis.
    editor.undo()
    expect(runAltDoubleClick(5)).toBe(true)
    expect(editor.state.doc.nodes[child.id].sizing).toMatchObject({ width: 'fill', height: 'fixed' })
  })

  test('I.5: Zoom to 50% and Zoom to 200% are registered, searchable in Cmd+K (ZH/EN), dispatchable, and bindable in custom shortcuts & ViewControls', async () => {
    expect(OPTIONAL_SHORTCUT_COMMANDS).toContain('zoom-50')
    expect(OPTIONAL_SHORTCUT_COMMANDS).toContain('zoom-200')

    const figmaCtx: ShortcutContext = { profile: 'figma-like', platform: 'mac', uiMode: 'figma' }
    const zhEntries = commandSearchEntries(editor, figmaCtx, 'zh-CN')
    const enEntries = commandSearchEntries(editor, figmaCtx, 'en')
    expect(zhEntries.find(entry => entry.id === 'zoom-50')?.label).toBe('缩放至 50%')
    expect(zhEntries.find(entry => entry.id === 'zoom-200')?.label).toBe('缩放至 200%')
    expect(enEntries.find(entry => entry.id === 'zoom-50')?.label).toBe('Zoom to 50%')
    expect(enEntries.find(entry => entry.id === 'zoom-200')?.label).toBe('Zoom to 200%')

    editor.set({ view: { x: 0, y: 0, zoom: 1 } })
    await dispatchEditorCommand(editor, 'zoom-50')
    expect(editor.state.view.zoom).toBeCloseTo(0.5, 4)
    await dispatchEditorCommand(editor, 'zoom-200')
    expect(editor.state.view.zoom).toBeCloseTo(2, 4)

    // Bind custom shortcuts to zoom-50 and zoom-200 and verify dispatch + KeyboardProfileSettings + ViewControls kbd.
    const overrides = withShortcutOverrides(interfacePreference.getSnapshot().shortcutOverrides, 'figma', {
      'zoom-50': 'Mod+Alt+5',
      'zoom-200': 'Mod+Alt+2',
    })
    interfacePreference.set({ shortcutOverrides: overrides, uiMode: 'figma', locale: 'en' })
    const ctx: ShortcutContext = { profile: 'figma-like', platform: 'mac', uiMode: 'figma' }
    expect(shortcutLabel('zoom-50', ctx)).toBeTruthy()
    expect(shortcutLabel('zoom-200', ctx)).toBeTruthy()

    const key50 = new KeyboardEvent('keydown', { key: '5', code: 'Digit5', metaKey: true, altKey: true, cancelable: true })
    expect(resolveShortcut(key50, ctx)?.command).toBe('zoom-50')
    expect(await dispatchEditorShortcut(editor, key50, ctx)).toBe(true)
    expect(editor.state.view.zoom).toBeCloseTo(0.5, 4)

    const key200 = new KeyboardEvent('keydown', { key: '2', code: 'Digit2', metaKey: true, altKey: true, cancelable: true })
    expect(resolveShortcut(key200, ctx)?.command).toBe('zoom-200')
    expect(await dispatchEditorShortcut(editor, key200, ctx)).toBe(true)
    expect(editor.state.view.zoom).toBeCloseTo(2, 4)

    // KeyboardProfileSettings lists both optional commands so users can bind them.
    await act(async () => {
      root.render(<KeyboardProfileSettings />)
    })
    expect(mount.textContent).toContain('Zoom to 50%')
    expect(mount.textContent).toContain('Zoom to 200%')

    // ViewControls displays the bound shortcut badges next to Zoom to 50% and Zoom to 200%.
    await act(async () => {
      root.render(<ViewControls editor={editor} size={{ width: 800, height: 600 }} fit={() => {}} />)
    })
    const summary = mount.querySelector<HTMLElement>('.view-controls summary')
    await act(async () => {
      summary?.click()
    })
    const presetButtons = [...mount.querySelectorAll<HTMLButtonElement>('.zoom-presets button')]
    const btn50 = presetButtons.find(button => button.textContent?.includes('Zoom to 50%'))
    const btn200 = presetButtons.find(button => button.textContent?.includes('Zoom to 200%'))
    expect(btn50?.querySelector('kbd')?.textContent).toBe(shortcutLabel('zoom-50', ctx))
    expect(btn200?.querySelector('kbd')?.textContent).toBe(shortcutLabel('zoom-200', ctx))
  })

  test('I.6a: Vector edit mode K proportional scale scales selected vertices/subpath & handles without touching unselected subpath', async () => {
    const doc = modernBlank()
    const vec = makeVectorNode('vec-1', 100, 100)
    addNodes(doc, vec)
    editor.load(doc)
    editor.select([vec.id])

    // Verify subpathVertexIds collects only the connected subpath {v0..v3}.
    const subpath = subpathVertexIds(vec.network as NonNullable<DesignNode['network']>, ['v0'])
    expect([...subpath].sort()).toEqual(['v0', 'v1', 'v2', 'v3'])

    // Pure network vertex scaling preserves unselected vertices {v4..v6} and scales incident handles.
    const scaledNet = scaleNetworkVertices(
      vec.network as NonNullable<DesignNode['network']>,
      subpath,
      2,
      { x: 20, y: 20 },
    )
    expect(scaledNet.vertices.find(v => v.id === 'v0')).toEqual({ id: 'v0', x: -20, y: -20 })
    expect(scaledNet.vertices.find(v => v.id === 'v2')).toEqual({ id: 'v2', x: 60, y: 60 })
    expect(scaledNet.edges.find(e => e.id === 'e0')?.c1).toEqual({ x: 0, y: -40 })
    expect(scaledNet.vertices.find(v => v.id === 'v4')).toEqual({ id: 'v4', x: 60, y: 60 })

    // Enter vector edit, select subpath {v0..v3}, switch to Scale tool (K): stays latched!
    editor.set({
      tool: 'vector',
      editingVertex: 'v0',
      editingVertices: ['v0', 'v1', 'v2', 'v3'],
    })
    editor.set({ tool: 'scale' })
    expect(editor.state.tool).toBe('scale')
    expect(editor.state.vectorEditLatched).toBe(true)
    expect(isVectorVertexScaleActive(editor, false)).toBe(true)

    const frame = selectedVectorScaleFrame(editor.state.doc, [vec.id], editor.state.editingVertices, editor.state.editingVertex, false)
    expect(frame?.width).toBeCloseTo(40, 4)
    // The cubic with both handles at y = -10 peaks at y = -7.5.
    expect(frame?.height).toBeCloseTo(47.5, 4)
    expect(frame?.center).toEqual({ x: 120, y: 116.25 })

    // ScaleInspector commits proportional vertex scaling around centroid (anchor 4) and supports single Undo.
    expect(scaleSelectedVectorVertices(editor, 2, 4, false)).toBe(true)
    const afterNode = editor.state.doc.nodes[vec.id]
    const afterNet = afterNode.network
    expect(afterNet).toBeDefined()
    if (afterNet) {
      const worldOf = (vid: string) => {
        const pt = afterNet.vertices.find(v => v.id === vid)
        expect(pt).toBeDefined()
        return pt ? apply(afterNode.transform, pt) : { x: NaN, y: NaN }
      }
      expect(worldOf('v0')).toEqual({ x: 80, y: 83.75 })
      expect(worldOf('v2')).toEqual({ x: 160, y: 163.75 })
      expect(worldOf('v4')).toEqual({ x: 160, y: 160 })
      // Local vertices remain normalized inside [0..width, 0..height] (#7382).
      for (const v of afterNet.vertices) {
        expect(v.x).toBeGreaterThanOrEqual(-1e-6)
        expect(v.y).toBeGreaterThanOrEqual(-1e-6)
        expect(v.x).toBeLessThanOrEqual(afterNode.width + 1e-6)
        expect(v.y).toBeLessThanOrEqual(afterNode.height + 1e-6)
      }
    }

    editor.undo()
    expect(editor.state.doc.nodes[vec.id].network?.vertices.find(v => v.id === 'v0')).toEqual({ id: 'v0', x: 0, y: 0 })

    // ScaleInspector renders selected vertex dimensions.
    await act(async () => {
      root.render(<ScaleInspector editor={editor} />)
    })
    expect(mount.querySelector('.scale-inspector')).not.toBeNull()

    // Mounted Canvas scale-handle drag in vector edit K-mode scales only selected vertices, and Esc exits to 'vector'.
    const canvasHost = await mountCanvas(doc, [vec.id], {
      tool: 'vector',
      editingVertex: 'v0',
      editingVertices: ['v0', 'v1', 'v2', 'v3'],
    })
    await act(async () => {
      editor.set({ tool: 'scale' })
    })
    const seHandle = mount.querySelector<SVGElement>('[data-testid="resize-2"]')
    expect(seHandle).not.toBeNull()
    await act(async () => {
      if (!seHandle) return
      // The true top of the cubic puts the NW anchor at (100, 92.5).
      pointerEvent('pointerdown', 140, 140, {}, seHandle)
      pointerEvent('pointermove', 180, 187.5, {}, canvasHost)
      pointerEvent('pointerup', 180, 187.5, {}, canvasHost)
    })
    const draggedNode = editor.state.doc.nodes[vec.id]
    const draggedNet = draggedNode.network
    expect(draggedNet).toBeDefined()
    if (draggedNet) {
      const worldOf = (vid: string) => {
        const pt = draggedNet.vertices.find(v => v.id === vid)
        expect(pt).toBeDefined()
        return pt ? apply(draggedNode.transform, pt) : { x: NaN, y: NaN }
      }
      expect(worldOf('v0').x).toBeCloseTo(100, 1)
      expect(worldOf('v0').y).toBeCloseTo(107.5, 1)
      expect(worldOf('v2').x).toBeCloseTo(180, 1)
      expect(worldOf('v2').y).toBeCloseTo(187.5, 1)
      // Unselected subpath stays untouched in world space!
      expect(worldOf('v4').x).toBeCloseTo(160, 1)
      expect(worldOf('v4').y).toBeCloseTo(160, 1)
    }

    // Pressing Escape returns from latched K scale back to vector edit tool.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(editor.state.tool).toBe('vector')
  })

  test('I.6b: Multi-layer vector edit Tab / Shift+Tab traverses anchors cleanly across all active vector layers', async () => {
    const doc = modernBlank()
    const vA = node('vector', 0, 0, 40, 40)
    vA.network = {
      vertices: [{ id: 'a0', x: 0, y: 0 }, { id: 'a1', x: 40, y: 0 }],
      edges: [{ id: 'ea0', from: 'a0', to: 'a1' }],
      fillRule: 'nonzero',
    }
    const vB = node('vector', 100, 0, 40, 40)
    vB.network = {
      vertices: [{ id: 'b0', x: 0, y: 0 }, { id: 'b1', x: 40, y: 40 }],
      edges: [{ id: 'eb0', from: 'b0', to: 'b1' }],
      fillRule: 'nonzero',
    }
    const locked = node('vector', 200, 0, 40, 40)
    locked.locked = true
    locked.network = {
      vertices: [{ id: 'l0', x: 0, y: 0 }],
      edges: [],
      fillRule: 'nonzero',
    }
    addNodes(doc, vA, vB, locked)
    const selection = [vA.id, vB.id, locked.id]
    const top = new Set(selection)

    const kA0 = vectorVertexKey(vA.id, 'a0')
    const kA1 = vectorVertexKey(vA.id, 'a1')
    const kB0 = vectorVertexKey(vB.id, 'b0')
    const kB1 = vectorVertexKey(vB.id, 'b1')

    expect(stepVectorEditAnchor(doc, selection, top, null, [], 1, false)).toBe(kA0)
    expect(stepVectorEditAnchor(doc, selection, top, kA0, [kA0], 1, false)).toBe(kA1)
    expect(stepVectorEditAnchor(doc, selection, top, kA1, [kA1], 1, false)).toBe(kB0)
    expect(stepVectorEditAnchor(doc, selection, top, kB0, [kB0], 1, false)).toBe(kB1)
    // Wraps from last anchor of vB back to first anchor of vA (skipping locked layer).
    expect(stepVectorEditAnchor(doc, selection, top, kB1, [kB1], 1, false)).toBe(kA0)
    // Shift+Tab wraps backwards across layers.
    expect(stepVectorEditAnchor(doc, selection, top, kA0, [kA0], -1, false)).toBe(kB1)
    expect(stepVectorEditAnchor(doc, selection, top, kB0, [kB0], -1, false)).toBe(kA1)

    // Mounted Canvas Tab / Shift+Tab advances across vA and vB and clears editingHandle.
    const canvasHost = await mountCanvas(doc, [vA.id, vB.id], {
      tool: 'vector',
      editingVertex: kA1,
      editingVertices: [kA1],
      editingHandle: { nodeId: vA.id, edgeId: 'ea0', control: 'c1' },
    })
    await act(async () => {
      canvasHost.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
    })
    expect(editor.state.editingVertex).toBe(kB0)
    expect(editor.state.editingVertices).toEqual([kB0])
    expect(editor.state.editingHandle).toBeNull()

    await act(async () => {
      canvasHost.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }))
    })
    expect(editor.state.editingVertex).toBe(kA1)
  })

  test('I.7: Eyedropper magnifier preserves native Display P3 wide-gamut readback without sRGB clamping and falls back safely to sRGB', async () => {
    const p3Host = document.createElement('div')
    const p3Canvas = document.createElement('canvas')
    p3Canvas.width = 8
    p3Canvas.height = 8
    p3Canvas.dataset.frameVisible = 'true'
    p3Canvas.dataset.colorSpace = 'display-p3'
    const rect = { left: 0, top: 0, width: 8, height: 8, right: 8, bottom: 8, x: 0, y: 0, toJSON() { return {} } } as DOMRect
    p3Host.getBoundingClientRect = () => rect
    p3Canvas.getBoundingClientRect = () => rect
    for (const el of [p3Canvas, p3Host, document.body, document.documentElement]) el.style.opacity = '1'
    p3Host.append(p3Canvas)
    document.body.append(p3Host)

    const spyCtx = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((function (
      this: HTMLCanvasElement,
      type: string,
      opts?: Record<string, unknown>,
    ) {
      if (type !== '2d') return null
      const requestedP3 = opts?.colorSpace === 'display-p3' || this.dataset.colorSpace === 'display-p3'
      return {
        clearRect: () => {},
        drawImage: () => {},
        getContextAttributes: () => ({ colorSpace: requestedP3 ? 'display-p3' : 'srgb' }),
        getImageData: (_x: number, _y: number, w: number, h: number, settings?: { colorSpace?: string }) => ({
          data: new Uint8ClampedArray(w * h * 4).map((_, idx) => [0, 255, 0, 255][idx % 4]),
          width: w,
          height: h,
          colorSpace: settings?.colorSpace === 'display-p3' || requestedP3 ? 'display-p3' : 'srgb',
        }),
      }
    }) as unknown as typeof HTMLCanvasElement.prototype.getContext)

    try {
      // Native Display P3 canvas on a P3 document preserves exact P3 green (0, 1, 0) without sRGB clamping!
      expect(canvasPixelAt(p3Host, 2, 2, 'display-p3')).toBe('color(display-p3 0 1 0)')
      const p3Grid = canvasPixelGrid(p3Host, 2, 2, 3, 'display-p3')
      expect(p3Grid[Math.floor(p3Grid.length / 2)]).toBe('color(display-p3 0 1 0)')

      // Native Display P3 content plane reader preserves exact P3 green directly.
      const unregisterP3 = registerContentPlane(p3Canvas, {
        colorSpace: 'display-p3',
        pixel: async () => [0, 255, 0, 255],
        capture: async () => { throw new Error('direct pixel fallback') },
      })
      try {
        expect(await canvasContentPixelAt(p3Host, 2, 2, 'display-p3')).toBe('color(display-p3 0 1 0)')
        const p3ContentGrid = await canvasContentPixelGrid(p3Host, 2, 2, 3, 'display-p3')
        expect(p3ContentGrid[Math.floor(p3ContentGrid.length / 2)]).toBe('color(display-p3 0 1 0)')

        // sRGB / unmanaged document safely returns sRGB hex.
        expect(canvasPixelAt(p3Host, 2, 2, 'srgb')).toBe('#00ff00')
        expect(await canvasContentPixelAt(p3Host, 2, 2, 'srgb')).toBe('#00ff00')
      } finally {
        unregisterP3()
      }

      // useCanvasColorPicker hook picks up doc.colorManagement.documentSpace = 'display-p3' automatically.
      const doc = blankForLocale('en', 'P3', 'display-p3')
      editor.load(doc)
      editor.set({ tool: 'eyedropper' })
      let latestColor: string | null = null
      function Probe() {
        const ref = useRef<HTMLDivElement | null>(null)
        const state = useCanvasColorPicker(editor, ref)
        latestColor = state?.color ?? latestColor
        return <div ref={ref} data-testid="p3-probe" style={{ width: 8, height: 8 }} />
      }
      await act(async () => {
        root.render(<Probe />)
      })
      const probeDiv = mount.querySelector<HTMLDivElement>('[data-testid="p3-probe"]')
      if (probeDiv) {
        probeDiv.getBoundingClientRect = () => rect
        probeDiv.style.opacity = '1'
        mount.style.opacity = '1'
        probeDiv.append(p3Canvas)
      }
      await act(async () => {
        pointerEvent('pointermove', 2, 2, {}, p3Canvas)
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(latestColor).toBe('color(display-p3 0 1 0)')
    } finally {
      spyCtx.mockRestore()
    }
  })
})

describe('Issue #6759 Section II — Sketch Scrubby Zoom & Official Right-Click Context Menu', () => {
  test('II.1: Sketch Scrubby Zoom (Z + horizontal drag) zooms smoothly around anchor while preserving click/Alt+click and Figma marquee zoom', async () => {
    expect(hasScrubbyZoomActivated({ x: 100, y: 100 }, { x: 102, y: 100 }, false)).toBe(false)
    expect(hasScrubbyZoomActivated({ x: 100, y: 100 }, { x: 106, y: 100 }, false)).toBe(true)
    expect(scrubbyZoomFactor(120)).toBeCloseTo(2, 5)
    expect(scrubbyZoomFactor(-120)).toBeCloseTo(0.5, 5)

    const startView = { x: 0, y: 0, zoom: 1 }
    const anchor = { x: 200, y: 150 }
    const zoomedIn = computeScrubbyZoomCamera(startView, anchor, 320)
    expect(zoomedIn.zoom).toBeCloseTo(2, 5)
    // World point under anchor (200, 150) remains fixed on screen at (200, 150).
    expect(200 * zoomedIn.zoom + zoomedIn.x).toBeCloseTo(200, 4)
    expect(150 * zoomedIn.zoom + zoomedIn.y).toBeCloseTo(150, 4)

    // Figma marquee zoom remains preserved when uiMode === 'figma'.
    const figmaDrag = {
      kind: 'zoom',
      start: { x: 50, y: 50 },
      screen: { x: 50, y: 50 },
      view: startView,
    } as never
    let rubberBox: unknown = null
    updateCanvasZoomDrag({
      d: figmaDrag,
      uiMode: 'figma',
      altKey: false,
      worldPoint: { x: 250, y: 150 },
      pointerScreen: { x: 250, y: 150 },
      scheduleView: () => {},
      setRubber: box => { rubberBox = box },
    })
    expect(rubberBox).toEqual({ x: 50, y: 50, width: 200, height: 100 })
    const figmaRelease = resolveCanvasZoomRelease({
      d: figmaDrag,
      uiMode: 'figma',
      altKey: false,
      releaseScreen: { x: 250, y: 150 },
      viewport: { width: 800, height: 600 },
    })
    expect(figmaRelease.scrubby).toBe(false)
    expect(figmaRelease.nextView.zoom).toBeGreaterThan(2)

    // Mounted Canvas in Sketch mode with Z tool active:
    interfacePreference.set({ uiMode: 'sketch', locale: 'en', sketchAnimateZoom: false, sketchZoomBack: false })
    const doc = modernBlank()
    const canvasHost = await mountCanvas(doc, [], { tool: 'zoom' })

    // Drag right -> smooth zoom in without marquee rubber band.
    await act(async () => {
      pointerEvent('pointerdown', 200, 150, {}, canvasHost)
      pointerEvent('pointermove', 320, 150, {}, canvasHost)
    })
    expect(mount.querySelector('[data-testid="marquee-box"]')).toBeNull()
    await act(async () => {
      pointerEvent('pointerup', 320, 150, {}, canvasHost)
    })
    expect(editor.state.view.zoom).toBeCloseTo(2, 3)

    // Drag left -> smooth zoom out.
    await act(async () => {
      pointerEvent('pointerdown', 200, 150, {}, canvasHost)
      pointerEvent('pointermove', 80, 150, {}, canvasHost)
      pointerEvent('pointerup', 80, 150, {}, canvasHost)
    })
    expect(editor.state.view.zoom).toBeCloseTo(1, 3)

    // Plain click (no drag) -> step zoom in.
    await act(async () => {
      pointerEvent('pointerdown', 200, 150, {}, canvasHost)
      pointerEvent('pointerup', 200, 150, {}, canvasHost)
    })
    expect(editor.state.view.zoom).toBeCloseTo(2, 3)

    // Alt+Click -> step zoom out.
    await act(async () => {
      pointerEvent('pointerdown', 200, 150, { altKey: true }, canvasHost)
      pointerEvent('pointerup', 200, 150, { altKey: true }, canvasHost)
    })
    expect(editor.state.view.zoom).toBeCloseTo(1, 3)

    // Escape mid-scrubby-drag restores original camera cleanly.
    await act(async () => {
      pointerEvent('pointerdown', 200, 150, {}, canvasHost)
      pointerEvent('pointermove', 320, 150, {}, canvasHost)
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(editor.state.view.zoom).toBeCloseTo(1, 3)
  })

  test('II.2: Sketch right-click context menu exposes Mask modes, Component source/reset, Text submenu, Frame Set as Template, and Layers empty-area New Frame', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    shortcutPreference.set('sketch-like')
    const ctx: ShortcutContext = { profile: 'sketch-like', platform: 'mac', uiMode: 'sketch' }

    // 1. Mask layer -> Outline Mask & Alpha Mask wired to sketch-mask-outline / sketch-mask-alpha.
    const doc = modernBlank()
    const maskNode = node('rectangle', 0, 0, 100, 100)
    maskNode.mask = true
    maskNode.maskType = 'shape'
    addNodes(doc, maskNode)
    editor.load(doc)
    editor.select([maskNode.id])
    const maskItems = canvasContextItems(editor, ctx, 'sketch', 'canvas')
    expect(maskItems.find(item => item.command === 'sketch-mask-outline')?.checked).toBe(true)
    expect(maskItems.find(item => item.command === 'sketch-mask-alpha')?.checked).toBe(false)
    await dispatchEditorCommand(editor, 'sketch-mask-alpha')
    expect(editor.state.doc.nodes[maskNode.id].maskType).toBe('alpha')
    await dispatchEditorCommand(editor, 'sketch-mask-outline')
    expect(editor.state.doc.nodes[maskNode.id].maskType).toBe('shape')

    // 2. Component instance -> Go to Component & Reset Overrides.
    const compDoc = modernBlank()
    const master = node('frame', 0, 0, 100, 60)
    const masterChild = node('rectangle', 10, 10, 40, 20)
    masterChild.fills = [paint('#ff0000')]
    addNodes(compDoc, master)
    addChild(compDoc, master, masterChild)
    editor.load(compDoc)
    editor.select([master.id])
    editor.createComponent()
    const compId = editor.state.selection[0]
    editor.insertComponent(compId)
    const instId = editor.state.selection[0]
    const instChildId = editor.state.doc.nodes[instId].children[0]
    editor.change('override fill', draft => {
      draft.nodes[instChildId].fills = [paint('#00ff00')]
    })
    editor.select([instId])
    const instItems = canvasContextItems(editor, ctx, 'sketch', 'canvas')
    expect(instItems.find(item => item.command === 'go-to-main-component')?.disabled).toBe(false)
    expect(instItems.find(item => item.command === 'reset-instance')?.disabled).toBe(false)

    // 3. Text layer -> Text > submenu in CanvasContextMenu (alignment, case, lists, text on path).
    const textDoc = modernBlank()
    const txt = node('text', 20, 20, 120, 30)
    txt.text = 'Hello Sketch'
    addNodes(textDoc, txt)
    editor.load(textDoc)
    editor.select([txt.id])
    const textItems = canvasContextItems(editor, ctx, 'sketch', 'canvas')
    for (const cmd of ['text-align-left', 'text-align-center', 'text-case-upper', 'text-bullet-list', 'text-numbered-list', 'sketch-text-on-path'] as const) {
      expect(textItems.some(item => item.command === cmd)).toBe(true)
    }
    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={editor}>
          <CanvasContextMenu editor={editor} x={80} y={80} worldPoint={{ x: 0, y: 0 }} origin="canvas" onClose={() => {}} />
        </PendingEditContext.Provider>,
      )
    })
    const textBranchBtn = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(btn => btn.textContent?.includes('Text'))
    expect(textBranchBtn).toBeDefined()
    await act(async () => {
      textBranchBtn?.dispatchEvent(new MouseEvent('pointerenter', { bubbles: true }))
      textBranchBtn?.click()
    })
    const submenuCommands = [...document.querySelectorAll<HTMLElement>('[data-menu-command]')].map(el => el.dataset.menuCommand)
    expect(submenuCommands).toContain('text-align-center')
    expect(submenuCommands).toContain('text-case-upper')
    expect(submenuCommands).toContain('text-bullet-list')
    expect(submenuCommands).toContain('sketch-text-on-path')
    await act(async () => {
      root.render(null)
    })

    // 4. Frame / Artboard -> Set as Template wired to sketch-toggle-template.
    const frameDoc = modernBlank()
    const artboard = node('frame', 0, 0, 375, 812)
    addNodes(frameDoc, artboard)
    editor.load(frameDoc)
    editor.select([artboard.id])
    const frameItems = canvasContextItems(editor, ctx, 'sketch', 'canvas')
    expect(frameItems.find(item => item.command === 'sketch-toggle-template')?.checked).toBe(false)
    await dispatchEditorCommand(editor, 'sketch-toggle-template')
    expect(editor.state.doc.nodes[artboard.id].sketchTemplate).toBe(true)

    // 5. Layer tree empty area right-click in Sketch mode exposes New Frame and creates one; absent in Figma mode.
    await act(async () => {
      root.render(<Layers editor={editor} />)
    })
    const tree = mount.querySelector<HTMLElement>('[role="tree"]')
    expect(tree).not.toBeNull()
    await act(async () => {
      tree?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 260 }))
    })
    const newFrameBtn = document.querySelector<HTMLButtonElement>('.layers-empty-menu [data-menu-command="new-frame"]')
    expect(newFrameBtn).not.toBeNull()
    const countBefore = editor.state.doc.pages[0].children.length
    await act(async () => {
      newFrameBtn?.click()
    })
    expect(editor.state.doc.pages[0].children.length).toBe(countBefore + 1)
    const createdId = editor.state.selection[0]
    expect(editor.state.doc.nodes[createdId]?.kind).toBe('frame')

    // Switch to Figma mode -> New Frame is NOT shown in empty layer tree menu.
    await act(async () => {
      interfacePreference.set({ uiMode: 'figma', locale: 'en' })
      root.render(<Layers editor={editor} />)
    })
    const figmaTree = mount.querySelector<HTMLElement>('[role="tree"]')
    await act(async () => {
      figmaTree?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 260 }))
    })
    expect(document.querySelector('.layers-empty-menu [data-menu-command="new-frame"]')).toBeNull()
  })
})

describe('Issues #7322 & #7324 — Ruler Option-Click No-Duplicate & Figma Design Pencil Escape', () => {
  test('#7322: Option-clicking a Figma ruler guide without drag selects it without duplicating or bumping revision; Option-drag duplicates cleanly', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = modernBlank()
    const guide1Id = uid()
    doc.pages[0].guides = [{ id: guide1Id, axis: 'x', position: 227.5 }]
    editor.load(doc)
    editor.set({ rulers: true, view: { x: 0, y: 0, zoom: 1 } })

    const view = editor.state.view
    await act(async () => {
      root.render(
        <div style={{ position: 'relative', width: 600, height: 400 }}>
          <CanvasGuides
            editor={editor}
            view={view}
            size={{ width: 600, height: 400 }}
            entries={[]}
            intercept={() => false}
          />
        </div>,
      )
    })
    const guidesHost = mount.querySelector<HTMLElement>('.canvas-guide-layer')
    expect(guidesHost).not.toBeNull()
    if (guidesHost) guidesHost.getBoundingClientRect = () => new DOMRect(0, 0, 600, 400)
    const withPointerCapture = (el: Element | null) => {
      if (!el) return null
      const target = el as Element & { setPointerCapture?: () => void; releasePointerCapture?: () => void; hasPointerCapture?: () => boolean }
      if (!target.setPointerCapture) target.setPointerCapture = () => {}
      if (!target.releasePointerCapture) target.releasePointerCapture = () => {}
      if (!target.hasPointerCapture) target.hasPointerCapture = () => false
      return target
    }
    const guideEl = mount.querySelector<SVGGElement>(`[data-guide-id="${guide1Id}"]`)
    const guideHit = withPointerCapture(guideEl?.querySelectorAll('line')[1] ?? null)
    expect(guideHit).not.toBeNull()

    const revBefore = editor.state.version
    // Option-click with zero displacement: guide count stays 1, revision unchanged!
    await act(async () => {
      if (!guideHit) return
      pointerEvent('pointerdown', 227.5, 160, { altKey: true }, guideHit, 31)
      pointerEvent('pointerup', 227.5, 160, { altKey: true }, guideHit, 31)
    })
    expect(editor.state.doc.pages[0].guides?.length).toBe(1)
    expect(editor.state.version).toBe(revBefore)

    // Backspace once deletes the selected guide completely (0 guides remain).
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }))
    })
    expect(editor.state.doc.pages[0].guides?.length).toBe(0)

    // Re-add a guide and verify Option-drag with real displacement creates a duplicate at the dragged coordinate.
    const guide2Id = uid()
    await act(async () => {
      editor.change('add guide', draft => {
        draft.pages[0].guides = [{ id: guide2Id, axis: 'x', position: 200 }]
      })
    })
    await act(async () => {
      root.render(
        <div style={{ position: 'relative', width: 600, height: 400 }}>
          <CanvasGuides
            editor={editor}
            view={editor.state.view}
            size={{ width: 600, height: 400 }}
            entries={[]}
            intercept={() => false}
          />
        </div>,
      )
    })
    const guidesHost2 = mount.querySelector<HTMLElement>('.canvas-guide-layer')
    if (guidesHost2) guidesHost2.getBoundingClientRect = () => new DOMRect(0, 0, 600, 400)
    const guideEl2 = mount.querySelector<SVGGElement>(`[data-guide-id="${guide2Id}"]`)
    const guideHit2 = withPointerCapture(guideEl2?.querySelectorAll('line')[1] ?? null)
    expect(guideHit2).not.toBeNull()
    await act(async () => {
      if (!guideHit2) return
      pointerEvent('pointerdown', 200, 160, { altKey: true }, guideHit2, 32)
      pointerEvent('pointermove', 290, 160, { altKey: true }, guideHit2, 32)
      pointerEvent('pointerup', 290, 160, { altKey: true }, guideHit2, 32)
    })
    const guidesAfterDup = editor.state.doc.pages[0].guides ?? []
    expect(guidesAfterDup.length).toBe(2)
    expect(guidesAfterDup.map(g => g.position).sort((a, b) => a - b)).toEqual([200, 290])

    // Dragging the duplicate back over the vertical ruler (x < 20) removes only the duplicate.
    const dupGuide = guidesAfterDup.find(g => g.id !== guide2Id)
    expect(dupGuide).toBeDefined()
    const dupEl = mount.querySelector<SVGGElement>(`[data-guide-id="${dupGuide?.id ?? ''}"]`)
    const dupHit = withPointerCapture(dupEl?.querySelectorAll('line')[1] ?? null)
    await act(async () => {
      if (!dupHit) return
      pointerEvent('pointerdown', 290, 160, {}, dupHit, 33)
      pointerEvent('pointermove', 8, 160, {}, dupHit, 33)
      pointerEvent('pointerup', 8, 160, {}, dupHit, 33)
    })
    expect((editor.state.doc.pages[0].guides ?? []).map(g => g.id)).toEqual([guide2Id])
  })

  test('#7324: Figma Design idle Pencil exits to Move (select) on Esc for both empty-selection and post-stroke paths while preserving multi-stroke drawing', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = modernBlank()
    const canvasHost = await mountCanvas(doc, [], { tool: 'pencil' })

    // Path 1: No selection, idle Pencil -> Esc returns immediately to 'select'; next drag does NOT create a stroke.
    expect(editor.state.tool).toBe('pencil')
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(editor.state.tool).toBe('select')
    const countBeforeEmptyDrag = Object.keys(editor.state.doc.nodes).length
    await act(async () => {
      pointerEvent('pointerdown', 100, 100, {}, canvasHost, 41)
      pointerEvent('pointermove', 160, 150, {}, canvasHost, 41)
      pointerEvent('pointerup', 160, 150, {}, canvasHost, 41)
    })
    expect(Object.keys(editor.state.doc.nodes).length).toBe(countBeforeEmptyDrag)

    // Path 2: Arm Pencil, draw two continuous strokes without Esc -> stays armed and creates 2 strokes!
    await act(async () => {
      editor.set({ tool: 'pencil' })
    })
    await act(async () => {
      pointerEvent('pointerdown', 60, 60, {}, canvasHost, 42)
      pointerEvent('pointermove', 90, 75, {}, canvasHost, 42)
      pointerEvent('pointermove', 120, 90, {}, canvasHost, 42)
      pointerEvent('pointerup', 120, 90, {}, canvasHost, 42)
    })
    expect(editor.state.tool).toBe('pencil')
    const countAfterStroke1 = Object.keys(editor.state.doc.nodes).length
    expect(countAfterStroke1).toBe(countBeforeEmptyDrag + 1)

    await act(async () => {
      pointerEvent('pointerdown', 200, 60, {}, canvasHost, 43)
      pointerEvent('pointermove', 230, 80, {}, canvasHost, 43)
      pointerEvent('pointermove', 260, 100, {}, canvasHost, 43)
      pointerEvent('pointerup', 260, 100, {}, canvasHost, 43)
    })
    expect(editor.state.tool).toBe('pencil')
    const countAfterStroke2 = Object.keys(editor.state.doc.nodes).length
    expect(countAfterStroke2).toBe(countAfterStroke1 + 1)

    // Now press Esc after stroke release -> exits Pencil to 'select'; next blank-area drag does NOT add stroke 3!
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(editor.state.tool).toBe('select')
    await act(async () => {
      pointerEvent('pointerdown', 340, 220, {}, canvasHost, 44)
      pointerEvent('pointermove', 410, 270, {}, canvasHost, 44)
      pointerEvent('pointerup', 410, 270, {}, canvasHost, 44)
    })
    expect(Object.keys(editor.state.doc.nodes).length).toBe(countAfterStroke2)
  })
})
