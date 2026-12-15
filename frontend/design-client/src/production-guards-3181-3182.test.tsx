// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { AllAssetsExport } from './AllAssetsExport'
import { DocumentHistoryDialog } from './DocumentHistoryDialog'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'

describe('History and export confirmation (#3181, #3182)', () => {
  let dom: any
  let mount: HTMLDivElement
  let root: Root
  let editor: Editor

  beforeEach(() => {
    dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
    for (const name of [
      'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
      'HTMLSelectElement', 'HTMLDetailsElement', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent',
      'StorageEvent', 'localStorage', 'DOMRect',
    ]) {
      vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
    }
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    localStorage.clear()
    interfacePreference.reset()
    mount = document.createElement('div')
    document.body.append(mount)
    root = createRoot(mount)
    const doc = blank('Guard checks')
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
    dom.window.close()
    vi.unstubAllGlobals()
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

  test('#3181 exportToFolder reports zero files written on mixed and total failures', async () => {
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

    const status = () => document.querySelector('[role="status"]')?.textContent ?? ''
    await vi.waitFor(() => expect(status()).toContain('未写入任何文件'))
    expect(exportAssetsDirectory).not.toHaveBeenCalled()
    expect(status()).toContain('1 个预设失败')
    expect(status()).toContain('已生成 1 个')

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
          documentName="Guard checks"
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

    await act(async () => { restoreButtons[0].focus(); restoreButtons[0].click() })
    const alertDialog = document.querySelector<HTMLElement>('[role="alertdialog"]')!
    expect(alertDialog).not.toBeNull()
    const describedBy = alertDialog.getAttribute('aria-describedby')
    expect(describedBy).toBeTruthy()
    const bodyEl = document.getElementById(describedBy!)
    expect(bodyEl?.textContent).toMatch(/2/)

    const listSection = document.querySelector<HTMLElement>('[aria-label="历史版本列表"]')!
    expect(listSection.getAttribute('aria-hidden')).toBe('true')
    expect(restoreButtons.every(b => b.disabled)).toBe(true)

    expect(listSection.hasAttribute('inert')).toBe(true)
    const [cancel, confirm] = alertDialog.querySelectorAll('button')
    expect(document.activeElement).toBe(cancel)
    await act(async () => { confirm.focus(); confirm.dispatchEvent(new KeyboardEvent('keydown', {key: 'Tab', bubbles: true, cancelable: true})) })
    expect(document.activeElement).toBe(cancel)
    await act(async () => { cancel.dispatchEvent(new KeyboardEvent('keydown', {key: 'Tab', shiftKey: true, bubbles: true, cancelable: true})) })
    expect(document.activeElement).toBe(confirm)

    // Attempting to click another revision's restore button cannot retarget pending revision.
    await act(async () => { restoreButtons[1].click() })
    expect(document.getElementById(describedBy!)?.textContent).toMatch(/2/)
    await act(async () => { confirm.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true, cancelable: true})) })
    expect(listSection.hasAttribute('inert')).toBe(false)
    expect(document.activeElement).toBe(restoreButtons[0])
  })

})
