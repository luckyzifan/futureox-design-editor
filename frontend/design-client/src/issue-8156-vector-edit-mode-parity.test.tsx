// Regression suite for GitHub issue #8156:
// Dual-layout Vector Edit Mode toolbar & inspector parity (Figma + Sketch).
// @vitest-environment jsdom
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { AppDesignToolbar, type AppDesignToolbarProps } from './AppDesignToolbar'
import { Canvas } from './Canvas'
import { Inspector } from './Inspector'
import { FigmaVectorEditToolbar } from './FigmaVectorEditToolbar'
import { FigmaVectorPointControls } from './FigmaVectorPointControls'
import { VectorEditBar } from './VectorEditOverlay'
import { canvasText } from './canvas-interface-messages'
import { toolGlyph } from './chrome-icons'
import { editableNetwork } from './editable-network'
import { Editor, type Tool } from './engine'
import { nextVectorEditLatch, vectorEditChrome } from './figma-vector-edit'
import { interfacePreference } from './interface-preference'
import { initializePicking } from './kernel/picking'
import { blank, node, paint, stroke } from './model'
import { PendingEditContext } from './pending-edit-context'
import type { ShortcutContext } from './shortcut-profiles'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div data-testid="surface-boundary" />
    },
  }
})

beforeAll(async () =>
  initializePicking({
    wasm: new Uint8Array(await readFile(resolve(process.cwd(), 'public/kernel/design_kernel_bg.wasm'))),
    font: new Uint8Array(await readFile(resolve(process.cwd(), 'public/fonts/NotoSansSC.ttf'))),
  }),
)

let host: HTMLDivElement | null = null
let root: Root | null = null
const editors: Editor[] = []

function makeEditor(title = 'Issue 8156') {
  const doc = blank(title)
  const rect = node('rectangle', 40, 30, 120, 80)
  rect.fills = [paint('#4f46e5')]
  rect.strokes = [stroke('#111827', 2)]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const editor = new Editor(doc)
  editors.push(editor)
  return { editor, rect }
}

function makeToolbarProps(editor: Editor, overrides: Partial<AppDesignToolbarProps> = {}): AppDesignToolbarProps {
  const shortcutContext: ShortcutContext = { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' }
  const moveTool = { id: 'select' as const, label: '移动', key: 'V', icon: toolGlyph.select }
  const regionTool = { id: 'frame' as const, label: '画板', key: 'F', icon: toolGlyph.frame }
  const shapeTool = { id: 'rectangle' as const, label: '矩形', key: 'R', icon: toolGlyph.rectangle }
  const drawingTool = { id: 'pen' as const, label: '钢笔', key: 'P', icon: toolGlyph.pen }
  const utilityTool = { id: 'eyedropper' as const, label: '吸管', key: 'I', icon: toolGlyph.eyedropper }
  return {
    editor,
    state: editor.state,
    locale: 'zh-CN',
    english: false,
    toolbarText: canvasText['zh-CN'],
    shortcutContext,
    ready: true,
    showHome: false,
    source: undefined,
    largeDocument: null,
    toolbarDisabled: false,
    figmaDev: false,
    figmaDraw: false,
    figmaDesignTools: false,
    figmaVectorEdit: false,
    figmaViewsFloat: false,
    dockedVector: null,
    tools: [
      moveTool,
      { id: 'hand', label: '抓手', key: 'H', icon: toolGlyph.hand },
      { id: 'scale', label: '缩放', key: 'K', icon: toolGlyph.scale },
      regionTool,
      { id: 'section', label: '分区', key: 'S', icon: toolGlyph.section },
      { id: 'slice', label: '切片', key: 'S', icon: toolGlyph.slice },
      shapeTool,
      drawingTool,
    ],
    shapeTools: [shapeTool],
    drawingTools: [drawingTool],
    utilityTools: [utilityTool],
    moveTool,
    regionTool,
    shapeTool,
    drawingTool,
    utilityTool,
    showMove: false,
    showRegions: false,
    showShapes: false,
    showDrawing: false,
    showUtility: false,
    showCommands: false,
    showAnimation: false,
    commandSearchOpen: false,
    commandSearchLabel: '快速操作',
    alignment: { align: false, distribute: false },
    resourcesLabel: '插入组件',
    handToolLabel: '平移',
    codeToolLabel: '代码',
    codeToolKey: '',
    placeVideoInput: { current: null },
    chooseTool: (tool: Tool) => editor.set({ tool }),
    exitVectorEdit: () => editor.set({ tool: 'select', editingVertex: null, editingVertices: [] }),
    openToolbarMenu: () => {},
    setShowMove: () => {},
    setShowRegions: () => {},
    setShowShapes: () => {},
    setShowDrawing: () => {},
    setShowUtility: () => {},
    setShowCommands: () => {},
    setShowFramePresets: () => {},
    setShowShapeBuilder: () => {},
    setShowTools: () => {},
    setShowAnimation: () => {},
    insertSpecification: () => {},
    insertResource: () => {},
    commandDisabled: () => false,
    action: (label, _Icon, fn, disabled, menuItem) => (
      <button key={label} type="button" role={menuItem ? 'menuitem' : undefined} disabled={disabled} onClick={fn}>
        {label}
      </button>
    ),
    ...overrides,
  }
}

beforeEach(() => {
  interfacePreference.reset()
  if (!('ResizeObserver' in globalThis)) {
    ;(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class { observe() {} disconnect() {} unobserve() {} }
  }
  if (!window.matchMedia) {
    window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
  }
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = null
  host?.remove()
  host = null
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
  vi.restoreAllMocks()
})

describe('Issue #8156: Figma & Sketch Vector Edit Mode toolbar and inspector parity', () => {
  test('1. Figma AppDesignToolbar keeps bottom main toolbelt intact and floats icon+label secondary vector toolbar above it', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const { editor, rect } = makeEditor('Figma Toolbar Parity')
    editor.select([rect.id])
    editor.set({ tool: 'vector' })

    const chosen: Tool[] = []
    let exited = 0
    await act(async () => {
      root!.render(
        <div className="editor-shell" data-ui-mode="figma">
          <div className="canvas-workspace">
            <AppDesignToolbar
              {...makeToolbarProps(editor, {
                figmaVectorEdit: true,
                dockedVector: editor.state.doc.nodes[rect.id],
                chooseTool: tool => { chosen.push(tool); editor.set({ tool }) },
                exitVectorEdit: () => { exited += 1; editor.set({ tool: 'select' }) },
              })}
            />
          </div>
        </div>,
      )
    })

    // Main bottom toolbelt MUST stay intact (not replaced by figma-vector-edit-toolbar).
    const mainToolbar = host!.querySelector('.figma-workspace-tools')!
    expect(mainToolbar).not.toBeNull()
    expect(mainToolbar.classList.contains('figma-vector-edit-toolbar')).toBe(false)
    expect(mainToolbar.querySelector('.figma-toolbelt-mode')).not.toBeNull()
    expect(mainToolbar.querySelector('[aria-label="文字"]')).not.toBeNull()
    expect(mainToolbar.querySelector('.command-search-trigger')).not.toBeNull()

    // Secondary floating vector toolbar renders above the main toolbelt with icons + labels,
    // including Lasso and Erase, plus Done with close icon.
    const secondary = host!.querySelector('[data-testid="figma-vector-secondary-toolbar"]')!
    expect(secondary).not.toBeNull()
    const toolButtons = [...secondary.querySelectorAll<HTMLButtonElement>('.vector-edit-bar-tools > button')]
    expect(toolButtons.map(b => b.dataset.tool)).toEqual([
      'vector', 'vector-lasso', 'pen', 'paint-bucket', 'bend', 'cut', 'eraser', 'branch',
    ])
    for (const btn of toolButtons) {
      expect(btn.querySelector('svg'), `icon for ${btn.dataset.tool}`).not.toBeNull()
      expect(btn.querySelector('span')?.textContent?.trim().length).toBeGreaterThan(0)
    }
    const doneBtn = secondary.querySelector<HTMLButtonElement>('[data-testid="vector-edit-done"]')!
    expect(doneBtn).not.toBeNull()
    expect(doneBtn.querySelector('svg')).not.toBeNull()

    // Clicking Lasso and Erase switches tool and keeps vectorEditLatched true.
    await act(async () => { secondary.querySelector<HTMLButtonElement>('[data-testid="vector-edit-vector-lasso"]')!.click() })
    expect(editor.state.tool).toBe('vector-lasso')
    expect(editor.state.vectorEditLatched).toBe(true)

    await act(async () => { secondary.querySelector<HTMLButtonElement>('[data-testid="vector-edit-eraser"]')!.click() })
    expect(editor.state.tool).toBe('eraser')
    expect(editor.state.vectorEditLatched).toBe(true)
    expect(chosen).toEqual(['vector-lasso', 'eraser'])

    // Creation-tool-hint must not collide with the secondary toolbar while eraser/pen is active inside vector edit.
    await act(async () => {
      root!.render(
        <div className="editor-shell" data-ui-mode="figma">
          <div className="canvas-workspace">
            <AppDesignToolbar
              {...makeToolbarProps(editor, {
                figmaVectorEdit: true,
                dockedVector: editor.state.doc.nodes[rect.id],
                chooseTool: tool => { chosen.push(tool); editor.set({ tool }) },
                exitVectorEdit: () => { exited += 1; editor.set({ tool: 'select' }) },
              })}
            />
          </div>
        </div>,
      )
    })
    expect(host!.querySelector('.creation-tool-hint')).toBeNull()

    await act(async () => { host!.querySelector<HTMLButtonElement>('[data-testid="vector-edit-done"]')!.click() })
    expect(exited).toBe(1)
    expect(editor.state.tool).toBe('select')
    expect(editor.state.vectorEditLatched).toBe(false)

    // Without dockedVector (e.g., multi-shape vector edit), AppDesignToolbar still keeps the main bottom toolbelt
    // and floats FigmaVectorEditToolbar above it with icons for every button.
    editor.set({ tool: 'vector' })
    await act(async () => {
      root!.render(
        <div className="editor-shell" data-ui-mode="figma">
          <div className="canvas-workspace">
            <AppDesignToolbar
              {...makeToolbarProps(editor, {
                figmaVectorEdit: true,
                dockedVector: null,
              })}
            />
          </div>
        </div>,
      )
    })
    expect(host!.querySelector('.figma-workspace-tools .figma-toolbelt-mode')).not.toBeNull()
    const fallbackSecondary = host!.querySelector('[data-testid="figma-vector-secondary-toolbar"]')!
    expect(fallbackSecondary).not.toBeNull()
    const fallbackButtons = [...fallbackSecondary.querySelectorAll<HTMLButtonElement>('button')]
    expect(fallbackButtons.length).toBeGreaterThanOrEqual(8)
    expect(fallbackButtons.every(btn => btn.querySelector('svg') !== null)).toBe(true)
  })

  test('2. vector-lasso and eraser stay latched inside vector edit but never latch outside it', () => {
    expect(nextVectorEditLatch('vector-lasso', false)).toBe(false)
    expect(nextVectorEditLatch('eraser', false)).toBe(false)
    expect(vectorEditChrome('vector-lasso', false)).toEqual({ active: false, latched: false })
    expect(vectorEditChrome('eraser', false)).toEqual({ active: false, latched: false })

    expect(nextVectorEditLatch('vector-lasso', true)).toBe(true)
    expect(nextVectorEditLatch('eraser', true)).toBe(true)
    expect(vectorEditChrome('vector-lasso', true)).toEqual({ active: true, latched: true })
    expect(vectorEditChrome('eraser', true)).toEqual({ active: true, latched: true })
  })

  test('3. Standalone FigmaVectorEditToolbar and VectorEditBar render icons for every tool including Lasso & Erase', async () => {
    const { editor, rect } = makeEditor('Icon Coverage')
    editor.select([rect.id])
    editor.set({ tool: 'vector' })

    await act(async () => {
      root!.render(
        <>
          <FigmaVectorEditToolbar tool="vector" locale="en" disabled={false} onTool={() => {}} onDone={() => {}} />
          <VectorEditBar mode="figma" editor={editor} node={rect} tool="vector" locale="en" />
        </>,
      )
    })

    const toolbars = [...host!.querySelectorAll('[data-testid="vector-edit-toolbar"]')]
    expect(toolbars).toHaveLength(2)
    for (const bar of toolbars) {
      const buttons = [...bar.querySelectorAll<HTMLButtonElement>('button')]
      expect(buttons.length).toBeGreaterThanOrEqual(8)
      for (const btn of buttons) {
        expect(btn.querySelector('svg'), `SVG missing on ${btn.dataset.testid}`).not.toBeNull()
      }
      expect(bar.querySelector('[data-testid="vector-edit-vector-lasso"]')).not.toBeNull()
      expect(bar.querySelector('[data-testid="vector-edit-eraser"]')).not.toBeNull()
    }
  })

  test('4. Figma Inspector switches to focused Vector panel with 6 alignment icons, X/Y, 4 SVG mirroring icons, corner radius, Fill & Stroke, hiding Layout/Appearance/Effects/Export', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const { editor, rect } = makeEditor('Figma Focused Vector Inspector')
    editor.select([rect.id])
    editor.set({ tool: 'vector', editingVertex: null, editingVertices: [] })

    function LiveInspector() {
      useSyncExternalStore(editor.subscribe, editor.snapshot)
      return (
        <PendingEditContext.Provider value={editor}>
          <Inspector editor={editor} />
        </PendingEditContext.Provider>
      )
    }

    await act(async () => { root!.render(<LiveInspector />) })

    const inspector = host!.querySelector('aside.inspector')!
    expect(inspector.getAttribute('data-vector-edit')).toBe('figma')
    // Title switches to Vector / 矢量, hiding the 6 general layer action icons.
    expect(inspector.querySelector('[data-testid="figma-vector-inspector-title"]')?.textContent).toBe('矢量')
    expect(inspector.querySelector('.property-context-actions')).toBeNull()

    // Allowed sections ONLY: vector-anchors, fill, stroke.
    const sections = [...inspector.querySelectorAll<HTMLElement>('[data-property-section]')].map(el => el.dataset.propertySection)
    expect(sections).toEqual(['vector-anchors', 'fill', 'stroke'])
    expect(inspector.querySelector('[data-property-section="position"]')).toBeNull()
    expect(inspector.querySelector('[data-property-section="layout"]')).toBeNull()
    expect(inspector.querySelector('[data-property-section="appearance"]')).toBeNull()
    expect(inspector.querySelector('[data-property-section="effects"]')).toBeNull()
    expect(inspector.querySelector('[data-property-section="export"]')).toBeNull()

    // Alignment row has exactly 6 icon buttons (no overflow menu or tidy button).
    const alignRow = inspector.querySelector('[data-testid="figma-vector-alignment"]')!
    expect(alignRow).not.toBeNull()
    expect(alignRow.querySelectorAll('button')).toHaveLength(6)
    expect(alignRow.querySelector('.alignment-more')).toBeNull()

    // Position X/Y inputs appear immediately (disabled until an anchor is selected).
    expect(inspector.querySelector<HTMLInputElement>('input[aria-label="锚点 X"]')?.disabled).toBe(true)
    expect(inspector.querySelector<HTMLInputElement>('input[aria-label="锚点 Y"]')?.disabled).toBe(true)

    // Mirroring segmented control renders 4 graphical SVG buttons with zero raw text labels.
    const mirrorButtons = [...inspector.querySelectorAll<HTMLButtonElement>('.vector-point-modes > button')]
    expect(mirrorButtons).toHaveLength(4)
    expect(mirrorButtons.map(b => b.dataset.testid)).toEqual([
      'vector-point-mode-straight',
      'vector-point-mode-independent',
      'vector-point-mode-asymmetric',
      'vector-point-mode-mirrored',
    ])
    for (const btn of mirrorButtons) {
      expect(btn.querySelector('svg')).not.toBeNull()
      expect(btn.textContent?.trim()).toBe('')
      expect(btn.getAttribute('aria-label')).toBeTruthy()
    }

    // Selecting an anchor enables Position X/Y, Mirroring buttons, and Corner radius.
    const firstVertex = editableNetwork(rect, false).vertices[0].id
    await act(async () => { editor.set({ editingVertex: firstVertex, editingVertices: [firstVertex] }) })
    expect(inspector.querySelector<HTMLInputElement>('input[aria-label="锚点 X"]')?.disabled).toBe(false)
    expect(inspector.querySelector<HTMLInputElement>('input[aria-label="锚点 Y"]')?.disabled).toBe(false)
    expect(inspector.querySelector<HTMLInputElement>('input[aria-label="顶点圆角"]')?.disabled).toBe(false)
    expect(inspector.querySelector<HTMLButtonElement>('[data-testid="vector-point-mode-straight"]')?.getAttribute('aria-pressed')).toBe('true')

    // Staying on latched sub-tools (lasso, eraser, paint-bucket, bend, cut, pen) keeps focused Vector panel active.
    for (const subTool of ['vector-lasso', 'paint-bucket', 'bend', 'cut', 'eraser', 'pen'] as const) {
      await act(async () => { editor.set({ tool: subTool }) })
      expect(host!.querySelector('aside.inspector')?.getAttribute('data-vector-edit')).toBe('figma')
      expect(host!.querySelector('[data-property-section="layout"]')).toBeNull()
      expect(host!.querySelector('[data-property-section="appearance"]')).toBeNull()
      expect(host!.querySelector('[data-property-section="effects"]')).toBeNull()
      expect(host!.querySelector('[data-property-section="export"]')).toBeNull()
    }

    // English title switches to "Vector" and Mirroring retains exact tooltips.
    await act(async () => { interfacePreference.set({ uiMode: 'figma', locale: 'en' }) })
    expect(host!.querySelector('[data-testid="figma-vector-inspector-title"]')?.textContent).toBe('Vector')
    expect([...host!.querySelectorAll<HTMLButtonElement>('[data-testid^="vector-point-mode-"]')].map(b => b.title)).toEqual([
      'Corner', 'No mirroring', 'Mirror angle', 'Mirror angle and length',
    ])

    // Exiting vector edit restores full Figma Inspector sections.
    await act(async () => { editor.set({ tool: 'select', editingVertex: null, editingVertices: [] }) })
    expect(host!.querySelector('aside.inspector')?.getAttribute('data-vector-edit')).toBeNull()
    expect(host!.querySelector('.property-context-actions')).not.toBeNull()
    expect(host!.querySelector('[data-property-section="position"]')).not.toBeNull()
    expect(host!.querySelector('[data-property-section="layout"]')).not.toBeNull()
    expect(host!.querySelector('[data-property-section="appearance"]')).not.toBeNull()
    expect(host!.querySelector('[data-property-section="fill"]')).not.toBeNull()
    expect(host!.querySelector('[data-property-section="stroke"]')).not.toBeNull()
    expect(host!.querySelector('[data-property-section="effects"]')).not.toBeNull()
    expect(host!.querySelector('[data-property-section="export"]')).not.toBeNull()
  })

  test('5. Sketch Vector Edit Mode mounts zero floating VectorEditBar capsules at canvas bottom across vector/paint-bucket/cut', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const { editor, rect } = makeEditor('Sketch Vector Edit Isolation')
    editor.select([rect.id])
    editor.set({ tool: 'vector', view: { x: 0, y: 0, zoom: 1 } })

    function SketchWorkspace() {
      useSyncExternalStore(editor.subscribe, editor.snapshot)
      return (
        <PendingEditContext.Provider value={editor}>
          <Canvas editor={editor} />
          <Inspector editor={editor} />
        </PendingEditContext.Provider>
      )
    }

    await act(async () => { root!.render(<SketchWorkspace />) })

    for (const sketchTool of ['vector', 'paint-bucket', 'cut'] as const) {
      await act(async () => { editor.set({ tool: sketchTool }) })
      // Zero Figma-style floating VectorEditBar capsules leaked on Sketch canvas bottom.
      expect(host!.querySelector('[data-testid="vector-edit-toolbar"]')).toBeNull()
      expect(host!.querySelector('.vector-edit-bar')).toBeNull()
      // Sketch native right inspector owns all anchor & vector quick-tool controls.
      expect(host!.querySelector('[data-testid="sketch-point-controls"]')).not.toBeNull()
      expect(host!.querySelector('[data-testid="vector-tool-paint"]')).not.toBeNull()
      expect(host!.querySelector('[data-testid="vector-tool-scissors"]')).not.toBeNull()
    }

    // Switching back to Figma restores the icon+label Figma vector edit bar on standalone Canvas.
    await act(async () => {
      interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
      editor.set({ tool: 'vector' })
    })
    const figmaBar = host!.querySelector('[data-testid="vector-edit-toolbar"]')!
    expect(figmaBar).not.toBeNull()
    expect(figmaBar.getAttribute('data-ui-mode')).toBe('figma')
    expect(figmaBar.querySelectorAll('.vector-edit-bar-tools svg').length).toBe(8)
  })

  test('6. Direct FigmaVectorPointControls renders graphical SVG mirroring buttons and preserves editing behavior', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const { editor, rect } = makeEditor('Direct Point Controls')
    const v0 = editableNetwork(rect, false).vertices[0].id
    editor.select([rect.id])
    editor.set({ tool: 'vector', editingVertex: v0, editingVertices: [v0] })

    await act(async () => {
      root!.render(
        <PendingEditContext.Provider value={editor}>
          <FigmaVectorPointControls editor={editor} node={editor.state.doc.nodes[rect.id]} styleScale={1} />
        </PendingEditContext.Provider>,
      )
    })

    const mirrorButtons = [...host!.querySelectorAll<HTMLButtonElement>('.vector-point-modes > button')]
    expect(mirrorButtons).toHaveLength(4)
    expect(mirrorButtons.every(b => b.querySelector('svg') !== null && b.textContent?.trim() === '')).toBe(true)

    await act(async () => {
      host!.querySelector<HTMLButtonElement>('[data-testid="vector-point-mode-mirrored"]')!.click()
    })
    expect(editor.state.doc.nodes[rect.id].network?.curveModes?.[v0]).toBe('mirrored')
  })
})
