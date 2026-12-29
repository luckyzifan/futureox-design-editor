// @vitest-environment jsdom
// Mounted jsdom UI regressions for #5142 (Sketch layout duplicate-font compatibility
// export continuation dialog) and #5147 (Linux Sketch/Figma "Import Sketch / FIG /
// SVG / PDF" and "Append to current canvas" routed through host IPC openFileDialog
// instead of Chromium's hidden <input type="file"> GTK dialog).
// jsdom + controlled worker/desktop boundaries; no real Linux Electron GUI claim.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import App from './App'
import { openAppImportDialog } from './app-import-dialog'
import type { DesktopBridge, DesktopOpenDialogResult, DesktopResult } from './desktop'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import * as localStore from './local-store'
import { blank, node, paint } from './model'
import { download } from './persistence'
import { shortcutPreference } from './shortcut-preference'
import * as startupPreview from './startup-preview'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({ ...props, epoch: props.presentationEpoch ?? 0, pixelRatio: 1, managed: false })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div data-testid="surface-boundary" />
    },
  }
})

vi.mock('./persistence', async (importOriginal) => ({
  ...await importOriginal<typeof import('./persistence')>(),
  download: vi.fn(),
}))

const workerMocks = vi.hoisted(() => ({
  sketchReport: null as null | (() => Promise<{ bytes: Uint8Array; notices: string[] }>),
  sketchBaked: null as null | (() => Promise<{ bytes: Uint8Array; baked: number; notices: string[] }>),
}))

vi.mock('./import-file-worker', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./import-file-worker')>()
  return {
    ...actual,
    exportSketchReportInWorker: vi.fn(async () => {
      if (!workerMocks.sketchReport) throw new Error('unexpected exportSketchReportInWorker call')
      return workerMocks.sketchReport()
    }),
    exportSketchBakedInWorker: vi.fn(async () => {
      if (!workerMocks.sketchBaked) throw new Error('unexpected exportSketchBakedInWorker call')
      return workerMocks.sketchBaked()
    }),
    importPreparedDesignInWorker: vi.fn(async (file: File, format: string, runtime: import('./document-preparation-identity').DocumentPreparationRuntime) => {
      const { importDesignBytes } = await import('./import-design-bytes')
      const { prepareDocumentForEditing } = await import('./kernel/picking')
      const { createImportedCopy } = await import('./import-identity')
      const bytes = new Uint8Array(await file.arrayBuffer())
      const imported = await importDesignBytes(bytes, format as 'svg', file.name.replace(/\.[^.]+$/, ''), file.type)
      let validatedJson = ''
      const document = prepareDocumentForEditing(createImportedCopy(imported.document), json => { validatedJson = json })
      return { ...imported, document, validatedJson, runtime }
    }),
  }
})

const globalEnv = globalThis as unknown as Record<string, unknown>
let root: Root | undefined
let mount: HTMLDivElement | undefined
let editor: Editor | undefined
let errors: unknown[][] = []

beforeEach(() => {
  workerMocks.sketchReport = null
  workerMocks.sketchBaked = null
  vi.mocked(download).mockClear()
  globalEnv.IS_REACT_ACT_ENVIRONMENT = true
  globalEnv.devicePixelRatio = 1
  globalEnv.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  globalEnv.requestAnimationFrame = () => 1
  globalEnv.cancelAnimationFrame = () => {}
  if (!globalEnv.CSS) {
    globalEnv.CSS = { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, ch => `\\${ch}`) }
  }
  if (typeof Blob.prototype.arrayBuffer !== 'function') {
    Blob.prototype.arrayBuffer = function arrayBuffer() {
      return new Promise<ArrayBuffer>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(reader.result as ArrayBuffer)
        reader.onerror = () => reject(reader.error ?? new Error('Blob read failed'))
        reader.readAsArrayBuffer(this)
      })
    }
  }
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Linux x86_64' })
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList
  HTMLElement.prototype.scrollTo = () => {}
  Object.defineProperties(HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {},
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.spyOn(localStore, 'localOpen').mockResolvedValue(null)
  vi.spyOn(localStore, 'localList').mockResolvedValue([])
  vi.spyOn(localStore.SaveCoordinator.prototype, 'save').mockResolvedValue()
  vi.spyOn(localStore, 'localSelect').mockResolvedValue()
  vi.spyOn(startupPreview, 'readStartupPreview').mockResolvedValue(undefined)
  const set = Editor.prototype.set
  editor = undefined
  vi.spyOn(Editor.prototype, 'set').mockImplementation(function (this: Editor, patch) {
    editor ??= this
    return set.call(this, patch)
  })
  errors = []
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args) })
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  shortcutPreference.set('figma-like')
  delete (window as { coreDesktop?: DesktopBridge }).coreDesktop
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = undefined
  mount?.remove()
  mount = undefined
  editor?.dispose()
  editor = undefined
  interfacePreference.reset()
  shortcutPreference.set('figma-like')
  delete (window as { coreDesktop?: DesktopBridge }).coreDesktop
  vi.restoreAllMocks()
  document.body.replaceChildren()
  expect(errors).toEqual([])
})

function makeLinuxDesktop(extra: Partial<DesktopBridge> = {}): DesktopBridge {
  return {
    version: 1,
    platform: 'linux',
    renderPolicy: { cpuOnly: true },
    onCommand: () => () => {},
    onCloseRequested: () => () => {},
    setDirty: async () => {},
    readRecovery: async () => ({ status: 'cancelled' }),
    writeRecovery: async () => ({ status: 'ok' }),
    openDocument: async () => ({ status: 'cancelled' }),
    saveDocument: async () => ({ status: 'cancelled' }),
    ...extra,
  } as DesktopBridge
}

const buttonsIn = (container: ParentNode = document) => [...container.querySelectorAll<HTMLButtonElement>('button')]
const footerText = () => document.querySelector('footer [role="status"]')?.textContent?.replace(/\s+/g, ' ').trim() ?? ''

async function settle(check: () => boolean, rounds = 200) {
  for (let i = 0; i < rounds && !check(); i++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) })
  }
  expect(check()).toBe(true)
}

async function renderEditor(host?: DesktopBridge) {
  if (host) Object.defineProperty(window, 'coreDesktop', { configurable: true, value: host })
  await act(async () => {
    root?.render(<App />)
    for (let i = 0; i < 40; i++) await Promise.resolve()
  })
  const resume = buttonsIn(document).find(button =>
    button.textContent?.includes('继续编辑') || button.textContent?.includes('Continue editing'))
  expect(resume).toBeTruthy()
  await act(async () => resume?.click())
  expect(document.querySelector('[data-testid="canvas"]')).not.toBeNull()
}

async function clickFileMenuItem(triggerLabel: string, itemLabel: string) {
  const trigger = document.querySelector<HTMLButtonElement>(`button[aria-label="${triggerLabel}"]`)
  expect(trigger).not.toBeNull()
  await act(async () => trigger?.click())
  const item = buttonsIn(document.querySelector('.file-menu') ?? document).find(btn => btn.textContent?.includes(itemLabel))
  expect(item).toBeTruthy()
  expect(item?.disabled).toBe(false)
  await act(async () => item?.click())
}

test('#7595 the Sketch file menu reviews new contour layers before writing a copy', async () => {
  workerMocks.sketchReport = async () => ({
    bytes: new Uint8Array([1, 2, 3]), notices: ['Sketch: network-contours-split-into-layers'],
  })
  await renderEditor(makeLinuxDesktop())
  const before = editor?.state.doc
  for (const label of ['取消', '继续导出']) {
    await clickFileMenuItem('文件菜单', '导出 Sketch（兼容格式）')
    const review = await vi.waitFor(() => {
      const dialog = document.querySelector<HTMLElement>('[data-testid="sketch-export-review"]')
      expect(dialog?.textContent).toContain('子图层')
      return dialog!
    })
    expect(review.textContent).not.toContain('network-contours')
    expect(download).not.toHaveBeenCalled()
    await act(async () => buttonsIn(review).find(button => button.textContent === label)!.click())
    expect(document.querySelector('[data-testid="sketch-export-review"]')).toBeNull()
    expect(editor?.state.doc).toBe(before)
  }
  expect(download).toHaveBeenCalledOnce()
})

test('#5142 Sketch layout duplicate Poppins-Regular export offers compatibility continuation, reviews dedupe notice, and exports without mutating source', async () => {
  const conflictMessage = 'unsupported lossless conversion: Conflicting embedded fonts share Sketch PostScript name `Poppins-Regular` [sketch-refusal:font-conflict]'
  const bakedArchive = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x53, 0x4b])
  let bakedCalls = 0
  workerMocks.sketchReport = async () => { throw new Error(conflictMessage) }
  workerMocks.sketchBaked = async () => {
    bakedCalls += 1
    return { bytes: bakedArchive, baked: 0, notices: ['Sketch: duplicate-embedded-font-dropped:Poppins-Regular'] }
  }

  await renderEditor(makeLinuxDesktop())
  const versionBefore = editor?.state.version

  await clickFileMenuItem('文件菜单', '导出 Sketch（兼容格式）')

  // Footer reports localized font conflict AND refusal dialog offers explicit continuation.
  await vi.waitFor(() => expect(footerText()).toContain('Poppins-Regular'))
  const refusalDialog = document.body.querySelector<HTMLElement>('[role="dialog"]')
  expect(refusalDialog).not.toBeNull()
  expect(refusalDialog?.textContent).toContain('Poppins-Regular')
  const confirmDedupe = buttonsIn(refusalDialog ?? document.body).find(btn => btn.textContent === '去重字体并继续导出')
  expect(confirmDedupe).toBeTruthy()
  expect(bakedCalls).toBe(0)

  // Confirming runs compatibility export, closes refusal dialog, and opens review dialog with localized dedupe notice.
  await act(async () => confirmDedupe?.click())
  await vi.waitFor(() => expect(bakedCalls).toBe(1))
  const reviewDialog = await vi.waitFor(() => {
    const el = document.body.querySelector<HTMLElement>('[data-testid="sketch-export-review"]')
    expect(el).not.toBeNull()
    return el
  })
  expect(document.body.querySelectorAll('[role="dialog"]')).toHaveLength(1)
  expect(reviewDialog?.textContent).toContain('Poppins-Regular')
  expect(reviewDialog?.textContent).toContain('自动合并去重')
  expect(reviewDialog?.textContent).not.toContain('duplicate-embedded-font-dropped')

  // Approving review delivers the .sketch file and keeps the source document untouched.
  const approveReview = buttonsIn(reviewDialog ?? document.body).find(btn => btn.textContent === '继续导出')
  expect(approveReview).toBeTruthy()
  await act(async () => approveReview?.click())
  await vi.waitFor(() => expect(vi.mocked(download)).toHaveBeenCalledOnce())
  expect(vi.mocked(download).mock.calls[0][0]).toMatch(/\.sketch$/)
  expect(footerText()).toContain('重复的内嵌字体已自动去重')
  expect(footerText()).not.toContain('0 处几何')
  expect(editor?.state.version).toBe(versionBefore)
})

test('#5142 cancelling the duplicate-font refusal choice dialog writes nothing and does not invoke compatibility export', async () => {
  let bakedCalls = 0
  workerMocks.sketchReport = async () => {
    throw new Error('unsupported lossless conversion: Conflicting embedded fonts share Sketch PostScript name `Poppins-Regular` [sketch-refusal:font-conflict]')
  }
  workerMocks.sketchBaked = async () => {
    bakedCalls += 1
    return { bytes: new Uint8Array([1, 2, 3]), baked: 0, notices: [] }
  }

  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  await renderEditor(makeLinuxDesktop())
  await clickFileMenuItem('File menu', 'Export Sketch (compatibility)')

  const refusalDialog = await vi.waitFor(() => {
    const el = document.body.querySelector<HTMLElement>('[role="dialog"]')
    expect(el).not.toBeNull()
    return el
  })
  expect(refusalDialog?.textContent).toContain('Deduplicate fonts and continue exporting')
  const cancelBtn = buttonsIn(refusalDialog ?? document.body).find(btn => btn.textContent === 'Cancel')
  expect(cancelBtn).toBeTruthy()
  await act(async () => cancelBtn?.click())

  expect(document.body.querySelector('[role="dialog"]')).toBeNull()
  expect(bakedCalls).toBe(0)
  expect(vi.mocked(download)).not.toHaveBeenCalled()
})

test('#5147 Linux Sketch and Figma menu "Import Sketch / FIG / SVG / PDF" and "Append" route through desktop openFileDialog, never hidden input', async () => {
  const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#ff0000"/></svg>')
  const openFileDialog = vi.fn<() => Promise<DesktopResult<DesktopOpenDialogResult>>>()
    .mockResolvedValueOnce({ status: 'ok', kind: 'import', displayName: 'android-icon.svg', bytes: svgBytes })
    .mockResolvedValueOnce({ status: 'cancelled' })
    .mockResolvedValueOnce({ status: 'cancelled' })
  const inputClick = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {})

  await renderEditor(makeLinuxDesktop({ openFileDialog }))

  // 1. Sketch layout routes import through the desktop bridge. The fixture
  // starts with an unsaved local document: respect the actual in-app leave
  // confirmation before replacing it with the imported SVG.
  const before = editor!.state.doc
  await clickFileMenuItem('文件菜单', '导入 Sketch / FIG / SVG / PDF')
  const leave = () => document.querySelector<HTMLElement>('[role="alertdialog"][aria-labelledby="desktop-unsaved-title"]')
  await settle(() => openFileDialog.mock.calls.length === 1 && !!leave())
  expect(editor?.state.doc.id).toBe(before.id)
  expect(editor?.state.doc.name).toBe(before.name)
  const discard = buttonsIn(leave()!).find(button => button.textContent === '不保存')
  expect(discard).toBeTruthy()
  await act(async () => discard!.click())
  await settle(() => openFileDialog.mock.calls.length === 1 && editor?.state.doc.name === 'android-icon')
  expect(openFileDialog).toHaveBeenCalledTimes(1)
  expect(inputClick).not.toHaveBeenCalled()
  expect(editor?.state.doc.name).toBe('android-icon')
  expect(Object.values(editor!.state.doc.nodes).some(n => n.fills.some(fill => fill.kind === 'solid' && fill.color.toLowerCase() === '#ff0000'))).toBe(true)

  // 2. Sketch layout: "追加到当前画布…" also routes through desktop openFileDialog.
  await clickFileMenuItem('文件菜单', '追加到当前画布…')
  await settle(() => openFileDialog.mock.calls.length === 2)
  expect(openFileDialog).toHaveBeenCalledTimes(2)
  expect(inputClick).not.toHaveBeenCalled()

  // 3. Figma layout: "导入 Sketch / FIG / SVG / PDF" also routes through desktop openFileDialog.
  await act(async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    for (let i = 0; i < 20; i++) await Promise.resolve()
  })
  await clickFileMenuItem('文件菜单', '导入 Sketch / FIG / SVG / PDF')
  await settle(() => openFileDialog.mock.calls.length === 3)
  expect(openFileDialog).toHaveBeenCalledTimes(3)
  expect(inputClick).not.toHaveBeenCalled()
})

test('#5147 falls back to hidden <input type="file"> when no desktop host bridge is present', async () => {
  const inputClick = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {})
  await renderEditor(undefined)

  await clickFileMenuItem('文件菜单', '导入 Sketch / FIG / SVG / PDF')
  expect(inputClick).toHaveBeenCalledTimes(1)
})

test('#5147 openAppImportDialog handles append of .fd (releasing grant) and rejects large-file append cleanly', async () => {
  const sample = blank('Part')
  const rect = node('rectangle', 0, 0, 20, 20)
  rect.fills = [paint('#00aa00')]
  sample.nodes[rect.id] = rect
  sample.pages[0].children = [rect.id]

  const releaseDocument = vi.fn(async () => ({ status: 'ok' as const }))
  const closeOrphanLargeResult = vi.fn()
  const importDesignFile = vi.fn(async (_file: File, _mode: 'open' | 'append') => true)
  const openHiddenFileInput = vi.fn()

  const fdDesktop = makeLinuxDesktop({
    releaseDocument,
    openFileDialog: vi.fn(async () => ({
      status: 'ok' as const,
      kind: 'fd' as const,
      handle: 'grant-1',
      displayName: 'part.fd',
      documentJson: JSON.stringify(sample),
    })),
  })

  const opened = await openAppImportDialog('append', {
    desktop: fdDesktop,
    desktopSession: undefined,
    locale: 'zh-CN',
    showHome: false,
    canStart: () => true,
    invalidateImports: () => {},
    openLocalDesign: async () => false,
    handleDelegatedNativeOpen: async () => false,
    importDesignFile,
    importImageFiles: async () => {},
    closeOrphanLargeResult,
    openHiddenFileInput,
    notifyCanvasRequired: () => {},
  })
  expect(opened).toBe(true)
  expect(releaseDocument).toHaveBeenCalledWith({ handle: 'grant-1', forget: true })
  expect(importDesignFile).toHaveBeenCalledOnce()
  const [importedFile, importedMode] = importDesignFile.mock.calls[0]
  expect(importedMode).toBe('append')
  expect(importedFile.name).toBe('part.json')
  expect(openHiddenFileInput).not.toHaveBeenCalled()

  // Large files cannot be appended; orphan session must be closed and explicit error thrown.
  const largeResult = { status: 'ok' as const, owner: 'o1', revision: 1 } as unknown as DesktopResult<import('./desktop').LargeDocumentStatus>
  const largeDesktop = makeLinuxDesktop({
    openFileDialog: vi.fn(async () => ({
      status: 'ok' as const,
      kind: 'large' as const,
      displayName: 'huge.sketch',
      large: largeResult,
    })),
  })
  await expect(openAppImportDialog('append', {
    desktop: largeDesktop,
    desktopSession: undefined,
    locale: 'en',
    showHome: false,
    canStart: () => true,
    invalidateImports: () => {},
    openLocalDesign: async () => false,
    handleDelegatedNativeOpen: async () => false,
    importDesignFile,
    importImageFiles: async () => {},
    closeOrphanLargeResult,
    openHiddenFileInput,
    notifyCanvasRequired: () => {},
  })).rejects.toThrow(/Large files cannot be appended/)
  expect(closeOrphanLargeResult).toHaveBeenCalledWith(largeResult)
})
