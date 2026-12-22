import {expect,test} from 'vitest'
import {blank,node,paint,stroke} from './model'
import {querySelection} from './selection-queries'
test('same fill ignores generated paint IDs and excludes locked targets',()=>{
 const d=blank(),a=node('rectangle',0,0,20,20),b=node('ellipse',50,0,20,20),c=node('rectangle',100,0,20,20)
 a.fills=[paint('#123456')];b.fills=[paint('#123456')];c.fills=[paint('#123456')];c.locked=true
 d.nodes={[a.id]:a,[b.id]:b,[c.id]:c};d.pages[0].children=[a.id,b.id,c.id]
 expect(querySelection(d,d.pages[0].id,[a.id],'fill')).toEqual([a.id,b.id])
 expect(querySelection(d,d.pages[0].id,[a.id],'inverse')).toEqual([b.id])
})
test('a layer without the queried appearance never matches every empty sibling',()=>{
 const d=blank(),frame=node('frame',0,0,300,200),rect=node('rectangle',10,10,20,20),text=node('text',50,10,40,20),group=node('group',0,0,10,10)
 frame.fills=[];text.fills=[];frame.children=[rect.id,text.id,group.id];group.children=[]
 d.nodes={[frame.id]:frame,[rect.id]:rect,[text.id]:text,[group.id]:group};d.pages[0].children=[frame.id]
 for(const kind of ['stroke','fill','effect'] as const) expect(querySelection(d,d.pages[0].id,[rect.id],kind)).toEqual([rect.id])
 const stroked=node('rectangle',0,0,10,10);stroked.strokes=[{...stroke(),width:2}]
 d.nodes[stroked.id]=stroked;d.pages[0].children.push(stroked.id)
 expect(querySelection(d,d.pages[0].id,[rect.id],'stroke')).toEqual([rect.id])
 expect(querySelection(d,d.pages[0].id,[stroked.id],'stroke')).toEqual([stroked.id])
})
test('hidden paints do not contribute a signature',()=>{
 const d=blank(),a=node('rectangle',0,0,10,10),b=node('rectangle',20,0,10,10)
 a.fills=[{...paint('#ff0000'),visible:false}];b.fills=[paint('#ff0000')]
 d.nodes={[a.id]:a,[b.id]:b};d.pages[0].children=[a.id,b.id]
 expect(querySelection(d,d.pages[0].id,[a.id],'fill')).toEqual([a.id])
})
test('same properties matches appearance regardless of size and kind boundaries',()=>{
 const d=blank(),a=node('rectangle',0,0,10,10),b=node('rectangle',0,0,80,40),c=node('ellipse',0,0,10,10)
 a.fills=[paint('#112233')];b.fills=[{...paint('#112233'),id:'p2'}];c.fills=[paint('#112233')]
 d.nodes={[a.id]:a,[b.id]:b,[c.id]:c};d.pages[0].children=[a.id,b.id,c.id]
 expect(querySelection(d,d.pages[0].id,[a.id],'properties')).toEqual([a.id,b.id])
})
test('same font includes italic and per-run fonts',()=>{
 const d=blank(),a=node('text',0,0,10,10),b=node('text',0,0,10,10),c=node('text',0,0,10,10),e=node('text',0,0,10,10)
 a.text='x';b.text='yy';c.text='z';e.text='w'
 a.textStyle={...a.textStyle!,fontId:'Inter',weight:400};b.textStyle={...b.textStyle!,fontId:'Inter',weight:400}
 c.textStyle={...c.textStyle!,fontId:'Inter',weight:400};c.textRuns=[{start:0,end:1,fontId:'Inter',weight:400,italic:true}]
 e.textRuns=[{start:0,end:1,fontId:'Mono'}]
 d.nodes={[a.id]:a,[b.id]:b,[c.id]:c,[e.id]:e};d.pages[0].children=[a.id,b.id,c.id,e.id]
 expect(querySelection(d,d.pages[0].id,[a.id],'font')).toEqual([a.id,b.id])
})
test('inverse and same font stay inside the selected container',()=>{
 const d=blank(),frame=node('frame',0,0,400,300),r1=node('rectangle',10,10,20,20),r2=node('rectangle',40,10,20,20)
 const hidden=node('rectangle',70,10,20,20),locked=node('rectangle',100,10,20,20),outside=node('rectangle',500,10,20,20)
 hidden.visible=false;locked.locked=true;frame.children=[r1.id,r2.id,hidden.id,locked.id]
 d.nodes={[frame.id]:frame,[r1.id]:r1,[r2.id]:r2,[hidden.id]:hidden,[locked.id]:locked,[outside.id]:outside}
 d.pages[0].children=[frame.id,outside.id]
 expect(querySelection(d,d.pages[0].id,[r1.id],'inverse')).toEqual([r2.id])
 const regular=node('text',0,0,40,20),italic=node('text',0,30,40,20),runItalic=node('text',0,60,40,20)
 for(const item of [regular,italic,runItalic]){item.text='x';item.textStyle={...item.textStyle!,fontId:'Inter',weight:400}}
 italic.textStyle!.italic=true
 runItalic.textRuns=[{start:0,end:1,fontId:'Inter',weight:400,italic:true}]
 d.nodes[regular.id]=regular;d.nodes[italic.id]=italic;d.nodes[runItalic.id]=runItalic
 d.pages[0].children.push(regular.id,italic.id,runItalic.id)
 expect(querySelection(d,d.pages[0].id,[regular.id],'font')).toEqual([regular.id])
})

test('matching layers follow hierarchy across named frames without matching unrelated paths',()=>{
 const d=blank(),frames=[node('frame',0,0,100,100),node('frame',150,0,100,100)],children=frames.map(()=>node('rectangle',10,10,20,20))
 frames.forEach((f,i)=>{f.name=`Screen ${i}`;children[i].name='Icon';f.children=[children[i].id];d.nodes[f.id]=f;d.nodes[children[i].id]=children[i]});d.pages[0].children=frames.map(f=>f.id)
 expect(querySelection(d,d.pages[0].id,[children[0].id],'matching')).toEqual(children.map(n=>n.id))
 children[1].name='Other';expect(querySelection(d,d.pages[0].id,[children[0].id],'matching')).toEqual([children[0].id])
})

test('fill signatures canonicalize paint colors, stops, mesh points and keys regardless of order', () => {
 const d=blank(),a=node('rectangle',0,0,10,10),b=node('rectangle',20,0,10,10),c=node('rectangle',40,0,10,10)
 const base=paint('#ffffff')
 const stopsA=[{position:0,color:'#AABBCC'},{position:1,color:'#ddeeff'}]
 const stopsB=[{position:0,color:'#aabbcc'},{color:'#DDEEFF',position:1}]
 const meshA={rows:2,cols:2,points:[{x:0,y:0,color:'#FF0000'},{x:1,y:1,color:'#00ff00'}]}
 const meshB={points:[{y:0,x:0,color:'#ff0000'},{color:'#00FF00',x:1,y:1}],cols:2,rows:2}
 a.fills=[{...base,id:'paint-a',kind:'linear',color:'#FFFFFF',stops:stopsA,mesh:meshA} as never]
 b.fills=[Object.fromEntries(Object.entries({...base,id:'paint-b',kind:'linear',color:'#ffffff',stops:stopsB,mesh:meshB}).reverse()) as never]
 c.fills=[{...base,id:'paint-c',kind:'linear',color:'#ffffff',stops:[stopsB[0],{color:'#000000',position:1}],mesh:meshB} as never]
 d.nodes={[a.id]:a,[b.id]:b,[c.id]:c};d.pages[0].children=[a.id,b.id,c.id]
 expect(querySelection(d,d.pages[0].id,[a.id],'fill')).toEqual([a.id,b.id])
})

test('paint bindings match only their own layer index and suffix order', () => {
 const d=blank(),a=node('rectangle',0,0,10,10),b=node('rectangle',20,0,10,10),c=node('rectangle',40,0,10,10)
 for(const n of [a,b,c]) n.fills=[paint('#123456')]
 a.bindings={'fills.0.opacity':'var:b','fills.0.color':'var:a'}
 b.bindings={'fills.0.color':'var:a','fills.0.opacity':'var:b'}
 c.bindings={'fills.10.color':'var:a','fills.10.opacity':'var:b'}
 d.nodes={[a.id]:a,[b.id]:b,[c.id]:c};d.pages[0].children=[a.id,b.id,c.id]
 expect(querySelection(d,d.pages[0].id,[a.id],'fill')).toEqual([a.id,b.id])
})

test('hidden fill signatures never match an empty style-only node', () => {
 const d=blank(),a=node('rectangle',0,0,10,10),b=node('rectangle',20,0,10,10),c=node('rectangle',40,0,10,10)
 a.fills=[{...paint('#ff0000'),visible:false}]
 b.fills=[]; b.styleRefs={fills:'fill-style'}
 c.fills=[]; c.styleRefs={fills:'fill-style'}
 d.nodes={[a.id]:a,[b.id]:b,[c.id]:c};d.pages[0].children=[a.id,b.id,c.id]
 expect(querySelection(d,d.pages[0].id,[a.id],'fill')).toEqual([a.id])
 expect(querySelection(d,d.pages[0].id,[b.id],'fill')).toEqual([b.id,c.id])
})

test('text signatures ignore run offsets and ids while keeping run formatting', () => {
 const d=blank(),a=node('text',0,0,40,20),b=node('text',0,30,40,20),c=node('text',0,60,40,20)
 a.text=b.text=c.text='Hello'
 for(const n of [a,b,c]) n.textStyle={...n.textStyle!,fontId:'Inter',weight:400}
 a.textRuns=[{start:0,end:2,weight:700,color:'#111111'}]
 b.textRuns=[{start:1,end:5,weight:700,color:'#111111',id:'run-b'} as never]
 c.textRuns=[{start:0,end:2,weight:700,color:'#222222'}]
 d.nodes={[a.id]:a,[b.id]:b,[c.id]:c};d.pages[0].children=[a.id,b.id,c.id]
 expect(querySelection(d,d.pages[0].id,[a.id],'text')).toEqual([a.id,b.id])
})

test('exotic toJSON signatures preserve legacy fallback behavior', () => {
 const d=blank(),a=node('rectangle',0,0,10,10),b=node('rectangle',20,0,10,10),c=node('rectangle',40,0,10,10)
 const paintWith=(color:string)=>({...paint('#ffffff'),toJSON:()=>({kind:'solid',color})}) as never
 a.fills=[paintWith('#112233')];b.fills=[paintWith('#112233')];c.fills=[paintWith('#445566')]
 d.nodes={[a.id]:a,[b.id]:b,[c.id]:c};d.pages[0].children=[a.id,b.id,c.id]
 expect(querySelection(d,d.pages[0].id,[a.id],'fill')).toEqual([a.id,b.id])
 // Invalid missing-paint strokes keep the legacy error instead of matching silently.
 const invalid=node('rectangle',60,0,10,10)
 invalid.strokes=[{ width: 2 } as never]
 d.nodes[invalid.id]=invalid;d.pages[0].children.push(invalid.id)
 expect(()=>querySelection(d,d.pages[0].id,[invalid.id],'stroke')).toThrow(TypeError)
})

test('canonical signatures enumerate integer keys numerically before string keys', () => {
 const d=blank(),a=node('rectangle',0,0,10,10),b=node('rectangle',20,0,10,10),c=node('rectangle',40,0,10,10)
 const extraA={'10':'ten','2':'two',zeta:'z',alpha:'a'}
 const extraB={alpha:'a',zeta:'z','2':'two','10':'ten'}
 a.fills=[{...paint('#123456'),...extraA} as never]
 b.fills=[{...paint('#123456'),...extraB} as never]
 c.fills=[{...paint('#123456'),alpha:'a',zeta:'z','2':'different','10':'ten'} as never]
 d.nodes={[a.id]:a,[b.id]:b,[c.id]:c};d.pages[0].children=[a.id,b.id,c.id]
 expect(querySelection(d,d.pages[0].id,[a.id],'fill')).toEqual([a.id,b.id])
})

test('malformed non-array text runs keep the legacy TypeError', () => {
 const d=blank(),a=node('text',0,0,40,20)
 a.textRuns={not:'an array'} as never
 d.nodes={[a.id]:a};d.pages[0].children=[a.id]
 expect(()=>querySelection(d,d.pages[0].id,[a.id],'text')).toThrow(TypeError)
})

test('same variant matches instances with text and boolean overrides without crossing component sets', () => {
 const d=blank()
 const buttonSet=node('frame',0,0,300,200);buttonSet.componentSet=true
 const buttonDefault=node('frame',0,0,100,40);buttonDefault.component={variants:{State:'Default'},properties:{}}
 const buttonHover=node('frame',120,0,100,40);buttonHover.component={variants:{State:'Hover'},properties:{}}
 buttonSet.children=[buttonDefault.id,buttonHover.id]
 const badgeSet=node('frame',400,0,300,200);badgeSet.componentSet=true
 const badgeDefault=node('frame',400,0,100,40);badgeDefault.component={variants:{State:'Default'},properties:{}}
 badgeSet.children=[badgeDefault.id]
 const inst1=node('frame',0,300,100,40);inst1.instance={componentId:buttonDefault.id,overrides:{},propertyValues:{label:'OK',disabled:false}}
 const inst2=node('frame',120,300,100,40);inst2.instance={componentId:buttonDefault.id,overrides:{},propertyValues:{label:'Cancel',disabled:true}}
 const hoverInst=node('frame',240,300,100,40);hoverInst.instance={componentId:buttonHover.id,overrides:{},propertyValues:{label:'OK',disabled:false}}
 d.nodes={[buttonSet.id]:buttonSet,[buttonDefault.id]:buttonDefault,[buttonHover.id]:buttonHover,[badgeSet.id]:badgeSet,[badgeDefault.id]:badgeDefault,[inst1.id]:inst1,[inst2.id]:inst2,[hoverInst.id]:hoverInst}
 d.pages[0].children=[buttonSet.id,badgeSet.id,inst1.id,inst2.id,hoverInst.id]
 expect(new Set(querySelection(d,d.pages[0].id,[inst1.id],'variant'))).toEqual(new Set([inst1.id,inst2.id]))
 expect(querySelection(d,d.pages[0].id,[buttonDefault.id],'variant')).toEqual([buttonDefault.id])
 expect(querySelection(d,d.pages[0].id,[badgeDefault.id],'variant')).toEqual([badgeDefault.id])
})
test('locked selection keeps itself in same-fill queries', () => {
 const d=blank(),locked=node('rectangle',0,0,20,20),other=node('rectangle',40,0,20,20)
 locked.fills=[paint('#123456')];other.fills=[paint('#654321')];locked.locked=true
 d.nodes={[locked.id]:locked,[other.id]:other};d.pages[0].children=[locked.id,other.id]
 expect(querySelection(d,d.pages[0].id,[locked.id],'fill')).toEqual([locked.id])
 expect(querySelection(d,d.pages[0].id,[other.id],'fill')).toEqual([other.id])
})
test('hidden groups and inherited locks stay out of matching queries', () => {
 const d=blank(),frame=node('frame',0,0,200,200),group=node('group',0,0,200,200),hidden=node('group',0,0,100,100)
 const inVisible=node('rectangle',10,10,20,20),inHidden=node('rectangle',10,10,20,20),inLocked=node('rectangle',50,10,20,20)
 for(const n of [inVisible,inHidden,inLocked]) n.fills=[paint('#abcdef')]
 hidden.visible=false
 frame.children=[group.id];group.children=[inVisible.id,hidden.id,inLocked.id];hidden.children=[inHidden.id]
 inLocked.locked=true
 d.nodes={[frame.id]:frame,[group.id]:group,[hidden.id]:hidden,[inVisible.id]:inVisible,[inHidden.id]:inHidden,[inLocked.id]:inLocked}
 d.pages[0].children=[frame.id]
 expect(querySelection(d,d.pages[0].id,[inVisible.id],'fill')).toEqual([inVisible.id])
 expect(querySelection(d,d.pages[0].id,[inVisible.id],'inverse')).toEqual([])
})
