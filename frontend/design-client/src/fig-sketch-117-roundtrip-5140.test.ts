import { readFileSync } from 'node:fs'
import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { parseDocumentJson } from './document-compact-json'
import { Editor } from './engine'
import {
  VectorEngine,
  export_fig_json,
  export_sketch_json,
  import_sketch_json,
} from './generated/design-kernel/design_kernel'
import { importFig } from './import-fig'
import { decodeDocumentBinary, encodeDocumentBinary } from './kernel/binfmt'
import { validateDocument, type DesignDocument, type DesignNode } from './model'

const FIXTURE_117 = readFileSync(
  new URL('../../../testing/fixtures/user-regression-20261109/117.sketch', import.meta.url),
)
const FONT_BYTES = readFileSync(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url))

const editors: Editor[] = []
function trackEditor(doc: DesignDocument): Editor {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

type Camera = { zoom: number; x: number; y: number }

function findArtboard117(doc: DesignDocument): { pageId: string; board: DesignNode } {
  for (const page of doc.pages) {
    for (const id of page.children) {
      const node = doc.nodes[id]
      if (node && node.visible && !node.locked && node.name === '117') {
        return { pageId: page.id, board: node }
      }
    }
  }
  throw new Error('Artboard 117 not found')
}

function cameraForBoard(board: DesignNode): Camera {
  const zoom = Math.min(2, 225 / Math.max(board.width, board.height))
  return {
    zoom,
    x: 30 - board.transform[4] * zoom,
    y: 30 - board.transform[5] * zoom,
  }
}

function renderArtboard320(doc: DesignDocument, pageName: string, view: Camera): Uint8Array {
  const page = doc.pages.find(p => p.name === pageName)
  if (!page) throw new Error(`Page ${pageName} not found`)
  const engine = new VectorEngine()
  try {
    engine.load_font(FONT_BYTES)
    engine.load_document(JSON.stringify(doc))
    return engine.render_rgba(JSON.stringify({
      pageId: page.id,
      width: 320,
      height: 320,
      transparent: true,
      grid: false,
      rasterProfile: 'figma',
      view,
    }))
  } finally {
    engine.free()
  }
}

function diffPixels(a: Uint8Array, b: Uint8Array): { changed: number; maxRgb: number; maxAlpha: number } {
  let changed = 0
  let maxRgb = 0
  let maxAlpha = 0
  for (let i = 0; i < a.length; i += 4) {
    const dr = Math.abs(a[i] - b[i])
    const dg = Math.abs(a[i + 1] - b[i + 1])
    const db = Math.abs(a[i + 2] - b[i + 2])
    const da = Math.abs(a[i + 3] - b[i + 3])
    if (dr || dg || db || da) {
      changed += 1
      maxRgb = Math.max(maxRgb, dr, dg, db)
      maxAlpha = Math.max(maxAlpha, da)
    }
  }
  return { changed, maxRgb, maxAlpha }
}

describe('117.sketch full-artboard Sketch -> FIG roundtrip fidelity (#5140)', () => {
  it('preserves exact 320x320 Figma-profile pixels on original and moved (13, 9) artboards plus Sketch control', () => {
    const source = parseDocumentJson(import_sketch_json(FIXTURE_117)).document as DesignDocument
    validateDocument(source)
    expect(Object.keys(source.nodes)).toHaveLength(752)

    const { pageId, board } = findArtboard117(source)
    const sourcePage = source.pages.find(p => p.id === pageId)
    if (!sourcePage) throw new Error('Source page missing')
    const origCamera = cameraForBoard(board)

    // 1. Original artboard: baseline vs FIG roundtrip vs Sketch control
    const origBaseline = renderArtboard320(source, sourcePage.name, origCamera)
    const origFigBytes = export_fig_json(JSON.stringify(source))
    const origFigDoc = importFig(origFigBytes).document
    validateDocument(origFigDoc)
    expect(Object.keys(origFigDoc.nodes)).toHaveLength(752)

    const origFigRender = renderArtboard320(origFigDoc, sourcePage.name, origCamera)
    expect(diffPixels(origBaseline, origFigRender)).toEqual({ changed: 0, maxRgb: 0, maxAlpha: 0 })

    const origSketchDoc = parseDocumentJson(
      import_sketch_json(export_sketch_json(JSON.stringify(source))),
    ).document as DesignDocument
    validateDocument(origSketchDoc)
    const origSketchRender = renderArtboard320(origSketchDoc, sourcePage.name, origCamera)
    expect(diffPixels(origBaseline, origSketchRender)).toEqual({ changed: 0, maxRgb: 0, maxAlpha: 0 })

    // 2. Moved artboard (+13, +9) with cold .fd save/reopen and undo/redo binary equality
    const editor = trackEditor(source)
    const beforeMoveFd = encodeDocumentBinary(editor.authoredDocument)
    editor.change('move artboard 117', draft => {
      const target = draft.nodes[board.id]
      if (!target) throw new Error('Target board missing')
      target.transform = [
        target.transform[0],
        target.transform[1],
        target.transform[2],
        target.transform[3],
        target.transform[4] + 13,
        target.transform[5] + 9,
      ]
    })
    const movedFd = encodeDocumentBinary(editor.authoredDocument)
    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeMoveFd)
    editor.redo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(movedFd)

    const coldMoved = decodeDocumentBinary(movedFd) as DesignDocument
    validateDocument(coldMoved)
    const movedBoard = findArtboard117(coldMoved).board
    const movedCamera = cameraForBoard(movedBoard)

    const movedBaseline = renderArtboard320(coldMoved, sourcePage.name, movedCamera)
    const movedFigDoc = importFig(export_fig_json(JSON.stringify(coldMoved))).document
    validateDocument(movedFigDoc)
    expect(Object.keys(movedFigDoc.nodes)).toHaveLength(752)
    const movedFigRender = renderArtboard320(movedFigDoc, sourcePage.name, movedCamera)
    expect(diffPixels(movedBaseline, movedFigRender)).toEqual({ changed: 0, maxRgb: 0, maxAlpha: 0 })

    const movedSketchDoc = parseDocumentJson(
      import_sketch_json(export_sketch_json(JSON.stringify(coldMoved))),
    ).document as DesignDocument
    validateDocument(movedSketchDoc)
    const movedSketchRender = renderArtboard320(movedSketchDoc, sourcePage.name, movedCamera)
    expect(diffPixels(movedBaseline, movedSketchRender)).toEqual({ changed: 0, maxRgb: 0, maxAlpha: 0 })

    // 3. Untrusted foreign meta.json (wrong generator) must NOT apply Futureox retention tables
    const files = unzipSync(origFigBytes)
    const meta = JSON.parse(strFromU8(files['meta.json'])) as Record<string, unknown>
    expect(meta.generator).toBe('futureox-design')
    expect(meta.futureox_text_fallback_weights).toBeTruthy()
    expect(meta.futureox_sketch_backdrop_effects).toBeTruthy()
    meta.generator = 'external-untrusted-tool'
    files['meta.json'] = strToU8(JSON.stringify(meta))
    const foreignBytes = zipSync(files)
    const foreignDoc = importFig(foreignBytes).document
    validateDocument(foreignDoc)
    const foreignSketchBackdrops = Object.values(foreignDoc.nodes).flatMap(n =>
      n.effects.filter(e => e.kind === 'background-blur' && e.sketchBackdrop),
    )
    expect(foreignSketchBackdrops).toHaveLength(0)
  }, 60_000)
})
