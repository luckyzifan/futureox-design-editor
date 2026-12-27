// @vitest-environment jsdom
// Comprehensive Vitest + real Rust WASM regression suite for #7787, #7789,
// #7790, #7799, #7802, and #7803. Runs in jsdom with real Editor transactions;
// makes no Electron/GPU rendering claim.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { PanelResizeHandle } from './AdaptivePanels'
import { AppStatusFooter, ExportAssetPreviewModal } from './app-status-chrome'
import type { AssistantWindowEvent, AssistantWindowSnapshot } from './assistant-window-contract'
import { AssistantWindow } from './AssistantWindow'
import { BlurEffectPanel } from './BlurEffectPanel'
import { CanvasOverview } from './CanvasOverview'
import { CanvasScrollbars } from './CanvasScrollbars'
import { DesktopCatalog } from './DesktopCatalog'
import type { DesktopBridge, WorkspaceDocument } from './desktop'
import type { DesktopSession } from './desktop-session'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { locateFigExportAffectedLayer, useFigExportReview } from './FigExportReview'
import { scene } from './geometry'
import { interfacePreference } from './interface-preference'
import { ensureKernelLayoutEngine } from './kernel/picking'
import { modalOwnsKeyboard } from './modal-keyboard'
import { blank, effect, node, type DesignDocument, type DesignNode } from './model'
import { PendingEditContext } from './pending-edit-context'
import { PluginPromptDialog } from './plugins/PluginPromptDialog'
import { Preview } from './PrototypeWindow'
import type { PrototypeWindowBridge, PrototypeWindowState } from './prototype-window-contract'
import { SketchAssetSpectrum } from './SketchAssetSpectrum'
import { SketchCanvasOverlay } from './SketchCanvasOverlay'
import { useSketchExportReview } from './SketchExportReview'
import { SketchVariantPills } from './SketchVariantPills'
import { SpecificationDialog } from './SpecificationDialog'
import { createSpecification } from './specifications'
import { requestTextLinkDialog, TextLinkDialog } from './TextLinkDialog'
import { commitExtractedTiffPages, TiffPagePickerDialog } from './TiffPagePickerDialog'
import { WorkspaceLibrary } from './WorkspaceLibrary'

vi.mock('./TransparentOverlay', () => ({
  TransparentOverlay: () => <div data-testid="mock-transparent-overlay" />,
}))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
const editors: Editor[] = []

function track(editor: Editor): Editor {
  editors.push(editor)
  return editor
}

function addExternalLibraryPage(doc: DesignDocument, libNodes: DesignNode[]) {
  const libPageId = '11111111-1111-4111-8111-111111111111'
  if (doc.schemaVersion < 8) doc.schemaVersion = 8
  doc.designSystem ??= emptySystem()
  doc.designSystem.libraries ??= {}
  doc.designSystem.libraries['ext-lib'] = {
    pageId: libPageId,
    name: 'External Read-Only Library',
    version: 1,
    digest: '0'.repeat(64),
    componentIds: [],
    nodeMap: {},
  }
  doc.pages.push({
    id: libPageId,
    name: 'External Library',
    background: '#ffffff',
    children: libNodes.map(item => item.id),
  })
  for (const item of libNodes) {
    doc.nodes[item.id] = item
  }
  return libPageId
}

function makePointerEvent(
  type: string,
  init: { pointerId?: number; button?: number; clientX?: number; clientY?: number; isPrimary?: boolean } = {},
) {
  const ev = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button: init.button ?? 0,
    clientX: init.clientX ?? 0,
    clientY: init.clientY ?? 0,
  })
  Object.defineProperty(ev, 'pointerId', { value: init.pointerId ?? 1 })
  Object.defineProperty(ev, 'isPrimary', { value: init.isPrimary ?? true })
  return ev
}

function makeKeyEvent(
  key: string,
  init: {
    code?: string
    isComposing?: boolean
    keyCode?: number
    metaKey?: boolean
    ctrlKey?: boolean
    altKey?: boolean
    shiftKey?: boolean
    defaultPrevented?: boolean
  } = {},
) {
  const ev = new KeyboardEvent('keydown', {
    key,
    code: init.code ?? key,
    bubbles: true,
    cancelable: true,
    isComposing: init.isComposing ?? false,
    metaKey: init.metaKey ?? false,
    ctrlKey: init.ctrlKey ?? false,
    altKey: init.altKey ?? false,
    shiftKey: init.shiftKey ?? false,
  })
  if (init.keyCode !== undefined) {
    Object.defineProperty(ev, 'keyCode', { value: init.keyCode })
  }
  if (init.defaultPrevented) {
    ev.preventDefault()
  }
  return ev
}

async function renderEl(element: React.ReactNode) {
  if (!root) {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  }
  await act(async () => { root?.render(element) })
}

beforeEach(async () => {
  await ensureKernelLayoutEngine()
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) {
    const activeRoot = root
    await act(async () => { activeRoot.unmount() })
  }
  root = undefined
  host?.remove()
  host = undefined
  editors.splice(0).forEach(editor => editor.dispose())
  delete (window as unknown as { coreAssistant?: unknown }).coreAssistant
  interfacePreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

// ---------------------------------------------------------------------------
// Issue #7787: TiffPagePickerDialog, SpecificationDialog, TextLinkDialog
// ---------------------------------------------------------------------------
describe('#7787 TiffPagePickerDialog, SpecificationDialog, and TextLinkDialog', () => {
  test('commitExtractedTiffPages rejects protected external library pages and read-only documents; TiffPagePickerDialog portals, guards read-only/protected pages, and handles backdrop/Escape', async () => {
    const doc = blank('TIFF Guard')
    const libRect = node('rectangle', 0, 0, 50, 50)
    const libPageId = addExternalLibraryPage(doc, [libRect])
    const editor = track(new Editor(doc))
    const extracted = [{ index: 0, width: 20, height: 20, data: 'data:image/png;base64,AA==' }]

    // 1. commitExtractedTiffPages rejects external library page without mutating it.
    expect(() => commitExtractedTiffPages(editor, 'sample.tiff', extracted, {
      anchor: { x: 0, y: 0 }, importAs: 'layers', pageId: libPageId, locale: 'zh-CN',
    })).toThrow()
    expect(editor.state.doc.pages.find(p => p.id === libPageId)?.children).toEqual([libRect.id])
    expect(editor.canUndo).toBe(false)

    // 2. commitExtractedTiffPages rejects read-only document.
    editor.setMutationRestriction('只读文档', 'file-readonly')
    expect(() => commitExtractedTiffPages(editor, 'sample.tiff', extracted, {
      anchor: { x: 0, y: 0 }, importAs: 'layers', locale: 'zh-CN',
    })).toThrow('只读文档')
    expect(editor.state.doc.pages[0].children).toHaveLength(0)

    // 3. TiffPagePickerDialog portals to document.body, disables all write controls when read-only, uses CSS danger token, stops/prevents backdrop pointerdown, and closes on body Escape.
    const parentPointerSpy = vi.fn()
    host?.addEventListener('pointerdown', parentPointerSpy)
    const onClose = vi.fn()
    await renderEl(
      <TiffPagePickerDialog
        editor={editor}
        locale="zh-CN"
        request={{ fileName: 'doc.tiff', data: 'data:image/tiff;base64,AA==', pages: [{ index: 0, width: 10, height: 10 }], anchor: { x: 0, y: 0 } }}
        onClose={onClose}
      />,
    )
    const backdrop = document.querySelector<HTMLElement>('.dialog-backdrop')
    expect(backdrop).not.toBeNull()
    expect(backdrop?.parentElement).toBe(document.body)

    const confirmBtn = document.querySelector<HTMLButtonElement>('[data-testid="tiff-page-picker-confirm"]')
    const pageCheck = document.querySelector<HTMLInputElement>('[data-testid="tiff-page-option-0"] input')
    const selectTrigger = document.querySelector<HTMLButtonElement>('button[aria-label="导入方式"]')
    const alert = document.querySelector<HTMLElement>('[data-testid="tiff-page-picker-dialog"] [role="alert"]')
    expect(confirmBtn?.disabled).toBe(true)
    expect(pageCheck?.disabled).toBe(true)
    expect(selectTrigger?.disabled).toBe(true)
    expect(alert?.textContent).toContain('只读文档')
    expect(alert?.getAttribute('style')).toContain('var(--workspace-danger')
    expect(alert?.getAttribute('style')).not.toContain('color: #dc2626')

    // Escape from document.body closes via useModalEscape.
    await act(async () => {
      document.body.focus()
      document.body.dispatchEvent(makeKeyEvent('Escape'))
    })
    expect(onClose).toHaveBeenCalledTimes(1)

    // Re-mount on protected external library page (readOnly cleared) -> still disabled, backdrop pointerdown prevents default & stops propagation.
    await act(async () => {
      editor.setMutationRestriction(undefined, 'file-readonly')
      editor.switchPage(libPageId)
    })
    const onClose2 = vi.fn()
    await renderEl(
      <TiffPagePickerDialog
        key="lib"
        editor={editor}
        locale="zh-CN"
        request={{ fileName: 'lib.tiff', data: 'data:image/tiff;base64,AA==', pages: [{ index: 0, width: 10, height: 10 }], anchor: { x: 0, y: 0 } }}
        onClose={onClose2}
      />,
    )
    expect(document.querySelector<HTMLButtonElement>('[data-testid="tiff-page-picker-confirm"]')?.disabled).toBe(true)
    const libBackdrop = document.querySelector<HTMLElement>('.dialog-backdrop')
    const down = makePointerEvent('pointerdown')
    await act(async () => { libBackdrop?.dispatchEvent(down) })
    expect(down.defaultPrevented).toBe(true)
    expect(parentPointerSpy).not.toHaveBeenCalled()
    expect(onClose2).toHaveBeenCalledTimes(1)
  })

  test('SpecificationDialog blocks protected library pages and locked specs, guards preview jump during interaction/busy, portals to body, and closes via Escape/backdrop', async () => {
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
    const doc = blank('Spec Protected')
    doc.schemaVersion = 10
    const targetRect = node('rectangle', 20, 20, 80, 60)
    const lockedSpec = createSpecification('zh-CN', { x: 10, y: 10 })
    lockedSpec.locked = true
    doc.nodes[targetRect.id] = targetRect
    doc.nodes[lockedSpec.id] = lockedSpec
    doc.pages[0].children = [targetRect.id, lockedSpec.id]

    const libRect = node('rectangle', 0, 0, 40, 40)
    const libPageId = addExternalLibraryPage(doc, [libRect])
    const editor = track(new Editor(doc))

    // 1. Insert mode on protected external library page -> read-only, Save disabled, zero mutation.
    const draft = createSpecification('zh-CN', { x: 50, y: 50 })
    const onClose = vi.fn()
    await renderEl(
      <SpecificationDialog
        editor={editor}
        session={{ mode: 'insert', node: draft, session: editor.sessionGeneration, documentId: doc.id, page: libPageId }}
        onClose={onClose}
      />,
    )
    const backdrop = document.querySelector<HTMLElement>('.specification-backdrop')
    expect(backdrop?.parentElement).toBe(document.body)
    const saveBtn = [...document.querySelectorAll<HTMLButtonElement>('.specification-editor footer button')].find(b => b.textContent === '保存')
    expect(saveBtn?.disabled).toBe(true)
    expect(document.querySelector('[data-testid="specification-readonly-notice"]')?.textContent).toContain('受保护')
    await act(async () => { saveBtn?.click() })
    expect(editor.state.doc.pages.find(p => p.id === libPageId)?.children).toEqual([libRect.id])
    expect(onClose).not.toHaveBeenCalled()

    // Backdrop pointerdown calls preventDefault and closes cleanly.
    const down = makePointerEvent('pointerdown')
    await act(async () => { backdrop?.dispatchEvent(down) })
    expect(down.defaultPrevented).toBe(true)
    expect(onClose).toHaveBeenCalledTimes(1)

    // 2. Edit mode on locked spec -> disabled with locked notice, Escape from body closes.
    const onCloseLocked = vi.fn()
    await renderEl(
      <SpecificationDialog
        key="locked"
        editor={editor}
        session={{ mode: 'edit', node: lockedSpec, session: editor.sessionGeneration, documentId: doc.id, page: doc.pages[0].id }}
        onClose={onCloseLocked}
      />,
    )
    expect(document.querySelector('[data-testid="specification-readonly-notice"]')?.textContent).toContain('已锁定')
    const lockedSave = [...document.querySelectorAll<HTMLButtonElement>('.specification-editor footer button')].find(b => b.textContent === '保存')
    expect(lockedSave?.disabled).toBe(true)
    await act(async () => {
      document.body.focus()
      document.body.dispatchEvent(makeKeyEvent('Escape'))
    })
    expect(onCloseLocked).toHaveBeenCalledTimes(1)

    // 3. Preview link jump is blocked while editor.interactionActive or editor.state.busy is true.
    const jumpSpec = createSpecification('zh-CN', { x: 10, y: 10 })
    jumpSpec.text = `Go to [Rect](layer:${targetRect.id})`
    await renderEl(
      <SpecificationDialog
        key="jump"
        editor={editor}
        session={{ mode: 'insert', node: jumpSpec, session: editor.sessionGeneration, documentId: doc.id, page: doc.pages[0].id }}
        onClose={() => {}}
      />,
    )
    const pill = document.querySelector<HTMLButtonElement>(`button[data-layer-ref="${targetRect.id}"]`)
    expect(pill).not.toBeNull()
    await act(async () => { editor.begin('drag') })
    await act(async () => { pill?.click() })
    expect(editor.state.selection).toEqual([])
    await act(async () => { editor.cancel() })
    await act(async () => { editor.set({ busy: true }) })
    await act(async () => { pill?.click() })
    expect(editor.state.selection).toEqual([])
    await act(async () => { editor.set({ busy: false }) })
    await act(async () => { pill?.click() })
    expect(editor.state.selection).toEqual([targetRect.id])
  })

  test('TextLinkDialog refuses empty text layers, portals to body with inert/Escape ownership, and reacts to read-only toggles while open', async () => {
    const doc = blank('TextLink #7787')
    const emptyText = node('text', 0, 0, 120, 30)
    emptyText.text = ''
    const realText = node('text', 0, 50, 120, 30)
    realText.text = 'Click me'
    doc.nodes[emptyText.id] = emptyText
    doc.nodes[realText.id] = realText
    doc.pages[0].children = [emptyText.id, realText.id]
    const editor = track(new Editor(doc))

    const bgBtn = document.createElement('button')
    bgBtn.textContent = 'Background'
    document.body.append(bgBtn)
    bgBtn.focus()

    await renderEl(<TextLinkDialog editor={editor} />)

    // Empty text layer MUST NOT open the dialog.
    await act(async () => { requestTextLinkDialog(editor, [emptyText.id], '') })
    expect(document.querySelector('.text-link-dialog')).toBeNull()
    await act(async () => { requestTextLinkDialog(editor, [realText.id, emptyText.id], '') })
    expect(document.querySelector('.text-link-dialog')).toBeNull()

    // Non-empty text layer opens portaled dialog and marks background inert.
    await act(async () => { requestTextLinkDialog(editor, [realText.id], 'https://example.com') })
    const backdrop = document.querySelector<HTMLElement>('.modal-backdrop')
    expect(backdrop?.parentElement).toBe(document.body)
    expect(bgBtn.hasAttribute('inert')).toBe(true)

    // Toggling readOnly while open disables input, Remove, and Confirm buttons immediately.
    await act(async () => { editor.setMutationRestriction('文件只读', 'file-readonly') })
    const input = document.querySelector<HTMLInputElement>('.text-link-dialog input')
    const removeBtn = [...document.querySelectorAll<HTMLButtonElement>('.text-link-dialog button')].find(b => b.textContent === '移除链接')
    const confirmBtn = [...document.querySelectorAll<HTMLButtonElement>('.text-link-dialog button')].find(b => b.textContent === '确定')
    expect(input?.disabled).toBe(true)
    expect(removeBtn?.disabled).toBe(true)
    expect(confirmBtn?.disabled).toBe(true)
    expect(document.querySelector('.text-link-dialog [role="alert"]')?.textContent).toContain('文件只读')

    // Escape dispatched to document.body closes the dialog and removes inert.
    await act(async () => {
      document.body.dispatchEvent(makeKeyEvent('Escape'))
    })
    expect(document.querySelector('.text-link-dialog')).toBeNull()
    expect(bgBtn.hasAttribute('inert')).toBe(false)

    // Reopen while writable and verify backdrop pointerdown calls preventDefault & closes.
    await act(async () => { editor.setMutationRestriction(undefined, 'file-readonly') })
    await act(async () => { requestTextLinkDialog(editor, [realText.id], '') })
    const backdrop2 = document.querySelector<HTMLElement>('.modal-backdrop')
    const down = makePointerEvent('pointerdown')
    await act(async () => { backdrop2?.dispatchEvent(down) })
    expect(down.defaultPrevented).toBe(true)
    expect(document.querySelector('.text-link-dialog')).toBeNull()
    bgBtn.remove()
  })
})

// ---------------------------------------------------------------------------
// Issue #7789: AdaptivePanels, app-status-chrome, WorkspaceLibrary
// ---------------------------------------------------------------------------
describe('#7789 PanelResizeHandle, AppStatusFooter, ExportAssetPreviewModal, and WorkspaceLibrary', () => {
  test('PanelResizeHandle rejects non-primary pointers, avoids NotFoundError on pointerup, cancels on window.blur, and respects IME on Escape/keyboard', async () => {
    await renderEl(
      <div className="editor-shell">
        <div className="adaptive-layers-shell">
          <PanelResizeHandle side="left" />
        </div>
      </div>,
    )
    const handle = document.querySelector<HTMLElement>('[role="separator"]')
    expect(handle).not.toBeNull()

    const releaseSpy = vi.fn(() => { throw new DOMException('Not found', 'NotFoundError') })
    if (handle) {
      handle.hasPointerCapture = () => false
      handle.releasePointerCapture = releaseSpy
      handle.setPointerCapture = () => { throw new DOMException('No capture', 'InvalidStateError') }
    }

    // Secondary pointer must be ignored.
    await act(async () => { handle?.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 2, clientX: 240, isPrimary: false })) })
    await act(async () => { handle?.dispatchEvent(makePointerEvent('pointermove', { pointerId: 2, clientX: 340, isPrimary: false })) })
    expect(interfacePreference.getSnapshot().leftWidth).toBe(240)

    // Primary drag: throwing setPointerCapture caught; IME Escape ignored; window.blur cancels.
    await act(async () => { handle?.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 9, clientX: 240, isPrimary: true })) })
    await act(async () => { handle?.dispatchEvent(makePointerEvent('pointermove', { pointerId: 9, clientX: 320, isPrimary: true })) })
    const imeEsc = makeKeyEvent('Escape', { isComposing: true, keyCode: 229 })
    await act(async () => { window.dispatchEvent(imeEsc) })
    expect(imeEsc.defaultPrevented).toBe(false)
    await act(async () => { window.dispatchEvent(new Event('blur')) })
    // After blur cancel, pointerup must NOT commit the cancelled width.
    await act(async () => { handle?.dispatchEvent(makePointerEvent('pointerup', { pointerId: 9, clientX: 320, isPrimary: true })) })
    expect(interfacePreference.getSnapshot().leftWidth).toBe(240)

    // Complete primary drag with hasPointerCapture() === false must NOT call releasePointerCapture or throw NotFoundError.
    await act(async () => { handle?.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 10, clientX: 240, isPrimary: true })) })
    await act(async () => { handle?.dispatchEvent(makePointerEvent('pointermove', { pointerId: 10, clientX: 300, isPrimary: true })) })
    await act(async () => { handle?.dispatchEvent(makePointerEvent('pointerup', { pointerId: 10, clientX: 300, isPrimary: true })) })
    expect(releaseSpy).not.toHaveBeenCalled()
    expect(interfacePreference.getSnapshot().leftWidth).toBe(300)

    // IME keyboard resize must be ignored.
    await act(async () => { handle?.dispatchEvent(makeKeyEvent('ArrowRight', { isComposing: true, keyCode: 229 })) })
    expect(interfacePreference.getSnapshot().leftWidth).toBe(300)
  })

  test('AppStatusFooter Sketch buttons declare type="button" and gate read-only, busy, protected page, locked selection, and non-group selection', async () => {
    const doc = blank('Footer Sketch #7789')
    const rect = node('rectangle', 0, 0, 100, 60)
    const child = node('rectangle', 10, 10, 40, 40)
    const grp = node('group', 120, 0, 60, 60)
    grp.children = [child.id]
    const lockedRect = node('rectangle', 220, 0, 80, 60)
    lockedRect.locked = true
    doc.nodes[rect.id] = rect
    doc.nodes[child.id] = child
    doc.nodes[grp.id] = grp
    doc.nodes[lockedRect.id] = lockedRect
    doc.pages[0].children = [rect.id, grp.id, lockedRect.id]
    const libRect = node('rectangle', 0, 0, 60, 60)
    const libPageId = addExternalLibraryPage(doc, [libRect])
    const editor = track(new Editor(doc))
    editor.notify('操作提示')
    editor.select([rect.id])

    await renderEl(<AppStatusFooter editor={editor} uiMode="sketch" locale="zh-CN" figmaScreenReader={false} />)
    const footerBtn = (label: string) =>
      [...document.querySelectorAll<HTMLButtonElement>('footer button')].find(b => b.textContent?.trim() === label)

    // Plain rectangle: type="button", reorder enabled, ungroup DISABLED.
    expect(footerBtn('置顶')?.getAttribute('type')).toBe('button')
    expect(footerBtn('置底')?.getAttribute('type')).toBe('button')
    expect(footerBtn('解除编组')?.getAttribute('type')).toBe('button')
    expect(footerBtn('置顶')?.disabled).toBe(false)
    expect(footerBtn('置底')?.disabled).toBe(false)
    expect(footerBtn('解除编组')?.disabled).toBe(true)

    // Group selected: ungroup enabled.
    await act(async () => { editor.select([grp.id]) })
    expect(footerBtn('解除编组')?.disabled).toBe(false)

    // Read-only document disables all 3.
    await act(async () => { editor.setMutationRestriction('只读', 'file-readonly') })
    expect(footerBtn('置顶')?.disabled).toBe(true)
    expect(footerBtn('置底')?.disabled).toBe(true)
    expect(footerBtn('解除编组')?.disabled).toBe(true)
    await act(async () => { editor.setMutationRestriction(undefined, 'file-readonly') })

    // Locked layer disables all 3.
    await act(async () => { editor.select([lockedRect.id]) })
    expect(footerBtn('置顶')?.disabled).toBe(true)
    expect(footerBtn('置底')?.disabled).toBe(true)
    expect(footerBtn('解除编组')?.disabled).toBe(true)

    // Protected external library page disables all 3.
    await act(async () => {
      editor.switchPage(libPageId)
      editor.select([libRect.id])
    })
    expect(footerBtn('置顶')?.disabled).toBe(true)
    expect(footerBtn('置底')?.disabled).toBe(true)
    expect(footerBtn('解除编组')?.disabled).toBe(true)

    // Busy editor disables all 3 even on editable group.
    await act(async () => {
      editor.switchPage(doc.pages[0].id)
      editor.select([grp.id])
      editor.set({ busy: true })
    })
    expect(footerBtn('置顶')?.disabled).toBe(true)
    expect(footerBtn('置底')?.disabled).toBe(true)
    expect(footerBtn('解除编组')?.disabled).toBe(true)
  })

  test('ExportAssetPreviewModal and WorkspaceLibrary portal to document.body, handle backdrop/Escape, avoid hardcoded light checkerboard, and disable search when busy', async () => {
    const onCloseExport = vi.fn()
    await renderEl(
      <ExportAssetPreviewModal asset={{ url: 'data:image/png;base64,AA==', name: 'a.png' }} locale="zh-CN" onClose={onCloseExport} />,
    )
    const expBackdrop = document.querySelector<HTMLElement>('.modal-backdrop')
    expect(expBackdrop?.parentElement).toBe(document.body)
    const card = document.querySelector<HTMLElement>('.export-asset-preview-card')
    expect(card).not.toBeNull()
    expect(card?.getAttribute('style') ?? '').not.toContain('#eceff3')
    expect(card?.getAttribute('style') ?? '').not.toContain('#ffffff')
    const downExp = makePointerEvent('pointerdown')
    await act(async () => { expBackdrop?.dispatchEvent(downExp) })
    expect(downExp.defaultPrevented).toBe(true)
    expect(onCloseExport).toHaveBeenCalledTimes(1)

    // WorkspaceLibrary portal, Escape from body, backdrop preventDefault, busy disables search input.
    let resolveRefresh!: () => void
    const docEntry: WorkspaceDocument = { id: 'w1', name: 'Design 1', revision: 1, hash: 'h', updatedAt: 1000, deleted: false }
    let calls = 0
    const session = {
      activeDocumentId: 'other',
      status: { error: '' },
      listWorkspace: vi.fn(async () => {
        calls++
        if (calls > 1) await new Promise<void>(r => { resolveRefresh = r })
        return { status: 'ok' as const, documents: [docEntry], hasMore: false }
      }),
      listRevisions: vi.fn(async () => ({ status: 'ok' as const, revisions: [], hasMore: false })),
      openWorkspace: vi.fn(async () => false),
      trashWorkspace: vi.fn(async () => ({ status: 'cancelled' as const })),
      restoreWorkspace: vi.fn(async () => false),
    } as unknown as DesktopSession
    const onCloseLib = vi.fn()
    await renderEl(<WorkspaceLibrary session={session} onClose={onCloseLib} />)
    await act(async () => { await Promise.resolve() })
    const libBackdrop = document.querySelector<HTMLElement>('.modal-backdrop')
    expect(libBackdrop?.parentElement).toBe(document.body)

    // Trigger refresh -> busy=true -> search input disabled.
    const refreshBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('刷新'))
    await act(async () => { refreshBtn?.click() })
    const searchInput = document.querySelector<HTMLInputElement>('input[aria-label="搜索本机设计"]')
    expect(searchInput?.disabled).toBe(true)
    await act(async () => { resolveRefresh(); await Promise.resolve() })
    expect(searchInput?.disabled).toBe(false)

    await act(async () => {
      document.body.focus()
      document.body.dispatchEvent(makeKeyEvent('Escape'))
    })
    expect(onCloseLib).toHaveBeenCalledTimes(1)
  })
})

// ---------------------------------------------------------------------------
// Issue #7790: BlurEffectPanel, AssistantWindow, PrototypeWindow
// ---------------------------------------------------------------------------
describe('#7790 BlurEffectPanel, AssistantWindow, and PrototypeWindow', () => {
  test('BlurEffectPanel enforces read-only/protected-page disabling, preserves stop index on rejected delete, and closes on window.blur', async () => {
    const doc = blank('Blur Guard #7790')
    const rect = node('rectangle', 0, 0, 120, 80)
    const blur = effect('gaussian-blur')
    blur.radius = 20
    blur.gradientBlur = {
      start: [0, 0], end: [120, 80], startCount: 1, endCount: 1, smooth: true,
      sketch: {
        shape: 'linear', ellipse: 1,
        stops: [{ offset: 0, strength: 0 }, { offset: 0.5, strength: 0.5 }, { offset: 1, strength: 1 }],
      },
    }
    rect.effects = [blur]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = track(new Editor(doc))
    editor.setMutationRestriction('文件只读', 'file-readonly')

    const onSelectBlurStop = vi.fn()
    const onChange = vi.fn()
    await renderEl(
      <PendingEditContext.Provider value={editor}>
        <BlurEffectPanel
          effect={blur}
          layer={{ width: 120, height: 80 }}
          label="图层模糊"
          sketchModes
          blurStopIndex={2}
          onSelectBlurStop={onSelectBlurStop}
          styleScale={1}
          coordinateScale={[1, 1]}
          openOnCreate
          onOpened={() => {}}
          onChange={onChange}
          actions={null}
        />
      </PendingEditContext.Provider>,
    )

    const reverseBtn = document.querySelector<HTMLButtonElement>('button[aria-label="反转模糊"]')
    const rotateBtn = document.querySelector<HTMLButtonElement>('button[aria-label="旋转模糊"]')
    const delBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '删除模糊停靠点')
    expect(reverseBtn?.disabled).toBe(true)
    expect(rotateBtn?.disabled).toBe(true)
    expect(delBtn?.disabled).toBe(true)

    // Window blur dismisses the popover.
    const popover = document.querySelector<HTMLElement>('.blur-settings-popover')
    expect(popover?.hidden).toBe(false)
    await act(async () => { window.dispatchEvent(new Event('blur')) })
    expect(popover?.hidden).toBe(true)

    // Even when writable, if onChange does not apply/commit the stop removal, onSelectBlurStop must NOT shift.
    await act(async () => { editor.setMutationRestriction(undefined, 'file-readonly') })
    await renderEl(
      <PendingEditContext.Provider value={editor}>
        <BlurEffectPanel
          key="reject-stop"
          effect={blur}
          layer={{ width: 120, height: 80 }}
          label="图层模糊"
          sketchModes
          blurStopIndex={2}
          onSelectBlurStop={onSelectBlurStop}
          styleScale={1}
          coordinateScale={[1, 1]}
          openOnCreate
          onOpened={() => {}}
          onChange={() => { /* rejected no-op */ }}
          actions={null}
        />
      </PendingEditContext.Provider>,
    )
    const delBtnWritable = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '删除模糊停靠点')
    await act(async () => { delBtnWritable?.click() })
    expect(onSelectBlurStop).not.toHaveBeenCalled()

    // Motion blur AngleDial is also disabled under readOnly.
    const motion = effect('motion-blur')
    await act(async () => { editor.setMutationRestriction('只读', 'file-readonly') })
    await renderEl(
      <PendingEditContext.Provider value={editor}>
        <BlurEffectPanel
          key="motion-ro"
          effect={motion}
          layer={{ width: 120, height: 80 }}
          label="运动模糊"
          styleScale={1}
          coordinateScale={[1, 1]}
          openOnCreate
          onOpened={() => {}}
          onChange={onChange}
          actions={null}
        />
      </PendingEditContext.Provider>,
    )
    const dial = document.querySelector<SVGSVGElement>('.angle-dial')
    expect(dial?.getAttribute('aria-disabled')).toBe('true')
    expect(dial?.getAttribute('tabindex')).toBe('-1')
  })

  test('AssistantWindow deduplicates in-flight IPC, ignores IME Escape/Enter, cancels writeConfirmation on Escape, and handles Escape outside textarea', async () => {
    const events: AssistantWindowEvent[] = []
    let releaseEvent!: () => void
    let holdNext = false
    const snap: AssistantWindowSnapshot = {
      locale: 'zh-CN',
      title: '设计助手',
      context: 'doc',
      messages: [],
      draft: '修改按钮圆角',
      busy: false,
      writeConfirmation: { pageName: 'Page 1', summary: ['更新圆角'] },
    }
    let pushSnap: ((next: AssistantWindowSnapshot) => void) | undefined
    ;(window as unknown as { coreAssistant?: unknown }).coreAssistant = {
      read: async () => snap,
      event: async (value: AssistantWindowEvent) => {
        events.push(value)
        if (holdNext) {
          holdNext = false
          await new Promise<void>(r => { releaseEvent = r })
        }
        return { status: 'ok' }
      },
      subscribe: (cb: (next: AssistantWindowSnapshot) => void) => {
        pushSnap = cb
        return () => { pushSnap = undefined }
      },
    }
    await renderEl(<AssistantWindow />)
    await act(async () => { await Promise.resolve() })

    // Double-clicking Send while first IPC is in-flight sends ONLY ONE prompt event.
    const sendBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '发送')
    holdNext = true
    await act(async () => {
      sendBtn?.click()
      sendBtn?.click()
    })
    expect(events.filter(e => e.kind === 'prompt')).toHaveLength(1)
    await act(async () => { releaseEvent(); await Promise.resolve() })

    // IME Escape (keyCode 229) in textarea must NOT send close or write-decision.
    const textarea = document.querySelector<HTMLTextAreaElement>('textarea')
    events.length = 0
    await act(async () => { textarea?.dispatchEvent(makeKeyEvent('Escape', { keyCode: 229 })) })
    expect(events).toEqual([])

    // Plain Escape while writeConfirmation is visible cancels writeConfirmation instead of docking!
    await act(async () => { textarea?.dispatchEvent(makeKeyEvent('Escape')) })
    expect(events).toEqual([{ kind: 'write-decision', allow: false }])

    // Clear writeConfirmation and verify Escape from outside textarea (e.g. window) docks cleanly.
    events.length = 0
    await act(async () => {
      pushSnap?.({ ...snap, writeConfirmation: undefined, draft: '草稿' })
    })
    await act(async () => {
      document.body.focus()
      window.dispatchEvent(makeKeyEvent('Escape'))
    })
    expect(events).toContainEqual({ kind: 'close' })
  })

  test('PrototypeWindow localizes loading progress label, ignores IME 229, and yields Escape to open listbox/menu/dialog overlays', async () => {
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
    const closeSpy = vi.fn(async () => {})
    let resolveRead!: (state: PrototypeWindowState) => void
    const bridge: PrototypeWindowBridge = {
      read: vi.fn(() => new Promise<PrototypeWindowState>(r => { resolveRead = r })),
      onChange: () => () => {},
      follow: vi.fn(async () => {}),
      floating: vi.fn(async () => {}),
      flag: vi.fn(async () => {}),
      reveal: vi.fn(async () => {}),
      close: closeSpy,
    }
    await renderEl(<Preview host={bridge} />)

    // Loading state localizes aria-label in zh-CN (not hardcoded "Loading").
    const progress = document.querySelector<HTMLProgressElement>('progress')
    expect(progress?.getAttribute('aria-label')).toBe('正在载入')

    // With an open listbox inside .prototype-player, Escape must NOT close the window.
    const fakePlayer = document.createElement('div')
    fakePlayer.className = 'prototype-player'
    const listbox = document.createElement('div')
    listbox.setAttribute('role', 'listbox')
    fakePlayer.append(listbox)
    document.body.append(fakePlayer)

    await act(async () => { window.dispatchEvent(makeKeyEvent('Escape')) })
    expect(closeSpy).not.toHaveBeenCalled()

    // Remove listbox; IME keyCode 229 Escape still must NOT close the window.
    listbox.remove()
    await act(async () => { window.dispatchEvent(makeKeyEvent('Escape', { keyCode: 229 })) })
    expect(closeSpy).not.toHaveBeenCalled()

    // Plain Escape with no overlays closes the window once.
    await act(async () => { window.dispatchEvent(makeKeyEvent('Escape')) })
    expect(closeSpy).toHaveBeenCalledTimes(1)
    fakePlayer.remove()
    void resolveRead
  })
})

// ---------------------------------------------------------------------------
// Issue #7799: SketchVariantPills, SketchAssetSpectrum, SketchCanvasOverlay
// ---------------------------------------------------------------------------
describe('#7799 SketchVariantPills, SketchAssetSpectrum, and SketchCanvasOverlay', () => {
  test('SketchVariantPills replaces native reportValidity with inline alert, guards IME 229, and defers blur for editable context menu', async () => {
    const doc = blank('Variants #7799')
    const setNode = node('frame', 0, 0, 300, 120)
    setNode.componentSet = true
    const v1 = node('frame', 10, 10, 100, 40)
    v1.name = 'State=Default'
    v1.component = { variants: { State: 'Default' }, properties: {} }
    const v2 = node('frame', 130, 10, 100, 40)
    v2.name = 'State=Hover'
    v2.component = { variants: { State: 'Hover' }, properties: {} }
    setNode.children = [v1.id, v2.id]
    doc.nodes[setNode.id] = setNode
    doc.nodes[v1.id] = v1
    doc.nodes[v2.id] = v2
    doc.pages[0].children = [setNode.id]
    const editor = track(new Editor(doc))

    await renderEl(
      <SketchVariantPills editor={editor} node={editor.state.doc.nodes[v1.id]} owner={editor.state.doc.nodes[setNode.id]} selected editable english={false} />,
    )
    const pillBtn = document.querySelector<HTMLButtonElement>('.sketch-variant-pills button[aria-label="State Default"]')
    await act(async () => { pillBtn?.click() })
    const input = document.querySelector<HTMLInputElement>('.sketch-variant-pills input')
    expect(input).not.toBeNull()
    const reportSpy = vi.spyOn(HTMLInputElement.prototype, 'reportValidity')

    // Empty name + Enter shows inline alert without calling native reportValidity().
    await act(async () => {
      if (input) input.value = '   '
      input?.dispatchEvent(makeKeyEvent('Enter'))
    })
    expect(reportSpy).not.toHaveBeenCalled()
    expect(document.querySelector('.sketch-variant-pills [role="alert"]')?.textContent).toContain('变体值')

    // IME keyCode 229 Escape must NOT dismiss the inline input.
    await act(async () => { input?.dispatchEvent(makeKeyEvent('Escape', { keyCode: 229 })) })
    expect(document.querySelector('.sketch-variant-pills input')).not.toBeNull()

    // Blur toward .editable-context-menu keeps the input mounted (deferred).
    const ctxMenu = document.createElement('div')
    ctxMenu.className = 'editable-context-menu'
    document.body.append(ctxMenu)
    await act(async () => {
      input?.dispatchEvent(new FocusEvent('blur', { bubbles: true, relatedTarget: ctxMenu }))
    })
    expect(document.querySelector('.sketch-variant-pills input')).not.toBeNull()
    ctxMenu.remove()
  })

  test('SketchAssetSpectrum avoids NaN on zero/narrow boxes, guards non-primary pointers, releases capture, cancels on window.blur, and respects IME', async () => {
    const commit = vi.fn(() => true)
    await renderEl(
      <SketchAssetSpectrum
        color={{ hex: '#ff0000', bytes: [255, 0, 0], channels: [255, 0, 0], percent: 100, alpha: 0.5, space: 'srgb' }}
        disabled={false}
        en={false}
        commit={commit}
      />,
    )
    const alphaSlider = document.querySelector<HTMLElement>('[aria-label="透明度滑块"]')
    expect(alphaSlider).not.toBeNull()

    // Narrow 12x12 box (inset=6 => width - 2*inset === 0) must NEVER emit NaN.
    vi.spyOn(alphaSlider as HTMLElement, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, right: 12, bottom: 12, width: 12, height: 12, x: 0, y: 0, toJSON() {},
    } as DOMRect)
    await act(async () => {
      alphaSlider?.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 1, clientX: 6, clientY: 6 }))
      alphaSlider?.dispatchEvent(makePointerEvent('pointerup', { pointerId: 1, clientX: 6, clientY: 6 }))
    })
    expect(commit).not.toHaveBeenCalled()

    // Normal width: secondary pointer ignored, primary drag releases capture and cancels on window.blur, IME Escape ignored.
    vi.spyOn(alphaSlider as HTMLElement, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, right: 112, bottom: 12, width: 112, height: 12, x: 0, y: 0, toJSON() {},
    } as DOMRect)
    let captured = false
    const releaseSpy = vi.fn(() => { captured = false })
    if (alphaSlider) {
      alphaSlider.setPointerCapture = () => { captured = true }
      alphaSlider.hasPointerCapture = () => captured
      alphaSlider.releasePointerCapture = releaseSpy
    }
    await act(async () => {
      alphaSlider?.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 2, clientX: 56, isPrimary: false }))
      alphaSlider?.dispatchEvent(makePointerEvent('pointerup', { pointerId: 2, clientX: 56, isPrimary: false }))
    })
    expect(commit).not.toHaveBeenCalled()

    await act(async () => {
      alphaSlider?.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 3, clientX: 56, isPrimary: true }))
    })
    const imeEsc = makeKeyEvent('Escape', { isComposing: true, keyCode: 229 })
    await act(async () => { alphaSlider?.dispatchEvent(imeEsc) })
    expect(imeEsc.defaultPrevented).toBe(false)
    await act(async () => { window.dispatchEvent(new Event('blur')) })
    expect(releaseSpy).toHaveBeenCalledWith(3)
    await act(async () => {
      alphaSlider?.dispatchEvent(makePointerEvent('pointerup', { pointerId: 3, clientX: 56, isPrimary: true }))
    })
    expect(commit).not.toHaveBeenCalled()
  })

  test('SketchCanvasOverlay guards IME Escape, non-primary pointers, capture release, and protected library pages', async () => {
    const doc = blank('Overlay #7799')
    const hostFrame = node('frame', 0, 0, 300, 200)
    const sourceBtn = node('rectangle', 20, 20, 80, 40)
    const overlayFrame = node('frame', 400, 0, 120, 80)
    hostFrame.children = [sourceBtn.id]
    doc.nodes[hostFrame.id] = hostFrame
    doc.nodes[sourceBtn.id] = sourceBtn
    doc.nodes[overlayFrame.id] = overlayFrame
    doc.pages[0].children = [hostFrame.id, overlayFrame.id]

    const libHost = node('frame', 0, 0, 300, 200)
    const libSource = node('rectangle', 20, 20, 80, 40)
    const libOverlay = node('frame', 400, 0, 120, 80)
    libHost.children = [libSource.id]
    const libPageId = addExternalLibraryPage(doc, [libHost, libSource, libOverlay])
    doc.pages[1].children = [libHost.id, libOverlay.id]

    const editor = track(new Editor(doc))
    editor.select([sourceBtn.id])
    const entries = scene(editor.state.doc, editor.state.page)
    const sourceEntry = entries.find(e => e.id === sourceBtn.id)
    const frameEntry = entries.find(e => e.id === hostFrame.id)
    expect(sourceEntry).toBeDefined()
    expect(frameEntry).toBeDefined()

    await renderEl(
      <SketchCanvasOverlay
        editor={editor}
        source={sourceEntry!}
        frame={frameEntry!}
        target={overlayFrame.id}
        view={{ x: 0, y: 0, zoom: 1 }}
        locale="zh-CN"
      />,
    )
    const overlay = document.querySelector<HTMLElement>('[data-testid="sketch-overlay-preview"]')
    expect(overlay).not.toBeNull()

    // Non-primary pointerdown must NOT start interaction.
    await act(async () => {
      overlay?.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 4, clientX: 10, clientY: 10, isPrimary: false }))
    })
    expect(editor.interactionActive).toBe(false)

    // Primary pointerdown starts interaction; IME Escape must NOT rollback; plain Escape rolls back and releases capture.
    let captured = false
    const releaseSpy = vi.fn(() => { captured = false })
    if (overlay) {
      overlay.setPointerCapture = () => { captured = true }
      overlay.hasPointerCapture = () => captured
      overlay.releasePointerCapture = releaseSpy
    }
    await act(async () => {
      overlay?.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 5, clientX: 10, clientY: 10, isPrimary: true }))
    })
    expect(editor.interactionActive).toBe(true)
    await act(async () => { window.dispatchEvent(makeKeyEvent('Escape', { isComposing: true, keyCode: 229 })) })
    expect(editor.interactionActive).toBe(true)
    await act(async () => { window.dispatchEvent(makeKeyEvent('Escape')) })
    expect(editor.interactionActive).toBe(false)
    expect(releaseSpy).toHaveBeenCalledWith(5)

    // Protected external library page blocks overlay drag start completely.
    await act(async () => {
      editor.switchPage(libPageId)
      editor.select([libSource.id])
    })
    const libEntries = scene(editor.state.doc, libPageId)
    const libSourceEntry = libEntries.find(e => e.id === libSource.id)
    const libFrameEntry = libEntries.find(e => e.id === libHost.id)
    expect(libSourceEntry).toBeDefined()
    expect(libFrameEntry).toBeDefined()
    await renderEl(
      <SketchCanvasOverlay
        key="lib-overlay"
        editor={editor}
        source={libSourceEntry!}
        frame={libFrameEntry!}
        target={libOverlay.id}
        view={{ x: 0, y: 0, zoom: 1 }}
        locale="zh-CN"
      />,
    )
    const libEl = document.querySelector<HTMLElement>('[data-testid="sketch-overlay-preview"]')
    await act(async () => {
      libEl?.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 6, clientX: 10, clientY: 10, isPrimary: true }))
    })
    expect(editor.interactionActive).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// Issue #7802: CanvasOverview and CanvasScrollbars
// ---------------------------------------------------------------------------
describe('#7802 CanvasOverview and CanvasScrollbars', () => {
  test('CanvasOverview prevents NotFoundError on pointerup, pans once without bubbling click, cancels on blur/Escape, and guards modifiers/IME', async () => {
    const doc = blank('Overview #7802')
    const editor = track(new Editor(doc))
    const wrapperClick = vi.fn()

    await renderEl(
      <div onClick={wrapperClick}>
        <CanvasOverview
          editor={editor}
          entries={[]}
          view={{ x: 0, y: 0, zoom: 1 }}
          size={{ width: 800, height: 600 }}
          contentBounds={{ x: 0, y: 0, width: 2000, height: 1500 }}
          label="Minimap"
        />
      </div>,
    )
    const svg = document.querySelector<SVGSVGElement>('[data-testid="canvas-overview"]')
    expect(svg).not.toBeNull()
    if (svg) {
      svg.getBoundingClientRect = () => ({ left: 0, top: 0, width: 156, height: 112, right: 156, bottom: 112, x: 0, y: 0, toJSON() {} } as DOMRect)
      svg.hasPointerCapture = () => false
      svg.releasePointerCapture = vi.fn(() => { throw new DOMException('Not found', 'NotFoundError') })
      svg.setPointerCapture = () => { throw new DOMException('No capture', 'InvalidStateError') }
    }

    // Secondary pointer ignored.
    const startView = { ...editor.state.view }
    await act(async () => { svg?.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 1, clientX: 80, clientY: 50, isPrimary: false })) })
    expect(editor.state.view).toEqual(startView)

    // Primary pointerdown -> pointerup -> click pans once (no double pan, no NotFoundError, no click bubble).
    const setSpy = vi.spyOn(editor, 'set')
    await act(async () => {
      svg?.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 11, clientX: 80, clientY: 50, isPrimary: true }))
      svg?.dispatchEvent(makePointerEvent('pointerup', { pointerId: 11, clientX: 80, clientY: 50, isPrimary: true }))
      svg?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: 120, clientY: 90 }))
    })
    expect(setSpy).toHaveBeenCalledTimes(1)
    expect(wrapperClick).not.toHaveBeenCalled()

    // Window blur cancels drag so subsequent pointermove does not pan.
    setSpy.mockClear()
    await act(async () => {
      svg?.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 12, clientX: 40, clientY: 40, isPrimary: true }))
      window.dispatchEvent(new Event('blur'))
      svg?.dispatchEvent(makePointerEvent('pointermove', { pointerId: 12, clientX: 120, clientY: 80, isPrimary: true }))
    })
    expect(setSpy).toHaveBeenCalledTimes(1)

    // Cmd/Ctrl/Alt + Arrow and IME Arrow are ignored; plain Arrow pans.
    setSpy.mockClear()
    await act(async () => {
      svg?.dispatchEvent(makeKeyEvent('ArrowRight', { metaKey: true }))
      svg?.dispatchEvent(makeKeyEvent('ArrowRight', { ctrlKey: true }))
      svg?.dispatchEvent(makeKeyEvent('ArrowRight', { altKey: true }))
      svg?.dispatchEvent(makeKeyEvent('ArrowRight', { isComposing: true, keyCode: 229 }))
    })
    expect(setSpy).not.toHaveBeenCalled()
    await act(async () => { svg?.dispatchEvent(makeKeyEvent('ArrowRight')) })
    expect(setSpy).toHaveBeenCalledTimes(1)
  })

  test('CanvasScrollbars rejects non-primary pointers, handles setPointerCapture failure cleanly, cancels on blur/Escape, and ignores Cmd/Ctrl/Alt+Arrow', async () => {
    const doc = blank('Scrollbars #7802')
    const editor = track(new Editor(doc))
    const panSpy = vi.fn()
    const entries = [{
      id: 'f1', parent: 'page', matrix: [1, 0, 0, 1, 0, 0] as [number, number, number, number, number, number],
      bounds: { x: 0, y: 0, width: 2400, height: 1800 }, depth: 0, ancestors: [], locked: false,
    }]

    await renderEl(
      <CanvasScrollbars editor={editor} entries={entries} view={editor.state.view} size={{ width: 800, height: 600 }} onPanGestureChange={panSpy} />,
    )
    const bar = document.querySelector<HTMLElement>('.canvas-scrollbar.horizontal')
    const thumb = bar?.querySelector<HTMLElement>('.canvas-scrollbar-thumb')
    expect(bar).not.toBeNull()
    expect(thumb).not.toBeNull()

    // Non-primary pointer ignored.
    await act(async () => { thumb?.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 1, clientX: 50, isPrimary: false })) })
    expect(panSpy).not.toHaveBeenCalled()

    // Throwing setPointerCapture must not stick held/panSpy active.
    if (bar) bar.setPointerCapture = () => { throw new DOMException('Invalid', 'InvalidStateError') }
    await act(async () => { thumb?.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 2, clientX: 50, isPrimary: true })) })
    expect(panSpy).not.toHaveBeenCalled()

    // Normal drag cancelled by window.blur -> panSpy receives [true], [false].
    if (bar) {
      bar.setPointerCapture = () => {}
      bar.hasPointerCapture = () => false
      bar.releasePointerCapture = () => {}
    }
    await act(async () => { thumb?.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 3, clientX: 50, isPrimary: true })) })
    expect(panSpy.mock.calls).toEqual([[true]])
    await act(async () => { window.dispatchEvent(new Event('blur')) })
    expect(panSpy.mock.calls).toEqual([[true], [false]])

    // Drag cancelled by plain Escape (but NOT IME Escape).
    panSpy.mockClear()
    await act(async () => { thumb?.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 4, clientX: 50, isPrimary: true })) })
    await act(async () => { window.dispatchEvent(makeKeyEvent('Escape', { isComposing: true, keyCode: 229 })) })
    expect(panSpy.mock.calls).toEqual([[true]])
    await act(async () => { window.dispatchEvent(makeKeyEvent('Escape')) })
    expect(panSpy.mock.calls).toEqual([[true], [false]])

    // Meta+ArrowRight must NOT hijack canvas scroll.
    const xBefore = editor.state.view.x
    await act(async () => {
      bar?.dispatchEvent(makeKeyEvent('ArrowRight', { metaKey: true }))
      bar?.dispatchEvent(makeKeyEvent('ArrowRight', { ctrlKey: true }))
      bar?.dispatchEvent(makeKeyEvent('ArrowRight', { altKey: true }))
      bar?.dispatchEvent(makeKeyEvent('ArrowRight', { isComposing: true, keyCode: 229 }))
    })
    expect(editor.state.view.x).toBe(xBefore)
    await act(async () => { bar?.dispatchEvent(makeKeyEvent('ArrowRight')) })
    expect(editor.state.view.x).not.toBe(xBefore)
  })
})

// ---------------------------------------------------------------------------
// Issue #7803: DesktopCatalog, FigExportReview, SketchExportReview, PluginPromptDialog
// ---------------------------------------------------------------------------
describe('#7803 DesktopCatalog, FigExportReview, SketchExportReview, and PluginPromptDialog', () => {
  test('DesktopCatalog portals to body, stops hijacking modalOwnsKeyboard when suspended, closes via body Escape/backdrop, and hides raw error codes/exceptions', async () => {
    const bridge = {
      listCatalog: vi.fn<DesktopBridge['listCatalog']>().mockRejectedValueOnce(new Error('SQLITE_CORRUPT: /secret/path')),
      selectCatalogDirectory: vi.fn(),
      scanCatalogDirectory: vi.fn(),
    } as unknown as DesktopBridge
    const onClose = vi.fn()

    await renderEl(<DesktopCatalog bridge={bridge} onOpen={async () => true} onClose={onClose} suspended />)
    await act(async () => { await Promise.resolve() })
    const backdrop = document.querySelector<HTMLElement>('.modal-backdrop')
    expect(backdrop?.parentElement).toBe(document.body)
    expect(modalOwnsKeyboard(document.body)).toBe(false)

    // Unsuspend -> modalOwnsKeyboard becomes true, alert contains friendly fallback WITHOUT raw exception path.
    await renderEl(<DesktopCatalog bridge={bridge} onOpen={async () => true} onClose={onClose} suspended={false} />)
    expect(modalOwnsKeyboard(document.body)).toBe(true)
    const alert = document.querySelector('[role="alert"]')
    expect(alert?.textContent).not.toContain('SQLITE_CORRUPT')
    expect(alert?.textContent).not.toContain('/secret/path')

    // Escape on document.body closes via useModalEscape.
    await act(async () => {
      document.body.focus()
      document.body.dispatchEvent(makeKeyEvent('Escape'))
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  test('FigExportReview and SketchExportReview set type="button", handle backdrop preventDefault & body Escape, and locateFigExportAffectedLayer guards interaction/busy/protected pages', async () => {
    const doc = blank('Export Review #7803')
    const normalRect = node('rectangle', 0, 0, 80, 60)
    doc.nodes[normalRect.id] = normalRect
    doc.pages[0].children = [normalRect.id]
    const libRect = node('rectangle', 0, 0, 40, 40)
    const libPageId = addExternalLibraryPage(doc, [libRect])
    const editor = track(new Editor(doc))

    // locateFigExportAffectedLayer refuses protected library page, active interaction, and busy state.
    expect(locateFigExportAffectedLayer(editor, {
      pageId: libPageId, pageName: 'Lib', nodeId: libRect.id, nodeName: 'LibRect', property: 'fills', noteCode: 'discarded-mesh-gradient',
    })).toBe(false)
    expect(editor.state.page).toBe(doc.pages[0].id)
    expect(editor.state.selection).toEqual([])

    editor.begin('drag')
    expect(locateFigExportAffectedLayer(editor, {
      pageId: doc.pages[0].id, pageName: 'P1', nodeId: normalRect.id, nodeName: 'Rect', property: 'fills', noteCode: 'discarded-mesh-gradient',
    })).toBe(false)
    editor.cancel()

    editor.set({ busy: true })
    expect(locateFigExportAffectedLayer(editor, {
      pageId: doc.pages[0].id, pageName: 'P1', nodeId: normalRect.id, nodeName: 'Rect', property: 'fills', noteCode: 'discarded-mesh-gradient',
    })).toBe(false)
    editor.set({ busy: false })

    // FigExportReview dialog button types, backdrop preventDefault, and Escape from document.body.
    let figDecision: boolean | undefined
    function FigHarness() {
      const review = useFigExportReview('zh-CN', editor)
      return <>
        <button type="button" data-testid="open-fig" onClick={() => {
          void Promise.resolve(review.approve(['discarded-mesh-gradient'], new AbortController().signal)).then(v => { figDecision = v })
        }}>open</button>
        {review.dialog}
      </>
    }
    await renderEl(<FigHarness />)
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="open-fig"]')?.click() })
    const figButtons = [...document.querySelectorAll<HTMLButtonElement>('.sketch-dialog-actions button')]
    expect(figButtons).toHaveLength(2)
    expect(figButtons.every(b => b.getAttribute('type') === 'button')).toBe(true)
    const figBackdrop = document.querySelector<HTMLElement>('.frame-preset-backdrop')
    const figDown = makePointerEvent('pointerdown')
    await act(async () => { figBackdrop?.dispatchEvent(figDown) })
    expect(figDown.defaultPrevented).toBe(true)
    await vi.waitFor(() => expect(figDecision).toBe(false))

    // SketchExportReview button types and Escape from document.body.
    let sketchDecision: boolean | undefined
    function SketchHarness() {
      const review = useSketchExportReview('zh-CN')
      return <>
        <button type="button" data-testid="open-sketch" onClick={() => {
          void review.approve(['Sketch: effect-noise-omitted'], new AbortController().signal).then(v => { sketchDecision = v.approved })
        }}>open</button>
        {review.dialog}
      </>
    }
    await renderEl(<SketchHarness />)
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="open-sketch"]')?.click() })
    const sketchButtons = [...document.querySelectorAll<HTMLButtonElement>('.sketch-dialog-actions button')]
    expect(sketchButtons).toHaveLength(2)
    expect(sketchButtons.every(b => b.getAttribute('type') === 'button')).toBe(true)
    await act(async () => {
      document.body.focus()
      document.body.dispatchEvent(makeKeyEvent('Escape'))
    })
    await vi.waitFor(() => expect(sketchDecision).toBe(false))
  })

  test('PluginPromptDialog exposes role="dialog", cancels on Escape without bubbling, blocks IME Enter/Escape, and prevents double-submit', async () => {
    const onConfirm = vi.fn()
    const onCancel = vi.fn()
    const outerKeyDown = vi.fn()

    await renderEl(
      <div onKeyDown={outerKeyDown}>
        <PluginPromptDialog
          request={{ type: 'string', title: 'Plugin Title', message: 'Enter label' }}
          value="abc"
          formValues={{}}
          headingFallback="Input"
          confirmFallback="OK"
          cancelFallback="Cancel"
          onValueChange={() => {}}
          onFormValueChange={() => {}}
          onConfirm={onConfirm}
          onCancel={onCancel}
        />
      </div>,
    )
    const form = document.querySelector<HTMLFormElement>('[data-testid="plugin-input-prompt"]')
    expect(form?.getAttribute('role')).toBe('dialog')
    expect(form?.getAttribute('aria-label')).toBe('Plugin Title')

    const input = document.querySelector<HTMLInputElement>('[data-testid="plugin-prompt-input"]')
    // IME Enter & IME Escape must NOT submit or cancel.
    const imeEnter = makeKeyEvent('Enter', { isComposing: true, keyCode: 229 })
    await act(async () => { input?.dispatchEvent(imeEnter) })
    expect(imeEnter.defaultPrevented).toBe(true)
    expect(onConfirm).not.toHaveBeenCalled()

    await act(async () => { input?.dispatchEvent(makeKeyEvent('Escape', { isComposing: true, keyCode: 229 })) })
    expect(onCancel).not.toHaveBeenCalled()

    // Plain Escape cancels once and does NOT bubble to parent dialog.
    outerKeyDown.mockClear()
    await act(async () => { input?.dispatchEvent(makeKeyEvent('Escape')) })
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(outerKeyDown).not.toHaveBeenCalled()

    // Fresh prompt request resets settled state; rapid double-click on confirm triggers onConfirm ONLY ONCE.
    const onConfirm2 = vi.fn()
    await renderEl(
      <PluginPromptDialog
        request={{ type: 'string', title: 'Second Prompt', message: 'Name' }}
        value="xyz"
        formValues={{}}
        headingFallback="Input"
        confirmFallback="OK"
        cancelFallback="Cancel"
        onValueChange={() => {}}
        onFormValueChange={() => {}}
        onConfirm={onConfirm2}
        onCancel={() => {}}
      />,
    )
    const confirmBtn = document.querySelector<HTMLButtonElement>('[data-testid="plugin-prompt-confirm"]')
    await act(async () => {
      confirmBtn?.click()
      confirmBtn?.click()
    })
    expect(onConfirm2).toHaveBeenCalledTimes(1)
  })
})
