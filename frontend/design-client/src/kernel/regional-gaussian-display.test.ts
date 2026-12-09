import { expect, test } from 'vitest'
import { regionalGaussianDisplay, regionalGaussianAllocationFailure, scaleSpaceBlurDisplay, blurBudgetRetryFailure } from './regional-gaussian-display'
const request={backend:'webgpu',channel:'canvas',profile:'figmaSubpixel',colorSpace:'srgb',displayOnly:true}
test('ordinary tiles and display preview crops share the same full-density allocation retry',()=>{
  expect(regionalGaussianDisplay(request,{})).toBe(true)
  for(const change of [{channel:'interaction'},{backend:'webgl2'},{profile:'figmaSoftware'},{colorSpace:'display-p3'},
    {displayOnly:false},{regional:true},{hdr:true},{pixelPreview:1},{animation:{}},{exportRegion:{}}])
    expect(regionalGaussianDisplay({...request,...change},{})).toBe(false)
  for(const name of ['auto','prefix','regions'])expect(regionalGaussianDisplay(request,{[name]:'0'})).toBe(false)
})
test('cancellation, device loss and unrelated failures cannot enter the allocation retry',()=>{
  expect(regionalGaussianAllocationFailure(Error('GPU surface budget exceeded'))).toBe(true)
  for(const error of ['PREVIEW_CANCELLED','device lost','GPU surface budget exceeded; device lost','Invalid GPU viewport','unknown GPU surface budget exceeded'])
    expect(regionalGaussianAllocationFailure(Error(error))).toBe(false)
})
test('scaleSpaceBlurDisplay admits both Figma subpixel and Sketch analytic display tiles while blocking export and HDR',()=>{
  expect(scaleSpaceBlurDisplay(request,{})).toBe(true)
  expect(scaleSpaceBlurDisplay({...request,profile:'analytic',colorSpace:undefined},{})).toBe(true)
  for(const change of [{channel:'interaction'},{backend:'webgl2'},{profile:'figmaSoftware'},{profile:'figma'},{colorSpace:'display-p3'},
    {displayOnly:false},{regional:true},{hdr:true},{pixelPreview:1},{animation:{}},{exportRegion:{}}])
    expect(scaleSpaceBlurDisplay({...request,...change},{})).toBe(false)
  for(const msg of [
    'GPU surface budget exceeded',
    'Gaussian sigma must be in [0,512]',
    'Gaussian sigma must be in [0,1024]',
    'Zoom source filter halo exceeds 2048 device pixels',
    'Combined zoom source dependency halo exceeds 2048 device pixels',
  ]) expect(blurBudgetRetryFailure(Error(msg))).toBe(true)
  for(const bad of ['PREVIEW_CANCELLED','device lost','GPU surface budget exceeded; device lost','Invalid GPU viewport'])
    expect(blurBudgetRetryFailure(Error(bad))).toBe(false)
})
