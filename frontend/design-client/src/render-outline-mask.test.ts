import {expect,test} from 'vitest'
import {node,paint,stroke,blank,validateDocument} from './model'
import {captureImmutable} from './immutable-document'
import {interactionPatchedDocument} from './kernel/interaction-document-source'
import {producePoseDocument, retirePoseDocument, scenePoseSource} from './pose-document'
import {outlineMaskForRendering, displayMaskScene, sketchMaskScene} from './render-outline-mask'
import {Editor} from './engine'
test('outline rendering preserves authored values and derives only enabled geometry',()=>{
 const mask=node('rectangle',0,0,40,30);mask.mask=true;mask.maskType='outline';mask.opacity=.2
 mask.fills=[{...paint('#000000'),opacity:.1}];mask.strokes=[stroke('#000000',3)];mask.strokes[0].paint.opacity=0
 const before=JSON.stringify(mask),rendered=outlineMaskForRendering(mask)
 expect(JSON.stringify(mask)).toBe(before);expect(rendered.opacity).toBe(1)
 expect(rendered.fills[0]).toMatchObject({kind:'solid',color:'#ffffff',opacity:1})
 expect(rendered.strokes[0].visible).toBe(false);expect(outlineMaskForRendering(mask)).toBe(rendered)
})
test('outline mask remains authored and editable through actual native history and reopening',()=>{
 const d=blank('outline'),mask=node('rectangle',0,0,40,30);mask.mask=true;mask.maskType='outline';mask.fills=[{...paint('#123456'),opacity:.15}]
 d.schemaVersion=4;d.nodes[mask.id]=mask;d.pages[0].children=[mask.id];validateDocument(d)
 const editor=new Editor(d)
 try {
  editor.change('Mask paint edit',doc=>{doc.nodes[mask.id].fills[0].color='#abcdef'})
  expect(editor.state.doc.nodes[mask.id].maskType).toBe('outline')
  editor.undo();expect(editor.state.doc.nodes[mask.id].fills[0].color).toBe('#123456')
  editor.redo();const next=new Editor(JSON.parse(JSON.stringify(editor.state.doc)))
  try{expect(next.state.doc.nodes[mask.id]).toMatchObject({maskType:'outline',fills:[{color:'#abcdef',opacity:.15}]})}finally{next.dispose()}
 } finally {editor.dispose()}
})

test('container outline context normalizes descendants without changing their authored mask flag',()=>{
 const child=node('ellipse',0,0,40,30);child.fills=[{...paint('#123456'),opacity:.1}];child.opacity=.2
 const projected=outlineMaskForRendering(child,true)
 expect(projected.mask).toBe(false);expect(projected.opacity).toBe(1);expect(projected.fills[0].color).toBe('#ffffff')
 expect(outlineMaskForRendering(child)).toBe(child)
})

test('a Sketch shape mask uses its path even with no authored paint',()=>{
 const mask=node('rectangle',0,0,40,30);mask.mask=true;mask.maskType='shape';mask.opacity=0;mask.fills=[]
 const projected=outlineMaskForRendering(mask)
 expect(projected.fills[0].color).toBe('#ffffff');expect(projected.opacity).toBe(1)
 expect(mask.fills).toEqual([]);expect(mask.opacity).toBe(0)
})

test('paint and clip use separate definitions and the same source history after a transparent edit', async () => {
  const {sketchMaskScene} = await import('./render-outline-mask')
  const {svgSource, exportBounds} = await import('./export')
  const d = blank('Sketch poster'), bg = node('rectangle', 0, 0, 100, 80)
  const mask = node('ellipse', 10, 10, 50, 50), stripe = node('rectangle', 0, 30, 100, 10)
  const top = node('rectangle', 78, 10, 15, 15)
  mask.mask = true; mask.maskType = 'shape'; mask.fills = [paint('#2e2e2a')]
  top.maskChain = 'break'; stripe.fills = [paint('#00ffff')]
  d.schemaVersion = 4; d.pages[0].children = [bg.id,mask.id,stripe.id,top.id]
  d.nodes = Object.fromEntries([bg,mask,stripe,top].map(n => [n.id,n]))
  const e = new Editor(d)
  try {
    const render = () => svgSource(e.state.doc,e.state.page).source
    const original = render(), visual = sketchMaskScene(e.state.doc)
    const [before, own, clipped, after] = visual.pages[0].children
    expect([before,own,after]).toEqual([bg.id,mask.id,top.id])
    const [clip, child] = visual.nodes[clipped].children
    expect(child).toBe(stripe.id)
    expect(visual.nodes[clip]).toMatchObject({kind:'ellipse',mask:true,fills:[{color:'#ffffff'}]})
    expect(visual.nodes[own]).toMatchObject({mask:false,fills:[{color:'#2e2e2a'}]})
    expect(original).toContain('mask="url(#mask-'+clipped+')"')
    expect(exportBounds(e.state.doc,e.state.page,0)).toMatchObject({x:0,y:0,width:100,height:80})
    e.change('Clear mask paint',doc=>{doc.nodes[mask.id].fills=[]})
    expect(render()).not.toContain('#2e2e2a')
    expect(e.hit({x:30,y:35},true)).toBe(stripe.id)
    expect(e.hit({x:95,y:35},true)).toBe(bg.id)
    expect(e.hit({x:80,y:15},true)).toBe(top.id)
    e.undo();expect(render()).toBe(original)
    expect(Object.keys(e.state.doc.nodes).sort()).toEqual(Object.keys(d.nodes).sort())
  } finally {e.dispose()}
})

test('a displayed mask scene can reuse an unrelated pose but must redraw a moved mask', () => {
  const d = blank(), mask = node('ellipse'), stripe = node('rectangle'), top = node('rectangle')
  mask.mask = true
  mask.maskType = 'shape'
  mask.fills = [paint('#123456')]
  top.maskChain = 'break'
  d.nodes = { [mask.id]: mask, [stripe.id]: stripe, [top.id]: top }
  d.pages[0].children = [mask.id, stripe.id, top.id]
  const base = captureImmutable(d)
  if (!base) throw Error('immutable source required')
  const view = displayMaskScene(base)
  expect(view).not.toBe(base)
  for (const target of [top, mask]) {
    const pose = producePoseDocument(base, { [target.id]: { transform: [0, 1, -1, 0, 24, 13] } })
    if (!pose) throw Error('pose required')
    const result = displayMaskScene(pose)
    expect(result).toEqual(sketchMaskScene(pose))
    if (target === top) expect(scenePoseSource(result)?.document).toBe(view)
    else expect(scenePoseSource(result)).toBeUndefined()
  }
  const fresh = displayMaskScene(d)
  d.nodes[top.id].transform[4] += 100
  expect(displayMaskScene(d)).not.toBe(fresh)
})

test('the first interaction after a commit can project a cold base without replaying history', () => {
  const d = blank(), mask = node('ellipse'), stripe = node('rectangle'), top = node('rectangle')
  mask.mask = true
  mask.maskType = 'shape'
  top.maskChain = 'break'
  d.nodes = { [mask.id]: mask, [stripe.id]: stripe, [top.id]: top }
  d.pages[0].children = [mask.id, stripe.id, top.id]
  const committed = producePoseDocument(captureImmutable(d)!, { [top.id]: { transform: [1, 0, 0, 1, 32, 0] } })!
  retirePoseDocument(committed)
  const pose = interactionPatchedDocument(committed, { [top.id]: { transform: [0, 1, -1, 0, 32, 0] } })
  const view = displayMaskScene(pose)
  expect(view).toEqual(sketchMaskScene(pose))
  expect(scenePoseSource(view)?.document).toBe(displayMaskScene(committed))
  const moved = interactionPatchedDocument(committed, { [mask.id]: { transform: [1, 0, 0, 1, 30, 2] } })
  expect(displayMaskScene(moved)).toEqual(sketchMaskScene(moved))
  expect(scenePoseSource(displayMaskScene(moved))).toBeUndefined()
})

test('cached mask geometry follows only the moved paint leaf and matches a fresh draw plan', () => {
  const d = blank(), parent = node('group'), mask = node('rectangle'), child = node('ellipse')
  mask.mask = true
  mask.maskType = 'shape'
  mask.fills = [paint('#101010')]
  parent.children = [mask.id, child.id]
  d.nodes = { [parent.id]: parent, [mask.id]: mask, [child.id]: child }
  d.pages[0].children = [parent.id]
  const base = captureImmutable(d)!
  const cached = displayMaskScene(base)
  for (const angle of [.15, 1.1, 2.9]) {
    const c = Math.cos(angle), s = Math.sin(angle)
    for (const target of [child, parent, mask]) {
      const pose = interactionPatchedDocument(base, { [target.id]: { transform: [c, s, -s, c, 15.3, 42] } })
      const view = displayMaskScene(pose)
      expect(view).toEqual(sketchMaskScene(pose))
      if (target === child) expect(scenePoseSource(view)?.document).toBe(cached)
      if (target === mask) expect(scenePoseSource(view)).toBeUndefined()
    }
  }
  const bad = interactionPatchedDocument(base, { [child.id]: { transform: [0, 0, 0, 0, 1, 1] } })
  expect(() => displayMaskScene(bad)).toThrow()
})
