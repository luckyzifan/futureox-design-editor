import { afterEach, describe, expect, it, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node, paint } from './model'
import { dispatchEditorCommand } from './editor-commands'
import { allParents, worldMatrix } from './geometry'
import { insertInstance, stampKeys } from './components'
import { emptySystem } from './design-system'
afterEach(()=>vi.unstubAllGlobals())
const fixture=()=>{const d=blank('source'),a=node('rectangle',10,20,30,40),b=node('rectangle',70,80,10,10);d.nodes[a.id]=a;d.nodes[b.id]=b;d.pages[0].children=[a.id,b.id];const editor=new Editor(d);editor.select([a.id]);return {editor,a,b}}
describe('desktop editor commands',()=>{
  it('exports only the selected graph, never unrelated nodes',()=>{
    const f=fixture(),payload=f.editor.exportClipboard()!
    const decoded=JSON.parse(payload)
    expect(Object.keys(decoded.document.nodes)).toEqual([f.a.id])
    expect(payload).not.toContain(f.b.id)
  })
  it('clipboard roundtrip preserves world placement for paste in place and one undo',()=>{
    const f=fixture(),destination=new Editor(blank('target'))
    destination.importClipboard(f.editor.exportClipboard()!);destination.paste(true)
    const pasted=destination.state.selection[0]
    expect(worldMatrix(destination.state.doc,pasted)).toEqual(worldMatrix(f.editor.state.doc,f.a.id))
    destination.undo();expect(Object.keys(destination.state.doc.nodes)).toHaveLength(0)
  })
  it('rejects malformed clipboard before changing destination history',()=>{
    const f=fixture(),before=f.editor.state.doc
    expect(()=>f.editor.importClipboard(JSON.stringify({format:'forma-nodes',version:1,document:blank(),roots:['missing']}))).toThrow()
    expect(f.editor.state.doc).toBe(before)
  })
  it('native readable clipboard uses shape names and authored text instead of the non-text placeholder',async()=>{
    const f=fixture();let written:any
    vi.stubGlobal('window',{coreDesktop:{version:1,clipboard:{write:async(value:any)=>{written=value;return{status:'ok'}}}}})
    await dispatchEditorCommand(f.editor,'copy');expect(written.text).toBe(f.a.name)
    f.editor.update([f.a.id],{kind:'text',text:'Authored text'})
    await dispatchEditorCommand(f.editor,'copy');expect(written.text).toBe('Authored text')
    f.editor.dispose()
  })
  it('a failed OS clipboard write does not cut the original selection',async()=>{
    const f=fixture();vi.stubGlobal('window',{coreDesktop:{version:1,clipboard:{write:async()=>({status:'error',message:'unavailable'}),read:async()=>({status:'ok'})}}})
    await dispatchEditorCommand(f.editor,'cut')
    expect(f.editor.state.doc.nodes[f.a.id]).toBeDefined()
    expect(f.editor.state.message).toBe('unavailable')
  })
  it('multi-node reparent uses one history entry and keeps world transforms',()=>{
    const f=fixture(),frame=node('frame',200,300,400,400)
    f.editor.change('frame',d=>{d.nodes[frame.id]=frame;d.pages[0].children.push(frame.id)})
    const before=f.editor.state.doc
    f.editor.reparentMany([f.a.id,f.b.id],frame.id)
    expect(f.editor.state.doc.nodes[frame.id].children).toEqual([f.a.id,f.b.id])
    expect(worldMatrix(f.editor.state.doc,f.a.id)).toEqual(worldMatrix(before,f.a.id))
    f.editor.undo();expect(f.editor.state.doc.nodes[frame.id].children).toEqual([])
  })
  it('rejects a cyclic group drop without mutation',()=>{
    const f=fixture();f.editor.group();const group=f.editor.state.selection[0],before=f.editor.state.doc
    f.editor.reparentMany([group],f.a.id)
    expect(f.editor.state.doc).toBe(before)
  })
  it('native tool commands activate without mutating the document; unknown commands report an error',async()=>{
    const f=fixture()
    await dispatchEditorCommand(f.editor,'set-tool-eraser')
    expect(f.editor.state.tool).toBe('eraser')
    await dispatchEditorCommand(f.editor,'set-tool-eyedropper')
    expect(f.editor.state.tool).toBe('eyedropper')
    const before=f.editor.state.doc
    await dispatchEditorCommand(f.editor,'set-tool-sticky')
    expect(f.editor.state.tool).toBe('sticky')
    expect(f.editor.state.doc).toBe(before)
    await dispatchEditorCommand(f.editor,'set-tool-unknown')
    expect(f.editor.state.tool).toBe('sticky')
    expect(f.editor.state.message).toContain('未知工具命令')
    f.editor.dispose()
  })

  it('#2758 same-document Cmd+C -> Cmd+V -> Cmd+V preserves master component, variables, page count, and sibling paste', async () => {
    const doc = blank('Same Doc Clipboard')
    doc.pages[0].name = 'Page 1'
    doc.schemaVersion = 6
    const system = (doc.designSystem = emptySystem())
    system.collections.brand = { name: 'Brand', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    system.activeModes.brand = 'Light'
    system.variables.primary = {
      name: 'Primary', kind: 'color', collection: 'brand',
      values: { Light: '#2563eb', Dark: '#60a5fa' },
    }
    system.styles.surface = { name: 'Surface', kind: 'paint', value: [paint('#2563eb')] }

    const master = node('frame', 20, 20, 120, 44)
    master.name = 'Button Master'
    master.component = { variants: {}, properties: {} }
    const bg = node('rectangle', 0, 0, 120, 44)
    bg.bindings = { 'fills.0.color': 'primary' }
    bg.styleRefs = { fills: 'surface' }
    master.children = [bg.id]
    doc.nodes[master.id] = master
    doc.nodes[bg.id] = bg
    doc.pages[0].children.push(master.id)
    stampKeys(doc, master.id)

    const containerFrame = node('frame', 220, 20, 400, 300)
    containerFrame.name = 'Card Container'
    doc.nodes[containerFrame.id] = containerFrame
    doc.pages[0].children.push(containerFrame.id)

    const pageInstanceId = insertInstance(doc, master.id, doc.pages[0].id, { x: 40, y: 120 })
    // insertInstance accepts world coordinates; (250, 60) inside containerFrame(220, 20) yields local (30, 40).
    const frameInstanceId = insertInstance(doc, master.id, doc.pages[0].id, { x: 250, y: 60 }, containerFrame.id)

    let osClipboard: Record<string, unknown> = {}
    vi.stubGlobal('window', {
      coreDesktop: {
        version: 1,
        clipboard: {
          write: async (value: Record<string, unknown>) => { osClipboard = value; return { status: 'ok' } },
          read: async () => ({ status: 'ok', ...osClipboard }),
        },
      },
    })

    const editor = new Editor(doc)
    try {
      const countStats = () => {
        const nodes = Object.values(editor.state.doc.nodes)
        return {
          pages: editor.state.doc.pages.map(p => p.name),
          components: nodes.filter(n => n.component).length,
          instances: nodes.filter(n => n.instance),
          collections: Object.keys(editor.state.doc.designSystem?.collections || {}).length,
          variables: Object.keys(editor.state.doc.designSystem?.variables || {}).length,
          styles: Object.keys(editor.state.doc.designSystem?.styles || {}).length,
        }
      }

      // 1) Page-root instance: Cmd+C -> Cmd+V -> Cmd+V
      editor.select([pageInstanceId])
      const beforePagePaste = editor.state.doc
      await dispatchEditorCommand(editor, 'copy')
      await dispatchEditorCommand(editor, 'paste')
      const firstPasteId = editor.state.selection[0]
      expect(firstPasteId).not.toBe(pageInstanceId)
      const afterFirst = countStats()
      expect(afterFirst.pages).toEqual(['Page 1'])
      expect(afterFirst.components).toBe(1)
      expect(afterFirst.collections).toBe(1)
      expect(afterFirst.variables).toBe(1)
      expect(afterFirst.styles).toBe(1)
      expect(afterFirst.instances).toHaveLength(3)
      expect(afterFirst.instances.every(n => n.instance?.componentId === master.id)).toBe(true)
      expect(editor.state.doc.nodes[firstPasteId].transform[4]).toBeCloseTo(50, 6)
      expect(editor.state.doc.nodes[firstPasteId].transform[5]).toBeCloseTo(130, 6)

      // 2nd consecutive Cmd+V while the newly pasted instance is selected must succeed as sibling!
      await dispatchEditorCommand(editor, 'paste')
      const secondPasteId = editor.state.selection[0]
      expect(secondPasteId).not.toBe(firstPasteId)
      expect(secondPasteId).not.toBe(pageInstanceId)
      const afterSecond = countStats()
      expect(afterSecond.pages).toEqual(['Page 1'])
      expect(afterSecond.components).toBe(1)
      expect(afterSecond.collections).toBe(1)
      expect(afterSecond.variables).toBe(1)
      expect(afterSecond.styles).toBe(1)
      expect(afterSecond.instances).toHaveLength(4)
      expect(afterSecond.instances.every(n => n.instance?.componentId === master.id)).toBe(true)
      expect(allParents(editor.state.doc).get(secondPasteId)).toBe(editor.state.page)
      expect(editor.state.doc.nodes[secondPasteId].transform[4]).toBeCloseTo(60, 6)
      expect(editor.state.doc.nodes[secondPasteId].transform[5]).toBeCloseTo(140, 6)
      editor.undo(); editor.undo()
      expect(editor.state.doc).toEqual(beforePagePaste)

      // 2) Frame-nested instance: Cmd+C -> Cmd+V -> Cmd+V stays inside containerFrame as siblings
      editor.select([frameInstanceId])
      await dispatchEditorCommand(editor, 'copy')
      await dispatchEditorCommand(editor, 'paste')
      const nestedFirstId = editor.state.selection[0]
      expect(allParents(editor.state.doc).get(nestedFirstId)).toBe(containerFrame.id)
      expect(editor.state.doc.nodes[nestedFirstId].instance?.componentId).toBe(master.id)
      await dispatchEditorCommand(editor, 'paste')
      const nestedSecondId = editor.state.selection[0]
      expect(nestedSecondId).not.toBe(nestedFirstId)
      expect(allParents(editor.state.doc).get(nestedSecondId)).toBe(containerFrame.id)
      expect(editor.state.doc.nodes[nestedSecondId].instance?.componentId).toBe(master.id)
      expect(editor.state.doc.nodes[nestedSecondId].transform[4]).toBeCloseTo(50, 6)
      expect(editor.state.doc.nodes[nestedSecondId].transform[5]).toBeCloseTo(60, 6)
      expect(countStats().pages).toEqual(['Page 1'])
      expect(countStats().components).toBe(1)
      expect(countStats().collections).toBe(1)
      expect(countStats().variables).toBe(1)

      // 3) Direct exportClipboard -> importClipboard same-document round-trip (e.g., after reload)
      editor.select([pageInstanceId])
      const exportedPacket = editor.exportClipboard()!
      expect(editor.hasMatchingSessionClipboard(exportedPacket)).toBe(true)
      editor.load(structuredClone(editor.state.doc))
      expect(editor.hasMatchingSessionClipboard(exportedPacket)).toBe(false)
      editor.importClipboard(exportedPacket)
      editor.select([pageInstanceId])
      editor.pasteToSelection()
      const importedPasteId = editor.state.selection[0]
      expect(editor.state.doc.nodes[importedPasteId].instance?.componentId).toBe(master.id)
      expect(countStats().pages).toEqual(['Page 1'])
      expect(countStats().components).toBe(1)
      expect(countStats().collections).toBe(1)
      expect(countStats().variables).toBe(1)
      editor.pasteToSelection()
      const importedSecondId = editor.state.selection[0]
      expect(importedSecondId).not.toBe(importedPasteId)
      expect(editor.state.doc.nodes[importedSecondId].instance?.componentId).toBe(master.id)
      expect(countStats().pages).toEqual(['Page 1'])

      // 4) Selecting a generated descendant INSIDE an instance still fails closed
      const generatedChildId = editor.state.doc.nodes[importedSecondId].children[0]
      expect(editor.state.doc.nodes[generatedChildId].instanceOrigin).toBeTruthy()
      const beforeChildPaste = editor.state.doc
      editor.select([generatedChildId])
      editor.pasteToSelection()
      expect(editor.state.doc).toBe(beforeChildPaste)
      expect(editor.state.message).toContain('不能向锁定图层或组件实例内部粘贴新结构')

      // 5) Cross-document paste into a DIFFERENT document still imports master & variables cleanly
      const otherDoc = blank('Other Document')
      const destination = new Editor(otherDoc)
      try {
        destination.importClipboard(exportedPacket)
        destination.pasteToSelection()
        const destInstId = destination.state.selection[0]
        const destInst = destination.state.doc.nodes[destInstId]
        expect(destInst.instance).toBeTruthy()
        expect(destination.state.doc.nodes[destInst.instance!.componentId]?.component).toBeTruthy()
        expect(destination.state.doc.pages.some(p => p.name === '组件资源')).toBe(true)
        expect(Object.keys(destination.state.doc.designSystem?.variables || {})).toHaveLength(1)
      } finally {
        destination.dispose()
      }
    } finally {
      editor.dispose()
    }
  })
})
