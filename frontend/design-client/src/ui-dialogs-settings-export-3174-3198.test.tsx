// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { AllAssetsExport } from './AllAssetsExport'
import { DocumentHistoryDialog } from './DocumentHistoryDialog'
import { Editor } from './engine'
import { figmaKernelStatusBottom } from './figma-toolbar-layout'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'
import { PrintDialog } from './PrintDialog'
import { translateProfessional } from './professional-dialog-messages'
import { SettingsDialog } from './SettingsDialog'
import { resolveShortcut } from './shortcut-profiles'
import { ViewControls } from './ViewControls'

const srcDir = path.dirname(fileURLToPath(import.meta.url))
const readCss = (name: string) => readFileSync(path.join(srcDir, name), 'utf8')

describe('Batch 4 UI, CSS, dialog, keyboard & shortcut regressions (#3174–#3198)', () => {
  test('#3175 Sketch Mac ⇧⌘D duplicates behind and ⌃⇧D refreshes data; Windows uses Ctrl+Shift+D / Ctrl+Alt+Shift+D', () => {
    const base = { key: 'D', code: 'KeyD', repeat: false, isComposing: false, defaultPrevented: false }
    expect(resolveShortcut({ ...base, metaKey: true, ctrlKey: false, altKey: false, shiftKey: true },
      { profile: 'sketch-like', platform: 'mac', desktop: true, uiMode: 'sketch' })?.command).toBe('duplicate-behind')
    expect(resolveShortcut({ ...base, metaKey: false, ctrlKey: true, altKey: false, shiftKey: true },
      { profile: 'sketch-like', platform: 'mac', desktop: true, uiMode: 'sketch' })?.command).toBe('sketch-refresh-data')
    expect(resolveShortcut({ ...base, metaKey: false, ctrlKey: true, altKey: false, shiftKey: true },
      { profile: 'sketch-like', platform: 'windows', desktop: true, uiMode: 'sketch' })?.command).toBe('duplicate-behind')
    expect(resolveShortcut({ ...base, metaKey: false, ctrlKey: true, altKey: true, shiftKey: true },
      { profile: 'sketch-like', platform: 'windows', desktop: true, uiMode: 'sketch' })?.command).toBe('sketch-refresh-data')
  })

  test('#3178 desktop conflict banner English catalog covers all four banners and actions', () => {
    for (const zh of [
      '此文件为只读或已锁定，不能修改。可另存为副本。',
      '磁盘上的文件已变更。重新加载会放弃当前未保存的修改，或另存为副本。',
      '另一个窗口正在编辑此设计。当前为只读，可重新加载或接管编辑。',
      '源文件已在磁盘上变更。请重新打开，或另存为副本。',
      '重新加载',
      '重新打开',
      '接管编辑',
    ]) {
      const en = translateProfessional(zh, 'en')
      expect(en).not.toBe(zh)
      expect(/[\u4e00-\u9fff]/.test(en)).toBe(false)
    }
    const styles = readCss('styles.css')
    expect(styles).toContain('.desktop-conflict-stack')
    expect(styles).toContain('flex-direction: column')
  })

  test('#3186 settings-content catch-all preserves .primary accent styling', () => {
    const css = readCss('settings-dialog.css')
    expect(css).toContain('.settings-content button:not(.agent-connection-action):not(.primary)')
    expect(css).toContain('.settings-content button.primary')
  })

  test('#3187 layout-flow and figma-type-align-row wrap cleanly with property captions', () => {
    const styles = readCss('styles.css')
    const figmaCss = readCss('figma-editor-workspace.css')
    expect(styles).toMatch(/\.layout-flow\s*\{[^}]*flex-wrap:\s*wrap/)
    expect(figmaCss).toMatch(/\.figma-type-align-row\s*\{[^}]*flex-wrap:\s*wrap/)
    expect(figmaCss).toMatch(/\.figma-type-align-row:has\(\.property-control-caption\) > \.menu-select-trigger\s*\{[^}]*flex:\s*1 1 100%/)
  })

  test('#3189 sketch-dialog-actions wraps buttons cleanly on narrow English dialogs', () => {
    const css = readCss('frame-presets.css')
    expect(css).toMatch(/\.sketch-dialog-actions\s*\{[^}]*flex-wrap:\s*wrap/)
  })

  test('#3190 sketch replacement select[size] keeps auto height and 112px min-height', () => {
    const css = readCss('modal-system.css')
    expect(css).toMatch(/\.frame-preset-panel\.sketch-replacement-panel select\[size\][^\{]*\{[^}]*height:\s*auto;[^}]*min-height:\s*112px;/)
  })

  test('#3191 annotation-meta, annotation-pin-*, and category color chip CSS rules exist', () => {
    const styles = readCss('styles.css')
    expect(styles).toContain('.annotation-category-badge > i')
    expect(styles).toContain('.annotation-meta')
    expect(styles).toContain('.annotation-pin-toggles')
    expect(styles).toContain('.annotation-pin-option')
    expect(styles).toContain('.annotation-pin-chip')
  })

  test('#3195 command-search dialog max-height accounts for backdrop vertical padding', () => {
    const css = readCss('command-search.css')
    expect(css).toContain('calc(100dvh - 12vh - 48px)')
    expect(css).toContain('calc(100dvh - 10vh - 48px)')
  })

  test('#3196 dialog-list grows cleanly inside .dialog-body instead of collapsing below one row', () => {
    const css = readCss('modal-system.css')
    expect(css).toMatch(/\.dialog-list\s*\{[^}]*flex:\s*1 1 auto;[^}]*min-height:\s*160px;[^}]*max-height:\s*none;/)
  })

  test('#3197 PDF frames list removes nested max-height scroll trap', () => {
    const css = readCss('export-frames-pdf.css')
    const block = css.match(/\.export-frames-pdf-dialog \.pdf-frames-list\s*\{[^}]*\}/)?.[0] ?? ''
    expect(block).not.toContain('max-height: 240px')
    expect(block).not.toContain('overflow: auto')
  })

  test('#3198 figmaKernelStatusBottom lifts status pill above overlapping zoom capsule at 1000x640 while keeping 1440x860 unchanged', () => {
    const wideCanvas = { left: 240, top: 40, right: 1200, bottom: 860, width: 960, height: 820 }
    const wideCapsule = { left: 680, right: 810, top: 760, bottom: 796 }
    const wideHelp = { left: 1156, right: 1188, top: 816, bottom: 848 }
    expect(figmaKernelStatusBottom(wideCanvas, 150, [wideCapsule, wideHelp])).toBe(78)

    const narrowCanvas = { left: 240, top: 40, right: 760, bottom: 640, width: 520, height: 600 }
    const narrowCapsule = { left: 620, right: 708, top: 546, bottom: 582 }
    const narrowHelp = { left: 716, right: 748, top: 554, bottom: 586 }
    const lifted = figmaKernelStatusBottom(narrowCanvas, 150, [narrowCapsule, narrowHelp])
    expect(lifted).toBeGreaterThanOrEqual(102)
    expect(narrowCanvas.bottom - lifted).toBeLessThanOrEqual(narrowCapsule.top - 8)
    expect(narrowCanvas.bottom - lifted).toBeLessThanOrEqual(narrowHelp.top - 8)

    const figmaCss = readCss('figma-editor-workspace.css')
    expect(figmaCss).toContain('--figma-kernel-status-bottom')
  })
})

describe('Batch 4 mounted interactive regressions (#3174, #3179, #3181, #3182, #3185)', () => {
  let mount: HTMLDivElement
  let canvas: HTMLDivElement
  let root: Root
  let editor: Editor

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    localStorage.clear()
    interfacePreference.reset()
    mount = document.createElement('div')
    document.body.append(mount)
    canvas = document.createElement('div')
    canvas.tabIndex = 0
    canvas.dataset.testid = 'canvas'
    document.body.append(canvas)
    root = createRoot(mount)
    const doc = blank('Batch4')
    const frame = node('frame', 0, 0, 200, 160)
    frame.name = 'Card'
    frame.exportSettings = [
      { id: 'exp-ok', format: 'png', scale: 1, suffix: '' },
      { id: 'exp-fail', format: 'svg', scale: 1, suffix: '-v' },
    ]
    doc.nodes[frame.id] = frame
    doc.pages[0].children.push(frame.id)
    editor = new Editor(doc)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    editor.dispose()
    interfacePreference.reset()
    vi.restoreAllMocks()
    mount.remove()
    canvas.remove()
    delete (window as any).coreDesktop
    vi.unstubAllGlobals()
  })

  test('#3174 Sketch Layers tab stays valid after Restore Defaults and falls back cleanly if uiMode switches away', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    await act(async () => { root.render(<SettingsDialog editor={editor} onClose={() => {}} />) })

    const layersTab = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
      .find(el => el.textContent?.includes('图层'))
    expect(layersTab).toBeTruthy()
    await act(async () => { layersTab!.click() })
    expect(layersTab!.getAttribute('aria-selected')).toBe('true')

    const restoreBtn = [...document.querySelectorAll<HTMLButtonElement>('button')]
      .find(el => el.textContent === '恢复偏好默认值')!
    await act(async () => { restoreBtn.click() })

    // Sketch layout is preserved while open and exactly one tab + visible tabpanel stay active.
    expect(interfacePreference.getSnapshot().uiMode).toBe('sketch')
    expect(document.querySelectorAll('[role="tab"][aria-selected="true"]').length).toBe(1)
    expect(document.querySelectorAll('[role="tabpanel"]:not([hidden])').length).toBe(1)

    // External switch to Figma while Layers tab was active falls back to a valid tab & panel.
    await act(async () => { interfacePreference.set({ uiMode: 'figma' }) })
    expect(document.querySelectorAll('[role="tab"][aria-selected="true"]').length).toBe(1)
    expect(document.querySelectorAll('[role="tabpanel"]:not([hidden])').length).toBe(1)
  })

  test('#3179 PrintDialog renders status note inside footer and removes nested print-sheet-list maxHeight', async () => {
    interfacePreference.set({ locale: 'en', uiMode: 'figma' })
    const stubRender = vi.fn().mockResolvedValue('data:image/png;base64,AA==')
    await act(async () => {
      root.render(<PrintDialog editor={editor} initialMode="print" onClose={() => {}} renderSheet={stubRender} />)
    })
    const sheetList = document.querySelector<HTMLElement>('.print-sheet-list')!
    expect(sheetList).not.toBeNull()
    expect(sheetList.style.maxHeight).toBe('')
    expect(sheetList.style.overflowY).toBe('')

    // Clicking Print without desktop bridge produces a status note inside .dialog-footer (not buried in .dialog-body).
    const printBtn = [...document.querySelectorAll<HTMLButtonElement>('.dialog-footer button')]
      .find(b => /Print/i.test(b.textContent ?? ''))!
    await act(async () => { printBtn.click() })
    const footerStatus = document.querySelector('.dialog-footer [data-testid="print-dialog-status"]')
    expect(footerStatus).not.toBeNull()
    expect(document.querySelector('.dialog-body [data-testid="print-dialog-status"]')).toBeNull()
  })

  test('#3181 successful encodes still need a folder write receipt', async () => {
    const exportAssetsDirectory = vi.fn()
      .mockResolvedValueOnce({ status: 'cancelled' })
      .mockResolvedValueOnce({ status: 'ok', count: 2, displayName: 'Output' })
    ;(window as any).coreDesktop = { version: 1, exportAssetsDirectory }
    const encode = vi.fn().mockResolvedValue({ bytes: new Uint8Array([1, 2, 3]), width: 200, height: 160 })
    await act(async () => { root.render(<AllAssetsExport editor={editor} encode={encode} />) })
    const button = () => [...mount.querySelectorAll('button')].find(el => el.textContent?.includes('导出到文件夹'))!
    const status = () => mount.querySelector('[role="status"]')?.textContent
    const chooseFolder = async (calls: number) => {
      await act(async () => {
        button().click()
        // The two SHA-256 digests may finish after React's first update.
        await vi.waitFor(() => expect(exportAssetsDirectory).toHaveBeenCalledTimes(calls))
      })
    }
    await chooseFolder(1)
    expect(exportAssetsDirectory.mock.calls[0][0].entries).toHaveLength(2)
    expect(status()).toContain('未写入任何文件')
    await chooseFolder(2)
    expect(status()).toContain('已导出 2 个文件到「Output」')
  })

  test('#3181 exportToFolder reports each failed preset and keeps a mixed folder batch atomic', async () => {
    const exportAssetsDirectory = vi.fn().mockResolvedValue({ status: 'ok', count: 1, displayName: 'OutDir' })
    ;(window as any).coreDesktop = { version: 1, exportAssetsDirectory }
    const encode = vi.fn().mockImplementation(async (task: { format: string }) => {
      if (task.format === 'svg') throw new Error('svg encode boom')
      return { bytes: new Uint8Array([137, 80, 78, 71]), width: 200, height: 160 }
    })

    await act(async () => { root.render(<AllAssetsExport editor={editor} encode={encode} />) })
    const folderBtn = [...document.querySelectorAll<HTMLButtonElement>('button')]
      .find(b => /导出到文件夹|Export to folder/.test(b.textContent ?? ''))
    expect(folderBtn).toBeTruthy()
    await act(async () => { folderBtn!.click() })

    await vi.waitFor(() => {
      const statusText = mount.querySelector('[role="status"]')?.textContent ?? ''
      expect(statusText).toContain('未写入任何文件')
      expect(statusText).toContain('1 个预设失败')
      expect(statusText).toContain('已生成 1 个')
    })
    expect(exportAssetsDirectory).not.toHaveBeenCalled()

    // When all presets fail, exportAssetsDirectory is skipped and explicit failure feedback is shown.
    exportAssetsDirectory.mockClear()
    const failAll = vi.fn().mockRejectedValue(new Error('all failed'))
    await act(async () => { root.render(<AllAssetsExport editor={editor} encode={failAll} />) })
    const folderBtn2 = [...document.querySelectorAll<HTMLButtonElement>('button')]
      .find(b => /导出到文件夹|Export to folder/.test(b.textContent ?? ''))!
    await act(async () => { folderBtn2.click() })
    await vi.waitFor(() => {
      const statusText = document.querySelector('[role="status"]')?.textContent ?? ''
      expect(statusText).toContain('未写入任何文件')
      expect(statusText).toContain('2 个预设失败')
    })
    expect(exportAssetsDirectory).not.toHaveBeenCalled()
  })

  test('#3181 exportToFolder stops delivery (0 exportAssetsDirectory calls) when cancelled after preset 1 encodes while preset 2 is still in flight', async () => {
    const exportAssetsDirectory = vi.fn().mockResolvedValue({ status: 'ok', count: 1, displayName: 'OutDir' })
    ;(window as any).coreDesktop = { version: 1, exportAssetsDirectory }
    let secondStarted!: () => void
    const secondReady = new Promise<void>(resolve => { secondStarted = resolve })
    let releaseSecond!: (value: { bytes: Uint8Array; width: number; height: number }) => void
    const secondPending = new Promise<{ bytes: Uint8Array; width: number; height: number }>(resolve => {
      releaseSecond = resolve
    })
    const encode = vi.fn().mockImplementation(async (task: { format: string }) => {
      if (task.format === 'png') {
        return { bytes: new Uint8Array([137, 80, 78, 71]), width: 200, height: 160 }
      }
      secondStarted()
      return secondPending
    })

    await act(async () => { root.render(<AllAssetsExport editor={editor} encode={encode} />) })
    const folderBtn = [...document.querySelectorAll<HTMLButtonElement>('button')]
      .find(b => /导出到文件夹|Export to folder/.test(b.textContent ?? ''))!
    expect(folderBtn).toBeTruthy()
    await act(async () => { folderBtn.click() })

    // Wait until preset 1 finished and preset 2 is actively in flight.
    await act(async () => { await secondReady })
    await vi.waitFor(() => {
      const cancelBtn = [...document.querySelectorAll<HTMLButtonElement>('button')]
        .find(b => /取消导出|Cancel export/.test(b.textContent ?? ''))
      expect(cancelBtn).toBeTruthy()
    })

    // Click Cancel while preset 2 is still encoding.
    const cancelBtn = [...document.querySelectorAll<HTMLButtonElement>('button')]
      .find(b => /取消导出|Cancel export/.test(b.textContent ?? ''))!
    await act(async () => { cancelBtn.click() })

    // Even if preset 2 finishes late with bytes after abort, delivery must stop and NEVER call exportAssetsDirectory.
    await act(async () => {
      releaseSecond({ bytes: new Uint8Array([60, 115, 118, 103, 62]), width: 200, height: 160 })
      await Promise.resolve()
      await Promise.resolve()
    })
    await vi.waitFor(() => {
      expect(folderBtn.disabled).toBe(false)
    })
    expect(exportAssetsDirectory).toHaveBeenCalledTimes(0)
    expect(document.querySelector('[role="status"]')?.textContent ?? '').toMatch(/取消|cancelled/i)
  })

  test('#3181 exportToFolder stops delivery (0 exportAssetsDirectory calls) when document switches mid-batch after preset 1 encodes', async () => {
    const exportAssetsDirectory = vi.fn().mockResolvedValue({ status: 'ok', count: 1, displayName: 'OutDir' })
    ;(window as any).coreDesktop = { version: 1, exportAssetsDirectory }
    let secondStarted!: () => void
    const secondReady = new Promise<void>(resolve => { secondStarted = resolve })
    let releaseSecond!: (value: { bytes: Uint8Array; width: number; height: number }) => void
    const secondPending = new Promise<{ bytes: Uint8Array; width: number; height: number }>(resolve => {
      releaseSecond = resolve
    })
    const encode = vi.fn().mockImplementation(async (task: { format: string }) => {
      if (task.format === 'png') {
        return { bytes: new Uint8Array([137, 80, 78, 71]), width: 200, height: 160 }
      }
      secondStarted()
      return secondPending
    })

    await act(async () => { root.render(<AllAssetsExport editor={editor} encode={encode} />) })
    const folderBtn = [...document.querySelectorAll<HTMLButtonElement>('button')]
      .find(b => /导出到文件夹|Export to folder/.test(b.textContent ?? ''))!
    await act(async () => { folderBtn.click() })

    // Wait until preset 1 finished and preset 2 is actively in flight.
    await act(async () => { await secondReady })

    // Switch to another document (advancing editor.sessionGeneration and doc.id) mid-batch.
    const otherDoc = blank('OtherDoc')
    otherDoc.schemaVersion = 10
    const otherFrame = node('frame', 0, 0, 100, 100)
    otherFrame.name = 'OtherCard'
    otherFrame.exportSettings = [{ id: 'other-png', format: 'png', scale: 1, suffix: '' }]
    otherDoc.nodes[otherFrame.id] = otherFrame
    otherDoc.pages[0].children.push(otherFrame.id)
    await act(async () => { editor.load(otherDoc) })

    // Even if preset 2 resolves late after document switch, exportAssetsDirectory must NEVER be called.
    await act(async () => {
      releaseSecond({ bytes: new Uint8Array([60, 115, 118, 103, 62]), width: 200, height: 160 })
      await Promise.resolve()
      await Promise.resolve()
    })
    await vi.waitFor(() => {
      const btn = [...document.querySelectorAll<HTMLButtonElement>('button')]
        .find(b => /导出到文件夹|Export to folder/.test(b.textContent ?? ''))!
      expect(btn.disabled).toBe(false)
    })
    expect(exportAssetsDirectory).toHaveBeenCalledTimes(0)
  })

  test('#3182 DocumentHistoryDialog restore confirmation isolates revision list and binds aria-describedby', async () => {
    const historyApi = await import('./document-history')
    vi.spyOn(historyApi, 'createDocumentHistory').mockReturnValue({
      route: 'local',
      list: async () => ({
        entries: [
          { revision: 2, createdAt: Date.now() - 1000, summary: 'v2' },
          { revision: 1, createdAt: Date.now() - 2000, summary: 'v1' },
        ],
        hasMore: false,
      }),
      load: async (_id: string, rev: number) => ({ document: editor.state.doc, revision: rev }),
      restore: async () => ({ restored: true, document: editor.state.doc, revision: 3, adopted: true }),
    } as never)
    await act(async () => {
      root.render(
        <DocumentHistoryDialog
          documentId={editor.state.doc.id}
          documentName="Batch4"
          unsaved
          onLocalAdopt={() => true}
          onClose={() => {}}
        />,
      )
    })
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    const restoreButtons = [...document.querySelectorAll<HTMLButtonElement>('button')]
      .filter(b => b.getAttribute('aria-label')?.includes('恢复版本'))
    expect(restoreButtons.length).toBeGreaterThanOrEqual(2)

    // #5739: the head revision is already current, so restoring it is refused
    // up front by disabling its restore button.
    expect(restoreButtons[0].disabled).toBe(true)

    await act(async () => { restoreButtons[1].focus(); restoreButtons[1].click() })
    const alertDialog = document.querySelector<HTMLElement>('[role="alertdialog"]')!
    expect(alertDialog).not.toBeNull()
    const describedBy = alertDialog.getAttribute('aria-describedby')
    expect(describedBy).toBeTruthy()
    const bodyEl = document.getElementById(describedBy!)
    expect(bodyEl?.textContent).toMatch(/1/)

    const listSection = document.querySelector<HTMLElement>('[aria-label="历史版本列表"]')!
    expect(listSection.getAttribute('aria-hidden')).toBe('true')
    expect(listSection.hasAttribute('inert')).toBe(true)
    expect(restoreButtons.every(b => b.disabled)).toBe(true)

    const [cancel, confirm] = alertDialog.querySelectorAll('button')
    expect(document.activeElement).toBe(cancel)
    await act(async () => { confirm.focus(); confirm.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })) })
    expect(document.activeElement).toBe(cancel)
    await act(async () => { cancel.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true })) })
    expect(document.activeElement).toBe(confirm)

    // Attempting to click another revision's restore button cannot retarget pending revision.
    await act(async () => { restoreButtons[0].click() })
    expect(document.getElementById(describedBy!)?.textContent).toMatch(/1/)

    await act(async () => { confirm.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
    expect(listSection.hasAttribute('inert')).toBe(false)
    expect(document.activeElement).toBe(restoreButtons[1])
  })

  test('#3185 ViewControls zoom spinbutton handles Escape cleanly without leaking focus to canvas and steps on ArrowUp/Down', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    await act(async () => {
      root.render(<ViewControls editor={editor} size={{ width: 1200, height: 800 }} fit={() => {}} />)
    })
    const details = mount.querySelector<HTMLDetailsElement>('details.view-menu')!
    const summary = details.querySelector<HTMLElement>('summary')!
    const body = details.querySelector<HTMLElement>('.view-menu-body')!
    expect(summary.getAttribute('aria-haspopup')).toBe('dialog')

    await act(async () => {
      details.open = true
      details.dispatchEvent(new window.Event('toggle'))
    })
    expect(body.getAttribute('role')).toBe('dialog')

    const spin = body.querySelector<HTMLInputElement>('input[role="spinbutton"]')!
    expect(document.activeElement).toBe(spin)
    const beforeZoom = editor.state.view.zoom

    // ArrowUp inside spinbutton must step zoom, NOT hijack focus to another menu button!
    await act(async () => {
      spin.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }))
    })
    expect(document.activeElement).toBe(spin)
    expect(editor.state.view.zoom).toBeGreaterThan(beforeZoom)

    // Escape inside spinbutton must close the menu and return focus to summary (never canvas)!
    await act(async () => {
      spin.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(details.open).toBe(false)
    expect(document.activeElement).toBe(summary)
    expect(document.activeElement).not.toBe(canvas)
  })
})
