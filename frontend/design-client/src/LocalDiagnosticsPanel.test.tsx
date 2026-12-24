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
 const {LocalDiagnosticsPanel, diagnosticStatusMessage, diagnosticPersistenceNote}=await import('./LocalDiagnosticsPanel')
 const {translateProfessional}=await import('./professional-dialog-messages')
 expect(diagnosticStatusMessage('host-disabled')).toContain('主机策略未启用本地日志落盘')
 expect(diagnosticStatusMessage('session-only')).toContain('本地存储不可用')
 expect(translateProfessional(diagnosticStatusMessage('host-disabled'),'en')).toContain('Host policy')
 expect(translateProfessional(diagnosticPersistenceNote('host-disabled'),'en')).toContain('Host policy')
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
  const chooseFilter = async (triggerId: string, menuId: string, value: string) => {
    await act(async () => { document.querySelector<HTMLButtonElement>(`[data-testid="${triggerId}"]`)!.click() })
    await act(async () => { document.querySelector<HTMLButtonElement>(`[data-testid="${menuId}"] [data-value="${value}"]`)!.click() })
  }
  await chooseFilter('diagnostics-module-filter', 'diagnostics-module-menu', 'desktop')
  await chooseFilter('diagnostics-code-filter', 'diagnostics-code-menu', 'OPERATION_FAILED')
  expect(document.querySelectorAll('[data-code]')).toHaveLength(1)
  await chooseFilter('diagnostics-level-filter', 'diagnostics-level-menu', 'warning')
  const search = document.querySelector<HTMLInputElement>('input[type="search"]')!
  expect(search.style.minWidth).toBe('240px')
  expect(search.style.flex).toContain('260px')
  act(()=>{ Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(search, 'storage'); search.dispatchEvent(new dom.window.Event('input', { bubbles: true })) })
  expect(document.querySelectorAll('[data-code]')).toHaveLength(0)
  const clear=[...document.querySelectorAll('button')].find(button=>button.textContent==='清空日志')!
  expect(clear).toBeTruthy()
  act(()=>clear.click())
  expect(localDiagnostics.snapshot().records).toHaveLength(0)
  expect(localDiagnostics.snapshot().dropped).toBe(0)
  expect(document.querySelector('[data-code]')).toBeNull()
  expect(document.querySelector('[data-testid="diagnostics-module-filter"]')?.textContent).toContain('全部模块')
  expect(document.querySelector('[data-testid="diagnostics-code-filter"]')?.textContent).toContain('全部错误码')
  expect(document.querySelector('[data-testid="diagnostics-level-filter"]')?.textContent).toContain('全部级别')
  expect(search.value).toBe('')
  act(()=>{ localDiagnostics.record({component:'storage', code:'STORAGE_ERROR', severity:'warning'}) })
  expect(document.querySelector('[data-code="STORAGE_ERROR"]')).not.toBeNull()
  expect(document.body.textContent).toContain('警告')
  expect(document.body.textContent).not.toContain('/private')
 }finally{await act(async()=>root.unmount());dom.window.close();vi.restoreAllMocks();vi.unstubAllGlobals()}
})
