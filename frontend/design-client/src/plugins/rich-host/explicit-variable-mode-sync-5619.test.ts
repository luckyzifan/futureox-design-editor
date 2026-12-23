import type { DesignDocument } from "../../model"
import { expect, test } from 'vitest'
import { Editor } from '../../engine'
import { blank } from '../../model'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { openPlugin, parsePluginManifest } from './index'

const manifest = parsePluginManifest({
  name: 'Explicit mode', id: 'qa.explicit.mode', api: '1.0.0', main: 'code.js', editorType: ['figma'],
})
const setup = `
  const collection = figma.variables.createVariableCollection('Density');
  const wide = collection.addMode('Wide');
  const width = figma.variables.createVariable('Width', collection, 'FLOAT');
  width.setValueForMode(collection.defaultModeId, 32);
  width.setValueForMode(wide, 96);
  const rect = figma.createRectangle();
  rect.name = 'Target';
  rect.resize(32, 40);
  rect.setBoundVariable('width', width);
`
async function verify(main: string, expectedWidth: number) {
  const editor = new Editor(blank('Explicit mode'))
  const before = encodeDocumentBinary(editor.authoredDocument)
  try {
    const run = await openPlugin(editor, { manifest, main, ui: null })
    try {
      expect(run.closeMessage).toBe('ok')
      const rect = Object.values(editor.state.doc.nodes).find(node => node.name === 'Target')!
      expect(rect.width).toBe(expectedWidth)
      const after = encodeDocumentBinary(editor.authoredDocument)
      expect(encodeDocumentBinary((decodeDocumentBinary(after) as DesignDocument))).toEqual(after)
      editor.undo()
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
      editor.redo()
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(after)
    } finally { run.close() }
  } finally { editor.dispose() }
}

// Figma's setter and clearer return void; code immediately following a setter
// (including closePlugin) must already observe the explicit mode.
for (const scope of ['page', 'frame'] as const) {
  for (const awaited of [false, true]) {
    test(`official mode API ${scope} ${awaited ? 'awaited' : 'sync'}`, async () => {
      await verify(`;(async () => {
        ${setup}
        const target = ${scope === 'page' ? 'figma.currentPage' : 'figma.createFrame()'};
        ${scope === 'frame' ? 'target.appendChild(rect);' : ''}
        const result = ${awaited ? 'await ' : ''}target.setExplicitVariableModeForCollection(collection, wide);
        if (result !== undefined || target.explicitVariableModes[collection.id] !== wide)
          throw Error('mode must be set synchronously');
        if (typeof target.clearExplicitVariableModeForCollection !== 'function') throw Error('missing clear');
        figma.closePlugin('ok');
      })()`, 96)
    })
  }
}

for (const scope of ['page', 'frame', 'instance'] as const) {
  test(`clear explicit mode restores inheritance and keeps other collection ${scope}`, async () => {
    await verify(`
      ${setup}
      const theme = figma.variables.createVariableCollection('Theme');
      const dark = theme.addMode('Dark');
      ${scope === 'page' ? 'const target = figma.currentPage;' : `
        const target = figma.createFrame();
        target.appendChild(rect);
        figma.currentPage.setExplicitVariableModeForCollection(collection, wide);
      `}
      ${scope === 'instance' ? `
        const template = figma.createComponent();
        const subject = template.createInstance();
        target.appendChild(subject);
      ` : 'const subject = target;'}
      subject.setExplicitVariableModeForCollection(theme, dark);
      subject.setExplicitVariableModeForCollection(collection, ${scope === 'page' ? 'wide' : 'collection.defaultModeId'});
      if (!('clearExplicitVariableModeForCollection' in subject)) throw Error('missing clear');
      if (subject.clearExplicitVariableModeForCollection(collection) !== undefined) throw Error('clear not void');
      if (subject.explicitVariableModes[collection.id] !== undefined || subject.explicitVariableModes[theme.id] !== dark)
        throw Error('mode clear affected another collection');
      subject.clearExplicitVariableModeForCollection(collection);
      figma.closePlugin('ok');
    `, scope === 'page' ? 32 : 96)
  })
}
