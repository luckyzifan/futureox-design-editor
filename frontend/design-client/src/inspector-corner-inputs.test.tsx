// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { beforeEach, afterEach, test, expect, vi } from 'vitest'
import { installTestGlobals } from './test-dom'
import { blank, node, type DesignNode } from './model'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { MAX_SKETCH_RADIUS as maxRadius } from './canvas-material-handles'
import { CornerRadiusFields } from './corner-radius-fields'
import { VectorCornerFields } from './VectorCornerFields'
import { editVectorCornerRadii } from './vector-point-corners'

let host: HTMLDivElement, root: Root
beforeEach(() => {
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  interfacePreference.set({ locale:'zh-CN',uiMode:'figma' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  interfacePreference.reset()
  vi.unstubAllGlobals()
})
function inputValue(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,value)
    input.dispatchEvent(new Event('input',{bubbles:true}))
  })
  act(() => { input.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,cancelable:true,key:'Enter'})) })
}

test('#7801 independent radii follow visual quadrants and disable together with automatic corner detachment', () => {
  const doc = blank(), rect = node('rectangle')
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const editor = new Editor(doc)
  try {
    act(() => root.render(<CornerRadiusFields editor={editor} nodeId={rect.id} radii={[1,2,3,4]}
      tr={v=>v} unitScale={1} update={vi.fn()} autoCorners/>))
    const fields = [...host.querySelectorAll<HTMLInputElement>('.field-grid input')]
    expect(fields.map(input => input.value)).toEqual(['1','2','4','3'])
    act(() => editor.setMutationRestriction('locked'))
    expect(fields.every(input => input.disabled)).toBe(true)
    expect(host.querySelector<HTMLButtonElement>('.corner-independence')!.disabled).toBe(true)
    expect(host.querySelector<HTMLButtonElement>('.figma-auto-corners-note button')!.disabled).toBe(true)
  } finally { editor.dispose() }
})
test('#7928 mixed corner scrubbing clamps each radius in document units', () => {
  const rect = node('rectangle')
  rect.radii = [maxRadius - 40, maxRadius - 5, maxRadius - 1, maxRadius]
  act(() => root.render(<CornerRadiusFields nodeId={rect.id} radii={rect.radii} leadingField={<span/>}
    tr={v=>v} unitScale={2} update={mutate => mutate(rect)}/>))
  const scrub = host.querySelector<HTMLElement>('.mixed-field .number-scrub')!
  scrub.setPointerCapture = () => {}
  scrub.hasPointerCapture = () => false
  scrub.releasePointerCapture = () => {}
  function fire(type: string, clientX: number) {
    const event = new MouseEvent(type, {bubbles:true,button:0,clientX})
    Object.defineProperties(event,{pointerId:{value:1},isPrimary:{value:true}})
    act(() => { scrub.dispatchEvent(event) })
  }
  fire('pointerdown', 30)
  fire('pointermove', 80)
  fire('pointerup', 80)
  expect(rect.radii).toEqual([maxRadius - 15, maxRadius, maxRadius, maxRadius])
})

function vector(count: number) {
  const v = node('vector',0,0,100,100)
  const vertices = Array.from({length:count},(_,i) => ({
    id:'v'+i,x:50+50*Math.cos(2*Math.PI*i/count),y:50+50*Math.sin(2*Math.PI*i/count),
  }))
  const edges = vertices.map(({id},i) => ({id:'e'+i,from:id,to:vertices[(i+1)%count].id}))
  const radii = vertices.map(()=>4)
  v.vectorGeometry = editVectorCornerRadii({fill:[],fillRule:'nonzero',
    cornerSource:{ network:{vertices,edges,fillRule:'nonzero'}, radii, smoothing:0.2, scale:[1,1] }}, radii)
  v.bindings = { cornerRadius:'r', 'radii.0':'v', opacity:'opacity' }
  return v
}
test.each([3,4,5,6])('#7869 %i vertex outline supports per-point and uniform smoothing with native geometry', count => {
  const v = vector(count)
  const render = () => act(() => root.render(<VectorCornerFields geometry={v.vectorGeometry!} styleScale={2}
    update={(apply: (node: DesignNode)=>void) => apply(v)}/>))
  render()
  const source = () => v.vectorGeometry!.cornerSource!
  const fields = () => [...host.querySelectorAll<HTMLInputElement>('details input')]
  expect(fields().length).toBe(2*count)
  inputValue(fields()[1],'70')
  expect(source().smoothings).toEqual([0.7,...Array(count-1).fill(0.2)])
  expect(source().radii).toEqual(Array(count).fill(4))
  render()
  inputValue(fields()[0],'16')
  expect(source().radii).toEqual([8,...Array(count-1).fill(4)])
  expect(source().smoothings?.[0]).toBeCloseTo(0.7)
  expect(v.bindings).toEqual({opacity:'opacity'})
  render()
  inputValue(host.querySelector<HTMLInputElement>('input[aria-label="圆角平滑 %"]')!, '40')
  expect(source().smoothing).toBeCloseTo(0.4)
  expect(source().smoothings).toBeUndefined()
})
test('#7869 invalid scale never reaches a geometry edit', () => {
  const v = vector(3), update = vi.fn()
  act(() => root.render(<VectorCornerFields geometry={v.vectorGeometry!} styleScale={0} update={update}/>))
  expect(host.querySelector('input:enabled')).toBeNull()
  expect(update).not.toHaveBeenCalled()
})
