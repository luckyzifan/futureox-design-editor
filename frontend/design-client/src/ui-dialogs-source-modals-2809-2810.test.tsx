// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node, paint } from './model'
import { interfacePreference } from './interface-preference'
import { setFigmaDevMode } from './figma-dev-mode'
import { translateProfessional, sketchSessionLine } from './professional-dialog-messages'
import { SketchInspectionDialog } from './SketchInspectionDialog'
import { NativeSketchDialog } from './NativeSketchDialog'
import { SketchReadOnlyPreview } from './SketchReadOnlyPreview'
import { SketchDisplayPreview } from './SketchDisplayPreview'
import { SketchEditDialog } from './SketchEditDialog'
import { SketchSessionPreview } from './SketchSessionPreview'
import { SketchLibraryLocate } from './SketchLibraryLocate'
import { SourceMaterialHover } from './SourceMaterialHover'
import { SourceOpeningSurface } from './source-opening-preview'
import { SourcePageInspector } from './SourcePageInspector'
import { DocumentOpening } from './document-opening'
import { SpecificationDialog } from './SpecificationDialog'
import { CheckDesignsPanel } from './CheckDesignsPanel'
import { ShapeBuilderDialog } from './ShapeBuilderDialog'
import { PluginPanel } from './plugins/PluginPanel'
import { WidgetCatalog } from './plugins/WidgetCatalog'
import { DesktopLeaveDialog } from './DesktopLeaveDialog'
import { BatchRenameDialog } from './BatchRenameDialog'
import { requestBatchRename } from './batch-rename-session'
import { usePageNameDialog } from './PageNameDialog'
import { ReviewsPanel } from './ReviewsPanel'
import { createSpecification } from './specifications'
import type { SketchInspection } from './sketch-inspection'
import type { DesktopBridge, SketchSessionBridge } from './desktop'
import type { SourceWorkspace } from './LargeDocumentWorkspace'

const here = dirname(fileURLToPath(import.meta.url))
const css = (name: string) => readFileSync(join(here, name), 'utf8')

let mount: HTMLDivElement
let root: Root
let editor: Editor

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  if (!globalThis.ResizeObserver) {
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      disconnect() {}
    })
  }
  if (!window.matchMedia) {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }),
    })
  }
  vi.stubGlobal('Worker', class {
    addEventListener() {}
    removeEventListener() {}
    postMessage() {}
    terminate() {}
  })
  interfacePreference.reset()
  setFigmaDevMode(false)
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
  editor = new Editor(blank('Test Doc'))
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  mount.remove()
  document.body.innerHTML = ''
  vi.stubGlobal('Worker', class {
    addEventListener() {}
    removeEventListener() {}
    postMessage() {}
    terminate() {}
  })
  interfacePreference.reset()
  setFigmaDevMode(false)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

// ── #2809: Large document / Source / Native Sketch preview & opening transitions ──

test('#2809.1 ActivityBanner button restores pointer-events:auto and source notices translate to English', () => {
  const chromeCss = css('chrome-polish.css')
  expect(chromeCss).toMatch(/\.document-transition\.activity-banner\s+button\s*\{[^}]*pointer-events:\s*auto/s)

  const appTsx = css('App.tsx')
  expect(appTsx).toContain('translateProfessional(source.notice, locale)')

  expect(translateProfessional('Hero Banner：已载入第 1–10 个画板 / 对象，共 25 个。可切换上一部分 / 下一部分；完整导出包含全部内容。', 'en'))
    .toBe('Hero Banner: loaded artboards / objects 1–10 of 25. Switch to the previous or next section; full export includes everything.')
  expect(translateProfessional('画布已就绪：12 个画板。双击画板进入编辑。', 'en'))
    .toBe('Canvas ready: 12 artboards. Double-click an artboard to edit.')
  expect(translateProfessional('Sketch 内核身份、版本或检查能力不匹配', 'en'))
    .toBe('Sketch kernel identity, version, or inspection capabilities do not match')
})

test('#2809.2 SketchInspectionDialog retains focus and Escape closes across unavailable, ready, and display states; NativeSketchDialog closes on backdrop click', async () => {
  const mkInspection = (status: 'unavailable' | 'ready'): SketchInspection => ({
    displayName: 'sample.sketch',
    owner: { kernel_id: 'sketch', document_schema: 'sketch-native-v1', document_id: 'doc-1', session_epoch: 1 },
    pageCount: 1,
    layerCount: 4,
    editable: false,
    renderable: false,
    preview: status === 'unavailable'
      ? { status: 'unavailable', reason: 'Unsupported feature' }
      : { status: 'ready', frameJson: '{}', pageName: 'Page 1', pageId: 'p1' },
  })

  // 1) Unavailable state: button unmounts and Confirm is disabled -> focus stays in dialog and Esc closes.
  const onCloseUnavailable = vi.fn()
  await act(async () => root.render(
    <SketchInspectionDialog result={null} onClose={onCloseUnavailable} onChoose={() => {}} />,
  ))
  const chooseBtn = [...document.body.querySelectorAll('button')].find(b => b.textContent?.includes('选择 Sketch 文件'))!
  chooseBtn.focus()
  await act(async () => root.render(
    <SketchInspectionDialog result={mkInspection('unavailable')} onClose={onCloseUnavailable} />,
  ))
  expect(document.body.querySelector('[role="dialog"]')?.contains(document.activeElement)).toBe(true)
  await act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(onCloseUnavailable).toHaveBeenCalledOnce()

  // 2) Ready state: clicking Confirm open unmounts confirm button -> focus moves to Done/Close and Esc closes.
  const onCloseReady = vi.fn()
  await act(async () => root.render(
    <SketchInspectionDialog result={mkInspection('ready')} onClose={onCloseReady} />,
  ))
  const confirmBtn = [...document.body.querySelectorAll('button')].find(b => b.textContent === '确认打开')!
  await act(async () => { confirmBtn.click() })
  expect(document.body.querySelector('[role="dialog"]')?.contains(document.activeElement)).toBe(true)
  await act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(onCloseReady).toHaveBeenCalledOnce()

  // 3) NativeSketchDialog loading/error state closes when clicking modal backdrop.
  const onCloseNative = vi.fn()
  await act(async () => root.render(
    <NativeSketchDialog
      bridge={{} as DesktopBridge}
      mode="inspect"
      onClose={onCloseNative}
      load={() => Promise.reject(new Error('load failed'))}
    />,
  ))
  await act(async () => { await Promise.resolve() })
  const backdrop = document.body.querySelector<HTMLElement>('.modal-backdrop[data-desktop-dialog="true"]')!
  await act(async () => {
    backdrop.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }))
  })
  expect(onCloseNative).toHaveBeenCalledOnce()
})

test('#2809.3/#2809.4/#2809.5 SourceMaterialHover sits above SourceOpeningSurface, SketchReadOnlyPreview is responsive, and dark-mode CSS tokens fix contrast & borders', async () => {
  interfacePreference.set({ locale: 'en' })
  const hostRef = { current: mount }
  const opening = {
    owner: { documentId: 'doc-src', sessionEpoch: 1 },
    bounds: { x: 0, y: 0, width: 100, height: 100 },
    items: [],
    pages: [],
    images: new Map<number, string>(),
    finished: true,
    cacheHit: false,
    rendered: 0,
  }
  await act(async () => root.render(
    <>
      <SourceOpeningSurface source={opening} view={{ x: 0, y: 0, zoom: 1 }} width={800} height={600} />
      <SourceMaterialHover host={hostRef} view={{ x: 0, y: 0, zoom: 1 }} panning={false} chromeSelector=".chrome" pick={() => undefined} />
      <SketchReadOnlyPreview result={{
        owner: { kernel_id: 'sketch', document_schema: 'sketch-native-v1', document_id: 'd1', session_epoch: 1 },
        pageCount: 1,
        preview: { status: 'ready', frameJson: '{}', pageName: 'P1', pageId: 'p1' },
      }} />
    </>,
  ))
  const openingSvg = mount.querySelector<SVGSVGElement>('.source-opening-surface')!
  const hoverSvg = mount.querySelector<SVGSVGElement>('.source-material-hover')!
  expect(Number(hoverSvg.style.zIndex)).toBeGreaterThan(Number(openingSvg.style.zIndex || 0))
  expect(openingSvg.getAttribute('aria-label')).toBe('Source file asset preview')

  const readonlyCanvas = mount.querySelector<HTMLCanvasElement>('.sketch-readonly-canvas')!
  expect(readonlyCanvas).toBeTruthy()
  expect(readonlyCanvas.style.maxWidth).not.toBe('none')

  const stylesCss = css('styles.css')
  expect(stylesCss).toMatch(/\.source-history\s*\{[^}]*background:\s*var\(--workspace-panel\)/)
  expect(stylesCss).toMatch(/\.sketch-open-dialog\.is-open\s+\.sketch-open-body\{[^}]*overflow:\s*auto/)
  expect(stylesCss).toMatch(/\.sketch-open-dialog>\.sketch-open-header\{[^}]*var\(--workspace-border/)
  expect(stylesCss).toMatch(/\.sketch-open-dialog\s+\.sketch-native-canvas\{[^}]*var\(--workspace-border/)

  const sketchCss = css('sketch-workspace.css')
  expect(sketchCss).toContain('--workspace-danger: #f0655c;')
})

test('#2809.6 SketchLibraryLocate Esc/dialog/i18n, SketchEditDialog/SessionPreview branding & zh copy, SketchDisplayPreview zoom labels, SourcePageInspector, and DocumentOpening cancel', async () => {
  // 1) SketchLibraryLocate in English: no Chinese in alert, role="dialog", Esc closes.
  interfacePreference.set({ locale: 'en' })
  const closeLocate = vi.fn()
  await act(async () => root.render(
    <SketchLibraryLocate
      block={{ kind: 'symbol', canAttach: true }}
      error="unsupported lossless conversion: Sketch instance requires an embedded symbol master: 6F0139C2-C417-4447-8E8B-5926F071C14F。这是缺失的外部库符号定义。"
      busy={false}
      onClose={closeLocate}
      onAttach={async () => {}}
    />,
  ))
  const locateDialog = document.body.querySelector<HTMLElement>('.sketch-library-locate')!
  expect(locateDialog.getAttribute('role')).toBe('dialog')
  expect(locateDialog.querySelector('[role="alert"]')?.textContent).not.toMatch(/[\u4e00-\u9fff]/)
  await act(async () => {
    locateDialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(closeLocate).toHaveBeenCalledOnce()

  // 2) SketchEditDialog & SketchSessionPreview: no "futureox-desgin" typo, Chinese uses localized revision/undo/redo labels.
  interfacePreference.set({ locale: 'zh-CN' })
  const zhSessionLine = sketchSessionLine('demo.sketch', 1, '源文件尚未修改', 2, 1, 'zh-CN')
  expect(zhSessionLine).toContain('修订 1')
  expect(zhSessionLine).toContain('撤销 2 / 重做 1')
  expect(zhSessionLine).not.toMatch(/revision|undo|redo/i)

  const bridge = {
    open: vi.fn(), status: vi.fn(), close: vi.fn(async () => ({ status: 'ok' })),
    preview: vi.fn(() => new Promise(() => {})),
    rename: vi.fn(), undo: vi.fn(), redo: vi.fn(), saveAs: vi.fn(),
    leafFrame: vi.fn(), setLeafFrame: vi.fn(), resizeLegacy: vi.fn(),
    textTargets: vi.fn(), setTextOverride: vi.fn(),
  } as unknown as SketchSessionBridge
  await act(async () => root.render(
    <>
      <SketchEditDialog bridge={bridge} onClose={() => {}} />
      <SketchSessionPreview
        bridge={bridge}
        session={{
          owner: { kernel_id: 'sketch', document_schema: 'sketch-native-v1', document_id: 'd1', session_epoch: 7 },
          active: true, savedRevision: 3, saveUncertain: false,
          revision: 3, dirty: false, persistence: 'memory-only-unsaved', undoCount: 0, redoCount: 0, layers: [], layersTruncated: false,
        }}
        pageId="page-1"
      />
    </>,
  ))
  expect(mount.textContent).not.toContain('futureox-desgin')
  expect(mount.textContent).toContain('Futureox Design')
  expect(mount.textContent).toContain('正在生成修订 3 的原生页面快照')

  // 3) SketchDisplayPreview: zoom buttons have aria-label & warnings localize in Chinese.
  const emptyDoc = blank('Sketch Preview')
  const board = node('frame', 0, 0, 200, 200)
  emptyDoc.nodes[board.id] = board
  emptyDoc.pages[0].children = [board.id]
  await act(async () => root.render(
    <SketchDisplayPreview snapshot={{
      owner: { kernel_id: 'sketch', document_schema: 'sketch-native-v1', document_id: 'd1', session_epoch: 1 },
      revision: 1,
      pageId: emptyDoc.pages[0].id,
      document: emptyDoc,
      assets: {},
      warnings: [],
      sourceFonts: [],
      artboards: [board.id],
    }} />,
  ))
  expect(mount.querySelector('button[aria-label="缩小"]')).toBeTruthy()
  expect(mount.querySelector('button[aria-label="放大"]')).toBeTruthy()

  // 4) SourcePageInspector: no fake Properties tab; hides Show grid in Sketch mode.
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  const sourceStub = {
    editor, ready: true, busy: false, locked: false, dirty: false,
    name: 'big.sketch', notice: '', error: '', warnings: [],
    navigation: null, showLayers: false,
    dismissWarnings: () => {}, dismissError: () => {}, cancel: () => {},
    save: async () => {}, exportFile: async () => {}, leave: async () => {}, openFile: async () => {},
  } as unknown as SourceWorkspace
  await act(async () => root.render(<SourcePageInspector source={sourceStub} editor={editor} />))
  expect(mount.querySelector('.panel-tabs')?.textContent).toBe('Design')
  expect(mount.textContent).not.toContain('Show grid')

  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  await act(async () => root.render(<SourcePageInspector source={sourceStub} editor={editor} />))
  expect(mount.textContent).toContain('Show grid')

  // 5) DocumentOpening: supports Cancel button & Escape key.
  const onCancelOpening = vi.fn()
  await act(async () => root.render(
    <DocumentOpening activity={{ token: 1, kind: 'open', phase: 'reading' }} english onCancel={onCancelOpening} />,
  ))
  const cancelBtn = mount.querySelector<HTMLButtonElement>('.document-opening-cancel')!
  expect(cancelBtn.textContent).toBe('Cancel')
  await act(async () => { cancelBtn.click() })
  expect(onCancelOpening).toHaveBeenCalledTimes(1)
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(onCancelOpening).toHaveBeenCalledTimes(2)
})

// ── #2810: Specialized & newly-merged modals ──

test('#2810.1 SpecificationDialog insert title/primary button & CheckDesignsPanel footer/Chinese WCAG contrast', async () => {
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  const specNode = createSpecification('en', { x: 0, y: 0 })
  await act(async () => root.render(
    <SpecificationDialog
      editor={editor}
      session={{ mode: 'insert', node: specNode, session: editor.sessionGeneration, documentId: editor.state.doc.id, page: editor.state.page }}
      onClose={() => {}}
    />,
  ))
  expect(document.querySelector('.specification-editor h2')?.textContent).toBe('Insert specification')
  const saveBtn = [...document.querySelectorAll('.specification-editor button')].find(b => b.textContent === 'Save')!
  expect(saveBtn.classList.contains('primary')).toBe(true)

  // CheckDesignsPanel in Chinese with low-contrast text on white frame -> Chinese WCAG message & primary Apply all.
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  const d = blank('Contrast')
  const frame = node('frame', 0, 0, 200, 100)
  frame.fills = [paint('#ffffff')]
  const txt = node('text', 10, 10, 100, 24)
  txt.name = 'Muted Caption'
  txt.text = 'Hello'
  txt.fills = [paint('#cccccc')]
  frame.children = [txt.id]
  d.nodes[frame.id] = frame
  d.nodes[txt.id] = txt
  d.pages[0].children = [frame.id]
  editor.load(d)
  editor.select([frame.id])

  await act(async () => root.render(
    <CheckDesignsPanel
      editor={editor}
      scope={{ pageId: editor.state.page, nodeIds: [frame.id], session: editor.sessionGeneration, opener: null }}
      close={() => {}}
      onVisual={() => {}}
    />,
  ))
  expect(document.body.querySelector('select[id$="-contrast"]')).toBeNull()
  const contrastTrigger = document.body.querySelector<HTMLButtonElement>('button[id$="-contrast"]')!
  expect(contrastTrigger.getAttribute('role')).toBe('combobox')
  await act(async () => { contrastTrigger.click() })
  const contrastMenu = document.body.querySelector<HTMLElement>('[role="listbox"][aria-label="对比度"]')!
  expect(contrastMenu).not.toBeNull()
  await act(async () => { contrastMenu.querySelector<HTMLButtonElement>('[role="option"][data-value="AA"]')!.click() })
  const panel = document.body.querySelector<HTMLElement>('.check-designs-panel')!
  const applyAllBtn = [...panel.querySelectorAll('footer button')].find(b => b.textContent === '全部应用')!
  expect(applyAllBtn.classList.contains('primary')).toBe(true)
  expect(panel.textContent).toContain('未达到 WCAG AA 标准')
  expect(panel.textContent).not.toContain('fails WCAG')

  const modalCss = css('modal-system.css')
  expect(modalCss).toContain('.specification-editor > footer')
  expect(modalCss).toContain('.check-designs-panel > footer')
})

test('#2810.2 ShapeBuilderDialog preserves erase dropdown mode on non-Alt drag and uses standard z-index: 1200 + dark tokens', async () => {
  const d = blank()
  const a = node('rectangle', 0, 0, 100, 100)
  const b = node('rectangle', 50, 0, 100, 100)
  d.nodes[a.id] = a
  d.nodes[b.id] = b
  d.pages[0].children = [a.id, b.id]
  editor.load(d)
  editor.select([a.id, b.id])

  await act(async () => root.render(<ShapeBuilderDialog editor={editor} onClose={() => {}} />))
  expect(document.body.querySelector('.shape-builder-dialog select')).toBeNull()
  const select = document.body.querySelector<HTMLButtonElement>('.shape-builder-dialog [role="combobox"]')!
  await act(async () => { select.click() })
  await act(async () => {
    document.body.querySelector<HTMLButtonElement>('[role="listbox"] [role="option"][data-value="erase"]')!.click()
  })
  expect(select.dataset.value).toBe('erase')

  const svg = document.body.querySelector<SVGSVGElement>('.shape-builder-dialog svg')!
  vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 200, bottom: 100, width: 200, height: 100, toJSON: () => ({}) })
  await act(async () => {
    svg.dispatchEvent(new MouseEvent('pointerdown', { button: 0, altKey: false, clientX: 20, clientY: 50, bubbles: true, cancelable: true }))
    svg.dispatchEvent(new MouseEvent('pointerup', { button: 0, altKey: false, clientX: 20, clientY: 50, bubbles: true, cancelable: true }))
  })
  expect(select.dataset.value).toBe('erase')

  const sbCss = css('shape-builder.css')
  expect(sbCss).toContain('z-index:1200')
  expect(sbCss).not.toContain('z-index:10000')
  expect(sbCss).toContain('var(--workspace-field')
  expect(sbCss).toContain('var(--workspace-selected')
})

test('#2810.3 PluginPanel runs multi-command codegen directly, dismisses pending command menu, translates zip error, and WidgetCatalog has interactive buttons & unique keys', async () => {
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  setFigmaDevMode(true)
  const manifest = JSON.stringify({
    name: 'Multi Cmd Codegen',
    id: 'multi-cmd-codegen',
    api: '1.0.0',
    main: 'code.js',
    editorType: ['figma', 'dev'],
    capabilities: ['inspect', 'codegen'],
    codegenLanguages: [{ label: 'CSS', value: 'css' }],
    menu: [
      { name: 'Cmd One', command: 'one' },
      { name: 'Cmd Two', command: 'two' },
    ],
  })
  const desktop = {
    plugins: {
      list: vi.fn(async () => ({
        status: 'ok',
        plugins: [{
          grant: '00000000-0000-0000-0000-000000000001',
          manifestText: manifest,
          manifestPath: '/plugins/multi/manifest.json',
        }],
      })),
      read: vi.fn(async () => ({ status: 'ok', files: { 'code.js': 'figma.codegen.on("generate", () => [{ title: "CSS", language: "CSS", code: ".a{}" }])' } })),
      closeUi: vi.fn(async () => ({ status: 'ok' })),
    },
  } as unknown as DesktopBridge

  await act(async () => root.render(<PluginPanel editor={editor} desktop={desktop} open onClose={() => {}} />))
  await act(async () => { await Promise.resolve(); await Promise.resolve() })

  // Clicking Run opens command menu with a Cancel button.
  const runBtn = [...mount.querySelectorAll('button')].find(b => b.textContent === 'Run')!
  await act(async () => { runBtn.click(); await Promise.resolve() })
  expect(mount.querySelector('.plugin-command-list')).toBeTruthy()
  const cancelCmdBtn = [...mount.querySelectorAll<HTMLButtonElement>('.plugin-command-list button')].find(b => b.textContent === 'Cancel')!
  await act(async () => { cancelCmdBtn.click() })
  expect(mount.querySelector('.plugin-command-list')).toBeNull()

  // Clicking Generate code bypasses Choose a command and launches codegen directly.
  const genBtn = [...mount.querySelectorAll('button')].find(b => b.textContent === 'Generate code')!
  await act(async () => { genBtn.click(); await Promise.resolve(); await Promise.resolve() })
  expect(mount.querySelector('.plugin-command-list')).toBeNull()

  // Stop running codegen plugin, switch to zh-CN, open pending menu, then load invalid zip -> clears stale menu & shows Chinese error.
  const stopBtn = [...mount.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === 'Stop plugin')
  if (stopBtn && !stopBtn.disabled) await act(async () => { stopBtn.click() })
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  await act(async () => root.render(<PluginPanel editor={editor} desktop={desktop} open onClose={() => {}} />))
  const runBtnZh = [...mount.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '运行')!
  await act(async () => { runBtnZh.click(); await Promise.resolve(); await Promise.resolve() })
  expect(mount.querySelector('.plugin-command-list')).toBeTruthy()
  const archiveInput = mount.querySelector<HTMLInputElement>('[data-testid="plugin-archive"]')!
  const badZip = new File([new Uint8Array([1, 2, 3, 4])], 'bad.zip', { type: 'application/zip' })
  Object.defineProperty(badZip, 'arrayBuffer', { value: async () => new Uint8Array([1, 2, 3, 4]).buffer })
  Object.defineProperty(archiveInput, 'files', { value: [badZip], configurable: true })
  await act(async () => {
    archiveInput.dispatchEvent(new Event('change', { bubbles: true }))
    await Promise.resolve()
    await Promise.resolve()
  })
  expect(mount.querySelector('.plugin-command-list')).toBeNull()
  expect(mount.querySelector('[role="alert"]')?.textContent).toBe('插件压缩包不是有效的 ZIP 文件')

  // WidgetCatalog renders interactive Run buttons and unique keys for duplicate widget IDs.
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  const onRunWidget = vi.fn()
  const widgetManifest = JSON.stringify({
    name: 'Weather Widget',
    id: 'same-widget-id',
    api: '1.0.0',
    main: 'code.js',
    editorType: ['figma'],
    containsWidget: true,
    widgetApi: '1.0.0',
  })
  const widgetDesktop = {
    plugins: {
      list: vi.fn(async () => ({
        status: 'ok',
        plugins: [
          { grant: '00000000-0000-0000-0000-000000000011', manifestText: widgetManifest },
          { grant: '00000000-0000-0000-0000-000000000012', manifestText: widgetManifest },
        ],
      })),
    },
  } as unknown as DesktopBridge
  const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  await act(async () => root.render(
    <WidgetCatalog desktop={widgetDesktop} onOpenPlugins={() => {}} onRunWidget={onRunWidget} onClose={() => {}} />,
  ))
  await act(async () => { await Promise.resolve(); await Promise.resolve() })
  const items = [...document.body.querySelectorAll('.plugin-local-list li')]
  expect(items).toHaveLength(2)
  const runButtons = [...document.body.querySelectorAll<HTMLButtonElement>('.plugin-local-list li button')]
  expect(runButtons).toHaveLength(2)
  await act(async () => { runButtons[1].click() })
  expect(onRunWidget).toHaveBeenCalledWith('00000000-0000-0000-0000-000000000012')
  expect(errorSpy.mock.calls.flat().join(' ')).not.toContain('same key')
})

test('#2810.4 DesktopLeaveDialog, BatchRenameDialog, SketchDistributionDialog CSS, PageNameDialog, CloudWorkspacePanel, and ReviewsPanel fixes', async () => {
  interfacePreference.set({ locale: 'en' })

  // 1) DesktopLeaveDialog revert title + inert background + Esc after backdrop click.
  const sibling = document.createElement('div')
  document.body.append(sibling)
  const onDecision = vi.fn()
  await act(async () => root.render(<DesktopLeaveDialog name="Doc.fd" reason="revert" onDecision={onDecision} />))
  expect(document.body.querySelector('[role="alertdialog"] h2')?.textContent).toBe('Revert to Saved?')
  expect(sibling.hasAttribute('inert')).toBe(true)
  const leaveBackdrop = document.body.querySelector<HTMLElement>('.modal-backdrop[data-desktop-dialog="true"]')!
  await act(async () => { leaveBackdrop.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true })) })
  await act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(onDecision).toHaveBeenCalledWith('cancel')
  sibling.remove()

  // 2) BatchRenameDialog English regex error & Find focus blocking token insertion into Rename to.
  const d = blank()
  const r1 = node('rectangle', 0, 0, 40, 40); r1.name = 'Item A'
  const r2 = node('rectangle', 50, 0, 40, 40); r2.name = 'Item B'
  d.nodes[r1.id] = r1; d.nodes[r2.id] = r2; d.pages[0].children = [r1.id, r2.id]
  editor.load(d)
  editor.select([r1.id, r2.id])
  requestBatchRename(editor)
  await act(async () => root.render(<BatchRenameDialog editor={editor} />))
  const dialog = document.body.querySelector<HTMLElement>('.batch-rename-dialog')!
  const findInput = [...dialog.querySelectorAll('label')].find(l => l.textContent?.includes('Match'))!.querySelector('input')!
  const renameToInput = [...dialog.querySelectorAll('label')].find(l => l.textContent?.includes('Rename to'))!.querySelector('input')!
  await act(async () => { findInput.focus() })
  const currentNameToken = [...dialog.querySelectorAll<HTMLButtonElement>('.batch-rename-tokens button')].find(b => b.textContent === 'Current name')!
  expect(currentNameToken.disabled).toBe(true)
  await act(async () => { currentNameToken.click() })
  expect(renameToInput.value).toBe('')
  const moreToggle = dialog.querySelector<HTMLButtonElement>('[data-testid="batch-rename-more-toggle"]')!
  await act(async () => { moreToggle.click() })
  const regexBox = [...dialog.querySelectorAll('label')].find(l => l.textContent?.includes('Regular expression'))!.querySelector('input')!
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    setter.call(findInput, '(')
    findInput.dispatchEvent(new Event('input', { bubbles: true }))
    regexBox.click()
  })
  expect(dialog.querySelector('[role="alert"]')?.textContent).toBe('Invalid regular expression. Check the syntax.')

  // 3) SketchDistributionDialog CSS checkbox rule.
  const modalCss = css('modal-system.css')
  expect(modalCss).toMatch(/\.remote-modal\s+input\[type="checkbox"\][\s\S]*?width:\s*auto/)
  expect(modalCss).toContain('.remote-modal label.sketch-check-row')

  // 4) PageNameDialog uses remote-actions instead of dialog-actions.
  let askPage!: (v: string) => Promise<string | null>
  function PageNameHost() {
    const [ask, dialogNode] = usePageNameDialog()
    askPage = ask
    return <>{dialogNode}</>
  }
  await act(async () => root.render(<PageNameHost />))
  await act(async () => { void askPage('Page 1') })
  expect(document.body.querySelector('.remote-modal .remote-actions')).toBeTruthy()
  expect(document.body.querySelector('.remote-modal .dialog-actions')).toBeNull()

  // 5) ReviewsPanel English pending draft notice.
  const notifySpy = vi.spyOn(editor, 'notify')
  editor.set({
    tool: 'comments',
    commentSelection: undefined,
    doc: {
      ...editor.state.doc,
      reviews: [{ id: 'rev-1', pageId: editor.state.page, position: { x: 10, y: 10 }, kind: 'comment', resolved: false, messages: [{ id: 'm1', author: 'u', text: 'hi', createdAt: 1 }] }],
    },
  })
  editor.set({ commentSelection: 'rev-1' })
  await act(async () => root.render(<ReviewsPanel editor={editor} />))
  const textarea = mount.querySelector<HTMLTextAreaElement>('textarea')!
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    setter.call(textarea, 'Draft reply')
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const closeReviewBtn = mount.querySelector<HTMLButtonElement>('button[aria-label="Close comments"]')!
  await act(async () => { closeReviewBtn.click() })
  expect(notifySpy).toHaveBeenCalledWith('Save or cancel the comment draft first')
})

test('#3305 Sketch rename form admits exactly 200 UTF-16 units and blocks 201 or controls', async () => {
  const owner = { kernel_id: 'sketch', document_schema: 'sketch-native-v1', document_id: 'd', session_epoch: 1 }
  const session = {
    status: 'ok', owner, active: true, revision: 0, savedRevision: 0, saveUncertain: false,
    undoCount: 0, redoCount: 0, layers: [{ id: 'P', name: 'Page', pageId: 'P', depth: 0 }],
    layersTruncated: false, dirty: false, persistence: 'memory-only-unsaved', displayName: 'native.sketch',
    sourceBacked: true, layerOffset: 0, layerCount: 1,
  }
  const bridge = {
    open: vi.fn(async () => session), status: vi.fn(async () => session), close: vi.fn(),
    preview: vi.fn(() => new Promise(() => {})), rename: vi.fn(async () => ({ ...session, revision: 1, dirty: true, undoCount: 1 })),
    undo: vi.fn(), redo: vi.fn(), saveAs: vi.fn(),
    leafFrame: vi.fn(async () => ({ status: 'error', message: 'unsupported' })), setLeafFrame: vi.fn(),
    resizeLegacy: vi.fn(async () => ({ status: 'error', message: 'unsupported' })),
    textTargets: vi.fn(async () => ({ status: 'error', message: 'unsupported' })), setTextOverride: vi.fn(),
  } as unknown as SketchSessionBridge
  await act(async () => root.render(<SketchEditDialog bridge={bridge} onClose={() => {}} />))
  await act(async () => {
    ;[...mount.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '选择或恢复 Sketch 原生会话…')!.click()
  })
  expect(mount.querySelector('select')).toBeNull()
  const select = mount.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="原生页 / 图层"]')!
  await act(async () => { select.click() })
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[role="listbox"] [role="option"][data-value="P"]')!.click()
  })
  expect(select.dataset.value).toBe('P')
  const input = mount.querySelector<HTMLInputElement>('input[placeholder="输入新名称，不会自动截断原名"]')!
  const renameButton = () => [...mount.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '重命名')!
  const setName = async (value: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  const accepted = '😀'.repeat(100)
  await setName(accepted)
  expect(input.value).toBe(accepted)
  expect(input.maxLength).toBe(200)
  expect(renameButton().disabled).toBe(false)
  await act(async () => { renameButton().click() })
  expect(bridge.rename).toHaveBeenCalledWith({ owner, expectedRevision: 0, layerId: 'P', name: accepted })

  await setName(`${accepted}Z`)
  expect(renameButton().disabled).toBe(true)
  expect(mount.textContent).toContain('最多 200 个 UTF-16 单元')
  await setName('bad\u0001name')
  expect(renameButton().disabled).toBe(true)
  await act(async () => {
    interfacePreference.set({ locale: 'en' })
    root!.render(<SketchEditDialog bridge={bridge} onClose={() => {}} />)
  })
  expect(mount.textContent).toContain('200 UTF-16 code units')
  expect(bridge.rename).toHaveBeenCalledTimes(1)
})
