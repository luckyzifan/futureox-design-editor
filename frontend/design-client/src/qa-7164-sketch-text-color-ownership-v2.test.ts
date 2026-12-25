import {expect,test} from 'vitest'
import {blank,defaultTextStyle,node,paint,validateDocument} from './model'
import {emptySystem} from './design-system'
import {selectionColors,replaceSelectionColor} from './selection-colors'
import {applyAssetTextStyle,type Typography} from './sketch-shared-style'
import {interfacePreference} from './interface-preference'

function fixture(value:Typography,run?:string) {
 const d=blank('Sketch text style ownership');d.schemaVersion=43;d.designSystem=emptySystem()
 const t=node('text',0,0,120,40);t.text='Hello';t.fills=[paint('#ff0000')]
 d.nodes={[t.id]:t};d.pages[0].children=[t.id]
 d.designSystem.styles.body={name:'Body',kind:'text',value}
 applyAssetTextStyle(d,t,'body',value);t.styleRefs={textStyle:'body'}
 if(run)t.textRuns=[{start:0,end:5,color:run}]
 validateDocument(d);return{d,t}
}
test.each([
 {name:'typography only',value:{...defaultTextStyle(),fontSize:24},run:'#ff0000',color:'#ff0000'},
 {name:'includeColor false',value:{...defaultTextStyle(),fontSize:24,color:'#112233',includeColor:false},run:'#ff0000',color:'#ff0000'},
 {name:'local run override',value:{...defaultTextStyle(),fontSize:24,color:'#112233',includeColor:true},run:'#ff0000',color:'#ff0000'},
] as const)('#7164 $name independent run color must preserve typography reference',({value,run,color})=>{
 interfacePreference.set({uiMode:'sketch',locale:'en'})
 const {d,t}=fixture(value,run)
 const row=selectionColors(d,[t.id],{separateStyles:true}).find(r=>r.color===color)!
 expect(row).toBeDefined();expect(row.styleId).toBeUndefined();expect(row.uses[0].linked).toBe(false)
 replaceSelectionColor(t,row.uses,'#00ff00',false,d)
 expect(t.styleRefs).toEqual({textStyle:'body'});expect(t.fontSize).toBe(24);expect(t.textRuns?.[0].color).toBe('#00ff00')
})
test.each([true,undefined])('#7164 explicit/default includeColor=%s Sketch shared text style owns applied base fill',includeColor=>{
 interfacePreference.set({uiMode:'sketch',locale:'en'})
 const {d,t}=fixture({...defaultTextStyle(),fontSize:24,color:'#112233',...(includeColor===undefined?{}:{includeColor})})
 expect(t.fills[0].color).toBe('#112233')
 const row=selectionColors(d,[t.id],{separateStyles:true}).find(r=>r.color==='#112233')!
 expect(row).toBeDefined();expect.soft(row.styleId).toBe('body');expect.soft(row.uses[0].linked).toBe(true)
 if(row.uses[0].linked)expect(()=>replaceSelectionColor(t,row.uses,'#00ff00',false,d)).toThrow()
 replaceSelectionColor(t,row.uses,'#00ff00',true,d)
 expect.soft(t.styleRefs?.textStyle).toBeUndefined()
 expect(t.fontSize).toBe(24);expect(t.fills[0].color).toBe('#00ff00')
})
test('#7164 independent base color variable wins over genuine Sketch style color',()=>{
 const {d,t}=fixture({...defaultTextStyle(),fontSize:24,color:'#112233',includeColor:true})
 d.designSystem!.collections.color={name:'Color',modes:['Default'],defaultMode:'Default'}
 d.designSystem!.variables.ink={name:'Ink',kind:'color',collection:'color',values:{Default:'#112233'}}
 t.bindings={'fills.0.color':'ink'}
 const row=selectionColors(d,[t.id],{separateStyles:true,separateVariables:true}).find(r=>r.variable==='ink')!
 expect(row).toBeDefined();expect(row.styleId).toBeUndefined();expect(row.uses[0].linked).toBe(true)
 replaceSelectionColor(t,row.uses,'#00ff00',true,d)
 expect(t.styleRefs).toEqual({textStyle:'body'});expect(t.bindings).toBeUndefined()
})
test('#7164 explicit local Sketch text override does not expose linked style color badge',()=>{
 const {d,t}=fixture({...defaultTextStyle(),fontSize:24,color:'#112233',includeColor:true})
 t.sketchTextStyleOverridden=true
 const row=selectionColors(d,[t.id],{separateStyles:true}).find(r=>r.color==='#112233')!
 expect(row.styleId).toBeUndefined();expect(row.uses[0].linked).toBe(false)
})
test('#7164 standalone replace API detaches only a confirmed style-owned base color',()=>{
 const {d,t}=fixture({...defaultTextStyle(),fontSize:24,color:'#112233',includeColor:true})
 const row=selectionColors(d,[t.id],{separateStyles:true}).find(r=>r.color==='#112233')!
 expect(row.uses[0].textColorStyleId).toBe('body')
 replaceSelectionColor(t,row.uses,'#00ff00',true)
 expect(t.styleRefs?.textStyle).toBeUndefined();expect(t.fontSize).toBe(24);expect(t.fills[0].color).toBe('#00ff00')
})
