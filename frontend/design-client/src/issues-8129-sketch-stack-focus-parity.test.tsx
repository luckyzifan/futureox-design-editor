// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import postcss from 'postcss'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Inspector } from './Inspector'
import { Layers } from './Layers'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { requestLayoutSuggestion } from './layout-suggestion-request'
import { blank, defaultLayout, defaultLayoutGrid, defaultSizing, node } from './model'
import { PendingEditContext } from './pending-edit-context'
import { sketchFrameAdjustsContent } from './sketch-frame-resize'
import { installTestGlobals } from './test-dom'

const SRC_DIR = dirname(fileURLToPath(import.meta.url))

let root: Root | null = null
let mount: HTMLDivElement | null = null
const editors: Editor[] = []

function track(editor: Editor): Editor {
  editors.push(editor)
  return editor
}

function readCss(name: string): string {
  return readFileSync(resolve(SRC_DIR, name), 'utf8')
}

function LiveInspector({ editor }: { editor: Editor }) {
  useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
  const uiMode = interfacePreference.getSnapshot().uiMode
  return (
    <PendingEditContext.Provider value={editor}>
      <div className="editor-shell" data-ui-mode={uiMode}>
        <div className="properties-workspace">
          <div className="properties-content">
            <Inspector editor={editor} />
          </div>
        </div>
      </div>
    </PendingEditContext.Provider>
  )
}

function LiveLayers({ editor }: { editor: Editor }) {
  useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
  const uiMode = interfacePreference.getSnapshot().uiMode
  return (
    <PendingEditContext.Provider value={editor}>
      <div className="editor-shell" data-ui-mode={uiMode}>
        <Layers editor={editor} showPages={false} />
      </div>
    </PendingEditContext.Provider>
  )
}

beforeEach(() => {
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    requestAnimationFrame: (cb: FrameRequestCallback) => {
      cb(0)
      return 1
    },
    cancelAnimationFrame: () => {},
  })
  interfacePreference.reset()
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  if (root) {
    await act(async () => { root?.unmount() })
    root = null
  }
  mount?.remove()
  mount = null
  while (editors.length) editors.pop()?.dispose()
  interfacePreference.reset()
  vi.restoreAllMocks()
})

describe('#8129 Sketch 2026 Stack alignment selects, Frame header, plain Frame layout consolidation & Focus Mode default', () => {
  test('1. sketch-stack-controls.css excludes .app-select-trigger from icon-button grid/padding rules and keeps Stack selects single-line flex', async () => {
    const css = readCss('sketch-stack-controls.css')
    const ast = postcss.parse(css)
    const decls = (selectorMatch: (selector: string) => boolean) => {
      const found: Record<string, string> = {}
      ast.walkRules(rule => {
        if (!selectorMatch(rule.selector)) return
        rule.walkDecls(decl => { found[decl.prop] = decl.value })
      })
      return found
    }

    // No unscoped `button` rule sets display: grid inside .sketch-stack-controls.
    let unscopedGridButton = false
    let unscopedStackGridButton = false
    ast.walkRules(rule => {
      const sel = rule.selector.trim()
      if (sel === 'button') {
        rule.walkDecls('display', decl => {
          if (decl.value.includes('grid')) unscopedGridButton = true
        })
      }
      if (/^:is\(\.sketch-stack-grid,\s*\.sketch-stack-padding\)\s+button$/.test(sel)) {
        unscopedStackGridButton = true
      }
    })
    expect(unscopedGridButton).toBe(false)
    expect(unscopedStackGridButton).toBe(false)

    expect(decls(s => s.trim() === 'button:not(.app-select-trigger)')).toMatchObject({
      display: 'grid',
      'place-items': 'center',
    })
    expect(decls(s => s.trim() === ':is(.sketch-stack-grid, .sketch-stack-padding) button:not(.app-select-trigger)')).toMatchObject({
      height: '25px',
      padding: '0',
    })
    expect(decls(s => s.trim() === '.app-select > .app-select-trigger')).toMatchObject({
      display: 'inline-flex',
      'align-items': 'center',
      'justify-content': 'space-between',
    })

    // Mounted DOM verification on a Sketch Stack Frame with wrap enabled.
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Sketch Stack 8129')
    const frame = node('frame', 0, 0, 280, 140)
    frame.name = 'Card Stack'
    frame.layout = { ...defaultLayout(), mode: 'horizontal', wrap: true, justify: 'start', align: 'start' }
    const child = node('rectangle', 0, 0, 60, 40)
    frame.children = [child.id]
    doc.nodes[frame.id] = frame
    doc.nodes[child.id] = child
    doc.pages[0].children = [frame.id]
    const editor = track(new Editor(doc))
    editor.select([frame.id])

    await act(async () => { root?.render(<LiveInspector editor={editor} />) })

    const stackGrid = mount?.querySelector('.sketch-stack-grid')
    expect(stackGrid).not.toBeNull()
    const selectTriggers = [...(stackGrid?.querySelectorAll<HTMLButtonElement>('button.app-select-trigger') ?? [])]
    // Horizontal justify, cross-axis align, and wrap alignment triggers all mount cleanly.
    expect(selectTriggers).toHaveLength(3)
    for (const trigger of selectTriggers) {
      expect(trigger.querySelector('.app-select-label')).not.toBeNull()
      expect(trigger.querySelector('.app-select-chevron')?.textContent).toBe('▾')
    }
    expect(selectTriggers[0].getAttribute('aria-label')).toBe('主轴分布')
    expect(selectTriggers[0].querySelector('.app-select-label')?.textContent).toBe('左')
    expect(selectTriggers[1].getAttribute('aria-label')).toBe('交叉轴对齐')
    expect(selectTriggers[1].querySelector('.app-select-label')?.textContent).toBe('顶部')

    // Changing 主轴分布 through the in-app listbox commits to the document (Sketch stores center as unsafe-center).
    await act(async () => { selectTriggers[0].click() })
    const centerOpt = document.querySelector<HTMLButtonElement>('[role="listbox"] [role="option"][data-value="center"]')
    expect(centerOpt).not.toBeNull()
    await act(async () => { centerOpt?.click() })
    expect(editor.state.doc.nodes[frame.id].layout?.justify).toBe('unsafe-center')
    expect(mount?.querySelector('.sketch-stack-grid button.app-select-trigger[aria-label="主轴分布"] .app-select-label')?.textContent).toBe('居中')

    // Negative control: direction radio buttons remain non-select icon buttons.
    const dirButtons = [...(stackGrid?.querySelectorAll<HTMLButtonElement>('.sketch-stack-direction button') ?? [])]
    expect(dirButtons).toHaveLength(2)
    expect(dirButtons.every(btn => !btn.classList.contains('app-select-trigger'))).toBe(true)
  })

  test('2. sketch-workspace.css keeps .sketch-container-type (画框 ▾ / Frame ▾) unshrunk while truncating the layer name first', async () => {
    const css = readCss('sketch-workspace.css')
    expect(css).toMatch(/\.inspector\[data-node-id\] \.panel-tabs > :first-child\s*\{[^}]*flex:\s*0 0 auto;[^}]*white-space:\s*nowrap;/)
    expect(css).toMatch(/\.inspector \.sketch-container-type\s*\{[^}]*flex:\s*0 0 auto;[^}]*white-space:\s*nowrap;/)
    expect(css).toMatch(/\.inspector \.panel-tabs \.app-select\.sketch-container-type \.app-select-label\s*\{[^}]*flex:\s*0 0 auto;[^}]*overflow:\s*visible;[^}]*text-overflow:\s*clip;[^}]*white-space:\s*nowrap;/)
    expect(css).toMatch(/\.inspector \.inspector-layer-name\s*\{[^}]*flex:\s*1 1 0;[^}]*min-width:\s*0;[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis;[^}]*white-space:\s*nowrap;/)

    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Header Frame 8129')
    const frame = node('frame', 0, 0, 320, 240)
    frame.name = 'VeryLongArtboardNameThatShouldEllipsizeBeforeContainerType'
    frame.locked = true
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]
    const editor = track(new Editor(doc))
    editor.select([frame.id])

    await act(async () => { root?.render(<LiveInspector editor={editor} />) })

    const tabs = mount?.querySelector('.inspector[data-node-id] .panel-tabs')
    expect(tabs?.firstElementChild?.classList.contains('sketch-container-type')).toBe(true)
    expect(tabs?.querySelector('.sketch-container-type .app-select-label')?.textContent).toBe('画框')
    expect(tabs?.querySelector('.sketch-container-type .app-select-chevron')?.textContent).toBe('▾')
    expect(tabs?.querySelector('[data-testid="inspector-layer-name"]')?.textContent).toBe(frame.name)

    await act(async () => { interfacePreference.set({ uiMode: 'sketch', locale: 'en' }) })
    expect(tabs?.querySelector('.sketch-container-type .app-select-label')?.textContent).toBe('Frame')
  })

  test('3. Sketch unifies frame clipping as [role="switch"] 裁剪内容 and converges plain non-stack Frame layout controls', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Plain vs Stack Frame 8129')
    doc.schemaVersion = 4
    const plain = node('frame', 0, 0, 320, 240)
    plain.name = 'Plain Frame'
    plain.clip = true
    const plainChildA = node('rectangle', 20, 20, 80, 40)
    const plainChildB = node('rectangle', 120, 20, 80, 40)
    plain.children = [plainChildA.id, plainChildB.id]

    const stack = node('frame', 400, 0, 320, 240)
    stack.name = 'Stack Frame'
    stack.clip = true
    stack.layout = { ...defaultLayout(), mode: 'horizontal' }
    const stackChild = node('rectangle', 0, 0, 80, 40)
    stack.children = [stackChild.id]

    const legacyFrame = node('frame', 800, 0, 240, 120)
    legacyFrame.name = 'Legacy Smart Frame'
    doc.designSystem = {
      ...emptySystem(),
      sketchContainers: {
        nodeMetadata: {
          [legacyFrame.id]: {
            bindings: {
              sketchInferredGroupLayout: JSON.stringify({
                _class: 'MSImmutableInferredGroupLayout',
                axis: 0,
                layoutAnchor: 0,
              }),
            },
          },
        },
      },
    }

    const group = node('group', 0, 320, 160, 80)
    const groupChild = node('rectangle', 0, 0, 60, 40)
    group.children = [groupChild.id]

    for (const item of [plain, plainChildA, plainChildB, stack, stackChild, legacyFrame, group, groupChild]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children = [plain.id, stack.id, legacyFrame.id, group.id]

    const editor = track(new Editor(doc))
    editor.select([plain.id])
    await act(async () => { root?.render(<LiveInspector editor={editor} />) })

    const layoutSection = () => mount?.querySelector<HTMLElement>('[data-property-section="layout"]')

    // Plain Sketch Frame: unified [role="switch"] 裁剪内容 directly visible, no legacy checkbox.
    const plainClipLabel = layoutSection()?.querySelector<HTMLLabelElement>('label.geometry-clip.sketch-stack-switch')
    const plainClipSwitch = plainClipLabel?.querySelector<HTMLInputElement>('input[type="checkbox"][role="switch"]')
    expect(plainClipLabel).not.toBeNull()
    expect(plainClipLabel?.textContent?.trim()).toBe('裁剪内容')
    expect(plainClipSwitch?.getAttribute('aria-label')).toBe('裁剪超出内容')
    expect(plainClipSwitch?.checked).toBe(true)
    expect(layoutSection()?.querySelector('label.geometry-clip input[type="checkbox"]:not([role="switch"])')).toBeNull()

    // Toggling plain frame clip switch mutates doc.nodes[plain.id].clip and supports undo.
    await act(async () => { plainClipSwitch?.click() })
    expect(editor.state.doc.nodes[plain.id].clip).toBe(false)
    await act(async () => { editor.undo() })
    expect(editor.state.doc.nodes[plain.id].clip).toBe(true)

    // English locale shows 'Clip content' on the switch.
    await act(async () => { interfacePreference.set({ uiMode: 'sketch', locale: 'en' }) })
    expect(layoutSection()?.querySelector('label.geometry-clip.sketch-stack-switch')?.textContent?.trim()).toBe('Clip content')
    await act(async () => { interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' }) })

    // Plain Sketch Frame omits the 3-button .layout-flow bar and top-level sizing/constrain wall.
    expect(layoutSection()?.querySelector('.layout-flow')).toBeNull()
    expect(layoutSection()?.querySelector('.sketch-sizing-modes')).toBeNull()
    expect(layoutSection()?.querySelector('[data-testid="sketch-constrain-size-toggle"]')).toBeNull()

    // Secondary options (Adjust content on resize, Suggest Stack, legacy Smart Layout, empty Layout Grid)
    // live inside a collapsed <details> disclosure, never flat-expanded by default.
    const details = layoutSection()?.querySelector<HTMLDetailsElement>('[data-testid="sketch-frame-layout-options"]')
    expect(details).not.toBeNull()
    expect(details?.open).toBe(false)
    expect(layoutSection()?.querySelector('.geometry-adjust-content')?.closest('details')).toBe(details)
    expect(layoutSection()?.querySelector('.layout-suggestions')?.closest('details')).toBe(details)
    expect(layoutSection()?.querySelector('[data-testid="sketch-smart-layout-editor"]')?.closest('details')).toBe(details)
    expect(layoutSection()?.querySelector('.layout-grid-list')?.closest('details')).toBe(details)

    // Adjust content on resize switch inside disclosure still works cleanly.
    const adjustSwitch = details?.querySelector<HTMLInputElement>('input[role="switch"][aria-label="调整大小时调整内容"]')
    expect(adjustSwitch).not.toBeNull()
    expect(sketchFrameAdjustsContent(editor.state.doc, editor.state.doc.nodes[plain.id])).toBe(true)
    await act(async () => { adjustSwitch?.click() })
    expect(sketchFrameAdjustsContent(editor.state.doc, editor.state.doc.nodes[plain.id])).toBe(false)
    await act(async () => { editor.undo() })

    // Triggering Suggest Stack via menu request auto-opens the disclosure so the preview is visible.
    await act(async () => { requestLayoutSuggestion(editor) })
    expect(details?.open).toBe(true)
    expect(details?.querySelector('[role="region"][aria-label="建议布局预览"]')).not.toBeNull()

    // When a plain frame has an authored layout grid, LayoutGuidePanel surfaces outside the collapsed disclosure.
    await act(async () => {
      editor.updateProperties([plain.id], target => { target.layoutGrids = [defaultLayoutGrid()] }, '添加布局网格')
    })
    const activeGrid = layoutSection()?.querySelector('.layout-grid-list')
    expect(activeGrid).not.toBeNull()
    expect(activeGrid?.closest('[data-testid="sketch-frame-layout-options"]')).toBeNull()

    // Stack Frame uses the identical [role="switch"] 裁剪内容 control without flat adjust-content clutter.
    await act(async () => { editor.select([stack.id]) })
    const stackClipLabel = layoutSection()?.querySelector<HTMLLabelElement>('label.geometry-clip.sketch-stack-switch')
    const stackClipSwitch = stackClipLabel?.querySelector<HTMLInputElement>('input[type="checkbox"][role="switch"]')
    expect(stackClipLabel?.textContent?.trim()).toBe('裁剪内容')
    expect(stackClipSwitch?.getAttribute('aria-label')).toBe('裁剪超出内容')
    expect(layoutSection()?.querySelector('[data-testid="sketch-stack-controls"]')).not.toBeNull()
    expect(layoutSection()?.querySelector('.sketch-sizing-modes')).not.toBeNull()
    // Adjust-content lives inside Stack Settings popover rather than directly above sizing modes.
    expect(layoutSection()?.querySelector('.geometry-adjust-content')?.closest('.sketch-stack-settings')).not.toBeNull()

    // Negative control 1: Sketch Frame with existing legacy Smart Layout surfaces it directly.
    await act(async () => { editor.select([legacyFrame.id]) })
    expect(layoutSection()?.querySelector('[data-testid="sketch-frame-layout-options"]')).toBeNull()
    expect(layoutSection()?.querySelector('[data-testid="sketch-legacy-smart-layout"]')).not.toBeNull()

    // Negative control 2: Sketch Group omits clip switch and keeps group layout controls.
    await act(async () => { editor.select([group.id]) })
    expect(layoutSection()?.querySelector('label.geometry-clip')).toBeNull()
    expect(layoutSection()?.querySelector('[data-testid="sketch-smart-layout-editor"]')).not.toBeNull()

    // Negative control 3: Figma plain Frame retains standard Figma checkbox clipping (non-switch).
    await act(async () => {
      interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
      editor.select([plain.id])
    })
    const figmaClip = layoutSection()?.querySelector<HTMLInputElement>('label.geometry-clip input[type="checkbox"]')
    expect(figmaClip).not.toBeNull()
    expect(figmaClip?.getAttribute('role')).toBeNull()
    expect(layoutSection()?.querySelector('[data-testid="sketch-frame-layout-options"]')).toBeNull()
  })

  test('4. Sketch Layers Focus Mode defaults to OFF on mount and mode switch, and toggles on manual click or shortcut', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Sketch Focus Default 8129')
    const frameA = node('frame', 0, 0, 200, 160)
    frameA.name = 'Frame A'
    const childA = node('rectangle', 20, 20, 60, 40)
    childA.name = 'Child A'
    frameA.children = [childA.id]

    const frameB = node('frame', 260, 0, 200, 160)
    frameB.name = 'Frame B'
    const childB = node('rectangle', 20, 20, 60, 40)
    childB.name = 'Child B'
    frameB.children = [childB.id]
    frameB.sizing = { ...defaultSizing() }

    for (const item of [frameA, childA, frameB, childB]) doc.nodes[item.id] = item
    doc.pages[0].children = [frameA.id, frameB.id]

    const editor = track(new Editor(doc))
    editor.select([childA.id])

    await act(async () => { root?.render(<LiveLayers editor={editor} />) })

    const focusBtn = () => mount?.querySelector<HTMLButtonElement>('.sketch-focus-list')
    expect(focusBtn()?.getAttribute('aria-pressed')).toBe('false')
    expect(mount?.querySelector('[data-testid="sketch-focus-status"]')).toBeNull()
    // Unrelated sibling frame remains visible in the layer tree when Focus Mode is OFF.
    expect(mount?.querySelector(`[data-layer-id="${frameB.id}"]`)).not.toBeNull()

    // Switching Figma -> Sketch must also start with Focus Mode OFF.
    await act(async () => { interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' }) })
    await act(async () => { interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' }) })
    expect(focusBtn()?.getAttribute('aria-pressed')).toBe('false')
    expect(mount?.querySelector('[data-testid="sketch-focus-status"]')).toBeNull()
    expect(mount?.querySelector(`[data-layer-id="${frameB.id}"]`)).not.toBeNull()

    // Manual click enables Focus Mode, shows status bar, and hides unrelated roots.
    await act(async () => { focusBtn()?.click() })
    expect(focusBtn()?.getAttribute('aria-pressed')).toBe('true')
    const status = mount?.querySelector<HTMLElement>('[data-testid="sketch-focus-status"]')
    expect(status).not.toBeNull()
    expect(status?.textContent).toContain('聚焦模式')
    expect(status?.textContent).toContain('Frame A')
    expect(mount?.querySelector(`[data-layer-id="${frameB.id}"]`)).toBeNull()

    // Clicking '显示全部' turns Focus Mode back off and restores Frame B.
    const showAll = status?.querySelector<HTMLButtonElement>('button[aria-label="关闭聚焦模式"]')
    expect(showAll).not.toBeNull()
    await act(async () => { showAll?.click() })
    expect(focusBtn()?.getAttribute('aria-pressed')).toBe('false')
    expect(mount?.querySelector('[data-testid="sketch-focus-status"]')).toBeNull()
    expect(mount?.querySelector(`[data-layer-id="${frameB.id}"]`)).not.toBeNull()
  })
})
