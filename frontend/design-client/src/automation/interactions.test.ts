import { describe,it,expect } from 'vitest'
import { blank,defaultLayout,node,uid } from '../model'
import { Editor } from '../engine'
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
 it('accepts schema-38 prototype actions, media triggers, transitions and rejects unknown actions atomically',()=>{
  const{d,n}=setup()
  const frame=node('frame',120,0,100,100), variant=node('frame',240,0,100,100)
  variant.component={variants:{State:'Active'},properties:{}}
  d.nodes[frame.id]=frame;d.nodes[variant.id]=variant;d.pages[0].children.push(frame.id,variant.id)
  run('animation.create',d,{pageId:d.pages[0].id,nodeIds:[n.id],descendants:false})
  const clipId=d.animations![0].id
  const interactions=[
    {trigger:'click',actions:[{kind:'swap-with',target:frame.id,transitionStyle:'push-left'}]},
    {trigger:'on-media-hit',mediaHitTimeMs:500,actions:[{kind:'play-animation',clipId}]},
    {trigger:'on-media-end',actions:[{kind:'pause-animation',clipId},{kind:'stop-animation',clipId}]},
    {trigger:'click',actions:[{kind:'overlay',target:frame.id,transitionStyle:'slide-left'}]},
    {trigger:'click',actions:[{kind:'change-to',target:variant.id,transitionStyle:'dissolve'}]},
  ]
  run('prototype.set',d,{prototype:{interactions:{[n.id]:interactions}}})
  expect(d.schemaVersion).toBeGreaterThanOrEqual(38)
  expect(d.prototype!.interactions[n.id]).toEqual(interactions)
  const before=JSON.stringify(d)
  expect(()=>run('prototype.set',d,{prototype:{interactions:{[n.id]:[{trigger:'click',actions:[{kind:'teleport',target:frame.id}]}]}}})).toThrow('Unsupported prototype action')
  expect(JSON.stringify(d)).toBe(before)
  expect(()=>run('prototype.set',d,{prototype:{interactions:{[n.id]:[{trigger:'click',actions:[{kind:'navigate',target:frame.id,mystery:true}]}]}}})).toThrow('Unknown prototype action field')
  expect(()=>run('prototype.set',d,{prototype:{interactions:{[n.id]:[{trigger:'on-media-hit',mediaHitTimeMs:10,actions:[{kind:'back'}]},{trigger:'on-media-end',mediaHitTimeMs:20,actions:[{kind:'back'}]}]}}})).toThrow('mediaHitTimeMs requires on-media-hit trigger')
  expect(()=>run('prototype.set',d,{prototype:{interactions:{[n.id]:[{trigger:'click',actions:[{kind:'play-animation',clipId:'missing'}]}]}}})).toThrow('Missing or invalid prototype animation clipId')
  expect(()=>run('prototype.set',d,{prototype:{interactions:{[n.id]:[{trigger:'click',actions:[{kind:'change-to',target:variant.id,transitionStyle:'slide-left'}]}]}}})).toThrow('Invalid directional transition')
  expect(JSON.stringify(d)).toBe(before)
  const result=run('prototype.interaction.set',d,{nodeId:n.id,index:0,interaction:{trigger:'on-media-hit',mediaHitTimeMs:250,actions:[{kind:'swap-with',target:variant.id}]}})
  expect(result).toEqual({trigger:'on-media-hit',mediaHitTimeMs:250,actions:[{kind:'swap-with',target:variant.id}]})
  expect(d.schemaVersion).toBeGreaterThanOrEqual(38)
 })
 it('editor transactions auto-promote schema 38 for media triggers and schema-38 actions',()=>{
  const doc=blank('Schema promotion');doc.schemaVersion=4
  const a=node('frame',0,0,100,100),b=node('frame',140,0,100,100)
  doc.nodes[a.id]=a;doc.nodes[b.id]=b;doc.pages[0].children=[a.id,b.id]
  const editor=new Editor(doc)
  try{
   const result=editor.change('add media interaction',d=>{
    d.prototype={interactions:{[a.id]:[{trigger:'on-media-end',actions:[{kind:'back'}]}]}}
   })
   expect(result.status).toBe('committed')
   expect(editor.state.doc.schemaVersion).toBeGreaterThanOrEqual(38)
  }finally{editor.dispose()}
 })
 it('edits review message text and annotation metadata while preserving author and timestamps, and deletes one reply',()=>{
  const {d,n}=setup()
  run('review.create',d,{pageId:d.pages[0].id,nodeId:n.id,x:0,y:0,text:'Original'})
  const id=d.reviews![0].id
  run('review.reply',d,{id,text:'Reply'})
  const first={...d.reviews![0].messages[0]}
  const edited=run('review.edit',d,{id,messageId:first.id,text:'Edited'}) as {text:string;author:string;createdAt:number}
  expect(edited).toMatchObject({text:'Edited',author:first.author,createdAt:first.createdAt})
  expect(()=>run('review.edit',d,{id,messageId:first.id,text:'Bad',kind:'comment'})).toThrow(/Message edits only accept text/)
  expect(()=>run('review.edit',d,{id,messageId:'missing',text:'Bad'})).toThrow(/Message not found/)
  expect(()=>run('review.update',d,{id})).toThrow(/requires at least one field/)
  const updated=run('review.update',d,{id,nodeId:null,kind:'annotation',category:'development',properties:['fill','stroke'],pinnedProperties:['fill']}) as {nodeId?:string;kind:string;category:string;properties:string[];pinnedProperties:string[]}
  expect(updated.nodeId).toBeUndefined()
  expect(updated).toMatchObject({kind:'annotation',category:'development',properties:['fill','stroke'],pinnedProperties:['fill']})
  expect(()=>run('review.edit',d,{id,kind:'comment',properties:['fill','fill']})).toThrow(/Duplicate annotation property/)
  expect(()=>run('review.edit',d,{id,category:'unknown'})).toThrow(/Invalid review category/)
  expect(()=>run('review.edit',d,{id,nodeId:'missing'})).toThrow(/Node outside page|Unknown node/)
  const reply=d.reviews![0].messages[1].id
  expect(run('review.deleteMessage',d,{id,messageId:reply})).toEqual({id,messageId:reply})
  expect(d.reviews![0].messages).toHaveLength(1)
  expect(()=>run('review.deleteMessage',d,{id,messageId:d.reviews![0].messages[0].id})).toThrow(/Cannot delete the only message/)
  expect(()=>run('review.deleteMessage',d,{id,messageId:'missing'})).toThrow(/Message not found/)
  expect(()=>run('review.update',d,{id,properties:Array.from({length:129},(_,i)=>'p'+i)})).toThrow(/Invalid annotation properties/)
 })
})
