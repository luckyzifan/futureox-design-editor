// @vitest-environment node
import { expect,test,vi } from 'vitest'
import { installTestGlobals } from './test-dom'
test.each(['BUSY','PERMISSION_DENIED'] as const)('#6135 desktop adapter preserves structured BUSY and host-disabled state (%s)',async code=>{
  vi.resetModules()
  let writes=0, persisted: string|undefined
  installTestGlobals({coreDesktop:{diagnostics:{
    read:async()=>({ok:true,data:null}),
    write:async(value:string)=>{
      writes++
      if(writes===1)return {ok:false,error:{code}}
      persisted=value
      return {ok:true}
    },
  }}})
  try{
    const {localDiagnostics:store}=await import('./local-diagnostics')
    await store.ready
    const id=store.record({component:'workspace',code:'STORAGE_ERROR'})
    await store.flush()
    expect(store.snapshot().status).toBe(code==='BUSY'?'pending':'host-disabled')
    await store.flush()
    expect(writes).toBe(code==='BUSY'?2:1)
    if(code==='BUSY'){
      expect(store.snapshot().status).toBe('saved')
      expect(JSON.parse(persisted!).records.map((row:{requestId:string})=>row.requestId)).toEqual([id])
    }else expect(persisted).toBeUndefined()
  }finally{vi.unstubAllGlobals()}
})
