import { expect, test } from 'vitest'
import { blank, node } from './model'
import { createClip, type NamedEasing } from './animation'
import { decodePngRgba, encodePngFromRgba, encodeAnimatedGif, encodeAnimatedPng, exportPngSequenceZip,
  exportAnimationCss, exportAnimationLottieJson, exportAnimationSvgSmil } from './animation-export'

function pair() {
  const doc=blank(), parent=node('frame',0,0,200,100), child=node('rectangle',90,0,20,20)
  child.name='child'
  parent.name='parent'
  doc.nodes={[parent.id]:parent,[child.id]:child}
  parent.children=[child.id]
  doc.pages[0].children=[parent.id]
  const clip=createClip(doc,doc.pages[0].id,[parent.id])
  return {doc,clip,parent:clip.tracks[0],child:clip.tracks[1]}
}

test('reject corrupt PNG structure on decode and sequence export, loop counts and frame rate',()=>{
  const rgba=Uint8Array.of(10,20,30,255)
  const png=encodePngFromRgba(rgba,1,1)
  const checksum=png.slice()
  checksum[30]^=1
  const shortHeader=png.slice()
  shortHeader[11]=12
  for (const broken of [png.slice(0,8),png.slice(0,-12),checksum,shortHeader]) {
    expect(()=>decodePngRgba(broken)).toThrow()
    expect(()=>exportPngSequenceZip({name:'frames',frames:[broken],fps:30})).toThrow()
  }
  expect(()=>exportPngSequenceZip({name:'frames',frames:[png],fps:NaN})).toThrow()
  const args={frames:[{rgba,delayMs:40}],width:1,height:1}
  expect(()=>encodeAnimatedPng({...args,plays:NaN})).toThrow()
  expect(()=>encodeAnimatedGif({...args,repeat:NaN})).toThrow()
  expect(decodePngRgba(png).rgba).toEqual(rgba)
})

test('named easing lookup rejects inherited keys and CSS refuses out-of-range offsets',()=>{
  const {doc,clip,parent}=pair()
  parent.keyframes[0].easing={kind:'named',name:'constructor' as NamedEasing}
  expect(()=>exportAnimationCss(doc,clip)).toThrow(/easing/)
  parent.keyframes[0].easing={kind:'linear'}
  parent.keyframes[1].timeMs=1100
  expect(()=>exportAnimationCss(doc,clip)).toThrow(/outside/)
})

test('parent rotation and opacity reach child layers in both flattened formats',()=>{
  const {doc,clip,parent}=pair()
  parent.keyframes[1].value.transform=[-1,0,0,-1,0,0]
  parent.keyframes[1].value.opacity=0
  const {svg}=exportAnimationSvgSmil(doc,clip)
  expect(svg.match(/attributeName="opacity"/g)?.length).toBeGreaterThanOrEqual(2)
  expect(svg).toMatch(/type="translate"[^>]+keyTimes="0;0\./)
  const {lottie}=exportAnimationLottieJson(doc,clip,{fps:30})
  expect(lottie.layers.find(layer=>layer.nm==='child')?.ks.o.a).toBe(1)
})

test('mixed curve and hold segments retain sampled motion before the hold',()=>{
  const {doc,clip,parent}=pair()
  parent.keyframes[1].value.opacity=.25
  parent.keyframes.splice(1,0,{timeMs:500,value:{...parent.keyframes[0].value,opacity:.5},easing:{kind:'hold'}})
  const result=exportAnimationSvgSmil(doc,clip)
  expect(result.svg).not.toContain('calcMode="discrete"')
  expect(result.warnings.some(w=>w.includes('Mixed hold'))).toBe(true)
})
