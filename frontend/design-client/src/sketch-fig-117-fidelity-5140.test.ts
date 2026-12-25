import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { parseDocumentJson } from './document-compact-json'
import { Editor } from './engine'
import { importFig } from './import-fig'
import { validateDocument, type DesignDocument } from './model'
import {
  export_fig_json,
  export_sketch_json,
  forma_decode_json,
  forma_encode_json,
  import_sketch_json,
  VectorEngine,
} from './generated/design-kernel/design_kernel'

const fixture = new URL('../../../testing/fixtures/user-regression-20261109/117.sketch', import.meta.url)
const font = new URL('../public/fonts/NotoSansSC.ttf', import.meta.url)

function render(doc: DesignDocument, options: Record<string, unknown>): Uint8Array {
  const engine = new VectorEngine()
  try {
    engine.load_font(readFileSync(font))
    engine.load_document(JSON.stringify(doc))
    return engine.render_rgba(JSON.stringify(options))
  } finally {
    engine.free()
  }
}

function renderOptions(pageId: string, x: number, y: number, zoom: number) {
  return {
    pageId,
    width: 320,
    height: 320,
    view: { x: 30 - x * zoom, y: 30 - y * zoom, zoom },
    transparent: true,
    grid: false,
    rasterProfile: 'figma',
  }
}

test('117.sketch Sketch → FIG → import preserves pixels, authored semantics, FD reopen and undo/redo (#5140)', () => {
  const raw = readFileSync(fixture)
  if (raw.subarray(0, 40).toString().startsWith('version https://git-lfs')) return
  const source = parseDocumentJson(import_sketch_json(raw)).document as DesignDocument
  validateDocument(source)
  expect(Object.keys(source.nodes)).toHaveLength(752)
  const board = source.pages[0].children.map(id => source.nodes[id]).find(node => node.name === '117')!
  expect(board.children).toHaveLength(132)
  const zoom = Math.min(2, 225 / Math.max(board.width, board.height))
  const options = renderOptions(source.pages[0].id, board.transform[4], board.transform[5], zoom)
  const baseline = render(source, options)
  expect(baseline.length).toBe(320 * 320 * 4)
  expect(baseline.some(byte => byte !== 0)).toBe(true)

  const figBytes = export_fig_json(JSON.stringify(source))
  const reopened = validateDocument(importFig(figBytes).document)
  expect(Object.keys(reopened.nodes)).toHaveLength(752)
  const reopenedPage = reopened.pages.find(page => page.name === source.pages[0].name)!
  expect(render(reopened, { ...options, pageId: reopenedPage.id })).toEqual(baseline)

  const find = (doc: DesignDocument, name: string) =>
    Object.values(doc.nodes).find(node => node.name === name)!
  const clock = find(reopened, '14:37:30')
  expect(clock.textStyle?.weight).toBe(400)
  expect(clock.textRuns?.[0].weight).toBeUndefined()
  expect(clock.textRuns?.[0].paragraph?.minimumLineHeight).toBeCloseTo(33.48799896240234, 8)
  expect(clock.textRuns?.[0].paragraph?.maximumLineHeight).toBeCloseTo(33.48799896240234, 8)
  expect(find(reopened, '精品可视化素材淘宝店').textStyle?.wrap).toBe(true)
  const blur = find(reopened, '矩形 5').effects[0]
  expect(blur).toMatchObject({ kind: 'background-blur', sketchBackdrop: true })
  const shadow = find(reopened, '精品可视化素材淘宝店').effects[0]
  expect(shadow).toMatchObject({ kind: 'shadow', shadowKnockout: true, sketchShadowOffset: true })
  const ellipse = find(reopened, '椭圆 53')
  expect(ellipse.network?.edges[4]).toMatchObject({ c1: { x: 7, y: 0 } })
  expect(ellipse.network?.edges[4].c2).toBeUndefined()

  const sketchRound = parseDocumentJson(
    import_sketch_json(export_sketch_json(JSON.stringify(source))),
  ).document as DesignDocument
  expect(Object.keys(sketchRound.nodes)).toHaveLength(752)
  const sketchPage = sketchRound.pages.find(page => page.name === source.pages[0].name)!
  expect(render(sketchRound, { ...options, pageId: sketchPage.id })).toEqual(baseline)

  const editor = new Editor(parseDocumentJson(JSON.stringify(source)))
  try {
    const before = JSON.stringify(editor.authoredDocument)
    editor.change('Move 117 artboard', draft => {
      const target = draft.nodes[board.id]
      target.transform[4] += 13
      target.transform[5] += 9
    })
    const moved = JSON.stringify(editor.authoredDocument)
    expect(moved).not.toBe(before)
    editor.undo()
    expect(JSON.stringify(editor.authoredDocument)).toBe(before)
    editor.redo()
    expect(JSON.stringify(editor.authoredDocument)).toBe(moved)

    const cold = parseDocumentJson(forma_decode_json(forma_encode_json(moved))) as DesignDocument
    validateDocument(cold)
    expect(Object.keys(cold.nodes)).toHaveLength(752)
    const movedBoard = cold.nodes[board.id]
    expect(movedBoard.transform[4]).toBeCloseTo(board.transform[4] + 13, 9)
    expect(movedBoard.transform[5]).toBeCloseTo(board.transform[5] + 9, 9)
    const movedPage = cold.pages.find(page => page.name === source.pages[0].name)!
    const movedOptions = renderOptions(
      movedPage.id,
      movedBoard.transform[4],
      movedBoard.transform[5],
      zoom,
    )
    expect(render(cold, movedOptions)).toEqual(baseline)

    const movedFig = importFig(export_fig_json(JSON.stringify(cold))).document
    const movedFigPage = movedFig.pages.find(page => page.name === movedPage.name)!
    expect(render(movedFig, { ...movedOptions, pageId: movedFigPage.id })).toEqual(baseline)

    const movedSketch = parseDocumentJson(
      import_sketch_json(export_sketch_json(JSON.stringify(cold))),
    ).document as DesignDocument
    expect(Object.keys(movedSketch.nodes)).toHaveLength(752)
    const movedSketchPage = movedSketch.pages.find(page => page.name === movedPage.name)!
    expect(render(movedSketch, { ...movedOptions, pageId: movedSketchPage.id })).toEqual(baseline)
  } finally {
    editor.dispose()
  }
}, 180_000)

test('117.sketch CPU source reference digest stays synchronized with verified native oracle (#6172)', () => {
  const raw = readFileSync(fixture)
  if (raw.subarray(0, 40).toString().startsWith('version https://git-lfs')) return
  const source = parseDocumentJson(import_sketch_json(raw)).document as DesignDocument
  validateDocument(source)
  const board = source.pages[0].children.map(id => source.nodes[id]).find(node => node.name === '117')!
  const zoom = Math.min(2, 225 / Math.max(board.width, board.height))
  const options = renderOptions(source.pages[0].id, board.transform[4], board.transform[5], zoom)
  const baseline = render(source, options)
  // Verified against native Rust oracle after exact curve-tangent strokes (#6736, ce24f0289)
  // on 117.sketch's 68 curved stroked vectors; isolated from the roundtrip test above so a
  // source-digest change never masks FIG/Sketch/FD roundtrip acceptance (#6172).
  expect(createHash('sha256').update(baseline).digest('hex'))
    .toBe('0863dde76fd1705fcf9f6ca77ddfa94ceece43fdbb2d0b6fdbab6552140f440a')
}, 60_000)
