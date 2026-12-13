import { afterEach, describe, it, expect, vi } from 'vitest'
import { decodeNativeRenderPixels, nativeRenderFailure } from './native-render-session'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
describe('native render pixel protocol', () => {
 it('preserves every byte for legacy and explicit raw pixels', () => {
  const raw = Uint8Array.from({length:256},(_,i)=>i)
  const legacy = btoa(String.fromCharCode(...raw))
  expect(decodeNativeRenderPixels({width:8,height:8,rgba:legacy})).toEqual(raw)
  expect(decodeNativeRenderPixels({width:8,height:8,rgba:raw,encoding:'rgba8'})).toBe(raw)
 })
 it('keeps the bridge admission code on wrapped failures', () => {
  const stale = nativeRenderFailure('原生帧渲染失败:', { error: 'Native render request superseded', code: 'SUPERSEDED' })
  const full = nativeRenderFailure('原生帧渲染失败:', { error: 'Native render queue full', code: 'QUEUE_FULL' })
  expect(stale.message).toBe('原生帧渲染失败:Native render request superseded')
  expect(stale).toMatchObject({ code: 'SUPERSEDED' })
  expect(full).toMatchObject({ code: 'QUEUE_FULL' })
  expect(nativeRenderFailure('x:', { error: 'plain' })).not.toHaveProperty('code')
 })
 it('fails closed on unknown encoding or inconsistent dimensions', () => {
  const raw = new Uint8Array(4)
  for (const frame of [
   {width:1,height:1,rgba:raw,encoding:'future'},
   {width:1,height:1,rgba:raw},
   {width:1,height:1,rgba:'AAAAAA==',encoding:'rgba8'},
   {width:2,height:1,rgba:raw,encoding:'rgba8'},
   {width:0,height:1,rgba:raw,encoding:'rgba8'},
   {width:1.5,height:1,rgba:raw,encoding:'rgba8'},
   ]) expect(()=>decodeNativeRenderPixels(frame as never)).toThrow()
  })
  it('never auto-runs native render probe or logs at module import (Rule 4 / #2664)', async () => {
   const load = vi.fn(async () => ({ ok: true as const }))
   const frame = vi.fn(async () => ({ ok: true as const, width: 1, height: 1, rgba: new Uint8Array(4), encoding: 'rgba8' as const, stats: {} }))
   const stats = vi.fn(async () => ({ ok: true as const, stats: {} }))
   const stubWindow: Record<string, unknown> = {
    coreDesktop: { version: 1, nativeRender: { load, frame, stats } },
   }
   vi.stubGlobal('window', stubWindow)
   const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {})
   const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
   vi.resetModules()
   await import('../desktop')
   const mod = await import('./native-render-session')
   await new Promise(resolve => setTimeout(resolve, 10))
   expect(load).not.toHaveBeenCalled()
   expect(frame).not.toHaveBeenCalled()
   expect(infoSpy).not.toHaveBeenCalled()
   expect(warnSpy).not.toHaveBeenCalled()
   expect(stubWindow.__nativeRenderProbe).toBeUndefined()
   mod.installNativeRenderProbe()
   expect(typeof stubWindow.__nativeRenderProbe).toBe('function')
   expect(load).not.toHaveBeenCalled()
  })
 })
