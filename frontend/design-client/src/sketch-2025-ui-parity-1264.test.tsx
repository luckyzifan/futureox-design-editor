// Real React/jsdom + Editor + WASM .fd encode/decode covering Issue #1264 Sketch 2025.1.3 parity.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { parseDocumentJson } from './document-compact-json'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { CommandSearch } from './CommandSearch'
import { Inspector } from './Inspector'
import { PageList } from './PageList'
import type { PropertiesTab } from './prototype-chrome'
import { SketchInteractionPanel } from './SketchInteractionPanel'
import { SketchRotateCopiesDialog } from './SketchRotateCopiesDialog'
import { SketchPropertiesWorkspace } from './WorkspaceLayoutHosts'
import { canvasContextItems, canvasMenuItems } from './canvas-menu-model'
import { commandSearchEntries, filterCommandSearch, runCommandSearch } from './command-search'
import { recordCommandSearchUse, resetCommandSearchRecent } from './command-recent'
import { closeCommandSearch, requestCommandSearch } from './command-search-session'
import { dispatchEditorCommand } from './editor-commands'
import { dispatchEditorShortcut } from './editor-shortcuts'
import { Editor } from './engine'
import { VectorEngine, forma_decode_json, forma_encode_json, geometry_json } from './generated/design-kernel/design_kernel'
import type { KernelOptions } from './kernel/client'
import { interfacePreference } from './interface-preference'
import { sketchLayerPreference } from './sketch-layer-preference'
import { readSketchNodeBinding } from './sketch-node-bindings'
import { decodePngRgba } from './animation-export'
import { blank, node, paint, stroke, uid, type DesignDocument } from './model'
import { pathNetwork } from './path-network'
import { PendingEditContext } from './pending-edit-context'
import { shortcutPreference } from './shortcut-preference'
import { resolveShortcut, type ShortcutContext } from './shortcut-profiles'
import { SKETCH_ACTION_COMMANDS, sketchActionCommandLabel } from './tool-registry'

const sketchMac: ShortcutContext = { profile: 'sketch-like', platform: 'mac', desktop: true, uiMode: 'sketch' }
const figmaMac: ShortcutContext = { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' }

let dom: JSDOM
let root: Root
let mount: HTMLDivElement
let canvas: HTMLDivElement
const editors: Editor[] = []

function roundtripFd(doc: DesignDocument): DesignDocument {
  return parseDocumentJson(forma_decode_json(forma_encode_json(JSON.stringify(doc)))) as DesignDocument
}

function makeEditor(doc: DesignDocument): Editor {
  const instance = new Editor(doc)
  Object.assign(instance, {
    runGeometry: async (payload: unknown) => JSON.parse(geometry_json(JSON.stringify(payload))),
  })
  editors.push(instance)
  return instance
}

function press(target: EventTarget, key: string, init: KeyboardEventInit & { code?: string; keyCode?: number } = {}) {
  const code = init.code ?? (key.length === 1 && /[a-z]/i.test(key) ? `Key${key.toUpperCase()}` : key)
  const event = new dom.window.KeyboardEvent('keydown', {
    key,
    code,
    bubbles: true,
    cancelable: true,
    ...init,
  })
  if (init.keyCode !== undefined) Object.defineProperty(event, 'keyCode', { value: init.keyCode })
  target.dispatchEvent(event)
  return event
}

class RealWasmExportWorker {
  onmessage?: (event: { data: Record<string, unknown> }) => void
  onerror?: (event: { message: string }) => void
  private engine = new VectorEngine()
  private terminated = false
  postMessage(request: { id: number; document?: string; options: KernelOptions }) {
    queueMicrotask(() => {
      if (this.terminated) return
      try {
        if (request.document) this.engine.load_document(request.document)
        const region = request.options.exportRegion
        if (!region) throw new Error('Expected exportRegion')
        const bytes = this.engine.render_region_png(JSON.stringify({
          pageId: request.options.pageId,
          ...region,
          rasterProfile: request.options.rasterProfile,
          colorOutput: request.options.colorOutput,
        })).slice()
        this.onmessage?.({ data: { id: request.id, buffer: bytes.buffer, stats: JSON.parse(this.engine.stats()), backend: 'cpu' } })
      } catch (error) {
        this.onmessage?.({ data: { id: request.id, error: String(error) } })
      }
    })
  }
  terminate() {
    if (!this.terminated) {
      this.terminated = true
      this.engine.free()
    }
  }
}

beforeEach(async () => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement',
    'HTMLInputElement', 'HTMLSelectElement', 'Element', 'Node', 'Event',
    'KeyboardEvent', 'FocusEvent', 'MouseEvent', 'localStorage',
  ]) {
    vi.stubGlobal(name, name === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[name])
  }
  vi.stubGlobal('Worker', RealWasmExportWorker)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  Object.defineProperty(dom.window.navigator, 'platform', { configurable: true, value: 'MacIntel' })
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  shortcutPreference.set('sketch-like')
  closeCommandSearch()
  resetCommandSearchRecent()
  mount = document.createElement('div')
  canvas = document.createElement('div')
  canvas.tabIndex = 0
  canvas.dataset.testid = 'canvas'
  Object.defineProperty(canvas, 'clientWidth', { configurable: true, value: 960 })
  Object.defineProperty(canvas, 'clientHeight', { configurable: true, value: 640 })
  document.body.append(mount, canvas)
  canvas.focus()
  root = (await import('react-dom/client')).createRoot(mount)
})

afterEach(async () => {
  closeCommandSearch()
  await act(async () => root.unmount())
  editors.splice(0).forEach(editor => editor.dispose())
  resetCommandSearchRecent()
  interfacePreference.reset()
  shortcutPreference.set('figma-like')
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('Issue #1264 Sketch 2025.1.3 UI, Inspector Interaction, Command Bar, Pages & Shortcuts', () => {
  test('normal Sketch layer inspector renders INTERACTION with +/remove, full prototype fields, Escape cancel, undo/redo, and .fd roundtrip', async () => {
    const doc = blank('Sketch Interaction 1264')
    const home = node('frame', 0, 0, 375, 812); home.name = '首页'
    const detail = node('frame', 440, 0, 375, 812); detail.name = '详情页'
    const button = node('rectangle', 24, 60, 120, 44); button.name = '去详情'
    home.children = [button.id]
    doc.nodes = { [home.id]: home, [detail.id]: detail, [button.id]: button }
    doc.pages[0].children = [home.id, detail.id]
    const editor = makeEditor(doc)
    editor.select([button.id])

    let activeTab: PropertiesTab = 'design'
    const renderInspector = async () => {
      await act(async () => {
        root.render(
          <PendingEditContext.Provider value={editor}>
            <SketchPropertiesWorkspace
              panelRef={null}
              label="检查器"
              resize={null}
              agent={null}
              titles={{ design: '设计', prototype: '原型' }}
              documentView={false}
              tab={activeTab}
              onTab={next => { activeTab = next }}
              prototype={
                <div className="properties-content">
                  <SketchInteractionPanel
                    editor={editor}
                    doc={editor.state.doc}
                    selection={editor.state.selection}
                    armed={false}
                    inline
                  />
                </div>
              }
            >
              <Inspector editor={editor} />
            </SketchPropertiesWorkspace>
          </PendingEditContext.Provider>,
        )
      })
    }
    await renderInspector()

    // Sketch Design tab keeps Design properties isolated from Prototype interactions; switching to Prototype tab mounts interaction controls.
    expect(document.querySelector('.sketch-interaction-panel')).toBeNull()
    const tabs = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
    expect(tabs.map(t => [t.textContent, t.getAttribute('aria-selected')])).toEqual([
      ['设计', 'true'],
      ['原型', 'false'],
    ])
    await act(async () => { tabs[1]!.click() })
    await renderInspector()
    expect(activeTab).toBe('prototype')

    const section = () => document.querySelector<HTMLElement>('.sketch-interaction-panel[data-inline="true"]')!
    expect(section()).not.toBeNull()
    expect(section().querySelector('h3')?.textContent).toBe('交互')
    const addButton = section().querySelector<HTMLButtonElement>('[aria-label="新增交互"]')!
    expect(addButton).not.toBeNull()
    expect(section().querySelector('[aria-label="滚动时保持固定"]')).not.toBeNull()
    // Before adding an interaction, full link dropdowns stay collapsed in inline Design inspector.
    expect(section().querySelector('[aria-label="链接到"]')).toBeNull()

    // Click + to add an interaction: automatically targets the other artboard ('详情页') and expands full prototype fields.
    await act(async () => { addButton.click() })
    await renderInspector()
    expect(editor.state.doc.prototype?.interactions[button.id]).toEqual([
      { trigger: 'click', actions: [{ kind: 'navigate', target: detail.id, transitionStyle: 'none' }] },
    ])
    const selectTrigger = (label: string) => section().querySelector<HTMLButtonElement>(`[role="combobox"][aria-label="${label}"]`)!
    const openOptions = async (label: string) => {
      const trigger = selectTrigger(label)
      expect(trigger).not.toBeNull()
      await act(async () => trigger.click())
      const menu = document.getElementById(trigger.getAttribute('aria-controls') ?? '')
      expect(menu?.getAttribute('role')).toBe('listbox')
      return [...menu!.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    }
    const durationInput = () => section().querySelector<HTMLInputElement>('[aria-label="时长（毫秒）"]')!
    const preserveScroll = section().querySelector<HTMLInputElement>('[aria-label="点击后保持滚动位置"]')!
    const fixedScroll = section().querySelector<HTMLInputElement>('[aria-label="滚动时保持固定"]')!
    expect(selectTrigger('链接到').dataset.value).toBe(detail.id)
    const targetOptions = await openOptions('链接到')
    expect(targetOptions.find(option => option.dataset.value === detail.id)?.getAttribute('aria-selected')).toBe('true')
    await act(async () => press(selectTrigger('链接到'), 'Escape'))

    // Verify the actual app-owned listbox values and labels, not native select APIs.
    const options = await openOptions('动画类型')
    const animOptions = options.map(opt => [opt.dataset.value, opt.querySelector('.app-select-option-label')?.textContent])
    expect(animOptions).toEqual([
      ['none', '即时'],
      ['smart', '智能动画'],
      ['dissolve', '叠化'],
      ['slide-right', '从右侧滑入'],
      ['slide-left', '从左侧滑入'],
      ['slide-bottom', '从底部滑入'],
      ['slide-top', '从顶部滑入'],
    ])
    await act(async () => press(selectTrigger('动画类型'), 'Escape'))

    const setSelect = async (label: string, value: string) => {
      const option = (await openOptions(label)).find(item => item.dataset.value === value)
      expect(option?.disabled).toBe(false)
      await act(async () => option!.click())
      await renderInspector()
      expect(selectTrigger(label).dataset.value).toBe(value)
    }
    await setSelect('触发方式', 'hover')
    await setSelect('动画类型', 'slide-right')
    await setSelect('缓动', 'ease-in-out')

    // Type duration draft, verify Escape cancels draft, then commit 350ms.
    await act(async () => {
      const input = durationInput()
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(input, '999')
      input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
      input.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
    })
    await act(async () => { press(durationInput(), 'Escape') })
    expect(editor.state.doc.prototype?.interactions[button.id][0].actions[0].durationMs).toBeUndefined()

    await act(async () => {
      const input = durationInput()
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(input, '350')
      input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
      input.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
    })
    await act(async () => { press(durationInput(), 'Enter') })
    await renderInspector()

    await act(async () => { preserveScroll.click() })
    await renderInspector()
    await act(async () => { fixedScroll.click() })
    await renderInspector()

    const authored = editor.state.doc
    expect(authored.nodes[button.id].fixedToViewport).toBe(true)
    expect(authored.prototype?.interactions[button.id]).toEqual([
      {
        trigger: 'hover',
        actions: [{
          kind: 'navigate',
          target: detail.id,
          transitionStyle: 'slide-right',
          durationMs: 350,
          easingCurve: 'ease-in-out',
          transitionPreserveScroll: true,
        }],
      },
    ])

    // Save/reopen via real .fd binary codec preserves every interaction & fixed-scroll property.
    const reopened = roundtripFd(authored)
    expect(reopened.nodes[button.id].fixedToViewport).toBe(true)
    expect(reopened.prototype?.interactions[button.id]).toEqual(authored.prototype?.interactions[button.id])

    // Remove interaction via header − button and undo/redo back to authored state.
    const removeButton = section().querySelector<HTMLButtonElement>('[aria-label="移除交互"]')!
    await act(async () => { removeButton.click() })
    await renderInspector()
    expect(editor.state.doc.prototype?.interactions[button.id]).toBeUndefined()
    await act(async () => { editor.undo() })
    expect(editor.state.doc.prototype?.interactions[button.id]).toEqual(authored.prototype?.interactions[button.id])
  })

  test('Sketch Command Bar renders floating mode, preserves narrow-window & layout switching focus, supports ⌘F / ⌘↑ / ⌥⌘↑ and MRU recents', async () => {
    const a = node('rectangle', 10, 10, 60, 40)
    const b = node('rectangle', 90, 10, 60, 40)
    const doc = blank('Command Bar 1264')
    doc.nodes = { [a.id]: a, [b.id]: b }
    doc.pages[0].children = [a.id, b.id]
    const editor = makeEditor(doc)
    editor.select([a.id, b.id])

    await act(async () => {
      Object.defineProperty(dom.window, 'innerWidth', { configurable: true, value: 360 })
      Object.defineProperty(dom.window, 'innerHeight', { configurable: true, value: 480 })
      root.render(<CommandSearch editor={editor} />)
      requestCommandSearch(canvas)
    })

    const backdrop = () => document.querySelector<HTMLElement>('.command-search-backdrop')!
    const dialog = () => document.querySelector<HTMLElement>('.command-search-dialog')!
    const input = () => document.querySelector<HTMLInputElement>('[role="combobox"]')!
    expect(backdrop().dataset.uiMode).toBe('sketch')
    expect(dialog().dataset.uiMode).toBe('sketch')
    expect(document.activeElement).toBe(input())

    // Move focus to the close button inside the Command Bar; ⌘F focuses the search input first!
    const closeBtn = dialog().querySelector<HTMLButtonElement>('[aria-label="关闭命令搜索"]')!
    await act(async () => { closeBtn.focus() })
    expect(document.activeElement).toBe(closeBtn)
    await act(async () => { press(closeBtn, 'f', { metaKey: true }) })
    expect(document.activeElement).toBe(input())
    expect(document.querySelector('[role="menu"]')).toBeNull()

    // With input already focused, ⌘F opens the group filter menu; selecting '路径' scopes to path commands.
    await act(async () => { press(input(), 'f', { metaKey: true }) })
    const menu = document.querySelector<HTMLElement>('[role="menu"][aria-label="命令分组"]')!
    expect(menu).not.toBeNull()
    await act(async () => {
      ;[...menu.querySelectorAll('button')].find(btn => btn.textContent === '路径')!.click()
    })
    expect(dialog().dataset.commandGroup).toBe('path')
    expect(dialog().querySelector('.command-search-parent')?.textContent).toContain('全部命令')

    // ⌘↑ returns to parent (all commands); ⌘↑ again enters the highlighted item's group; ⌥⌘↑ returns to top of all commands.
    await act(async () => { press(input(), 'ArrowUp', { metaKey: true }) })
    expect(dialog().dataset.commandGroup).toBeUndefined()
    await act(async () => { press(input(), 'ArrowDown') })
    await act(async () => { press(input(), 'ArrowUp', { metaKey: true }) })
    expect(dialog().dataset.commandGroup).toBeDefined()
    await act(async () => { press(input(), 'ArrowUp', { metaKey: true, altKey: true }) })
    expect(dialog().dataset.commandGroup).toBeUndefined()
    expect(document.querySelector('[aria-selected="true"]')?.id).toContain(filterCommandSearch(commandSearchEntries(editor, sketchMac, 'zh-CN'), '')[0].id)

    // Layout switch to Figma while open updates data-ui-mode without losing input focus, then back to Sketch.
    await act(async () => { interfacePreference.set({ uiMode: 'figma' }) })
    expect(dialog().dataset.uiMode).toBe('figma')
    expect(document.activeElement).toBe(input())
    await act(async () => { interfacePreference.set({ uiMode: 'sketch' }) })
    expect(dialog().dataset.uiMode).toBe('sketch')

    // MRU recents boost both empty query and tied prefix query without mutating document history.
    recordCommandSearchUse('reverse-order')
    recordCommandSearchUse('rotate-copies')
    const entries = commandSearchEntries(editor, sketchMac, 'zh-CN')
    expect(filterCommandSearch(entries, '').slice(0, 2).map(e => e.id)).toEqual(['rotate-copies', 'reverse-order'])
    const groupRow = entries.find(e => e.id === 'group')!
    await runCommandSearch(editor, groupRow, sketchMac)
    expect(filterCommandSearch(commandSearchEntries(editor, sketchMac, 'zh-CN'), '')[0].id).toBe('group')
    editor.undo()
    expect(editor.canUndo).toBe(false)
  })

  test('PageList Fn↑/Fn↓ (PageUp/PageDown) and Sketch shortcuts navigate pages while ignoring modified keys and text inputs', async () => {
    const doc = blank('Pages 1264')
    const page1 = doc.pages[0].id
    const page2 = uid()
    const page3 = uid()
    doc.pages.push(
      { id: page2, name: 'Page 2', background: '#f5f5f5', children: [] },
      { id: page3, name: 'Page 3', background: '#f5f5f5', children: [] },
    )
    const editor = makeEditor(doc)

    await act(async () => {
      root.render(<PageList editor={editor} onRename={() => {}} />)
    })
    const activePageButton = () => document.querySelector<HTMLButtonElement>('.layers-pages [aria-current="page"]')!
    expect(editor.state.page).toBe(page1)

    // Modified PageDown (⌘PageDown) is ignored by PageList.
    await act(async () => { press(activePageButton(), 'PageDown', { code: 'PageDown', metaKey: true }) })
    expect(editor.state.page).toBe(page1)

    // Unmodified PageDown / PageUp in PageList switches pages.
    await act(async () => { press(activePageButton(), 'PageDown', { code: 'PageDown' }) })
    expect(editor.state.page).toBe(page2)
    await act(async () => { press(activePageButton(), 'PageDown', { code: 'PageDown' }) })
    expect(editor.state.page).toBe(page3)
    await act(async () => { press(activePageButton(), 'PageUp', { code: 'PageUp' }) })
    expect(editor.state.page).toBe(page2)

    // Canvas shortcut channel in Sketch profile also binds PageUp / PageDown.
    await act(async () => {
      await dispatchEditorShortcut(editor, press(canvas, 'PageUp', { code: 'PageUp' }), sketchMac)
    })
    expect(editor.state.page).toBe(page1)
  })

  test('Rotate Copies, Close Path, Join, and Reverse Order (path + sibling layers) support cancel, undo/redo, and .fd roundtrip', async () => {
    // 1. Registered in unified tool-registry, Command Bar, and Sketch context menu.
    for (const id of ['rotate-copies', 'close-path', 'join-paths', 'reverse-order', 'flatten-to-bitmap', 'select-containing-symbol'] as const) {
      expect(SKETCH_ACTION_COMMANDS.some(spec => spec.id === id), id).toBe(true)
      expect(sketchActionCommandLabel(id, 'en')).toBeTruthy()
      expect(sketchActionCommandLabel(id, 'zh-CN')).toBeTruthy()
    }

    // 2. Rotate Copies dialog: Escape cancels without edits; submit commits 1 undoable step & roundtrips .fd.
    const doc = blank('Path & Copies 1264')
    const petal = node('rectangle', 100, 40, 20, 60); petal.name = '花瓣'
    const sibB = node('rectangle', 140, 40, 20, 60); sibB.name = 'B'
    const sibC = node('rectangle', 180, 40, 20, 60); sibC.name = 'C'
    doc.nodes = { [petal.id]: petal, [sibB.id]: sibB, [sibC.id]: sibC }
    doc.pages[0].children = [petal.id, sibB.id, sibC.id]
    const editor = makeEditor(doc)
    editor.select([petal.id])

    await act(async () => {
      root.render(<SketchRotateCopiesDialog editor={editor} />)
    })
    const beforeCopies = editor.state.doc
    await act(async () => { await dispatchEditorCommand(editor, 'rotate-copies') })
    const copiesDialog = () => document.querySelector<HTMLElement>('[role="dialog"][aria-label="旋转副本"]')
    expect(copiesDialog()).not.toBeNull()
    await act(async () => { press(copiesDialog()!, 'Escape') })
    expect(copiesDialog()).toBeNull()
    expect(editor.state.doc).toBe(beforeCopies)
    expect(editor.canUndo).toBe(false)

    await act(async () => { await dispatchEditorCommand(editor, 'rotate-copies') })
    const countInput = copiesDialog()!.querySelector<HTMLInputElement>('input[type="number"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(countInput, '3')
      countInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
      countInput.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
    })
    await act(async () => {
      copiesDialog()!.querySelector('form')!.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(copiesDialog()).toBeNull()
    expect(editor.state.doc.pages[0].children).toHaveLength(6)
    expect(roundtripFd(editor.state.doc).pages[0].children).toHaveLength(6)
    editor.undo()
    expect(editor.state.doc).toEqual(beforeCopies)

    // 3. Reverse Order on 3 sibling layers reverses stacking order in one undo step and roundtrips .fd.
    editor.select([petal.id, sibB.id, sibC.id])
    expect(canvasContextItems(editor, sketchMac, 'sketch').find(i => i.command === 'reverse-order')?.disabled).toBe(false)
    await dispatchEditorCommand(editor, 'reverse-order')
    expect(editor.state.doc.pages[0].children).toEqual([sibC.id, sibB.id, petal.id])
    expect(roundtripFd(editor.state.doc).pages[0].children).toEqual([sibC.id, sibB.id, petal.id])
    editor.undo()
    expect(editor.state.doc.pages[0].children).toEqual([petal.id, sibB.id, sibC.id])

    // 4. Join + Close Path + Reverse Order on open vector paths.
    const pathDoc = blank('Join & Close 1264')
    const seg1 = node('vector', 0, 0, 50, 50)
    seg1.fills = []
    seg1.strokes = [stroke('#112233', 2)]
    seg1.network = pathNetwork('M 0 0 L 40 0')
    const seg2 = node('vector', 0, 0, 50, 50)
    seg2.fills = []
    seg2.strokes = [stroke('#112233', 2)]
    seg2.network = pathNetwork('M 40 0 L 40 30')
    pathDoc.nodes = { [seg1.id]: seg1, [seg2.id]: seg2 }
    pathDoc.pages[0].children = [seg1.id, seg2.id]
    const pathEditor = makeEditor(pathDoc)
    const initialPaths = pathEditor.state.doc

    pathEditor.select([seg1.id, seg2.id])
    expect(canvasMenuItems(pathEditor, sketchMac).find(i => i.command === 'join-paths')?.disabled).toBe(false)
    await dispatchEditorCommand(pathEditor, 'join-paths')
    expect(pathEditor.state.doc.pages[0].children).toEqual([seg1.id])
    expect(pathEditor.state.doc.nodes[seg1.id].network?.edges).toHaveLength(2)

    expect(canvasMenuItems(pathEditor, sketchMac).find(i => i.command === 'close-path')?.disabled).toBe(false)
    await dispatchEditorCommand(pathEditor, 'close-path')
    expect(pathEditor.state.doc.nodes[seg1.id].network?.edges).toHaveLength(3)

    const beforeReverse = pathEditor.state.doc.nodes[seg1.id].network!.edges.map(e => [e.from, e.to])
    await dispatchEditorCommand(pathEditor, 'reverse-order')
    const afterReverse = pathEditor.state.doc.nodes[seg1.id].network!.edges.map(e => [e.from, e.to])
    expect(afterReverse[0]).toEqual([beforeReverse[2][1], beforeReverse[2][0]])
    expect(roundtripFd(pathEditor.state.doc).nodes[seg1.id].network?.edges).toHaveLength(3)

    pathEditor.undo()
    pathEditor.undo()
    pathEditor.undo()
    expect(pathEditor.state.doc).toEqual(initialPaths)
  })

  test('Flatten Selection to Bitmap rasterizes selected layers into an image node undoably and roundtrips .fd', async () => {
    const doc = blank('Flatten Bitmap 1264')
    const bg = node('rectangle', 10, 15, 64, 48)
    bg.name = '徽章底板'
    bg.fills = [paint('#ff5533')]
    const badge = node('ellipse', 26, 23, 32, 32)
    badge.fills = [paint('#ffffff')]
    doc.nodes = { [bg.id]: bg, [badge.id]: badge }
    doc.pages[0].children = [bg.id, badge.id]
    const editor = makeEditor(doc)
    editor.select([bg.id, badge.id])

    const before = editor.state.doc
    const menuItem = canvasContextItems(editor, sketchMac, 'sketch').find(i => i.command === 'flatten-to-bitmap')!
    expect(menuItem).toMatchObject({ label: '拼合选中图像', disabled: false })

    await dispatchEditorCommand(editor, 'flatten-to-bitmap')
    expect(editor.state.doc.pages[0].children).toHaveLength(1)
    const [bitmapId] = editor.state.selection
    const bitmapNode = editor.state.doc.nodes[bitmapId]
    expect(bitmapNode.kind).toBe('rectangle')
    expect(bitmapNode.fills).toHaveLength(1)
    expect(bitmapNode.fills[0].kind).toBe('image')
    expect(bitmapNode.fills[0].image?.startsWith('data:image/png;base64,')).toBe(true)
    expect(bitmapNode.width).toBeCloseTo(64, 5)
    expect(bitmapNode.height).toBeCloseTo(48, 5)

    // .fd save & reopen preserves the rasterized bitmap layer.
    const reopened = roundtripFd(editor.state.doc)
    expect(reopened.nodes[bitmapId].fills[0].image).toBe(bitmapNode.fills[0].image)

    // Single-step undo & redo restores the original vector layers.
    editor.undo()
    expect(editor.state.doc).toEqual(before)
    editor.redo()
    expect(editor.state.doc.nodes[bitmapId].fills[0].kind).toBe('image')
  })

  test('Select Containing Symbol, ⌘⏎ master/vector/frame navigation, and Sketch ⌥⌘O / ⇧⌘M / ⌃X shortcut residuals work end-to-end', async () => {
    const doc = blank('Symbols & Shortcuts 1264')
    const symbolsPage = uid()
    const mainPage = doc.pages[0].id
    doc.pages.push({ id: symbolsPage, name: 'Symbols', background: '#f5f5f5', children: [] })

    const rect = node('rectangle', 0, 0, 100, 40); rect.name = 'Card BG'
    const matchA = node('rectangle', 220, 0, 40, 40); matchA.name = 'Badge'
    const frameB = node('frame', 300, 0, 160, 120); frameB.name = 'Host Frame'
    const matchB = node('rectangle', 16, 16, 40, 40); matchB.name = 'Badge'
    const textLayer = node('text', 20, 80, 120, 32); textLayer.text = 'Sketch'
    frameB.children = [matchB.id, textLayer.id]
    doc.nodes = {
      [rect.id]: rect,
      [matchA.id]: matchA,
      [frameB.id]: frameB,
      [matchB.id]: matchB,
      [textLayer.id]: textLayer,
    }
    doc.pages[0].children = [rect.id, matchA.id, frameB.id]
    const editor = makeEditor(doc)

    // Create a symbol master, move master to Symbols page, and insert an instance on Page 1.
    editor.select([rect.id])
    const masterId = editor.createComponent()
    editor.moveLayersToPage(symbolsPage)
    editor.switchPage(mainPage)
    const instanceId = editor.insertComponent(masterId)!
    expect(editor.state.page).toBe(mainPage)
    expect(editor.state.selection).toEqual([instanceId])

    // 1. ⌘⏎ on instance navigates across pages to Symbol Master; ⌘⏎ on Symbol Master enters its children instead of frameCrop!
    await dispatchEditorShortcut(editor, press(canvas, 'Enter', { code: 'Enter', metaKey: true }), sketchMac)
    expect(editor.state.page).toBe(symbolsPage)
    expect(editor.state.selection).toEqual([masterId])
    expect(editor.state.frameCrop ?? null).toBeNull()

    await dispatchEditorShortcut(editor, press(canvas, 'Enter', { code: 'Enter', metaKey: true }), sketchMac)
    expect(editor.state.frameCrop ?? null).toBeNull()
    expect(editor.state.selection).toEqual(editor.state.doc.nodes[masterId].children)

    // Select Containing Symbol from inside the master selects the master itself.
    await dispatchEditorCommand(editor, 'select-containing-symbol')
    expect(editor.state.selection).toEqual([masterId])

    // Return to Page 1: ⌘⏎ on plain frame toggles frameCrop; ⌘⏎ on shape enters vector edit.
    editor.switchPage(mainPage)
    editor.select([frameB.id])
    await dispatchEditorShortcut(editor, press(canvas, 'Enter', { code: 'Enter', metaKey: true }), sketchMac)
    expect(editor.state.frameCrop).toBe(frameB.id)
    await dispatchEditorShortcut(editor, press(canvas, 'Enter', { code: 'Enter', metaKey: true }), sketchMac)
    expect(editor.state.frameCrop).toBeNull()

    editor.select([matchA.id])
    await dispatchEditorShortcut(editor, press(canvas, 'Enter', { code: 'Enter', metaKey: true }), sketchMac)
    expect(editor.state.tool).toBe('vector')
    editor.set({ tool: 'select' })

    // 2. ⇧⌘M Select Matching Layers in Sketch mode (while Figma keeps ⌥⌘A).
    expect(resolveShortcut(press(canvas, 'M', { code: 'KeyM', metaKey: true, shiftKey: true }), sketchMac)?.command).toBe('select-matching')
    expect(resolveShortcut(press(canvas, 'å', { code: 'KeyA', metaKey: true, altKey: true }), figmaMac)?.command).toBe('select-matching')
    editor.select([matchB.id])
    const frameC = node('frame', 500, 0, 160, 120); frameC.name = 'Peer Frame'
    const matchC = node('rectangle', 20, 20, 40, 40); matchC.name = 'Badge'
    frameC.children = [matchC.id]
    editor.change('add peer frame', draft => {
      draft.nodes[frameC.id] = frameC
      draft.nodes[matchC.id] = matchC
      draft.pages[0].children.push(frameC.id)
    }, [matchB.id])
    await dispatchEditorShortcut(editor, press(canvas, 'M', { code: 'KeyM', metaKey: true, shiftKey: true }), sketchMac)
    expect(new Set(editor.state.selection)).toEqual(new Set([matchB.id, matchC.id]))

    // 3. ⌃X toggles pixelGrid harmoniously with View > Toggle Pixel Grid command.
    const initialGrid = editor.state.pixelGrid
    await dispatchEditorShortcut(editor, press(canvas, 'x', { code: 'KeyX', ctrlKey: true }), sketchMac)
    expect(editor.state.pixelGrid).toBe(!initialGrid)
    await dispatchEditorCommand(editor, 'toggle-pixel-grid')
    expect(editor.state.pixelGrid).toBe(initialGrid)

    // 4. Sketch 2026.4 binds Convert to Outlines to ⌥⌘O; ⇧⌘O stays free (Close Path has no chord).
    expect(resolveShortcut(press(canvas, 'ø', { code: 'KeyO', metaKey: true, altKey: true }), sketchMac)?.command).toBe('outline-stroke')
    expect(resolveShortcut(press(canvas, 'O', { code: 'KeyO', metaKey: true, shiftKey: true }), sketchMac)?.command).toBeUndefined()
    editor.select([textLayer.id])
    const beforeOutline = editor.state.doc
    await dispatchEditorShortcut(editor, press(canvas, 'ø', { code: 'KeyO', metaKey: true, altKey: true }), sketchMac)
    const outlinedText = editor.state.doc.nodes[textLayer.id]
    expect(outlinedText.kind).toBe('vector')
    expect(outlinedText.network?.edges.length).toBeGreaterThan(0)
    expect(roundtripFd(editor.state.doc).nodes[textLayer.id].kind).toBe('vector')
    editor.undo()
    expect(editor.state.doc).toEqual(beforeOutline)
  })
})


test.each(['figma','sketch'] as const)('#6629 rasterize command commits real CPU PNG in %s and isolates scale preference',async mode=>{
  interfacePreference.set({uiMode:mode})
  sketchLayerPreference.set({flattenBitmapScale:3})
  try{
    const doc=blank('CPU raster selection'),a=node('rectangle',10,15,64,48),b=node('ellipse',26,23,32,32)
    a.fills=[paint('#ff5533')];b.fills=[paint('#ffffff')]
    doc.nodes={[a.id]:a,[b.id]:b};doc.pages[0].children=[a.id,b.id]
    const editor=makeEditor(doc);editor.select([a.id,b.id])
    const before=editor.state.doc,scope=mode==='figma'?figmaMac:sketchMac,scale=mode==='figma'?1:3
    const menu=canvasContextItems(editor,scope,mode).find(i=>i.command==='flatten-to-bitmap')
    expect(menu?.disabled).toBe(false)
    const {exportImage}=await import('./export')
    const reference=await exportImage(before,editor.state.page,'png',scale,undefined,undefined,{kind:'selection',nodeIds:[a.id,b.id]})
    const ref=decodePngRgba(new Uint8Array(await reference.blob.arrayBuffer()))
    await dispatchEditorCommand(editor,'flatten-to-bitmap')
    expect(editor.state.doc.pages[0].children).toHaveLength(1)
    const id=editor.state.selection[0],bitmap=editor.state.doc.nodes[id]
    expect(bitmap.fills[0].kind).toBe('image')
    const pixels=decodePngRgba(new Uint8Array(Buffer.from(bitmap.fills[0].image!.split(',')[1],'base64')))
    expect([pixels.width,pixels.height]).toEqual([64*scale,48*scale])
    expect(pixels.rgba).toEqual(ref.rgba)
    expect(readSketchNodeBinding(editor.state.doc,bitmap,'sketchSourceBitmap')).toBe(mode==='sketch'?'true':undefined)
    expect(roundtripFd(editor.state.doc).nodes[id].fills[0].image).toBe(bitmap.fills[0].image)
    const after=editor.state.doc;editor.undo();expect(editor.state.doc).toEqual(before);editor.redo();expect(editor.state.doc).toEqual(after)
  }finally{sketchLayerPreference.reset()}
})
test('#6629 Figma Rasterize Selection locks and definitions stay protected',async()=>{
  interfacePreference.set({uiMode:'figma'})
  const doc=blank('locked'),shape=node('rectangle',0,0,40,30);shape.locked=true
  doc.nodes[shape.id]=shape;doc.pages[0].children=[shape.id]
  const editor=makeEditor(doc);editor.select([shape.id]);const before=editor.state.doc
  expect(canvasContextItems(editor,figmaMac,'figma').find(i=>i.command==='flatten-to-bitmap')?.disabled??true).toBe(true)
  await dispatchEditorCommand(editor,'flatten-to-bitmap')
  expect(editor.state.doc).toEqual(before)
})
