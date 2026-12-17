import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, node, type DesignDocument } from '../../model'
import { VectorEngine } from '../../generated/design-kernel/design_kernel'
import { worldMatrix } from '../../geometry'
import { openPlugin } from './index'
import { buildSketchPluginBundle } from './sketch-plugin'
function renderRgba(document: DesignDocument) {
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(document))
    return engine.render_rgba(JSON.stringify({
      pageId: document.pages[0].id, width: 250, height: 330,
      view: { x: 0, y: 0, zoom: 1 }, transparent: true, grid: false, rasterProfile: 'figma',
    }))
  } finally { engine.free() }
}

const cases = [
  { id: 'positive', children: [[10,20,30,40],[60,75,10,15]], expected: [110,220,60,70] },
  { id: 'negative', children: [[-15,-20,25,30],[20,30,30,35]], expected: [85,180,65,85] },
  { id: 'single', children: [[15,25,30,50]], expected: [115,225,30,50] },
  { id: 'already-fit', children: [[0,0,300,200]], expected: [100,200,300,200] },
  { id: 'empty', children: [], expected: [100,200,300,200] },
]
it.each(cases)('$id: group fit preserves child world coordinates and is idempotent', async ({id, children, expected}) => {
  const editor = new Editor(blank('Sketch Auto-Fit'))
  try {
    const plugin = buildSketchPluginBundle({name:'Group Fit Probe',identifier:'qa.sketch.groupfit',commands:[{identifier:'run',name:'Run',script:'command.js',handler:'onRun'}]},
      new Map([['command.js', `
        const sketch = require('sketch')
        function onRun() {
          const group = new sketch.Group({parent:sketch.getSelectedDocument().selectedPage,frame:{x:100,y:200,width:300,height:200}})
          for (const [x,y,width,height] of ${JSON.stringify(children)}) new sketch.ShapePath({parent:group,frame:{x,y,width,height}})
          const rect = n => [n.frame.x,n.frame.y,n.frame.width,n.frame.height]
          const world = () => group.layers.map(c => [c.frame.x+group.frame.x,c.frame.y+group.frame.y,c.frame.width,c.frame.height])
          const before = world()
          const same = group.adjustToFit() === group
          const once = rect(group)
          group.adjustToFit()
          console.log(JSON.stringify({before,after:world(),once,twice:rect(group),same}))
        }`]]))
    const session = await openPlugin(editor,plugin)
    try {
      const observed = JSON.parse(session.logs[0])
      console.log(JSON.stringify({id,expected,...observed}))
      expect(observed.same).toBe(true)
      expect(observed.after).toEqual(observed.before)
      expect(observed.twice).toEqual(observed.once)
      expect(observed.once).toEqual(expected)
    } finally { session.close() }
  } finally { editor.dispose() }
})


it.each([false, true])('fits a rotated nested group with exact world transforms and one undo (locked child: %s)', async locked => {
  const doc = blank('Nested Sketch Group')
  const parent = node('frame', 10, 20, 800, 600)
  const group = node('group', 100, 200, 300, 200)
  group.transform = [0, 1, -1, 0, 100, 200]
  const first = node('rectangle', -10, 20, 30, 40)
  const second = node('ellipse', 55, 75, 10, 15)
  second.locked = locked
  group.children = [first.id, second.id]
  parent.children = [group.id]
  doc.pages[0].children = [parent.id]
  for (const n of [parent, group, first, second]) doc.nodes[n.id] = n
  const editor = new Editor(doc)
  try {
    const plugin = buildSketchPluginBundle({name:'Nested fit',identifier:'qa.sketch.groupfit.nested',commands:[{identifier:'run',name:'Run',script:'command.js',handler:'onRun'}]},
      new Map([['command.js', `
        const sketch = require('sketch')
        function onRun() {
          const group = sketch.getSelectedDocument().getLayerWithID(${JSON.stringify(group.id)})
          try { group.adjustToFit(); console.log('fitted') }
          catch(e) { console.log(String(e.message)) }
        }`]]))
    const before = editor.authoredDocument
    const result = await openPlugin(editor, plugin)
    try {
      const after = editor.authoredDocument
      if (locked) {
        expect(result.logs[0]).toContain('locked')
        expect(after).toBe(before)
      } else {
        expect(result.logs[0]).toBe('fitted')
        expect(after.nodes[group.id]).toMatchObject({transform:[0,1,-1,0,80,190],width:75,height:70})
        for (const layer of [first, second]) {
          expect(worldMatrix(after,layer.id)).toEqual(worldMatrix(before,layer.id))
        }
        const pixelsBefore = renderRgba(before)
        expect(pixelsBefore.some(value => value !== 0)).toBe(true)
        expect(Buffer.compare(renderRgba(after), pixelsBefore)).toBe(0)
        editor.undo()
        expect(editor.authoredDocument.nodes).toEqual(before.nodes)
        editor.redo()
        expect(editor.authoredDocument.nodes).toEqual(after.nodes)
      }
    } finally { result.close() }
  } finally { editor.dispose() }
})
