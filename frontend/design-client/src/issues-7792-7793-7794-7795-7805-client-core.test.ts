import { afterEach, describe, expect, test, vi } from 'vitest'
import { createClip } from './animation'
import {
  fillSelectionRgba,
  parseHexRgba,
  parseImageHeaderDimensions,
  resizeSelectionToOriginalSize,
} from './bitmap-pixel-edit'
import { applyClipboardSemantics, applyPasteReplaceSemantics, captureClipboardSemantics } from './clipboard-semantics'
import { defaultColorSettings } from './color'
import { applyOutlinePlan } from './commands/outline-command'
import { insertInstance } from './components'
import { emptySystem, type DesignDependencyMap } from './design-system'
import { serializeDocumentJson } from './document-compact-json'
import { duplicateGraph } from './duplicate-graph'
import { Editor } from './engine'
import { validate_document_json } from './generated/design-kernel/design_kernel'
import {
  dataUrlImageSize,
  flipImageTransform,
  panImageTransform,
  resizeImageTransform,
  rotateImageTransform,
} from './image-crop'
import {
  layerFindRegexStatus,
  layerFindResults,
  replaceLayerFindTextDetailed,
} from './layer-find'
import {
  MAX_TEXT_CODE_UNITS,
  blank,
  effect,
  node,
  paint,
  stroke,
  uid,
  validateDocument,
  type DesignDocument,
  type DesignNode,
  type Matrix,
  type Network,
} from './model'
import { appendCopiedPaintRow, copyPaintRow, resetPaintRowClipboard } from './paint-row-clipboard'
import {
  PROTOTYPE_EXTENDED_KEYS_BINDING,
  readPrototypeExtendedKey,
  resolvePrototypeInteractionKey,
  writePrototypeInteractionKey,
} from './prototype-key-bindings'
import { parseRichTextHtml, parseRichTextRtf } from './rich-text-paste'
import { replaceSelectionColor, replaceSelectionGradient, selectionColors, selectionGradients } from './selection-colors'
import { applySelectionScaleBake, prepareSelectionScaleBake } from './selection-scale'
import { setSketchDocumentTypeInDraft } from './sketch-document-settings'
import { flattenSelectionToBitmap } from './sketch-flatten-bitmap'
import { registerCurrentDocumentAsLibrary } from './sketch-library-operations'
import { previewLibraryResources, previewLibrarySwaps } from './sketch-library-replacement'
import {
  collapseSvgWrappers,
  collapseTextChunkWhitespace,
  parseSvgFontFamily,
  subpathsToVectorGeometry,
} from './svg-import-helpers'
import { TEXT_PATH_SOURCE_BINDING } from './text-path-link'
import { deleteSelectedVectorVertices, vectorVertexKey } from './vector-multi-edit'

const TINY_PNG_BYTES = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII='),
  ch => ch.charCodeAt(0),
)
const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII='

vi.mock('./export', async () => {
  const actual = await vi.importActual<typeof import('./export')>('./export')
  return {
    ...actual,
    exportImage: vi.fn(async () => ({
      blob: new Blob([TINY_PNG_BYTES], { type: 'image/png' }),
      mime: 'image/png',
      width: 1,
      height: 1,
    })),
    rasterExportBounds: vi.fn(() => ({ x: 0, y: 0, width: 100, height: 80 })),
  }
})

const editors: Editor[] = []
afterEach(() => {
  resetPaintRowClipboard()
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

function bytesToDataUrl(bytes: Uint8Array, mime: string): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
  return `data:${mime};base64,${btoa(binary)}`
}

function buildJpegDataUrl(options: { width: number; height: number; exifOrientation?: number; extraFillFf?: boolean }): string {
  const out: number[] = [0xff, 0xd8]
  if (options.exifOrientation !== undefined) {
    // Little-endian TIFF with 1 IFD entry: tag 274 (Orientation), SHORT (3), count 1, value = orientation
    const tiff = [
      0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00,
      0x01, 0x00,
      0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00,
      options.exifOrientation & 0xff, 0x00, 0x00, 0x00,
      0x00, 0x00, 0x00, 0x00,
    ]
    const payload = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00, ...tiff]
    const segLen = payload.length + 2
    out.push(0xff, 0xe1, (segLen >> 8) & 0xff, segLen & 0xff, ...payload)
  }
  if (options.extraFillFf) out.push(0xff)
  // SOF0 marker: FF C0, len=11 (0x00 0x0B), precision=8, height(be16), width(be16), comps=1, comp spec
  out.push(
    0xff, 0xc0, 0x00, 0x0b, 0x08,
    (options.height >> 8) & 0xff, options.height & 0xff,
    (options.width >> 8) & 0xff, options.width & 0xff,
    0x01, 0x01, 0x11, 0x00,
  )
  out.push(0xff, 0xd9)
  return bytesToDataUrl(Uint8Array.from(out), 'image/jpeg')
}

function triangleNetwork(size = 100): Network {
  return {
    vertices: [
      { id: 'v1', x: 0, y: 0 },
      { id: 'v2', x: size, y: 0 },
      { id: 'v3', x: size, y: size },
    ],
    edges: [
      { id: 'e1', from: 'v1', to: 'v2' },
      { id: 'e2', from: 'v2', to: 'v3' },
      { id: 'e3', from: 'v3', to: 'v1' },
    ],
    fillRule: 'nonzero',
  }
}

describe('#7792 clipboard-semantics, paint-row-clipboard, rich-text-paste', () => {
  test('applyPasteReplaceSemantics migrates and reindexes prototypeExtendedKeys (canonical + container map)', () => {
    const doc = blank('Paste Replace Ext Keys')
    doc.schemaVersion = 37
    const frame = node('frame', 0, 0, 300, 300)
    const oldBtn = node('rectangle', 10, 10, 80, 40)
    const newBtn = node('rectangle', 10, 60, 80, 40)
    frame.children = [oldBtn.id, newBtn.id]
    doc.nodes = { [frame.id]: frame, [oldBtn.id]: oldBtn, [newBtn.id]: newBtn }
    doc.pages[0].children = [frame.id]
    doc.prototype = {
      interactions: {
        [oldBtn.id]: [
          { trigger: 'click', actions: [{ kind: 'back' }] },
          { trigger: 'key', key: 'K', actions: [{ kind: 'back' }] },
        ],
        [newBtn.id]: [
          { trigger: 'hover', actions: [{ kind: 'back' }] },
        ],
      },
    }
    writePrototypeInteractionKey(doc, oldBtn.id, 1, 'Cmd+K')
    doc.designSystem ??= emptySystem()
    doc.designSystem.sketchContainers ??= {}
    doc.designSystem.sketchContainers[PROTOTYPE_EXTENDED_KEYS_BINDING] = {
      [oldBtn.id]: { 1: 'Cmd+K' },
    }
    assertWasmValid(doc)

    applyPasteReplaceSemantics(doc, oldBtn.id, newBtn.id)

    const migrated = doc.prototype.interactions[newBtn.id]
    expect(migrated).toHaveLength(3)
    expect(migrated[2].trigger).toBe('key')
    expect(readPrototypeExtendedKey(doc, oldBtn.id, 1)).toBeUndefined()
    expect(resolvePrototypeInteractionKey(doc, newBtn.id, migrated[2], 2)).toBe('Cmd+K')
    const directMap = doc.designSystem.sketchContainers[PROTOTYPE_EXTENDED_KEYS_BINDING] as Record<string, Record<string, string>>
    expect(directMap[oldBtn.id]).toBeUndefined()
    expect(directMap[newBtn.id]).toEqual({ 2: 'Cmd+K' })

    delete doc.nodes[oldBtn.id]
    frame.children = [newBtn.id]
    assertWasmValid(doc)
  })

  test('applyClipboardSemantics bumps schemaVersion when pasting prototype flows and interactions into schema 2 doc', () => {
    const src = blank('Source Proto')
    src.schemaVersion = 37
    const srcFrame = node('frame', 0, 0, 200, 200)
    const srcBtn = node('rectangle', 20, 20, 60, 40)
    srcFrame.children = [srcBtn.id]
    src.nodes = { [srcFrame.id]: srcFrame, [srcBtn.id]: srcBtn }
    src.pages[0].children = [srcFrame.id]
    src.prototype = {
      flows: [{ id: uid(), name: 'Flow 1', startNode: srcFrame.id }],
      interactions: {
        [srcBtn.id]: [{ trigger: 'key', key: 'K', actions: [{ kind: 'navigate', target: srcFrame.id }] }],
      },
    }
    writePrototypeInteractionKey(src, srcBtn.id, 0, 'Cmd+K')
    assertWasmValid(src)

    const semantics = captureClipboardSemantics(src, [srcFrame, srcBtn], [srcFrame.id])
    const dst = blank('Low Version Target')
    expect(dst.schemaVersion).toBe(2)
    const dstFrame = node('frame', 0, 0, 200, 200)
    const dstBtn = node('rectangle', 20, 20, 60, 40)
    dstFrame.children = [dstBtn.id]
    dst.nodes = { [dstFrame.id]: dstFrame, [dstBtn.id]: dstBtn }
    dst.pages[0].children = [dstFrame.id]
    const ids = new Map([[srcFrame.id, dstFrame.id], [srcBtn.id, dstBtn.id]])
    const design: DesignDependencyMap = { collections: new Map(), variables: new Map(), styles: new Map() }

    applyClipboardSemantics(dst, src, [srcFrame.id], ids, design, semantics, dst.pages[0].id, 0)

    expect(dst.schemaVersion).toBeGreaterThanOrEqual(37)
    expect(dst.prototype?.flows).toHaveLength(1)
    expect(dst.prototype?.interactions[dstBtn.id]).toHaveLength(1)
    expect(readPrototypeExtendedKey(dst, dstBtn.id, 0)).toBe('Cmd+K')
    assertWasmValid(dst)
  })

  test('appendCopiedPaintRow bumps schemaVersion for image.adjust and other versioned paint/stroke/effect features', () => {
    const freshDoc = blank('Fresh Low Schema')
    expect(freshDoc.schemaVersion).toBe(2)
    const targetRect = node('rectangle', 0, 0, 100, 100)
    freshDoc.nodes[targetRect.id] = targetRect
    freshDoc.pages[0].children.push(targetRect.id)

    copyPaintRow('fills', {
      ...paint('#ffffff', 'image'),
      image: TINY_PNG_DATA_URL,
      adjust: { exposure: 0.4, contrast: 0.2, temperature: 0, tint: 0, highlights: 0, shadows: 0, color: 0 },
    })
    const idx = appendCopiedPaintRow(targetRect, 'fills', true, freshDoc)
    expect(idx).toBe(1)
    expect(freshDoc.schemaVersion).toBeGreaterThanOrEqual(13)
    assertWasmValid(freshDoc)

    const spreadDoc = blank('Spread Method Doc')
    const r2 = node('rectangle', 0, 0, 80, 80)
    spreadDoc.nodes[r2.id] = r2
    spreadDoc.pages[0].children.push(r2.id)
    copyPaintRow('fills', {
      ...paint('#ff0000', 'linear'),
      stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }],
      spreadMethod: 'repeat',
    })
    expect(appendCopiedPaintRow(r2, 'fills', true, spreadDoc)).toBe(1)
    expect(spreadDoc.schemaVersion).toBeGreaterThanOrEqual(42)
    assertWasmValid(spreadDoc)
  })

  test('parseRichTextHtml blocks entity prototype injection and strips unclosed HTML comments', () => {
    const protoParsed = parseRichTextHtml('<p>Hello &toString; &constructor; &amp; world</p>')
    expect(protoParsed?.text).toBe('Hello &toString; &constructor; & world')

    const unclosedComment = parseRichTextHtml('<p>Visible<!-- secret unclosed comment')
    expect(unclosedComment?.text).toBe('Visible')

    const closedComment = parseRichTextHtml('<p>A<!-- hidden -->B<!-- trailing')
    expect(closedComment?.text).toBe('AB')
  })

  test('parseRichTextRtf strips NUL bytes, replaces lone UTF-16 surrogates with U+FFFD, and preserves valid emoji pairs', () => {
    const nulParsed = parseRichTextRtf("{\\rtf1\\ansi Hello\\u0?World\\'00End}")
    expect(nulParsed?.text).toBe('HelloWorldEnd')
    expect(nulParsed?.text.includes('\u0000')).toBe(false)

    const loneParsed = parseRichTextRtf('{\\rtf1\\ansi Hi\\u-10240?There}')
    expect(loneParsed?.text).toBe('Hi\ufffdThere')
    expect(/[\uD800-\uDFFF]/.test(loneParsed?.text ?? '')).toBe(false)

    const emojiParsed = parseRichTextRtf('{\\rtf1\\ansi Hi\\u-10179?\\u-8704?!}')
    expect(emojiParsed?.text).toBe('Hi😀!')

    const doc = blank('RTF Sanitized Text')
    const txt = node('text', 0, 0, 200, 40)
    txt.text = loneParsed?.text ?? ''
    doc.nodes[txt.id] = txt
    doc.pages[0].children.push(txt.id)
    assertWasmValid(doc)
  })
})

describe('#7793 svg-import-helpers, image-crop, bitmap-pixel-edit', () => {
  test('parseImageHeaderDimensions honors JPEG EXIF Orientation and 0xFF fill bytes consistently with dataUrlImageSize', () => {
    const orientedJpeg = buildJpegDataUrl({ width: 100, height: 50, exifOrientation: 6 })
    expect(dataUrlImageSize(orientedJpeg)).toEqual({ width: 50, height: 100 })
    expect(parseImageHeaderDimensions(orientedJpeg)).toEqual({ width: 50, height: 100 })

    const paddedJpeg = buildJpegDataUrl({ width: 100, height: 50, extraFillFf: true })
    expect(parseImageHeaderDimensions(paddedJpeg)).toEqual({ width: 100, height: 50 })
  })

  test('parseHexRgba guards non-finite opacity and fillSelectionRgba fails closed on NaN channels', () => {
    const parsed = parseHexRgba('#ff0000', Number.NaN)
    expect(parsed).toEqual([255, 0, 0, 255])

    const buf = new Uint8ClampedArray([10, 20, 30, 255])
    const mask = new Uint8Array([1])
    const filled = fillSelectionRgba(buf, mask, parsed)
    expect([...filled]).toEqual([255, 0, 0, 255])

    expect(() => fillSelectionRgba(buf, mask, [255, 0, 0, Number.NaN])).toThrow(RangeError)
  })

  test('resizeSelectionToOriginalSize syncs instance.overrides.$root.fills for component instances with image fills', async () => {
    const doc = blank('Instance Original Size')
    doc.schemaVersion = 4
    const master = node('frame', 0, 0, 80, 60)
    master.component = { variants: {}, properties: {} }
    master.fills = [{ ...paint('#ffffff', 'image'), image: TINY_PNG_DATA_URL, fit: 'contain' }]
    doc.nodes[master.id] = master
    doc.pages[0].children.push(master.id)
    const instId = insertInstance(doc, master.id, doc.pages[0].id, { x: 120, y: 0 })
    const inst = doc.nodes[instId]
    inst.width = 40
    inst.height = 30
    inst.fills = [{ ...paint('#ffffff', 'image'), image: TINY_PNG_DATA_URL, fit: 'contain', transform: [2, 0, 0, 2, 0, 0] }]
    assertWasmValid(doc)

    const editor = makeEditor(doc)
    editor.select([instId])
    const ok = await resizeSelectionToOriginalSize(editor)
    expect(ok).toBe(true)

    const updated = editor.state.doc.nodes[instId]
    expect(updated.width).toBe(1)
    expect(updated.height).toBe(1)
    const rootFills = updated.instance?.overrides?.$root?.fills as DesignNode['fills'] | undefined
    expect(Array.isArray(rootFills)).toBe(true)
    expect(rootFills?.[0]?.fit).toBe('cover')
    expect(rootFills?.[0]?.transform).toBeUndefined()
    assertWasmValid(editor.state.doc)
  })

  test('image-crop transforms fail closed on NaN matrices while preserving finite fallback for non-finite deltas', () => {
    const bad: Matrix = [Number.NaN, 0, 0, 1, 0, 0]
    expect(() => resizeImageTransform(bad, 'se', 10, 10, 200, 200, false)).toThrow()
    expect(() => panImageTransform(bad, 10, 10, 200, 200)).toThrow()
    expect(() => rotateImageTransform(bad, 200, 200)).toThrow()
    expect(() => flipImageTransform(bad, 200, 200, 'horizontal')).toThrow()

    const identity: Matrix = [1, 0, 0, 1, 0, 0]
    expect(panImageTransform(identity, Number.POSITIVE_INFINITY, 0, 200, 200)).toEqual(identity)
  })

  test('svg-import-helpers collapses preserveSpace junctions cleanly, strips font control chars, rejects NaN geometry, and keeps effect wrapper groups', () => {
    const collapsed = collapseTextChunkWhitespace([
      { text: 'Hello ', preserveSpace: true },
      { text: '  world', preserveSpace: false },
    ])
    expect(collapsed.map(c => c.text).join('')).toBe('Hello world')

    expect(parseSvgFontFamily('"Inter\u0000Evil\r\nFont"')).toBe('InterEvilFont')

    expect(() =>
      subpathsToVectorGeometry(
        [{ start: { x: Number.NaN, y: 10 }, segments: [{ kind: 'line', to: { x: 20, y: 10 } }], closed: false }],
        'nonzero',
      ),
    ).toThrow()

    const doc = blank('SVG Collapse Effects')
    const root = node('frame', 0, 0, 200, 200)
    const wrapper = node('group', 0, 0, 100, 100)
    wrapper.opacity = 0.5
    wrapper.blend = 'normal'
    const child = node('rectangle', 0, 0, 100, 100)
    child.effects = [effect('shadow')]
    wrapper.children = [child.id]
    root.children = [wrapper.id]
    doc.nodes = { [root.id]: root, [wrapper.id]: wrapper, [child.id]: child }
    doc.pages[0].children = [root.id]

    collapseSvgWrappers(doc, root.id, new Set([wrapper.id]), new Set())
    expect(doc.nodes[wrapper.id]).toBeDefined()
    expect(root.children).toEqual([wrapper.id])
    expect(doc.nodes[child.id].opacity).toBe(1)

    // Non-normal blend wrapper over effect child also stays uncollapsed.
    wrapper.opacity = 1
    wrapper.blend = 'multiply'
    collapseSvgWrappers(doc, root.id, new Set([wrapper.id]), new Set())
    expect(doc.nodes[wrapper.id]).toBeDefined()
    expect(doc.nodes[child.id].blend).toBe('normal')
  })
})

describe('#7794 selection-colors, layer-find, vector-multi-edit', () => {
  test('replaceSelectionColor rejects non-whitelist paths and invalid colors', () => {
    const doc = blank('Selection Color Guard')
    const rect = node('rectangle', 0, 0, 100, 100)
    rect.fills = [paint('#ff0000')]
    doc.nodes[rect.id] = rect
    doc.pages[0].children.push(rect.id)
    const originalId = rect.id

    expect(() =>
      replaceSelectionColor(rect, [{ id: rect.id, path: 'id', field: 'fills', linked: false }], '#00ff00', false, doc),
    ).toThrow()
    expect(rect.id).toBe(originalId)

    const uses = selectionColors(doc, [rect.id])[0].uses
    expect(() => replaceSelectionColor(rect, uses, 'not-a-valid-color', false, doc)).toThrow()
    expect(rect.fills[0].color).toBe('#ff0000')
    assertWasmValid(doc)
  })

  test('replaceSelectionGradient rejects out-of-range opacity and promotes schemaVersion for angular/wide-gamut/spreadMethod', () => {
    const doc = blank('Selection Gradient Schema')
    expect(doc.schemaVersion).toBe(2)
    const rect = node('rectangle', 0, 0, 100, 100)
    rect.fills = [{
      ...paint('#ff0000', 'linear'),
      stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }],
    }]
    doc.nodes[rect.id] = rect
    doc.pages[0].children.push(rect.id)
    const uses = selectionGradients(doc, [rect.id])[0].uses

    expect(() =>
      replaceSelectionGradient(
        rect,
        uses,
        {
          kind: 'angular',
          color: 'color(display-p3 1 0 0)',
          angle: 45,
          opacity: 2.5,
          stops: [{ offset: 0, color: 'color(display-p3 1 0 0)' }, { offset: 1, color: '#0000ff' }],
        },
        false,
        doc,
      ),
    ).toThrow('Invalid opacity')
    expect(rect.fills[0].kind).toBe('linear')
    expect(rect.fills[0].opacity).toBe(1)

    replaceSelectionGradient(
      rect,
      uses,
      {
        kind: 'angular',
        color: 'color(display-p3 1 0 0)',
        angle: 45,
        opacity: 0.8,
        stops: [{ offset: 0, color: 'color(display-p3 1 0 0)' }, { offset: 1, color: '#0000ff' }],
      },
      false,
      doc,
    )
    expect(rect.fills[0].kind).toBe('angular')
    expect(rect.fills[0].opacity).toBe(0.8)
    expect(doc.schemaVersion).toBeGreaterThanOrEqual(4)
    assertWasmValid(doc)

    // Managed document preserves Display P3 stop color and upgrades schemaVersion >= 42 for spreadMethod.
    const managedDoc = blank('Managed Gradient')
    managedDoc.rasterProfile = 'figma'
    managedDoc.colorManagement = { ...defaultColorSettings(), documentSpace: 'display-p3', compositingSpace: 'display-p3' }
    const rect2 = node('rectangle', 0, 0, 100, 100)
    rect2.fills = [{
      ...paint('#ff0000', 'linear'),
      stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }],
    }]
    managedDoc.nodes[rect2.id] = rect2
    managedDoc.pages[0].children.push(rect2.id)
    const uses2 = selectionGradients(managedDoc, [rect2.id])[0].uses
    replaceSelectionGradient(
      rect2,
      uses2,
      {
        kind: 'linear',
        color: 'color(display-p3 1 0 0)',
        angle: 0,
        opacity: 0.9,
        spreadMethod: 'repeat',
        stops: [{ offset: 0, color: 'color(display-p3 1 0 0)' }, { offset: 1, color: '#0000ff' }],
      },
      false,
      managedDoc,
    )
    expect(rect2.fills[0].stops[0].color).toBe('color(display-p3 1 0 0)')
    expect(managedDoc.schemaVersion).toBeGreaterThanOrEqual(42)
    assertWasmValid(managedDoc)
  })

  test('layer-find supports whitespace-only regex queries, named capture groups $<name>, and enforces MAX_TEXT_CODE_UNITS on expanded text', () => {
    const doc = blank('Layer Find Regex')
    const t1 = node('text', 0, 0, 200, 40)
    t1.text = 'hello   world'
    const t2 = node('text', 0, 60, 200, 40)
    t2.text = 'abc-123'
    const t3 = node('text', 0, 120, 200, 40)
    const halfMax = Math.ceil(MAX_TEXT_CODE_UNITS / 2)
    t3.text = 'a'.repeat(halfMax)
    doc.nodes = { [t1.id]: t1, [t2.id]: t2, [t3.id]: t3 }
    doc.pages[0].children = [t1.id, t2.id, t3.id]

    expect(layerFindRegexStatus('   ', false, false, true)).toBe('ok')
    const wsResults = layerFindResults(doc, {
      query: '   ',
      scope: 'page',
      pageId: doc.pages[0].id,
      matchCase: false,
      wholeWords: false,
      types: new Set(),
      useRegex: true,
    })
    expect(wsResults.map(r => r.id)).toEqual([t1.id])

    const editor = makeEditor(doc)
    const namedRes = replaceLayerFindTextDetailed(
      editor,
      [{ id: t2.id }],
      '(?<word>[a-z]+)-(?<num>\\d+)',
      '$<num>:$<word>',
      true,
      false,
      'all',
      0,
      true,
    )
    expect(namedRes).toMatchObject({ changed: 1, editable: 1 })
    expect(editor.state.doc.nodes[t2.id].text).toBe('123:abc')

    // Prototype property names inside $<...> never leak Object.prototype methods.
    const protoRes = replaceLayerFindTextDetailed(
      editor,
      [{ id: t2.id }],
      '(?<n>123)',
      '$<toString>-$<n>',
      true,
      false,
      'all',
      0,
      true,
    )
    expect(protoRes.changed).toBe(1)
    expect(editor.state.doc.nodes[t2.id].text).toBe('-123:abc')

    // Regex expansion past MAX_TEXT_CODE_UNITS fails closed atomically.
    const beforeOverflow = editor.state.doc
    const overflowRes = replaceLayerFindTextDetailed(
      editor,
      [{ id: t3.id }],
      'a+',
      '$&$&$&$&',
      true,
      false,
      'all',
      0,
      true,
    )
    expect(overflowRes.changed).toBe(0)
    expect(overflowRes.rejection).toBeTruthy()
    expect(editor.state.doc).toBe(beforeOverflow)
    expect(editor.state.doc.nodes[t3.id].text.length).toBe(halfMax)
  })

  test('deleteSelectedVectorVertices cleans up TEXT_PATH_SOURCE_BINDING when exhausting one vector in multi-edit', () => {
    const doc = blank('Multi Vector Delete Cleanup')
    doc.schemaVersion = 10
    const freeVec = node('vector', 0, 0, 100, 100)
    freeVec.network = triangleNetwork(100)
    const keepVec = node('vector', 150, 0, 100, 100)
    keepVec.network = triangleNetwork(100)
    const pathText = node('text', 0, 150, 200, 40)
    pathText.text = 'On Path'
    pathText.bindings = { [TEXT_PATH_SOURCE_BINDING]: freeVec.id }
    doc.nodes = { [freeVec.id]: freeVec, [keepVec.id]: keepVec, [pathText.id]: pathText }
    doc.pages[0].children = [freeVec.id, keepVec.id, pathText.id]
    assertWasmValid(doc)

    const editor = makeEditor(doc)
    editor.select([freeVec.id, keepVec.id])
    editor.set({
      tool: 'vector',
      editingVertices: [
        vectorVertexKey(freeVec.id, 'v1'),
        vectorVertexKey(freeVec.id, 'v2'),
        vectorVertexKey(freeVec.id, 'v3'),
        vectorVertexKey(keepVec.id, 'v1'),
      ],
      editingVertex: vectorVertexKey(freeVec.id, 'v1'),
    })
    deleteSelectedVectorVertices(editor, 'figma', () => {})

    expect(editor.state.doc.nodes[freeVec.id]).toBeUndefined()
    expect(editor.state.doc.nodes[keepVec.id]).toBeDefined()
    expect(editor.state.doc.nodes[pathText.id].bindings?.[TEXT_PATH_SOURCE_BINDING]).toBeUndefined()
    assertWasmValid(editor.state.doc)
  })
})

describe('#7795 sketch-library-operations, sketch-library-replacement, sketch-flatten-bitmap', () => {
  test('registerCurrentDocumentAsLibrary fails closed when editor is readOnly, busy, or interactionActive', async () => {
    const doc = blank('Readonly Library Guard')
    setSketchDocumentTypeInDraft(doc, 'library')
    const editor = makeEditor(doc)
    editor.setMutationRestriction('Read-only document', 'file-readonly')
    expect(await registerCurrentDocumentAsLibrary(editor, 'en')).toBe(false)

    const doc2 = blank('Busy Library Guard')
    setSketchDocumentTypeInDraft(doc2, 'library')
    const editor2 = makeEditor(doc2)
    editor2.set({ busy: true })
    expect(await registerCurrentDocumentAsLibrary(editor2, 'en')).toBe(false)
    editor2.set({ busy: false })
    editor2.begin('drag')
    expect(await registerCurrentDocumentAsLibrary(editor2, 'en')).toBe(false)
    editor2.cancel()
  })

  test('previewLibrarySwaps and previewLibraryResources guard prototype keys with Object.hasOwn', () => {
    const doc = blank('Library Proto Guard')
    doc.schemaVersion = 4
    doc.designSystem = emptySystem()
    const libPageId = uid()
    doc.pages.push({ id: libPageId, name: 'Lib', children: [], background: '#ffffff' })
    doc.designSystem.libraries['lib-b'] = {
      name: 'Lib B',
      version: 1,
      digest: 'abc',
      pageId: libPageId,
      nodeMap: {},
      componentIds: [],
    }
    expect(() => previewLibrarySwaps(doc, 'toString', 'lib-b')).not.toThrow()
    expect(previewLibrarySwaps(doc, 'toString', 'lib-b')).toEqual([])
    expect(previewLibrarySwaps(doc, 'lib-b', 'constructor')).toEqual([])
    expect(previewLibraryResources(doc, 'toString', 'lib-b', 'all')).toEqual([])
  })

  test('flattenSelectionToBitmap migrates prototypeExtendedKeys and prunes TEXT_PATH_SOURCE_BINDING', async () => {
    const doc = blank('Flatten Extended Keys & TextPath')
    doc.schemaVersion = 37
    const vec = node('vector', 0, 0, 100, 80)
    vec.network = triangleNetwork(80)
    const pathText = node('text', 0, 120, 200, 40)
    pathText.text = 'Follow Vector'
    pathText.bindings = { [TEXT_PATH_SOURCE_BINDING]: vec.id }
    doc.nodes = { [vec.id]: vec, [pathText.id]: pathText }
    doc.pages[0].children = [vec.id, pathText.id]
    doc.prototype = {
      interactions: {
        [vec.id]: [{ trigger: 'key', key: 'K', actions: [{ kind: 'back' }] }],
      },
    }
    writePrototypeInteractionKey(doc, vec.id, 0, 'Cmd+K')
    doc.designSystem ??= emptySystem()
    doc.designSystem.sketchContainers ??= {}
    doc.designSystem.sketchContainers[PROTOTYPE_EXTENDED_KEYS_BINDING] = {
      [vec.id]: { 0: 'Cmd+K' },
    }
    assertWasmValid(doc)

    const editor = makeEditor(doc)
    editor.select([vec.id])
    const ok = await flattenSelectionToBitmap(editor)
    expect(ok).toBe(true)

    const newId = editor.state.selection[0]
    expect(newId).toBeTruthy()
    expect(newId).not.toBe(vec.id)
    expect(editor.state.doc.nodes[vec.id]).toBeUndefined()
    expect(editor.state.doc.prototype?.interactions[newId]).toHaveLength(1)
    expect(readPrototypeExtendedKey(editor.state.doc, newId, 0)).toBe('Cmd+K')
    const directMap = editor.state.doc.designSystem?.sketchContainers?.[PROTOTYPE_EXTENDED_KEYS_BINDING] as Record<string, unknown>
    expect(directMap?.[vec.id]).toBeUndefined()
    expect(directMap?.[newId]).toEqual({ 0: 'Cmd+K' })
    expect(editor.state.doc.nodes[pathText.id].bindings?.[TEXT_PATH_SOURCE_BINDING]).toBeUndefined()
    assertWasmValid(editor.state.doc)
  })
})

describe('#7805 selection-scale, duplicate-graph, outline-command', () => {
  test('selection-scale clamps extreme scale factor dims/network/geometry within kernel 1e7 bounds and guards styleRefs lookups', () => {
    const doc = blank('Extreme Scale Bake')
    const rect = node('rectangle', 0, 0, 2000, 2000)
    rect.styleRefs = { fills: 'toString', strokes: 'constructor' }
    const vec = node('vector', 0, 0, 2000, 2000)
    vec.network = triangleNetwork(2000)
    const curveVec = node('vector', 0, 0, 2000, 2000)
    curveVec.vectorGeometry = {
      fillRule: 'nonzero',
      fill: [{ move: [0, 0] }, { line: [2000, 0] }, { cubic: [2000, 1000, 1000, 2000, 2000, 2000] }, 'close'],
      stroke: [{ move: [0, 0] }, { line: [2000, 2000] }],
    }
    doc.schemaVersion = 16
    doc.designSystem = emptySystem()
    doc.nodes = { [rect.id]: rect, [vec.id]: vec, [curveVec.id]: curveVec }
    doc.pages[0].children = [rect.id, vec.id, curveVec.id]

    const plan = prepareSelectionScaleBake(doc, doc.pages[0].id, [rect.id, vec.id, curveVec.id], 10000, 4)
    applySelectionScaleBake(doc, plan)

    expect(doc.nodes[rect.id].width).toBe(1e7)
    expect(doc.nodes[rect.id].height).toBe(1e7)
    expect(doc.nodes[vec.id].network?.vertices.every(v => Math.abs(v.x) <= 1e7 && Math.abs(v.y) <= 1e7)).toBe(true)
    const fillCurves = doc.nodes[curveVec.id].vectorGeometry?.fill ?? []
    expect(fillCurves.every(cmd => {
      if (cmd === 'close') return true
      const vals = 'move' in cmd ? cmd.move : 'line' in cmd ? cmd.line : 'quad' in cmd ? cmd.quad : cmd.cubic
      return vals.every(v => Math.abs(v) <= 1e7)
    })).toBe(true)
    delete doc.nodes[rect.id].styleRefs
    assertWasmValid(doc)

    // Negative controls: ordinary 2x and 0.01x downscale remain exact.
    const smallDoc = blank('Small Scale Negative Control')
    const small = node('rectangle', 0, 0, 0.5, 0.5)
    smallDoc.nodes[small.id] = small
    smallDoc.pages[0].children = [small.id]
    const smallPlan = prepareSelectionScaleBake(smallDoc, smallDoc.pages[0].id, [small.id], 0.01, 4)
    applySelectionScaleBake(smallDoc, smallPlan)
    expect(smallDoc.nodes[small.id].width).toBeCloseTo(0.005, 10)
    expect(smallDoc.nodes[small.id].height).toBeCloseTo(0.005, 10)
    assertWasmValid(smallDoc)
  })

  test('duplicateGraph cross-doc copy bumps schemaVersion for prototype flows/interactions and preserves prototypeExtendedKeys', () => {
    const src = blank('Src Cross-Doc Proto')
    src.schemaVersion = 37
    const frame = node('frame', 0, 0, 300, 200)
    src.nodes = { [frame.id]: frame }
    src.pages[0].children = [frame.id]
    src.prototype = {
      flows: [{ id: uid(), name: 'Flow 1', startNode: frame.id }],
      interactions: {
        [frame.id]: [{ trigger: 'key', key: 'K', actions: [{ kind: 'back' }] }],
      },
    }
    writePrototypeInteractionKey(src, frame.id, 0, 'Cmd+K')
    src.designSystem ??= emptySystem()
    src.designSystem.sketchContainers ??= {}
    src.designSystem.sketchContainers[PROTOTYPE_EXTENDED_KEYS_BINDING] = {
      [frame.id]: 'Cmd+K',
    }
    assertWasmValid(src)

    const dst = blank('Dst Low Schema')
    expect(dst.schemaVersion).toBe(2)
    const dup = duplicateGraph(
      dst,
      { nodes: { [frame.id]: frame }, roots: [frame.id], document: src },
      { page: dst.pages[0].id },
    )
    const copiedId = dup.ids.get(frame.id)
    expect(copiedId).toBeTruthy()
    expect(dst.schemaVersion).toBeGreaterThanOrEqual(37)
    expect(dst.prototype?.flows).toHaveLength(1)
    expect(dst.prototype?.flows?.[0].startNode).toBe(copiedId)
    expect(dst.prototype?.interactions[copiedId ?? '']).toHaveLength(1)
    expect(readPrototypeExtendedKey(dst, copiedId ?? '', 0)).toBe('Cmd+K')
    const dstDirect = dst.designSystem?.sketchContainers?.[PROTOTYPE_EXTENDED_KEYS_BINDING] as Record<string, unknown>
    expect(dstDirect?.[copiedId ?? '']).toBe('Cmd+K')
    assertWasmValid(dst)
  })

  test('applyOutlinePlan empty replace branch cleans up prototype flows/interactions, reviews, animations, connectors, and textPath bindings', () => {
    const doc = blank('Outline Empty Replace Cleanup')
    doc.schemaVersion = 37
    const srcFrame = node('frame', 0, 0, 120, 80)
    srcFrame.strokes = [stroke('#000000', 2)]
    const keepRect = node('rectangle', 200, 0, 80, 80)
    const conn = node('vector', 0, 0, 100, 10)
    conn.fills = []
    conn.connector = {
      from: { point: { x: 120, y: 40 }, nodeId: srcFrame.id, anchor: { x: 1, y: 0.5 } },
      to: { point: { x: 200, y: 40 }, nodeId: keepRect.id, anchor: { x: 0, y: 0.5 } },
      style: 'straight',
    }
    const pathText = node('text', 0, 120, 120, 30)
    pathText.text = 'Linked'
    pathText.bindings = { [TEXT_PATH_SOURCE_BINDING]: srcFrame.id }
    doc.nodes = {
      [srcFrame.id]: srcFrame,
      [keepRect.id]: keepRect,
      [conn.id]: conn,
      [pathText.id]: pathText,
    }
    doc.pages[0].children = [srcFrame.id, keepRect.id, conn.id, pathText.id]
    doc.prototype = {
      startNode: srcFrame.id,
      flows: [{ id: uid(), name: 'Main Flow', startNode: srcFrame.id }],
      interactions: {
        [srcFrame.id]: [{ trigger: 'key', key: 'K', actions: [{ kind: 'back' }] }],
        [keepRect.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: srcFrame.id }] }],
      },
    }
    writePrototypeInteractionKey(doc, srcFrame.id, 0, 'Cmd+K')
    doc.reviews = [
      {
        id: uid(),
        pageId: doc.pages[0].id,
        nodeId: srcFrame.id,
        position: { x: 10, y: 10 },
        kind: 'annotation',
        resolved: false,
        messages: [{ id: uid(), author: 'QA', text: 'Note', createdAt: 1 }],
      },
      {
        id: uid(),
        pageId: doc.pages[0].id,
        nodeId: srcFrame.id,
        position: { x: 15, y: 20 },
        kind: 'comment',
        resolved: false,
        messages: [{ id: uid(), author: 'QA', text: 'Comment', createdAt: 2 }],
      },
    ]
    doc.animations = [createClip(doc, doc.pages[0].id, [srcFrame.id])]
    assertWasmValid(doc)

    applyOutlinePlan(doc, {
      mutations: [{ kind: 'replace', sourceId: srcFrame.id, roots: [] }],
      additions: [],
      textPlans: new Map(),
      selection: [],
    })

    expect(doc.nodes[srcFrame.id]).toBeUndefined()
    expect(doc.prototype?.startNode).toBeUndefined()
    expect(doc.prototype?.flows).toBeUndefined()
    expect(doc.prototype?.interactions[srcFrame.id]).toBeUndefined()
    expect(doc.prototype?.interactions[keepRect.id]).toBeUndefined()
    expect(doc.reviews?.some(r => r.nodeId === srcFrame.id)).toBe(false)
    expect(doc.reviews).toHaveLength(1)
    expect(doc.reviews?.[0].kind).toBe('comment')
    expect(doc.animations ?? []).toHaveLength(0)
    expect(doc.nodes[conn.id].connector?.from.nodeId).toBeUndefined()
    expect(doc.nodes[pathText.id].bindings?.[TEXT_PATH_SOURCE_BINDING]).toBeUndefined()
    assertWasmValid(doc)
  })
})
