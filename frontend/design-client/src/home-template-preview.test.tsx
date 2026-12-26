// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, test } from 'vitest'
import { saveCustomTemplate } from './figma-templates'
import { toNetwork } from './geometry'
import { buildTemplatePreview, TemplatePreview } from './home-template-preview'
import { blank, node, type DesignNode } from './model'

afterEach(() => localStorage.clear())

function preview(frame: DesignNode, ...items: DesignNode[]) {
  const doc = blank()
  doc.pages[0].children = [frame.id]
  for (const item of [frame,...items]) doc.nodes[item.id] = item
  const { id } = saveCustomTemplate(doc, 'Local preview')
  const host = document.createElement('div')
  host.innerHTML = renderToStaticMarkup(<TemplatePreview id={id} locale="en"/>)
  return { host, data: buildTemplatePreview(id) }
}

test('template SVG keeps independent shapes, multiline text and per-paint opacity', () => {
  const frame = node('frame',0,0,200,120)
  const circle = node('ellipse',5,5,20,20)
  circle.opacity = .5
  circle.fills[0].opacity = .4
  const vector = node('vector',100,0,20,20)
  vector.network = toNetwork(node('polygon',0,0,20,20))
  const line = node('line',10,40,100,1)
  line.strokes[0].paint.opacity = .25
  const label = node('text',10,48,150,70)
  label.text = 'First Line\nSecond Line'
  const children = [circle,node('star',30,0,20,20),node('polygon',60,0,20,20),vector,line,label]
  frame.children = children.map(child=>child.id)
  const {host} = preview(frame,...children)
  expect(host.querySelector('ellipse')?.getAttribute('opacity')).toBe('0.5')
  expect(host.querySelector('ellipse')?.getAttribute('fill-opacity')).toBe('0.4')
  expect(host.querySelectorAll('polygon')).toHaveLength(2)
  expect(host.querySelector('path')?.getAttribute('d')).toContain('M')
  expect(host.querySelector('line')?.getAttribute('stroke-opacity')).toBe('0.25')
  expect(Array.from(host.querySelectorAll('tspan'),t=>t.textContent)).toEqual(['First Line','Second Line'])
})

test('clipping limits the viewBox, group opacity and composed transforms survive nesting', () => {
  const frame = node('frame',0,0,200,120)
  const group = node('group',0,0,100,100)
  group.transform = [0,1,-1,0,80,20]
  group.opacity = .6
  const circle = node('ellipse',10,20,20,20)
  circle.transform = [-2,0,0,1,50,20]
  const bar = node('rectangle',180,10,300,20)
  const outside = node('rectangle',300,20,200,40)
  frame.children = [group.id,bar.id,outside.id]
  group.children = [circle.id]
  const {host,data} = preview(frame,group,circle,bar,outside)
  expect(data.width).toBe(208)
  expect(data.height).toBe(128)
  expect(data.shapes).toHaveLength(3)
  expect(host.querySelector('clipPath')).toBeTruthy()
  expect(host.querySelector('[clip-path]')).toBeTruthy()
  expect(host.querySelector('ellipse')?.closest('g[opacity="0.6"]')).toBeTruthy()
  expect(host.querySelector('ellipse')?.getAttribute('transform')).toBe('matrix(0 -2 -1 0 64 74)')
  frame.clip = false
  expect(preview(frame,group,circle,bar,outside).data.width).toBeGreaterThan(500)
})

test('a rotated root has a transformed viewBox and a missing template is safe', () => {
  const frame = node('frame',0,0,200,120)
  frame.transform = [0,1,-1,0,5,10]
  expect(preview(frame).data).toMatchObject({width:128,height:208})
  expect(buildTemplatePreview('custom-missing').shapes).toEqual([])
})
