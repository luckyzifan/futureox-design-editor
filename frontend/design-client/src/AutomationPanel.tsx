import { createPortal, flushSync } from 'react-dom'
import { AppSelect } from './AppSelect'
import { NumberField } from './fields'
import { HostFileInput } from './HostFileInput'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Editor } from './engine'
import type { DesktopBridge } from './desktop'
import { documentCapacity } from './document-capacity'
import { useInterfacePreferences } from './interface-preference'
import { automationScopeLabel, resolveAutomationText } from './automation-interface-messages'
import {
  AUTOMATION_RETENTION_MAX,
  AUTOMATION_RETENTION_MIN,
  publicAuditErrorMessage,
  publicAutomationError,
  publicMcpUnavailableMessage,
  validAutomationRetentionDays,
} from './automation-panel-errors'
import { createEditorDesignAutomation } from './automation'
import { captureDesignPreview, exportDesignCode, exportNativeDocument, exportDesignSvg } from './automation/export'
import type { AutomationBridgeStatus, AutomationConfig, AutomationAuditRecord } from './automation/bridge'
import { base64ToBytes, bytesToBase64 } from './shared/encoding'
import { dismissModalBackdrop, modalKeyDown, useModalEscape, useModalOwnership } from './modal-keyboard'
import { codeExportZip, codeExportZipAsync, sandboxedCodePreview } from './html-handoff-utils'
import { InteractiveCodePreview } from './InteractiveCodePreview'
import { codePreviewSourceFromDesignCode, type CodePreviewSource } from './code-preview-source'

export { codeExportZip, sandboxedCodePreview }

function download(name: string, bytes: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([bytes], { type }))
  const link = document.createElement('a'); link.href = url; link.download = name; link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
// Compatibility entry: callers keep the same public button component while
// App imports its lightweight launcher without loading this optional dialog.
export { AutomationPanel } from './AutomationPanelLauncher'
export function AutomationDialog({editor,desktop,onClose,onHistory,returnFocus}:{editor:Editor;desktop:DesktopBridge|null|undefined;onClose:()=>void;onHistory?:()=>void;returnFocus?:HTMLElement|null}) {
  const { locale } = useInterfacePreferences()
  const isEnglish = typeof locale === 'string' && locale.toLowerCase().startsWith('en')
  const text = resolveAutomationText(locale)
  const sep = isEnglish ? ': ' : ''
  const scopeLabel = (scope?: 'read' | 'write') => automationScopeLabel(text, scope)
  const api=useMemo(()=>createEditorDesignAutomation(editor),[editor])
  const [status,setStatus]=useState<AutomationBridgeStatus|null>(null)
  const [workspaceScope,setWorkspaceScope]=useState<'none'|'read'|'write'>('none'),[settingsScope,setSettingsScope]=useState<'none'|'read'|'write'>('none')
  const selectedScopes=()=>({...workspaceScope==='none'?{}:{workspaceScope},...settingsScope==='none'?{}:{settingsScope}})
  const [auditSource,setAuditSource]=useState<'all'|'user'|'automation'>('all'),[currentDocOnly,setCurrentDocOnly]=useState(true)
  const [auditRows,setAuditRows]=useState<AutomationAuditRecord[]>([]),[nextAudit,setNextAudit]=useState<number|null>(null)
  const [config,setConfig]=useState<AutomationConfig|null>(null)
  const [filter,setFilter]=useState(''),[result,setResult]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('')
  const [preview,setPreview]=useState<string|null>(null),[html,setHtml]=useState<string|null>(null),[htmlSize,setHtmlSize]=useState<{width:number;height:number}|null>(null),[interactive,setInteractive]=useState<CodePreviewSource|null>(null)
  const [htmlScope,setHtmlScope]=useState<'selection'|'page'>(editor.state.selection.length?'selection':'page')
  const active=useRef<AbortController|null>(null), mounted=useRef(true), dialogRef=useRef<HTMLElement>(null), closeRef=useRef<HTMLButtonElement>(null), backdropPointerDismissed=useRef(false)
  const requestClose=()=>{if(!busy)onClose()}
  useModalOwnership(dialogRef, closeRef, returnFocus)
  useModalEscape(true, requestClose)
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
    void bridge.status().then(s=>{if(alive)setStatus(s)}).catch(e=>{if(alive)setError(publicAutomationError(e,text))})
    const unsubscribe=bridge.onStatus(s=>{if(alive)setStatus(s)})
    return()=>{alive=false;unsubscribe()}
  },[bridge,text])
  useEffect(()=>()=>{if(preview)URL.revokeObjectURL(preview)},[preview])
  async function task(action:(signal:AbortSignal)=>Promise<void>|void){
    if(active.current)return
    const controller=new AbortController();active.current=controller;setBusy(true);setError('')
    let removeAbort=()=>{}
    const aborted=new Promise<never>((_,reject)=>{
      const onAbort=()=>reject(controller.signal.reason ?? new Error('cancelled'))
      controller.signal.addEventListener('abort',onAbort,{once:true})
      removeAbort=()=>controller.signal.removeEventListener('abort',onAbort)
    })
    try{
      const work=Promise.resolve().then(()=>action(controller.signal))
      void work.catch(()=>undefined)
      await Promise.race([work,aborted])
    }catch(e){
      if(mounted.current&&!controller.signal.aborted)setError(publicAutomationError(e,text))
    }finally{
      removeAbort()
      if(active.current===controller)active.current=null
      if(mounted.current)setBusy(false)
    }
  }
  const execute=(method:string,params:Record<string,unknown>={})=>{
    const response=api.execute({method,params,documentId:editor.state.doc.id,expectedRevision:editor.state.version,session:editor.sessionGeneration})
    if(!response.ok)throw new Error(`${response.error.code}: ${response.error.message}`)
    setResult(JSON.stringify(response.result,null,2).slice(0,30000));return response.result
  }
  const readAudit=async(append=false,signal?:AbortSignal)=>{
    if(!bridge)return
    const rows=await bridge.auditHistory({limit:50,...(currentDocOnly?{documentId:editor.state.doc.id}:{}),...(auditSource==='all'?{}:{source:auditSource}),...(append&&nextAudit!==null?{beforeId:nextAudit}:{})})
    if(signal?.aborted||!mounted.current)return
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
  const exportHtml=async(view=false,signal?:AbortSignal)=>{
    if(signal?.aborted)return
    const scopeSelection=htmlScope==='selection'
    if(view)setHtml(null)
    const data=exportDesignCode(editor.state.doc,{pageId:editor.state.page,nodeIds:scopeSelection?editor.state.selection:undefined,maxNodes:500,localOrigin:scopeSelection})
    if(signal?.aborted)return
    setResult(JSON.stringify({warnings:data.warnings,bounds:data.bounds,assets:data.assets.map(a=>({...a,dataUrl:undefined}))},null,2))
    if(view){setHtml(sandboxedCodePreview(data));setHtmlSize({width:Math.max(1,data.bounds.width),height:Math.max(1,data.bounds.height)})}
    else {const bytes=await codeExportZipAsync(data);if(signal?.aborted)return;await publishProduct('html-zip','design-html.zip',bytes)}
  }
  const saveAuditPreferences=()=>{
    if(!config||!bridge)return
    if(!validAutomationRetentionDays(config.retentionDays)){setError(text.retentionRange);return}
    const value={auditEnabled:config.auditEnabled,retentionDays:config.retentionDays}, channel=bridge
    void task(async signal=>{const next=await channel.configure(value);if(!signal.aborted&&mounted.current)setConfig(next)})
  }
  const handleBackdropPointerDownCapture=(e:React.PointerEvent<HTMLDivElement>)=>{
    if(e.target!==e.currentTarget)return
    if(busy){
      e.preventDefault()
      e.stopPropagation()
      return
    }
    dismissModalBackdrop(e,requestClose,backdropPointerDismissed,false)
  }
  const handleBackdropClick=(e:React.MouseEvent<HTMLDivElement>)=>{
    if(e.target===e.currentTarget&&busy){
      e.preventDefault()
      e.stopPropagation()
      return
    }
    dismissModalBackdrop(e,requestClose,backdropPointerDismissed,busy)
  }
  const dialog = <div className="modal-backdrop" onPointerDownCapture={handleBackdropPointerDownCapture} onPointerDown={e=>e.stopPropagation()} onClick={handleBackdropClick}>
    <section ref={dialogRef} tabIndex={-1} className="remote-modal dialog-structured automation-dialog" role="dialog" aria-modal="true" aria-label={text.title} onPointerDown={e=>e.stopPropagation()} onKeyDown={e=>modalKeyDown(e, requestClose)}>
      <header className="dialog-header">
        <div className="dialog-header-title">
          <h2>{text.title}</h2>
          {bridge && <span className={`dialog-badge ${status?.enabled ? 'is-active' : ''}`}>
            <span className="dialog-badge-dot" aria-hidden="true" />
            {status?.enabled ? (status.scope === 'write' ? text.documentReadWrite : text.documentReadOnly) : text.disabled}
          </span>}
        </div>
        <button ref={closeRef} autoFocus type="button" className="dialog-close-btn" aria-label={text.closeLabel} disabled={busy} onClick={requestClose}>{text.close}</button>
      </header>

      <div className="dialog-body">
        {error && <p role="alert">{error}</p>}
        {status?.auditError && <p role="alert">{publicAuditErrorMessage(status.auditError, text)}</p>}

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
                <AppSelect
                  ariaLabel={text.workspacePermission}
                  value={workspaceScope}
                  options={[
                    { value: 'none', label: text.none },
                    { value: 'read', label: text.read },
                    { value: 'write', label: text.write },
                  ]}
                  onChange={next => setWorkspaceScope(next as typeof workspaceScope)}
                />
              </label>
              <label className="dialog-field">
                <span>{text.preferences}</span>
                <AppSelect
                  ariaLabel={text.settingsPermission}
                  value={settingsScope}
                  options={[
                    { value: 'none', label: text.none },
                    { value: 'read', label: text.read },
                    { value: 'write', label: text.write },
                  ]}
                  onChange={next => setSettingsScope(next as typeof settingsScope)}
                />
              </label>
            </div>
            <div className="automation-action-grid">
              <button type="button" onClick={()=>void task(async signal=>{const next=await bridge.enable({scope:'read',...selectedScopes()});if(!signal.aborted)setStatus(next)})}>{text.enableRead}</button>
              <button type="button" className="primary" onClick={()=>void task(async signal=>{const next=await bridge.enable({scope:'write',...selectedScopes()});if(!signal.aborted)setStatus(next)})}>{text.enableWrite}</button>
              <button type="button" disabled={!status?.enabled} onClick={()=>void task(async signal=>{const next=await bridge.disable();if(!signal.aborted)setStatus(next)})}>{text.disable}</button>
            </div>
            <div className="automation-copy-bar">
              <button type="button" disabled={!status?.enabled} onClick={()=>void task(async signal=>{const r=await bridge.copyConnection();if(!signal.aborted)setResult(r.copied?text.copied:text.notCopied)})}>{text.copyConnection}</button>
              {status?.figmaMcp?.url && <button type="button" disabled={!status.enabled} onClick={()=>void task(async signal=>{const r=await bridge.copyConnection('figma-http');if(!signal.aborted)setResult(r.copied?text.copied:text.notCopied)})}>{text.copyFigmaHttp}</button>}
              {status?.sketchMcp?.url && <button type="button" disabled={!status.enabled} onClick={()=>void task(async signal=>{const r=await bridge.copyConnection('sketch-http');if(!signal.aborted)setResult(r.copied?text.copied:text.notCopied)})}>{text.copySketchHttp}</button>}
              <button type="button" disabled={!status?.enabled} onClick={()=>void task(async signal=>{const r=await bridge.copyConnection('figma-stdio');if(!signal.aborted)setResult(r.copied?text.copied:text.notCopied)})}>{text.copyFigmaStdio}</button>
              <button type="button" disabled={!status?.enabled} onClick={()=>void task(async signal=>{const r=await bridge.copyConnection('sketch-stdio');if(!signal.aborted)setResult(r.copied?text.copied:text.notCopied)})}>{text.copySketchStdio}</button>
              <button type="button" disabled={!status?.enabled} onClick={()=>void task(async signal=>{const r=await bridge.copyConnection('codex');if(!signal.aborted)setResult(r.copied?text.copied:text.notCopied)})}>{text.copyCodex}</button>
              <button type="button" disabled={!status?.enabled} onClick={()=>void task(async signal=>{const r=await bridge.copyConnection('stdio');if(!signal.aborted)setResult(r.copied?text.copied:text.notCopied)})}>{text.copyStdio}</button>
            </div>
            {status?.figmaMcp?.url && <p className="dialog-status-note">{text.figmaMcpUrl}{status.figmaMcp.url}{text.figmaMcpUrlRest}</p>}
            {status?.figmaMcp?.available === false && <p className="dialog-status-note">{publicMcpUnavailableMessage('figma', status.figmaMcp.reason, text)}</p>}
            {status?.sketchMcp?.url && <p className="dialog-status-note">{text.sketchMcpUrl}{status.sketchMcp.url}{text.sketchMcpUrlRest}</p>}
            {status?.sketchMcp?.available === false && <p className="dialog-status-note">{publicMcpUnavailableMessage('sketch', status.sketchMcp.reason, text)}</p>}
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
            <AppSelect
              ariaLabel={text.htmlScope}
              value={htmlScope}
              options={[
                { value: 'selection', label: text.scopeSelection, disabled: !editor.state.selection.length },
                { value: 'page', label: text.scopePage },
              ]}
              onChange={next => { setHtml(null); setHtmlScope(next as 'selection' | 'page') }}
            />
          </label>
          <div className="automation-copy-bar">
            <button type="button" onClick={()=>void task(async signal=>{if(signal.aborted)return;const r=api.execute({method:'document.export',params:{format:'fd'}});if(!r.ok)throw new Error(r.error.message);const out=r.result as {base64:string;encoding?:string;filename?:string;mimeType?:string};if(out.encoding!=='base64')throw new Error(text.fdNotReady);if(signal.aborted)return;const bytes=base64ToBytes(out.base64);await publishProduct('fd',out.filename??'design.fd',bytes)})}>{text.exportFd}</button>
            <button type="button" onClick={()=>void task(signal=>{if(signal.aborted)return;const r=api.execute({method:'sketch.export',params:{}});if(!r.ok)throw new Error(r.error.message);const out=r.result as {base64:string;filename:string;mimeType:string;warnings:unknown[];lossless:boolean};if(signal.aborted)return;const bytes=base64ToBytes(out.base64);download(out.filename,bytes,out.mimeType);setResult(JSON.stringify({lossless:out.lossless,warnings:out.warnings},null,2))})}>{text.exportSketch}</button>
            <button type="button" onClick={()=>void task(signal=>{if(signal.aborted)return;const out=exportDesignSvg(editor.state.doc,{pageId:editor.state.page,maxNodes:500});if(signal.aborted)return;download(out.filename,out.content ?? base64ToBytes(out.base64!),out.mimeType);setResult(JSON.stringify(out.warnings,null,2))})}>{text.exportSvg}</button>
            <button type="button" onClick={()=>void task(signal=>exportHtml(false,signal))}>{text.exportHtml}</button>
            <button type="button" onClick={()=>void task(signal=>exportHtml(true,signal))}>{text.previewHtml}</button>
            <button type="button" data-testid="automation-interactive-preview" title={text.interactivePreview} onClick={()=>void task(()=>{const scopeSelection=htmlScope==='selection';setInteractive(codePreviewSourceFromDesignCode(exportDesignCode(editor.state.doc,{pageId:editor.state.page,nodeIds:scopeSelection?editor.state.selection:undefined,maxNodes:500,localOrigin:scopeSelection})))})}>{text.interactivePreview}</button>
            <button type="button" onClick={()=>void task(signal=>{if(!signal.aborted)saveNative()})}>{text.exportJson}</button>
          </div>
          <label className="dialog-field">
            <span>{text.importLabel}</span>
            {/* The browser's own file control is not localised (it shows "Choose File" under a Chinese UI),
                so the input stays in the DOM for the picker and only the app trigger is visible. */}
            <span className="automation-import">
            <span className="automation-import-trigger" aria-hidden="true">{text.chooseFile}</span>
            <HostFileInput className="sr-only" aria-label={text.importLabel} accept=".fd,.sketch,.json,application/json" onFiles={files=>{const file=files[0];if(!file)return;const revision=editor.state.version,session=editor.sessionGeneration;void task(async signal=>{const limit=Math.max(24*1024*1024,documentCapacity().documentBytes);if(file.size>limit)throw new Error(text.importTooLarge);const isFd=file.name.toLowerCase().endsWith('.fd'),isSketch=file.name.toLowerCase().endsWith('.sketch');const content=isFd||isSketch?bytesToBase64(new Uint8Array(await file.arrayBuffer())):await file.text();if(signal.aborted||!mounted.current||revision!==editor.state.version||session!==editor.sessionGeneration)throw new Error(text.importCancelled);if(isSketch)execute('sketch.import',{base64:content,name:file.name.slice(0,200),pageId:editor.state.page});else execute('document.import',{format:isFd?'fd':'native-json',...(isFd?{base64:content}:{content}),pageId:editor.state.page})})}}/>
            </span>
          </label>
        </fieldset>

        {busy && <div className="dialog-row"><span className="dialog-status-note">…</span><button type="button" className="dialog-btn" onClick={()=>active.current?.abort()}>{text.cancelAction}</button></div>}
        {preview && <div className="dialog-card"><img src={preview} alt={text.previewAlt} style={{maxWidth:'100%',maxHeight:260,objectFit:'contain'}}/></div>}
        {html && <div className="dialog-card"><iframe title={text.htmlPreview} sandbox="" srcDoc={html}
          style={htmlSize
            ? {width:'100%',aspectRatio:`${htmlSize.width} / ${htmlSize.height}`,maxHeight:420,border:'1px solid var(--workspace-border)',borderRadius:6}
            : {width:'100%',height:320,border:'1px solid var(--workspace-border)',borderRadius:6}}/></div>}
        {interactive && <div className="dialog-card"><InteractiveCodePreview editor={editor} initialSource={interactive} initialName={editor.state.doc.name} locale={locale} onClose={()=>setInteractive(null)} /></div>}
        {!!result && <details className="dialog-details" open><summary>{text.result}</summary><div className="dialog-details-body"><pre style={{margin:0,whiteSpace:'pre-wrap',maxHeight:220,overflow:'auto',fontSize:11}}>{result}</pre></div></details>}

        {bridge && <details className="dialog-details">
          <summary>{text.audit}</summary>
          <div className="dialog-details-body">
            <fieldset className="dialog-card" style={{border:0,padding:0}} disabled={busy}>
              <p>{text.auditHelp}</p>
              <div className="dialog-toolbar">
                <label style={{display:'inline-flex',alignItems:'center',gap:6,margin:0}}><input type="checkbox" checked={currentDocOnly} onChange={e=>{setCurrentDocOnly(e.target.checked);setAuditRows([]);setNextAudit(null)}}/>{text.currentDocumentOnly}</label>
                <label style={{display:'inline-flex',alignItems:'center',gap:6,margin:0}}>{text.source} <AppSelect
                  ariaLabel={text.sourceLabel}
                  value={auditSource}
                  options={[
                    { value: 'all', label: text.all },
                    { value: 'user', label: text.manual },
                    { value: 'automation', label: text.aiApi },
                  ]}
                  onChange={next => { setAuditSource(next as typeof auditSource); setAuditRows([]); setNextAudit(null) }}
                /></label>
                <button type="button" className="dialog-btn" onClick={()=>void task(signal=>readAudit(false,signal))}>{text.viewAudit}</button>
                <button type="button" className="dialog-btn" onClick={()=>void task(async signal=>{const next=await bridge.config();if(!signal.aborted&&mounted.current)setConfig(next)})}>{text.readAuditSettings}</button>
                {nextAudit!==null&&<button type="button" className="dialog-btn" onClick={()=>void task(signal=>readAudit(true,signal))}>{text.loadOlder}</button>}
                {onHistory&&<button type="button" className="dialog-btn" onClick={() => { flushSync(onClose); onHistory() }}>{text.versions}</button>}
              </div>
              {config && <div className="dialog-toolbar">
                <label style={{display:'inline-flex',alignItems:'center',gap:6,margin:0}}><input type="checkbox" checked={config.auditEnabled} onChange={e=>setConfig({...config,auditEnabled:e.target.checked})}/>{text.recordMetadata}</label>
                <div style={{display:'inline-flex',alignItems:'center',width:140}}>
                  <NumberField label={text.retentionDays} value={config.retentionDays} min={AUTOMATION_RETENTION_MIN} max={AUTOMATION_RETENTION_MAX} step={1} unit="number" rejectInvalidOnSubmit disabled={busy} onChange={next=>setConfig({...config,retentionDays:Math.round(next)})}/>
                </div>
                <button type="button" className="dialog-btn" onClick={saveAuditPreferences}>{text.saveAuditSettings}</button>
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
  return typeof document === 'undefined' ? dialog : createPortal(dialog, document.body)
}
