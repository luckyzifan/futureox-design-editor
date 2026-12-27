import { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { installDom } from './test-dom'
import { Editor } from './engine'
import { blank, effect, identity, node, paint, stroke, type DesignDocument } from './model'
import { interfacePreference } from './interface-preference'
import { WorkspaceTabs } from './WorkspaceTabs'
import { PrintDialog } from './PrintDialog'
import { clampFloatingMenuPosition, LocalHome } from './LocalHome'
import { CanvasContextMenu } from './CanvasContextMenu'
import { CanvasPrototypeInteractionPopover } from './CanvasPrototypeInteractionPopover'
import { ShapeBuilderCanvasOverlay } from './ShapeBuilderCanvasOverlay'
import { MeshGradientEditor } from './MeshGradientEditor'
import { createMeshPreset } from './mesh-gradient'
import { CanvasMaterialAndShapeHandlesSvg } from './CanvasMaterialAndShapeHandlesSvg'
import { CanvasVectorAndPenSvg } from './CanvasVectorAndPenSvg'
import { CanvasSceneAnnotationsSvg } from './CanvasSceneAnnotationsSvg'
import { CanvasLayoutHandles } from './CanvasLayoutHandles'
import { canvasText } from './canvas-interface-messages'
import { emptySystem } from './design-system'
import { beginGradientCanvasEdit, endGradientCanvasEdit, gradientCanvasEdit } from './gradient-canvas-edit'
import { CanvasSceneSnapshots } from './canvas-scene-snapshots'
import { vertexIndex } from './geometry'
import type { DesktopSession } from './desktop-session'
import type { HomeSource } from './local-home-source'
import type { ShapeBuilderTransport } from './shape-builder'

let dom: ReturnType<typeof installDom>
let root: Root
let host: HTMLDivElement
let editors: Editor[] = []

function makeEditor(doc = blank('Test')) {
  const ed = new Editor(doc)
  editors.push(ed)
  return ed
}

function makePointerEvent(
  type: string,
  init: MouseEventInit & { pointerId?: number; isPrimary?: boolean; pointerType?: string } = {},
) {
  const Ctor = (window as unknown as { PointerEvent?: typeof MouseEvent }).PointerEvent ?? window.MouseEvent
  const event = new Ctor(type, { bubbles: true, cancelable: true, ...init })
  if (!('isPrimary' in event) || (init.isPrimary !== undefined && (event as { isPrimary?: boolean }).isPrimary !== init.isPrimary)) {
    Object.defineProperty(event, 'isPrimary', { configurable: true, value: init.isPrimary ?? true })
  }
  if (!('pointerId' in event) || (init.pointerId !== undefined && (event as { pointerId?: number }).pointerId !== init.pointerId)) {
    Object.defineProperty(event, 'pointerId', { configurable: true, value: init.pointerId ?? 1 })
  }
  if (!('pointerType' in event) && init.pointerType !== undefined) {
    Object.defineProperty(event, 'pointerType', { configurable: true, value: init.pointerType })
  }
  return event
}

function makeKeyEvent(
  type: string,
  key: string,
  init: KeyboardEventInit & { keyCode?: number } = {},
) {
  const event = new window.KeyboardEvent(type, { key, bubbles: true, cancelable: true, ...init })
  if (init.keyCode !== undefined) {
    Object.defineProperty(event, 'keyCode', { configurable: true, value: init.keyCode })
  }
  if (init.isComposing !== undefined) {
    Object.defineProperty(event, 'isComposing', { configurable: true, value: init.isComposing })
  }
  return event
}

function setInputValue(input: HTMLInputElement, value: string) {
  return act(async () => {
    input.focus()
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, value)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
    input.dispatchEvent(new window.Event('change', { bubbles: true }))
  })
}

function makeSession(tabs: { id: string; name: string; persisted?: boolean; dirty?: boolean }[], overrides: Partial<DesktopSession> = {}): DesktopSession {
  const list = tabs.map(tab => ({ persisted: true, dirty: false, ...tab }))
  return {
    tabsSnapshot: () => list,
    subscribeTabs: () => () => {},
    requestWorkspaceTab: vi.fn(async () => true),
    closeWorkspaceTab: vi.fn(async () => true),
    duplicateDocument: vi.fn(async () => true),
    revert: vi.fn(async () => true),
    revealSource: vi.fn(async () => true),
    sourceNameFor: vi.fn((id: string) => id === list[0]?.id ? '/tmp/source.fd' : undefined),
    replace: vi.fn(async () => true),
    supportsWorkspace: true,
    ...overrides,
  } as unknown as DesktopSession
}

beforeEach(async () => {
  dom = installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'SVGElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLSelectElement', 'HTMLTextAreaElement', 'Node', 'Element', 'Event', 'CustomEvent', 'KeyboardEvent',
    'MouseEvent', 'FocusEvent', 'localStorage', 'FileReader', 'Document', 'getComputedStyle',
  ])
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  Object.defineProperty(dom.window.HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: () => {} })
  Object.defineProperty(dom.window.Element.prototype, 'setPointerCapture', { configurable: true, value: () => {} })
  Object.defineProperty(dom.window.Element.prototype, 'releasePointerCapture', { configurable: true, value: () => {} })
  Object.defineProperty(dom.window.Element.prototype, 'hasPointerCapture', { configurable: true, value: () => false })
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  endGradientCanvasEdit()
  editors = []
  host = document.createElement('div')
  host.id = 'root'
  document.body.append(host)
  root = (await import('react-dom/client')).createRoot(host)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  for (const ed of editors) ed.dispose()
  endGradientCanvasEdit()
  interfacePreference.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  dom.window.close()
})

describe('#7826 WorkspaceTabs, PrintDialog, and LocalHome regressions', () => {
  test('WorkspaceTabs blocks inline rename and revert-source under readOnly/busy/interactionActive, and guards Sketch compact switcher on IME 229 & window.blur', async () => {
    const doc = blank('Doc Alpha')
    const ed = makeEditor(doc)
    ed.setMutationRestriction('Read-only file', 'file-readonly')
    const revert = vi.fn(async () => true)
    const session = makeSession([{ id: doc.id, name: 'Doc Alpha' }, { id: 'doc-2', name: 'Doc Beta' }], { revert })

    await act(async () => {
      root.render(<WorkspaceTabs session={session} activeId={doc.id} editor={ed} />)
    })

    // Double-click on active tab in readOnly mode must not open inline rename.
    const tabBtn = document.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')!
    await act(async () => {
      tabBtn.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true, cancelable: true }))
    })
    expect(document.querySelector('.sketch-document-rename input')).toBeNull()

    // Right-click active tab: rename-tab and revert-source must be disabled in readOnly mode.
    const tabWrap = tabBtn.closest('.workspace-tab')!
    await act(async () => {
      tabWrap.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 20 }))
    })
    const renameItem = document.querySelector<HTMLButtonElement>('[data-menu-command="rename-tab"]')!
    const revertItem = document.querySelector<HTMLButtonElement>('[data-menu-command="revert-source"]')!
    expect(renameItem.disabled).toBe(true)
    expect(revertItem.disabled).toBe(true)
    await act(async () => { renameItem.click(); revertItem.click() })
    expect(document.querySelector('.sketch-document-rename input')).toBeNull()
    expect(revert).not.toHaveBeenCalled()

    // Clearing readOnly re-enables revert-source; opening menu during interactionActive disables it and blocks click.
    await act(async () => { ed.setMutationRestriction(undefined, 'file-readonly') })
    expect(document.querySelector<HTMLButtonElement>('[data-menu-command="revert-source"]')!.disabled).toBe(false)
    await act(async () => { ed.begin('canvas drag') })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-menu-command="revert-source"]')!.click()
    })
    expect(revert).not.toHaveBeenCalled()
    await act(async () => {
      tabWrap.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 20 }))
    })
    expect(document.querySelector<HTMLButtonElement>('[data-menu-command="revert-source"]')!.disabled).toBe(true)
    await act(async () => { ed.cancel() })

    // Sketch compact document switcher: IME keyCode=229 Escape must not close; window.blur must close.
    await act(async () => {
      interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
      root.render(<WorkspaceTabs session={session} activeId={doc.id} editor={ed} sidebar />)
    })
    const toggleBtn = document.querySelector<HTMLButtonElement>('.sketch-documents-header button[aria-expanded="true"]')!
    await act(async () => { toggleBtn.click() })
    const trigger = document.querySelector<HTMLButtonElement>('.sketch-document-compact-trigger')!
    await act(async () => { trigger.click() })
    expect(document.querySelector('.sketch-document-compact-menu')).not.toBeNull()

    await act(async () => {
      window.dispatchEvent(makeKeyEvent('keydown', 'Escape', { isComposing: true, keyCode: 229 }))
    })
    expect(document.querySelector('.sketch-document-compact-menu')).not.toBeNull()

    await act(async () => {
      window.dispatchEvent(new window.Event('blur'))
    })
    expect(document.querySelector('.sketch-document-compact-menu')).toBeNull()
  })

  test('PrintDialog preserves uncommitted custom numeric draft across unrelated option updates and ignores right-click on backdrop', async () => {
    const doc = blank('Print')
    const frame = node('frame', 0, 0, 200, 150)
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]
    const ed = makeEditor(doc)
    const onClose = vi.fn()

    await act(async () => {
      root.render(<PrintDialog editor={ed} initialMode="page-setup" onClose={onClose} />)
    })

    // Switch paper size to custom and type uncommitted width '333'
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="print-paper-size"]')?.click() })
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="print-paper-size-menu"] [data-value="custom"]')?.click() })
    const widthInput = document.querySelector<HTMLInputElement>('input[aria-label="自定义纸张宽度"]')!
    await setInputValue(widthInput, '333')
    expect(widthInput.value).toBe('333')

    // Switch orientation to landscape without blurring custom width first
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="print-orientation"]')?.click() })
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="print-orientation-menu"] [data-value="landscape"]')?.click() })
    expect(document.querySelector<HTMLInputElement>('input[aria-label="自定义纸张宽度"]')!.value).toBe('333')

    // Right-click & secondary pointer on modal backdrop must not close dialog
    const backdrop = document.querySelector<HTMLDivElement>('.modal-backdrop')!
    await act(async () => { backdrop.dispatchEvent(makePointerEvent('pointerdown', { button: 2, isPrimary: true })) })
    expect(onClose).not.toHaveBeenCalled()
    await act(async () => { backdrop.dispatchEvent(makePointerEvent('pointerdown', { button: 0, isPrimary: false })) })
    expect(onClose).not.toHaveBeenCalled()

    // Primary left-click on backdrop closes dialog (negative control)
    await act(async () => { backdrop.dispatchEvent(makePointerEvent('pointerdown', { button: 0, isPrimary: true })) })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  test('LocalHome clampFloatingMenuPosition guards NaN, entryMenu closes on window.blur, Escape cancels folderRenaming even while busy, and HomeTrashConfirm ignores right-click', async () => {
    const clamped = clampFloatingMenuPosition({
      anchorX: NaN,
      anchorY: NaN,
      menuWidth: 200,
      menuHeight: 180,
      viewportWidth: 1000,
      viewportHeight: 800,
    })
    expect(Number.isFinite(clamped.left)).toBe(true)
    expect(Number.isFinite(clamped.top)).toBe(true)
    expect(clamped).toEqual({ left: 8, top: 8 })

    const entries = [
      { id: 'd1', name: 'Design One', revision: 1, updatedAt: Date.now(), createdAt: Date.now(), deleted: false },
    ]
    const deletedEntries = [
      { id: 't1', name: 'Trashed One', revision: 1, updatedAt: Date.now(), createdAt: Date.now(), deleted: true },
    ]
    const source: HomeSource = {
      kind: 'desktop-workspace',
      list: async () => entries,
      listDeleted: async () => deletedEntries,
      open: async () => true,
      ops: {
        rename: async () => true,
        duplicate: async () => true,
        trash: async () => true,
        restore: async () => true,
        purge: async () => true,
        emptyTrash: async () => ({ purged: 1, reclaimedBytes: 0 }),
      },
    }

    const renderHome = (busy = false) => act(async () => {
      root.render(
        <LocalHome
          source={source}
          ready
          busy={busy}
          currentName="Current"
          onResume={() => {}}
          onNew={async () => true}
          onOpenFile={async () => true}
          onSettings={() => {}}
        />,
      )
    })

    await renderHome(false)

    // Open file card context menu -> window.blur must dismiss it
    const menuTrigger = document.querySelector<HTMLButtonElement>('.local-home-entry-menu')!
    await act(async () => { menuTrigger.click() })
    expect(document.querySelector('[role="menu"]')).not.toBeNull()
    await act(async () => { window.dispatchEvent(new window.Event('blur')) })
    expect(document.querySelector('[role="menu"]')).toBeNull()

    // Projects -> create folder, start renaming it, then set busy=true and press Escape on section
    const projectsTab = document.querySelector<HTMLButtonElement>('[data-home-section="projects"]')!
    await act(async () => { projectsTab.click() })
    const newFolderBtn = document.querySelector<HTMLButtonElement>('.local-home-folder-create button')!
    await act(async () => { newFolderBtn.click() })
    const newFolderInput = document.querySelector<HTMLInputElement>('.local-home-folder-create input')!
    await setInputValue(newFolderInput, 'Folder Alpha')
    await act(async () => { newFolderInput.dispatchEvent(makeKeyEvent('keydown', 'Enter')) })
    const renameFolderBtn = [...document.querySelectorAll<HTMLButtonElement>('.local-home-folder button')]
      .find(btn => btn.getAttribute('aria-label')?.includes('Folder Alpha') && btn.textContent?.includes('重命名'))!
    await act(async () => { renameFolderBtn.click() })
    expect(document.querySelector('.local-home-folder-rename')).not.toBeNull()

    await renderHome(true)
    const homeSection = document.querySelector<HTMLElement>('.local-home')!
    await act(async () => { homeSection.dispatchEvent(makeKeyEvent('keydown', 'Escape')) })
    expect(document.querySelector('.local-home-folder-rename')).toBeNull()

    // Trash -> Empty trash confirmation -> right-click backdrop must NOT dismiss; left-click DOES dismiss
    await renderHome(false)
    const trashTab = document.querySelector<HTMLButtonElement>('[data-home-section="trash"]')!
    await act(async () => { trashTab.click() })
    const emptyBtn = document.querySelector<HTMLButtonElement>('[data-testid="home-empty-trash"]')!
    await act(async () => { emptyBtn.click() })
    const confirmBackdrop = document.querySelector<HTMLDivElement>('[data-home-trash-confirm="true"]')!
    expect(confirmBackdrop).not.toBeNull()

    await act(async () => { confirmBackdrop.dispatchEvent(makePointerEvent('pointerdown', { button: 2, isPrimary: true })) })
    expect(document.querySelector('[data-home-trash-confirm="true"]')).not.toBeNull()

    await act(async () => { confirmBackdrop.dispatchEvent(makePointerEvent('pointerdown', { button: 0, isPrimary: true })) })
    expect(document.querySelector('[data-home-trash-confirm="true"]')).toBeNull()
  })
})

describe('#7827 CanvasContextMenu, PrototypeInteractionPopover, ShapeBuilderCanvasOverlay, and MeshGradientEditor regressions', () => {
  test('CanvasContextMenu disables vector edit items, Figma Move-to-page items, and Sketch Data items under readOnly', async () => {
    const doc = blank('Menu Doc')
    const page2 = { id: 'page-2', name: 'Page 2', children: [] as string[], background: '#eeeff3' }
    doc.pages.push(page2)
    const vec = node('vector', 0, 0, 100, 100)
    vec.network = {
      vertices: [{ id: 'v0', x: 0, y: 0 }, { id: 'v1', x: 100, y: 0 }, { id: 'v2', x: 100, y: 100 }],
      edges: [
        { id: 'e0', from: 'v0', to: 'v1' },
        { id: 'e1', from: 'v1', to: 'v2' },
      ],
      fillRule: 'nonzero',
    }
    doc.nodes[vec.id] = vec
    doc.pages[0].children = [vec.id]
    const ed = makeEditor(doc)
    ed.select([vec.id])
    ed.setMutationRestriction('Read-only', 'file-readonly')

    // 1. Vector context menu in readOnly mode: all mutating vector commands disabled
    await act(async () => {
      root.render(
        <CanvasContextMenu
          editor={ed}
          x={100}
          y={100}
          worldPoint={{ x: 10, y: 10 }}
          vectorTarget={{ nodeId: vec.id, vertexId: 'v0', edgeId: 'e0' }}
          onClose={() => {}}
        />,
      )
    })
    const vectorButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-vector-context-menu] [role^="menuitem"]')]
      .filter(btn => btn.dataset.menuCommand !== 'vector-edit-done')
    expect(vectorButtons.length).toBeGreaterThan(0)
    expect(vectorButtons.every(btn => btn.disabled)).toBe(true)

    // 2. Figma Move-to-page: trigger disabled in readOnly, and open submenu target Page 2 becomes disabled when readOnly toggles on
    await act(async () => { ed.setMutationRestriction(undefined, 'file-readonly') })
    await act(async () => {
      root.render(
        <CanvasContextMenu
          editor={ed}
          x={100}
          y={100}
          worldPoint={{ x: 10, y: 10 }}
          origin="canvas"
          onClose={() => {}}
        />,
      )
    })
    const pagePicker = document.querySelector<HTMLButtonElement>('[data-page-picker]')!
    expect(pagePicker.disabled).toBe(false)
    await act(async () => { pagePicker.click() })
    const page2Btn = [...document.querySelectorAll<HTMLButtonElement>('.canvas-context-submenu [role="menuitem"]')]
      .find(btn => btn.textContent === 'Page 2')!
    expect(page2Btn.disabled).toBe(false)

    await act(async () => { ed.setMutationRestriction('Read-only', 'file-readonly') })
    expect(document.querySelector<HTMLButtonElement>('[data-page-picker]')!.disabled).toBe(true)
    const page2BtnReadOnly = [...document.querySelectorAll<HTMLButtonElement>('.canvas-context-submenu [role="menuitem"]')]
      .find(btn => btn.textContent === 'Page 2')!
    expect(page2BtnReadOnly.disabled).toBe(true)

    // 3. Sketch Data submenu under readOnly (canvas selection): dataset buttons, refresh, detach all disabled
    await act(async () => {
      interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
      ed.select([vec.id])
      root.render(
        <CanvasContextMenu
          editor={ed}
          x={100}
          y={100}
          worldPoint={{ x: 10, y: 10 }}
          origin="canvas"
          onClose={() => {}}
        />,
      )
    })
    const dataBranch = document.querySelector<HTMLButtonElement>('[data-menu-group="data"]')!
    await act(async () => { dataBranch.click() })
    const dataBtns = [...document.querySelectorAll<HTMLButtonElement>('[data-menu-command^="sketch-data:"]')]
    expect(dataBtns.length).toBeGreaterThan(0)
    expect(dataBtns.every(btn => btn.disabled)).toBe(true)
    expect(document.querySelector<HTMLButtonElement>('[data-menu-command="sketch-refresh-data"]')!.disabled).toBe(true)
    expect(document.querySelector<HTMLButtonElement>('[data-menu-command="sketch-detach-data"]')!.disabled).toBe(true)
  })

  test('CanvasPrototypeInteractionPopover allows Backspace bubbling from container, closes on window.blur, clamps timing min=0, and hides protected external library nodes', async () => {
    const doc = blank('Proto Popover')
    doc.schemaVersion = 38
    const f1 = node('frame', 0, 0, 200, 200)
    f1.name = 'Home Frame'
    const f2 = node('frame', 300, 0, 200, 200)
    f2.name = 'Detail Frame'
    doc.nodes[f1.id] = f1
    doc.nodes[f2.id] = f2
    doc.pages[0].children = [f1.id, f2.id]

    const extPage = { id: 'ext-lib-page', name: 'External Kit', children: [] as string[], background: '#eeeff3' }
    const secretNode = node('rectangle', 0, 0, 50, 50)
    secretNode.name = 'Secret External Lib Node'
    doc.nodes[secretNode.id] = secretNode
    extPage.children = [secretNode.id]
    doc.pages.push(extPage)

    doc.designSystem = {
      ...emptySystem(),
      collections: { c1: { name: 'Motion', modes: ['Default'], defaultMode: 'Default' } },
      variables: {
        vTime: { name: 'Duration', collection: 'c1', kind: 'timing', values: { Default: 250 } },
      },
      libraries: {
        kit: { name: 'External Kit', version: 1, digest: 'abc', componentIds: [], nodeMap: {}, pageId: extPage.id },
      },
    }
    const interaction = {
      trigger: 'click' as const,
      actions: [
        { kind: 'navigate' as const, target: f2.id },
        { kind: 'set-variable' as const, target: 'vTime', value: 250 },
        { kind: 'set-visibility' as const, target: f2.id, value: 'toggle' as const },
        { kind: 'media' as const, target: f2.id, mediaAction: 'toggle' as const },
      ],
    }
    doc.prototype = { interactions: { [f1.id]: [interaction] }, startNode: f1.id, flows: [] }
    const ed = makeEditor(doc)
    const onClose = vi.fn()
    const parentKeyDown = vi.fn()

    await act(async () => {
      root.render(
        <div onKeyDown={parentKeyDown}>
          <CanvasPrototypeInteractionPopover
            editor={ed}
            link={{ id: 'l1', sourceId: f1.id, targetId: f2.id, from: { x: 100, y: 100 }, to: { x: 300, y: 100 }, c1: { x: 180, y: 100 }, c2: { x: 220, y: 100 }, offPage: false, label: '' }}
            interaction={interaction}
            action={interaction.actions[0]}
            sourceId={f1.id}
            eventIdx={0}
            actionIdx={0}
            document={doc}
            displayView={{ x: 0, y: 0, zoom: 1 }}
            size={{ width: 800, height: 600 }}
            uiMode="figma"
            rulers={false}
            locale="en"
            onClose={onClose}
          />
        </div>,
      )
    })

    // 1. Backspace on focused popover container must bubble to parent
    const popover = document.querySelector<HTMLDivElement>('[data-testid="prototype-interaction-popover"]')!
    popover.focus()
    await act(async () => { popover.dispatchEvent(makeKeyEvent('keydown', 'Backspace')) })
    expect(parentKeyDown).toHaveBeenCalledTimes(1)

    // Backspace inside an input must NOT bubble to parent
    const durationInput = document.querySelector<HTMLInputElement>('input[aria-label="Duration (ms)"]')!
    durationInput.focus()
    await act(async () => { durationInput.dispatchEvent(makeKeyEvent('keydown', 'Backspace')) })
    expect(parentKeyDown).toHaveBeenCalledTimes(1)

    // 2. timing variable input must have min="0"
    const actionTabs = [...document.querySelectorAll<HTMLButtonElement>('.prototype-action-list [role="tab"]')]
    await act(async () => { actionTabs[1].click() })
    const timingInput = document.querySelector<HTMLInputElement>('input[aria-label="Variable value"]')!
    expect(timingInput.min).toBe('0')

    // 3. set-visibility & media layer pickers must exclude Secret External Lib Node
    await act(async () => { actionTabs[2].click() })
    const visTrigger = document.querySelector<HTMLButtonElement>('button[aria-label="Visibility layer"]')!
    await act(async () => { visTrigger.click() })
    const visOptions = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"][aria-label="Visibility layer"] [role="option"]')]
      .map(el => el.textContent)
    expect(visOptions).toContain('Detail Frame')
    expect(visOptions).not.toContain('Secret External Lib Node')

    await act(async () => { actionTabs[3].click() })
    const mediaTrigger = document.querySelector<HTMLButtonElement>('button[aria-label="Media layer"]')!
    await act(async () => { mediaTrigger.click() })
    const mediaOptions = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"][aria-label="Media layer"] [role="option"]')]
      .map(el => el.textContent)
    expect(mediaOptions).toContain('Detail Frame')
    expect(mediaOptions).not.toContain('Secret External Lib Node')

    // 4. window.blur closes popover
    await act(async () => { window.dispatchEvent(new window.Event('blur')) })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  test('ShapeBuilderCanvasOverlay guards interactionActive/secondary pointer and commits document-level cleanups from applied.doc', async () => {
    const doc = blank('SB Test')
    doc.schemaVersion = 35
    const r1 = node('rectangle', 0, 0, 80, 80)
    const r2 = node('rectangle', 40, 0, 80, 80)
    const targetFrame = node('frame', 200, 0, 100, 100)
    doc.nodes[r1.id] = r1
    doc.nodes[r2.id] = r2
    doc.nodes[targetFrame.id] = targetFrame
    doc.pages[0].children = [r1.id, r2.id, targetFrame.id]
    // Attach a prototype interaction referencing r1 so commitShapeBuilderReplacements migrates it
    doc.prototype = {
      interactions: {
        [r1.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: targetFrame.id }] }],
      },
      startNode: targetFrame.id,
      flows: [],
    }
    const ed = makeEditor(doc)
    ed.select([r1.id, r2.id])
    ed.set({ tool: 'shape-builder' })

    const rectNetwork = (x: number, y: number, w: number, h: number) => ({
      vertices: [
        { id: 'v0', x, y },
        { id: 'v1', x: x + w, y },
        { id: 'v2', x: x + w, y: y + h },
        { id: 'v3', x, y: y + h },
      ],
      edges: [
        { id: 'e0', from: 'v0', to: 'v1' },
        { id: 'e1', from: 'v1', to: 'v2' },
        { id: 'e2', from: 'v2', to: 'v3' },
        { id: 'e3', from: 'v3', to: 'v0' },
      ],
      fillRule: 'nonzero' as const,
    })
    const transport: ShapeBuilderTransport = async (payload) => {
      const req = payload as { mode: string }
      const regions = [
        { id: 'reg-0', sources: [0, 1], styleSource: { node: 0, order: 0 }, network: rectNetwork(0, 0, 120, 80) },
      ]
      if (req.mode === 'partition') return { regions, networks: [] }
      return { regions, networks: [rectNetwork(0, 0, 120, 80)] }
    }

    await act(async () => {
      root.render(
        <ShapeBuilderCanvasOverlay
          editor={ed}
          view={{ x: 0, y: 0, zoom: 1 }}
          size={{ width: 500, height: 400 }}
          transport={transport}
        />,
      )
    })
    await act(async () => { await Promise.resolve() })

    const svg = document.querySelector<SVGSVGElement>('[data-testid="shape-builder-canvas-svg"]')!
    svg.getBoundingClientRect = () => ({ left: 0, top: 0, right: 500, bottom: 400, width: 500, height: 400, x: 0, y: 0, toJSON: () => ({}) })

    // 1. Escape during external interactionActive must NOT switch tool to select
    await act(async () => { ed.begin('external drag') })
    await act(async () => { window.dispatchEvent(makeKeyEvent('keydown', 'Escape')) })
    expect(ed.state.tool).toBe('shape-builder')
    await act(async () => { ed.cancel() })

    // 2. Secondary pointer (isPrimary: false) on SVG must NOT start sweep
    await act(async () => {
      svg.dispatchEvent(makePointerEvent('pointerdown', { button: 0, isPrimary: false, pointerId: 2, clientX: 50, clientY: 40 }))
    })
    expect(document.querySelector('[data-region-swept="true"]')).toBeNull()

    // 3. Primary sweep + pointerup commits applied.doc including document-level prototype migration (old r1 interaction removed/migrated)
    await act(async () => {
      svg.dispatchEvent(makePointerEvent('pointerdown', { button: 0, isPrimary: true, pointerId: 1, clientX: 50, clientY: 40 }))
    })
    await act(async () => {
      svg.dispatchEvent(makePointerEvent('pointerup', { button: 0, isPrimary: true, pointerId: 1, clientX: 60, clientY: 40 }))
    })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) })

    expect(ed.state.doc.nodes[r1.id]).toBeUndefined()
    expect(ed.state.doc.prototype?.interactions[r1.id]).toBeUndefined()
    const newId = ed.state.selection[0]
    expect(newId).toBeTruthy()
    expect(ed.state.doc.prototype?.interactions[newId]?.length).toBe(1)
  })

  test('MeshGradientEditor blocks ColorInput updates while editor.interactionActive is true', async () => {
    const doc = blank('Mesh')
    const rect = node('rectangle', 0, 0, 100, 100)
    const mesh = createMeshPreset('aurora')
    rect.fills = [{ ...paint('#ffffff'), kind: 'mesh', mesh }]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const ed = makeEditor(doc)
    ed.select([rect.id])
    const onChange = vi.fn()

    await act(async () => {
      root.render(
        <MeshGradientEditor
          mesh={mesh}
          onChange={onChange}
          editor={ed}
          nodeId={rect.id}
          channel="fill"
          paintId={rect.fills[0].id}
        />,
      )
    })

    // Open color popover or change color input while editor.begin('canvas drag') is active
    await act(async () => { ed.begin('canvas drag') })
    const colorInput = document.querySelector<HTMLInputElement>('[data-testid="mesh-active-vertex"] input[type="color"]')
    if (colorInput) {
      await setInputValue(colorInput, '#ff0000')
    } else {
      // Fallback: open swatch popover or type hex input inside mesh-active-vertex
      const hexInput = document.querySelector<HTMLInputElement>('[data-testid="mesh-active-vertex"] input[type="text"]')
      if (hexInput) {
        await setInputValue(hexInput, '#ff0000')
        await act(async () => { hexInput.blur() })
      }
    }
    expect(onChange).not.toHaveBeenCalled()
    await act(async () => { ed.cancel() })
  })
})

describe('#7828 CanvasMaterialAndShapeHandlesSvg, CanvasVectorAndPenSvg, CanvasSceneAnnotationsSvg, and CanvasLayoutHandles regressions', () => {
  test('CanvasMaterialAndShapeHandlesSvg guards addStop (readOnly/secondary/singular matrix), Sketch corner dblclick, and right-click stop selection', async () => {
    const doc = blank('Material Handles')
    const rect = node('rectangle', 0, 0, 100, 100)
    const gradPaint = {
      ...paint('#ff0000'),
      kind: 'linear' as const,
      angle: 0,
      stops: [
        { offset: 0, color: '#ff0000', opacity: 1 },
        { offset: 1, color: '#0000ff', opacity: 1 },
      ],
    }
    rect.fills = [gradPaint]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const ed = makeEditor(doc)
    ed.select([rect.id])
    beginGradientCanvasEdit(ed, rect.id, gradPaint.id)

    const singularMatrix = [0, 0, 0, 0, 10, 10] as const
    const renderHandles = (uiMode: 'figma' | 'sketch', matrix: readonly [number, number, number, number, number, number]) =>
      act(async () => {
        root.render(
          <svg>
            <CanvasMaterialAndShapeHandlesSvg
              showTransformHandles
              showLineEndpoints={false}
              canTransform
              state={ed.panelSnapshot()}
              chromeSelected={[{ id: rect.id, matrix: [...matrix] as [number, number, number, number, number, number] }]}
              selected={[{ id: rect.id, matrix: [...matrix] as [number, number, number, number, number, number] }]}
              chromeDocument={ed.state.doc}
              dragRef={{ current: null }}
              hover={rect.id}
              armedShapeId={undefined}
              zoom={1}
              selectionColor="#0d99ff"
              chromeCopy={canvasText.en}
              editor={ed}
              editingFade={false}
              blurEffectIndex={undefined}
              blurStopIndex={undefined}
              onSelectBlurStop={undefined}
              locale="en"
              uiMode={uiMode}
              gradientEdit={gradientCanvasEdit()}
              gradientKeyboardTarget={null}
              world={() => ({ x: 50, y: 50 })}
              onStartParameter={() => {}}
            />
          </svg>,
        )
      })

    // 1. Read-only + singular matrix + secondary pointer on gradient-stop-axis must not throw or add stop
    await act(async () => { ed.setMutationRestriction('Read-only', 'file-readonly') })
    await renderHandles('sketch', singularMatrix)
    const axis = document.querySelector<SVGLineElement>('[data-testid="gradient-stop-axis"]')!
    expect(() => {
      axis.dispatchEvent(makePointerEvent('pointerdown', { button: 0, isPrimary: false }))
    }).not.toThrow()
    expect(ed.state.doc.nodes[rect.id].fills[0].stops).toHaveLength(2)

    // 2. Writable + primary pointer + singular matrix must catch inverse() and not throw
    await act(async () => { ed.setMutationRestriction(undefined, 'file-readonly') })
    await renderHandles('sketch', singularMatrix)
    expect(() => {
      document.querySelector<SVGLineElement>('[data-testid="gradient-stop-axis"]')!
        .dispatchEvent(makePointerEvent('pointerdown', { button: 0, isPrimary: true }))
    }).not.toThrow()
    expect(ed.state.doc.nodes[rect.id].fills[0].stops).toHaveLength(2)

    // 3. Right-click (button: 2) on gradient-stop-1 must NOT change selectedStop
    await renderHandles('sketch', identity())
    const stop1 = document.querySelector<SVGCircleElement>('[data-testid="gradient-stop-1"]')!
    const beforeSelectedStop = gradientCanvasEdit()?.selectedStop
    await act(async () => { stop1.dispatchEvent(makePointerEvent('pointerdown', { button: 2, isPrimary: true })) })
    expect(gradientCanvasEdit()?.selectedStop).toBe(beforeSelectedStop)

    // 4. Sketch corner handle double-click blocked under readOnly & interactionActive
    await act(async () => { ed.setMutationRestriction('Read-only', 'file-readonly') })
    await renderHandles('sketch', identity())
    const corner0 = document.querySelector<SVGCircleElement>('[data-testid="corner-radius-0"]')!
    await act(async () => { corner0.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true, cancelable: true, button: 0 })) })
    expect(ed.state.doc.nodes[rect.id].radii).toEqual([0, 0, 0, 0])

    await act(async () => { ed.setMutationRestriction(undefined, 'file-readonly') })
    ed.begin('drag')
    await renderHandles('sketch', identity())
    await act(async () => {
      document.querySelector<SVGCircleElement>('[data-testid="corner-radius-0"]')!
        .dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true, cancelable: true, button: 0 }))
    })
    expect(ed.state.doc.nodes[rect.id].radii).toEqual([0, 0, 0, 0])
    ed.cancel()
  })

  test('CanvasVectorAndPenSvg blocks vector-anchor dblclick and vector-edge-hit edits under readOnly', async () => {
    const doc = blank('Vector Handles')
    const vec = node('vector', 0, 0, 100, 100)
    const vecNetwork = {
      vertices: [{ id: 'v0', x: 0, y: 0 }, { id: 'v1', x: 100, y: 0 }],
      edges: [{ id: 'e0', from: 'v0', to: 'v1' }],
      fillRule: 'nonzero' as const,
    }
    vec.network = vecNetwork
    doc.nodes[vec.id] = vec
    doc.pages[0].children = [vec.id]
    const ed = makeEditor(doc)
    ed.select([vec.id])
    ed.setMutationRestriction('Read-only', 'file-readonly')

    const onEditSketchAnchors = vi.fn()
    await act(async () => {
      root.render(
        <svg>
          <CanvasVectorAndPenSvg
            panMarker={undefined}
            displayView={{ x: 0, y: 0, zoom: 1 }}
            zoom={1}
            exactOverlayMatches
            ownedDrag={null}
            hidePanChrome={false}
            vectorNode={vec as typeof vec & { network: NonNullable<typeof vec.network> }}
            vectorVertices={vertexIndex(vecNetwork)}
            vectorDegrees={new Map([['v0', 1], ['v1', 1]])}
            displayedSnapshotPresent
            dragRef={{ current: null }}
            pencilActive={false}
            uiMode="sketch"
            spaceHeldRef={{ current: false }}
            editor={ed}
            state={ed.panelSnapshot()}
            hostRef={{ current: null }}
            measureAlt={false}
            selectionColor="#0d99ff"
            locale="en"
            onSetVectorAnchorHover={() => {}}
            onEditSketchAnchors={onEditSketchAnchors}
            onStartHandleOrVertex={() => {}}
            activeCropNode={null}
            cropFill={null}
            cropImageTransform={null}
            cropDraggingRef={{ current: false }}
            panActive={false}
            size={{ width: 600, height: 400 }}
            cropRect={null}
            marqueeChrome={null}
            rubber={null}
            creationGhost={null}
            guides={{}}
            pen={null}
            affordance={null}
            penLocalCursor={null}
            penShift={false}
            penMatrix={identity()}
            cursor={null}
            textPathNode={null}
            onStartTextPathHandleDrag={() => {}}
            hotspots={[]}
            links={[]}
            spaceHeld={false}
            figmaPrototype={false}
            sketchInteraction={false}
            selectedLinkId={null}
            hoveredLinkId={null}
            onSetSelectedLinkId={() => {}}
            onSetHoveredLinkId={() => {}}
            world={() => ({ x: 50, y: 0 })}
          />
        </svg>,
      )
    })

    const anchor = document.querySelector<SVGRectElement>('[data-testid="vector-anchor"][data-vertex-id="v0"]')!
    await act(async () => { anchor.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true, cancelable: true, button: 0 })) })
    expect(onEditSketchAnchors).not.toHaveBeenCalled()

    const edgeHit = document.querySelector<SVGPathElement>('[data-testid="vector-edge-hit"][data-edge-id="e0"]')!
    await act(async () => { edgeHit.dispatchEvent(makePointerEvent('pointerdown', { button: 0, isPrimary: true, altKey: true })) })
    expect(ed.state.doc.nodes[vec.id].network?.vertices).toHaveLength(2)
  })

  test('CanvasSceneAnnotationsSvg renders SketchVariantPills non-editable under readOnly and protected external library pages', async () => {
    const doc = blank('Variant Pills')
    doc.schemaVersion = 4
    const libPage = { id: 'lib-page', name: 'Design Kit', children: [] as string[], background: '#eeeff3' }
    const setNode = node('frame', 0, 0, 220, 120)
    setNode.name = 'Button'
    setNode.componentSet = true
    const variant = node('frame', 10, 10, 100, 40)
    variant.name = 'State=Default'
    variant.component = { description: '', variants: { State: 'Default' }, properties: {} }
    setNode.children = [variant.id]
    doc.nodes[setNode.id] = setNode
    doc.nodes[variant.id] = variant
    libPage.children = [setNode.id]
    doc.pages.push(libPage)
    doc.designSystem = {
      ...emptySystem(),
      libraries: {
        kit: { name: 'Design Kit', version: 1, digest: 'd1', componentIds: [variant.id], nodeMap: { [variant.id]: variant.id }, pageId: libPage.id },
      },
    }
    const ed = makeEditor(doc)
    ed.switchPage(libPage.id)
    ed.select([variant.id])
    const snap = new CanvasSceneSnapshots().displayedScene(ed.state.doc, ed.state.page)!
    const variantEntry = snap.entry(variant.id)!

    const renderAnnotations = () => act(async () => {
      root.render(
        <svg>
          <CanvasSceneAnnotationsSvg
            uiMode="sketch"
            hidePanChrome={false}
            hasSourceSurface={false}
            state={ed.panelSnapshot()}
            panMarker={undefined}
            displayView={{ x: 0, y: 0, zoom: 1 }}
            zoom={1}
            editor={ed}
            size={{ width: 800, height: 600 }}
            paper="#eeeff3"
            pixelGridPath={null}
            gpuOverlay={false}
            presentedGpuPixelGrid={false}
            presentationScopeMatches
            sliceEntries={[]}
            selection={new Set([variant.id])}
            hover={null}
            chromeScene={snap}
            currentScene={snap}
            exactOverlayMatches
            chromeDocument={ed.state.doc}
            componentSetEntries={[]}
            componentSetSelection={false}
            chromeSelected={[variantEntry]}
            maskEntries={[]}
            maskSelection={false}
            frameTitles={[variantEntry]}
            frameTitleEdit={null}
            frameTitleLabels={new Map()}
            locale="en"
            selectionColor="#0d99ff"
            spaceHeld={false}
            ownedDrag={null}
            utilityOverlay={null}
            utilityPins={null}
            cursor={null}
            widthNode={null}
            widthHandles={[]}
            onStartWidth={() => {}}
            solvedGridRectangles={[]}
            layerPickerOnly={false}
            measurementTarget={null}
            dragRef={{ current: null }}
          />
        </svg>,
      )
    })

    // On protected library page (even without readOnly): pills must NOT render editable button
    await renderAnnotations()
    expect(document.querySelector('.sketch-variant-pills button')).toBeNull()
    expect(document.querySelector('.sketch-variant-pills span')).not.toBeNull()

    // On a regular page with readOnly=true: pills must also NOT render editable button
    const normalDoc = blank('Normal Variant')
    const nSet = node('frame', 0, 0, 220, 120)
    nSet.componentSet = true
    const nVar = node('frame', 10, 10, 100, 40)
    nVar.component = { description: '', variants: { State: 'Default' }, properties: {} }
    nSet.children = [nVar.id]
    normalDoc.nodes[nSet.id] = nSet
    normalDoc.nodes[nVar.id] = nVar
    normalDoc.pages[0].children = [nSet.id]
    const ed2 = makeEditor(normalDoc)
    ed2.select([nVar.id])
    ed2.setMutationRestriction('Read-only', 'file-readonly')
    const snap2 = new CanvasSceneSnapshots().displayedScene(ed2.state.doc, ed2.state.page)!
    const entry2 = snap2.entry(nVar.id)!

    await act(async () => {
      root.render(
        <svg>
          <CanvasSceneAnnotationsSvg
            uiMode="sketch"
            hidePanChrome={false}
            hasSourceSurface={false}
            state={ed2.panelSnapshot()}
            panMarker={undefined}
            displayView={{ x: 0, y: 0, zoom: 1 }}
            zoom={1}
            editor={ed2}
            size={{ width: 800, height: 600 }}
            paper="#eeeff3"
            pixelGridPath={null}
            gpuOverlay={false}
            presentedGpuPixelGrid={false}
            presentationScopeMatches
            sliceEntries={[]}
            selection={new Set([nVar.id])}
            hover={null}
            chromeScene={snap2}
            currentScene={snap2}
            exactOverlayMatches
            chromeDocument={ed2.state.doc}
            componentSetEntries={[]}
            componentSetSelection={false}
            chromeSelected={[entry2]}
            maskEntries={[]}
            maskSelection={false}
            frameTitles={[entry2]}
            frameTitleEdit={null}
            frameTitleLabels={new Map()}
            locale="en"
            selectionColor="#0d99ff"
            spaceHeld={false}
            ownedDrag={null}
            utilityOverlay={null}
            utilityPins={null}
            cursor={null}
            widthNode={null}
            widthHandles={[]}
            onStartWidth={() => {}}
            solvedGridRectangles={[]}
            layerPickerOnly={false}
            measurementTarget={null}
            dragRef={{ current: null }}
          />
        </svg>,
      )
    })
    expect(document.querySelector('.sketch-variant-pills button')).toBeNull()

    // Negative control: clearing readOnly restores editable button
    await act(async () => { ed2.setMutationRestriction(undefined, 'file-readonly') })
    expect(document.querySelector('.sketch-variant-pills button[aria-label="State Default"]')).not.toBeNull()
  })

  test('CanvasLayoutHandles guards grid empty cell secondary pointer, Cmd+ArrowRight / IME on span handles, and dismisses layout input on window.blur', async () => {
    const doc = blank('Grid Layout')
    doc.schemaVersion = 38
    const grid = node('frame', 0, 0, 300, 200)
    grid.layout = {
      mode: 'grid',
      gap: 10,
      lineGap: 10,
      padding: [10, 10, 10, 10],
      align: 'start',
      justify: 'start',
      wrap: false,
      fillRows: false,
      columns: 3,
      gridColumns: [{ mode: 'flex', value: 1 }, { mode: 'flex', value: 1 }, { mode: 'flex', value: 1 }],
      gridRows: [{ mode: 'flex', value: 1 }, { mode: 'flex', value: 1 }],
    }
    const child = node('rectangle', 10, 10, 80, 80)
    child.sizing = {
      width: 'fixed', height: 'fixed', alignSelf: null, minWidth: 0.01, minHeight: 0.01, maxWidth: 1e7, maxHeight: 1e7,
      absolute: false, columnStart: 1, rowStart: 1, columnSpan: 1, rowSpan: 1,
    }
    grid.children = [child.id]
    doc.nodes[grid.id] = grid
    doc.nodes[child.id] = child
    doc.pages[0].children = [grid.id]
    const ed = makeEditor(doc)
    ed.select([child.id])

    await act(async () => {
      root.render(
        <CanvasLayoutHandles editor={ed} view={{ x: 0, y: 0, zoom: 1 }} size={{ width: 600, height: 400 }} visible uiMode="figma" />,
      )
    })

    // 1. Secondary pointer on empty cell col=2 must NOT snap columnStart
    const emptyCell2 = document.querySelector<SVGPolygonElement>('[data-testid="grid-empty-cell"][data-col="2"]')!
    await act(async () => { emptyCell2.dispatchEvent(makePointerEvent('pointerdown', { button: 0, isPrimary: false })) })
    expect(ed.state.doc.nodes[child.id].sizing?.columnStart).toBe(1)

    // 2. Cmd+ArrowRight and IME keyCode=229 on grid-span-col-inc must NOT change columnSpan
    const colInc = document.querySelector<HTMLButtonElement>('[data-testid="grid-span-col-inc"]')!
    await act(async () => { colInc.dispatchEvent(makeKeyEvent('keydown', 'ArrowRight', { metaKey: true })) })
    expect(ed.state.doc.nodes[child.id].sizing?.columnSpan ?? 1).toBe(1)
    await act(async () => { colInc.dispatchEvent(makeKeyEvent('keydown', 'ArrowRight', { isComposing: true, keyCode: 229 })) })
    expect(ed.state.doc.nodes[child.id].sizing?.columnSpan ?? 1).toBe(1)

    // Plain ArrowRight (negative control) DOES increment columnSpan to 2
    await act(async () => { colInc.dispatchEvent(makeKeyEvent('keydown', 'ArrowRight')) })
    expect(ed.state.doc.nodes[child.id].sizing?.columnSpan).toBe(2)

    // Cmd+ArrowDown and IME on grid-span-row-inc must NOT change rowSpan
    const rowInc = document.querySelector<HTMLButtonElement>('[data-testid="grid-span-row-inc"]')!
    await act(async () => { rowInc.dispatchEvent(makeKeyEvent('keydown', 'ArrowDown', { metaKey: true })) })
    expect(ed.state.doc.nodes[child.id].sizing?.rowSpan ?? 1).toBe(1)
    await act(async () => { rowInc.dispatchEvent(makeKeyEvent('keydown', 'ArrowDown', { isComposing: true, keyCode: 229 })) })
    expect(ed.state.doc.nodes[child.id].sizing?.rowSpan ?? 1).toBe(1)

    // 3. Select auto-layout container: track + button and divider dblclick blocked during interactionActive
    await act(async () => { ed.select([grid.id]) })
    await act(async () => { ed.begin('drag') })
    const addColBtn = document.querySelector<HTMLButtonElement>('[data-testid="grid-add-col"]')!
    await act(async () => { addColBtn.click() })
    expect(ed.state.doc.nodes[grid.id].layout?.gridColumns).toHaveLength(3)
    const colDivider = document.querySelector<SVGGElement>('[data-testid="grid-col-divider-0"]')!
    await act(async () => { colDivider.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true, cancelable: true })) })
    await act(async () => { ed.cancel() })

    // Click padding handle to open .layout-handle-input, then dispatch window.blur
    const padHandle = document.querySelector<SVGGElement>('[data-testid^="layout-handle-"]')!
    const container = document.querySelector<HTMLDivElement>('.canvas-layout-handles')!
    container.getBoundingClientRect = () => ({ left: 0, top: 0, right: 600, bottom: 400, width: 600, height: 400, x: 0, y: 0, toJSON: () => ({}) })
    await act(async () => {
      padHandle.dispatchEvent(makePointerEvent('pointerdown', { button: 0, isPrimary: true, pointerId: 1, clientX: 20, clientY: 20 }))
    })
    await act(async () => {
      container.dispatchEvent(makePointerEvent('pointerup', { button: 0, isPrimary: true, pointerId: 1, clientX: 20, clientY: 20 }))
    })
    expect(document.querySelector('.layout-handle-input')).not.toBeNull()

    await act(async () => { window.dispatchEvent(new window.Event('blur')) })
    expect(document.querySelector('.layout-handle-input')).toBeNull()
  })
})
