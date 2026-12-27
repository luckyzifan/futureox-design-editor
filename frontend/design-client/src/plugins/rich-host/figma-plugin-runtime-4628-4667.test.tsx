import { readFileSync } from 'node:fs'
import { strToU8, zipSync } from 'fflate'
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DesktopBridge } from '../../desktop'
import { emptySystem } from '../../design-system'
import { Editor } from '../../engine'
import { interfacePreference } from '../../interface-preference'
import { encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, paint, stroke } from '../../model'
import { PluginPanel } from '../PluginPanel'
import { availableFontEntries } from './figma-font-catalog'
import { openPlugin, pluginBundleFromZip } from './index'
import { PLUGIN_LIMITS } from './limits'
import { parseFontStyle } from './system-font-style'

const editors: Editor[] = []
function makeEditor(doc = blank('Plugin runtime 4628-4667')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
})

async function zipBundle(name: string, main: string, ui = '<!doctype html><p>UI</p>') {
  return pluginBundleFromZip(zipSync({
    'manifest.json': strToU8(JSON.stringify({
      name,
      id: `test.${name.toLowerCase().replace(/[^a-z0-9]+/g, '.')}`,
      api: '1.0.0',
      main: 'code.js',
      ui: 'ui.html',
      editorType: ['figma'],
    })),
    'code.js': strToU8(main),
    'ui.html': strToU8(ui),
  }))
}

const interBytes = readFileSync(new URL('../../../public/fonts/inter/Inter-Regular.ttf', import.meta.url)).toString('base64')
const notoBytes = readFileSync(new URL('../../../public/fonts/NotoSansSC.ttf', import.meta.url)).toString('base64')

describe('Figma plugin runtime regressions (#4628-#4667)', () => {
  it('#4628: Easing Gradients detects linear gradient fill, updates self-locked preview clone, applies eased stops, and still rejects pre-existing user-locked nodes', async () => {
    const doc = blank('Easing Gradients')
    const ellipse = node('ellipse', 20, 30, 120, 120)
    ellipse.name = 'Ellipse 1'
    const linear = paint('#ff0000', 'linear')
    linear.stops = [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }]
    ellipse.fills = [linear]
    const preLocked = { ...node('rectangle', 200, 30, 80, 80), locked: true, name: 'User Locked' }
    doc.nodes[ellipse.id] = ellipse
    doc.nodes[preLocked.id] = preLocked
    doc.pages[0].children.push(ellipse.id, preLocked.id)
    const editor = makeEditor(doc)
    editor.select([ellipse.id])

    const posted: unknown[] = []
    const bundle = await zipBundle('Easing Gradients', `
      figma.showUI(__html__, { width: 280, height: 388 })
      let selectionRef = null
      let cloneRef = null
      function isGradientFillWithMultipleStops(fill) {
        return 'gradientStops' in fill && fill && fill.gradientStops && fill.gradientStops.length > 1
      }
      function updateGradientFill(target, steps) {
        const fills = target.fills
        const next = fills.map(fill => {
          if (!isGradientFillWithMultipleStops(fill)) return fill
          const stops = []
          for (let i = 0; i <= steps; i++) {
            const t = i / steps
            // Include tiny IEEE-754 overshoot like chroma-js/easing-coordinates.
            const pos = i === steps ? 1 + 1e-12 : t
            stops.push({
              position: pos,
              color: { r: Math.max(0, 1 - t), g: 0, b: Math.min(1, t + 1e-13), a: 1 },
            })
          }
          return Object.assign({}, fill, { gradientStops: stops })
        })
        target.fills = next
      }
      const sel = figma.currentPage.selection
      const valid = sel.length === 1 && 'fills' in sel[0] && sel[0].fills.some(isGradientFillWithMultipleStops)
      if (valid) {
        selectionRef = sel[0]
        cloneRef = selectionRef.clone()
        selectionRef.locked = true
        selectionRef.visible = false
        cloneRef.locked = true
        updateGradientFill(cloneRef, 4)
      }
      figma.ui.postMessage({ type: 'UPDATE_SELECTION_STATE', selectionState: valid ? 'VALID' : 'INVALID_TYPE' })
      figma.ui.onmessage = msg => {
        if (msg.type === 'UPDATE_FROM_UI') {
          selectionRef.locked = true
          selectionRef.visible = false
          cloneRef.locked = true
          updateGradientFill(cloneRef, msg.steps)
          figma.ui.postMessage({ type: 'PREVIEW_UPDATED', stopCount: cloneRef.fills[0].gradientStops.length })
        }
        if (msg.type === 'APPLY_EASING_FUNCTION') {
          selectionRef.setRelaunchData({ ReapplyEasing: 'Re-applies gradient easing' })
          selectionRef.setPluginData('easing-gradients-v2-data', JSON.stringify({ steps: msg.steps }))
          updateGradientFill(selectionRef, msg.steps)
          selectionRef.locked = false
          selectionRef.visible = true
          cloneRef.remove()
          figma.closePlugin('applied')
        }
      }
    `)

    const run = await openPlugin(editor, bundle, { onPostMessage: msg => posted.push(msg) })
    expect(posted[0]).toEqual({ type: 'UPDATE_SELECTION_STATE', selectionState: 'VALID' })

    // Turn 2: UI sends debounced UPDATE_FROM_UI while selectionRef & cloneRef are self-locked.
    await run.deliver({ type: 'UPDATE_FROM_UI', steps: 6 })
    expect(posted[1]).toEqual({ type: 'PREVIEW_UPDATED', stopCount: 7 })

    // Turn 3: User clicks Apply -> updates locked selectionRef, unlocks + shows, deletes locked cloneRef.
    await run.deliver({ type: 'APPLY_EASING_FUNCTION', steps: 8 })
    expect(run.closed).toBe(true)
    const updated = editor.authoredDocument.nodes[ellipse.id]
    expect(updated.locked).toBe(false)
    expect(updated.visible).toBe(true)
    expect(updated.fills[0].kind).toBe('linear')
    expect(updated.fills[0].stops).toHaveLength(9)
    expect(Object.keys(editor.authoredDocument.nodes)).toEqual([ellipse.id, preLocked.id])

    // Pre-existing user-locked node MUST STILL reject with locked_node.
    editor.select([preLocked.id])
    const lockAttempt = await zipBundle('UserLockCheck', `
      const target = figma.currentPage.selection[0]
      target.locked = true
      target.name = 'Should fail'
      figma.closePlugin()
    `)
    await expect(openPlugin(editor, lockAttempt)).rejects.toMatchObject({ code: 'locked_node' })
  })

  it('#4632: implements figma.getSelectionColors() and reports missing figma.* API names instead of bare not a function', async () => {
    const doc = blank('Selection Colors 4632')
    doc.schemaVersion = 6
    const system = (doc.designSystem = emptySystem())
    system.styles['paint-brand'] = {
      name: 'Brand/Blue',
      kind: 'paint',
      value: [paint('#0d99ff')],
    }
    const frame = node('frame', 0, 0, 200, 200)
    frame.fills = [paint('#ffffff')]
    const styled = node('rectangle', 10, 10, 40, 40)
    styled.styleRefs = { fills: 'paint-brand' }
    styled.fills = [paint('#0d99ff')]
    const direct = node('rectangle', 60, 10, 40, 40)
    const hiddenFill = paint('#999999')
    hiddenFill.visible = false
    direct.fills = [paint('#ff0000'), hiddenFill]
    direct.strokes = [stroke('#00ff00', 2)]
    const dup = node('ellipse', 110, 10, 40, 40)
    dup.fills = [paint('#ff0000')]
    frame.children.push(styled.id, direct.id, dup.id)
    for (const item of [frame, styled, direct, dup]) doc.nodes[item.id] = item
    doc.pages[0].children.push(frame.id)
    const editor = makeEditor(doc)
    editor.select([frame.id])

    const reports: unknown[] = []
    const bundle = await zipBundle('IconifyProbe', `
      const result = figma.getSelectionColors()
      figma.ui.postMessage({
        paints: result.paints.map(p => p.type + ':' + Math.round(p.color.r * 255) + ',' + Math.round(p.color.g * 255) + ',' + Math.round(p.color.b * 255)),
        styles: result.styles.map(s => s.id + ':' + s.name),
        featureDetect: 'nonExistentFutureApi' in figma,
        typeofMissing: typeof figma.nonExistentFutureApi,
      })
      figma.closePlugin()
    `)
    const run = await openPlugin(editor, bundle, { onPostMessage: msg => reports.push(msg) })
    run.close()
    expect(reports[0]).toEqual({
      paints: ['SOLID:255,255,255', 'SOLID:255,0,0', 'SOLID:0,255,0'],
      styles: ['paint-brand:Brand/Blue'],
      featureDetect: false,
      typeofMissing: 'undefined',
    })

    // Calling a truly missing figma.* method must name the API instead of bare "not a function".
    const missingApiBundle = await zipBundle('MissingApi', `
      figma.nonExistentFutureApi()
    `)
    await expect(openPlugin(editor, missingApiBundle)).rejects.toMatchObject({
      code: 'unsupported_api',
      message: expect.stringContaining('figma.nonExistentFutureApi is not a function'),
    })
  })

  it('#4635: availableFontEntries groups same-family styles contiguously and parseFontStyle accepts Book/Plain/Roman/Heavy', () => {
    const entries = availableFontEntries(
      { docRoboto: { family: 'Roboto' } },
      [
        { id: 'inter-reg', family: 'Inter', style: 'Regular', index: 0, weight: 400, italic: false },
        { id: 'roboto-bold', family: 'Roboto', style: 'Bold', index: 0, weight: 700, italic: false },
        { id: 'inter-bold', family: 'Inter', style: 'Bold', index: 0, weight: 700, italic: false },
      ],
    )
    // Verify every family appears as a single contiguous run (no split family blocks).
    const seenFamilies = new Set<string>()
    let prev = ''
    for (const entry of entries) {
      const fam = entry.fontName.family
      if (fam !== prev) {
        expect(seenFamilies.has(fam)).toBe(false)
        seenFamilies.add(fam)
        prev = fam
      }
    }
    expect(entries.filter(e => e.fontName.family === 'Roboto').map(e => e.fontName.style)).toEqual(['Regular', 'Italic', 'Bold'])
    expect(entries.filter(e => e.fontName.family === 'Inter').map(e => e.fontName.style)).toEqual(['Regular', 'Bold'])
    expect(parseFontStyle('Book')).toEqual({ weight: 400, italic: false })
    expect(parseFontStyle('Plain')).toEqual({ weight: 400, italic: false })
    expect(parseFontStyle('Roman')).toEqual({ weight: 400, italic: false })
    expect(parseFontStyle('Heavy')).toEqual({ weight: 900, italic: false })
  })

  it('Refs #4637: figma.getLocalPaintStyles preserves grouped and flat style names verbatim and applies fillStyleId cleanly', async () => {
    const doc = blank('Navigator Styles')
    doc.schemaVersion = 6
    const system = (doc.designSystem = emptySystem())
    system.styles['s-grouped'] = { name: 'Brand/Primary', kind: 'paint', value: [paint('#0d99ff')] }
    system.styles['s-flat'] = { name: '矩形', kind: 'paint', value: [paint('#ff6600')] }
    const rect = node('rectangle', 0, 0, 100, 100)
    doc.nodes[rect.id] = rect
    doc.pages[0].children.push(rect.id)
    const editor = makeEditor(doc)
    editor.select([rect.id])

    const posted: unknown[] = []
    const bundle = await zipBundle('NavigatorProbe', `
      figma.showUI(__html__, { width: 400, height: 250 })
      const styles = figma.getLocalPaintStyles()
      figma.ui.postMessage({ names: styles.map(s => s.name), ids: styles.map(s => s.id) })
      figma.ui.onmessage = msg => {
        if (msg.type === 'apply-styles') {
          figma.currentPage.selection[0].fillStyleId = msg.styleId
          figma.closePlugin('applied')
        }
      }
    `)
    const run = await openPlugin(editor, bundle, { onPostMessage: msg => posted.push(msg) })
    expect(posted[0]).toEqual({ names: ['Brand/Primary', '矩形'], ids: ['s-grouped', 's-flat'] })
    await run.deliver({ type: 'apply-styles', styleId: 's-grouped' })
    expect(editor.authoredDocument.nodes[rect.id].styleRefs?.fills).toBe('s-grouped')
  })

  it('#4652: GridGen-style bulk table creation with leaf resize and multi-weight Roboto completes quickly on a large document', async () => {
    const doc = blank('UI-Kit-Italia Large Doc')
    for (let i = 0; i < 400; i++) {
      const bg = node('rectangle', (i % 20) * 50, Math.floor(i / 20) * 50, 40, 40)
      doc.nodes[bg.id] = bg
      doc.pages[0].children.push(bg.id)
    }
    const editor = makeEditor(doc)
    const robotoFaces = [
      { id: 'sys-roboto-regular', family: 'Roboto', style: 'Regular', index: 0, weight: 400, italic: false },
      { id: 'sys-roboto-bold', family: 'Roboto', style: 'Bold', index: 0, weight: 700, italic: false },
    ]
    const systemFonts = {
      list: async () => robotoFaces,
      read: async (req: { id: string }) => {
        const face = robotoFaces.find(f => f.id === req.id)!
        return { face, data: face.id === 'sys-roboto-bold' ? notoBytes : interBytes }
      },
    }
    const bundle = await zipBundle('GridGen', `
      figma.showUI(__html__, { width: 400, height: 500 })
      figma.ui.onmessage = async msg => {
        if (msg.type !== 'CREATE') return
        const rows = []
        for (let i = 0; i < 12; i++) {
          const r = figma.createRectangle()
          r.resize(1000, 30)
          r.y = i * 30
          rows.push(r)
        }
        const rowGroup = figma.group(rows, figma.currentPage)
        const lines = []
        for (let i = 0; i < 15; i++) {
          const l = figma.createLine()
          l.resize(1000, 0)
          l.y = i * 30
          lines.push(l)
        }
        const lineGroup = figma.group(lines, figma.currentPage)
        const texts = []
        for (let i = 0; i < 120; i++) {
          const t = figma.createText()
          t.x = (i % 10) * 100
          t.y = Math.floor(i / 10) * 30
          texts.push(t)
        }
        const textGroup = figma.group(texts, figma.currentPage)
        await Promise.all([
          figma.loadFontAsync({ family: 'Roboto', style: 'Regular' }),
          figma.loadFontAsync({ family: 'Roboto', style: 'Bold' }),
        ])
        for (let i = 0; i < texts.length; i++) {
          texts[i].fontName = { family: 'Roboto', style: i < 10 ? 'Bold' : 'Regular' }
          texts[i].characters = i < 10 ? 'HEADER' : 'Sample'
          texts[i].resize(90, 20)
        }
        const table = figma.group([rowGroup, lineGroup, textGroup], figma.currentPage)
        table.name = 'Table'
        figma.currentPage.selection = [table]
        figma.closePlugin('generated')
      }
    `)
    const started = performance.now()
    const run = await openPlugin(editor, bundle, { systemFonts })
    await run.deliver({ type: 'CREATE' })
    const elapsedMs = performance.now() - started
    expect(run.closed).toBe(true)
    expect(run.closeMessage).toBe('generated')
    expect(elapsedMs).toBeLessThan(PLUGIN_LIMITS.runtimeMs)
    expect(Object.values(editor.authoredDocument.nodes).some(n => n.name === 'Table')).toBe(true)
  })

  it('#4664: selection and viewport reveal flush do NOT write preloaded fonts into FD until an authored edit occurs', async () => {
    const doc = blank('Include Zoom Only')
    const frame = node('frame', 40, 60, 320, 240)
    frame.name = 'Artboard 1'
    doc.nodes[frame.id] = frame
    doc.pages[0].children.push(frame.id)
    const editor = makeEditor(doc)
    const beforeBytes = encodeDocumentBinary(editor.authoredDocument)

    const interFace = { id: 'sys-inter-regular', family: 'Inter', style: 'Regular', index: 0, weight: 400, italic: false }
    const systemFonts = {
      list: async () => [interFace],
      read: async () => ({ face: interFace, data: interBytes }),
    }
    const bundle = await zipBundle('IncludeZoom', `
      figma.showUI(__html__, { width: 320, height: 400 })
      const ready = figma.loadFontAsync({ family: 'Inter', style: 'Regular' })
      figma.ui.onmessage = async msg => {
        await ready
        if (msg.type === 'zoom-to') {
          const target = figma.getNodeById(msg.id)
          figma.currentPage.selection = [target]
          figma.viewport.scrollAndZoomIntoView([target])
        } else if (msg.type === 'annotate') {
          const t = figma.createText()
          t.fontName = { family: 'Inter', style: 'Regular' }
          t.characters = 'Focus order 1'
          figma.closePlugin('annotated')
        }
      }
    `)
    const run = await openPlugin(editor, bundle, { systemFonts })
    // 1. Zoom + select only: selection updates, FD stays byte-identical with 0 fonts and no undo entry.
    await run.deliver({ type: 'zoom-to', id: frame.id })
    expect(editor.state.selection).toEqual([frame.id])
    expect(Object.keys(editor.authoredDocument.fonts ?? {})).toHaveLength(0)
    expect(editor.canUndo).toBe(false)
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)

    // 2. Subsequent text creation DOES embed the preloaded Inter font cleanly.
    await run.deliver({ type: 'annotate' })
    expect(run.closed).toBe(true)
    expect(Object.keys(editor.authoredDocument.fonts ?? {}).length).toBeGreaterThan(0)
    expect(editor.canUndo).toBe(true)
  })

  it('#4667: loadFontAsync loads multiple weights of both variable (Roboto Mono Regular + Bold) and static (Roboto Regular + Medium) fonts', async () => {
    const editor = makeEditor(blank('Kaleidocode Fonts'))
    const faces = [
      // Single variable font face for Roboto Mono (like RobotoMono-VariableFont_wght.ttf on Linux).
      { id: 'var-roboto-mono', family: 'Roboto Mono', style: 'Regular', index: 0, weight: 400, italic: false },
      // Separate static font faces for Roboto.
      { id: 'static-roboto-reg', family: 'Roboto', style: 'Regular', index: 0, weight: 400, italic: false },
      { id: 'static-roboto-med', family: 'Roboto', style: 'Medium', index: 0, weight: 500, italic: false },
    ]
    const readCounts = new Map<string, number>()
    const systemFonts = {
      list: async () => faces,
      read: async (req: { id: string }) => {
        readCounts.set(req.id, (readCounts.get(req.id) ?? 0) + 1)
        const face = faces.find(f => f.id === req.id)!
        return { face, data: req.id === 'static-roboto-med' ? notoBytes : interBytes }
      },
    }
    const bundle = await zipBundle('Kaleidocode', `
      ;(async () => {
        const toLoad = [
          { family: 'Roboto', style: 'Regular' },
          { family: 'Roboto', style: 'Medium' },
          { family: 'Roboto Mono', style: 'Regular' },
          { family: 'Roboto Mono', style: 'Bold' },
        ]
        for (const font of toLoad) await figma.loadFontAsync(font)
        const monoBold = figma.createText()
        monoBold.name = 'MonoBold'
        monoBold.fontName = { family: 'Roboto Mono', style: 'Bold' }
        monoBold.characters = 'const theme = "Nord"'
        const robotoMed = figma.createText()
        robotoMed.name = 'RobotoMed'
        robotoMed.fontName = { family: 'Roboto', style: 'Medium' }
        robotoMed.characters = 'Dark Default'
        figma.closePlugin('themes-generated')
      })()
    `)
    const run = await openPlugin(editor, bundle, { systemFonts })
    expect(run.closed).toBe(true)
    expect(run.closeMessage).toBe('themes-generated')
    // Variable font face is read from disk only once even across Regular + Bold loads.
    expect(readCounts.get('var-roboto-mono')).toBe(1)
    // Static family reads both Regular and Medium faces.
    expect(readCounts.get('static-roboto-reg')).toBe(1)
    expect(readCounts.get('static-roboto-med')).toBe(1)
    const nodes = Object.values(editor.authoredDocument.nodes)
    const monoNode = nodes.find(n => n.name === 'MonoBold')!
    const medNode = nodes.find(n => n.name === 'RobotoMed')!
    expect(monoNode.textStyle?.weight).toBe(700)
    expect(medNode.textStyle?.weight).toBe(500)
  })

  it('#4780: hidden image-only UI round-trips blob extraction bytes, creates a palette and closes, while abort cancels a UI wait', async () => {
    const editor = makeEditor(blank('Dominant Color 4780'))
    const uiStates: Array<{ html: string; visible: boolean }> = []
    const posted: Array<{ type?: string; bytes?: Uint8Array }> = []
    const bundle = await zipBundle('Dominant Color Toolkit', `
      figma.showUI(__html__, { visible: false })
      const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
      figma.ui.postMessage({ type: 'extract', bytes })
      figma.ui.onmessage = msg => {
        if (msg.type === 'colors') {
          const palette = figma.createFrame()
          palette.name = 'Palette'
          figma.closePlugin('Palette generated')
        }
      }
    `, '<p>Dominant Color</p>')
    const run = await openPlugin(editor, bundle, {
      onUi: ui => { uiStates.push({ html: ui.html, visible: ui.visible }) },
      onPostMessage: message => { posted.push(message as { type?: string; bytes?: Uint8Array }) },
    })
    expect(run.closed).toBe(false)
    expect(uiStates.at(-1)).toMatchObject({ visible: false })
    const extract = posted[0]
    expect(extract?.type).toBe('extract')
    expect(extract?.bytes).toBeInstanceOf(Uint8Array)
    expect(Array.from(extract?.bytes ?? [])).toEqual([137, 80, 78, 71, 13, 10, 26, 10])

    await run.deliver({ type: 'colors', colors: ['#112233'] })
    expect(run.closed).toBe(true)
    expect(run.closeMessage).toBe('Palette generated')
    expect(Object.values(editor.authoredDocument.nodes).some(node => node.name === 'Palette')).toBe(true)

    const abort = new AbortController()
    const waiting = await openPlugin(editor, bundle, {
      signal: abort.signal,
      onUi: () => {},
      onPostMessage: () => {},
    })
    expect(waiting.closed).toBe(false)
    abort.abort()
    await vi.waitFor(() => {
      expect(() => waiting.deliver({ type: 'colors', colors: [] })).toThrowError(/plugin_closed|finished/)
    })
  })
})

describe('PluginPanel regressions (#4629, #4631, #4633, #4634, #4651)', () => {
  it('propagates themeColors, localizes >512 KiB UI error, surfaces download/network notices after close, and Stop always closes UI & re-enables load buttons', async () => {
    const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
    for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent']) {
      vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name as 'document'])
    }
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const { createRoot } = await import('react-dom/client')
    const mount = document.createElement('div')
    document.body.append(mount)
    const root = createRoot(mount)
    const editor = makeEditor(blank('PluginPanel Regressions'))
    const grant = '00000000-0000-4000-8000-000000004651'
    const manifestText = JSON.stringify({
      name: 'Themer', id: 'local.themer', api: '1.0.0', main: 'code.js', ui: 'ui.html', editorType: ['figma'],
    })
    const opened: unknown[] = []
    let closeUiCalls = 0
    const pick = vi.fn(async () => ({ status: 'cancelled' as const }))
    let noticeListener: ((notice: { kind: 'network-blocked' | 'download-saved' | 'download-cancelled' | 'download-rejected'; filename?: string }) => void) | null = null
    let uiCode = `figma.showUI(__html__, { themeColors: true, width: 240, height: 312 })`
    const desktop = {
      plugins: {
        list: async () => ({ status: 'ok' as const, plugins: [{ grant, manifestText }] }),
        read: async () => ({ status: 'ok' as const, files: { 'code.js': uiCode, 'ui.html': '<p>Themer</p>' } }),
        pick,
        pickArchive: async () => ({ status: 'cancelled' as const }),
        openUi: async (request: unknown) => { opened.push(request); return { status: 'ok' as const } },
        postUi: async () => ({ status: 'ok' as const }),
        closeUi: async () => { closeUiCalls += 1; return { status: 'ok' as const } },
        resizeUi: async () => ({ status: 'ok' as const }),
        setUiVisible: async () => ({ status: 'ok' as const }),
        onUiMessage: () => () => {},
        onUiClosed: () => () => {},
        onUiNotice: (cb: NonNullable<typeof noticeListener>) => {
          noticeListener = cb
          return () => { if (noticeListener === cb) noticeListener = null }
        },
        onLaunch: () => () => {},
      },
    } as unknown as DesktopBridge

    try {
      interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
      await act(async () => { root.render(<PluginPanel editor={editor} desktop={desktop} onClose={() => {}} />) })
      await vi.waitFor(() => expect(document.body.textContent).toContain('Themer'))

      // 1. Launch plugin with themeColors: true (#4633).
      const runBtn = [...document.querySelectorAll('button')].find(b => b.textContent === '运行')!
      await act(async () => { runBtn.click() })
      await vi.waitFor(() => expect(opened).toHaveLength(1))
      expect(opened[0]).toMatchObject({ width: 240, height: 312, themeColors: true })

      // 2. Host network-blocked notice renders clear localized warning (#4634/#4635).
      await act(async () => { noticeListener?.({ kind: 'network-blocked' }) })
      expect(document.body.textContent).toContain('本机离线沙箱策略已阻止插件界面访问外部网络资源。')

      // 3. Click Stop plugin (#4651): closes UI window, clears desktopUi status, re-enables Load buttons.
      const stopBtn = [...document.querySelectorAll('button')].find(b => b.textContent === '停止插件') as HTMLButtonElement
      const loadFolderBtn = [...document.querySelectorAll('button')].find(b => b.textContent === '加载插件文件夹…') as HTMLButtonElement
      expect(loadFolderBtn.disabled).toBe(false)
      const activeCloseCalls = closeUiCalls
      await act(async () => { loadFolderBtn.click() })
      expect(pick).toHaveBeenCalledOnce()
      expect(closeUiCalls).toBe(activeCloseCalls)
      expect(stopBtn.disabled).toBe(false)
      const beforeCloseCalls = closeUiCalls
      await act(async () => { stopBtn.click() })
      expect(closeUiCalls).toBeGreaterThan(beforeCloseCalls)
      expect(loadFolderBtn.disabled).toBe(false)
      expect(document.querySelector('[data-testid="plugin-stop-btn"]')).toBeNull()
      expect(document.querySelector('.plugin-panel')?.getAttribute('data-running')).toBe('false')
      expect(document.body.textContent).not.toContain('插件界面在单独的沙箱窗口中打开。')

      // 4. Deferred download-saved notice arriving AFTER plugin stop/close still shows (#4629).
      await act(async () => { noticeListener?.({ kind: 'download-saved', filename: 'export.zip' }) })
      expect(document.querySelector('[role="status"]')?.textContent).toContain('export.zip')

      // 5. Client-side UI > 512 KiB error displays clear localized Chinese size-limit message (#4631).
      uiCode = `figma.showUI('x'.repeat(${PLUGIN_LIMITS.uiBytes + 10}))`
      await act(async () => { runBtn.click() })
      await vi.waitFor(() => {
        expect(document.querySelector('[role="alert"]')?.textContent).toBe('插件界面文件超过 512 KiB 大小限制。')
      })
    } finally {
      await act(async () => root.unmount())
      vi.unstubAllGlobals()
      dom.window.close()
    }
  })
})
