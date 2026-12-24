import {expect,test} from 'vitest'
import {VectorEngine} from './generated/design-kernel/design_kernel'
const shape=(id:string,width:number,height:number,sizing:any)=>({id,kind:'rectangle',width,height,sizing,fills:[{kind:'solid',color:'#7788cc'}]})
function solve(vertical:boolean,reverse:boolean|string[],gap:number, bounded=false){
 const hug=(_:unknown,i:number)=>({mode:'hug',...(bounded && i===1?{max:35}:{})}),fixed=()=>({mode:'fixed',value:20});
 const a=vertical?shape('a',20,100,{rowStart:1,columnStart:1,rowSpan:2}):shape('a',100,20,{rowStart:1,columnStart:1,columnSpan:2});
 const b=vertical?shape('b',20,100,{rowStart:2,columnStart:2,rowSpan:2}):shape('b',100,20,{rowStart:2,columnStart:2,columnSpan:2});
 const marker=vertical?shape('marker',20,10,{rowStart:3,columnStart:3}):shape('marker',10,20,{rowStart:3,columnStart:3});
 const p={id:'p',kind:'frame',width:250,height:250,layout:{mode:'grid',padding:[0,0,0,0],gap,lineGap:gap,columns:3,gridColumns:Array.from({length:3},vertical?fixed:hug),gridRows:Array.from({length:3},vertical?hug:fixed)},sizing:{width:'hug',height:'hug'},children:Array.isArray(reverse)?reverse:reverse?['b','a','marker']:['a','b','marker']};
 const d:any={schemaVersion:38,id:'d',name:'layout',pages:[{id:'page',name:'page',background:'#ffffff',children:['p']}],nodes:{p,a,b,marker}};
 const g=new VectorEngine();try{const patches=JSON.parse(g.resolve_layout(JSON.stringify(d)));const result:any=Object.fromEntries(Object.entries(d.nodes).map(([id,n])=>[id,{transform:[1,0,0,1,0,0],...(n as object),...patches[id]}]));return Object.fromEntries(['a','b','marker'].map(id=>[id,[result[id].transform[4],result[id].transform[5],result[id].width,result[id].height]]))}finally{g.free()}
}
const orders=[['a','b','marker'],['a','marker','b'],['b','a','marker'],['b','marker','a'],['marker','a','b'],['marker','b','a']]
for(const vertical of [false,true])for(const gap of [0,8])test('explicit grid anchors survive stacking-order change '+vertical+'/'+gap,()=>{
 const normal=solve(vertical,false,gap),reversed=solve(vertical,true,gap);expect(reversed).toEqual(normal);for(const order of orders)expect(solve(vertical,order,gap)).toEqual(normal);expect(normal.b[vertical?1:0]).toBe(gap===0?50:54);expect(normal.marker[vertical?1:0]).toBe(gap===0?100:108)
})

for(const vertical of [false,true])for(const gap of [0,8])test('bounded Hug spans redistribute growth independent of order '+vertical+'/'+gap,()=>{
 const normal=solve(vertical,false,gap,true),reversed=solve(vertical,true,gap,true);expect(reversed).toEqual(normal);for(const order of orders)expect(solve(vertical,order,gap,true)).toEqual(normal);expect(normal.b[vertical?1:0]).toBe(65);expect(normal.marker[vertical?1:0]).toBe(100+gap)
})
