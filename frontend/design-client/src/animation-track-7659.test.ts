import { expect, test } from 'vitest'
import { blank, node } from './model'
import { emptySystem } from './design-system'
import { assertUnlockedAnimationEdits, createClip, movePropertyKeyframeTime, moveTrackKeyframeTime,
  pruneAnimations, recordKeyframe, recordPropertyKeyframe, removeTrackKeyframeAt, sampleTrackPose,
  scaleClipDuration, timelineTimeAt } from './animation'

const linear = { kind:'linear' } as const
function fixture() {
  const doc=blank()
  doc.schemaVersion=42
  const item=node('rectangle',0,0,10,10)
  doc.nodes[item.id]=item
  doc.pages[0].children=[item.id]
  const clip=createClip(doc,doc.pages[0].id,[item.id])
  doc.animations=[clip]
  return {doc,clip,item,track:clip.tracks[0]}
}

test('locked duration and clip deletion reject without mutating key times',()=>{
  const {doc,clip,item}=fixture()
  item.locked=true
  expect(()=>scaleClipDuration(clip,400,doc)).toThrow(/锁定/)
  expect(clip.durationMs).toBe(1000)
  expect(()=>assertUnlockedAnimationEdits(doc,{...doc,animations:[]})).toThrow(/锁定/)
  for(const patch of [{repeat:'loop' as const},{durationMs:1100},{delayMs:5}])
    expect(()=>assertUnlockedAnimationEdits(doc,{...doc,animations:[{...clip,...patch}]})).toThrow(/锁定/)
})

test('trim and track endpoints stay inside the rescaled time window',()=>{
  const {doc,clip,item,track}=fixture()
  clip.motion={pathTrims:[{nodeId:item.id,start:[{value:0,easing:linear,timeMs:250}],end:[{value:1,easing:linear,timeMs:1000}]}]}
  scaleClipDuration(clip,400,doc)
  expect(track.keyframes.map(k=>k.timeMs)).toEqual([0,400])
  expect(clip.motion.pathTrims?.[0].start?.[0].timeMs).toBe(100)
  expect(clip.motion.pathTrims?.[0].end?.[0].timeMs).toBe(400)
  clip.durationMs=0
  const previous=structuredClone(clip)
  scaleClipDuration(clip,200)
  expect(clip).toEqual(previous)
  expect(timelineTimeAt(100,100,1006)).toBe(1006)
})

test('out-of-range moves and foreign pages never create partial keys',()=>{
  const {doc,clip,item,track}=fixture()
  recordPropertyKeyframe(doc,clip,[item.id],'opacity',250,linear)
  const old=structuredClone(clip)
  for(const t of [NaN,Infinity,-1,1001]) {
    expect(movePropertyKeyframeTime(track,'opacity',0,t,1000)).toBe(false)
    expect(moveTrackKeyframeTime(track,0,t,1000)).toBe(false)
  }
  const other=node('rectangle',0,0,30,20)
  doc.nodes[other.id]=other
  doc.pages.push({...doc.pages[0],id:'second',children:[other.id]})
  expect(()=>recordKeyframe(doc,clip,[other.id,item.id],10,linear)).toThrow()
  expect(()=>recordPropertyKeyframe(doc,clip,[other.id],'opacity',10,linear)).toThrow()
  doc.designSystem=emptySystem()
  doc.designSystem.sketchContainers={figDocument:{source:'figma',internalPages:['second']}}
  expect(()=>createClip(doc,'second',[other.id])).toThrow()
  expect(clip).toEqual(old)
})

test('dropping a final key retires the attached row, and pruning removes imported empty rows',()=>{
  const {doc,clip,track}=fixture()
  expect(removeTrackKeyframeAt(track,0,1000,doc)).toBe(true)
  expect(removeTrackKeyframeAt(track,0,1000,doc)).toBe(true)
  expect(clip.tracks).toEqual([])
  expect(()=>sampleTrackPose(track,0)).not.toThrow()
  clip.tracks.push({...track,keyframes:[]})
  pruneAnimations(doc)
  expect(doc.animations).toEqual([])
})
