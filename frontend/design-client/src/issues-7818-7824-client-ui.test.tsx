// @vitest-environment jsdom
// Regression suite for Client UI issues #7818, #7819, #7821, #7822, #7823, #7824.
// Real React DOM in jsdom + real Editor/model; host/IPC/render bridges are boundary doubles.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { emptySystem } from './design-system'
import { blank, defaultTextStyle, identity, node, paint, uid, type DesignDocument, type SpatialPose } from './model'
import { interfacePreference } from './interface-preference'
import { setFigmaDevMode } from './figma-dev-mode'
import { commitPendingEdits, hasPendingEdits, registerPendingEdit } from './pending-edits'
import { PendingEditContext } from './pending-edit-context'
import type { DesktopBridge } from './desktop'
import type { PrototypeHost } from './prototype-window-contract'
import * as prototypeSnapshot from './prototype-snapshot'
import * as exportModule from './export'
import * as exportDrag from './export-drag'
import { SketchDesktopPreview } from './SketchDesktopPreview'
import { ConfirmAssetRemoval } from './ConfirmAssetRemoval'
import { WidgetCatalog } from './plugins/WidgetCatalog'
import { StylePropertyRow, useSketchStyleReorder } from './StylePropertyRow'
import { SketchWindowTools } from './SketchWindowTools'
import { LocalDiagnosticsPanel } from './LocalDiagnosticsPanel'
import { localDiagnostics, recordLocalError } from './local-diagnostics'
import { FigmaMainMenuSections } from './FigmaMainMenuSections'
import { AppDesignToolbar, type AppDesignToolbarProps } from './AppDesignToolbar'
import { canvasText } from './canvas-interface-messages'
import { toolGlyph } from './chrome-icons'
import { PrototypeOpenLinkEditor } from './PrototypeOpenLinkEditor'
import { fontAccessStatus, SystemFontPicker } from './SystemFontPicker'
import { PaintRowShell } from './PaintRowShell'
import { ExportLivePreview } from './ExportLivePreview'
import { filtersForAccept, HostFileInput } from './HostFileInput'
import { SketchGeneralSettings } from './SketchGeneralSettings'
import { KeyboardProfileSettings } from './KeyboardProfileSettings'
import { applyShortcutOverride } from './shortcut-customization'
import { shortcutPreference } from './shortcut-preference'
import { SpatialCanvasControls, spatialPoseAfterDrag } from './spatial-canvas-controls'
import { TextPathHandlesSvg } from './TextPathOverlay'
import { isProtectedPage } from './protected-node'
import type { ShortcutContext } from './shortcut-profiles'

vi.mock('./design-tools-loaders', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./design-tools-loaders')>()
  return {
    ...actual,
    loadPrototypePlayer: async () => ({
      default: () => <div data-testid="mock-inline-prototype-player" />,
    }),
  }
})

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
const editors: Editor[] = []
const originalResizeObserver = globalThis.ResizeObserver

function makeEditor(doc: DesignDocument = blank('UI B7 Regression')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

async function render(element: React.ReactNode) {
  await act(async () => { root.render(element) })
  await act(async () => { await Promise.resolve() })
}

function setInputValue(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

function makePointerEvent(
  type: string,
  init: { pointerId?: number; button?: number; isPrimary?: boolean; clientX?: number; clientY?: number } = {},
) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button: init.button ?? 0,
    clientX: init.clientX ?? 20,
    clientY: init.clientY ?? 20,
  })
  Object.defineProperty(event, 'pointerId', { value: init.pointerId ?? 1 })
  Object.defineProperty(event, 'isPrimary', { value: init.isPrimary ?? true })
  return event
}

function makeKeyboardEvent(
  key: string,
  init: KeyboardEventInit & { keyCode?: number } = {},
) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  if (init.keyCode !== undefined) {
    Object.defineProperty(event, 'keyCode', { value: init.keyCode })
  }
  return event
}

function makeProtectedLibraryDoc() {
  const doc = blank('Protected Library Doc')
  doc.schemaVersion = 38
  const libPageId = uid()
  const libFrame = node('frame', 0, 0, 200, 120)
  libFrame.name = 'LibFrame'
  libFrame.fills = [
    { ...paint('#ff0000'), id: 'fill-1' },
    { ...paint('#00ff00'), id: 'fill-2' },
  ]
  const libText = node('text', 10, 10, 100, 30)
  libText.name = 'LibText'
  libText.text = 'Hello'
  libText.textStyle = defaultTextStyle()
  const normalFrame = node('frame', 0, 0, 200, 120)
  normalFrame.name = 'NormalFrame'
  doc.nodes = {
    [normalFrame.id]: normalFrame,
    [libFrame.id]: libFrame,
    [libText.id]: libText,
  }
  doc.pages[0].children = [normalFrame.id]
  doc.pages.push({ id: libPageId, name: 'External Library', background: '#f5f5f5', children: [libFrame.id, libText.id] })
  const system = (doc.designSystem = emptySystem())
  system.libraries['lib-ext'] = {
    name: 'External UI Kit',
    version: 1,
    digest: 'digest-1',
    componentIds: [libFrame.id],
    nodeMap: { remote: libFrame.id },
    pageId: libPageId,
  }
  return { doc, libPageId, libFrame, libText, normalFrame }
}

beforeEach(() => {
  Object.defineProperty(globalThis, 'ResizeObserver', {
    configurable: true,
    writable: true,
    value: class { observe() {} unobserve() {} disconnect() {} },
  })
  localStorage.clear()
  interfacePreference.reset()
  shortcutPreference.reset()
  setFigmaDevMode(false)
  delete (window as { coreDesktop?: DesktopBridge }).coreDesktop
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  host.remove()
  document.body.replaceChildren()
  editors.splice(0).forEach(editor => editor.dispose())
  setFigmaDevMode(false)
  interfacePreference.reset()
  shortcutPreference.reset()
  localStorage.clear()
  delete (window as { coreDesktop?: DesktopBridge }).coreDesktop
  Object.defineProperty(globalThis, 'ResizeObserver', {
    configurable: true,
    writable: true,
    value: originalResizeObserver,
  })
  vi.restoreAllMocks()
})

describe('#7818 SketchDesktopPreview, ConfirmAssetRemoval, and WidgetCatalog', () => {
  test('SketchDesktopPreview blocks flag IPC in readOnly before commit/change and ignores IME 229 Escape in inline fallback', async () => {
    const doc = blank('Preview ReadOnly')
    const frame = node('frame', 0, 0, 320, 480)
    frame.name = 'StartFrame'
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]
    const editor = makeEditor(doc)
    editor.setMutationRestriction('Read-only document', 'file-readonly')

    let subscriber: Parameters<PrototypeHost['subscribe']>[0] | undefined
    let openedOwner = ''
    const hostBridge: PrototypeHost = {
      open: async req => { openedOwner = req.owner; return { status: 'ok' } },
      update: async () => ({ status: 'ok' }),
      close: async () => ({ status: 'ok' }),
      subscribe: cb => { subscriber = cb; return () => { subscriber = undefined } },
    }
    const changeSpy = vi.spyOn(editor, 'change')
    const pendingCommitSpy = vi.fn(() => true)
    const unregister = registerPendingEdit(editor, { dirty: () => true, commit: pendingCommitSpy })

    try {
      await render(
        <SketchDesktopPreview
          editor={editor}
          host={hostBridge}
          locale="zh-CN"
          sequence={1}
          start={frame.id}
          restart={false}
          close={() => {}}
        />,
      )
      expect(openedOwner).toBeTruthy()
      await act(async () => {
        subscriber?.({
          owner: openedOwner,
          kind: 'flag',
          page: doc.pages[0].id,
          id: frame.id,
          enabled: true,
          revision: editor.state.version,
        })
      })
      expect(pendingCommitSpy).not.toHaveBeenCalled()
      expect(changeSpy).not.toHaveBeenCalled()
    } finally {
      unregister()
    }

    // Inline fallback Escape ignores IME keyCode 229 and closes on plain Escape
    vi.spyOn(prototypeSnapshot, 'fitsPreviewWindow').mockReturnValue(false)
    const onClose = vi.fn()
    await render(
      <SketchDesktopPreview
        editor={editor}
        host={hostBridge}
        locale="zh-CN"
        sequence={2}
        start={frame.id}
        restart={false}
        close={onClose}
      />,
    )
    await act(async () => {
      window.dispatchEvent(makeKeyboardEvent('Escape', { isComposing: false, keyCode: 229 }))
    })
    expect(onClose).not.toHaveBeenCalled()

    await act(async () => {
      window.dispatchEvent(makeKeyboardEvent('Escape'))
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  test('ConfirmAssetRemoval prevents default on backdrop pointerdown, supports global Escape, and marks Delete as danger/destructive', async () => {
    const onClose = vi.fn()
    const parentSawDown = vi.fn()
    document.body.addEventListener('pointerdown', parentSawDown)
    try {
      await render(
        <ConfirmAssetRemoval
          category="symbols"
          count={1}
          en={false}
          remove={() => true}
          close={onClose}
          focus={null}
        />,
      )
      const deleteBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '删除')
      expect(deleteBtn).toBeTruthy()
      expect(deleteBtn?.classList.contains('danger')).toBe(true)
      expect(deleteBtn?.dataset.destructive).toBe('true')

      // Global Escape closes even when focus is on document.body (outside modal)
      ;(document.activeElement as HTMLElement | null)?.blur?.()
      await act(async () => {
        window.dispatchEvent(makeKeyboardEvent('Escape', { keyCode: 229 }))
      })
      expect(onClose).not.toHaveBeenCalled()
      await act(async () => {
        window.dispatchEvent(makeKeyboardEvent('Escape'))
      })
      expect(onClose).toHaveBeenCalledTimes(1)

      // Backdrop pointerdown prevents default and stops propagation
      const backdrop = document.querySelector<HTMLElement>('.sketch-library-backdrop')
      expect(backdrop).not.toBeNull()
      const downEvent = makePointerEvent('pointerdown')
      await act(async () => { backdrop?.dispatchEvent(downEvent) })
      expect(downEvent.defaultPrevented).toBe(true)
      expect(parentSawDown).not.toHaveBeenCalled()
      expect(onClose).toHaveBeenCalledTimes(2)
    } finally {
      document.body.removeEventListener('pointerdown', parentSawDown)
    }
  })

  test('WidgetCatalog portals to document.body, blocks backdrop pointerdown bleed, restores returnFocus, handles Escape, and enforces figma uiMode', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const opener = document.createElement('button')
    opener.textContent = 'Opener'
    document.body.append(opener)
    const parentSawDown = vi.fn()
    host.addEventListener('pointerdown', parentSawDown)
    const onClose = vi.fn()

    try {
      await render(
        <WidgetCatalog
          onOpenPlugins={() => {}}
          onClose={onClose}
          returnFocus={opener}
        />,
      )
      const backdrop = document.querySelector<HTMLElement>('.plugin-panel-backdrop')
      expect(backdrop).not.toBeNull()
      expect(backdrop?.parentElement).toBe(document.body)
      expect(host.contains(backdrop)).toBe(false)

      const downEvent = makePointerEvent('pointerdown')
      await act(async () => { backdrop?.dispatchEvent(downEvent) })
      expect(downEvent.defaultPrevented).toBe(true)
      expect(parentSawDown).not.toHaveBeenCalled()
      expect(onClose).toHaveBeenCalledTimes(1)

      // Global Escape closes even from body
      ;(document.activeElement as HTMLElement | null)?.blur?.()
      await act(async () => { window.dispatchEvent(makeKeyboardEvent('Escape')) })
      expect(onClose).toHaveBeenCalledTimes(2)

      // Switching uiMode to sketch closes and unmounts WidgetCatalog standalone
      await act(async () => { interfacePreference.set({ uiMode: 'sketch' }) })
      expect(document.querySelector('.plugin-panel-backdrop')).toBeNull()
      expect(onClose).toHaveBeenCalledTimes(3)
      expect(document.activeElement).toBe(opener)
    } finally {
      host.removeEventListener('pointerdown', parentSawDown)
      opener.remove()
    }
  })
})

describe('#7819 StylePropertyRow, SketchWindowTools, and LocalDiagnosticsPanel', () => {
  test('StylePropertyRow blocks protected library page drag-delete/reorder, supports keyboard reorder/delete, and clears armed state on window.blur', async () => {
    const { doc, libPageId, libFrame, normalFrame } = makeProtectedLibraryDoc()
    normalFrame.fills = [
      { ...paint('#111111'), id: 'nf-1' },
      { ...paint('#222222'), id: 'nf-2' },
    ]
    const editor = makeEditor(doc)
    editor.set({ page: libPageId, selection: [libFrame.id] })
    expect(isProtectedPage(editor.state.doc, editor.state.page)).toBe(true)

    function Harness({ nodeId }: { nodeId: string }) {
      const reorder = useSketchStyleReorder(editor)
      const target = editor.state.doc.nodes[nodeId]
      return (
        <div className="inspector">
          {target.fills.map((fill, idx) => (
            <StylePropertyRow
              key={fill.id}
              sketch
              label={`Fill ${idx + 1}`}
              drag={reorder(target, 'fills', fill.id)}
              dragLabel={`Drag Fill ${idx + 1}`}
              check={<input type="checkbox" readOnly checked={fill.visible} />}
              actions={null}
            >
              <span>{fill.color}</span>
            </StylePropertyRow>
          ))}
        </div>
      )
    }

    await render(<Harness nodeId={libFrame.id} />)
    const inspector = host.querySelector<HTMLElement>('.inspector')
    expect(inspector).not.toBeNull()
    vi.spyOn(inspector as HTMLElement, 'getBoundingClientRect').mockReturnValue({
      left: 100, top: 100, right: 320, bottom: 400, width: 220, height: 300, x: 100, y: 100, toJSON: () => ({}),
    })

    // Protected page: drag outside inspector and release must NOT delete fills
    const store = new Map<string, string>()
    const dt = {
      effectAllowed: 'none',
      dropEffect: 'none',
      get types() { return [...store.keys()] },
      setData(t: string, v: string) { store.set(t, v) },
      getData(t: string) { return store.get(t) ?? '' },
    }
    const libGrip = host.querySelectorAll<HTMLElement>('.sketch-style-grip')[0]
    expect(libGrip.tabIndex).toBe(0)
    const startEv = new Event('dragstart', { bubbles: true, cancelable: true })
    Object.defineProperty(startEv, 'dataTransfer', { value: dt })
    const endEv = new MouseEvent('dragend', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })
    await act(async () => {
      libGrip.dispatchEvent(startEv)
      libGrip.dispatchEvent(endEv)
    })
    expect(startEv.defaultPrevented).toBe(true)
    expect(editor.state.doc.nodes[libFrame.id].fills).toHaveLength(2)

    // Protected page: keyboard Delete / ArrowDown must NOT mutate
    await act(async () => {
      libGrip.dispatchEvent(makeKeyboardEvent('Delete'))
      libGrip.dispatchEvent(makeKeyboardEvent('ArrowDown'))
    })
    expect(editor.state.doc.nodes[libFrame.id].fills.map(f => f.id)).toEqual(['fill-1', 'fill-2'])

    // Editable page: drag armed state clears on window.blur and prevents delete on stale dragend
    await act(async () => {
      editor.set({ page: doc.pages[0].id, selection: [normalFrame.id] })
    })
    await render(<Harness nodeId={normalFrame.id} />)
    const normalInspector = host.querySelector<HTMLElement>('.inspector') as HTMLElement
    vi.spyOn(normalInspector, 'getBoundingClientRect').mockReturnValue({
      left: 100, top: 100, right: 320, bottom: 400, width: 220, height: 300, x: 100, y: 100, toJSON: () => ({}),
    })
    const firstRow = host.querySelectorAll<HTMLElement>('.sketch-style-row')[0]
    const firstGrip = firstRow.querySelector<HTMLElement>('.sketch-style-grip') as HTMLElement
    const s2 = new Event('dragstart', { bubbles: true, cancelable: true })
    Object.defineProperty(s2, 'dataTransfer', { value: dt })
    const overOut = new MouseEvent('dragover', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })
    const endOut = new MouseEvent('dragend', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })
    await act(async () => {
      firstGrip.dispatchEvent(s2)
      window.dispatchEvent(overOut)
    })
    expect(firstRow.dataset.dragDeleteArmed).toBe('true')
    await act(async () => {
      window.dispatchEvent(new Event('blur'))
    })
    expect(firstRow.dataset.dragDeleteArmed).toBeUndefined()
    await act(async () => {
      firstGrip.dispatchEvent(endOut)
    })
    expect(editor.state.doc.nodes[normalFrame.id].fills).toHaveLength(2)

    // Keyboard ArrowDown reorders fills on editable page, Delete removes focused fill
    await act(async () => {
      firstGrip.dispatchEvent(makeKeyboardEvent('ArrowDown'))
    })
    expect(editor.state.doc.nodes[normalFrame.id].fills.map(f => f.id)).toEqual(['nf-2', 'nf-1'])
    await render(<Harness nodeId={normalFrame.id} />)
    const reorderedGrip = host.querySelectorAll<HTMLElement>('.sketch-style-grip')[0]
    await act(async () => {
      reorderedGrip.dispatchEvent(makeKeyboardEvent('Delete'))
    })
    expect(editor.state.doc.nodes[normalFrame.id].fills.map(f => f.id)).toEqual(['nf-1'])
  })

  test('SketchWindowTools customize popover closes on window.blur, re-clamps on resize, ignores IME 229 Escape, and supports radiogroup arrows', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const editor = makeEditor(blank('Toolbar Test'))
    const noop = () => {}
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1200 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 800 })
    await render(
      <SketchWindowTools
        editor={editor}
        disabled={false}
        onPresets={noop}
        onImages={noop}
        onSystems={noop}
        onShapeBuilder={noop}
        onSection={noop}
        onEditText={noop}
      />,
    )
    const openCustomize = async (x: number, y: number) => {
      const toolbar = host.querySelector<HTMLElement>('.sketch-window-tools') as HTMLElement
      await act(async () => {
        toolbar.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y }))
      })
      await act(async () => {
        document.querySelector<HTMLButtonElement>('[data-menu-command="customize-toolbar"]')?.click()
      })
      return document.querySelector<HTMLElement>('[data-testid="sketch-customize-toolbar-popover"]')
    }

    const popover = await openCustomize(900, 60)
    expect(popover).not.toBeNull()

    // Resize shrinks viewport -> popover re-clamps inside new bounds
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 420 })
    await act(async () => { window.dispatchEvent(new Event('resize')) })
    const clampedLeft = Number.parseFloat(popover?.style.left ?? '9999')
    expect(clampedLeft).toBeLessThanOrEqual(420 - 260)

    // IME keyCode 229 Escape must NOT close popover
    await act(async () => {
      document.dispatchEvent(makeKeyboardEvent('Escape', { isComposing: false, keyCode: 229 }))
    })
    expect(document.querySelector('[data-testid="sketch-customize-toolbar-popover"]')).not.toBeNull()

    // Display mode radiogroup roving tabIndex and ArrowRight / ArrowLeft cycling
    const radios = [...document.querySelectorAll<HTMLButtonElement>('[data-testid="sketch-toolbar-display-mode"] [role="radio"]')]
    expect(radios).toHaveLength(3)
    expect(radios.map(r => r.tabIndex)).toEqual([0, -1, -1])
    radios[0].focus()
    await act(async () => { radios[0].dispatchEvent(makeKeyboardEvent('ArrowRight')) })
    expect(radios[1].getAttribute('aria-checked')).toBe('true')
    expect(radios.map(r => r.tabIndex)).toEqual([-1, 0, -1])
    expect(document.activeElement).toBe(radios[1])
    await act(async () => { radios[1].dispatchEvent(makeKeyboardEvent('ArrowLeft')) })
    expect(radios[0].getAttribute('aria-checked')).toBe('true')

    // window.blur closes customize popover
    await act(async () => { window.dispatchEvent(new Event('blur')) })
    expect(document.querySelector('[data-testid="sketch-customize-toolbar-popover"]')).toBeNull()
  })

  test('LocalDiagnosticsPanel locks concurrent exports, clears export statuses on clearLogs, and maps raw bridge errors', async () => {
    interfacePreference.set({ locale: 'zh-CN' })
    let resolveLocal!: (value: { status: 'error'; code: string; message: string }) => void
    const exportJSON = vi.fn(() => new Promise<{ status: 'error'; code: string; message: string }>(res => { resolveLocal = res }))
    let resolveHost!: (value: { status: 'ok'; displayName: string }) => void
    const exportHostJSON = vi.fn(() => new Promise<{ status: 'ok'; displayName: string }>(res => { resolveHost = res }))
    Object.defineProperty(window, 'coreDesktop', {
      configurable: true,
      value: {
        version: 1,
        renderPolicy: { cpuOnly: true },
        diagnostics: {
          read: async () => ({ ok: true, data: null }),
          write: async () => ({ ok: true }),
          readHost: async () => ({ ok: true, data: JSON.stringify({ entries: [], dropped: 0 }) }),
          exportJSON,
          exportHostJSON,
        },
      } as unknown as DesktopBridge,
    })

    recordLocalError('storage', new Error('disk'))
    await render(<LocalDiagnosticsPanel />)
    const localBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '导出本地错误 JSON') as HTMLButtonElement
    const hostBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '导出主机错误 JSON') as HTMLButtonElement
    const clearBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '清空日志') as HTMLButtonElement

    // Double-click during pending Promise only invokes exportJSON / exportHostJSON once
    await act(async () => { localBtn.click(); localBtn.click() })
    expect(exportJSON).toHaveBeenCalledTimes(1)
    expect(localBtn.disabled).toBe(true)

    await act(async () => { hostBtn.click(); hostBtn.click() })
    expect(exportHostJSON).toHaveBeenCalledTimes(1)
    expect(hostBtn.disabled).toBe(true)

    // Raw English error text is mapped to controlled localized text
    await act(async () => {
      resolveLocal({ status: 'error', code: 'PERMISSION_DENIED', message: 'RAW_EACCES_ENGLISH_DETAIL' })
      resolveHost({ status: 'ok', displayName: 'host-errors.json' })
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(host.textContent).toContain('导出权限被主机策略拒绝')
    expect(host.textContent).not.toContain('RAW_EACCES_ENGLISH_DETAIL')
    expect(host.textContent).toContain('已导出主机日志：host-errors.json')

    // Clearing logs clears both export status notices
    await act(async () => { clearBtn.click() })
    expect(host.textContent).not.toContain('导出权限被主机策略拒绝')
    expect(host.textContent).not.toContain('已导出主机日志')
  })
})

describe('#7821 FigmaMainMenuSections and AppDesignToolbar readOnly/protected guards', () => {
  test('FigmaMainMenuSections disables mutating commands on protected pages, disables eyedropper in readOnly/Dev Mode, commits pending edits, and adds role=menuitem', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const { doc, libPageId, libFrame, libText } = makeProtectedLibraryDoc()
    const editor = makeEditor(doc)
    editor.set({ page: libPageId, selection: [libFrame.id, libText.id] })
    const shortcutContext: ShortcutContext = { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' }

    const renderMenu = () => render(
      <FigmaMainMenuSections
        editor={editor}
        locale="zh-CN"
        shortcutContext={shortcutContext}
        close={() => {}}
        openSettings={() => {}}
        openShortcuts={() => {}}
      />,
    )
    await renderMenu()
    const openSection = async (id: string) => {
      const trigger = host.querySelector<HTMLButtonElement>(`[data-figma-submenu-trigger="${id}"]`)!
      expect(trigger).not.toBeNull()
      if (trigger.getAttribute('aria-expanded') !== 'true') {
        await act(async () => { trigger.click() })
      }
    }
    const btn = (cmd: string) => host.querySelector<HTMLButtonElement>(`[data-menu-command="${cmd}"]`)

    // Protected external library page disables all mutating commands across flyout submenus
    for (const [sectionId, cmds] of [
      ['edit', ['paste', 'paste-in-place', 'paste-properties', 'find-and-replace', 'set-tool-eyedropper', 'cut']],
      ['text', ['text-bold']],
      ['object', ['boolean-union', 'rotate-180']],
      ['arrange', ['align-left']],
    ] as const) {
      await openSection(sectionId)
      for (const cmd of cmds) {
        expect(btn(cmd)?.disabled, cmd).toBe(true)
      }
    }
    // Settings / shortcuts items carry role="menuitem"
    await openSection('preferences')
    expect(btn('open-settings')?.getAttribute('role')).toBe('menuitem')
    expect(btn('open-shortcuts')?.getAttribute('role')).toBe('menuitem')

    // Normal page + readOnly / Dev Mode disables set-tool-eyedropper
    await openSection('edit')
    await act(async () => { editor.set({ page: doc.pages[0].id, selection: [doc.pages[0].children[0]] }) })
    await renderMenu()
    expect(btn('set-tool-eyedropper')?.disabled).toBe(false)

    await act(async () => { editor.setMutationRestriction('Read-only', 'file-readonly') })
    await renderMenu()
    expect(btn('set-tool-eyedropper')?.disabled).toBe(true)

    await act(async () => { editor.setMutationRestriction(undefined, 'file-readonly'); setFigmaDevMode(true) })
    await renderMenu()
    expect(btn('set-tool-eyedropper')?.disabled).toBe(true)

    // runCommand invokes commitPendingEdits before dispatching
    await act(async () => { setFigmaDevMode(false) })
    await renderMenu()
    expect(btn('set-tool-eyedropper')?.disabled).toBe(false)
    const blockingCommit = vi.fn(() => false)
    const unregister = registerPendingEdit(editor, { dirty: () => true, commit: blockingCommit })
    try {
      const beforeTool = editor.state.tool
      await act(async () => { btn('set-tool-eyedropper')?.click() })
      expect(blockingCommit).toHaveBeenCalledTimes(1)
      expect(editor.state.tool).toBe(beforeTool)
    } finally {
      unregister()
    }
  })

  test('AppDesignToolbar disables undo/redo, booleans, shape builder, mask, device presets, media placement, and editVector when readOnly or on protected page', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('Toolbar ReadOnly')
    const r1 = node('rectangle', 0, 0, 80, 60)
    const r2 = node('rectangle', 40, 20, 80, 60)
    doc.nodes = { [r1.id]: r1, [r2.id]: r2 }
    doc.pages[0].children = [r1.id, r2.id]
    const editor = makeEditor(doc)
    editor.update([r1.id], n => { n.width = 92 }, 'Resize r1')
    expect(editor.canUndo).toBe(true)
    editor.select([r1.id, r2.id])
    editor.setMutationRestriction('Read-only', 'file-readonly')

    const shortcutContext: ShortcutContext = { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' }
    const moveTool = { id: 'select' as const, label: '移动', key: 'V', icon: toolGlyph.select }
    const regionTool = { id: 'frame' as const, label: '画板', key: 'F', icon: toolGlyph.frame }
    const shapeTool = { id: 'rectangle' as const, label: '矩形', key: 'R', icon: toolGlyph.rectangle }
    const drawingTool = { id: 'pen' as const, label: '钢笔', key: 'P', icon: toolGlyph.pen }
    const utilityTool = { id: 'eyedropper' as const, label: '吸管', key: 'I', icon: toolGlyph.eyedropper }
    const baseProps = (): AppDesignToolbarProps => ({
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
      tools: [moveTool, regionTool, { id: 'section', label: '分区', key: 'S', icon: toolGlyph.section }, { id: 'slice', label: '切片', key: 'K', icon: toolGlyph.slice }, shapeTool, drawingTool],
      shapeTools: [shapeTool],
      drawingTools: [drawingTool],
      utilityTools: [utilityTool],
      moveTool,
      regionTool,
      shapeTool,
      drawingTool,
      utilityTool,
      showMove: false,
      showRegions: true,
      showShapes: true,
      showDrawing: true,
      showUtility: false,
      showCommands: true,
      showAnimation: false,
      commandSearchOpen: false,
      commandSearchLabel: '快速操作',
      alignment: { align: false, distribute: false },
      resourcesLabel: '资源',
      handToolLabel: '抓手',
      codeToolLabel: '代码',
      codeToolKey: '',
      placeVideoInput: { current: null },
      chooseTool: () => {},
      exitVectorEdit: () => {},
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
    })

    await render(<AppDesignToolbar {...baseProps()} />)
    const findBtn = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes(text))

    expect(findBtn('撤销')?.disabled).toBe(true)
    expect(findBtn('重做')?.disabled).toBe(true)
    expect(findBtn(canvasText['zh-CN'].union)?.disabled).toBe(true)
    expect(findBtn(canvasText['zh-CN'].subtract)?.disabled).toBe(true)
    expect(findBtn(canvasText['zh-CN'].intersect)?.disabled).toBe(true)
    expect(findBtn(canvasText['zh-CN'].exclude)?.disabled).toBe(true)
    expect(findBtn(canvasText['zh-CN'].divideLegacy)?.disabled).toBe(true)
    expect(findBtn(canvasText['zh-CN'].shapeBuilder)?.disabled).toBe(true)
    expect(findBtn(canvasText['zh-CN'].maskGroup)?.disabled).toBe(true)
    expect(findBtn(canvasText['zh-CN'].devicePresets)?.disabled).toBe(true)
    expect(findBtn('置入图片 / 视频…')?.disabled).toBe(true)
    expect(findBtn('置入视频')?.disabled).toBe(true)

    // Single selection in readOnly still disables editVector
    await act(async () => { editor.select([r1.id]) })
    await render(<AppDesignToolbar {...baseProps()} />)
    expect(findBtn(canvasText['zh-CN'].editVector)?.disabled).toBe(true)

    // Protected external library page (editor.readOnly === false) also disables mutating toolbar actions
    const { doc: libDoc, libPageId, libFrame, libText } = makeProtectedLibraryDoc()
    const libEditor = makeEditor(libDoc)
    libEditor.set({ page: libPageId, selection: [libFrame.id, libText.id] })
    await render(<AppDesignToolbar {...baseProps()} editor={libEditor} state={libEditor.state} />)
    expect(findBtn(canvasText['zh-CN'].union)?.disabled).toBe(true)
    expect(findBtn(canvasText['zh-CN'].shapeBuilder)?.disabled).toBe(true)
    expect(findBtn(canvasText['zh-CN'].maskGroup)?.disabled).toBe(true)
    expect(findBtn(canvasText['zh-CN'].devicePresets)?.disabled).toBe(true)
    expect(findBtn('置入图片 / 视频…')?.disabled).toBe(true)
    expect(findBtn('置入视频')?.disabled).toBe(true)

    // Place image calls commitPendingEdits and blocks when pending edit fails
    const editEditor = makeEditor(doc)
    editEditor.select([r1.id])
    await render(<AppDesignToolbar {...baseProps()} editor={editEditor} state={editEditor.state} />)
    const blockingCommit = vi.fn(() => false)
    const unregister = registerPendingEdit(editEditor, { dirty: () => true, commit: blockingCommit })
    try {
      const placeBtn = findBtn('置入图片 / 视频…')
      expect(placeBtn?.disabled).toBe(false)
      await act(async () => { placeBtn?.click() })
      expect(blockingCommit).toHaveBeenCalledTimes(1)
    } finally {
      unregister()
    }
  })
})

describe('#7822 PrototypeOpenLinkEditor, SystemFontPicker, and PaintRowShell', () => {
  test('PrototypeOpenLinkEditor avoids false empty-blur alert, clears deadlock on disabled flip, resets across node switch, and guards disabled checkbox', async () => {
    const doc = blank('Proto Link')
    const nA = node('rectangle', 0, 0, 50, 50)
    const nB = node('rectangle', 80, 0, 50, 50)
    doc.nodes = { [nA.id]: nA, [nB.id]: nB }
    doc.pages[0].children = [nA.id, nB.id]
    const editor = makeEditor(doc)
    editor.select([nA.id])
    const onNewTab = vi.fn()
    const renderEditor = (props: Partial<Parameters<typeof PrototypeOpenLinkEditor>[0]> = {}) =>
      render(
        <PrototypeOpenLinkEditor
          editor={editor}
          url={undefined}
          openInNewTab={true}
          urlLabel="URL"
          newTabLabel="New tab"
          tr={s => s}
          onCommit={() => undefined}
          onOpenInNewTabChange={onNewTab}
          {...props}
        />,
      )

    await renderEditor()
    const input = () => host.querySelector<HTMLInputElement>('[data-testid="prototype-open-link-url"]') as HTMLInputElement

    // Blank focus + blur without typing does NOT alert
    await act(async () => { input().focus(); input().blur() })
    expect(host.querySelector('[role="alert"]')).toBeNull()

    // Dirty draft + disabled flip clears pending edit so commitPendingEdits does NOT deadlock
    await act(async () => { setInputValue(input(), 'https://partial') })
    expect(hasPendingEdits(editor)).toBe(true)
    await renderEditor({ disabled: true })
    expect(input().value).toBe('')
    expect(hasPendingEdits(editor)).toBe(false)
    expect(commitPendingEdits(editor)).toBe(true)

    // Disabled checkbox change is ignored
    const checkbox = host.querySelector<HTMLInputElement>('[data-testid="prototype-open-link-new-tab"]') as HTMLInputElement
    await act(async () => { checkbox.dispatchEvent(new Event('change', { bubbles: true })) })
    expect(onNewTab).not.toHaveBeenCalled()

    // Re-enable, type valid draft on node A, switch selection to node B (both url: undefined) -> commits A & resets draft for B
    await renderEditor({ disabled: false })
    await act(async () => { setInputValue(input(), 'https://node-a.example') })
    expect(input().value).toBe('https://node-a.example')
    expect(hasPendingEdits(editor)).toBe(true)
    await act(async () => { editor.select([nB.id]) })
    expect(input().value).toBe('')
    expect(hasPendingEdits(editor)).toBe(false)

    // Changing resetKey resets an uncommitted invalid draft cleanly even when url stays undefined
    await act(async () => { setInputValue(input(), 'https://incomplete') })
    expect(input().value).toBe('https://incomplete')
    await renderEditor({ disabled: false, resetKey: `${nB.id}:0:1` })
    expect(input().value).toBe('')
    expect(hasPendingEdits(editor)).toBe(false)
  })

  test('SystemFontPicker subscribes to editor.readOnly, sets type=button on all buttons, closes on Escape/blur, and formats errors safely', async () => {
    const doc = blank('Fonts')
    const text = node('text', 0, 0, 120, 30)
    text.text = 'Hello'
    text.textStyle = defaultTextStyle()
    doc.nodes[text.id] = text
    doc.pages[0].children = [text.id]
    const editor = makeEditor(doc)
    editor.select([text.id])
    const list = vi.fn(async () => ({
      status: 'ok' as const,
      fonts: [{ id: 'f1', family: 'Inter', style: 'Regular', postscript: 'Inter-Regular', index: 0 }],
      truncated: false,
      skippedCollections: 0,
    }))
    Object.defineProperty(window, 'coreDesktop', {
      configurable: true,
      value: { version: 1, renderPolicy: { cpuOnly: true }, fonts: { list, read: vi.fn() } } as unknown as DesktopBridge,
    })

    await render(<SystemFontPicker editor={editor} ids={[text.id]} />)
    const chooseBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '选择本机字体') as HTMLButtonElement
    const matchBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '匹配文档原字体') as HTMLButtonElement
    expect(chooseBtn.getAttribute('type')).toBe('button')
    expect(matchBtn.getAttribute('type')).toBe('button')
    expect(chooseBtn.disabled).toBe(false)

    // Open picker and check close + font buttons have type="button"
    await act(async () => { chooseBtn.click(); await Promise.resolve(); await Promise.resolve() })
    await vi.waitFor(() => expect(host.querySelector('.system-font-picker')).not.toBeNull())
    const pickerButtons = [...host.querySelectorAll<HTMLButtonElement>('.system-font-picker button')]
    expect(pickerButtons.length).toBeGreaterThanOrEqual(3)
    for (const button of pickerButtons) {
      expect(button.getAttribute('type')).toBe('button')
    }

    // Escape closes picker (IME 229 ignored)
    await act(async () => { window.dispatchEvent(makeKeyboardEvent('Escape', { keyCode: 229 })) })
    expect(host.querySelector('.system-font-picker')).not.toBeNull()
    await act(async () => { window.dispatchEvent(makeKeyboardEvent('Escape')) })
    expect(host.querySelector('.system-font-picker')).toBeNull()

    // Re-open and test window.blur dismissal
    await act(async () => { chooseBtn.click(); await Promise.resolve(); await Promise.resolve() })
    await vi.waitFor(() => expect(host.querySelector('.system-font-picker')).not.toBeNull())
    await act(async () => { window.dispatchEvent(new Event('blur')) })
    expect(host.querySelector('.system-font-picker')).toBeNull()

    // Enabling readOnly AFTER mount immediately re-renders and disables buttons
    await act(async () => { editor.setMutationRestriction('Read-only', 'file-readonly') })
    expect(chooseBtn.disabled).toBe(true)
    expect(matchBtn.disabled).toBe(true)

    // fontAccessStatus safely handles SecurityError, AbortError, and plain objects
    expect(fontAccessStatus({ name: 'SecurityError' })).toContain('本机字体访问未获授权')
    expect(fontAccessStatus({ name: 'AbortError' })).toBe('已取消')
    expect(fontAccessStatus({ raw: 123 })).not.toBe('[object Object]')
  })

  test('PaintRowShell lets Cmd+C/V bubble when clipboard=false, ignores secondary pointerup, releases capture on pointerup, and supports keyboard drag handle', async () => {
    const onCopy = vi.fn()
    const onPaste = vi.fn()
    const onDelete = vi.fn()
    const onReorder = vi.fn()
    const parentSawKeyDown = vi.fn()

    await render(
      <div className="inspector" onKeyDown={parentSawKeyDown}>
        <PaintRowShell
          field="fills" index={0} count={2} itemId="p1" selected={true} clipboard={false}
          onSelect={() => {}} onReorder={onReorder} onCopy={onCopy} onPaste={onPaste}
          onDuplicate={() => {}} onDelete={onDelete} onUndo={() => {}} onRedo={() => {}}
        >
          <span>Paint 1</span>
        </PaintRowShell>
        <PaintRowShell
          field="fills" index={1} count={2} itemId="p2" selected={false} clipboard={false}
          onSelect={() => {}} onReorder={onReorder} onCopy={onCopy} onPaste={onPaste}
          onDuplicate={() => {}} onDelete={onDelete} onUndo={() => {}} onRedo={() => {}}
        >
          <span>Paint 2</span>
        </PaintRowShell>
      </div>,
    )
    const inspector = host.querySelector<HTMLElement>('.inspector') as HTMLElement
    vi.spyOn(inspector, 'getBoundingClientRect').mockReturnValue({
      left: 100, top: 100, right: 320, bottom: 400, width: 220, height: 300, x: 100, y: 100, toJSON: () => ({}),
    })

    const row1 = host.querySelector<HTMLElement>('[data-paint-id="p1"]') as HTMLElement
    const handle1 = row1.querySelector<HTMLButtonElement>('.paint-row-drag-handle') as HTMLButtonElement

    // Handle is keyboard-focusable (not tabIndex -1) and ArrowDown reorders
    expect(handle1.getAttribute('tabindex')).not.toBe('-1')
    expect(handle1.tabIndex).toBe(0)
    await act(async () => { handle1.dispatchEvent(makeKeyboardEvent('ArrowDown')) })
    expect(onReorder).toHaveBeenCalledWith(0, 1)

    // clipboard={false}: primary copy key does NOT preventDefault and bubbles to parent
    const copyEvent = makeKeyboardEvent('c', { metaKey: true, ctrlKey: false })
    const copyCtrlEvent = makeKeyboardEvent('c', { ctrlKey: true, metaKey: false })
    await act(async () => {
      row1.dispatchEvent(copyEvent)
      row1.dispatchEvent(copyCtrlEvent)
    })
    expect(copyEvent.defaultPrevented).toBe(false)
    expect(copyCtrlEvent.defaultPrevented).toBe(false)
    expect(onCopy).not.toHaveBeenCalled()
    expect(parentSawKeyDown).toHaveBeenCalled()

    // Secondary pointer (pointerId: 99) pointerup during outside drag must NOT delete; primary pointer releases capture
    const setCapture = vi.fn()
    const releaseCapture = vi.fn()
    handle1.setPointerCapture = setCapture
    handle1.releasePointerCapture = releaseCapture
    handle1.hasPointerCapture = vi.fn(() => true)

    await act(async () => {
      handle1.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 1, clientX: 150, clientY: 150 }))
      handle1.dispatchEvent(makePointerEvent('pointermove', { pointerId: 1, clientX: 10, clientY: 150 }))
      handle1.dispatchEvent(makePointerEvent('pointerup', { pointerId: 99, clientX: 10, clientY: 150 }))
    })
    expect(onDelete).not.toHaveBeenCalled()
    expect(releaseCapture).not.toHaveBeenCalled()

    await act(async () => {
      handle1.dispatchEvent(makePointerEvent('pointerup', { pointerId: 1, clientX: 10, clientY: 150 }))
    })
    expect(onDelete).toHaveBeenCalledTimes(1)
    expect(releaseCapture).toHaveBeenCalledWith(1)

    // IME keyCode 229 Delete must be ignored
    await act(async () => {
      row1.dispatchEvent(makeKeyboardEvent('Delete', { keyCode: 229 }))
    })
    expect(onDelete).toHaveBeenCalledTimes(1)

    // setPointerCapture throwing does not crash pointer drag
    handle1.setPointerCapture = vi.fn(() => { throw new DOMException('Invalid', 'NotFoundError') })
    await act(async () => {
      handle1.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 2, clientX: 150, clientY: 150 }))
      handle1.dispatchEvent(makePointerEvent('pointercancel', { pointerId: 2, clientX: 150, clientY: 150 }))
    })

    // disabled={true} disables drag handle and blocks mutating shortcuts
    const onDuplicate = vi.fn()
    const onUndo = vi.fn()
    await render(
      <div className="inspector">
        <PaintRowShell
          field="fills" index={0} count={2} itemId="p1" selected={true} clipboard={true} disabled={true}
          onSelect={() => {}} onReorder={onReorder} onCopy={onCopy} onPaste={onPaste}
          onDuplicate={onDuplicate} onDelete={onDelete} onUndo={onUndo} onRedo={() => {}}
        >
          <span>Paint 1</span>
        </PaintRowShell>
      </div>,
    )
    const disabledRow = host.querySelector<HTMLElement>('[data-paint-id="p1"]') as HTMLElement
    const disabledHandle = disabledRow.querySelector<HTMLButtonElement>('.paint-row-drag-handle') as HTMLButtonElement
    expect(disabledHandle.disabled).toBe(true)
    await act(async () => {
      disabledRow.dispatchEvent(makeKeyboardEvent('Delete'))
      disabledRow.dispatchEvent(makeKeyboardEvent('d', { metaKey: true }))
      disabledRow.dispatchEvent(makeKeyboardEvent('v', { metaKey: true }))
      disabledRow.dispatchEvent(makeKeyboardEvent('z', { metaKey: true }))
    })
    expect(onDelete).toHaveBeenCalledTimes(1)
    expect(onDuplicate).not.toHaveBeenCalled()
    expect(onPaste).not.toHaveBeenCalled()
    expect(onUndo).not.toHaveBeenCalled()
  })
})

describe('#7823 ExportLivePreview and HostFileInput', () => {
  test('ExportLivePreview applies slice props to effectiveTarget, sanitizes DownloadURL colons/slashes, sets tiff/heic MIME, does not preventDefault dragstart, and guards unmount/inFlight', async () => {
    const doc = blank('Slice Preview')
    const group = node('group', 0, 0, 200, 120)
    const slice = node('slice', 0, 0, 100, 80)
    slice.name = 'Card: 16:9 / Hero'
    group.children = [slice.id]
    doc.nodes = { [group.id]: group, [slice.id]: slice }
    doc.pages[0].children = [group.id]

    const originalWorker = (globalThis as { Worker?: unknown }).Worker
    const originalFileReader = (globalThis as { FileReader?: unknown }).FileReader
    ;(globalThis as { Worker?: unknown }).Worker = class {}
    class MockFileReader {
      result: string | null = null
      onload: (() => void) | null = null
      abort() {}
      readAsDataURL() {
        this.result = 'data:image/png;base64,iVBORw0KGgo='
        this.onload?.()
      }
    }
    ;(globalThis as { FileReader?: unknown }).FileReader = MockFileReader

    const rasterSpy = vi.spyOn(exportModule, 'rasterExportBounds').mockReturnValue({ x: 0, y: 0, width: 100, height: 80 })
    const exportSpy = vi.spyOn(exportModule, 'exportImage').mockResolvedValue({
      name: 'preview.png',
      blob: new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }),
      width: 100,
      height: 80,
      scale: 1,
    })
    let resolveDrag!: (v: { file: exportDrag.DragExportFile }) => void
    const buildDragSpy = vi.spyOn(exportDrag, 'buildPreviewDragExportFile').mockImplementation(
      () => new Promise(res => { resolveDrag = res }),
    )
    const deliverSpy = vi.spyOn(exportDrag, 'deliverExportDrag').mockResolvedValue({ started: true, via: 'datatransfer', fileCount: 1 })

    try {
      await render(
        <ExportLivePreview
          doc={doc}
          pageId={doc.pages[0].id}
          target={{ kind: 'slice', bounds: { x: 0, y: 0, width: 100, height: 80 } }}
          scale={1}
          format="tiff"
          sliceGroupOnly={true}
          sliceUseBg={true}
          sliceBgColor="#123456"
          selectedSliceId={slice.id}
          dragName="Card: 16:9 / Hero"
          label={(_zh, en) => en}
        />,
      )
      for (let i = 0; i < 60 && !host.querySelector('[data-testid="export-live-preview-img"]'); i++) {
        await act(async () => { await new Promise(r => setTimeout(r, 25)) })
      }
      expect(host.querySelector('[data-testid="export-live-preview-img"]')).not.toBeNull()

      // All 4 slice props actually flowed into rasterExportBounds and exportImage
      const passedTarget = exportSpy.mock.calls.at(-1)?.[6]
      expect(passedTarget).toMatchObject({
        kind: 'slice',
        exportGroupContentsOnly: true,
        groupNodeId: group.id,
        backgroundColor: '#123456',
      })
      expect(rasterSpy.mock.calls.at(-1)?.[2]).toMatchObject({
        exportGroupContentsOnly: true,
        groupNodeId: group.id,
        backgroundColor: '#123456',
      })

      const img = host.querySelector<HTMLImageElement>('[data-testid="export-live-preview-img"]') as HTMLImageElement
      const setData = vi.fn()
      const dragEv1 = new Event('dragstart', { bubbles: true, cancelable: true })
      Object.defineProperty(dragEv1, 'dataTransfer', { value: { setData, effectAllowed: '' } })
      const dragEv2 = new Event('dragstart', { bubbles: true, cancelable: true })
      Object.defineProperty(dragEv2, 'dataTransfer', { value: { setData, effectAllowed: '' } })
      await act(async () => {
        img.dispatchEvent(dragEv1)
        img.dispatchEvent(dragEv2)
      })
      // Does NOT preventDefault standard HTML5 drag
      expect(dragEv1.defaultPrevented).toBe(false)
      // DownloadURL uses image/tiff MIME and has no colons/slashes in filename segment
      const downloadUrlCall = setData.mock.calls.find(([k]) => k === 'DownloadURL')
      expect(downloadUrlCall).toBeTruthy()
      const downloadUrl = String(downloadUrlCall?.[1])
      expect(downloadUrl.startsWith('image/tiff:')).toBe(true)
      const [mimePart, filePart] = downloadUrl.split(':')
      expect(mimePart).toBe('image/tiff')
      expect(filePart).toMatch(/\.tiff$/)
      expect(filePart).not.toContain('/')
      // Concurrent dragstart blocked by inFlight lock
      expect(buildDragSpy).toHaveBeenCalledTimes(1)

      // Unmount before async build resolves -> deliverExportDrag must not run
      await act(async () => { root.unmount() })
      resolveDrag({ file: { filename: 'Card.tiff', bytes: new Uint8Array([1]), mime: 'image/tiff' } })
      await Promise.resolve()
      await Promise.resolve()
      expect(deliverSpy).not.toHaveBeenCalled()
      root = createRoot(host)

      // Verify HEIC MIME as well
      await render(
        <ExportLivePreview
          doc={doc}
          pageId={doc.pages[0].id}
          target={{ kind: 'slice', bounds: { x: 0, y: 0, width: 100, height: 80 } }}
          scale={1}
          format="heic"
          dragName="Shot: 1"
          label={(_zh, en) => en}
        />,
      )
      for (let i = 0; i < 60 && !host.querySelector('[data-testid="export-live-preview-img"]'); i++) {
        await act(async () => { await new Promise(r => setTimeout(r, 25)) })
      }
      expect(host.querySelector('[data-testid="export-live-preview-img"]')).not.toBeNull()
      const heicSetData = vi.fn()
      const heicEv = new Event('dragstart', { bubbles: true, cancelable: true })
      Object.defineProperty(heicEv, 'dataTransfer', { value: { setData: heicSetData, effectAllowed: '' } })
      await act(async () => {
        host.querySelector<HTMLImageElement>('[data-testid="export-live-preview-img"]')?.dispatchEvent(heicEv)
      })
      const heicDownload = String(heicSetData.mock.calls.find(([k]) => k === 'DownloadURL')?.[1] ?? '')
      expect(heicDownload.startsWith('image/heic:')).toBe(true)
    } finally {
      if (originalWorker === undefined) delete (globalThis as { Worker?: unknown }).Worker
      else (globalThis as { Worker?: unknown }).Worker = originalWorker
      if (originalFileReader === undefined) delete (globalThis as { FileReader?: unknown }).FileReader
      else (globalThis as { FileReader?: unknown }).FileReader = originalFileReader
    }
  })

  test('HostFileInput includes svg/avif in image/*, removes directory attributes on false, and ignores post-unmount pickFiles results', async () => {
    const imgFilters = filtersForAccept('image/*')
    expect(imgFilters[0]?.extensions).toContain('svg')
    expect(imgFilters[0]?.extensions).toContain('avif')
    expect(filtersForAccept('image/avif')).toEqual([{ name: 'Files', extensions: ['avif'] }])

    let resolvePick!: (value: { status: 'ok'; files: Array<{ displayName: string; bytes: Uint8Array }> }) => void
    const pickFiles = vi.fn(() => new Promise<{ status: 'ok'; files: Array<{ displayName: string; bytes: Uint8Array }> }>(res => { resolvePick = res }))
    Object.defineProperty(window, 'coreDesktop', {
      configurable: true,
      value: { version: 1, renderPolicy: { cpuOnly: true }, pickFiles } as unknown as DesktopBridge,
    })

    const onFiles = vi.fn()
    await render(<HostFileInput directory={true} data-testid="dir-input" onFiles={onFiles} />)
    const input = host.querySelector<HTMLInputElement>('[data-testid="dir-input"]') as HTMLInputElement
    expect(input.hasAttribute('webkitdirectory')).toBe(true)
    expect(input.hasAttribute('directory')).toBe(true)

    // Toggling directory back to false removes both attributes
    await render(<HostFileInput directory={false} data-testid="dir-input" onFiles={onFiles} />)
    expect(input.hasAttribute('webkitdirectory')).toBe(false)
    expect(input.hasAttribute('directory')).toBe(false)

    // Trigger pickFiles then unmount before Promise resolves -> onFiles must NOT run
    await act(async () => { input.click() })
    expect(pickFiles).toHaveBeenCalledTimes(1)
    await act(async () => { root.unmount() })
    resolvePick({ status: 'ok', files: [{ displayName: 'design.avif', bytes: Uint8Array.from([1, 2]) }] })
    await Promise.resolve()
    await Promise.resolve()
    expect(onFiles).not.toHaveBeenCalled()
    root = createRoot(host)

    // Verify FILE_MIME_BY_EXTENSION covers avif, pdf, fig, sketch, fd
    const received: File[][] = []
    const pickAll = vi.fn(async () => ({
      status: 'ok' as const,
      files: [
        { displayName: 'a.avif', bytes: Uint8Array.from([1]) },
        { displayName: 'b.pdf', bytes: Uint8Array.from([1]) },
        { displayName: 'c.fig', bytes: Uint8Array.from([1]) },
        { displayName: 'd.sketch', bytes: Uint8Array.from([1]) },
        { displayName: 'e.fd', bytes: Uint8Array.from([1]) },
      ],
    }))
    Object.defineProperty(window, 'coreDesktop', {
      configurable: true,
      value: { version: 1, renderPolicy: { cpuOnly: true }, pickFiles: pickAll } as unknown as DesktopBridge,
    })
    await render(<HostFileInput multiple data-testid="mime-input" onFiles={files => { received.push(files) }} />)
    await act(async () => {
      host.querySelector<HTMLInputElement>('[data-testid="mime-input"]')?.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(received).toHaveLength(1)
    expect(received[0].map(f => f.type)).toEqual([
      'image/avif',
      'application/pdf',
      'application/octet-stream',
      'application/zip',
      'application/json',
    ])
  })
})

describe('#7824 SketchGeneralSettings, KeyboardProfileSettings, spatial-canvas-controls, and TextPathOverlay', () => {
  test('SketchGeneralSettings wires valid DOM IDs for Tabs & App Icon, supports MCP status retry, and avoids raw error text/unmount leaks', async () => {
    let statusAttempt = 0
    const status = vi.fn(async () => {
      statusAttempt += 1
      if (statusAttempt === 1) throw new Error('ECONNREFUSED transient')
      return { enabled: false }
    })
    let rejectEnable!: (err: Error) => void
    const enable = vi.fn(() => new Promise<{ enabled: boolean }>((_res, rej) => { rejectEnable = rej }))
    const disable = vi.fn(async () => ({ enabled: false }))
    Object.defineProperty(window, 'coreDesktop', {
      configurable: true,
      value: { version: 1, renderPolicy: { cpuOnly: true }, automation: { status, enable, disable, onStatus: () => () => {} } } as unknown as DesktopBridge,
    })

    await render(<SketchGeneralSettings locale="zh-CN" />)
    await vi.waitFor(() => expect(host.querySelector('[data-testid="sketch-mcp-retry"]')).not.toBeNull())

    // Tabs and App Icon labels + aria-describedby resolve to real DOM elements
    const tabsSelect = host.querySelector<HTMLButtonElement>('[data-testid="settings-document-windows"]') as HTMLButtonElement
    const tabsLabel = [...host.querySelectorAll<HTMLLabelElement>('label')].find(l => l.textContent === '文档标签') as HTMLLabelElement
    expect(tabsLabel.htmlFor).toBeTruthy()
    expect(document.getElementById(tabsLabel.htmlFor)).toBe(tabsSelect)
    const tabsDescribed = tabsSelect.getAttribute('aria-describedby')
    expect(tabsDescribed).toBeTruthy()
    expect(document.getElementById(tabsDescribed as string)).not.toBeNull()

    const iconSelect = host.querySelector<HTMLButtonElement>('[data-testid="settings-app-icon"]') as HTMLButtonElement
    const iconLabel = [...host.querySelectorAll<HTMLLabelElement>('label')].find(l => l.textContent === '应用图标') as HTMLLabelElement
    expect(iconLabel.htmlFor).toBeTruthy()
    expect(document.getElementById(iconLabel.htmlFor)).toBe(iconSelect)
    const iconDescribed = iconSelect.getAttribute('aria-describedby')
    expect(iconDescribed).toBeTruthy()
    expect(document.getElementById(iconDescribed as string)).not.toBeNull()

    // Retry recovers MCP toggle
    const retryBtn = host.querySelector<HTMLButtonElement>('[data-testid="sketch-mcp-retry"]') as HTMLButtonElement
    await act(async () => { retryBtn.click(); await Promise.resolve(); await Promise.resolve() })
    const toggle = host.querySelector<HTMLInputElement>('[data-testid="sketch-mcp-server-toggle"]') as HTMLInputElement
    expect(toggle.disabled).toBe(false)

    // toggleMcp failure maps to controlled zh-CN copy (never raw English cause.message)
    await act(async () => { toggle.click() })
    await act(async () => { rejectEnable(new Error('RAW_SOCKET_BIND_FAILED')); await Promise.resolve(); await Promise.resolve() })
    const alertText = host.querySelector('[role="alert"]')?.textContent ?? ''
    expect(alertText).toContain('无法更新本机 MCP 服务器状态')
    expect(alertText).not.toContain('RAW_SOCKET_BIND_FAILED')

    // Unmounting while toggleMcp is pending must not emit React unmounted-state errors
    let resolveLate!: (v: { enabled: boolean }) => void
    enable.mockImplementationOnce(() => new Promise<{ enabled: boolean }>(res => { resolveLate = res }))
    await act(async () => { toggle.click() })
    await act(async () => { root.unmount() })
    resolveLate({ enabled: true })
    await Promise.resolve()
    await Promise.resolve()
    root = createRoot(host)
  })

  test('KeyboardProfileSettings ignores IME 229 Escape while recording, reports single-row reset storage failure, and clears recording on window.blur', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const setShortcutRecording = vi.fn(async () => ({ status: 'ok' as const }))
    Object.defineProperty(window, 'coreDesktop', {
      configurable: true,
      value: { version: 1, renderPolicy: { cpuOnly: true }, setShortcutRecording } as unknown as DesktopBridge,
    })
    const ctx: ShortcutContext = { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' }
    expect(applyShortcutOverride('duplicate', 'Mod+Alt+Shift+9', ctx).ok).toBe(true)

    await render(<KeyboardProfileSettings />)
    const editBtn = host.querySelector<HTMLButtonElement>('[data-testid="shortcut-edit-duplicate"]') as HTMLButtonElement
    await act(async () => { editBtn.click() })
    expect(editBtn.dataset.shortcutRecorder).toBe('duplicate')
    expect(setShortcutRecording).toHaveBeenLastCalledWith(true)

    // IME keyCode 229 Escape must NOT exit recording
    await act(async () => {
      editBtn.dispatchEvent(makeKeyboardEvent('Escape', { isComposing: true, keyCode: 229 }))
    })
    expect(editBtn.dataset.shortcutRecorder).toBe('duplicate')

    // window.blur clears recording and calls setShortcutRecording(false)
    await act(async () => { window.dispatchEvent(new Event('blur')) })
    expect(editBtn.dataset.shortcutRecorder).toBeUndefined()
    expect(setShortcutRecording).toHaveBeenLastCalledWith(false)

    // Single-row reset storage failure sets temporary session-only notice
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
    const resetBtn = host.querySelector<HTMLButtonElement>('[data-testid="shortcut-reset-duplicate"]') as HTMLButtonElement
    await act(async () => { resetBtn.click() })
    const statusText = [...host.querySelectorAll('[role="status"]')].map(el => el.textContent).join(' ')
    expect(statusText).toMatch(/session/i)
  })

  test('spatialPoseAfterDrag rejects non-finite inputs, and all 9 spatial + text-path SVG handles are keyboard-accessible and ignore right-click', async () => {
    const pose: SpatialPose = { rotateX: 10, rotateY: 20, rotateZ: 30, depth: 40, origin: [0.5, 0.5], backfaceVisible: true, visible: true }
    const plane: [[number, number, number], [number, number, number], [number, number, number]] = [
      [0, 0, 1],
      [100, 0, 1],
      [0, 100, 1],
    ]
    const pivot = { x: 50, y: 50 }
    const start = { x: 50, y: 50 }

    // Non-finite inputs must return null (never NaN or ±36000 / ±1e5)
    for (const handle of ['depth', 'rotateX', 'rotateY', 'rotateZ', 'origin'] as const) {
      expect(spatialPoseAfterDrag(pose, handle, plane, pivot, start, { x: 60, y: 60 }, Number.NaN, false)).toBeNull()
      expect(spatialPoseAfterDrag(pose, handle, plane, pivot, start, { x: Number.NaN, y: 60 }, 1, false)).toBeNull()
      expect(spatialPoseAfterDrag(pose, handle, plane, pivot, start, { x: Number.POSITIVE_INFINITY, y: Number.POSITIVE_INFINITY }, 1, false)).toBeNull()
      expect(spatialPoseAfterDrag(pose, handle, plane, pivot, start, { x: 60, y: 60 }, 0, false)).toBeNull()
    }

    const spatialStart = vi.fn()
    const spatialNudge = vi.fn()
    const vpStart = vi.fn()
    const vpNudge = vi.fn()
    await render(
      <svg>
        <SpatialCanvasControls
          pivot={pivot}
          screen={{ x: 100, y: 100 }}
          zoom={1}
          locale="zh-CN"
          onStart={spatialStart}
          onKeyboardNudge={spatialNudge}
          vanishingPoint={{ origin: [0.5, 0.5], screen: { x: 150, y: 150 }, onStart: vpStart, onKeyboardNudge: vpNudge }}
        />
      </svg>,
    )
    const spatialIds = [
      'spatial-rotate-x', 'spatial-rotate-y', 'spatial-rotate-z',
      'spatial-depth', 'spatial-origin', 'spatial-vanishing-point',
    ]
    for (const id of spatialIds) {
      const handle = host.querySelector<SVGGElement>(`[data-testid="${id}"]`) as SVGGElement
      expect(handle, id).not.toBeNull()
      expect(handle.getAttribute('tabindex'), id).toBe('0')
      expect(handle.getAttribute('role'), id).toBe('button')
      // Right-click must NOT start drag
      await act(async () => { handle.dispatchEvent(makePointerEvent('pointerdown', { button: 2 })) })
    }
    expect(spatialStart).not.toHaveBeenCalled()
    expect(vpStart).not.toHaveBeenCalled()

    // Arrow key invokes keyboard nudge
    await act(async () => {
      host.querySelector('[data-testid="spatial-rotate-x"]')?.dispatchEvent(makeKeyboardEvent('ArrowDown', { shiftKey: true }))
      host.querySelector('[data-testid="spatial-vanishing-point"]')?.dispatchEvent(makeKeyboardEvent('ArrowRight'))
    })
    expect(spatialNudge).toHaveBeenCalledWith('rotateX', { dx: 0, dy: 10 }, true)
    expect(vpNudge).toHaveBeenCalledWith({ dx: 1, dy: 0 }, false)

    // TextPathHandlesSvg: all 3 controls have tabIndex=0, role=button, ignore right-click, support keyboard
    const textNode = node('text', 0, 0, 200, 40)
    textNode.text = 'Curve'
    textNode.textPath = {
      network: {
        fillRule: 'nonzero',
        vertices: [{ id: 'v1', x: 0, y: 20 }, { id: 'v2', x: 200, y: 20 }],
        edges: [{ id: 'e1', from: 'v1', to: 'v2' }],
      },
      offset: 10,
      normal: 0,
      reverse: false,
    }
    const onDragStart = vi.fn()
    const onDragNormal = vi.fn()
    const onFlip = vi.fn()
    const onNudgeStart = vi.fn()
    const onNudgeNormal = vi.fn()
    await render(
      <svg>
        <TextPathHandlesSvg
          node={textNode}
          matrix={identity()}
          zoom={1}
          locale="zh-CN"
          onDragStartOffset={onDragStart}
          onDragNormalOffset={onDragNormal}
          onFlipDirection={onFlip}
          onNudgeStartOffset={onNudgeStart}
          onNudgeNormalOffset={onNudgeNormal}
        />
      </svg>,
    )
    const startHandle = host.querySelector<SVGElement>('[data-testid="text-path-start-handle"]') as SVGElement
    const normalHandle = host.querySelector<SVGElement>('[data-testid="text-path-normal-handle"]') as SVGElement
    const flipBtn = host.querySelector<SVGElement>('[data-testid="text-path-flip-btn"]') as SVGElement

    for (const el of [startHandle, normalHandle, flipBtn]) {
      expect(el.getAttribute('tabindex')).toBe('0')
      expect(el.getAttribute('role')).toBe('button')
    }
    // Right-click must NOT trigger start or normal drag
    await act(async () => {
      startHandle.dispatchEvent(makePointerEvent('pointerdown', { button: 2 }))
      normalHandle.dispatchEvent(makePointerEvent('pointerdown', { button: 2 }))
    })
    expect(onDragStart).not.toHaveBeenCalled()
    expect(onDragNormal).not.toHaveBeenCalled()

    // Keyboard nudging & flip
    await act(async () => {
      startHandle.dispatchEvent(makeKeyboardEvent('ArrowRight', { shiftKey: true }))
      normalHandle.dispatchEvent(makeKeyboardEvent('ArrowUp'))
      flipBtn.dispatchEvent(makeKeyboardEvent('Enter'))
    })
    expect(onNudgeStart).toHaveBeenCalledWith(10)
    expect(onNudgeNormal).toHaveBeenCalledWith(1)
    expect(onFlip).toHaveBeenCalledTimes(1)
  })
})
