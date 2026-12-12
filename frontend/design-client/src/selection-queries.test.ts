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
