import {test,expect} from 'vitest'
import {blank,node} from './model'
import {initialPrototype,prototypeEvent} from './prototype'
import {pruneDeletedOverlays} from './prototype-player-runtime'
function fixture(){
 const d=blank(),home=node('frame'),a=node('frame'),b=node('frame'),c=node('frame');d.schemaVersion=39
 d.nodes={[home.id]:home,[a.id]:a,[b.id]:b,[c.id]:c};d.pages[0].children=[home.id,a.id,b.id,c.id]
 d.prototype={startNode:home.id,interactions:{[home.id]:[{trigger:'click',actions:[{kind:'overlay',target:a.id,transitionStyle:'none'}]}],[a.id]:[{trigger:'click',actions:[{kind:'overlay',target:b.id,transitionStyle:'none',overlayPosition:{origin:'top-left',padding:0,background:true}}]}],[b.id]:[{trigger:'click',actions:[{kind:'overlay',target:c.id,transitionStyle:'none',overlayPosition:{origin:'bottom-right',padding:0,background:true,closeOnOutsideClick:false}}]}]}}
 return {d,home,a,b,c}
}
test('#6543 prune preserves undefined position slots before surviving explicit position',()=>{
 const {d,home,a,b,c}=fixture();let s=prototypeEvent(d,initialPrototype(d,home.id),home.id,'click');s=prototypeEvent(d,s,a.id,'click');s=prototypeEvent(d,s,b.id,'click')
 const next=structuredClone(d);delete next.nodes[b.id];next.pages[0].children=next.pages[0].children.filter(id=>id!==b.id);delete next.prototype!.interactions[b.id]
 const pruned=pruneDeletedOverlays(s,next)
 expect(pruned.overlays).toEqual([a.id,c.id]);expect(pruned.overlayPositions?.length).toBe(2);expect(pruned.overlayPositions?.[0]).toBeUndefined();expect(pruned.overlayPositions?.[1]).toMatchObject({origin:'bottom-right',closeOnOutsideClick:false})
 expect(s.overlays).toEqual([a.id,b.id,c.id])
})
test('#6543 delete explicit top overlay then open another preserves lower default index',()=>{
 const {d,home,a,b,c}=fixture();let s=prototypeEvent(d,initialPrototype(d,home.id),home.id,'click');s=prototypeEvent(d,s,a.id,'click')
 const next=structuredClone(d);delete next.nodes[b.id];next.pages[0].children=next.pages[0].children.filter(id=>id!==b.id);delete next.prototype!.interactions[b.id]
 next.prototype!.interactions[a.id]=[{trigger:'click',actions:[{kind:'overlay',target:c.id,transitionStyle:'none',overlayPosition:{origin:'bottom-right',padding:0,background:true,closeOnOutsideClick:false}}]}]
 const pruned=pruneDeletedOverlays(s,next),opened=prototypeEvent(next,pruned,a.id,'click')
 expect(opened.overlays).toEqual([a.id,c.id]);expect(opened.overlayPositions?.length).toBe(2);expect(opened.overlayPositions?.[0]).toBeUndefined();expect(opened.overlayPositions?.[1]).toMatchObject({origin:'bottom-right',closeOnOutsideClick:false})
 // Legacy state could lack defaults entirely. New append still aligns the slot.
 const legacy=prototypeEvent(next,{...pruned,overlayPositions:undefined},a.id,'click')
 expect(legacy.overlayPositions?.[0]).toBeUndefined();expect(legacy.overlayPositions?.[1]?.origin).toBe('bottom-right')
})
