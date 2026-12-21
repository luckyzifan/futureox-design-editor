// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useFileBackedSource } from './document-capacity'
import { saveSingleExportBytes } from './export-delivery'
import { applyFigDocumentSemantics, importFigVariableNodes } from './import-fig-document'
import { blank, node } from './model'

describe('#4650 desktop archive save delivery and FIG variable/component-set parity', () => {
  const originalDesktop = (window as unknown as { coreDesktop?: unknown }).coreDesktop

  afterEach(() => {
    ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = originalDesktop
  })

  it('routes raw archive bytes through desktop saveExportFile and surfaces cancel/error honestly', async () => {
    const saveExportFile = vi
      .fn()
      .mockResolvedValueOnce({ status: 'cancelled', saved: false, cancelled: true })
      .mockResolvedValueOnce({ status: 'error', code: 'EXPORT_SAVE_REJECTED', message: 'The export exceeds the 512 MiB desktop limit.' })
      .mockResolvedValueOnce({ status: 'ok', saved: true, displayName: 'Draw.fig', revealToken: 'tok-1' })
    ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = { version: 1, saveExportFile }

    const payload = new Uint8Array([0x50, 0x4b, 0x03, 0x04])
    const cancelled = await saveSingleExportBytes('Draw.fig', payload, { locale: 'en' })
    expect(cancelled).toEqual({ status: 'cancelled', saved: false, cancelled: true })

    const failed = await saveSingleExportBytes('Draw.fig', payload, { locale: 'en' })
    expect(failed).toEqual({ status: 'error', saved: false, message: 'The export exceeds the 512 MiB desktop limit.' })

    const saved = await saveSingleExportBytes('Draw.fig', payload, { locale: 'en' })
    expect(saved).toMatchObject({ status: 'ok', saved: true, displayName: 'Draw.fig', usedNativeDialog: true, revealToken: 'tok-1' })
    expect(saveExportFile).toHaveBeenCalledTimes(3)
    expect(saveExportFile.mock.calls[0][0].bytes).toBe(payload)
  })

  it('merges duplicate external VARIABLE_SET snapshots without dropping modes or spamming warnings and disambiguates colliding names', () => {
    const doc = blank('Vars')
    const records = new Map<string, Record<string, any>>([
      ['20:143', {
        type: 'VARIABLE_SET', name: 'Colors', key: 'shared-colors', version: '7003:1088',
        sourceLibraryKey: 'lk-a',
        variableSetModes: [
          { id: { sessionID: 1, localID: 0 }, name: 'Light' },
          { id: { sessionID: 1, localID: 1 }, name: 'Dark' },
          { id: { sessionID: 1, localID: 2 }, name: 'Slides-Light' },
        ],
      }],
      ['46:8945', {
        type: 'VARIABLE_SET', name: 'Colors', key: 'shared-colors', version: '3800:892',
        sourceLibraryKey: 'lk-a',
        variableSetModes: [
          { id: { sessionID: 1, localID: 0 }, name: 'Light' },
          { id: { sessionID: 1, localID: 1 }, name: 'Dark' },
          { id: { sessionID: 1, localID: 3 }, name: 'Flides-Light' },
        ],
      }],
      ['20:739', {
        type: 'VARIABLE_SET', name: 'Typography', key: 'typo-a', version: '10:1',
        sourceLibraryKey: 'lk-a',
        variableSetModes: [{ id: { sessionID: 2, localID: 0 }, name: 'Mode 1' }],
      }],
      ['20:741', {
        type: 'VARIABLE_SET', name: 'Typography', key: 'typo-b', version: '10:1',
        sourceLibraryKey: 'lk-b',
        variableSetModes: [{ id: { sessionID: 3, localID: 0 }, name: 'Mode 1' }],
      }],
    ])
    importFigVariableNodes(doc, records)
    const cols = doc.designSystem!.collections
    expect(cols['shared-colors'].modes).toEqual(['Light', 'Dark', 'Slides-Light', 'Flides-Light'])
    expect(cols['typo-a'].name).toBe('Typography')
    expect(cols['typo-b'].name).toBe('Typography (2)')
    const notes = (doc.designSystem?.sketchContainers?.figDocument as { notes?: string[] } | undefined)?.notes ?? []
    expect(notes.filter(n => n.includes('was defined more than once'))).toEqual([])
  })

  it('promotes COMPONENT_SET when variants omit an optional axis present on sibling variants', () => {
    const doc = blank('Icons')
    const setNode = node('frame', 0, 0, 120, 40)
    setNode.name = 'Icons'
    const v1 = node('frame', 0, 0, 24, 24)
    v1.name = 'Property 1=Menu'
    v1.component = { variants: {}, properties: {} }
    const v2 = node('frame', 32, 0, 24, 24)
    v2.name = 'Property 1=Search, Property 2=Active'
    v2.component = { variants: {}, properties: {} }
    setNode.children = [v1.id, v2.id]
    doc.nodes[setNode.id] = setNode
    doc.nodes[v1.id] = v1
    doc.nodes[v2.id] = v2
    doc.pages[0].children = [setNode.id]

    const records = new Map<string, Record<string, any>>([
      ['0:0', { type: 'DOCUMENT', guid: { sessionID: 0, localID: 0 } }],
      ['20:6085', { type: 'COMPONENT_SET', name: 'Icons', guid: { sessionID: 20, localID: 6085 } }],
      ['20:6086', { type: 'SYMBOL', name: v1.name, guid: { sessionID: 20, localID: 6086 } }],
      ['20:6087', { type: 'SYMBOL', name: v2.name, guid: { sessionID: 20, localID: 6087 } }],
    ])
    const ids = new Map<string, string>([
      ['20:6085', setNode.id],
      ['20:6086', v1.id],
      ['20:6087', v2.id],
    ])
    const warnings = new Set<string>()
    const guid = (v: unknown) => {
      const g = v as { sessionID?: number; localID?: number } | undefined
      return `${g?.sessionID ?? 0}:${g?.localID ?? 0}`
    }
    applyFigDocumentSemantics(
      doc,
      records,
      ids,
      guid,
      { toPaint: () => undefined, effectsOf: () => [], strokesOf: () => [], fallbackName: 'Icons' },
      warnings,
    )
    expect(doc.nodes[setNode.id].componentSet).toBe(true)
    expect(doc.nodes[v1.id].component?.variants).toEqual({ 'Property 1': 'Menu', 'Property 2': 'Default' })
    expect(doc.nodes[v2.id].component?.variants).toEqual({ 'Property 1': 'Search', 'Property 2': 'Active' })
    expect([...warnings].filter(w => w.includes('kept as a frame'))).toEqual([])
  })

  it('mirrors host-owned useFileBackedSource so large .sketch files enter disk-backed opening before 300+ MiB JSON hydration', () => {
    const mib = 1024 * 1024
    const allowance = 512 * mib
    for (const [ext, size, expected] of [
      ['.json', 512 * mib, false],
      ['.json', 512 * mib + 1, true],
      ['.sketch', 40 * mib, false],
      ['.sketch', 109 * mib, false],
      ['.sketch', 114 * mib, true],
      ['.sketch', 228 * mib, true],
      ['.fig', 228 * mib, false],
      ['', 228 * mib, false],
    ] as const) {
      expect(useFileBackedSource(ext, size, allowance)).toBe(expected)
    }
    // Scales proportionally with smaller host-pinned allowances (e.g. 16 MiB memory -> 2 MiB allowance).
    expect(useFileBackedSource('.sketch', 400 * 1024, 2 * mib)).toBe(false)
    expect(useFileBackedSource('.sketch', 500 * 1024, 2 * mib)).toBe(true)
  })
})
