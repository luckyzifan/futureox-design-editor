// Mounted Canvas + real Editor/WASM regression tests for #6521 Defects 2 & 3:
// - Defect 2: New text in Figma mode must not inherit Sketch remembered color variable;
//   new Sketch text inside a Dark-mode parent frame must resolve the variable in the parent frame's mode.
// - Defect 3: applyMaskImage preserves constraints + sketchFixedUnpinnedAxes on Mask group
//   and preserves polygon/star/vector mask contours instead of flattening into a rectangle.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { rememberLastColorVariable } from './last-color-variable'
import { blank, node, paint, validateDocument, type DesignDocument, type Network } from './model'
import { encodePngDataUri } from './png-rgba'
import { applyMaskImage } from './sketch-mask-actions'
import { shortcutPreference } from './shortcut-preference'
import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { installTestGlobals } from './test-dom'

const OPAQUE_PNG = encodePngDataUri(1, 1, new Uint8Array([10, 20, 30, 255]))

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({
          ...props,
          epoch: props.presentationEpoch ?? 0,
          pixelRatio: 1,
          managed: false,
          computeBackend: 'cpu',
          preview: false,
          gpuOverlay: false,
        })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div className="kernel-presentation" data-presentation-ready="true"><canvas width={1000} height={800} /></div>
    },
  }
})

function docWithLightDarkColorVariable(): { doc: DesignDocument; darkFrameId: string; varId: string } {
  const doc = blank('Color variable modes')
  doc.schemaVersion = 12
  const darkFrame = node('frame', 50, 50, 300, 200)
  darkFrame.name = 'Dark Frame'
  darkFrame.fills = [paint('#1a1a1a')]
  darkFrame.variableModes = { col1: 'Dark' }
  doc.nodes = { [darkFrame.id]: darkFrame }
  doc.pages[0].children = [darkFrame.id]
  doc.designSystem = {
    styles: {},
    libraries: {},
    collections: {
      col1: {
        name: 'Theme',
        modes: ['Light', 'Dark'],
        defaultMode: 'Light',
      },
    },
    variables: {
      var1: {
        collection: 'col1',
        name: 'Primary Text',
        kind: 'color',
        values: {
          Light: '#112233',
          Dark: '#ddeeff',
        },
      },
    },
    activeModes: { col1: 'Light' },
  }
  return { doc, darkFrameId: darkFrame.id, varId: 'var1' }
}

describe('#6521 Defect 2: new text color variable scoping & parent variable mode resolution', () => {
  let domEnv: ReturnType<typeof installCanvasGestureDom>
  let root: Root
  let mount: HTMLDivElement
  let editor: Editor

  beforeEach(() => {
    domEnv = installCanvasGestureDom()
    Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
    installTestGlobals({
      getComputedStyle: () => ({ visibility: 'visible', display: 'block', opacity: '1', zIndex: '0' }),
    })
    localStorage.clear()
    interfacePreference.reset()
    shortcutPreference.reset()
    editor = new Editor(blank())
    mount = document.createElement('div')
    document.body.append(mount)
    root = createRoot(mount)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    editor.dispose()
    interfacePreference.reset()
    shortcutPreference.reset()
    localStorage.clear()
    mount.remove()
    domEnv.dom.window.close()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  function pointer(type: string, x: number, y: number, target: Element) {
    const event = new MouseEvent(type, {
      bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: type === 'pointerup' ? 0 : 1,
    })
    Object.defineProperties(event, {
      pointerId: { value: 31 }, isPrimary: { value: true }, pointerType: { value: 'mouse' },
    })
    target.dispatchEvent(event)
  }

  async function flushFrames() {
    await act(async () => {
      for (let pass = 0; pass < 4 && domEnv.frames.size > 0; pass++) {
        const batch = [...domEnv.frames.values()]
        domEnv.frames.clear()
        for (const fn of batch) fn(performance.now())
        for (let i = 0; i < 6; i++) await Promise.resolve()
      }
    })
  }

  test('new text in Figma mode does NOT inherit Sketch remembered color variable', async () => {
    const { doc, darkFrameId, varId } = docWithLightDarkColorVariable()
    rememberLastColorVariable(varId, '#112233')
    interfacePreference.set({ uiMode: 'figma', locale: 'en', reducedMotion: true })
    shortcutPreference.set('figma-like')
    editor.load(doc)
    editor.set({ view: { x: 0, y: 0, zoom: 1 }, tool: 'text', snap: false, snapPixels: false })
    await act(async () => {
      root.render(<Canvas editor={editor} />)
      for (let i = 0; i < 8; i++) await Promise.resolve()
    })
    await flushFrames()

    const canvas = mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
    await act(async () => {
      pointer('pointerdown', 120, 120, canvas)
      pointer('pointerup', 120, 120, canvas)
    })
    await flushFrames()

    const createdId = editor.state.selection[0]
    const created = editor.state.doc.nodes[createdId]
    expect(created.kind).toBe('text')
    expect(editor.state.doc.nodes[darkFrameId].children).toContain(createdId)
    expect(created.bindings?.['fills.0.color']).toBeUndefined()
    expect(created.fills[0]?.color).toBe('#000000')
  })

  test('new text in Sketch mode resolves remembered color variable AFTER insertion into Dark-mode parent frame', async () => {
    const { doc, darkFrameId, varId } = docWithLightDarkColorVariable()
    rememberLastColorVariable(varId, '#112233')
    interfacePreference.set({ uiMode: 'sketch', locale: 'en', reducedMotion: true })
    shortcutPreference.set('sketch-like')
    editor.load(doc)
    editor.set({ view: { x: 0, y: 0, zoom: 1 }, tool: 'text', snap: false, snapPixels: false })
    await act(async () => {
      root.render(<Canvas editor={editor} />)
      for (let i = 0; i < 8; i++) await Promise.resolve()
    })
    await flushFrames()

    const canvas = mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
    await act(async () => {
      pointer('pointerdown', 120, 120, canvas)
      pointer('pointerup', 120, 120, canvas)
    })
    await flushFrames()

    const createdId = editor.state.selection[0]
    const created = editor.state.doc.nodes[createdId]
    expect(created.kind).toBe('text')
    expect(editor.state.doc.nodes[darkFrameId].children).toContain(createdId)
    expect(created.bindings?.['fills.0.color']).toBe(varId)
    // Must resolve Dark-mode value (#ddeeff) from parent frame, NOT Light default (#112233)!
    expect(created.fills[0]?.color).toBe('#ddeeff')
  })
})

describe('#6521 Defect 3: applyMaskImage preserves constraints/bindings and non-rectangular shape contours', () => {
  afterEach(() => {
    interfacePreference.reset()
  })

  test('migrates constraints and bindings.sketchFixedUnpinnedAxes onto Mask group and cleans inner image', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Mask constraints')
    doc.schemaVersion = 10
    doc.designSystem = {
      styles: {},
      libraries: {},
      collections: { col1: { name: 'Theme', modes: ['Default'], defaultMode: 'Default' } },
      variables: {
        'other-binding': { collection: 'col1', name: 'Tint', kind: 'color', values: { Default: '#112233' } },
      },
      activeModes: { col1: 'Default' },
    }
    const frame = node('frame', 0, 0, 300, 240)
    const photo = node('rectangle', 40, 50, 100, 80)
    photo.fills = [{ ...paint('#000000', 'image'), image: OPAQUE_PNG, fit: 'cover' }]
    photo.constraints = { horizontal: 'scale', vertical: 'end' }
    photo.bindings = { sketchFixedUnpinnedAxes: '[true,false]', 'fills.0.color': 'other-binding' }
    frame.children = [photo.id]
    doc.nodes = { [frame.id]: frame, [photo.id]: photo }
    doc.pages[0].children = [frame.id]

    const editor = new Editor(doc)
    try {
      editor.select([photo.id])
      expect(applyMaskImage(editor)).toBe(true)

      const after = editor.state.doc
      const groupId = after.nodes[frame.id].children[0]
      const group = after.nodes[groupId]
      expect(group.kind).toBe('group')
      expect(group.constraints).toMatchObject({ horizontal: 'scale', vertical: 'end' })
      expect(group.bindings).toEqual({ sketchFixedUnpinnedAxes: '[true,false]' })

      const innerImage = after.nodes[photo.id]
      expect(innerImage.constraints).toBeUndefined()
      expect(innerImage.bindings?.sketchFixedUnpinnedAxes).toBeUndefined()
      expect(innerImage.bindings?.['fills.0.color']).toBe('other-binding')
      expect(() => validateDocument(after)).not.toThrow()

      editor.undo()
      expect(editor.state.doc.nodes[photo.id].constraints).toMatchObject({ horizontal: 'scale', vertical: 'end' })
      expect(editor.state.doc.nodes[photo.id].bindings).toEqual({
        sketchFixedUnpinnedAxes: '[true,false]',
        'fills.0.color': 'other-binding',
      })
    } finally {
      editor.dispose()
    }
  })

  test.each(['polygon', 'star', 'vector'] as const)(
    'preserves %s silhouette instead of flattening into a rectangle mask',
    (kind) => {
      interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
      const doc = blank(`Mask ${kind}`)
      doc.schemaVersion = 10
      const layer = node(kind, 20, 30, 120, 100)
      layer.fills = [{ ...paint('#000000', 'image'), image: OPAQUE_PNG, fit: 'cover' }]
      if (kind === 'polygon') {
        layer.points = 6
        layer.cornerRadius = 8
        layer.smoothing = 0.2
      } else if (kind === 'star') {
        layer.points = 7
        layer.innerRadius = 0.42
        layer.cornerRadius = 4
      } else {
        const net: Network = {
          vertices: [
            { id: 'v0', x: 0, y: 0 },
            { id: 'v1', x: 120, y: 20 },
            { id: 'v2', x: 80, y: 100 },
          ],
          edges: [
            { id: 'e0', from: 'v0', to: 'v1' },
            { id: 'e1', from: 'v1', to: 'v2' },
            { id: 'e2', from: 'v2', to: 'v0' },
          ],
          fillRule: 'nonzero',
        }
        layer.network = net
      }
      doc.nodes = { [layer.id]: layer }
      doc.pages[0].children = [layer.id]

      const editor = new Editor(doc)
      try {
        editor.select([layer.id])
        expect(applyMaskImage(editor)).toBe(true)

        const after = editor.state.doc
        const groupId = after.pages[0].children[0]
        const group = after.nodes[groupId]
        const [maskId, imageId] = group.children
        expect(imageId).toBe(layer.id)
        const mask = after.nodes[maskId]
        expect(mask.kind).toBe(kind)
        expect(mask.mask).toBe(true)
        expect(mask.maskType).toBe('shape')
        expect(mask.maskChain).toBe('start')
        if (kind === 'polygon') {
          expect(mask.points).toBe(6)
          expect(mask.cornerRadius).toBe(8)
          expect(mask.smoothing).toBe(0.2)
        } else if (kind === 'star') {
          expect(mask.points).toBe(7)
          expect(mask.innerRadius).toBe(0.42)
          expect(mask.cornerRadius).toBe(4)
        } else {
          expect(mask.network).toEqual(layer.network)
        }
        expect(() => validateDocument(after)).not.toThrow()
      } finally {
        editor.dispose()
      }
    },
  )
})
