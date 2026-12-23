import { describe, expect, test } from 'vitest'
import { blank, defaultTextStyle, node } from './model'
import { replaceText, replaceTextRange } from './text'
import { importFigTextRuns } from './import-fig-text'
import { applyFigDocumentSemantics } from './import-fig-document'
import { indexSelection } from './commands/selection-command'
import { pluginDataExtension, readPluginData } from './plugins/rich-host/plugin-data'
import { parameterValues } from './plugins/rich-host/parameter-values'
import { pluginFetchHeaders } from './plugins/rich-host/network'

describe('round 9 fidelity and hot-path regressions', () => {
  test('replaceText uses the same right-biased run inheritance as replaceTextRange', () => {
    const a = node('text'), b = node('text')
    a.text = b.text = 'abcd'
    a.textRuns = b.textRuns = [{ start: 1, end: 2, weight: 700 }]
    replaceText(a, 'abXYcd')
    replaceTextRange(b, 2, 2, 'XY')
    expect(a.text).toBe('abXYcd')
    expect(a.textRuns).toEqual(b.textRuns)
  })

  test('FIG per-segment paragraph overrides and explicit NORMAL OpenType clears survive import', () => {
    const n = node('text')
    n.text = 'AB'
    n.textStyle = { ...defaultTextStyle(), align: 'center', paragraphSpacing: 2, paragraphIndent: 3 }
    const warnings = { add() {} }
    importFigTextRuns(n, {
      fontName: { family: 'Inter', style: 'Regular', postscript: 'Inter-Regular' },
      textData: {
        characters: 'AB', characterStyleIDs: [1, 1],
        styleOverrideTable: [{
          styleID: 1, textAlignHorizontal: 'RIGHT', paragraphSpacing: 4, paragraphIndent: 2,
          lineHeight: { units: 'RAW', value: 1.4 }, fontVariantNumericFigure: 'NORMAL',
        }],
      },
    }, warnings)
    expect(n.textRuns?.[0]).toMatchObject({ start: 0, end: 2, lineHeight: 1.4, features: [] })
    expect(n.textRuns?.[0].paragraph).toEqual({
      align: 'end', minimumLineHeight: 0, maximumLineHeight: 0, spacing: 4, indent: 2,
    })

    const inherited = node('text')
    inherited.text = 'AB'
    inherited.textStyle = { ...defaultTextStyle(), align: 'center', paragraphSpacing: 2, paragraphIndent: 3 }
    importFigTextRuns(inherited, {
      fontName: { family: 'Inter', style: 'Regular', postscript: 'Inter-Regular' },
      textData: {
        characters: 'AB', characterStyleIDs: [1, 1],
        styleOverrideTable: [{ styleID: 1, paragraphSpacing: 7 }],
      },
    }, warnings)
    expect(inherited.textRuns?.[0].paragraph).toEqual({
      align: 'center', minimumLineHeight: 0, maximumLineHeight: 0, spacing: 7, indent: 3,
    })
  })

  test('FIG shared text styles import vertical alignment, variation axes, OpenType features and baseline mode', () => {
    const doc = blank('Shared styles')
    const records = new Map<string, any>([[
      'style1',
      {
        type: 'TEXT', styleType: 'TEXT', name: 'Heading', fontSize: 20,
        lineHeight: { units: 'RAW', value: 1.5 },
        textAlignVertical: 'BOTTOM',
        fontVariantCaps: 'SMALL',
        toggledOffOTFeatures: ['LIGA'],
        fontVariations: [{ axisName: 'wdth', value: 80 }],
      },
    ]])
    applyFigDocumentSemantics(doc, records, new Map([['style1', 'S1']]), () => '', {
      toPaint: () => undefined,
      effectsOf: () => [],
      strokesOf: () => [],
      fallbackName: 'Doc',
    }, { add() {} })
    const value = doc.designSystem?.styles.S1.value as Record<string, unknown>
    expect(value.verticalAlign).toBe('bottom')
    expect(value.variations).toEqual([{ tag: 'wdth', value: 80 }])
    expect(value.features).toEqual(expect.arrayContaining(['smcp', '-liga']))
    expect(value.lineHeight).toBe(1.5)
    expect(value.lineBoxBaseline).toBe('figma-pixel-leading')
  })

  test('single-selection index ordering does not traverse the page tree', () => {
    const doc = blank('Index')
    const a = node('rectangle', 0, 0, 10, 10)
    doc.nodes[a.id] = a
    const page = doc.pages[0]
    const parents = new Map([[a.id, page.id]])
    Object.defineProperty(page, 'children', {
      configurable: true,
      get() { throw new Error('single-selection index walked the page tree') },
    })
    expect(indexSelection(doc, [a.id], true, parents).ids).toEqual([a.id])
  })

  test('plugin data replacement keeps valid page export settings and prunes missing pages', () => {
    const doc = blank('Plugin data')
    const pageId = doc.pages[0].id
    const executed = pluginDataExtension.execute(doc, {
      json: JSON.stringify({
        pageExportSettings: {
          [pageId]: [{ id: 'x', format: 'png', scale: 1, suffix: '' }],
          missing: [{ id: 'y', format: 'png', scale: 1, suffix: '' }],
        },
      }),
    }, { pageId, selection: [], createdIds: [] })
    expect(executed).toEqual({ namespace: 'design.futureox/plugin-data' })
    expect(readPluginData(doc).pageExportSettings).toEqual({
      [pageId]: [{ id: 'x', format: 'png', scale: 1, suffix: '' }],
    })
  })

  test('plugin parameter values bound top-level strings and keep header validation structured', () => {
    expect(() => parameterValues({ text: 'x'.repeat(16_385) } as any)).toThrow()
    expect(pluginFetchHeaders({ 'X-Test': 'ok', 'Transfer-Encoding': 'chunked', Origin: 'null' }))
      .toEqual({ 'x-test': 'ok' })
    expect(() => pluginFetchHeaders({ 'bad name': 'x' })).toThrow(/fetch header is invalid/)
    expect(() => pluginFetchHeaders({ 'x-test': 'bad\u0000value' })).toThrow(/fetch header is invalid/)
    const headers: Record<string, string> = {}
    for (let i = 0; i < 20; i++) headers[`x-${i}`] = String(i)
    expect(Object.keys(pluginFetchHeaders(headers))).toHaveLength(20)
    expect(() => pluginFetchHeaders({ ...headers, 'x-20': '20' })).toThrow(/at most 20 headers/)
  })
})
