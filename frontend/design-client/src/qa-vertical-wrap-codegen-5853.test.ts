import {expect,test} from 'vitest'
import {generateDevCode} from './dev-codegen'
import {blank,node,defaultLayout,defaultSizing} from './model'
function fixture(gap:number,lineGap:number,wrap=true){const d=blank('Vertical wrap codegen'),f=node('frame',0,0,112,100);d.schemaVersion=38;f.layout={...defaultLayout(),mode:'vertical',wrap,gap,lineGap,padding:[0,0,0,0],align:'center'};f.sizing={...defaultSizing(),width:'hug',height:'fixed'};const kids=[0,1,2].map(()=>node('rectangle',0,0,50,40));f.children=kids.map(n=>n.id);d.pages[0].children=[f.id];for(const n of [f,...kids])d.nodes[n.id]=n;return {d,f}}
for(const lineGap of [12,0,-2])test(`vertical FlowColumn and SwiftUI Layout preserve cross gap ${lineGap}`,()=>{
 const {d,f}=fixture(10,lineGap),compose=generateDevCode(d,{pageId:d.pages[0].id,nodeIds:[f.id],platform:'compose',unit:'dp'}),swift=generateDevCode(d,{pageId:d.pages[0].id,nodeIds:[f.id],platform:'swiftui',unit:'pt'})
 console.log('5853_CODEGEN',JSON.stringify({lineGap,compose:compose.split('\n').slice(0,7),swift:swift.split('\n').slice(0,3)}))
 expect(compose).toContain('FlowColumn(');expect(compose).toContain('verticalArrangement = Arrangement.spacedBy(10.dp)');expect(compose).toContain(`horizontalArrangement = Arrangement.spacedBy(${lineGap}.dp)`);expect(compose).toContain('itemHorizontalAlignment = Alignment.CenterHorizontally');expect(compose).toContain('.height(100.dp)')
 expect(swift).toContain(`FutureoxVerticalFlow(rowGap: 10, columnGap: ${lineGap}`);expect(swift).toContain('hugWidth: true');expect(swift).toContain('.frame(height: 100, alignment: .topLeading)');expect(swift).toContain('struct FutureoxVerticalFlow: Layout');expect(swift).toContain('used + rowGap + size.height > height');expect(swift).toContain('placeSubviews');expect(swift).not.toContain('VStack(')
})
test('auto cross-axis spacing and nested helper reuse; nonwrap remains ordinary stack',()=>{
 const {d,f}=fixture(10,12);f.layout!.alignContent='space-between';f.layout!.justify='space-between';const nested=node('frame',0,0,50,40);nested.layout={...defaultLayout(),mode:'vertical',wrap:true,gap:3,lineGap:7};nested.children=[];f.children.push(nested.id);d.nodes[nested.id]=nested
 const compose=generateDevCode(d,{pageId:d.pages[0].id,nodeIds:[f.id],platform:'compose',unit:'dp'});expect(compose).toContain('horizontalArrangement = Arrangement.SpaceBetween');expect(compose).toContain('verticalArrangement = Arrangement.SpaceBetween')
 const swift=generateDevCode(d,{pageId:d.pages[0].id,nodeIds:[f.id],platform:'swiftui',unit:'pt'});expect(swift).toContain('distributeColumns: true');expect(swift.match(/struct FutureoxVerticalFlow: Layout/g)).toHaveLength(1);expect(swift.match(/FutureoxVerticalFlow\(rowGap:/g)).toHaveLength(2)
 const plain=fixture(10,12,false);expect(generateDevCode(plain.d,{pageId:plain.d.pages[0].id,nodeIds:[plain.f.id],platform:'compose',unit:'dp'})).toContain('Column(');expect(generateDevCode(plain.d,{pageId:plain.d.pages[0].id,nodeIds:[plain.f.id],platform:'swiftui',unit:'pt'})).toContain('VStack(')
})

test('vertical wrap keeps negative main gap and explicit zero column gap',()=>{
 const {d,f}=fixture(-4,0)
 const compose=generateDevCode(d,{pageId:d.pages[0].id,nodeIds:[f.id],platform:'compose',unit:'dp'})
 expect(compose).toContain('verticalArrangement = Arrangement.spacedBy(-4.dp)')
 expect(compose).toContain('horizontalArrangement = Arrangement.spacedBy(0.dp)')
 expect(generateDevCode(d,{pageId:d.pages[0].id,nodeIds:[f.id],platform:'swiftui',unit:'pt'})).toContain('FutureoxVerticalFlow(rowGap: -4, columnGap: 0')
})
