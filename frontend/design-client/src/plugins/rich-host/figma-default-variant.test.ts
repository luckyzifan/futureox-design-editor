import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { encodeDocumentBinary, decodeDocumentBinary } from '../../kernel/binfmt'
import { blank, type DesignDocument } from '../../model'
import { openPlugin, parsePluginManifest } from './index'

const manifest = parsePluginManifest({
  name: 'Default variant checks', id: 'futureox.qa.default-variant',
  api: '1.0.0', main: 'code.js', networkAccess: { allowedDomains: ['none'] },
})

it.each([
  { x: 70, y: 5, wins: 'first' },
  { x: 11, y: 5, wins: 'second' },
  { x: 2, y: 70, wins: 'first' },
  { x: 32, y: 5, wins: 'first' },
])('uses spatial top-left, including staged edits: $x,$y', async ({ x, y, wins }) => {
  const editor = new Editor(blank('Spatial defaults'))
  try {
    const setup = await openPlugin(editor, { manifest, ui: null, main: `
      const a = figma.createComponent();a.name = 'Variant=First';a.resize(45,20);
      const b = figma.createComponent();b.name = 'Variant=Second';b.resize(68,21);
      const set = figma.combineAsVariants([a,b],figma.currentPage);
      set.children[0].x=32;set.children[0].y=5;
      set.children[1].x=100;set.children[1].y=55;
      figma.closePlugin(set.id);
    ` })
    const setId = setup.closeMessage!
    setup.close()
    const before = encodeDocumentBinary(editor.authoredDocument)
    const run = await openPlugin(editor, { manifest, ui: null, main: `
      const set = figma.getNodeById(${JSON.stringify(setId)});
      const [a,b] = set.children;
      const initiallyFirst = set.defaultVariant === a;
      b.x=${x};b.y=${y};
      const actual=set.defaultVariant;
      const instance=actual.createInstance();
      figma.closePlugin(JSON.stringify({
        initiallyFirst, winner:actual === a?'first':'second', present:'defaultVariant' in set,
        absent:!('defaultVariant' in a), actual:actual.id, instance:instance.id,
      }));
    ` })
    const result = JSON.parse(run.closeMessage!)
    expect(result).toMatchObject({ initiallyFirst: true, winner: wins, present: true, absent: true })
    const reopened = decodeDocumentBinary(encodeDocumentBinary(editor.authoredDocument)) as DesignDocument
    expect(reopened.nodes[result.instance].instance?.componentId).toBe(result.actual)
    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    run.close()
  } finally {
    editor.dispose()
  }
})
