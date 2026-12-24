// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { ComponentPanel } from './ComponentPanel'
import { DraftInput } from './DraftInput'
import { Inspector } from './Inspector'
import { LocalHome } from './LocalHome'
import { MultiSelectionInspector } from './MultiSelectionInspector'
import { SharedTooltipHost, sharedTooltipPosition } from './shared-tooltip'
import { SketchLibrariesManager } from './SketchLibrariesManager'
import { useSketchLibraryWorkspace } from './SketchLibraryWorkspace'
import { canvasMenuItems } from './canvas-menu-model'
import { createMain, insertInstance, pushInstanceChanges, remapInstance, stampKeys } from './components'
import type { DesktopBridge, WorkspaceOpened } from './desktop'
import { DesktopSession } from './desktop-session'
import { installLibrary, publishLibrary, type LibraryPackage } from './design-system'
import { formatDocumentWindowTitle, useDocumentWindowTitle } from './document-window-title'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { ImportOwner } from './import-ownership'
import { interfacePreference } from './interface-preference'
import { blank, node, type DesignDocument, type DesignNode } from './model'
import { PendingEditContext } from './pending-edit-context'
import { commitPendingEdits, hasPendingEdits } from './pending-edits'
import { registerLibrarySource, visitSketchSource } from './sketch-library-links'
import { componentFixture, originNode } from './component-fixtures'
import {
  registerSketchLibrary,
  resetSketchLibraryRegistry,
  setSketchLibraryEnabled,
  sketchLibraryRecords,
} from './sketch-library-registry'

const editors: Editor[] = []
let host: HTMLDivElement | undefined
let root: Root | undefined

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

beforeEach(() => {
  localStorage.clear()
  resetSketchLibraryRegistry()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  host?.remove()
  host = undefined
  for (const editor of editors.splice(0)) editor.dispose()
  resetSketchLibraryRegistry()
  interfacePreference.reset()
  localStorage.clear()
  vi.restoreAllMocks()
})

function makeEditor(doc = blank('Test Doc')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

async function makeLibraryPackage(name: string, id: string): Promise<{ pkg: LibraryPackage; componentId: string }> {
  const src = blank(name)
  src.id = id
  src.schemaVersion = 4
  const comp = node('frame', 0, 0, 120, 40)
  comp.name = 'LibButton'
  comp.component = { variants: {}, properties: {} }
  const label = node('text', 8, 8, 80, 20)
  label.name = 'Label'
  label.text = 'Click'
  comp.children = [label.id]
  src.nodes[comp.id] = comp
  src.nodes[label.id] = label
  src.pages[0].children = [comp.id]
  stampKeys(src, comp.id)
  return { pkg: await publishLibrary(src, 1, false), componentId: comp.id }
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function makeWorkspaceSession(initialDoc: DesignDocument) {
  const store = new Map<string, WorkspaceOpened>()
  const confirm = vi.fn(async () => 'discard' as const)
  const editor = makeEditor(initialDoc)
  const bridge = {
    version: 1 as const,
    setDirty: async () => {},
    onCommand: () => () => {},
    onCloseRequested: () => () => {},
    respondToClose: async () => ({ accepted: true }),
    readRecovery: async () => ({ status: 'cancelled' as const }),
    writeRecovery: async () => ({ status: 'ok' as const }),
    clearRecovery: async () => ({ status: 'ok' as const }),
    openDocument: async () => ({ status: 'cancelled' as const }),
    acceptDocument: async () => ({ status: 'ok' as const }),
    saveDocument: async () => ({ status: 'cancelled' as const }),
    workspace: {
      list: async () => ({
        status: 'ok' as const,
        documents: [...store.values()].map(({ documentJson: _json, ...meta }) => meta),
      }),
      head: async ({ id }: { id: string }) => {
        const found = store.get(id)
        return found ? { status: 'ok' as const, ...found } : { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'not found' }
      },
      open: async ({ id }: { id: string }) => {
        const found = store.get(id)
        return found ? { status: 'ok' as const, ...found } : { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'not found' }
      },
      commit: async ({ documentJson, expectedRevision }: { documentJson: string; expectedRevision: number | null }) => {
        const parsed = JSON.parse(documentJson) as DesignDocument
        const revision = (expectedRevision ?? 0) + 1
        const entry: WorkspaceOpened = {
          id: parsed.id,
          name: parsed.name,
          revision,
          hash: `h-${parsed.id}-${revision}`,
          updatedAt: Date.now(),
          deleted: false,
          documentJson,
        }
        store.set(parsed.id, entry)
        const { documentJson: _ignored, ...meta } = entry
        return { status: 'ok' as const, ...meta }
      },
      trash: async ({ id }: { id: string }) => {
        const found = store.get(id)
        if (!found) return { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'not found' }
        store.delete(id)
        const { documentJson: _ignored, ...meta } = found
        return { status: 'ok' as const, ...meta, deleted: true, revision: found.revision + 1 }
      },
      purge: async () => ({ status: 'cancelled' as const }),
      revisions: async () => ({ status: 'cancelled' as const }),
      restore: async () => ({ status: 'cancelled' as const }),
    },
  } as unknown as DesktopBridge
  const session = new DesktopSession(bridge, editor, confirm)
  return { editor, session, store, confirm }
}

describe('Issue #5020: Figma local libraries full lifecycle', () => {
  test('5020.1: Figma detach & uninstall works with referenced instances and never leaks .sketch error text', async () => {
    const { pkg, componentId } = await makeLibraryPackage('DemoLib', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')
    const consumer = blank('Figma Consumer')
    consumer.schemaVersion = 4
    installLibrary(consumer, pkg)
    const masterId = consumer.designSystem?.libraries[pkg.id]?.nodeMap[componentId] ?? ''
    const instId = insertInstance(consumer, masterId, consumer.pages[0].id, { x: 20, y: 20 })
    const editor = makeEditor(consumer)
    registerLibrarySource(editor, pkg.id, undefined, undefined, pkg)

    await act(async () => {
      root?.render(<SketchLibrariesManager editor={editor} compact />)
    })

    const uninstallBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      b => b.textContent === '解绑并卸载',
    )
    expect(uninstallBtn).toBeTruthy()
    await act(async () => {
      uninstallBtn?.click()
    })

    expect(editor.authoredDocument.designSystem?.libraries[pkg.id]).toBeUndefined()
    expect(editor.authoredDocument.nodes[instId]?.instance).toBeUndefined()
    expect(document.querySelector('[role="alert"]')).toBeNull()
    expect(document.body.textContent).not.toContain('请选择有效的本地 .sketch 组件库文件')
    expect(document.body.textContent).toContain('已卸载组件库')

    // Negative control: empty/invalid library import in Figma mode does not leak .sketch-only footer.
    const fileInput = document.querySelector<HTMLInputElement>('[data-testid="sketch-library-file-input"]')
    expect(fileInput).toBeTruthy()
    const badFile = new File(['not-valid-json'], 'broken.fdlib', { type: 'application/json' })
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [badFile] })
    await act(async () => {
      fileInput?.dispatchEvent(new Event('change', { bubbles: true }))
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(document.querySelector('[role="alert"]')).not.toBeNull()
    expect(document.body.textContent).not.toContain('请选择有效的本地 .sketch 组件库文件')
  })

  test('5020.2 & 5020.3: Enable in new documents auto-installs in Figma mode and Edit library opens library source in Figma mode', async () => {
    const { pkg } = await makeLibraryPackage('FigmaKit', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb')
    registerSketchLibrary({
      id: pkg.id,
      name: pkg.name,
      version: pkg.version,
      digest: pkg.digest,
      package: pkg,
      enabled: true,
    })
    setSketchLibraryEnabled(pkg.id, true)

    const { editor, session } = makeWorkspaceSession(blank('New Figma Doc'))
    await session.start()
    const imports = new ImportOwner()
    imports.activate()
    const openedDocs: DesignDocument[] = []
    let latestApi: ReturnType<typeof useSketchLibraryWorkspace> | undefined

    function Harness() {
      const api = useSketchLibraryWorkspace({
        editor,
        session,
        imports,
        ready: () => true,
        open: async doc => {
          openedDocs.push(doc)
          return editor.load(doc)
        },
        show: () => {},
      })
      latestApi = api
      return (
        <div>
          {api.bar}
          <SketchLibrariesManager editor={editor} compact />
        </div>
      )
    }

    await act(async () => {
      root?.render(<Harness />)
      await Promise.resolve()
    })

    // 5020.2: enabled library auto-installed into new Figma document.
    expect(editor.authoredDocument.designSystem?.libraries[pkg.id]?.digest).toBe(pkg.digest)

    // 5020.3: Edit library button is enabled and opens the library document in Figma mode.
    const editBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      b => b.textContent === '编辑组件库',
    )
    expect(editBtn).toBeTruthy()
    expect(editBtn?.disabled).toBe(false)
    await act(async () => {
      editBtn?.click()
      for (let i = 0; i < 8; i++) await Promise.resolve()
    })

    expect(openedDocs.length).toBe(1)
    expect(openedDocs[0].name).toBe('FigmaKit')
    expect(latestApi?.library?.id).toBe(pkg.id)
    expect(document.querySelector('.sketch-library-trail')).not.toBeNull()
    imports.dispose()
    session.dispose()
  })

  test('Back to Instance restores nested materialized component instance selections', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const fixture = componentFixture()
    const editor = makeEditor(fixture.doc)
    const materialized = editor.state.doc
    const nested = originNode(materialized, fixture.ids.a, materialized.nodes[fixture.ids.slot].componentKey!)
    const authoredSnapshot = structuredClone(materialized)
    delete authoredSnapshot.nodes[nested.id]
    Object.defineProperty(editor, 'authoredDocument', { configurable: true, get: () => authoredSnapshot })
    expect(editor.state.doc.nodes[nested.id]).toBeDefined()
    expect(editor.authoredDocument.nodes[nested.id]).toBeUndefined()
    expect(nested.instance?.componentId).toBe(fixture.ids.iconA)
    editor.select([nested.id])
    const imports = new ImportOwner()
    imports.activate()
    function Harness() {
      const api = useSketchLibraryWorkspace({
        editor,
        imports,
        ready: () => true,
        open: async () => true,
        show: () => {},
      })
      return <div>{api.bar}</div>
    }
    try {
      await act(async () => { root?.render(<Harness />); await Promise.resolve() })
      await act(async () => {
        expect(visitSketchSource(editor, fixture.ids.button, fixture.ids.a)).toBe(true)
        await Promise.resolve()
      })
      expect(editor.state.selection).toEqual([fixture.ids.button])
      const back = [...document.querySelectorAll<HTMLButtonElement>('.sketch-library-trail button')]
        .find(button => button.textContent?.includes('返回到实例'))!
      expect(back).toBeTruthy()
      await act(async () => { back.click(); await Promise.resolve() })
      expect(editor.state.selection).toEqual([nested.id])
    } finally {
      imports.dispose()
    }
  })

  test('5020.4: LocalHome Libraries section reads persisted registry and renders actionable open/manage controls', async () => {
    const { pkg } = await makeLibraryPackage('PersistedUI', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc')
    registerSketchLibrary({
      id: pkg.id,
      name: pkg.name,
      version: pkg.version,
      digest: pkg.digest,
      package: pkg,
      enabled: true,
    })
    expect(sketchLibraryRecords().length).toBe(1)

    const onOpenLibrary = vi.fn(async () => true)
    const onManageLibraries = vi.fn()
    await act(async () => {
      root?.render(
        <LocalHome
          source={{ kind: 'desktop-workspace', list: async () => [], open: async () => false }}
          ready
          currentName="Blank"
          libraries={[]}
          onOpenLibrary={onOpenLibrary}
          onManageLibraries={onManageLibraries}
          onResume={() => {}}
          onNew={async () => false}
          onOpenFile={async () => false}
          onSettings={() => {}}
        />,
      )
      await Promise.resolve()
    })

    const librariesNav = document.querySelector<HTMLButtonElement>('[data-home-section="libraries"]')
    await act(async () => {
      librariesNav?.click()
    })

    const row = document.querySelector<HTMLElement>(`[data-home-library-id="${pkg.id}"]`)
    expect(row).not.toBeNull()
    expect(row?.textContent).toContain('PersistedUI')

    const openBtn = row?.querySelector<HTMLButtonElement>('[data-home-library-action="open"]')
    const manageBtn = row?.querySelector<HTMLButtonElement>('[data-home-library-action="manage"]')
    expect(openBtn).not.toBeNull()
    expect(openBtn?.disabled).toBe(false)
    expect(manageBtn).not.toBeNull()

    await act(async () => {
      openBtn?.click()
      await Promise.resolve()
    })
    expect(onOpenLibrary).toHaveBeenCalledWith(pkg.id)

    await act(async () => {
      manageBtn?.click()
    })
    expect(onManageLibraries).toHaveBeenCalledTimes(1)
  })
})

describe('Issue #5032: Figma components & instances', () => {
  function setupMasterAndInstance() {
    const doc = blank('Components Test')
    const main = node('frame', 0, 0, 200, 120)
    main.name = 'MainCard'
    const label = node('text', 12, 12, 120, 24)
    label.name = 'Label'
    label.text = 'Original'
    const body = node('frame', 12, 44, 160, 60)
    body.name = 'Body'
    main.children = [label.id, body.id]
    doc.nodes[main.id] = main
    doc.nodes[label.id] = label
    doc.nodes[body.id] = body
    doc.pages[0].children = [main.id]
    const editor = makeEditor(doc)
    editor.select([main.id])
    const mainId = editor.createComponent()
    const instId = editor.insertComponent(mainId, { x: 260, y: 0 })
    return { editor, mainId, labelId: label.id, bodyId: body.id, instId }
  }

  test('5032.1: Inspector mounts ComponentPanel inside master component and inside instance descendants', async () => {
    const { editor, labelId, bodyId, instId } = setupMasterAndInstance()

    // 1. Selecting text child inside master component exposes text & boolean property actions.
    editor.select([labelId])
    await act(async () => {
      root?.render(<Inspector editor={editor} />)
    })
    expect(document.querySelector('.component-panel')).not.toBeNull()
    const exposeTextBtn = [...document.querySelectorAll<HTMLButtonElement>('.component-panel button')].find(
      b => b.textContent === '公开文本',
    )
    const exposeBoolBtn = [...document.querySelectorAll<HTMLButtonElement>('.component-panel button')].find(
      b => b.textContent === '公开显示开关',
    )
    expect(exposeTextBtn).toBeTruthy()
    expect(exposeBoolBtn).toBeTruthy()

    // 2. Selecting container child inside master component exposes declare content slot.
    editor.select([bodyId])
    await act(async () => {
      root?.render(<Inspector editor={editor} />)
    })
    const slotBtn = [...document.querySelectorAll<HTMLButtonElement>('.component-panel button')].find(
      b => b.textContent === '声明内容插槽',
    )
    expect(slotBtn).toBeTruthy()

    // 3. Selecting overridden child inside instance exposes single-child reset override.
    const instLabel = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === instId && n.kind === 'text',
    ) as DesignNode
    editor.update([instLabel.id], { text: 'Overridden' })
    expect(editor.state.doc.nodes[instLabel.id].text).toBe('Overridden')
    editor.select([instLabel.id])
    await act(async () => {
      root?.render(<Inspector editor={editor} />)
    })
    const resetChildBtn = [...document.querySelectorAll<HTMLButtonElement>('.component-panel button')].find(
      b => b.textContent === '重置当前覆盖',
    )
    expect(resetChildBtn).toBeTruthy()
    await act(async () => {
      resetChildBtn?.click()
    })
    expect(editor.state.doc.nodes[instLabel.id].text).toBe('Original')
  })

  test('5032.2: Locked and ancestor-locked instances disable swap, variant switch, reset, and detach in UI and engine', async () => {
    const { editor, mainId, instId } = setupMasterAndInstance()
    const variant2 = editor.addVariant(mainId)
    const other = node('frame', 0, 300, 80, 40)
    other.name = 'OtherComp'
    editor.change('add other', draft => {
      draft.nodes[other.id] = other
      draft.pages[0].children.push(other.id)
    })
    editor.select([other.id])
    const otherCompId = editor.createComponent()

    // Override child text first so reset would have something to revert.
    const instLabel = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === instId && n.kind === 'text',
    ) as DesignNode
    editor.update([instLabel.id], { text: 'Edited' })

    // Lock the instance directly.
    editor.update([instId], { locked: true })
    editor.select([instId])
    await act(async () => {
      root?.render(<ComponentPanel editor={editor} node={editor.state.doc.nodes[instId]} ids={[instId]} />)
    })

    const swapTrigger = document.querySelector<HTMLButtonElement>('[aria-label="替换组件"]')
    const variantControl = document.querySelector<HTMLInputElement | HTMLSelectElement>('[aria-label^="变体 "]')
    const resetBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '重置全部覆盖')
    const detachBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '分离实例')
    expect(swapTrigger?.disabled).toBe(true)
    expect(variantControl?.disabled).toBe(true)
    expect(resetBtn?.disabled).toBe(true)
    expect(detachBtn?.disabled).toBe(true)

    // Engine guards reject mutations while locked.
    const lockedDoc = editor.state.doc
    const axis = Object.keys(lockedDoc.nodes[mainId].component?.variants ?? {})[0]
    const v2Val = lockedDoc.nodes[variant2].component?.variants[axis] ?? ''
    editor.switchVariant(instId, axis, v2Val)
    expect(editor.state.doc.nodes[instId].instance?.componentId).toBe(mainId)
    const swapRes = editor.swapInstance(instId, otherCompId)
    expect(swapRes.status).toBe('rejected')
    expect(editor.state.doc.nodes[instId].instance?.componentId).toBe(mainId)
    editor.resetInstance(instId)
    expect(editor.state.doc.nodes[instLabel.id].text).toBe('Edited')
    editor.detachInstance(instId)
    expect(editor.state.doc.nodes[instId].instance).toBeTruthy()

    // Ancestor lock also blocks both UI and engine.
    const wrapper = node('frame', 200, 0, 300, 200)
    wrapper.locked = true
    editor.change('wrap locked ancestor', draft => {
      draft.nodes[instId].locked = false
      wrapper.children = [instId]
      draft.nodes[wrapper.id] = wrapper
      draft.pages[0].children = draft.pages[0].children.filter(id => id !== instId)
      draft.pages[0].children.push(wrapper.id)
    })
    await act(async () => {
      root?.render(<ComponentPanel editor={editor} node={editor.state.doc.nodes[instId]} ids={[instId]} />)
    })
    expect(document.querySelector<HTMLButtonElement>('[aria-label="替换组件"]')?.disabled).toBe(true)
    expect([...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '分离实例')?.disabled).toBe(true)
    editor.detachInstance(instId)
    expect(editor.state.doc.nodes[instId].instance).toBeTruthy()
  })

  test('5032.3: createComponent wraps selections containing instances and forbids converting sections', async () => {
    const { editor, instId } = setupMasterAndInstance()
    const cardBg = node('rectangle', 250, 0, 220, 140)
    cardBg.name = 'CardBg'
    const sec = node('section', 600, 0, 300, 200)
    sec.name = 'MySection'
    editor.change('add bg and section', draft => {
      draft.nodes[cardBg.id] = cardBg
      draft.nodes[sec.id] = sec
      draft.pages[0].children.push(cardBg.id, sec.id)
    })

    // 1. Multi-selection [cardBg, instId] wraps into a new master component preserving nested instance.
    editor.select([cardBg.id, instId])
    const wrappedId = editor.createComponent()
    expect(wrappedId).toBeTruthy()
    const wrapped = editor.state.doc.nodes[wrappedId]
    expect(wrapped.component).toBeTruthy()
    expect(wrapped.children).toEqual([cardBg.id, instId])
    expect(editor.state.doc.nodes[instId].instance).toBeTruthy()

    // Instantiating the wrapped master component expands cleanly through the kernel.
    const wrappedInstId = editor.insertComponent(wrappedId, { x: 0, y: 400 })
    expect(editor.state.doc.nodes[wrappedInstId].instance?.componentId).toBe(wrappedId)

    // 2. Single top-level instance wraps in a new master component instead of corrupting the instance node.
    const soloCompId = createMain(editor.state.doc, [wrappedInstId], editor.state.page, true)
    expect(soloCompId).not.toBe(wrappedInstId)
    expect(editor.state.doc.nodes[soloCompId].component).toBeTruthy()
    expect(editor.state.doc.nodes[soloCompId].children).toEqual([wrappedInstId])
    expect(editor.state.doc.nodes[wrappedInstId].instance).toBeTruthy()
    expect(editor.state.doc.nodes[wrappedInstId].component).toBeUndefined()

    // 3. Section is forbidden in Inspector, MultiSelectionInspector, canvas menu, and createComponent().
    await act(async () => {
      editor.select([sec.id])
      root?.render(<Inspector editor={editor} />)
    })
    const quickBtn = document.querySelector<HTMLButtonElement>('[data-testid="figma-quick-create-component"]')
    // A single section omits unsupported inspector controls. Mixed
    // selections keep the command visible but disabled (checked below).
    expect(quickBtn).toBeNull()
    const menuCreate = canvasMenuItems(editor).find(item => item.command === 'create-component')
    expect(menuCreate?.disabled).toBe(true)
    const createdFromSec = editor.createComponent()
    expect(createdFromSec).toBe('')
    expect(editor.state.doc.nodes[sec.id].kind).toBe('section')
    expect(editor.state.doc.nodes[sec.id].component).toBeUndefined()

    // Multi-selection including a section also disables figma-quick-create-component.
    await act(async () => {
      editor.select([sec.id, wrappedId])
      root?.render(<MultiSelectionInspector editor={editor} nodes={[editor.state.doc.nodes[sec.id], editor.state.doc.nodes[wrappedId]]} />)
    })
    expect(document.querySelector<HTMLButtonElement>('[data-testid="figma-quick-create-component"]')?.disabled).toBe(true)
  })

  test('5032.4: Nested instance push targets own main component without corrupting outer master; remapInstance prunes orphan overrides', () => {
    const doc = blank('Nested Push & Swap')
    // SmallBtn master
    const smallBtn = node('frame', 0, 0, 80, 32)
    smallBtn.name = 'SmallBtn'
    const btnText = node('text', 8, 6, 60, 20)
    btnText.name = 'BtnLabel'
    btnText.text = 'OK'
    smallBtn.children = [btnText.id]
    doc.nodes[smallBtn.id] = smallBtn
    doc.nodes[btnText.id] = btnText

    // OuterCard master with CardTitle + nested SmallBtn instance
    const outerCard = node('frame', 200, 0, 200, 120)
    outerCard.name = 'OuterCard'
    const cardTitle = node('text', 10, 10, 160, 24)
    cardTitle.name = 'CardTitle'
    cardTitle.text = 'Master Title'
    outerCard.children = [cardTitle.id]
    doc.nodes[outerCard.id] = outerCard
    doc.nodes[cardTitle.id] = cardTitle

    // CircleComp (no text layers) for orphan override pruning check
    const circleComp = node('frame', 0, 200, 60, 60)
    circleComp.name = 'CircleComp'
    const circle = node('ellipse', 0, 0, 60, 60)
    circle.name = 'Dot'
    circleComp.children = [circle.id]
    doc.nodes[circleComp.id] = circleComp
    doc.nodes[circle.id] = circle

    doc.pages[0].children = [smallBtn.id, outerCard.id, circleComp.id]
    const editor = makeEditor(doc)
    editor.select([smallBtn.id])
    const smallBtnId = editor.createComponent()
    editor.select([circleComp.id])
    const circleCompId = editor.createComponent()

    // Insert SmallBtn instance inside OuterCard, then turn OuterCard into a master component.
    const nestedSlotId = editor.insertComponent(smallBtnId, { x: 210, y: 60 }, outerCard.id)
    editor.select([outerCard.id])
    const outerCardId = editor.createComponent()

    // Instantiate OuterCard and apply BOTH an outer title override AND a nested button text override.
    const outerInstId = editor.insertComponent(outerCardId, { x: 480, y: 0 })
    const outerTitleChild = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === outerInstId && n.name === 'CardTitle',
    ) as DesignNode
    const nestedBtnInst = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === outerInstId && !!n.instance,
    ) as DesignNode
    const nestedBtnLabel = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === outerInstId && n.name === 'BtnLabel',
    ) as DesignNode
    expect(nestedSlotId).toBeTruthy()

    editor.update([outerTitleChild.id], { text: 'Custom Title' })
    editor.update([nestedBtnLabel.id], { text: 'Save' })

    // Select ONLY the nested instance and run push-instance-changes!
    editor.select([nestedBtnInst.id])
    void dispatchEditorCommand(editor, 'push-instance-changes')

    // SmallBtn master gets 'Save', OuterCard master keeps 'Master Title', OuterCardInst keeps 'Custom Title'!
    expect(editor.state.doc.nodes[btnText.id].text).toBe('Save')
    expect(editor.state.doc.nodes[cardTitle.id].text).toBe('Master Title')
    const afterOuterTitle = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === outerInstId && n.name === 'CardTitle',
    ) as DesignNode
    expect(afterOuterTitle.text).toBe('Custom Title')

    // Direct pushInstanceChanges sanity check: nothing left to push on nestedBtnInst.
    expect(pushInstanceChanges(structuredClone(editor.state.doc), nestedBtnInst.id)).toBe(false)

    // 5032.4B: Swapping an instance with text overrides to CircleComp prunes orphaned override keys.
    const swapInstId = editor.insertComponent(smallBtnId, { x: 480, y: 200 })
    const swapText = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === swapInstId && n.kind === 'text',
    ) as DesignNode
    editor.update([swapText.id], { text: 'Custom Swap Text' })
    expect(Object.keys(editor.state.doc.nodes[swapInstId].instance?.overrides ?? {}).length).toBeGreaterThan(0)

    const remapped = remapInstance(editor.state.doc, editor.state.doc.nodes[swapInstId].instance!, circleCompId)
    expect(Object.keys(remapped.overrides)).toEqual([])
    editor.swapInstance(swapInstId, circleCompId)
    expect(Object.keys(editor.state.doc.nodes[swapInstId].instance?.overrides ?? {})).toEqual([])
  })
})

describe('Issue #5033: Workspace tabs, DraftInput recovery, window title & .fig drop', () => {
  test('5033.1: duplicateDocument on an unsaved local draft uses leave(open), never prompts, and preserves the original tab', async () => {
    const { editor, session, confirm } = makeWorkspaceSession(blank('HeroBanner'))
    await session.start()
    // Edit without explicit save so HeroBanner stays in localDrafts.
    const originalId = editor.state.doc.id
    editor.change('rename draft', draft => {
      draft.name = 'HeroBanner'
      const rect = node('rectangle', 0, 0, 100, 50)
      draft.nodes[rect.id] = rect
      draft.pages[0].children.push(rect.id)
    })

    const duplicated = await session.duplicateDocument()
    expect(duplicated).toBe(true)
    expect(confirm).not.toHaveBeenCalled()
    expect(editor.state.doc.id).not.toBe(originalId)
    expect(editor.state.doc.name).toBe('HeroBanner 副本')
    const tabNames = session.tabsSnapshot().map(t => t.name)
    expect(tabNames).toContain('HeroBanner')
    expect(tabNames).toContain('HeroBanner 副本')
    session.dispose()
  })

  test('5033.2: Variant value conflict and whitespace document title revert cleanly without bricking commitPendingEdits, and tooltip avoids active title input', async () => {
    // 1. Variant value conflict in ComponentPanel reverts cleanly on Enter and leaves commitPendingEdits unblocked.
    const doc = blank('VarLock')
    const v1 = node('frame', 0, 0, 100, 40)
    v1.name = '默认'
    doc.nodes[v1.id] = v1
    doc.pages[0].children = [v1.id]
    const editor = makeEditor(doc)
    editor.select([v1.id])
    const mainId = editor.createComponent()
    const v2Id = editor.addVariant(mainId)
    const axis = Object.keys(editor.state.doc.nodes[v2Id].component?.variants ?? {})[0]
    const v1Val = editor.state.doc.nodes[mainId].component?.variants[axis] ?? ''
    const v2Val = editor.state.doc.nodes[v2Id].component?.variants[axis] ?? ''

    editor.select([v2Id])
    await act(async () => {
      root?.render(
        <PendingEditContext.Provider value={editor}>
          <ComponentPanel editor={editor} node={editor.state.doc.nodes[v2Id]} ids={[v2Id]} />
        </PendingEditContext.Provider>,
      )
    })

    const variantInput = document.querySelector<HTMLInputElement>(`input[aria-label="变体值 ${axis}"]`)
    expect(variantInput).not.toBeNull()
    await act(async () => {
      variantInput?.focus()
      if (variantInput) setInputValue(variantInput, v1Val)
    })
    expect(hasPendingEdits(editor)).toBe(true)
    await act(async () => {
      variantInput?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(variantInput?.value).toBe(v2Val)
    expect(hasPendingEdits(editor)).toBe(false)
    expect(commitPendingEdits(editor)).toBe(true)
    expect(document.activeElement).not.toBe(variantInput)

    // 2. Whitespace document title in DraftInput(revertOnInvalid) reverts & blurs on Enter so single-key shortcuts never hijack title.
    await act(async () => {
      root?.render(
        <DraftInput
          aria-label="文档名称"
          editor={editor}
          value={editor.state.doc.name}
          revertOnInvalid
          normalize={value => value.trim().replace(/[\u0000-\u001f\u007f]/g, '')}
          validate={value => value.trim().length > 0}
          onCommit={name => editor.change('重命名文档', d => { d.name = name })}
        />,
      )
    })
    const titleInput = document.querySelector<HTMLInputElement>('input[aria-label="文档名称"]')
    expect(titleInput).not.toBeNull()
    await act(async () => {
      titleInput?.focus()
      if (titleInput) setInputValue(titleInput, '   ')
    })
    expect(hasPendingEdits(editor)).toBe(true)
    await act(async () => {
      titleInput?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(titleInput?.value).toBe('VarLock')
    expect(hasPendingEdits(editor)).toBe(false)
    expect(commitPendingEdits(editor)).toBe(true)
    expect(document.activeElement).not.toBe(titleInput)

    // 3. SharedTooltipHost dismisses sibling .document-location tooltip when focusing/typing in title input,
    //    and sharedTooltipPosition avoids covering the active input obstacle.
    vi.useFakeTimers()
    try {
      await act(async () => {
        root?.render(
          <div>
            <SharedTooltipHost />
            <div className="document-title">
              <button type="button" className="document-location" title="打开本机文档库">本机设计</button>
              <input aria-label="文档名称" defaultValue="VarLock" />
            </div>
          </div>,
        )
      })
      const locBtn = document.querySelector<HTMLButtonElement>('.document-location')
      const docInput = document.querySelector<HTMLInputElement>('input[aria-label="文档名称"]')
      await act(async () => {
        locBtn?.dispatchEvent(new Event('pointerover', { bubbles: true }))
        vi.advanceTimersByTime(500)
      })
      expect(document.querySelector('[role="tooltip"]')?.textContent).toContain('打开本机文档库')
      await act(async () => {
        docInput?.focus()
      })
      expect(document.querySelector('[role="tooltip"]')).toBeNull()

      const placed = sharedTooltipPosition({
        anchor: { left: 40, top: 8, right: 100, bottom: 32, width: 60, height: 24 },
        bubbleWidth: 120,
        bubbleHeight: 28,
        viewportWidth: 800,
        viewportHeight: 600,
        obstacles: [{ left: 10, top: 36, right: 240, bottom: 70, width: 230, height: 34 }],
      })
      expect(placed).not.toBeNull()
      if (placed) {
        const overlapsObstacle = placed.left < 240 && placed.left + 120 > 10 && placed.top < 70 && placed.top + 28 > 36
        expect(overlapsObstacle).toBe(false)
      }
    } finally {
      vi.useRealTimers()
    }
  })

  test('5033.3: useDocumentWindowTitle syncs document.title and desktop.setWindowTitle with active document name and locale', async () => {
    expect(formatDocumentWindowTitle('Design System Alpha', 'zh-CN')).toBe('Design System Alpha — Futureox Design · 设计工作室')
    expect(formatDocumentWindowTitle('Design System Alpha', 'en')).toBe('Design System Alpha — Futureox Design · Design Studio')
    expect(formatDocumentWindowTitle('', 'en')).toBe('Futureox Design · Design Studio')

    const setWindowTitle = vi.fn(async () => ({ status: 'ok' as const }))
    const fakeDesktop = { version: 1 as const, setWindowTitle } as unknown as DesktopBridge

    function TitleProbe({ name, locale }: { name: string; locale: 'zh-CN' | 'en' }) {
      useDocumentWindowTitle(locale, name, fakeDesktop)
      return null
    }

    await act(async () => {
      root?.render(<TitleProbe name="Design System Alpha" locale="zh-CN" />)
    })
    expect(document.title).toBe('Design System Alpha — Futureox Design · 设计工作室')
    expect(setWindowTitle).toHaveBeenLastCalledWith('Design System Alpha')

    await act(async () => {
      root?.render(<TitleProbe name="Design System Alpha" locale="en" />)
    })
    expect(document.title).toBe('Design System Alpha — Futureox Design · Design Studio')
    expect(setWindowTitle).toHaveBeenLastCalledWith('Design System Alpha')

    await act(async () => {
      root?.render(<TitleProbe name="" locale="en" />)
    })
    expect(document.title).toBe('Futureox Design · Design Studio')
    expect(setWindowTitle).toHaveBeenLastCalledWith('')
  })

  test('5033.4: Dropped and multi-selected design files open in new workspace tabs without prompting save-confirm', async () => {
    const appSource = readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8')
    const pickedSource = readFileSync(path.resolve(process.cwd(), 'src/picked-file-import.ts'), 'utf8')
    expect(pickedSource).toContain("const openInNewTab = mode === 'open' && files.length > 1")
    expect(appSource).toContain('async function openDroppedDesign(file: File, openInNewTab = true)')
    expect(appSource).toContain('options?.openInNewTab')
    expect(appSource).toContain('createNewDocument(document, request, showImportedCanvas)')

    // Verify DesktopSession.newDocument (used by createNewDocument) opens imported .fig in a new tab
    // while keeping an edited unsaved local draft tab intact with zero save confirmation prompt.
    const { editor, session, confirm } = makeWorkspaceSession(blank('Dirty Current Tab'))
    await session.start()
    const dirtyTabId = editor.state.doc.id
    editor.change('edit current draft', draft => {
      const rect = node('rectangle', 0, 0, 50, 50)
      draft.nodes[rect.id] = rect
      draft.pages[0].children.push(rect.id)
    })

    const importedFigDoc = blank('Imported Figma File')
    const opened = await session.newDocument(importedFigDoc)
    expect(opened).toBe(true)
    expect(confirm).not.toHaveBeenCalled()
    expect(editor.state.doc.id).toBe(importedFigDoc.id)
    const tabIds = session.tabsSnapshot().map(t => t.id)
    expect(tabIds).toContain(dirtyTabId)
    expect(tabIds).toContain(importedFigDoc.id)
    session.dispose()
  })
})
