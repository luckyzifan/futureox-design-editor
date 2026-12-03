// Reduced from Sketch 2026.4.1 Group.VariantSet with a Group.Section child.
import { zipSync, unzipSync, strFromU8, strToU8 } from 'fflate'
export const variantId = (n:number) => '16000000-0000-4000-8000-'+String(n).padStart(12,'0')
const id = variantId
const box = (x:number,y:number,width:number,height:number) => ({_class:'rect',x,y,width,height})
const layout = { _class:'MSImmutableSectionGroupLayout' }
type State = 'off' | 'on' | 'hover'
const variants:Record<State,[string,string,number[]]> = {
  off:['Off',id(31),[1,0,0]], on:['On',id(32),[0,0,1]], hover:['Hover',id(33),[0,1,0]],
}
export function variantFixture(conflict = true, updated = false, extraRoots = 0) {
  function source(n:number,state:State,selected:State|undefined) {
    const [name,,rgb] = variants[state]
    const [red,green,blue] = updated && state==='on' ? [0,1,1] : rgb
    return {
      _class:'symbolMaster',do_objectID:id(n),symbolID:id(n+10),name,isVisible:true,
      frame:box(0,n===6?90:0,48,36),
      variantSpecs:selected?{[id(30)]:variants[selected][1]}:{},
      style:{_class:'style',fills:[{_class:'fill',isEnabled:true,fillType:0,
        color:{_class:'color',red,green,blue,alpha:1}}]},layers:[],
    }
  }
  const section = {
    _class:'group',name:'Nested',do_objectID:id(7),groupBehavior:4,groupLayout:layout,
    frame:box(85,0,150,160),layers:[
      source(5,'on',conflict?'off':'on'), source(6,'hover',conflict?undefined:'hover'),
    ],
  }
  const set = {
    _class:'group',name:'Button',do_objectID:id(3),groupBehavior:3,groupLayout:layout,
    frame:box(0,0,320,190),variantProperties:[{
      _class:'variantProperty',do_objectID:id(30),name:'State',
      values:[...Object.values(variants).map(([name,do_objectID]) => ({_class:'variantPropertyValue',name,do_objectID})),
        {_class:'variantPropertyValue',do_objectID:id(34),name:'Disabled'}],
    }], layers:[source(4,'off','off'),section],
  }
  const use = {
    _class:'symbolInstance',name:'Use',do_objectID:id(8),symbolID:id(14),frame:box(360,0,48,36),
    exportOptions:{_class:'exportOptions', exportFormats:[{_class:'exportFormat',scale:1,fileFormat:'png',name:''}]},
  }
  const files = {
    'meta.json':{version:197,app:'com.bohemiancoding.sketch3',appVersion:'2026.4.1',compatibilityVersion:99},
    'document.json':{_class:'document',do_objectID:id(1),colorSpace:1,pages:[{
      _class:'MSJSONFileReference',_ref_class:'MSImmutablePage',_ref:'pages/'+id(2),
    }]},
    'user.json':{},
    ['pages/'+id(2)+'.json']:{_class:'page',do_objectID:id(2),name:'Sources',layers:[set,use,
      ...Array.from({length:extraRoots},(_,i)=>({
        _class:'rectangle',do_objectID:id(100+i),name:'Control '+i,frame:box(420+i,0,1,1),
      }))]},
  }
  return zipSync(Object.fromEntries(Object.entries(files).map(([key,value])=>[key,strToU8(JSON.stringify(value))])),
    {mtime:new Date(2026,0,1)})
}

/** Library containing only frame and graphic templates, no Symbol masters. */
export function templateFixture(updated=false) {
  const files=unzipSync(variantFixture(false))
  const doc=JSON.parse(strFromU8(files['document.json']))
  doc.do_objectID=id(81)
  files['document.json']=strToU8(JSON.stringify(doc))
  const page='pages/'+id(2)+'.json'
  const root=JSON.parse(strFromU8(files[page]))
  root.layers=[
    {_class:'group',name:'Card',do_objectID:id(82),groupBehavior:1,isTemplate:true,
      frame:box(0,0,updated?150:100,64),horizontalRulerData:{_class:'rulerData',base:0,guides:[14.5]},
      layers:[{_class:'rectangle',do_objectID:id(83),name:'Logo',frame:box(4,4,28,28)}]},
    {_class:'group',name:'Badge',do_objectID:id(84),groupBehavior:2,isTemplate:true,
      frame:box(190,0,36,36),layers:[{_class:'oval',do_objectID:id(85),name:'Dot',frame:box(4,4,28,28)}]},
  ]
  files[page]=strToU8(JSON.stringify(root))
  return zipSync(files,{mtime:new Date(2026,0,1)})
}

export function matchingVariantFixture(withIssues=false) {
  const files=unzipSync(variantFixture(false)), page='pages/'+id(2)+'.json'
  const root=JSON.parse(strFromU8(files[page]))
  const set=root.layers[0]
  set.name='Toggle'
  set.layers[1].layers.pop()
  function content(n:number){
    return [{_class:'group',name:'Stack',do_objectID:id(n),frame:box(0,0,36,32),
      layers:[{_class:'rectangle',name:'Label',do_objectID:id(n+1),frame:box(2,2,12,12)}]}]
  }
  set.layers[0].layers=content(60)
  set.layers[1].layers[0].layers=content(62)
  const unrelated=structuredClone(set)
  unrelated.name='Other'
  unrelated.do_objectID=id(90)
  unrelated.frame.x=460
  const master=unrelated.layers[0]
  master.symbolID=id(91)
  master.do_objectID=id(92)
  master.layers=content(64)
  unrelated.layers=[master]
  unrelated.variantProperties=[{_class:'variantProperty',do_objectID:id(93),name:'State',
    values:[{_class:'variantPropertyValue',do_objectID:id(94),name:'Off'}]}]
  master.variantSpecs={[id(93)]:id(94)}
  root.layers.push(unrelated)
  if(withIssues) set.variantProperties.push({_class:'variantProperty',do_objectID:id(80),name:'Unused',values:[]})
  files[page]=strToU8(JSON.stringify(root))
  return zipSync(files,{mtime:new Date(2026,0,1)})
}

/** The two local families have different symbol, group and child UUIDs. */
export function matchingOverrideFixture(nested=false) {
  const parts=unzipSync(matchingVariantFixture()), page='pages/'+id(2)+'.json'
  const tree=JSON.parse(strFromU8(parts[page]))
  const [set,placed,target]=tree.layers
  const masters=[set.layers[0],set.layers[1].layers[0],target.layers[0]]
  masters.forEach((master,index)=>{
    const body=master.layers[0], child=body.layers[0]
    child._class='text'
    child.frame=box(2,2,32,20)
    child.nameIsFixed=true
    child.attributedString={_class:'attributedString',string:'Text',attributes:[]}
    body.layers.push({_class:'rectangle',do_objectID:id(70+index),name:'Dot',isVisible:true,frame:box(3,24,4,4)})
    if(nested)body.layers.push({_class:'symbolInstance',do_objectID:id(75+index),name:'Badge',nameIsFixed:true,
      symbolID:id(161),frame:box(0,24,28,10)})
  })
  placed.overrideValues=[
    {_class:'overrideValue',overrideName:id(70)+'_isVisible',value:false},
    {_class:'overrideValue',overrideName:id(61)+'_stringValue',value:'Ada'},
  ]
  if(nested){
    for(const n of [160,170])tree.layers.push({
      _class:'symbolMaster',do_objectID:id(n),symbolID:id(n+1),name:n===160?'Badge':'Accent',
      frame:box(n*4,224,28,10),layers:[{_class:'text',name:'Code',nameIsFixed:true,do_objectID:id(n+2),
        frame:box(0,0,28,10),attributedString:{_class:'attributedString',string:'Default',attributes:[]}}],
    })
    placed.overrideValues.push(
      {_class:'overrideValue',overrideName:id(75)+'_symbolID',value:id(171)},
      {_class:'overrideValue',overrideName:id(75)+'/'+id(172)+'_stringValue',value:'Tag'})
  }
  parts[page]=strToU8(JSON.stringify(tree))
  return zipSync(parts,{mtime:new Date(2026,0,1)})
}
