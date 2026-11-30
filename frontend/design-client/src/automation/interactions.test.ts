import { describe,it,expect } from 'vitest'
import { blank,defaultLayout,node,uid } from '../model'
import { interactionExtensions } from './interactions'
const setup=()=>{const d=blank(),n=node('rectangle');d.nodes[n.id]=n;d.pages[0].children.push(n.id);return {d,n}}
const run=(name:string,d:ReturnType<typeof blank>,p:Record<string,unknown>={})=>interactionExtensions.find(t=>t.name===name)!.execute(d,p,{pageId:d.pages[0].id,selection:[],createdIds:[]})
describe('automation authored interactions',()=>{
 it('records and removes actual authored poses without rendering',()=>{const{d,n}=setup();run('animation.create',d,{pageId:d.pages[0].id,nodeIds:[n.id],name:'Move'});const c=d.animations![0];n.transform[4]=50;run('animation.keyframe.record',d,{id:c.id,nodeIds:[n.id],timeMs:500});expect(c.tracks[0].keyframes[1].value.transform[4]).toBe(50);run('animation.keyframe.remove',d,{id:c.id,nodeId:n.id,timeMs:500});expect(c.tracks[0].keyframes).toHaveLength(2)})
 it('records auto-layout spacing on the frame track and leaves the static gap',()=>{
  const d=blank(),frame=node('frame',-109,0,392,96),child=node('rectangle',0,0,40,40)
  frame.layout={...defaultLayout(),gap:24,padding:[0,0,0,0]};frame.children=[child.id]
  d.nodes[frame.id]=frame;d.nodes[child.id]=child;d.pages[0].children=[frame.id]
  run('animation.create',d,{pageId:d.pages[0].id,nodeIds:[frame.id],descendants:false})
  const clip=d.animations![0]
  expect(clip.tracks).toHaveLength(1)
  expect(clip.tracks[0].keyframes.map(key=>key.value.layoutGap)).toEqual([24,24])
  frame.layout.gap=72;frame.transform[4]=-69
  run('animation.keyframe.record',d,{id:clip.id,nodeIds:[frame.id],timeMs:500,descendants:false})
  expect(clip.tracks[0].keyframes.map(key=>[key.timeMs,key.value.layoutGap,key.value.transform[4]])).toEqual([[0,24,-109],[500,72,-69],[1000,24,-109]])
  expect(frame.layout.gap).toBe(72)
  expect(d.schemaVersion).toBe(37)
 })
 it('refuses cross-page animation inputs and missing clips',()=>{const{d,n}=setup();d.pages.push({id:uid(),name:'Other',children:[],background:'#fff'});expect(()=>run('animation.create',d,{pageId:d.pages[1].id,nodeIds:[n.id]})).toThrow();expect(()=>run('animation.get',d,{id:'unknown'})).toThrow()})
 it('refuses truncating keys and invalid easing',()=>{const{d,n}=setup();run('animation.create',d,{pageId:d.pages[0].id,nodeIds:[n.id]});const id=d.animations![0].id;expect(()=>run('animation.update',d,{id,durationMs:200})).toThrow();expect(()=>run('animation.keyframe.record',d,{id,nodeIds:[n.id],timeMs:500,easing:{kind:'cubic',x1:2,y1:0,x2:0,y2:1}})).toThrow()})
 it('queries are detached and clips delete',()=>{const{d,n}=setup();run('animation.create',d,{pageId:d.pages[0].id,nodeIds:[n.id]});const id=d.animations![0].id;const out=run('animation.get',d,{id}) as {name:string};out.name='tamper';expect(d.animations![0].name).not.toBe('tamper');run('animation.delete',d,{id});expect(d.animations).toEqual([])})
 it('validates prototype targets and does not execute actions',()=>{const{d,n}=setup();run('prototype.set',d,{prototype:{startNode:n.id,interactions:{[n.id]:[{trigger:'click',actions:[{kind:'navigate',target:n.id}]}]}}});expect(d.prototype!.startNode).toBe(n.id);expect(()=>run('prototype.set',d,{prototype:{interactions:{[n.id]:[{trigger:'click',actions:[{kind:'navigate',target:'missing'}]}]}}})).toThrow();expect(()=>run('prototype.set',d,{prototype:{interactions:{[n.id]:[{trigger:'click',actions:[{kind:'javascript',target:'evil'}]}]}}})).toThrow()})
 it('creates bounded local reviews with automation author and undoable data',()=>{const{d,n}=setup();run('review.create',d,{pageId:d.pages[0].id,nodeId:n.id,x:0,y:0,text:'Needs spacing'});const id=d.reviews![0].id;expect(d.reviews![0].messages[0].author).toBe('Automation');run('review.reply',d,{id,text:'Updated'});run('review.resolve',d,{id,resolved:true});expect(d.reviews![0].resolved).toBe(true);expect(d.reviews![0].messages).toHaveLength(2);expect((run('review.list',d,{limit:1}) as {total:number}).total).toBe(1);run('review.delete',d,{id});expect(d.reviews).toEqual([])})
 it('rejects invalid review ownership, numbers and empty messages',()=>{const{d}=setup();expect(()=>run('review.create',d,{pageId:d.pages[0].id,nodeId:'unknown',x:0,y:0,text:'hi'})).toThrow();expect(()=>run('review.create',d,{pageId:d.pages[0].id,x:Infinity,y:0,text:'hi'})).toThrow();expect(()=>run('review.create',d,{pageId:d.pages[0].id,x:0,y:0,text:' '})).toThrow();expect(()=>run('review.list',d,{offset:0.5})).toThrow()})
})
