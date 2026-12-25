// @vitest-environment jsdom
// #6754: Sketch context menu height/overflow on 1440×900, blank-canvas Paste
// shortcut & English Title Case, 125% zoom scroll-hint alignment, Sketch vector
// point-edit menu wording/commands, Canvas.onContextMenu nativeSource guard,
// and Inspector/toolbar CSS overlap fixes.
import { readFileSync } from 'node:fs'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import postcss, { type Declaration, type Rule } from 'postcss'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { CanvasContextMenu } from './CanvasContextMenu'
import { canvasContextItems } from './canvas-menu-model'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
const editors: Editor[] = []
const sketchContext = { profile: 'sketch-like' as const, platform: 'mac' as const, desktop: true, uiMode: 'sketch' as const }

const readSource = (relative: string) => readFileSync(new URL(relative, import.meta.url), 'utf8')
const declarations = (rule: Rule): Record<string, string> => Object.fromEntries(
  rule.nodes.filter((item): item is Declaration => item.type === 'decl').map(item => [item.prop, item.value]),
)

function track(editor: Editor) {
  editors.push(editor)
  return editor
}

beforeEach(() => {
  Element.prototype.scrollTo = () => {}
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = undefined
  host?.remove()
  host = undefined
  while (editors.length) editors.pop()?.dispose()
  delete document.documentElement.dataset.interfaceScale
  document.documentElement.style.removeProperty('--workspace-ui-scale')
  interfacePreference.reset()
})

test('6754 defect 1: Sketch context menu fits within 1440×900 with Export/Hotspot/Plugins visible, blank Paste shows ⌘V, and English uses Title Case', async () => {
  const doc = blank('Compact menu')
  const frame = node('frame', 0, 0, 400, 300)
  const vector = node('vector', 20, 20, 100, 80)
  vector.network = {
    vertices: [{ id: 'v1', x: 0, y: 0 }, { id: 'v2', x: 100, y: 0 }, { id: 'v3', x: 50, y: 80 }],
    edges: [{ id: 'e1', from: 'v1', to: 'v2' }, { id: 'e2', from: 'v2', to: 'v3' }, { id: 'e3', from: 'v3', to: 'v1' }],
    fillRule: 'nonzero',
  }
  const text = node('text', 20, 120, 180, 30)
  text.text = 'Hello Sketch'
  frame.children = [vector.id, text.id]
  doc.nodes = { [frame.id]: frame, [vector.id]: vector, [text.id]: text }
  doc.pages[0].children = [frame.id]
  const editor = track(new Editor(doc))

  const estimateHeight = (menu: HTMLElement) => {
    const rows = menu.querySelectorAll('button[role^="menuitem"]').length
    const seps = menu.querySelectorAll('[role="separator"]').length
    return { rows, seps, estimatedPx: rows * 23 + seps * 9 + 12 }
  }

  // Vector node on canvas must stay well under 884px (1440×900 viewport minus 16px margin).
  editor.select([vector.id])
  await act(async () => {
    root!.render(<CanvasContextMenu editor={editor} x={40} y={40} worldPoint={{ x: 0, y: 0 }} origin="canvas" onClose={() => {}} />)
  })
  const vectorMenu = document.querySelector<HTMLElement>('[role="menu"].canvas-context-menu:not(.canvas-context-submenu)')!
  const vectorMetrics = estimateHeight(vectorMenu)
  expect(vectorMetrics.rows).toBeLessThanOrEqual(32)
  expect(vectorMetrics.estimatedPx).toBeLessThan(884)
  expect(vectorMenu.querySelector('[data-menu-command="convert-to-hotspot"]')).not.toBeNull()
  expect(vectorMenu.querySelector('[data-page-picker]')).not.toBeNull()
  expect(vectorMenu.querySelector('[data-plugin-picker]')).not.toBeNull()
  expect(vectorMenu.querySelector('[data-menu-command="export-selected"]')).not.toBeNull()

  // Folded items remain reachable in Transform >, Path >, and More >.
  await act(async () => { vectorMenu.querySelector<HTMLButtonElement>('[data-menu-group="transform"]')!.click() })
  const transformSub = document.querySelector<HTMLElement>('.canvas-context-submenu')!
  for (const cmd of ['fit-pixel-bounds', 'round-to-pixel', 'make-grid']) {
    expect(transformSub.querySelector(`[data-menu-command="${cmd}"]`), cmd).not.toBeNull()
  }
  await act(async () => { vectorMenu.querySelector<HTMLButtonElement>('[data-menu-group="path"]')!.click() })
  expect(document.querySelector('.canvas-context-submenu [data-menu-command="flatten-to-bitmap"]')).not.toBeNull()
  await act(async () => { vectorMenu.querySelector<HTMLButtonElement>('[data-menu-group="more"]')!.click() })
  expect(document.querySelector('.canvas-context-submenu [data-menu-command="edit-selection"]')).not.toBeNull()

  // Text node with Edit Text row also fits inside 1440×900.
  await act(async () => { editor.select([text.id]) })
  await act(async () => {
    root!.render(<CanvasContextMenu editor={editor} x={40} y={40} worldPoint={{ x: 0, y: 0 }} origin="canvas" onEditText={() => {}} onClose={() => {}} />)
  })
  const textMenu = document.querySelector<HTMLElement>('[role="menu"].canvas-context-menu:not(.canvas-context-submenu)')!
  expect(estimateHeight(textMenu).estimatedPx).toBeLessThan(884)

  // Blank-canvas Sketch Paste shows shortcut ⌘V.
  await act(async () => { editor.clearSelection() })
  const emptyItems = canvasContextItems(editor, sketchContext, 'sketch', 'empty-canvas')
  const paste = emptyItems.find(item => item.command === 'paste-here')!
  expect(paste.shortcut).toBe('⌘V')

  // English Sketch menu uses Title Case instead of Figma sentence case.
  await act(async () => {
    interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
    editor.select([vector.id])
  })
  const enItems = new Map(canvasContextItems(editor, sketchContext, 'sketch', 'canvas').map(item => [item.command, item]))
  expect(enItems.get('paste-in-place')?.label).toBe('Paste in Place')
  expect(enItems.get('paste-over-selection')?.label).toBe('Paste Over Selection')
  expect(enItems.get('flip-horizontal')?.label).toBe('Flip Horizontal')
  expect(enItems.get('flip-vertical')?.label).toBe('Flip Vertical')
  expect(enItems.get('rotate-90-left')?.label).toBe('Rotate 90° Left')
  expect(enItems.get('mask-selection')?.label).toBe('Use as Mask')

  await act(async () => { editor.update([vector.id], target => { target.mask = true }, 'Mark mask') })
  const maskedItems = new Map(canvasContextItems(editor, sketchContext, 'sketch', 'canvas').map(item => [item.command, item]))
  expect(maskedItems.get('mask-selection')?.label).toBe('Remove Mask')
})

test('6754 defect 2: 125% UI zoom scroll-hint aligns with scaled menu bottom, Sketch vector menu drops Figma commands/terms, and Canvas guards nativeSource', async () => {
  const prevWidth = window.innerWidth
  const prevHeight = window.innerHeight
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 900 })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 640 })
  document.documentElement.dataset.interfaceScale = '1.25'
  document.documentElement.style.setProperty('--workspace-ui-scale', '1.25')

  try {
    const doc = blank('Scaled scroll hint & vector menu')
    const vector = node('vector', 10, 10, 100, 100)
    vector.network = {
      vertices: [{ id: 'v1', x: 0, y: 0 }, { id: 'v2', x: 100, y: 0 }, { id: 'v3', x: 100, y: 100 }],
      edges: [{ id: 'e1', from: 'v1', to: 'v2' }, { id: 'e2', from: 'v2', to: 'v3' }, { id: 'e3', from: 'v3', to: 'v1' }],
      fillRule: 'nonzero',
    }
    doc.nodes = { [vector.id]: vector }
    doc.pages[0].children = [vector.id]
    const editor = track(new Editor(doc))
    editor.select([vector.id])

    await act(async () => {
      root!.render(<CanvasContextMenu editor={editor} x={100} y={100} worldPoint={{ x: 0, y: 0 }} origin="canvas" onClose={() => {}} />)
    })
    const menu = document.querySelector<HTMLElement>('[role="menu"].canvas-context-menu:not(.canvas-context-submenu)')!
    const topHint = document.querySelector<HTMLElement>('[data-testid="context-menu-scroll-top"]')!
    const bottomHint = document.querySelector<HTMLElement>('[data-testid="context-menu-scroll-bottom"]')!
    const menuMaxH = parseFloat(menu.style.maxHeight)
    const menuTop = parseFloat(menu.style.top)
    const scaledMenuBottom = menuTop + menuMaxH * 1.25
    const hintTop = parseFloat(bottomHint.style.top)
    const scaledHintBottom = hintTop + 14 * 1.25
    expect(Math.abs(scaledHintBottom - scaledMenuBottom)).toBeLessThan(0.5)
    expect(parseFloat(topHint.style.width)).toBe(226)
    expect(parseFloat(bottomHint.style.width)).toBe(226)

    // CSS scales .context-menu-scroll-hint alongside .canvas-context-menu.
    const stylesCss = readSource('./styles.css')
    expect(stylesCss).toMatch(/:root\[data-interface-scale\]\s+body\s*>\s*:is\([^)]*\.context-menu-scroll-hint/)

    // Sketch vector edit menu omits delete-and-heal and labels flatten as "合并".
    await act(async () => {
      root!.render(
        <CanvasContextMenu
          editor={editor}
          x={100}
          y={100}
          worldPoint={{ x: 0, y: 0 }}
          origin="canvas"
          vectorTarget={{ nodeId: vector.id, vertexId: 'v1', edgeId: 'e1' }}
          onClose={() => {}}
        />,
      )
    })
    const sketchVectorMenu = document.querySelector<HTMLElement>('[data-vector-context-menu="true"]')!
    expect(sketchVectorMenu.querySelector('[data-menu-command="delete-and-heal"]')).toBeNull()
    expect(sketchVectorMenu.querySelector('[data-menu-command="flatten"]')?.textContent?.trim()).toBe('合并')

    // Busy disables vector-edit-done too.
    await act(async () => { editor.set({ busy: true }) })
    await act(async () => {
      root!.render(
        <CanvasContextMenu
          editor={editor}
          x={100}
          y={100}
          worldPoint={{ x: 0, y: 0 }}
          origin="canvas"
          vectorTarget={{ nodeId: vector.id, vertexId: 'v1' }}
          onClose={() => {}}
        />,
      )
    })
    expect(document.querySelector<HTMLButtonElement>('[data-menu-command="vector-edit-done"]')?.disabled).toBe(true)

    // Figma vector edit menu keeps delete-and-heal and "展平".
    await act(async () => {
      editor.set({ busy: false })
      interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
    })
    await act(async () => {
      root!.render(
        <CanvasContextMenu
          editor={editor}
          x={100}
          y={100}
          worldPoint={{ x: 0, y: 0 }}
          origin="canvas"
          vectorTarget={{ nodeId: vector.id, vertexId: 'v1' }}
          onClose={() => {}}
        />,
      )
    })
    const figmaVectorMenu = document.querySelector<HTMLElement>('[data-vector-context-menu="true"]')!
    expect(figmaVectorMenu.querySelector('[data-menu-command="delete-and-heal"]')).not.toBeNull()
    expect(figmaVectorMenu.querySelector('[data-menu-command="flatten"]')?.textContent?.trim()).toBe('展平')

    // Canvas.onContextMenu guards nativeSource || openingSource.
    const canvasTsx = readSource('./Canvas.tsx')
    expect(canvasTsx).toMatch(/onContextMenu=\{e => \{\s*if \(nativeSource \|\| openingSource \|\| !host\.current\?\.contains\(e\.target as Node\)\) return/)
  } finally {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: prevWidth })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: prevHeight })
  }
})

test('6754 defect 3: Sketch frame orientation button does not overlap Scale and SketchToolbarNotices gets its own toolbar grid column', () => {
  const sketchCss = readSource('./sketch-workspace.css')
  const parsed = postcss.parse(sketchCss)

  // Non-frame #2951 rule stays intact, while frames with orientation button widen track 3 to auto.
  let frameTrackRule: Record<string, string> | undefined
  let noticesColumnRule: Record<string, string> | undefined
  let headerRightColumnRule: Record<string, string> | undefined
  let toolbarColumns: string | undefined
  parsed.walkRules(rule => {
    const sel = rule.selector.replace(/\s+/g, ' ').trim()
    if (sel.includes('.geometry-dimensions:not(.geometry-multiple-dimensions):has(.geometry-proportion-pair > .geometry-orientation)')) {
      frameTrackRule = declarations(rule)
    }
    if (sel === '.editor-header .sketch-toolbar-notices') noticesColumnRule = declarations(rule)
    if (sel === '.editor-header .header-right') headerRightColumnRule = declarations(rule)
    if (sel.includes('& > .editor-header.sketch-window-toolbar')) toolbarColumns = declarations(rule)['grid-template-columns']
  })

  expect(frameTrackRule?.['grid-template-columns']).toBe('repeat(2, minmax(0, 1fr)) auto 22px')
  expect(toolbarColumns).toBe('var(--workspace-layers-width) minmax(0, 1fr) auto auto var(--workspace-inspector-width)')
  expect(noticesColumnRule?.['grid-column']).toBe('4')
  expect(headerRightColumnRule?.['grid-column']).toBe('5')
  expect(sketchCss).toContain('grid-template-columns: auto minmax(48px, 1fr) auto auto auto;')

  // App.tsx places SketchToolbarNotices immediately before .header-right (never inside fixed inspector-width .header-right).
  const appTsx = readSource('./App.tsx')
  expect(appTsx).toMatch(/<SketchToolbarNotices[\s\S]{0,400}\/>\}<div className="header-right">/)
})
