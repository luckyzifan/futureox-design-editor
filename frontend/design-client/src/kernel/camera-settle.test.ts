import { expect, test } from 'vitest'
import { CameraReprojection } from './camera-reprojection'
import type { ResidentAcknowledgement } from './resident-presentation'

test('an exact replacement clears quiet time without discarding the basis mid-gesture',()=>{
 const view = {x:1,y:-2,zoom:2}
 const target = {view,width:100,height:100,dpr:2}
 const frame = {...target,preview:false,ids:[]} as unknown as ResidentAcknowledgement
 const projection = Object.assign(Object.create(CameraReprojection.prototype) as CameraReprojection,{zooming:true})
 expect(projection.settleExact(frame,{...target,zoomInputActive:true})).toBe(false)
 expect(projection.settleExact(frame,{...target,panGestureActive:true})).toBe(false)
 expect(projection.settleExact({...frame,preview:true},target)).toBe(false)
 expect(projection.settleExact({...frame,dpr:1},target)).toBe(false)
 expect(projection.settleExact({...frame,view:{...view,x:0}},target)).toBe(false)
 expect(projection.zooming).toBe(true)
 expect(projection.settleExact(frame,target)).toBe(true)
 expect(projection.zooming).toBe(false)
})
