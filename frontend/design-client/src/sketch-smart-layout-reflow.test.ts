import { parseDocumentJson } from './document-compact-json'
import { expect, test } from 'vitest'
import { strFromU8, unzipSync, zipSync } from 'fflate'
import { export_sketch_json, import_sketch_json } from './generated/design-kernel/design_kernel'
import { selectionLocalBounds } from './canvas-view'
import { Editor } from './engine'
import { TranslationPreviewPlan, translationOnlyChanges } from './kernel/translation-preview'
import type { DesignDocument } from './model'

const text = (value: unknown) => new TextEncoder().encode(JSON.stringify(value))
const DOCUMENT = '11111111-1111-4111-8111-111111111111'
const PAGE = '22222222-2222-4222-8222-222222222222'
const LINKS = '33333333-3333-4333-8333-333333333333'
const GROUP_1 = '44444444-4444-4444-8444-444444444444'
const GROUP_2 = '55555555-5555-4555-8555-555555555555'

const archive = () => zipSync({
  'meta.json': text({ app: 'com.bohemiancoding.sketch3', appVersion: '69.2', version: 134 }),
  'document.json': text({ _class: 'document', do_objectID: DOCUMENT, pages: [{ _ref: `pages/${PAGE}` }] }),
  [`pages/${PAGE}.json`]: text({
    _class: 'page', do_objectID: PAGE, name: 'Page', layers: [{
      _class: 'group', do_objectID: LINKS, name: 'Links',
      frame: { _class: 'rect', x: 16, y: 20, width: 213, height: 79 },
      groupLayout: { _class: 'MSImmutableInferredGroupLayout', axis: 0, layoutAnchor: 0 },
      layers: [
        {
          _class: 'rectangle', do_objectID: GROUP_1, name: 'Group 1', isVisible: true,
          frame: { _class: 'rect', x: 0, y: 0, width: 86, height: 76 },
        },
        {
          _class: 'rectangle', do_objectID: GROUP_2, name: 'Group 2', isVisible: true,
          frame: { _class: 'rect', x: 128, y: 3, width: 85, height: 76 },
        },
      ],
    }],
  }),
})

test('a second page root still reflows when a Smart Layout child hides', () => {
  const checkbox = '66666666-6666-4666-8666-666666666661'
  const title = '66666666-6666-4666-8666-666666666662'
  const helper = '66666666-6666-4666-8666-666666666663'
  const boxId = '66666666-6666-4666-8666-666666666664'
  const report = parseDocumentJson(import_sketch_json(zipSync({
    'meta.json': text({ app: 'com.bohemiancoding.sketch3', appVersion: '69.2', version: 134 }),
    'document.json': text({ _class: 'document', do_objectID: DOCUMENT, pages: [{ _ref: `pages/${PAGE}` }] }),
    [`pages/${PAGE}.json`]: text({
      _class: 'page', do_objectID: PAGE, name: 'Page', layers: [
        {
          _class: 'group', do_objectID: LINKS, name: 'Links',
          frame: { _class: 'rect', x: 280, y: 80, width: 213, height: 79 },
          groupLayout: { _class: 'MSImmutableInferredGroupLayout', axis: 0, layoutAnchor: 0 },
          layers: [
            { _class: 'rectangle', do_objectID: GROUP_1, name: 'Group 1', isVisible: true, frame: { _class: 'rect', x: 0, y: 0, width: 86, height: 76 } },
            { _class: 'rectangle', do_objectID: GROUP_2, name: 'Group 2', isVisible: true, frame: { _class: 'rect', x: 128, y: 3, width: 85, height: 76 } },
          ],
        },
        {
          _class: 'group', do_objectID: checkbox, name: 'Checkbox group',
          frame: { _class: 'rect', x: 80, y: 80, width: 127, height: 79 },
          groupLayout: { _class: 'MSImmutableInferredGroupLayout', axis: 1, layoutAnchor: 0 },
          layers: [
            { _class: 'rectangle', do_objectID: title, name: 'Group title', isVisible: true, frame: { _class: 'rect', x: 0, y: 0, width: 123, height: 14 } },
            { _class: 'rectangle', do_objectID: helper, name: 'Group helper text', isVisible: true, frame: { _class: 'rect', x: 0, y: 22, width: 73, height: 19 } },
            { _class: 'rectangle', do_objectID: boxId, name: 'Checkbox', isVisible: true, frame: { _class: 'rect', x: 0, y: 57, width: 127, height: 22 } },
          ],
        },
      ],
    }),
  }))) as { document: DesignDocument }
  const editor = new Editor(report.document)
  const box = (id: string) => {
    const node = editor.state.doc.nodes[id]
    return [node.transform[4], node.transform[5], node.width, node.height]
  }
  try {
    editor.update([helper], node => { node.visible = false }, '隐藏图层')
    expect(box(checkbox)).toEqual([80, 80, 127, 52])
    expect(box(boxId)).toEqual([0, 30, 127, 22])
    expect(box(LINKS)).toEqual([280, 80, 213, 79])
    editor.update([GROUP_2], node => { node.visible = false }, '隐藏图层')
    expect(box(LINKS)).toEqual([280, 80, 128, 79])
    expect(box(GROUP_1)).toEqual([0, 0, 86, 76])
    expect(selectionLocalBounds(editor.state.doc, LINKS)).toMatchObject({ x: 0, y: 0, width: 128, height: 79 })
    expect(selectionLocalBounds(editor.state.doc, checkbox)).toMatchObject({ x: 0, y: 0, width: 127, height: 52 })
  } finally {
    editor.dispose()
  }
})

test('hiding a Sketch Smart Layout child hugs the group and undo restores the static frames', () => {
  const report = parseDocumentJson(import_sketch_json(archive())) as { document: DesignDocument }
  const editor = new Editor(report.document)
  const box = (id: string) => {
    const node = editor.state.doc.nodes[id]
    return [node.transform[4], node.transform[5], node.width, node.height]
  }
  try {
    expect(box(LINKS)).toEqual([16, 20, 213, 79])
    expect(box(GROUP_1)).toEqual([0, 0, 86, 76])
    expect(box(GROUP_2)).toEqual([128, 3, 85, 76])

    editor.select([GROUP_2])
    editor.updateProperties([GROUP_2], node => { node.visible = false }, '隐藏图层')
    expect(editor.state.version).toBe(1)
    expect(box(LINKS)).toEqual([16, 20, 128, 79])
    expect(box(GROUP_1)).toEqual([0, 0, 86, 76])
    expect(box(GROUP_2)).toEqual([128, 3, 85, 76])

    editor.undo()
    expect(box(LINKS)).toEqual([16, 20, 213, 79])
    expect(box(GROUP_1)).toEqual([0, 0, 86, 76])
    expect(box(GROUP_2)).toEqual([128, 3, 85, 76])
    expect(editor.canUndo).toBe(false)
  } finally {
    editor.dispose()
  }
})

test.each([
  { anchor: 1, hiddenGroup: [35, 0, 130, 40], widenedGroup: [-5, 0, 210, 40] },
  { anchor: 2, hiddenGroup: [70, 0, 130, 40], widenedGroup: [-10, 0, 210, 40] },
] as const)('Smart Layout anchor $anchor reflows on hide/widen, declines child pose shortcuts, undoes, and re-exports', ({ anchor, hiddenGroup, widenedGroup }) => {
  const g = '66666666-6666-4666-8666-666666666670'
  const a = '66666666-6666-4666-8666-666666666671'
  const b = '66666666-6666-4666-8666-666666666672'
  const c = '66666666-6666-4666-8666-666666666673'
  const report = parseDocumentJson(import_sketch_json(zipSync({
    'meta.json': text({ app: 'com.bohemiancoding.sketch3', appVersion: '69.2', version: 134 }),
    'document.json': text({ _class: 'document', do_objectID: DOCUMENT, pages: [{ _ref: `pages/${PAGE}` }] }),
    [`pages/${PAGE}.json`]: text({
      _class: 'page', do_objectID: PAGE, name: 'Page', layers: [{
        _class: 'group', do_objectID: g, name: 'Row',
        frame: { _class: 'rect', x: 0, y: 0, width: 200, height: 40 },
        groupLayout: { _class: 'MSImmutableInferredGroupLayout', axis: 0, layoutAnchor: anchor, minSize: 120, maxSize: 280 },
        layers: [
          { _class: 'rectangle', do_objectID: a, name: 'a', isVisible: true, frame: { _class: 'rect', x: 10, y: 5, width: 40, height: 20 } },
          { _class: 'rectangle', do_objectID: b, name: 'b', isVisible: true, frame: { _class: 'rect', x: 70, y: 5, width: 50, height: 20 } },
          { _class: 'rectangle', do_objectID: c, name: 'c', isVisible: true, frame: { _class: 'rect', x: 140, y: 5, width: 40, height: 20 } },
        ],
      }],
    }),
  }))) as { document: DesignDocument }
  const editor = new Editor(report.document)
  const box = (id: string) => {
    const node = editor.state.doc.nodes[id]
    return [node.transform[4], node.transform[5], node.width, node.height]
  }
  try {
    expect(box(g)).toEqual([0, 0, 200, 40])
    expect(box(a)).toEqual([10, 5, 40, 20])
    expect(box(b)).toEqual([70, 5, 50, 20])
    expect(box(c)).toEqual([140, 5, 40, 20])

    // Moving the Smart Layout group itself is a valid translation preview,
    // while moving a child inside it declines the pose shortcut.
    const base = editor.state.doc
    const groupPlan = new TranslationPreviewPlan(base, [g])
    expect(groupPlan.accepts({ [g]: { transform: [1, 0, 0, 1, 24, 0] } })).toBe(true)
    const childPlan = new TranslationPreviewPlan(base, [b])
    expect(childPlan.accepts({ [b]: { transform: [1, 0, 0, 1, 88, 5] } })).toBe(false)
    const movedChildDoc: DesignDocument = {
      ...base,
      nodes: { ...base.nodes, [b]: { ...base.nodes[b], transform: [1, 0, 0, 1, 88, 5] } },
    }
    expect(translationOnlyChanges(base, movedChildDoc)).toBeNull()

    editor.update([b], node => { node.visible = false }, '隐藏 b')
    expect(box(g)).toEqual([...hiddenGroup])
    expect(box(a)).toEqual([10, 5, 40, 20])
    expect(box(c)).toEqual([70, 5, 40, 20])
    editor.undo()
    expect(box(g)).toEqual([0, 0, 200, 40])
    expect(box(c)).toEqual([140, 5, 40, 20])

    editor.update([b], node => { node.width = 60 }, '加宽 b')
    expect(box(g)).toEqual([...widenedGroup])
    expect(box(b)).toEqual([70, 5, 60, 20])
    expect(box(c)).toEqual([150, 5, 40, 20])

    const exportedZip = unzipSync(new Uint8Array(export_sketch_json(JSON.stringify(editor.authoredDocument))))
    const pageEntry = Object.entries(exportedZip).find(([name]) => name.startsWith('pages/'))!
    const exportedPage = JSON.parse(strFromU8(pageEntry[1])) as { layers: Array<{ groupLayout: Record<string, unknown> }> }
    expect(exportedPage.layers[0].groupLayout).toMatchObject({
      _class: 'MSImmutableInferredGroupLayout',
      axis: 0,
      layoutAnchor: anchor,
      minSize: 120,
      maxSize: 280,
    })

    editor.undo()
    expect(box(g)).toEqual([0, 0, 200, 40])
    expect(box(b)).toEqual([70, 5, 50, 20])
    expect(box(c)).toEqual([140, 5, 40, 20])
  } finally {
    editor.dispose()
  }
})