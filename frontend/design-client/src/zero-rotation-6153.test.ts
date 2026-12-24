import { expect, test } from 'vitest'
import { apply, boxPoints, pointInContours, rotate, multiply, translate } from './geometry'
import { selectionHandles } from './selection-handles'
import type { Matrix, Point } from './model'
const area=(points:Point[])=>Math.abs(points.reduce((r,p,i)=>{const q=points[(i+1)%points.length];return r+p.x*q.y-q.x*p.y},0))/2
const shapes=[{width:100,height:0},{width:0,height:100},{width:0,height:0}]
const transforms=[rotate(0),rotate(37),multiply(translate(40,25),multiply(rotate(-20),[-2,0,0,3,0,0] as Matrix))]
for(const [i,shape] of shapes.entries()) for(const [j,transform] of transforms.entries()) for(const zoom of [.25,1,4]) {
 test(`#6153 degenerate shape ${i}, transformed basis ${j}, zoom ${zoom} retains four rotation anchors`,()=>{
  const corners=boxPoints({x:0,y:0,...shape}).map(p=>apply(transform,p))
  const handles=selectionHandles(corners,zoom)
  expect(handles).toHaveLength(4)
  for(const h of handles){
   expect(area(h.resizePoints)*zoom*zoom).toBeCloseTo(64,6)
   expect(area(h.rotatePoints)*zoom*zoom).toBeGreaterThan(0)
   expect(pointInContours(h.rotateAnchor,[h.rotatePoints],'nonzero')).toBe(true)
   for(const other of handles) if(other.index!==h.index) expect(pointInContours(h.rotateAnchor,[other.rotatePoints],'nonzero')).toBe(false)
   expect(Math.hypot(h.rotateAnchor.x-h.point.x,h.rotateAnchor.y-h.point.y)*zoom).toBeCloseTo(Math.hypot(20,20),6)
  }
  const anchors=handles.map(h=>h.rotateAnchor)
  for(let a=0;a<anchors.length;a++) for(let b=a+1;b<anchors.length;b++)
   expect(Math.hypot(anchors[a].x-anchors[b].x,anchors[a].y-anchors[b].y)*zoom).toBeGreaterThan(1e-6)
 })
}
