import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createEditorDesignAutomation } from '../../automation'
import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { VectorEngine } from '../../generated/design-kernel/design_kernel'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, type DesignDocument } from '../../model'
import { openPlugin, parsePluginManifest } from './index'

const bytes = readFileSync(new URL('../../../public/fonts/inter/Inter-Regular.ttf', import.meta.url))
const fallback = readFileSync(new URL('../../../public/fonts/NotoSansSC.ttf', import.meta.url))
const face = { id: 'fixture-inter', family: 'Inter', style: 'Regular', index: 0, weight: 400, italic: false }
const fontName = JSON.stringify({family:'Inter',style:'Regular'})
const fontId = 'font:sys:inter-regular'
const label = 'MMMMMWW iii office'
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const writeText = (text: string, y = 0, requested = fontName) => `
  const label = figma.createText();
  label.fontName = ${requested};
  label.fontSize = 27;
  label.y = ${y};
  label.characters = ${JSON.stringify(text)};
`

function plugin(seed = false, requested = fontName) {
  return {
    manifest: parsePluginManifest({name:'QA delayed Inter',id:'qa.delayed-inter',api:'1.0.0',main:'code.js'}),
    main: `(async () => {
      await figma.loadFontAsync(${requested});
      ${seed ? writeText('Pre-existing Inter', 44) : ''}
      figma.showUI('<p>QA delayed Inter</p>');
      figma.ui.onmessage = async () => { ${writeText(label, 0, requested)} };
    })()`,
    ui: null,
  }
}

function capture(editor: Editor) {
  const authored = editor.authoredDocument
  const fd = encodeDocumentBinary(authored)
  const doc = decodeDocumentBinary(fd) as DesignDocument
  const engine = new VectorEngine()
  try {
    engine.load_font(fallback)
    engine.load_document(JSON.stringify(doc))
    const rendered = engine.render_rgba(JSON.stringify({
      pageId: doc.pages[0].id, width: 320, height: 85,
      view: {x:0,y:0,zoom:1}, rasterProfile: 'figma', grid:false, transparent:true,
    }))
    let paintedTop = 0, paintedBottom = 0
    for (let i = 3; i < rendered.length; i += 4) {
      if (rendered[i] && i < 44 * 320 * 4) paintedTop++
      else if (rendered[i]) paintedBottom++
    }
    const details = Object.values(doc.nodes).map(n => ({
      id:n.id,text:n.text ?? null,fontId:n.textStyle?.fontId ?? null,width:n.width,height:n.height,
    }))
    expect(doc.name).toBe(authored.name)
    expect(doc.fonts ?? {}).toEqual(authored.fonts ?? {})
    return {
      fd:hash(fd), fdBytes: fd.length, name:doc.name, fonts:Object.keys(doc.fonts ?? {}).sort(),
      interResourceMatchesFixture: doc.fonts?.[fontId]?.data === bytes.toString('base64'),
      details, rgba:hash(rendered), paintedTop, paintedBottom,
      canUndo:editor.canUndo, canRedo:editor.canRedo,
    }
  } finally { engine.free() }
}

it.each(['fresh', 'existing-font-requested-alias', 'existing-font-authored-family', 'user-edit'])('persists only real edits when a guest loads and later uses Inter: %s', async scenario => {
  let catalogReads = 0
  const systemFonts = {
    list: async () => [face],
    read: async () => { catalogReads++; return {face,data:bytes.toString('base64')} },
  }
  let initial = blank('Initial')
  if (scenario.startsWith('existing-font')) {
    const fixture = new Editor(initial)
    const seed = await openPlugin(fixture,plugin(true),{systemFonts})
    try { initial = decodeDocumentBinary(encodeDocumentBinary(fixture.authoredDocument)) as DesignDocument }
    finally { seed.close(); fixture.dispose() }
    catalogReads = 0
  }
  const editor = new Editor(initial)
  try {
    const snapshots = {before: capture(editor)} as Record<string, ReturnType<typeof capture>>
    const authoredFamily = editor.authoredDocument.fonts?.[fontId]?.family
    const requested = scenario==='existing-font-authored-family' && authoredFamily
      ? JSON.stringify({family:authoredFamily,style:'Regular'}) : fontName
    const run = await openPlugin(editor,plugin(false,requested),{systemFonts})
    try {
      expect(run.ui).not.toBeNull()
      expect(run.closed).toBe(false)
      snapshots.afterLoad = capture(editor)
      const readsAtOpen = catalogReads
      if (scenario === 'user-edit') editor.change('Independent user edit',d => {d.name='User edit survives'})
      snapshots.beforeMessage = capture(editor)
      let messageError: string | null = null
      try { await run.deliver({intent:'create text'}) }
      catch (error) { messageError = String(error) }
      snapshots.afterMessage = capture(editor)
      editor.undo()
      snapshots.afterUndo = capture(editor)
      editor.redo()
      snapshots.afterRedo = capture(editor)

      expect(snapshots.afterLoad.details).toEqual(snapshots.before.details)
      expect(snapshots.afterLoad.rgba).toEqual(snapshots.before.rgba)
      if (!scenario.startsWith('existing-font')) expect(readsAtOpen).toBeGreaterThan(0)
      expect(messageError).toBeNull()
      const created = snapshots.afterMessage.details.find(n=>n.text===label)
      expect(created?.fontId).toBe(fontId)
      expect(snapshots.afterMessage.fonts).toContain(fontId)
      expect(snapshots.afterMessage.paintedTop).toBeGreaterThan(snapshots.beforeMessage.paintedTop)
      expect(snapshots.afterUndo.details).toEqual(snapshots.beforeMessage.details)
      expect(snapshots.afterUndo.rgba).toBe(snapshots.beforeMessage.rgba)
      expect(snapshots.afterRedo.details).toEqual(snapshots.afterMessage.details)
      expect(snapshots.afterRedo.rgba).toBe(snapshots.afterMessage.rgba)
      if (scenario.startsWith('existing-font')) {
        expect(authoredFamily).toBe('Inter Regular')
        expect(readsAtOpen).toBe(scenario==='existing-font-requested-alias' ? 1 : 0)
        expect(snapshots.afterLoad).toEqual(snapshots.before)
        expect(snapshots.afterUndo.fd).toBe(snapshots.before.fd)
        expect(snapshots.afterUndo.canUndo).toBe(false)
        expect(snapshots.afterRedo.fd).toBe(snapshots.afterMessage.fd)
        expect(snapshots.before.fonts).toContain(fontId)
        expect(snapshots.before.paintedBottom).toBeGreaterThan(0)
        expect(snapshots.afterUndo.fonts).toContain(fontId)
      }
      if (!scenario.startsWith('existing-font')) {
        expect(snapshots.before.fonts).not.toContain(fontId)
        // A new face stays available in the guest across UI messages. It
        // becomes authored data only with the edit that uses it (#4251).
        expect(snapshots.afterLoad).toEqual(snapshots.before)
        expect(snapshots.afterMessage.interResourceMatchesFixture).toBe(true)
        expect(snapshots.afterUndo.fonts).not.toContain(fontId)
      }
      if (scenario==='user-edit') {
        for (const phase of ['beforeMessage','afterMessage','afterUndo','afterRedo'])
          expect(snapshots[phase].name).toBe('User edit survives')
      }
    } finally { run.close() }
  } finally { editor.dispose() }
},20000)

const other = readFileSync(new URL('../../../public/fonts/poppins/Poppins-Regular.ttf', import.meta.url))

/** Build a real two-face collection from checked-in fonts, retaining the exact
 * face tables but relocating TTC table offsets to the absolute file positions. */
function ttc(first: Buffer, second: Buffer) {
  const a = 20, b = (a + first.length + 3) & ~3
  const out = Buffer.alloc(b + second.length)
  out.write('ttcf',0); out.writeUInt32BE(0x10000,4); out.writeUInt32BE(2,8)
  out.writeUInt32BE(a,12); out.writeUInt32BE(b,16)
  for (const [src, offset] of [[first,a],[second,b]] as const) {
    src.copy(out,offset)
    for (let i=0; i<src.readUInt16BE(4); i++) {
      const at = 12 + i*16 + 8
      out.writeUInt32BE(src.readUInt32BE(at)+offset,offset+at)
    }
  }
  return out
}

it.each(['different-bytes', 'different-index', 'different-family-metadata', 'different-postscript-metadata', 'same-collection-index', 'restricted-embedding'] as const)(
  'never replaces an occupied catalog id: %s', async kind => {
    const isCollection = kind === 'different-index' || kind === 'same-collection-index'
    const embeddingRestricted = kind==='restricted-embedding'
    const blob = isCollection ? ttc(bytes,other) : Buffer.from(bytes)
    if (embeddingRestricted) {
      for (let i=0; i<blob.readUInt16BE(4); i++) {
        const at = 12 + i*16
        if (blob.toString('ascii',at,at+4)==='OS/2') blob.writeUInt16BE(0x0002,blob.readUInt32BE(at+8)+8)
      }
    }
    const seedIndex = kind==='same-collection-index' ? 1 : 0
    const candidateIndex = isCollection ? 1 : 0
    const candidateData = (kind==='different-bytes' ? other : blob).toString('base64')
    let seed = blank('Occupied font')
    const source = new Editor(seed)
    const automation = createEditorDesignAutomation(source)
    const importFont=(params: {id:string,data:string,faceIndex?:number}) => automation.execute({
      method:'font.import', params:{...params,embeddingAllowed:true},
      documentId:source.state.doc.id,session:source.sessionGeneration,expectedRevision:source.state.version,
    })
    try {
      const data=blob.toString('base64')
      const response=importFont({id:fontId,data,faceIndex:seedIndex})
      if (embeddingRestricted) {
        expect(response.ok).toBe(false)
        if (!response.ok) expect(response.error.message).toMatch(/embedding flags/)
        const valid=importFont({id:fontId,data:bytes.toString('base64')})
        expect(valid.ok,JSON.stringify(valid)).toBe(true)
      } else expect(response.ok,JSON.stringify(response)).toBe(true)
      // Prove the other collection index is valid too rather than relying on a bad-index fixture.
      if (isCollection) expect(importFont({id:'reference-face',data,faceIndex:1}).ok).toBe(true)
      const font=source.authoredDocument.fonts?.[fontId]
      if (!font) throw Error('missing font fixture')
      seed=structuredClone(source.authoredDocument)
      if (kind==='different-family-metadata') seed.fonts={...seed.fonts,[fontId]:{...font,family:'Other Document Name'}}
      if (kind==='different-postscript-metadata') seed.fonts={...seed.fonts,[fontId]:{...font,postscript:'Different-PostScript'}}
      if (embeddingRestricted) seed.fonts={...seed.fonts,[fontId]:{...font,data}}
      seed=decodeDocumentBinary(encodeDocumentBinary(seed)) as DesignDocument
    } finally { automation.dispose(); source.dispose() }

    const editor=new Editor(seed)
    const cFace={...face,index:candidateIndex}
    const systemFonts={list:async()=>[cFace],read:async()=>({face:cFace,data:candidateData})}
    try {
      const before=capture(editor)
      if (kind==='same-collection-index') {
        const run=await openPlugin(editor,plugin(),{systemFonts})
        try {
          expect(capture(editor)).toEqual(before)
          await run.deliver('go')
          const after=capture(editor)
          expect(after.details.find(n=>n.text===label)?.fontId).toBe(fontId)
          expect(after.paintedTop).toBeGreaterThan(0)
          editor.undo()
          expect(capture(editor)).toEqual({...before,canRedo:true})
          editor.redo()
          expect(capture(editor)).toEqual(after)
        } finally {run.close()}
      } else {
        await expect(openPlugin(editor,plugin(),{systemFonts})).rejects.toThrow(embeddingRestricted ? /embedding flags prohibit/ : /conflicts/)
        expect(capture(editor)).toEqual(before)
      }
    } finally {editor.dispose()}
  }, 20000,
)
