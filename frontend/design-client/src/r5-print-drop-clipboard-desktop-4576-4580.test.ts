// @vitest-environment jsdom
import { describe, expect, test, vi } from 'vitest'
import { buildPrintableHtmlDocument, DEFAULT_PAGE_SETUP, toDesktopPrintRequest } from './print-setup'
import { extractInlineSvg } from './clipboard-adapter'
import { appendDroppedFiles } from './append-drop-files'
import { Editor } from './engine'
import { blank, node } from './model'
import { DesktopSession } from './desktop-session'
import type { DesktopBridge, DesktopFile, WorkspaceOpened } from './desktop'
import { localHomeMetaStore } from './local-home-meta'

describe('PR 3 regressions (#4576, #4577, #4578, #4580)', () => {
  test('#4576 buildPrintableHtmlDocument avoids double custom scaling and splits >200% cleanly', () => {
    const sheets = [{
      id: 'sheet-a',
      title: 'https://example.com/sheet',
      pageName: 'Page 1',
      width: 96,
      height: 192,
      dataUrl: 'data:image/png;base64,AAAA',
    }]
    const setup85 = { ...DEFAULT_PAGE_SETUP, marginsMm: { ...DEFAULT_PAGE_SETUP.marginsMm }, scaleMode: 'custom' as const, scalePercent: 85 }
    const html85 = buildPrintableHtmlDocument(sheets, setup85, 'https://example.com/doc')
    expect(html85).toContain('width:25.40mm;height:50.80mm;')
    expect(html85).not.toContain('width:81.6px')
    expect(toDesktopPrintRequest(setup85, { mode: 'pdf', html: html85, filename: 'doc.pdf' }).scaleFactor).toBe(85)

    const setup300 = { ...DEFAULT_PAGE_SETUP, marginsMm: { ...DEFAULT_PAGE_SETUP.marginsMm }, scaleMode: 'custom' as const, scalePercent: 300 }
    const html300 = buildPrintableHtmlDocument(sheets, setup300, 'Doc 300')
    expect(html300).toContain('width:38.10mm;height:76.20mm;')
    expect(toDesktopPrintRequest(setup300, { mode: 'pdf', html: html300, filename: 'doc.pdf' }).scaleFactor).toBe(200)
  })

  test('#4577 extractInlineSvg ignores decorative svg inside webpage prose but keeps standalone icon wrapper', () => {
    const prose = '<article><p>Some rich copied article text with an icon</p><svg viewBox="0 0 16 16"><rect width="16" height="16"/></svg></article>'
    expect(extractInlineSvg(prose)).toBeNull()

    const icon = '<div class="icon"><svg viewBox="0 0 16 16"><rect width="16" height="16"/></svg></div>'
    expect(extractInlineSvg(icon)).toContain('<svg')
  })

  test('#4577 multi-file canvas drop nests all dropped files into the target frame', async () => {
    const doc = blank()
    const frame = node('frame', 100, 100, 300, 300)
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]
    const editor = new Editor(doc)
    const files = [
      new File([new Uint8Array([1])], 'a.png', { type: 'image/png' }),
      new File([new Uint8Array([2])], 'b.png', { type: 'image/png' }),
      new File([new Uint8Array([3])], 'c.png', { type: 'image/png' }),
    ]
    const result = await appendDroppedFiles(
      editor,
      files,
      { x: 120, y: 120 },
      async () => ({ uri: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', width: 200, height: 100 }),
    )
    expect(result.status).toBe('committed')
    expect(editor.state.doc.nodes[frame.id].children.length).toBe(3)
  })

  test('#4578 noteWorkspaceLease(true) clears workspaceWriteBlocked so writes resume', async () => {
    const editor = new Editor(blank())
    const commit = vi.fn(async ({ expectedRevision }: { expectedRevision: number | null }) => ({
      status: 'ok' as const,
      id: editor.state.doc.id,
      name: editor.state.doc.name,
      revision: (expectedRevision ?? 0) + 1,
      hash: 'h1',
      updatedAt: Date.now(),
      deleted: false,
    }))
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
        list: async () => ({ status: 'ok' as const, documents: [] }),
        open: async () => ({ status: 'cancelled' as const }),
        commit,
        trash: async () => ({ status: 'cancelled' as const }),
        purge: async () => ({ status: 'cancelled' as const }),
        revisions: async () => ({ status: 'cancelled' as const }),
        restore: async () => ({ status: 'cancelled' as const }),
      },
    } as unknown as DesktopBridge
    const session = new DesktopSession(bridge, editor, async () => 'discard')
    await session.start()
    session.noteWorkspaceLease(false)
    expect(session.status.workspaceObserver).toBe(true)
    session.noteWorkspaceLease(true)
    expect(session.status.workspaceObserver).toBe(false)
    editor.change('Add rect', draft => {
      const r = node('rectangle', 10, 10, 40, 40)
      draft.nodes[r.id] = r
      draft.pages[0].children.push(r.id)
    })
    const saved = await session.save()
    expect(saved).toBe(true)
    expect(commit).toHaveBeenCalled()
    session.dispose()
  })

  test('#4580 per-tab readonly persists across tab switch, recovery triggers onPendingOpened, and localHomeMetaStore tracks formats', async () => {
    const docA = blank('Locked A')
    const docB = blank('Writable B')
    const docRecovered = blank('Recovered')
    const workspaceStore = new Map<string, WorkspaceOpened>([
      [docA.id, { id: docA.id, name: docA.name, revision: 1, hash: 'ha', updatedAt: 1, deleted: false, documentJson: JSON.stringify(docA) }],
      [docB.id, { id: docB.id, name: docB.name, revision: 1, hash: 'hb', updatedAt: 2, deleted: false, documentJson: JSON.stringify(docB) }],
    ])
    const editor = new Editor(blank())
    let openCalls = 0
    const bridge = {
      version: 1 as const,
      setDirty: async () => {},
      onCommand: () => () => {},
      onCloseRequested: () => () => {},
      respondToClose: async () => ({ accepted: true }),
      readRecovery: async () => ({
        status: 'ok' as const,
        recoveryHandle: 'rec-1',
        displayName: 'Recovered.fd',
        documentJson: JSON.stringify(docRecovered),
      }),
      acceptRecovery: async () => ({ status: 'ok' as const }),
      writeRecovery: async () => ({ status: 'ok' as const }),
      clearRecovery: async () => ({ status: 'ok' as const }),
      openDocument: async (): Promise<{ status: 'ok' } & DesktopFile> => {
        openCalls += 1
        return {
          status: 'ok',
          handle: 'handle-a',
          displayName: 'LockedA.fd',
          documentJson: JSON.stringify(docA),
          readonly: true,
        }
      },
      acceptDocument: async () => ({ status: 'ok' as const }),
      saveDocument: async () => ({ status: 'cancelled' as const }),
      source: {
        save: async () => ({ status: 'ok' as const, displayName: 'LockedA.fd', hash: 'h2' }),
        open: async () => ({
          status: 'ok' as const,
          handle: 'handle-a-reverted',
          displayName: 'LockedA.fd',
          documentJson: JSON.stringify(docA),
          readonly: true,
        }),
        reveal: async () => ({ status: 'ok' as const }),
      },
      workspace: {
        list: async () => ({ status: 'ok' as const, documents: [] }),
        head: async ({ id }: { id: string }) => {
          if (id === docA.id && openCalls === 1) {
            return { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'not found' }
          }
          const found = workspaceStore.get(id)
          return found ? { status: 'ok' as const, ...found } : { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'not found' }
        },
        open: async ({ id }: { id: string }) => {
          const found = workspaceStore.get(id)
          return found ? { status: 'ok' as const, ...found } : { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'not found' }
        },
        commit: async ({ documentJson, expectedRevision }: { documentJson: string; expectedRevision: number | null }) => {
          const parsed = JSON.parse(documentJson)
          const revision = (expectedRevision ?? 0) + 1
          workspaceStore.set(parsed.id, { id: parsed.id, name: parsed.name, revision, hash: `h-${revision}`, updatedAt: Date.now(), deleted: false, documentJson })
          return { status: 'ok' as const, id: parsed.id, name: parsed.name, revision, hash: `h-${revision}`, updatedAt: Date.now(), deleted: false }
        },
        trash: async () => ({ status: 'cancelled' as const }),
        purge: async () => ({ status: 'cancelled' as const }),
        revisions: async () => ({ status: 'cancelled' as const }),
        restore: async () => ({ status: 'cancelled' as const }),
      },
    } as unknown as DesktopBridge

    const session = new DesktopSession(bridge, editor, async () => 'discard')
    const onPendingOpened = vi.fn()
    await session.start(onPendingOpened)
    // Recovery startup must notify caller so LocalHome closes cleanly.
    expect(onPendingOpened).toHaveBeenCalledTimes(1)

    // Open readonly .fd, switch to writable tab B, then switch back to tab A -> readonly must persist.
    expect(await session.open()).toBe(true)
    expect(session.status.fileReadonly).toBe(true)
    expect(await session.openWorkspaceAndWait(docB.id)).toBe(true)
    expect(session.status.fileReadonly).toBe(false)
    expect(await session.openWorkspaceAndWait(docA.id)).toBe(true)
    expect(session.status.fileReadonly).toBe(true)

    // Revert must preserve readonly restriction.
    expect(await session.revert()).toBe(true)
    expect(session.status.fileReadonly).toBe(true)
    session.dispose()

    // localHomeMetaStore tracks imported format metadata.
    localHomeMetaStore.setEntryFormat('imported-fig-1', 'fig')
    expect(localHomeMetaStore.getSnapshot().formats['imported-fig-1']).toBe('fig')
  })
})
