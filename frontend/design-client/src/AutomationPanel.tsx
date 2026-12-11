import { useEffect, useMemo, useRef, useState } from 'react'
import { zipSync, strToU8 } from 'fflate'
import type { Editor } from './engine'
import type { DesktopBridge } from './desktop'
import { documentCapacity } from './document-capacity'
import { useInterfacePreferences } from './interface-preference'
import { automationScopeLabel, automationText } from './automation-interface-messages'
import { createEditorDesignAutomation } from './automation'
import { captureDesignPreview, exportDesignCode, exportNativeDocument, exportDesignSvg } from './automation/export'
import type { AutomationBridgeStatus, AutomationConfig, AutomationAuditRecord } from './automation/bridge'

function download(name: string, bytes: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([bytes], { type }))
  const link = document.createElement('a'); link.href = url; link.download = name; link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
export function codeExportZip(result: ReturnType<typeof exportDesignCode>): Uint8Array {
  const files: Record<string, Uint8Array> = {
    'index.html': strToU8(result.html), 'styles.css': strToU8(result.css),
    'design-manifest.json': strToU8(JSON.stringify({ ...result, html: undefined, css: undefined, assets: result.assets.map(a => ({ ...a, dataUrl: undefined })) }, null, 2)),
  }
  for (const asset of result.assets) {
    if (!asset.emitted || !asset.dataUrl) continue
    if (!/^assets\/[a-zA-Z0-9._-]+$/.test(asset.path)) throw new Error('Invalid asset output path')
    const base64 = asset.dataUrl.split(',')[1]
    if (!base64) throw new Error('Invalid embedded asset')
    files[asset.path] = Uint8Array.from(atob(base64), c => c.charCodeAt(0))
  }
  return zipSync(files)
}
export function sandboxedCodePreview(result: ReturnType<typeof exportDesignCode>): string {
  let css=result.css
  for(const asset of result.assets)if(asset.emitted&&asset.dataUrl&&/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(asset.dataUrl))css=css.split(asset.path).join(asset.dataUrl)
  // Inline only our generated stylesheet; CSS '<' must never close the HTML style element.
  css=css.replace(/</g,'\\3c ')
  const policy=`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; form-action 'none'; base-uri 'none'">`
  return result.html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/gi,'').replace('<link rel="stylesheet" href="styles.css">',()=>`<style>${css}</style>`).replace('<head>',()=>`<head>${policy}`)
}
// Compatibility entry: callers keep the same public button component while
// App imports its lightweight launcher without loading this optional dialog.
export { AutomationPanel } from './AutomationPanelLauncher'
export function AutomationDialog({editor,desktop,onClose,onHistory}:{editor:Editor;desktop:DesktopBridge|null|undefined;onClose:()=>void;onHistory?:()=>void}) {
  const { locale } = useInterfacePreferences()
  const text = automationText[locale]
  const sep = locale === 'en' ? ': ' : ''
  const scopeLabel = (scope?: 'read' | 'write') => automationScopeLabel(text, scope)
  const api=useMemo(()=>createEditorDesignAutomation(editor),[editor])
  const [status,setStatus]=useState<AutomationBridgeStatus|null>(null)
  const [workspaceScope,setWorkspaceScope]=useState<'none'|'read'|'write'>('none'),[settingsScope,setSettingsScope]=useState<'none'|'read'|'write'>('none')
  const selectedScopes=()=>({...workspaceScope==='none'?{}:{workspaceScope},...settingsScope==='none'?{}:{settingsScope}})
  const [auditSource,setAuditSource]=useState<'all'|'user'|'automation'>('all'),[currentDocOnly,setCurrentDocOnly]=useState(true)
  const [auditRows,setAuditRows]=useState<AutomationAuditRecord[]>([]),[nextAudit,setNextAudit]=useState<number|null>(null)
  const [config,setConfig]=useState<AutomationConfig|null>(null)
  const [filter,setFilter]=useState(''),[result,setResult]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('')
  const [preview,setPreview]=useState<string|null>(null),[html,setHtml]=useState<string|null>(null),[htmlSize,setHtmlSize]=useState<{width:number;height:number}|null>(null)
  const [htmlScope,setHtmlScope]=useState<'selection'|'page'>(editor.state.selection.length?'selection':'page')
  const active=useRef<AbortController|null>(null), mounted=useRef(true), dialogRef=useRef<HTMLElement>(null)
  const bridge=desktop?.automation
  const methods=api.methods().filter(m=>m.name.includes(filter)||m.description.toLowerCase().includes(filter.toLowerCase()))
  useEffect(()=>{
    mounted.current=true
    return()=>{mounted.current=false;active.current?.abort();api.dispose()}
  },[api])
  useEffect(()=>{
    if(!busy&&dialogRef.current&&!dialogRef.current.contains(document.activeElement)){
      dialogRef.current.querySelector<HTMLButtonElement>('.dialog-close-btn')?.focus()
    }
  },[busy,status?.enabled])
  useEffect(()=>{
    if(!bridge)return
    let alive=true
    void bridge.status().then(s=>{if(alive)setStatus(s)}).catch(e=>{if(alive)setError(String(e))})
    const unsubscribe=bridge.onStatus(s=>{if(alive)setStatus(s)})
    return()=>{alive=false;unsubscribe()}
  },[bridge])
  useEffect(()=>()=>{if(preview)URL.revokeObjectURL(preview)},[preview])
  async function task(action:(signal:AbortSignal)=>Promise<void>|void){
    if(active.current)return
    const controller=new AbortController();active.current=controller;setBusy(true);setError('')
    try{await action(controller.signal)}catch(e){if(mounted.current)setError(e instanceof Error?e.message:String(e))}
    finally{if(active.current===controller)active.current=null;if(mounted.current)setBusy(false)}
  }
  const execute=(method:string,params:Record<string,unknown>={})=>{
    const response=api.execute({method,params,documentId:editor.state.doc.id,expectedRevision:editor.state.version,session:editor.sessionGeneration})
    if(!response.ok)throw new Error(`${response.error.code}: ${response.error.message}`)
    setResult(JSON.stringify(response.result,null,2).slice(0,30000));return response.result
  }
  const readAudit=async(append=false)=>{
    if(!bridge)return
    const rows=await bridge.auditHistory({limit:50,...(currentDocOnly?{documentId:editor.state.doc.id}:{}),...(auditSource==='all'?{}:{source:auditSource}),...(append&&nextAudit!==null?{beforeId:nextAudit}:{})})
    if(!mounted.current)return
    setAuditRows(previous=>append?[...previous,...rows.entries].slice(-500):rows.entries);setNextAudit(rows.hasMore?rows.nextBeforeId??null:null)
  }
  const publishProduct=async(kind:'fd'|'html-zip',filename:string,bytes:Uint8Array)=>{
    if(desktop){
      const channel=desktop.exportProductFile
      if(!channel)throw new Error(kind==='fd'?text.fdChannelUnavailable:text.zipChannelUnavailable)
      const result=await channel({kind,filename,bytes})
      if(result.status==='cancelled')return
      if(result.status!=='ok')throw new Error(result.message)
      return
    }
    download(filename,bytes as BlobPart,kind==='fd'?'application/octet-stream':'application/zip')
  }
  const saveNative=()=>{const data=exportNativeDocument(editor.state.doc);download('design.json',data.content,'application/json')}
  const exportHtml=async(view=false)=>{
    const scopeSelection=htmlScope==='selection'
    if(view)setHtml(null)
    const data=exportDesignCode(editor.state.doc,{pageId:editor.state.page,nodeIds:scopeSelection?editor.state.selection:undefined,maxNodes:500,localOrigin:scopeSelection})
    setResult(JSON.stringify({warnings:data.warnings,bounds:data.bounds,assets:data.assets.map(a=>({...a,dataUrl:undefined}))},null,2))
    if(view){setHtml(sandboxedCodePreview(data));setHtmlSize({width:Math.max(1,data.bounds.width),height:Math.max(1,data.bounds.height)})}
    else await publishProduct('html-zip','design-html.zip',codeExportZip(data))
  }
  return <div className="modal-backdrop" onPointerDown={e=>{if(e.target===e.currentTarget&&!busy)onClose()}}>
    <section ref={dialogRef} tabIndex={-1} className="remote-modal dialog-structured automation-dialog" role="dialog" aria-modal="true" aria-label={text.title} onKeyDown={e=>{
      if(e.key==='Escape'){e.preventDefault();e.stopPropagation();onClose()}
      if(e.key==='Tab'){const items=[...e.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),summary,iframe')];const first=items[0],last=items.at(-1);if(e.shiftKey&&document.activeElement===first){e.preventDefault();last?.focus()}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first?.focus()}}
    }}>
      <header className="dialog-header">
        <div className="dialog-header-title">
          <h2>{text.title}</h2>
          {bridge && <span className={`dialog-badge ${status?.enabled ? 'is-active' : ''}`}>
            <span className="dialog-badge-dot" aria-hidden="true" />
            {status?.enabled ? (status.scope === 'write' ? text.documentReadWrite : text.documentReadOnly) : text.disabled}
          </span>}
        </div>
        <button autoFocus type="button" className="dialog-close-btn" aria-label={text.closeLabel} onClick={onClose}>{text.close}</button>
      </header>

      <div className="dialog-body">
        {error && <p role="alert">{error}</p>}
        {status?.auditError && <p role="alert">{text.auditUnavailable}{status.auditError}</p>}

        <fieldset className="dialog-card" disabled={busy}>
          <legend>{text.connection}</legend>
          {bridge ? <>
            <p className="dialog-status-note" role="status">
              {status?.enabled
                ? `${text.enabled} · ${status.scope === 'write' ? text.documentReadWrite : text.documentReadOnly} · ${status.connectedClients} ${text.connections}`
                : text.disabled}
              {text.revokeNote}
            </p>
            {status?.enabled && <p className="dialog-status-note">{text.grants}{text.workspace}{sep}{scopeLabel(status.grants?.workspace)} · {text.settings}{sep}{scopeLabel(status.grants?.settings)}</p>}
            <div className="dialog-grid-2">
              <label className="dialog-field">
                <span>{text.workspaceLibrary}</span>
                <select aria-label={text.workspacePermission} value={workspaceScope} onChange={event=>setWorkspaceScope(event.target.value as typeof workspaceScope)}>
                  <option value="none">{text.none}</option>
                  <option value="read">{text.read}</option>
                  <option value="write">{text.write}</option>
                </select>
              </label>
              <label className="dialog-field">
                <span>{text.preferences}</span>
                <select aria-label={text.settingsPermission} value={settingsScope} onChange={event=>setSettingsScope(event.target.value as typeof settingsScope)}>
                  <option value="none">{text.none}</option>
                  <option value="read">{text.read}</option>
                  <option value="write">{text.write}</option>
                </select>
              </label>
            </div>
            <div className="automation-action-grid">
              <button type="button" onClick={()=>void task(async()=>setStatus(await bridge.enable({scope:'read',...selectedScopes()})))}>{text.enableRead}</button>
              <button type="button" className="primary" onClick={()=>void task(async()=>setStatus(await bridge.enable({scope:'write',...selectedScopes()})))}>{text.enableWrite}</button>
              <button type="button" disabled={!status?.enabled} onClick={()=>void task(async()=>setStatus(await bridge.disable()))}>{text.disable}</button>
            </div>
            <div className="automation-copy-bar">
              <button type="button" disabled={!status?.enabled} onClick={()=>void task(async()=>{const r=await bridge.copyConnection();setResult(r.copied?text.copied:text.notCopied)})}>{text.copyConnection}</button>
              {status?.figmaMcp?.url && <button type="button" disabled={!status.enabled} onClick={()=>void task(async()=>{const r=await bridge.copyConnection('figma-http');setResult(r.copied?text.copied:text.notCopied)})}>{text.copyFigmaHttp}</button>}
              <button type="button" disabled={!status?.enabled} onClick={()=>void task(async()=>{const r=await bridge.copyConnection('figma-stdio');setResult(r.copied?text.copied:text.notCopied)})}>{text.copyFigmaStdio}</button>
              <button type="button" disabled={!status?.enabled} onClick={()=>void task(async()=>{const r=await bridge.copyConnection('codex');setResult(r.copied?text.copied:text.notCopied)})}>{text.copyCodex}</button>
              <button type="button" disabled={!status?.enabled} onClick={()=>void task(async()=>{const r=await bridge.copyConnection('stdio');setResult(r.copied?text.copied:text.notCopied)})}>{text.copyStdio}</button>
            </div>
            {status?.figmaMcp?.url && <p className="dialog-status-note">{text.figmaMcpUrl}{status.figmaMcp.url}{text.figmaMcpUrlRest}</p>}
            {status?.figmaMcp?.available === false && <p className="dialog-status-note">{text.figmaMcpUnavailable}{status.figmaMcp.reason}</p>}
          </> : <p className="dialog-status-note">{text.webOnly}</p>}
        </fieldset>

        <fieldset className="dialog-card" disabled={busy}>
          <legend>{text.inspect}</legend>
          <div className="automation-action-grid">
            <button type="button" onClick={()=>void task(()=>{execute('context.get',{pageId:editor.state.page,limit:100})})}>{text.readContext}</button>
            <button type="button" onClick={()=>void task(()=>{execute('design.check',{pageId:editor.state.page})})}>{text.checkPage}</button>
            <button type="button" onClick={()=>void task(()=>{execute('font.list')})}>{text.checkFonts}</button>
            <button type="button" onClick={()=>void task(async signal=>{const doc=editor.state.doc,session=editor.sessionGeneration;const output=await captureDesignPreview(doc,{pageId:editor.state.page,signal});if(signal.aborted||!mounted.current||session!==editor.sessionGeneration||doc!==editor.state.doc)throw new Error(text.stalePreview);setPreview(output.dataUrl)})}>{text.previewPage}</button>
          </div>
          <label className="dialog-field">
            <span>{text.htmlScope}</span>
            <select aria-label={text.htmlScope} value={htmlScope} onChange={e=>{setHtml(null);setHtmlScope(e.target.value as 'selection'|'page')}}>
              <option value="selection" disabled={!editor.state.selection.length}>{text.scopeSelection}</option>
              <option value="page">{text.scopePage}</option>
            </select>
          </label>
          <div className="automation-copy-bar">
            <button type="button" onClick={()=>void task(async()=>{const r=api.execute({method:'document.export',params:{format:'fd'}});if(!r.ok)throw new Error(r.error.message);const out=r.result as {base64:string;encoding?:string;filename?:string;mimeType?:string};if(out.encoding!=='base64')throw new Error(text.fdNotReady);const bytes=Uint8Array.from(atob(out.base64),c=>c.charCodeAt(0));await publishProduct('fd',out.filename??'design.fd',bytes)})}>{text.exportFd}</button>
            <button type="button" onClick={()=>void task(()=>{const r=api.execute({method:'sketch.export',params:{}});if(!r.ok)throw new Error(r.error.message);const out=r.result as {base64:string;filename:string;mimeType:string;warnings:unknown[];lossless:boolean};const bytes=Uint8Array.from(atob(out.base64),c=>c.charCodeAt(0));download(out.filename,bytes,out.mimeType);setResult(JSON.stringify({lossless:out.lossless,warnings:out.warnings},null,2))})}>{text.exportSketch}</button>
            <button type="button" onClick={()=>void task(()=>{const out=exportDesignSvg(editor.state.doc,{pageId:editor.state.page,maxNodes:500});download(out.filename,out.content ?? Uint8Array.from(atob(out.base64!), c => c.charCodeAt(0)),out.mimeType);setResult(JSON.stringify(out.warnings,null,2))})}>{text.exportSvg}</button>
            <button type="button" onClick={()=>void task(()=>exportHtml(false))}>{text.exportHtml}</button>
            <button type="button" onClick={()=>void task(()=>exportHtml(true))}>{text.previewHtml}</button>
            <button type="button" onClick={()=>void task(saveNative)}>{text.exportJson}</button>
          </div>
          <label className="dialog-field">
            <span>{text.importLabel}</span>
            <input type="file" accept=".fd,.sketch,.json,application/json" onChange={e=>{const file=e.currentTarget.files?.[0];e.currentTarget.value='';if(!file)return;const revision=editor.state.version,session=editor.sessionGeneration;void task(async signal=>{const limit=Math.max(24*1024*1024,documentCapacity().documentBytes);if(file.size>limit)throw new Error(text.importTooLarge);const isFd=file.name.toLowerCase().endsWith('.fd'),isSketch=file.name.toLowerCase().endsWith('.sketch');let content:string;if(isFd||isSketch){const bytes=new Uint8Array(await file.arrayBuffer());let binary='';for(let i=0;i<bytes.length;i+=32768)binary+=String.fromCharCode(...bytes.subarray(i,i+32768));content=btoa(binary)}else content=await file.text();if(signal.aborted||!mounted.current||revision!==editor.state.version||session!==editor.sessionGeneration)throw new Error(text.importCancelled);if(isSketch)execute('sketch.import',{base64:content,name:file.name.slice(0,200),pageId:editor.state.page});else execute('document.import',{format:isFd?'fd':'native-json',...(isFd?{base64:content}:{content}),pageId:editor.state.page})})}}/>
          </label>
        </fieldset>

        {busy && <div className="dialog-row"><span className="dialog-status-note">…</span><button type="button" className="dialog-btn" onClick={()=>active.current?.abort()}>{text.cancelAction}</button></div>}
        {preview && <div className="dialog-card"><img src={preview} alt={text.previewAlt} style={{maxWidth:'100%',maxHeight:260,objectFit:'contain'}}/></div>}
        {html && <div className="dialog-card"><iframe title={text.htmlPreview} sandbox="" srcDoc={html}
          style={htmlSize
            ? {width:'100%',aspectRatio:`${htmlSize.width} / ${htmlSize.height}`,maxHeight:420,border:'1px solid var(--workspace-border)',borderRadius:6}
            : {width:'100%',height:320,border:'1px solid var(--workspace-border)',borderRadius:6}}/></div>}
        {!!result && <details className="dialog-details" open><summary>{text.result}</summary><div className="dialog-details-body"><pre style={{margin:0,whiteSpace:'pre-wrap',maxHeight:220,overflow:'auto',fontSize:11}}>{result}</pre></div></details>}

        {bridge && <details className="dialog-details">
          <summary>{text.audit}</summary>
          <div className="dialog-details-body">
            <fieldset className="dialog-card" style={{border:0,padding:0}} disabled={busy}>
              <p>{text.auditHelp}</p>
              <div className="dialog-toolbar">
                <label style={{display:'inline-flex',alignItems:'center',gap:6,margin:0}}><input type="checkbox" checked={currentDocOnly} onChange={e=>{setCurrentDocOnly(e.target.checked);setAuditRows([]);setNextAudit(null)}}/>{text.currentDocumentOnly}</label>
                <label style={{display:'inline-flex',alignItems:'center',gap:6,margin:0}}>{text.source} <select aria-label={text.sourceLabel} value={auditSource} onChange={e=>{setAuditSource(e.target.value as typeof auditSource);setAuditRows([]);setNextAudit(null)}}><option value="all">{text.all}</option><option value="user">{text.manual}</option><option value="automation">{text.aiApi}</option></select></label>
                <button type="button" className="dialog-btn" onClick={()=>void task(()=>readAudit())}>{text.viewAudit}</button>
                <button type="button" className="dialog-btn" onClick={()=>void task(async()=>{const next=await bridge.config();if(mounted.current)setConfig(next)})}>{text.readAuditSettings}</button>
                {nextAudit!==null&&<button type="button" className="dialog-btn" onClick={()=>void task(()=>readAudit(true))}>{text.loadOlder}</button>}
                {onHistory&&<button type="button" className="dialog-btn" onClick={()=>{onClose();onHistory()}}>{text.versions}</button>}
              </div>
              {config && <div className="dialog-toolbar">
                <label style={{display:'inline-flex',alignItems:'center',gap:6,margin:0}}><input type="checkbox" checked={config.auditEnabled} onChange={e=>setConfig({...config,auditEnabled:e.target.checked})}/>{text.recordMetadata}</label>
                <label style={{display:'inline-flex',alignItems:'center',gap:6,margin:0}}>{text.retentionDays} <input type="number" min={1} max={365} style={{width:72}} value={config.retentionDays} onChange={e=>setConfig({...config,retentionDays:Number(e.target.value)})}/></label>
                <button type="button" className="dialog-btn" onClick={()=>void task(async()=>{const next=await bridge.configure({auditEnabled:config.auditEnabled,retentionDays:config.retentionDays});if(mounted.current)setConfig(next)})}>{text.saveAuditSettings}</button>
              </div>}
              {!!auditRows.length && <div style={{maxHeight:220,overflow:'auto',border:'1px solid var(--workspace-border)',borderRadius:6}}>
                <table className="automation-audit-table"><thead><tr><th>{text.time}</th><th>{text.source}</th><th>{text.operation}</th><th>{text.revision}</th><th>{text.status}</th><th>{text.detail}</th></tr></thead><tbody>{auditRows.map((row,i)=><tr key={String(row.id??i)}><td>{typeof row.createdAt==='number'?new Date(row.createdAt).toLocaleString():String(row.createdAt??'')}</td><td>{row.source==='user'?text.manual:row.source==='automation'?text.aiApi:text.connectionEvent}</td><td>{String(row.summary??row.method??row.event??'')}</td><td>{String(row.revision??'—')}</td><td>{String(row.status??'')}</td><td><details><summary>{text.view}</summary><pre>{JSON.stringify(row,null,2)}</pre></details></td></tr>)}</tbody></table>
              </div>}
              <p>{text.auditNote}</p>
            </fieldset>
          </div>
        </details>}

        <details className="dialog-details">
          <summary>{text.filterTools} ({methods.length})</summary>
          <div className="dialog-details-body">
            <p>{text.intro}{editor.state.doc.name}{text.introRest}</p>
            <p>{text.scopeHelp}</p>
            <p>{text.aiHelp} {text.htmlNote}</p>
            <label className="dialog-field">
              <span>{text.filterTools}</span>
              <input value={filter} onChange={e=>setFilter(e.target.value)} placeholder={text.filterPlaceholder}/>
            </label>
            <p>{methods.length} {text.toolCount}</p>
            <div style={{maxHeight:220,overflow:'auto',display:'flex',flexDirection:'column',gap:4}}>
              {methods.map(m=><details key={m.name}><summary>{m.name} · {m.mutates?text.mutates:text.reads}</summary><p>{m.description}</p><pre style={{whiteSpace:'pre-wrap',fontSize:11}}>{JSON.stringify(m.inputSchema,null,2)}</pre></details>)}
            </div>
            {!!status?.journal.length && <details><summary>{text.recent}</summary>{status.journal.slice(-50).reverse().map(entry=><p key={entry.id}>{entry.method} · {entry.status} {entry.code??''} {entry.durationMs===undefined?'':`${entry.durationMs.toFixed(1)} ms`}</p>)}</details>}
          </div>
        </details>
      </div>
    </section>
  </div>
}
