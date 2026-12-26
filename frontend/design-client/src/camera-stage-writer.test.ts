// @vitest-environment jsdom
import { test, expect, vi } from 'vitest'
import { cameraGroupTransform, cameraStageWriter } from './canvas-camera-free'
test('camera samples reuse the stage lookup and drain marker changes before the next paint',()=>{
 const stage = document.createElementNS('http://www.w3.org/2000/svg','svg')
 stage.innerHTML='<g data-canvas-camera-pan="world"/>'
 const query=vi.spyOn(stage,'querySelectorAll')
 const writer=cameraStageWriter()
 const initial={x:0,y:0,zoom:1}
 for(let i=1;i<=120;i++) writer.apply(stage,initial,{...initial,x:i})
 expect(query).toHaveBeenCalledTimes(1)
 const replacement=document.createElementNS(stage.namespaceURI,'g')
 replacement.setAttribute('data-canvas-camera-pan','screen')
 stage.replaceChildren(replacement)
 const next={x:1,y:2,zoom:1.1}
 writer.apply(stage,initial,next)
 expect(replacement.getAttribute('transform')).toBe(cameraGroupTransform('screen',initial,next))
 replacement.setAttribute('data-canvas-camera-pan','world')
 replacement.setAttribute('data-canvas-pan-ox','40')
 writer.apply(stage,initial,next)
 expect(replacement.getAttribute('transform')).toBe(cameraGroupTransform('world',initial,next,40))
 expect(query).toHaveBeenCalledTimes(3)
 writer.dispose()
})
