import { expect, test } from 'vitest'
import { Editor } from './engine'
import { blank,node } from './model'
import { interfacePreference } from './interface-preference'
import { createPresetFrame,framePlacementRight,filterFramePresets,frameCategories,framePresets,sketchFramePresets,validFrameSize } from './frame-presets'

test('reference catalogue preserves logical sizes, category and searchable names',()=>{
  expect(new Set(framePresets.map(p=>p.id)).size).toBe(framePresets.length)
  const counts = Object.fromEntries(Object.keys(frameCategories).map(category =>
    [category, framePresets.filter(preset => preset.category === category).length]))
  expect(counts).toEqual({ phone: 16, tablet: 5, desktop: 6, presentation: 2, watch: 6, paper: 5, social: 9, plugin: 3, archive: 21 })
  expect(filterFramePresets('iPhone 13','phone')).toHaveLength(1)
  expect(filterFramePresets('375 812','archive')).toHaveLength(2)
  expect(filterFramePresets('iPhone','desktop')).toEqual([])
  expect(framePresets.find(p=>p.name==='iPhone 13 / 13 Pro')).toMatchObject({category:'archive',width:390,height:844})
  expect(filterFramePresets('iPhone Duo','phone').map(p => [p.name, p.width, p.height])).toEqual([
    ['iPhone Duo, Closed', 466, 678], ['iPhone Duo, Open', 951, 669],
  ])
  expect(filterFramePresets('iPhone 18','phone').map(p => [p.name, p.width, p.height])).toEqual([
    ['iPhone 18 Pro', 402, 874], ['iPhone 18 Pro Max', 440, 956],
  ])
  expect(filterFramePresets('A4','paper')).toMatchObject([{width:595,height:842}])
  expect(framePresets.every(p=>validFrameSize(p.width,p.height))).toBe(true)
})
test('legacy preset IDs and searches survive the Figma catalogue update',()=>{
  for (const previous of sketchFramePresets.filter(preset => !preset.id.startsWith('sketch-'))) {
    expect(framePresets.find(p => p.id === previous.id)).toMatchObject({width:previous.width,height:previous.height})
  }
  expect(filterFramePresets('iPhone 17 Air','phone')).toMatchObject([{id:'phone-13',name:'iPhone Air'}])
  expect(filterFramePresets('iPhone 17 Air','phone','sketch')).toMatchObject([{id:'phone-13',name:'iPhone 17 Air'}])
  expect(filterFramePresets('iPhone Duo','all','sketch')).toEqual([])
  expect(filterFramePresets('iPhone 13','phone','sketch')).toHaveLength(3)
})
test('Sketch phone presets lead with current iPhone 14–17 models and keep legacy IDs stable',()=>{
  const phone = sketchFramePresets.filter(preset => preset.category === 'phone')
  expect(phone.slice(0, 16).map(preset => preset.name)).toEqual([
    'iPhone 17', 'iPhone 17 Air', 'iPhone 17 Pro', 'iPhone 17 Pro Max',
    'iPhone 16', 'iPhone 16 Plus', 'iPhone 16 Pro', 'iPhone 16 Pro Max',
    'iPhone 15', 'iPhone 15 Plus', 'iPhone 15 Pro', 'iPhone 15 Pro Max',
    'iPhone 14', 'iPhone 14 Plus', 'iPhone 14 Pro', 'iPhone 14 Pro Max',
  ])
  expect(phone.find(preset => preset.name === 'iPhone 16')).toMatchObject({id:'sketch-phone-iphone-16',width:393,height:852})
  expect(phone.find(preset => preset.name === 'iPhone 16 Pro')).toMatchObject({width:402,height:874})
  expect(phone.find(preset => preset.name === 'iPhone 16 Pro Max')).toMatchObject({width:440,height:956})
  expect(phone.find(preset => preset.name === 'iPhone 15')).toMatchObject({width:393,height:852})
  expect(phone.find(preset => preset.name === 'iPhone 14')).toMatchObject({width:390,height:844})
  expect(phone.find(preset => preset.name === 'iPhone 17 Air')).toMatchObject({id:'phone-13',width:420,height:912})
  expect(new Set(sketchFramePresets.map(preset => preset.id)).size).toBe(sketchFramePresets.length)
  expect(filterFramePresets('iPhone 16 Pro','phone','sketch').map(preset => preset.name)).toEqual(['iPhone 16 Pro','iPhone 16 Pro Max'])
  expect(phone.map(preset => preset.name)).toEqual(expect.arrayContaining(['iPhone 15','iPhone 15 Plus','iPhone 15 Pro','iPhone 15 Pro Max']))
  expect(phone.map(preset => preset.name)).toEqual(expect.arrayContaining(['iPhone 14','iPhone 14 Plus','iPhone 14 Pro','iPhone 14 Pro Max']))
})
test('preset creates selected editable frame at page root with one undo/redo, even with locked hidden selection',()=>{
  const doc=blank(), parent=node('frame',500,50,1000,700);parent.locked=true;parent.visible=false;doc.nodes[parent.id]=parent;doc.pages[0].children.push(parent.id)
  const editor=new Editor(doc);editor.select([parent.id]);const before=editor.state.doc
  try {
    const result=createPresetFrame(editor,{name:'iPhone 13 / 13 Pro',width:390,height:844});expect(result.ok).toBe(true)
    const id=result.id!, created=editor.state.doc.nodes[id]
    expect(created).toMatchObject({kind:'frame',name:'iPhone 13 / 13 Pro',width:390,height:844,locked:false,visible:true,clip:true})
    expect(created.transform[4]).toBeGreaterThanOrEqual(1564)
    expect(editor.state.doc.nodes[parent.id].children).toEqual([])
    expect(editor.state.doc.pages[0].children).toContain(id);expect(editor.state.selection).toEqual([id]);expect(editor.revealSnapshot()?.ids).toEqual([id])
    editor.undo();expect(editor.state.doc).toBe(before);expect(editor.canUndo).toBe(false)
    editor.redo();expect(editor.state.doc.nodes[id].width).toBe(390)
    editor.update([id],{width:420,name:'My editable frame'},'编辑画板');expect(editor.state.doc.nodes[id].width).toBe(420)
  }finally{editor.dispose()}
})
test('invalid dimensions and busy state never insert a frame or create history',()=>{
  const editor=new Editor(blank()), before=editor.state.doc
  try {
    for(const width of [NaN,Infinity,0,-1,0.5,100001])expect(createPresetFrame(editor,{name:'x',width,height:10}).ok).toBe(false)
    editor.set({busy:true});expect(createPresetFrame(editor,{name:'x',width:100,height:100}).ok).toBe(false)
    expect(editor.state.doc).toBe(before);expect(editor.canUndo).toBe(false)
  }finally{editor.dispose()}
})
test('successive creations are separated, orientation dimensions remain authored and document round-trips',()=>{
  const editor=new Editor(blank())
  try {
    const a=createPresetFrame(editor,{name:'Landscape',width:844,height:390}).id!,b=createPresetFrame(editor,{name:'Portrait',width:390,height:844}).id!
    expect(editor.state.doc.nodes[b].transform[4]).toBeGreaterThanOrEqual(editor.state.doc.nodes[a].transform[4]+844+64)
    const restored=new Editor(JSON.parse(JSON.stringify(editor.state.doc)))
    try{expect(restored.state.doc.nodes[a]).toMatchObject({kind:'frame',width:844,height:390,name:'Landscape'})}finally{restored.dispose()}
  }finally{editor.dispose()}
})

test('Sketch template insertion uses the native 100-unit gap and keeps an editable root Graphic',()=>{
  const doc=blank(), first=node('frame',-410,358,1922,1080)
  const later=node('frame',2400,500,460,400)
  doc.nodes={[first.id]:first,[later.id]:later}
  doc.pages[0].children=[first.id,later.id]
  const editor=new Editor(doc)
  try {
    const make=(size:number)=>createPresetFrame(editor,{name:`${size}x${size}`,width:size,height:size},'graphic').id!
    const a=make(32), b=make(128)
    expect(editor.state.doc.nodes[a]).toMatchObject({kind:'frame',graphic:true,clip:true,width:32,height:32,transform:[1,0,0,1,1612,358]})
    expect(editor.state.doc.nodes[b]).toMatchObject({kind:'frame',graphic:true,clip:true,width:128,height:128,transform:[1,0,0,1,1744,358]})
    expect(editor.state.doc.pages[0].children).toContain(b)
    editor.undo()
    expect(editor.state.doc.nodes[b]).toBeUndefined()
    editor.redo()
    expect(editor.state.doc.nodes[b].graphic).toBe(true)
  } finally { editor.dispose() }
})

test('placement walk handles pathological import depth iteratively and rejects cycles or missing links',()=>{
  const doc=blank(),depth=15000
  for(let i=0;i<depth;i++){
    const n=node('group',1,0,1,1);n.id=`deep-${i}`;n.children=i+1<depth?[`deep-${i+1}`]:[];doc.nodes[n.id]=n
  }
  doc.pages[0].children=['deep-0']
  expect(framePlacementRight(doc,doc.pages[0].id)).toBe(depth+1)
  doc.nodes[`deep-${depth-1}`].children=['deep-0']
  expect(()=>framePlacementRight(doc,doc.pages[0].id)).toThrow('Invalid frame placement hierarchy')
  doc.nodes[`deep-${depth-1}`].children=['missing']
  expect(()=>framePlacementRight(doc,doc.pages[0].id)).toThrow('Invalid frame placement hierarchy')
})
test('placement rejects shared child references and nonfinite geometry without silently guessing',()=>{
 const doc=blank(),a=node('group'),b=node('rectangle');a.children=[b.id];doc.nodes={[a.id]:a,[b.id]:b};doc.pages[0].children=[a.id,b.id]
 expect(()=>framePlacementRight(doc,doc.pages[0].id)).toThrow('Invalid frame placement hierarchy')
 doc.pages[0].children=[a.id];b.transform[4]=Infinity
 expect(()=>framePlacementRight(doc,doc.pages[0].id)).toThrow('Invalid frame placement bounds')
})


test('successive Sketch preset frames tile horizontally with their top edges aligned', () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const editor = new Editor(blank())
  try {
    const a = createPresetFrame(editor, { name: 'First', width: 200, height: 100 }).id!
    const b = createPresetFrame(editor, { name: 'Second', width: 120, height: 80 }).id!
    const first = editor.state.doc.nodes[a], second = editor.state.doc.nodes[b]
    expect(first.transform.slice(4)).toEqual([0, 0])
    expect(second.transform.slice(4)).toEqual([264, 0])
  } finally {
    interfacePreference.reset()
    editor.dispose()
  }
})
