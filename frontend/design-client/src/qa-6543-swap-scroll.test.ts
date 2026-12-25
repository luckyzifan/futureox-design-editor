import {test,expect} from 'vitest'
import {blank,node} from './model'
import {initialPrototype,prototypeEvent} from './prototype'
import {applyScrollHistoryTransition} from './prototype-history-scroll'
test.each([true,false])('#6543 swap-with preserveScroll=%s does not evict earlier Back offset',preserveScroll=>{
 const d=blank(),a=node('frame'),b=node('frame'),c=node('frame');d.schemaVersion=39;d.nodes={[a.id]:a,[b.id]:b,[c.id]:c};d.pages[0].children=[a.id,b.id,c.id]
 d.prototype={startNode:a.id,interactions:{[a.id]:[{trigger:'click',actions:[{kind:'navigate',target:b.id}]}],[b.id]:[{trigger:'click',actions:[{kind:'swap-with',target:c.id,transitionPreserveScroll:preserveScroll}]}],[c.id]:[{trigger:'click',actions:[{kind:'back'}]}]}}
 const sa=initialPrototype(d,a.id),sb=prototypeEvent(d,sa,a.id,'click'),sc=prototypeEvent(d,sb,b.id,'click'),back=prototypeEvent(d,sc,c.id,'click')
 expect(sb.history).toEqual([a.id]);expect(sc.history).toEqual([a.id]);expect(back.current).toBe(a.id)
 const first=applyScrollHistoryTransition([],sa,sb,{left:20,top:500})
 const second=applyScrollHistoryTransition(first.stack,sb,sc,{left:10,top:300})
 expect(second.stack).toEqual([{left:20,top:500}])
 expect(second.scroll).toEqual(preserveScroll?{left:10,top:300}:{left:0,top:0})
 const result=applyScrollHistoryTransition(second.stack,sc,back,{left:0,top:0})
 expect(result.stack).toEqual([]);expect(result.scroll).toEqual({left:20,top:500});expect(first.stack).toEqual([{left:20,top:500}])
})
