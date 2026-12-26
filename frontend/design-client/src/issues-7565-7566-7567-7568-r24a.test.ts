import { afterEach, describe, expect, test } from 'vitest'
import {
  applyNotationChannel,
  colorWithNotation,
  colorWithRgbChannel,
  commitPaintReadout,
  formatPickerColor,
  gamutMark,
  parseCssColorEntry,
  parsePickerColor,
} from './color-field'
import {
  sandboxedInteractivePreview,
  snapshotFromPreviewSource,
  validateCodePreviewSource,
} from './code-preview-source'
import { previewSnapshotToDocument } from './preview-design-layers'
import { epsFromSvg } from './export-eps'
import { insertInstance, stampKeys } from './components'
import { emptySystem } from './design-system'
import { serializeDocumentJson } from './document-compact-json'
import { Editor } from './engine'
import { validate_document_json } from './generated/design-kernel/design_kernel'
import { encodeDocumentBinary } from './kernel/binfmt'
import { blank, node, paint, uid, validateDocument, type DesignDocument } from './model'
import { parsePluginManifest, type PluginBundle } from './plugins/rich-host/manifest'
import {
  applyNodeNavigationReactions,
  readNavigationReactions,
  readNodeNavigationReactions,
  validateSetReactionsTarget,
  writeNavigationReactions,
} from './plugins/rich-host/prototype-reactions'
import { openPlugin } from './plugins/rich-host/runtime'
import { createPluginSession } from './plugins/rich-host/session'
import type { Interaction } from './prototype'
import { withDocumentSpace } from './color'

const editors: Editor[] = []

afterEach(() => {
  while (editors.length) editors.pop()?.dispose()
})

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function assertWasmValid(doc: DesignDocument) {
  validateDocument(doc)
  validate_document_json(serializeDocumentJson(doc))
}

function makeBundle(main: string, id = 'r24a.regression.probe'): PluginBundle {
  return {
    manifest: parsePluginManifest({
      name: 'R24A Regression Probe',
      id,
      api: '1.0.0',
      main: 'code.js',
      editorType: ['figma'],
      networkAccess: { allowedDomains: ['none'] },
    }),
    main,
    ui: null,
  }
}

async function runQuickJs<T = Record<string, unknown>>(editor: Editor, code: string): Promise<T> {
  const posted: unknown[] = []
  const run = await openPlugin(editor, makeBundle(code), {
    onPostMessage: msg => posted.push(msg),
  })
  try {
    expect(run.closed).toBe(true)
    expect(posted).toHaveLength(1)
    return posted[0] as T
  } finally {
    run.close()
  }
}

describe('#7565 color-field.ts NaN channel guards, alpha clamping, gamutMark, Display P3 commit, and CSS double-alpha rejection', () => {
  test('non-finite channel updates preserve original color and never emit #NaN hex strings', () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(applyNotationChannel('#ff0000', 'RGB', 0, bad)).toBe('#ff0000')
      expect(applyNotationChannel('#ff0000', 'HSB', 0, bad)).toBe('#ff0000')
      expect(applyNotationChannel('#ff0000', 'HSL', 1, bad)).toBe('#ff0000')
      expect(applyNotationChannel('#ff0000', 'OKLCH', 2, bad)).toBe('#ff0000')
      expect(colorWithRgbChannel('#ff0000', 0, bad, 8)).toBe('#ff0000')
      expect(colorWithRgbChannel('color(display-p3 1 0 0)', 1, bad, 16, 'display-p3')).toBe('color(display-p3 1 0 0)')
      expect(colorWithNotation('#ff0000', 'HSB', 0, bad, 8)).toBe('#ff0000')
      expect(colorWithNotation('#ff0000', 'HSL', 2, bad, 8)).toBe('#ff0000')
      expect(colorWithNotation('#ff0000', 'OKLCH', 0, bad, 8)).toBe('#ff0000')
    }
  })

  test('formatPickerColor clamps out-of-range alpha and guards non-finite alpha so outputs round-trip through parsePickerColor and Rust WASM', () => {
    const over = formatPickerColor('srgb', [1, 0, 0], 8, 2.5)
    expect(over).toBe('color(srgb 1 0 0 / 1)')
    expect(parsePickerColor(over)).toEqual({ space: 'srgb', rgb: [1, 0, 0], alpha: 1, editable: true })

    const under = formatPickerColor('srgb', [1, 0, 0], 8, -0.5)
    expect(under).toBe('color(srgb 1 0 0 / 0)')
    expect(parsePickerColor(under)).toEqual({ space: 'srgb', rgb: [1, 0, 0], alpha: 0, editable: true })

    for (const badAlpha of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const formatted = formatPickerColor('srgb', [1, 0, 0], 8, badAlpha)
      expect(formatted).not.toContain('NaN')
      expect(formatted).not.toContain('Infinity')
      expect(parsePickerColor(formatted)).not.toBeNull()
    }

    const doc = blank('Picker Alpha Roundtrip 7565')
    const r = node('rectangle', 0, 0, 100, 60)
    r.fills = [paint(over), paint(under)]
    doc.nodes[r.id] = r
    doc.pages[0].children = [r.id]
    const editor = makeEditor(doc)
    assertWasmValid(editor.authoredDocument)
  })

  test('gamutMark flags extended-range HDR colors and rejects invalid color(...) strings', () => {
    expect(gamutMark('color(srgb 1.5 0 0)')).toEqual({ space: 'hdr', label: 'HDR', out: false })
    expect(gamutMark('color(srgb -0.25 0.5 0.5)')).toEqual({ space: 'hdr', label: 'HDR', out: false })
    expect(gamutMark('color(display-p3 1.2 0 0)')).toEqual({ space: 'hdr', label: 'HDR', out: false })
    expect(gamutMark('color(srgb-linear 2 0 0)')).toEqual({ space: 'hdr', label: 'HDR', out: false })
    expect(gamutMark('color(rec2100-pq 0.5 0.5 0.5)')).toEqual({ space: 'hdr', label: 'HDR', out: false })

    expect(gamutMark('color(not-a-color)')).toBeNull()
    expect(gamutMark('color(srgb 1 0 0 / 2.5)')).toBeNull()
    expect(gamutMark('color(srgb 99999 0 0)')).toBeNull()

    expect(gamutMark('color(display-p3 1 0 0)')).toEqual({ space: 'display-p3', label: 'P3', out: true })
    expect(gamutMark('#ff0000')).toBeNull()
  })

  test('commitPaintReadout preserves Display P3 gamut for both opaque and translucent priors and rejects invalid color(...) input', () => {
    const p3Opaque = commitPaintReadout('#ff0000', 'color(display-p3 1 0 0)', 'display-p3')
    expect(p3Opaque).toBe('color(display-p3 0.91748756 0.20028681 0.13856059)')

    const p3Alpha = commitPaintReadout('#ff0000', 'color(display-p3 1 0 0 / 0.5)', 'display-p3')
    expect(p3Alpha).toBe('color(display-p3 0.91748756 0.20028681 0.13856059 / 0.5)')

    expect(commitPaintReadout('color(garbage-not-valid)', 'color(display-p3 1 0 0)', 'display-p3')).toBe('color(display-p3 1 0 0)')
    expect(commitPaintReadout('color(garbage-not-valid)', '#112233')).toBe('#112233')
    expect(commitPaintReadout('color(srgb 1 0 0 / 2.5)', '#112233')).toBe('#112233')

    const validP3 = commitPaintReadout('color(display-p3 0 1 0)', '#112233', 'display-p3')
    expect(validP3).toBe('color(display-p3 0 1 0)')

    const doc = blank('Display P3 Commit 7565')
    doc.schemaVersion = 43
    doc.rasterProfile = 'figma'
    doc.colorManagement = withDocumentSpace(undefined, 'display-p3')
    const r = node('rectangle', 0, 0, 100, 60)
    r.fills = [paint(p3Opaque), paint(validP3)]
    doc.nodes[r.id] = r
    doc.pages[0].children = [r.id]
    const editor = makeEditor(doc)
    assertWasmValid(editor.authoredDocument)
  })

  test('parseCssColorEntry rejects mixed comma and slash double-alpha CSS functions while preserving valid forms', () => {
    expect(parseCssColorEntry('rgba(255, 0, 0, 0.5 / 0.2)', '#000000', 8)).toBeNull()
    expect(parseCssColorEntry('rgb(255, 0, 0 / 0.5)', '#000000', 8)).toBeNull()
    expect(parseCssColorEntry('hsla(120, 100%, 50%, 0.5 / 0.2)', '#000000', 8)).toBeNull()
    expect(parseCssColorEntry('hsl(120, 100%, 50% / 0.5)', '#000000', 8)).toBeNull()
    expect(parseCssColorEntry('rgb(255 0 0 0.5)', '#000000', 8)).toBeNull()
    expect(parseCssColorEntry('color(srgb, 1, 0, 0)', '#000000', 8)).toBeNull()

    expect(parseCssColorEntry('rgba(255, 0, 0, 0.5)', '#000000', 8)).toEqual({ color: '#ff0000', opacity: '50' })
    expect(parseCssColorEntry('rgb(255 0 0 / 50%)', '#000000', 8)).toEqual({ color: '#ff0000', opacity: '50' })
    expect(parseCssColorEntry('hsla(120, 100%, 50%, 0.5)', '#000000', 8)).toEqual({ color: '#00ff00', opacity: '50' })
    expect(parseCssColorEntry('hsl(120deg 100% 50% / 25%)', '#000000', 8)).toEqual({ color: '#00ff00', opacity: '25' })
  })
})

describe('#7566 code-preview-source.ts padding order, Grid gap precedence, descendant selectors, and sandbox security', () => {
  test('parsePadding maps 1/2/3/4-value CSS padding in clockwise [top, right, bottom, left] order and fixes Grid gap precedence', () => {
    const source = {
      html: [
        '<!DOCTYPE html><html><body>',
        '<main class="scene">',
        '  <div class="pad4"><div class="child">A</div></div>',
        '  <div class="pad2"><div class="child">B</div></div>',
        '  <div class="pad3"><div class="child">C</div></div>',
        '  <div class="grid">',
        '    <div class="card">1</div>',
        '    <div class="card">2</div>',
        '    <div class="card">3</div>',
        '    <div class="card">4</div>',
        '  </div>',
        '</main>',
        '</body></html>',
      ].join('\n'),
      css: [
        '.scene { width: 400px; height: 400px; }',
        '.pad4 { display: flex; width: 200px; height: 100px; padding: 10px 20px 30px 40px; }',
        '.pad2 { display: flex; width: 200px; height: 100px; padding: 10px 20px; }',
        '.pad3 { display: flex; width: 200px; height: 100px; padding: 5px 15px 25px; }',
        '.child { width: 40px; height: 20px; }',
        '.grid { display: grid; grid-template-columns: 100px 100px; gap: 20px; padding: 10px; width: 240px; height: 160px; }',
        '.card { width: 100px; height: 50px; }',
      ].join('\n'),
    }
    const snap = snapshotFromPreviewSource(source)
    const scene = snap.root.children[0]
    const [pad4, pad2, pad3, grid] = scene.children

    expect({
      top: pad4.style['padding-top'],
      right: pad4.style['padding-right'],
      bottom: pad4.style['padding-bottom'],
      left: pad4.style['padding-left'],
    }).toEqual({ top: '10px', right: '20px', bottom: '30px', left: '40px' })
    expect(pad4.children[0].rect).toMatchObject({ x: 40, y: 10 })

    expect({
      top: pad2.style['padding-top'],
      right: pad2.style['padding-right'],
      bottom: pad2.style['padding-bottom'],
      left: pad2.style['padding-left'],
    }).toEqual({ top: '10px', right: '20px', bottom: '10px', left: '20px' })
    expect(pad2.children[0].rect).toMatchObject({ x: 20, y: 10 })

    expect({
      top: pad3.style['padding-top'],
      right: pad3.style['padding-right'],
      bottom: pad3.style['padding-bottom'],
      left: pad3.style['padding-left'],
    }).toEqual({ top: '5px', right: '15px', bottom: '25px', left: '15px' })

    expect(grid.children.map(card => card.rect)).toEqual([
      { x: 10, y: 10, width: 100, height: 50 },
      { x: 130, y: 10, width: 100, height: 50 },
      { x: 10, y: 80, width: 100, height: 50 },
      { x: 130, y: 80, width: 100, height: 50 },
    ])

    // Snapshot converts cleanly into a Rust WASM validated DesignDocument
    const converted = previewSnapshotToDocument(snap, { name: 'Grid & Padding 7566' })
    const editor = makeEditor(converted.document)
    assertWasmValid(editor.authoredDocument)
  })

  test('selectorMatches walks ancestor and direct-child chains without bleeding into unrelated containers', () => {
    const source = {
      html: [
        '<!DOCTYPE html><html><body><main class="root">',
        '  <aside class="sidebar"><h1 class="title">Nav</h1></aside>',
        '  <section class="other"><h1 class="title">Main</h1></section>',
        '  <div class="card"><span class="badge">Direct</span><div><span class="badge">Nested</span></div></div>',
        '</main></body></html>',
      ].join('\n'),
      css: [
        '.root { width: 320px; height: 240px; }',
        '.sidebar .title { color: #ff0000; }',
        '.other .title { color: #0000ff; }',
        '.card > .badge { color: #00aa00; }',
      ].join('\n'),
    }
    const snap = snapshotFromPreviewSource(source)
    const root = snap.root.children[0]
    const sidebarTitle = root.children[0].children[0]
    const otherTitle = root.children[1].children[0]
    const directBadge = root.children[2].children[0]
    const nestedBadge = root.children[2].children[1].children[0]

    expect(sidebarTitle.style.color).toBe('#ff0000')
    expect(otherTitle.style.color).toBe('#0000ff')
    expect(directBadge.style.color).toBe('#00aa00')
    expect(nestedBadge.style.color).toBeUndefined()
  })

  test('validateCodePreviewSource blocks entity-encoded schemes and CSS @import; sandboxedInteractivePreview strips reversed CSP meta and preserves single <head lang>', () => {
    // 1. Numeric/hex/whitespace HTML entity bypasses of javascript:, vbscript:, data:text/html
    const unsafeHtmlCases = [
      '<a href="&#106;avascript:alert(1)">Click</a>',
      '<a href="&#x6a;avascript:alert(1)">Click</a>',
      '<a href="&#106avascript:alert(1)">Click</a>',
      '<a href="java&#x09;script:alert(1)">Click</a>',
      '<a href="javascript&colon;alert(1)">Click</a>',
      '<a href="vbscript:msgbox(1)">Click</a>',
      '<a href="data:text/html,<script>alert(1)</script>">Click</a>',
      '<style>@import url("https://evil.example/leak.css");</style><div>hi</div>',
    ]
    for (const html of unsafeHtmlCases) {
      expect(() => validateCodePreviewSource({ html, css: '' }), html).toThrow()
    }

    // 2. External & escaped CSS @import rules
    const unsafeCssCases = [
      '@import url("https://evil.example/leak.css");',
      '@import "https://evil.example/leak.css";',
      '@\\69 mport url("https://evil.example/leak.css");',
      '/* comment */ @IMPORT \'leak.css\';',
    ]
    for (const css of unsafeCssCases) {
      expect(() => validateCodePreviewSource({ html: '<div>ok</div>', css }), css).toThrow()
    }

    // 3. Reversed-attribute author CSP <meta> is stripped and <head lang="en"> is NOT duplicated
    const preview = sandboxedInteractivePreview({
      html: [
        '<!DOCTYPE html>',
        '<html>',
        '<head lang="en">',
        '  <meta content="default-src *" http-equiv="Content-Security-Policy">',
        '  <title>Safe</title>',
        '</head>',
        '<body><main>Hello</main></body>',
        '</html>',
      ].join('\n'),
      css: 'main { color: #112233; }',
    })
    expect(preview.sandbox).toBe('allow-scripts')
    expect(preview.srcDoc).not.toContain("default-src *")
    expect(preview.srcDoc).toContain("default-src 'none'")
    expect(preview.srcDoc.match(/<head\b/gi)?.length).toBe(1)
    expect(preview.srcDoc).toContain('<head lang="en"><meta http-equiv="Content-Security-Policy"')
    expect(preview.srcDoc).toContain('<style>main { color: #112233; }</style></head>')
  })
})

describe('#7567 export-eps.ts root length units, percentage opacities, and singular transform skipping', () => {
  test('resolves percentage width/height via viewBox and converts physical units (in/cm/mm/pt/pc) to PostScript points', () => {
    const pctSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" viewBox="0 0 800 600"><rect x="10" y="20" width="100" height="50" fill="#ff0000"/></svg>'
    const pctEps = new TextDecoder().decode(epsFromSvg(pctSvg, 'PctSvg'))
    expect(pctEps).toContain('%%BoundingBox: 0 0 800 600')
    expect(pctEps).toContain('%%HiResBoundingBox: 0 0 800 600')
    expect(pctEps).toContain('[1 0 0 -1 0 600] concat')

    const inSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="2in" height="1in" viewBox="0 0 144 72"><rect x="0" y="0" width="144" height="72" fill="#00ff00"/></svg>'
    const inEps = new TextDecoder().decode(epsFromSvg(inSvg, 'InSvg'))
    expect(inEps).toContain('%%BoundingBox: 0 0 144 72')
    expect(inEps).toContain('%%HiResBoundingBox: 0 0 144 72')

    const metricSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="2.54cm" height="25.4mm"><rect x="0" y="0" width="72" height="72" fill="#0000ff"/></svg>'
    const metricEps = new TextDecoder().decode(epsFromSvg(metricSvg, 'MetricSvg'))
    expect(metricEps).toContain('%%BoundingBox: 0 0 72 72')

    const picaPtSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="6pc" height="36pt"><rect x="0" y="0" width="72" height="36" fill="#000000"/></svg>'
    const picaPtEps = new TextDecoder().decode(epsFromSvg(picaPtSvg, 'PicaPtSvg'))
    expect(picaPtEps).toContain('%%BoundingBox: 0 0 72 36')

    // Percentage root dimensions with no viewBox fail closed cleanly
    expect(() => epsFromSvg('<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%"><rect width="10" height="10"/></svg>')).toThrow(/EPS 尺寸无效/)
  })

  test('applies percentage fill-opacity, stroke-opacity, opacity, and stop-opacity accurately', () => {
    const svg = [
      '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200">',
      '  <defs>',
      '    <linearGradient id="gPct">',
      '      <stop offset="0%" stop-color="#000000" stop-opacity="50%" />',
      '      <stop offset="100%" stop-color="#ff0000" stop-opacity="25%" />',
      '    </linearGradient>',
      '  </defs>',
      '  <rect x="0" y="0" width="40" height="40" fill="#000000" fill-opacity="50%" />',
      '  <rect x="50" y="0" width="40" height="40" fill="none" stroke="#000000" stroke-width="2" stroke-opacity="50%" opacity="50%" />',
      '  <rect x="100" y="0" width="40" height="40" fill="url(#gPct)" />',
      '  <g fill-opacity="50%"><rect x="0" y="60" width="40" height="40" fill="#000000" fill-opacity="inherit" /></g>',
      '</svg>',
    ].join('\n')
    const eps = new TextDecoder().decode(epsFromSvg(svg, 'PctOpacity'))
    expect(eps).toContain('0.5 0.5 0.5 setrgbcolor')
    expect(eps).not.toContain('0 0 0 setrgbcolor')
    expect(eps).toContain('0.75 0.75 0.75 setrgbcolor')
    expect(eps).toContain('/C0 [0.5 0.5 0.5]')
    expect(eps).toContain('/C1 [1 0.75 0.75]')
    // Inherited fill-opacity="inherit" still draws the rect at (0, 60) with 0.5 gray
    expect(eps).toContain('0 60 moveto')
  })

  test('skips singular/degenerate transforms without emitting zero-determinant concat while keeping valid transforms', () => {
    const svg = [
      '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200">',
      '  <g transform="scale(0)"><rect x="11" y="11" width="50" height="50" fill="#ff0000" /></g>',
      '  <rect x="22" y="22" width="30" height="30" fill="#00ff00" transform="matrix(0 0 0 0 10 20)" />',
      '  <rect x="33" y="33" width="30" height="30" fill="#0000ff" transform="matrix(1 2 2 4 0 0)" />',
      '  <text x="44" y="44" font-size="14" fill="#000000" transform="scale(1, 0)">Degenerate</text>',
      '  <rect x="60" y="60" width="40" height="40" fill="#112233" transform="scale(-1, 1)" />',
      '</svg>',
    ].join('\n')
    const eps = new TextDecoder().decode(epsFromSvg(svg, 'SingularTransforms'))
    expect(eps).not.toContain('[0 0 0 0 0 0] concat')
    expect(eps).not.toContain('[0 0 0 0 10 20] concat')
    expect(eps).not.toContain('[1 2 2 4 0 0] concat')
    expect(eps).not.toContain('[1 0 0 0 0 0] concat')
    expect(eps).not.toContain('11 11 moveto')
    expect(eps).not.toContain('22 22 moveto')
    expect(eps).not.toContain('33 33 moveto')
    expect(eps).not.toContain('(Degenerate)')
    // Valid horizontal reflection (det = -1) is preserved
    expect(eps).toContain('[-1 0 0 1 0 0] concat')
    expect(eps).toContain('60 60 moveto')
  })
})

describe('#7568 plugins/rich-host/prototype-reactions.ts read fidelity and write target/variable/page/elseIf guards', () => {
  function makeReactionsDoc() {
    const doc = blank('Prototype Reactions 7568')
    doc.schemaVersion = 42
    const system = (doc.designSystem = emptySystem())
    system.collections.col1 = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    system.activeModes = { col1: 'Light' }
    system.variables.vFlag1 = { name: 'Flag1', collection: 'col1', kind: 'boolean', values: { Light: true, Dark: false } }
    system.variables.vFlag2 = { name: 'Flag2', collection: 'col1', kind: 'boolean', values: { Light: false, Dark: true } }
    system.variables.vCount = { name: 'Count', collection: 'col1', kind: 'number', values: { Light: 1, Dark: 2 } }
    system.variables.vUrl = { name: 'Url', collection: 'col1', kind: 'string', values: { Light: 'https://example.com', Dark: 'https://example.org' } }

    const master = node('frame', 0, -200, 120, 48)
    master.name = 'CardMaster'
    master.component = { variants: {}, properties: {} }
    const masterChild = node('rectangle', 8, 8, 40, 24)
    masterChild.name = 'MasterInner'
    master.children = [masterChild.id]

    const frameA = node('frame', 0, 0, 300, 300)
    frameA.name = 'Page1FrameA'
    const frameB = node('frame', 340, 0, 300, 300)
    frameB.name = 'Page1FrameB'
    const frameC = node('frame', 680, 0, 300, 300)
    frameC.name = 'Page1FrameC'

    const page2Id = uid()
    const page2Frame = node('frame', 0, 0, 300, 300)
    page2Frame.name = 'Page2Frame'
    doc.pages.push({ id: page2Id, name: 'Page 2', children: [page2Frame.id], background: '#ffffff' })

    doc.nodes = {
      [master.id]: master,
      [masterChild.id]: masterChild,
      [frameA.id]: frameA,
      [frameB.id]: frameB,
      [frameC.id]: frameC,
      [page2Frame.id]: page2Frame,
    }
    doc.pages[0].children = [master.id, frameA.id, frameB.id, frameC.id]
    stampKeys(doc, master.id)
    const instId = insertInstance(doc, master.id, doc.pages[0].id, { x: 20, y: 20 }, frameA.id)
    assertWasmValid(doc)
    return { doc, master, masterChild, frameA, frameB, frameC, page2Frame, instId }
  }

  test('exports and round-trips elseIf branches cleanly through QuickJS + Rust WASM, and fails closed on unrepresentable linkParam and scoped targetNodeId', async () => {
    const f = makeReactionsDoc()
    f.doc.prototype = {
      startNode: f.frameA.id,
      interactions: {
        [f.frameA.id]: [
          {
            trigger: 'click',
            actions: [{
              kind: 'if',
              expression: { kind: 'variable', id: 'vFlag1' },
              thenActions: [{ kind: 'navigate', target: f.frameB.id, transitionStyle: 'none' }],
              elseIf: [{
                condition: { kind: 'variable', id: 'vFlag2' },
                actions: [{ kind: 'navigate', target: f.frameC.id, transitionStyle: 'dissolve', durationMs: 250, easingCurve: 'ease-out' }],
              }],
              elseActions: [{ kind: 'back' }],
            }],
          },
          {
            trigger: 'hover',
            actions: [{
              kind: 'open-link',
              url: 'https://example.com',
              linkParam: { kind: 'variable', id: 'vUrl' },
            }],
          },
          {
            trigger: 'drag',
            actions: [{
              kind: 'set-variable',
              targetVariableSetId: 'col1',
              targetVariableModeId: 'Dark',
              targetNodeId: f.frameB.id,
            }],
          },
        ],
      },
    }
    assertWasmValid(f.doc)

    // 1. Direct read: elseIf exported as full 3-block CONDITIONAL; linkParam & scoped targetNodeId omitted fail-closed
    const exported = readNodeNavigationReactions(f.doc, f.frameA.id)
    expect(exported).toHaveLength(1)
    expect(exported[0].trigger).toEqual({ type: 'ON_CLICK' })
    const condAction = exported[0].actions[0] as { type: string; conditionalBlocks: Array<Record<string, unknown>> }
    expect(condAction.type).toBe('CONDITIONAL')
    expect(condAction.conditionalBlocks).toHaveLength(3)
    expect(condAction.conditionalBlocks[0]).toMatchObject({
      condition: { type: 'VARIABLE_ALIAS', value: { id: 'vFlag1' } },
      actions: [{ type: 'NODE', destinationId: f.frameB.id, navigation: 'NAVIGATE', transition: null }],
    })
    expect(condAction.conditionalBlocks[1]).toMatchObject({
      condition: { type: 'VARIABLE_ALIAS', value: { id: 'vFlag2' } },
      actions: [{ type: 'NODE', destinationId: f.frameC.id, navigation: 'NAVIGATE', transition: { type: 'DISSOLVE', duration: 0.25 } }],
    })
    expect(condAction.conditionalBlocks[2]).toEqual({
      actions: [{ type: 'BACK' }],
    })

    // 2. Real QuickJS round-trip of elseIf via node.reactions -> node.setReactionsAsync(...)
    const editor = makeEditor(f.doc)
    const rt = await runQuickJs<{
      first: Array<Record<string, unknown>>
      second: Array<Record<string, unknown>>
    }>(
      editor,
      `
        (async () => {
          const n = figma.getNodeById(${JSON.stringify(f.frameA.id)})
          const first = n.reactions
          await n.setReactionsAsync(first)
          const second = n.reactions
          figma.ui.postMessage({ first, second })
          figma.closePlugin()
        })()
      `,
    )
    expect(rt.first).toHaveLength(1)
    expect(rt.second).toEqual(rt.first)
    const persistedIf = editor.authoredDocument.prototype?.interactions[f.frameA.id]?.[0]?.actions[0]
    expect(persistedIf?.kind).toBe('if')
    expect(persistedIf?.elseIf).toHaveLength(1)
    expect(persistedIf?.elseIf?.[0].condition).toEqual({ kind: 'variable', id: 'vFlag2' })
    expect(persistedIf?.elseIf?.[0].actions[0]).toMatchObject({
      kind: 'navigate',
      target: f.frameC.id,
      transitionStyle: 'dissolve',
      durationMs: 250,
    })
    assertWasmValid(editor.authoredDocument)

    // 3. Direct readNavigationReactions checks for isolated unrepresentable actions
    expect(readNavigationReactions([
      { trigger: 'click', actions: [{ kind: 'open-link', url: 'https://example.com', linkParam: { kind: 'variable', id: 'vUrl' } }] },
    ])).toEqual([])
    expect(readNavigationReactions([
      { trigger: 'click', actions: [{ kind: 'set-variable', targetVariableSetId: 'col1', targetVariableModeId: 'Dark', targetNodeId: f.frameB.id }] },
    ])).toEqual([])
  })

  test('validateSetReactionsTarget rejects missing variables/collections/modes, cross-page targets, volatile instanceOrigin targets, and dangling elseIf targets/vars', () => {
    const f = makeReactionsDoc()
    const editor = makeEditor(f.doc)
    const instChild = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === f.instId && n.instanceOrigin.source === f.masterChild.id,
    )
    expect(instChild).toBeDefined()
    const beforeBytes = encodeDocumentBinary(editor.authoredDocument)

    const session = createPluginSession(editor, {
      name: 'R24A Guards',
      pluginId: 'r24a.reactions.guards',
      uiHtml: null,
    })

    const expectRejected = (reactions: unknown[], expectedCode: string) => {
      let caught: unknown
      try {
        session.call('setReactions', { id: f.frameA.id, reactions })
      } catch (err) {
        caught = err
      }
      expect(caught).toBeDefined()
      expect((caught as { code?: string }).code).toBe(expectedCode)
    }

    try {
      // 1. Missing SET_VARIABLE variableId
      expectRejected([{
        trigger: { type: 'ON_CLICK' },
        actions: [{ type: 'SET_VARIABLE', variableId: 'nonexistent-var-id', variableValue: { type: 'FLOAT', value: 42 } }],
      }], 'not_found')

      // 2. Missing variable referenced inside SET_VARIABLE expression
      expectRejected([{
        trigger: { type: 'ON_CLICK' },
        actions: [{
          type: 'SET_VARIABLE',
          variableId: 'vCount',
          variableValue: {
            type: 'EXPRESSION',
            value: {
              expressionFunction: 'ADDITION',
              expressionArguments: [
                { type: 'VARIABLE_ALIAS', value: { type: 'VARIABLE_ALIAS', id: 'missing-expr-var' } },
                { type: 'FLOAT', value: 1 },
              ],
            },
          },
        }],
      }], 'not_found')

      // 3. Missing SET_VARIABLE_MODE collection and mode
      expectRejected([{
        trigger: { type: 'ON_CLICK' },
        actions: [{ type: 'SET_VARIABLE_MODE', variableCollectionId: 'nonexistent-col', variableModeId: 'Light' }],
      }], 'not_found')
      expectRejected([{
        trigger: { type: 'ON_CLICK' },
        actions: [{ type: 'SET_VARIABLE_MODE', variableCollectionId: 'col1', variableModeId: 'nonexistent-mode' }],
      }], 'not_found')

      // 4. Cross-page NAVIGATE / OVERLAY / SCROLL_TO targets
      for (const navigation of ['NAVIGATE', 'OVERLAY', 'SCROLL_TO']) {
        expectRejected([{
          trigger: { type: 'ON_CLICK' },
          actions: [{ type: 'NODE', destinationId: f.page2Frame.id, navigation, transition: null }],
        }], 'invalid_value')
      }

      // 5. Volatile instanceOrigin internal node as target
      expectRejected([{
        trigger: { type: 'ON_CLICK' },
        actions: [{ type: 'NODE', destinationId: instChild!.id, navigation: 'SCROLL_TO', transition: null }],
      }], 'instance_structure')

      // 6. Dangling target node and missing condition variable inside CONDITIONAL elseIf branch
      expectRejected([{
        trigger: { type: 'ON_CLICK' },
        actions: [{
          type: 'CONDITIONAL',
          conditionalBlocks: [
            { condition: { type: 'VARIABLE_ALIAS', value: { type: 'VARIABLE_ALIAS', id: 'vFlag1' } }, actions: [{ type: 'BACK' }] },
            {
              condition: { type: 'VARIABLE_ALIAS', value: { type: 'VARIABLE_ALIAS', id: 'vFlag2' } },
              actions: [{ type: 'NODE', destinationId: 'nonexistent-node-id', navigation: 'NAVIGATE', transition: null }],
            },
          ],
        }],
      }], 'not_found')

      expectRejected([{
        trigger: { type: 'ON_CLICK' },
        actions: [{
          type: 'CONDITIONAL',
          conditionalBlocks: [
            { condition: { type: 'VARIABLE_ALIAS', value: { type: 'VARIABLE_ALIAS', id: 'vFlag1' } }, actions: [{ type: 'BACK' }] },
            {
              condition: { type: 'VARIABLE_ALIAS', value: { type: 'VARIABLE_ALIAS', id: 'missing-elseif-var' } },
              actions: [{ type: 'CLOSE' }],
            },
          ],
        }],
      }], 'not_found')

      // Direct validateSetReactionsTarget call on local Interaction with elseIf dangling target also throws
      const directElseIf: Interaction[] = [{
        trigger: 'click',
        actions: [{
          kind: 'if',
          expression: { kind: 'variable', id: 'vFlag1' },
          thenActions: [{ kind: 'back' }],
          elseIf: [{
            condition: { kind: 'variable', id: 'vFlag2' },
            actions: [{ kind: 'navigate', target: 'nonexistent-node-id' }],
          }],
          elseActions: [],
        }],
      }]
      expect(() => validateSetReactionsTarget(editor.state.doc, f.frameA.id, directElseIf)).toThrow(/does not exist/)

      session.flush()
    } finally {
      session.release()
    }

    // All rejected writes left the document byte-for-byte unchanged
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)

    // Positive control: valid same-page navigate + valid set-variable + valid set-variable-mode + valid elseIf commits & validates in Rust WASM
    const validEvents = writeNavigationReactions([{
      trigger: { type: 'ON_CLICK' },
      actions: [
        { type: 'SET_VARIABLE', variableId: 'vCount', variableValue: { type: 'FLOAT', value: 5 } },
        { type: 'SET_VARIABLE_MODE', variableCollectionId: 'col1', variableModeId: 'Dark' },
        {
          type: 'CONDITIONAL',
          conditionalBlocks: [
            {
              condition: { type: 'VARIABLE_ALIAS', value: { type: 'VARIABLE_ALIAS', id: 'vFlag1' } },
              actions: [{ type: 'NODE', destinationId: f.frameB.id, navigation: 'NAVIGATE', transition: null }],
            },
            {
              condition: { type: 'VARIABLE_ALIAS', value: { type: 'VARIABLE_ALIAS', id: 'vFlag2' } },
              actions: [{ type: 'NODE', destinationId: f.frameC.id, navigation: 'NAVIGATE', transition: null }],
            },
          ],
        },
      ],
    }])
    validateSetReactionsTarget(editor.state.doc, f.frameA.id, validEvents)
    const commit = editor.change('Valid reactions positive control', draft => {
      applyNodeNavigationReactions(draft, f.frameA.id, validEvents)
    })
    expect(commit.status).toBe('committed')
    assertWasmValid(editor.authoredDocument)
  })
})
