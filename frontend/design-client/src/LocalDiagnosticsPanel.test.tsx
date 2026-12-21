// Real React DOM in jsdom; download/storage APIs are boundary doubles. No GUI/GPU/socket claim.
// @ts-expect-error jsdom is test-only.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import {createRoot} from 'react-dom/client'
import {expect, test, vi} from 'vitest'

test('shared local error panel shows safe rows and exports only on user click', async()=>{
 const dom=new JSDOM('<html><body><div id="root"></div></body></html>',{url:'https://diagnostics.invalid/'})
 for(const name of ['window','document','localStorage','HTMLElement'])vi.stubGlobal(name,name==='window'?dom.window:dom.window[name])
 vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
 const create=vi.fn((_blob:Blob)=> 'blob:local-diagnostic'), revoke=vi.fn(), click=vi.spyOn(dom.window.HTMLAnchorElement.prototype,'click').mockImplementation(()=>{})
 class TestURL extends URL { static createObjectURL = create; static revokeObjectURL = revoke }
 vi.stubGlobal('URL',TestURL)
 const {localDiagnostics, recordLocalError}=await import('./local-diagnostics')
 const {LocalDiagnosticsPanel}=await import('./LocalDiagnosticsPanel')
 const root=createRoot(document.getElementById('root')!)
 try{
  await localDiagnostics.ready
  recordLocalError('storage',{name:'QuotaExceededError', message:'/private/document token=secret'})
  recordLocalError('desktop',new Error('boom'))
  await localDiagnostics.flush()
  await act(async()=>root.render(<LocalDiagnosticsPanel />))
  const shown=document.body.textContent || ''
  expect(shown).toContain('存储空间不足');expect(shown).toContain('本地存储');expect(shown).toContain('错误')
  expect(shown).toContain('操作失败');expect(shown).toContain('桌面端')
  expect(shown).not.toContain('QUOTA_EXCEEDED');expect(shown).not.toContain('OPERATION_FAILED')
  expect(shown).not.toMatch(/\b(?:AM|PM)\b/)
  expect(document.querySelector('[data-code="QUOTA_EXCEEDED"]')).not.toBeNull()
  expect(document.querySelector('[data-code="OPERATION_FAILED"]')).not.toBeNull()
  expect(shown).toContain('日志已保存到本地')
  expect(document.body.textContent).not.toContain('/private/document');expect(create).not.toHaveBeenCalled()
  act(()=>document.querySelector('button')!.click());expect(click).toHaveBeenCalledOnce();expect(create).toHaveBeenCalledOnce()
  const blob=create.mock.calls[0][0] as Blob
  const exported=JSON.parse(await blob.text());expect(exported.records[0].component).toBe('storage');expect(exported.records[0].code).toBe('QUOTA_EXCEEDED');expect(JSON.stringify(exported)).not.toContain('secret')
  // Pure-local desktop copy and explicit clear action.
  for(const forbidden of ['Web','浏览器','网站数据','Web 标签页']) expect(shown).not.toContain(forbidden)
  const clear=[...document.querySelectorAll('button')].find(button=>button.textContent==='清空日志')!
  expect(clear).toBeTruthy()
  act(()=>clear.click())
  expect(localDiagnostics.snapshot().records).toHaveLength(0)
  expect(localDiagnostics.snapshot().dropped).toBe(0)
  expect(document.querySelector('[data-code]')).toBeNull()
 }finally{await act(async()=>root.unmount());dom.window.close();vi.restoreAllMocks();vi.unstubAllGlobals()}
})
