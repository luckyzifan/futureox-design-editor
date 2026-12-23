import {expect,test} from 'vitest'
import {blank,node,defaultLayout} from './model'
import {smartSelection,smartSelectionForLayer,smartSpacing,smartReorder} from './smart-selection'
import {Editor} from './engine'
import {scene} from './geometry'
test('unequal-size row spacing and reorder preserve geometry, hierarchy and one undo',()=>{
 const d=blank(),ns=[node('rectangle',10,10,30,40),node('rectangle',50,15,50,30),node('rectangle',110,0,20,60)]
 d.nodes=Object.fromEntries(ns.map(n=>[n.id,n]));d.pages[0].children=ns.map(n=>n.id)
 const e=new Editor(d),before=e.state.doc,m=smartSelection(before,before.pages[0].id,ns.map(n=>n.id))!
 expect(m.gapX).toBe(10);expect(m.y).toHaveLength(1)
 e.begin('spacing');e.preview(smartSpacing(before,m,'x',25));e.commit()
 expect(ns.map(n=>e.state.doc.nodes[n.id].transform[4])).toEqual([10,65,140]);e.undo();expect(e.state.doc).toEqual(before)
 e.begin('reorder');e.preview(smartReorder(before,m,[ns[0].id],ns[2].id));e.commit()
 expect(ns.map(n=>e.state.doc.nodes[n.id].transform[4])).toEqual([100,10,70]);expect(e.state.doc.pages[0].children).toEqual(before.pages[0].children)
 e.undo();expect(e.state.doc).toEqual(before);e.dispose()
})
test('Figma gap drags redistribute every gap evenly while uneven-allowed lines keep single-gap drags',()=>{
 const d=blank(),ns=[node('rectangle',10,10,30,40),node('rectangle',50,10,50,30),node('rectangle',110,10,20,60)]
 d.nodes=Object.fromEntries(ns.map(n=>[n.id,n]));d.pages[0].children=ns.map(n=>n.id)
 const m=smartSelection(d,d.pages[0].id,ns.map(n=>n.id))!
 const figma=smartSpacing(d,m,'x',20,0)
 expect(ns.map(n=>figma[n.id].transform[4])).toEqual([10,60,130])
 const all=smartSpacing(d,m,'x',20)
 expect(ns.map(n=>all[n.id].transform[4])).toEqual([10,60,130])
 const sketch=smartSelection(d,d.pages[0].id,ns.map(n=>n.id),undefined,true)!
 expect(sketch.allowUnevenLine).toBe(true)
 const first=smartSpacing(d,sketch,'x',20,0)
 expect(ns.map(n=>first[n.id].transform[4])).toEqual([10,60,120])
})

test('Figma spacing keeps the selection alive after a gap drag from 20 to 40',()=>{
 const d=blank(),ns=[node('rectangle',0,10,40,40),node('rectangle',60,10,40,40),node('rectangle',120,10,40,40)]
 d.nodes=Object.fromEntries(ns.map(n=>[n.id,n]));d.pages[0].children=ns.map(n=>n.id)
 const ids=ns.map(n=>n.id),m=smartSelection(d,d.pages[0].id,ids)!
 expect(m.gapX).toBe(20)
 const patches=smartSpacing(d,m,'x',40,0)
 for(const [id,patch] of Object.entries(patches))Object.assign(d.nodes[id],patch)
 expect(ids.map(id=>d.nodes[id].transform[4])).toEqual([0,80,160])
 const after=smartSelection(d,d.pages[0].id,ids)
 expect(after).not.toBeNull()
 expect(after!.gapX).toBe(40)
 expect(after!.x).toHaveLength(3)
})

test('grid spacing is independent on each axis; locked/auto-layout/irregular selections are excluded',()=>{
 const d=blank(),ns=[node('rectangle',0,0,20,20),node('rectangle',30,0,20,20),node('rectangle',0,40,20,20),node('rectangle',30,40,20,20)]
 d.nodes=Object.fromEntries(ns.map(n=>[n.id,n]));d.pages[0].children=ns.map(n=>n.id)
 const m=smartSelection(d,d.pages[0].id,ns.map(n=>n.id))!;expect([m.gapX,m.gapY]).toEqual([10,20])
 const patch=smartSpacing(d,m,'y',35);expect(ns.map(n=>patch[n.id].transform.slice(4))).toEqual([[0,0],[30,0],[0,55],[30,55]])
 ns[0].locked=true;expect(smartSelection(d,d.pages[0].id,ns.map(n=>n.id))).toBeNull();ns[0].locked=false
 const frame=node('frame',0,0,200,100);frame.children=ns.map(n=>n.id);frame.layout=defaultLayout();d.nodes[frame.id]=frame;d.pages[0].children=[frame.id]
 expect(smartSelection(d,d.pages[0].id,frame.children)).toBeNull()
})
test('nested rotated parent spacing maps world displacement into local matrices',()=>{
 const d=blank(),p=node('frame',0,0,200,200);p.transform=[0,2,-2,0,300,10]
 const a=node('rectangle',0,0,20,20),b=node('rectangle',30,0,20,20);p.children=[a.id,b.id];d.nodes={[p.id]:p,[a.id]:a,[b.id]:b};d.pages[0].children=[p.id]
 const m=smartSelection(d,d.pages[0].id,p.children)!;expect(m.gapY).toBe(20)
 const patches=smartSpacing(d,m,'y',40);for(const [id,patch] of Object.entries(patches))Object.assign(d.nodes[id],patch)
 const entries=scene(d,d.pages[0].id);expect(entries.find(e=>e.id===b.id)!.bounds.y).toBe(90);expect(d.nodes[b.id].width).toBe(20)
})


test('a single Sketch selection stops at locked siblings and explicit stack layout', () => {
  const doc = blank(), frame = node('frame', 0, 0, 300, 200)
  const row = [10, 50, 90].map(x => node('rectangle', x, 20, 30, 40))
  const differentRow = node('rectangle', 50, 100, 30, 40)
  frame.children = [...row, differentRow].map(shape => shape.id)
  for (const shape of [frame, ...row, differentRow]) doc.nodes[shape.id] = shape
  const page = doc.pages[0]
  page.children = [frame.id]
  const selected = row[1]
  expect(smartSelectionForLayer(doc, page.id, selected.id)?.ids).toEqual(row.map(shape => shape.id))
  row[0].locked = true
  expect(smartSelectionForLayer(doc, page.id, selected.id)).toBeNull()
  row[0].locked = false
  frame.layout = { ...defaultLayout(), mode: 'horizontal' }
  expect(smartSelectionForLayer(doc, page.id, selected.id)).toBeNull()
})


test('an irregular one-dimensional selection can be respaced without moving its first edge', () => {
  const doc = blank()
  const row = [0, 50, 90].map((x, index) => node('rectangle', x, [0, 2, 1][index], 20, 20))
  const ids = row.map(shape => shape.id)
  for (const shape of row) doc.nodes[shape.id] = shape
  const page = doc.pages[0]
  page.children = ids
  expect(smartSelection(doc, page.id, ids)).toBeNull()
  const model = smartSelection(doc, page.id, ids, undefined, true)!
  expect(model.unevenAxis).toBe('x')
  const patches = smartSpacing(doc, model, 'x', 24)
  expect(ids.map(id => patches[id].transform.slice(4))).toEqual([[0, 0], [44, 2], [88, 1]])
})

test('an irregular column respaces on the vertical axis and keeps its first edge', () => {
  const doc = blank()
  const column = [0, 50, 90].map((y, index) => node('rectangle', [0, 2, 1][index], y, 20, 20))
  const ids = column.map(shape => shape.id)
  for (const shape of column) doc.nodes[shape.id] = shape
  const page = doc.pages[0]
  page.children = ids
  expect(smartSelection(doc, page.id, ids)).toBeNull()
  const model = smartSelection(doc, page.id, ids, undefined, true)!
  expect(model.unevenAxis).toBe('y')
  expect([model.x.length, model.y.length]).toEqual([1, 3])
  const patches = smartSpacing(doc, model, 'y', 15)
  expect(ids.map(id => patches[id].transform.slice(4))).toEqual([[0, 0], [2, 35], [1, 70]])
})

test('an evenly spaced row stays editable with the uneven-line allowance', () => {
  const doc = blank()
  const row = [0, 40, 80].map(x => node('rectangle', x, 10, 20, 20))
  const ids = row.map(shape => shape.id)
  for (const shape of row) doc.nodes[shape.id] = shape
  const page = doc.pages[0]
  page.children = ids
  const model = smartSelection(doc, page.id, ids, undefined, true)!
  expect(model.unevenAxis).toBeUndefined()
  expect(model.gapX).toBe(20)
  expect(model.y).toHaveLength(1)
  const patches = smartSpacing(doc, model, 'x', 30)
  expect(ids.map(id => patches[id].transform.slice(4))).toEqual([[0, 10], [50, 10], [100, 10]])
})

test('an irregular two-dimensional selection is not treated as a line', () => {
  const doc = blank()
  const cells = [0, 40].flatMap(y => [0, 30, 80].map(x => node('rectangle', x, y, 20, 20)))
  const ids = cells.map(shape => shape.id)
  for (const shape of cells) doc.nodes[shape.id] = shape
  const page = doc.pages[0]
  page.children = ids
  expect(smartSelection(doc, page.id, ids)).toBeNull()
  const sketch = smartSelection(doc, page.id, ids, undefined, true)
  expect(sketch?.x).toHaveLength(3)
  expect(sketch?.y).toHaveLength(2)
  expect(sketch?.gapsX).toEqual([10, 30])
  expect(sketch?.gapsY).toEqual([20])
})

test('an even grid stays a grid when the Sketch line field is allowed', () => {
  const doc = blank()
  const cells = [0, 40].flatMap(y => [0, 30].map(x => node('rectangle', x, y, 20, 20)))
  const ids = cells.map(shape => shape.id)
  for (const shape of cells) doc.nodes[shape.id] = shape
  const page = doc.pages[0]
  page.children = ids
  const model = smartSelection(doc, page.id, ids, undefined, true)!
  expect(model.unevenAxis).toBeUndefined()
  expect([model.gapX, model.gapY]).toEqual([10, 20])
  expect([model.x.length, model.y.length]).toEqual([2, 2])
})

test('an overlapping uneven row can be respaced from the Sketch spacing field', () => {
  const doc = blank()
  const row = [0, 15, 50].map(x => node('rectangle', x, 0, 20, 20))
  const ids = row.map(shape => shape.id)
  for (const shape of row) doc.nodes[shape.id] = shape
  const page = doc.pages[0]
  page.children = ids
  // Canvas Smart Distribute stays hidden: the gaps are not even.
  expect(smartSelection(doc, page.id, ids)).toBeNull()
  const model = smartSelection(doc, page.id, ids, undefined, true)!
  expect(model.unevenAxis).toBe('x')
  expect(model.y).toHaveLength(1)
  const patches = smartSpacing(doc, model, 'x', 10)
  expect(ids.map(id => patches[id].transform.slice(4))).toEqual([[0, 0], [30, 0], [60, 0]])
})

test('a tidy row whose cross-axis overlap is split by the shrinking track still exposes spacing', () => {
  const doc = blank()
  const row = [
    node('rectangle', 0, 0, 40, 50),
    node('rectangle', 60, 5, 40, 12),
    node('rectangle', 120, 20, 40, 30),
  ]
  const ids = row.map(shape => shape.id)
  for (const shape of row) doc.nodes[shape.id] = shape
  const page = doc.pages[0]
  page.children = ids
  expect(smartSelection(doc, page.id, ids)).toBeNull()
  const model = smartSelection(doc, page.id, ids, undefined, true)!
  expect(model.unevenAxis).toBeUndefined()
  expect(model.gapX).toBe(20)
  expect(model.y).toHaveLength(1)
  const patches = smartSpacing(doc, model, 'x', 30)
  expect(ids.map(id => patches[id].transform.slice(4))).toEqual([[0, 0], [70, 5], [140, 20]])
})

test('a column whose horizontal overlap chain is split still exposes vertical spacing', () => {
  const doc = blank()
  const column = [
    node('rectangle', 0, 0, 50, 20),
    node('rectangle', 5, 40, 12, 20),
    node('rectangle', 20, 80, 30, 20),
  ]
  const ids = column.map(shape => shape.id)
  for (const shape of column) doc.nodes[shape.id] = shape
  const page = doc.pages[0]
  page.children = ids
  expect(smartSelection(doc, page.id, ids)).toBeNull()
  const model = smartSelection(doc, page.id, ids, undefined, true)!
  expect(model.unevenAxis).toBeUndefined()
  expect(model.gapY).toBe(20)
  expect(model.x).toHaveLength(1)
  const patches = smartSpacing(doc, model, 'y', 10)
  expect(ids.map(id => patches[id].transform.slice(4))).toEqual([[0, 0], [5, 30], [20, 60]])
})

test('an evenly overlapped stack uses the longer axis and keeps a negative gap visible', () => {
  const doc = blank()
  const stack = [0, 10, 20].map(y => node('rectangle', 0, y, 20, 20))
  const ids = stack.map(shape => shape.id)
  for (const shape of stack) doc.nodes[shape.id] = shape
  const page = doc.pages[0]
  page.children = ids
  expect(smartSelection(doc, page.id, ids)).toBeNull()
  const model = smartSelection(doc, page.id, ids, undefined, true)!
  expect(model.unevenAxis).toBeUndefined()
  expect(model.gapY).toBe(-10)
  expect(model.x).toHaveLength(1)
  const editor = new Editor(doc)
  const before = editor.state.doc
  const patches = smartSpacing(before, model, 'y', 8)
  editor.change('调整智能选区间距', draft => {
    for (const [id, patch] of Object.entries(patches)) Object.assign(draft.nodes[id], patch)
  })
  expect(ids.map(id => editor.state.doc.nodes[id].transform.slice(4))).toEqual([[0, 0], [0, 28], [0, 56]])
  editor.undo()
  expect(editor.state.doc).toEqual(before)
  expect(editor.canUndo).toBe(false)
  editor.dispose()
})

test('a diagonal is not a single Sketch row or column', () => {
  const doc = blank()
  const diagonal = [0, 40, 80].map(offset => node('rectangle', offset, offset, 20, 20))
  const ids = diagonal.map(shape => shape.id)
  for (const shape of diagonal) doc.nodes[shape.id] = shape
  const page = doc.pages[0]
  page.children = ids
  expect(smartSelection(doc, page.id, ids)).toBeNull()
  expect(smartSelection(doc, page.id, ids, undefined, true)).toBeNull()
})

test('negative spacing on an irregular row distributes overlapping layers in one undo and keeps horizontal axis for tall cards', () => {
  const doc = blank()
  const row = [0, 50, 90].map((x, index) => node('rectangle', x, [0, 2, 1][index], 20, 20))
  const ids = row.map(shape => shape.id)
  for (const shape of row) doc.nodes[shape.id] = shape
  const page = doc.pages[0]
  page.children = ids
  const editor = new Editor(doc)
  const before = editor.state.doc
  const model = smartSelection(before, page.id, ids, undefined, true)!
  expect(model.unevenAxis).toBe('x')
  const patches = smartSpacing(before, model, 'x', -5)
  editor.change('调整智能选区间距', draft => {
    for (const [id, patch] of Object.entries(patches)) Object.assign(draft.nodes[id], patch)
  })
  expect(ids.map(id => editor.state.doc.nodes[id].transform.slice(4))).toEqual([[0, 0], [15, 2], [30, 1]])
  const overlapped = smartSelection(editor.state.doc, page.id, ids, undefined, true)!
  expect(overlapped.unevenAxis).toBeUndefined()
  expect(overlapped.gapX).toBe(-5)
  editor.undo()
  expect(editor.state.doc).toEqual(before)
  expect(editor.canUndo).toBe(false)
  editor.dispose()

  const cardDoc = blank()
  const cards = [0, 5, 10].map(x => node('rectangle', x, 0, 20, 40))
  const cardIds = cards.map(card => card.id)
  for (const card of cards) cardDoc.nodes[card.id] = card
  cardDoc.pages[0].children = cardIds
  const cardModel = smartSelection(cardDoc, cardDoc.pages[0].id, cardIds, undefined, true)!
  expect(cardModel.unevenAxis).toBeUndefined()
  expect(cardModel.y).toHaveLength(1)
  expect(cardModel.gapX).toBe(-15)
})

test('a 2D grid swap recomputes row heights so a tall cell never overlaps the next row', () => {
  const doc = blank('grid swap')
  const cells = [
    node('rectangle', 0, 0, 40, 30),
    node('rectangle', 50, 0, 40, 30),
    node('rectangle', 0, 30, 40, 100),
    node('rectangle', 50, 30, 40, 40),
  ]
  const ids = cells.map(cell => cell.id)
  for (const cell of cells) doc.nodes[cell.id] = cell
  doc.pages[0].children = ids
  const model = smartSelection(doc, doc.pages[0].id, ids)!
  expect([model.gapX, model.gapY]).toEqual([10, 0])
  const patches = smartReorder(doc, model, [cells[0].id], cells[2].id, true)
  const moved = cells.map(cell => {
    const patch = patches[cell.id]
    return { ...cell, transform: patch ? patch.transform : cell.transform }
  })
  const [a, b, c, d] = moved
  // Swapped cells exchange columns; each new row band is at least as tall as
  // its tallest cell and adjacent bands keep the row gap.
  expect(a.transform[4]).toBe(0)
  expect(c.transform[4]).toBe(0)
  const row0Bottom = Math.max(c.transform[5] + c.height, b.transform[5] + b.height)
  const row1Top = Math.min(a.transform[5], d.transform[5])
  expect(row1Top).toBeGreaterThanOrEqual(row0Bottom - 0.001)
  expect(c.transform[5]).toBeCloseTo(0, 5)
  expect(b.transform[5]).toBeCloseTo(35, 5)
  expect(a.transform[5]).toBeCloseTo(105, 5)
  expect(d.transform[5]).toBeCloseTo(100, 5)
  expect(d.transform[5] + d.height).toBeCloseTo(140, 5)
})

test('#5363 Sketch grid keeps both axes after a single gap changes and undoes each drag', () => {
 const doc=blank()
 const nodes=[0,70,140].flatMap(x=>[0,80].map(y=>node('rectangle',x,y,50,50)))
 doc.nodes=Object.fromEntries(nodes.map(n=>[n.id,n]))
 const page=doc.pages[0],ids=nodes.map(n=>n.id)
 page.children=ids
 const editor=new Editor(doc), initial=editor.state.doc
 const model=()=>smartSelection(editor.state.doc,page.id,ids,undefined,true)!
 try {
  editor.begin('column gap')
  editor.preview(smartSpacing(editor.state.doc,model(),'x',50,0))
  editor.commit()
  expect(model().gapsX).toEqual([50,20])
  expect(model().gapsY).toEqual([30])
  const first=editor.state.doc
  editor.begin('row gap')
  editor.preview(smartSpacing(editor.state.doc,model(),'y',24,0))
  editor.commit()
  expect(model().gapsX).toEqual([50,20])
  expect(model().gapsY).toEqual([24])
  editor.undo()
  expect(editor.state.doc).toEqual(first)
  editor.undo()
  expect(editor.state.doc).toEqual(initial)
 } finally { editor.dispose() }
})
