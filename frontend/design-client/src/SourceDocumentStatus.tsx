import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { AlertCircle, CheckCircle2, LoaderCircle, X } from 'lucide-react'
import { actionableImportWarnings, isStaleOverrideWarning } from './import-warning-policy'
import { importWarningText } from './ImportNotice'
import type { SourceWorkspace } from './LargeDocumentWorkspace'
import { focusSmallerSourceEntry, sourceErrorKind, sourceErrorSummary } from './source-error-text'
import { useProfessionalDialogText } from './professional-dialog-messages'
export { sourceErrorSummary }

/** Compact status uses the existing workbench tokens; native details stay available. */
export function SourceDocumentStatus({source}:{source:SourceWorkspace}) {
  const { tr, locale } = useProfessionalDialogText()
  const host = useRef<HTMLElement>(null)
  const [dismissed,setDismissed]=useState('')
  const [exporting,setExporting]=useState(false)
  const exportingRef=useRef(false)
  const mountedRef=useRef(true)
  useEffect(()=>{
    mountedRef.current=true
    return()=>{mountedRef.current=false}
  },[])
  const handleExportFile=()=>{
    if(exportingRef.current||source.busy)return
    exportingRef.current=true
    setExporting(true)
    void Promise.resolve().then(()=>source.exportFile()).catch(()=>undefined).finally(()=>{
      exportingRef.current=false
      if(mountedRef.current)setExporting(false)
    })
  }
  const rendering=source.nativeCanvas?.status?.phase==='loading'||source.nativeCanvas?.status?.phase==='refining'
  const pending=source.busy||rendering
  const progress=source.nativeCanvas?.status
  const ratio=progress&&progress.total>0?Math.max(0,Math.min(1,progress.done/progress.total)):undefined
  const identity=`${source.error}\n${source.notice}\n${pending}`
  // A new operation can fail with exactly the message the user dismissed on
  // an earlier attempt. Its error is cleared while the native call is pending.
  useEffect(()=>{if(source.error)setDismissed('')},[source.error])

  useEffect(()=>{
    if(source.error||pending||!source.notice)return
    const timer=setTimeout(()=>setDismissed(identity),5000)
    return()=>clearTimeout(timer)
  },[identity,source.error,pending,source.notice])
  // Automatic material refinement and active document opening own their own
  // visual progress; keep the file operation card for explicit operations and
  // genuine errors so multiple loading indicators never overlap.
  const warnings=actionableImportWarnings(source.warnings)
  const showStatus=identity!==dismissed&&(source.error||!source.openingOverlayActive&&!source.navigatingMaterials&&(source.notice||pending))
  useEffect(()=>{
    const element=host.current,workspace=element?.closest<HTMLElement>('.canvas-workspace')
    if(!element||!workspace)return
    const root=element.ownerDocument.documentElement
    const update=()=>{
      const workspaceRect=workspace.getBoundingClientRect(),rect=element.getBoundingClientRect()
      const bottom=Math.max(0,rect.bottom-workspaceRect.top)
      if(bottom>0)root.style.setProperty('--sketch-status-offset',`${Math.round(bottom)}px`)
      else root.style.removeProperty('--sketch-status-offset')
    }
    update()
    const observer=typeof ResizeObserver==='function'?new ResizeObserver(update):undefined
    observer?.observe(element);window.addEventListener('resize',update)
    return()=>{observer?.disconnect();window.removeEventListener('resize',update);root.style.removeProperty('--sketch-status-offset')}
  },[showStatus,warnings.length,source.error,source.notice,pending])
  if(!showStatus&&!warnings.length&&!source.sourceChanged)return null
  const kind=source.error?sourceErrorKind(source.error):undefined
  const title=tr(source.error
    ? source.failureStage==='directory'?'目录未完成'
      : source.failureStage==='preview'?'预览未完成'
      : source.failureStage==='refine'?'画布精修未完成'
      : source.failureStage==='edit'?'编辑未完成'
      : '操作未完成'
    : source.openingPreview&&(!source.nativeCanvas||source.hideNative)?'素材预览':source.busy?'正在载入':rendering?'正在绘制':'文件已就绪')
  const stages=source.stageReport
  return <aside ref={host} className="source-canvas-status" aria-label={tr('源文件状态')}>
    {showStatus&&<section className={`source-status-card${pending?' is-pending':''}`} data-error={!!source.error} data-failure-stage={source.failureStage||undefined}>
      <div className="source-status-title">{source.error?<AlertCircle size={15}/>:pending?<LoaderCircle size={15}/>:<CheckCircle2 size={15}/>}<strong>{title}</strong><button type="button" aria-label={tr('关闭状态提示')} onClick={()=>{setDismissed(identity);if(source.error)source.dismissError?.()}}><X size={14}/></button></div>
      <p role={source.error?'alert':'status'}>{source.error?sourceErrorSummary(source.error,locale):tr(source.notice||'正在准备页面…')}</p>
      {kind==='window'&&<button type="button" className="source-window-action" onClick={()=>focusSmallerSourceEntry()}>{tr('选择较小页面、素材或子树')}</button>}
      {source.error&&stages&&<ul className="source-stage-report" aria-label={tr('阶段结果')}>{(['directory','preview','refine','edit'] as const).map(stage=><li key={stage} data-stage={stage} data-status={stages[stage].status}>{tr(stages[stage].detail)}</li>)}</ul>}
      {source.error&&<details><summary>{tr('技术详情')}</summary><pre>{source.error}</pre></details>}
      {pending&&<span className="activity-track" aria-hidden="true" data-determinate={ratio!==undefined?'':undefined} style={ratio!==undefined?{ '--activity-progress': `${Math.round(ratio*100)}%` } as CSSProperties:undefined}><i/></span>}
    </section>}
    {source.sourceChanged&&<section className="source-status-card" role="status" data-testid="source-changed-banner">
      <div className="source-status-title"><AlertCircle size={15}/><strong>{tr('源文件已在磁盘上变更。请重新打开，或另存为副本。')}</strong><button type="button" aria-label={tr('关闭状态提示')} onClick={source.dismissSourceChanged}><X size={14}/></button></div>
      <button type="button" className="source-window-action" disabled={source.busy||exporting} onClick={handleExportFile}>{tr('另存为')}</button>
    </section>}
    {!source.error&&warnings.length>0&&<section className="source-compatibility-card" aria-label={tr('导入兼容提示')}><details open={warnings.some(isStaleOverrideWarning)||undefined}><summary>{warnings.length} {tr('项导入兼容提示')}</summary><ul>{warnings.map(warning=><li key={warning}>{isStaleOverrideWarning(warning)?importWarningText(warning,locale):tr(importWarningText(warning,locale))}</li>)}</ul></details><button type="button" aria-label={tr('关闭导入提示')} onClick={source.dismissWarnings}><X size={14}/></button></section>}
  </aside>
}
