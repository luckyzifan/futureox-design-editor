import { SketchSelect } from './SketchSelect'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useEditorReadOnly } from './editor-selectors'
import type { Editor } from './engine'
import { createPresetFrame, filterFramePresets, frameCategories, sketchFrameCategories, type FrameCategory } from './frame-presets'
import { isPlainKey } from './modal-keyboard'
import { useProfessionalDialogText } from './professional-dialog-messages'
import { usePropertyText } from './property-interface-messages'
import { placeSketchTemplate, sketchTemplates } from './sketch-templates'
import { sketchTemplatePreview } from './sketch-template-preview'
import { sketchLibraryDisabled, sketchLibraryName } from './sketch-library-external'
import { sketchLibraryRegistryRevision, subscribeSketchLibraryRegistry } from './sketch-library-registry'
import './sketch-variants.css'

export const FIGMA_FRAME_PRESET_GROUPS_KEY = 'forma.figma-frame-preset-groups.v1'
const validFigmaCategories = new Set<string>(Object.keys(frameCategories))
let figmaExpandedFallback: FrameCategory[] = []

function loadExpandedFigmaGroups(): FrameCategory[] {
  try {
    if (typeof localStorage === 'undefined') return [...figmaExpandedFallback]
    const raw = localStorage.getItem(FIGMA_FRAME_PRESET_GROUPS_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return [...new Set(parsed.filter((item): item is FrameCategory => typeof item === 'string' && validFigmaCategories.has(item)))]
  } catch {
    return [...figmaExpandedFallback]
  }
}

function saveExpandedFigmaGroups(next: readonly FrameCategory[]) {
  figmaExpandedFallback = [...next]
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(FIGMA_FRAME_PRESET_GROUPS_KEY, JSON.stringify(next))
    }
  } catch {
    return
  }
}

export function resetExpandedFigmaFrameGroups() {
  figmaExpandedFallback = []
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(FIGMA_FRAME_PRESET_GROUPS_KEY)
  } catch {
    return
  }
}


function TemplateItem({editor,doc,node,swap}:{editor:Editor;doc:import('./model').DesignDocument;node:import('./model').DesignNode;swap:boolean}) {
  const readOnly = useEditorReadOnly(editor)
  const preview=useMemo(()=>{
    try { return sketchTemplatePreview(doc,node) } catch { return undefined }
  },[doc,node])
  return <button type="button" data-template-source={node.id} data-template-has-preview={preview?'true':undefined}
    disabled={readOnly} onClick={()=>{ if (!editor.readOnly) placeSketchTemplate(editor,node.id,{swap}) }}>
    {preview && <span className="sketch-template-preview" data-template-preview={node.id} data-template-preview-frame={preview.frameId}>
      <img src={preview.url} alt="" draggable={false}/>
    </span>}
    <span className="sketch-template-name">{node.name}</span><small>{swap?node.height:node.width} × {swap?node.width:node.height}</small>
  </button>
}

export function SketchTemplateBrowser({editor,graphic,query='',swap=false,children}:{editor:Editor;graphic:boolean;query?:string;swap?:boolean;children:ReactNode}) {
  const {locale}=usePropertyText(), en=locale==='en'
  const [selected,setSelected]=useState('builtin')
  const doc=useSyncExternalStore(editor.subscribe,()=>editor.authoredDocument)
  useSyncExternalStore(subscribeSketchLibraryRegistry, sketchLibraryRegistryRevision, () => 0)
  const items=sketchTemplates(doc,graphic).filter(t=>!t.library||!sketchLibraryDisabled(t.library))
  const catalogs=new Set(items.map(t=>t.library??'local'))
  const current=catalogs.has(selected)?selected:'builtin'
  const terms=query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  const filtered=current==='builtin' ? [] : items.filter(t=>{
    if ((t.library??'local')!==current) return false
    if (!terms.length) return true
    const w=swap?t.node.height:t.node.width, h=swap?t.node.width:t.node.height
    const haystack=`${t.node.name} ${w} ${h} ${t.node.width} ${t.node.height}`.toLocaleLowerCase()
    return terms.every(term=>haystack.includes(term))
  })
  return <>
    {catalogs.size>0 && <SketchSelect className="sketch-template-library" aria-label={en?'Template Library':'模板资源库'}
      value={current} onChange={event=>setSelected(event.currentTarget.value)}>
      <option value="builtin">{en?'Default templates':'默认模板'}</option>
      {catalogs.has('local')&&<option value="local">{en?'Current Document':'当前文档'}</option>}
      {[...catalogs].filter(id=>id!=='local').map(id=><option key={id} value={id}>{sketchLibraryName(doc,id)}</option>)}
    </SketchSelect>}
    {current==='builtin' ? children : <section className="sketch-frame-template-list">
      {filtered.map(({node})=>
        <TemplateItem key={node.id} editor={editor} doc={doc} node={node} swap={swap}/>)}
      {!filtered.length && <p className="sketch-template-empty">{en?'No matching templates':'没有匹配的模板'}</p>}
    </section>}
  </>
}

/** Right-inspector preset browser for the armed Frame/Artboard tool. Sketch
 * keeps its document template-library wrapper; Figma shows the compact 9-group
 * collapsible device catalogue matching Figma Desktop 126. */
export function SketchFrameTemplates({editor}:{editor:Editor}) {
  const {locale,uiMode,tr}=usePropertyText()
  const readOnly = useEditorReadOnly(editor)
  const title = uiMode === 'figma' ? tr('画板') : tr('画框模板')
  const {tr:category}=useProfessionalDialogText()
  const [query,setQuery]=useState(''), [swap,setSwap]=useState(false)
  const [expandedFigmaGroups, setExpandedFigmaGroups] = useState<FrameCategory[]>(loadExpandedFigmaGroups)
  const en = locale === 'en'
  const applyPreset = (preset: { name: string; width: number; height: number }, swapOrientation: boolean) => {
    if (editor.readOnly) return
    const result = createPresetFrame(editor, swapOrientation ? { ...preset, width: preset.height, height: preset.width } : preset)
    if (result.ok) editor.set({ tool: 'select' })
    else editor.notify(tr(result.error ?? '画板未创建'))
  }
  const toggleFigmaGroup = (id: FrameCategory) => {
    setExpandedFigmaGroups(current => {
      const next = current.includes(id) ? current.filter(item => item !== id) : [...current, id]
      saveExpandedFigmaGroups(next)
      return next
    })
  }
  if (uiMode === 'figma') {
    const figmaPresets = filterFramePresets('', 'all', 'figma')
    const expandedSet = new Set(expandedFigmaGroups)
    return <aside className="inspector figma-frame-presets" aria-label={title}>
      <div className="panel-tabs figma-frame-presets-header">
        <span className="figma-frame-presets-title">{title}</span>
      </div>
      <div className="inspector-scroll">
        {(Object.entries(frameCategories) as [FrameCategory, string][]).map(([id, label]) => {
          const matches = figmaPresets.filter(p => p.category === id)
          if (!matches.length) return null
          const isOpen = expandedSet.has(id)
          return <details key={id} className="sketch-frame-template-list figma-frame-preset-group" data-frame-category={id} open={isOpen}>
            <summary onClick={event => { event.preventDefault(); toggleFigmaGroup(id) }}>
              {isOpen ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
              <span>{category(label)}</span>
            </summary>
            {isOpen && <div className="figma-frame-preset-items">
              {matches.map(p => <button key={p.id} type="button" disabled={readOnly} onClick={() => applyPreset(p, false)}>
                <span>{p.name}</span><small>{p.width} × {p.height}</small>
              </button>)}
            </div>}
          </details>
        })}
      </div>
    </aside>
  }
  const presets = filterFramePresets(query, 'all', 'sketch')
  const lists = Object.entries(sketchFrameCategories).flatMap(([id,label])=>{
    const matches=presets.filter(p=>p.category===id)
    return matches.length ? [<section key={id} className="sketch-frame-template-list" data-frame-category={id}>
      <h3>{category(label)}</h3>
      {matches.map(p=><button key={p.id} type="button" disabled={readOnly} onClick={() => applyPreset(p, swap)}>
        <span>{p.name}</span><small>{swap?p.height:p.width} × {swap?p.width:p.height}</small>
      </button>)}
    </section>] : []
  })
  return <aside className="inspector" aria-label={title}>
    <div className="panel-tabs"><b>{title}</b></div>
    <div className="inspector-scroll">
      <div className="sketch-frame-template-tools">
        <input aria-label={en ? 'Search frame presets' : '搜索画框预设'} placeholder={en ? 'Search name or size' : '搜索名称或尺寸'}
          value={query} onChange={event=>setQuery(event.target.value)}
          onKeyDown={event=>{ if(isPlainKey(event) && event.key==='ArrowDown'){const first=event.currentTarget.parentElement?.parentElement?.querySelector<HTMLButtonElement>('.sketch-frame-template-list button:not(:disabled)'); if(first){event.preventDefault(); first.focus()}} }}/>
        <label><input type="checkbox" checked={swap} onChange={event=>setSwap(event.target.checked)}/>{en ? 'Swap orientation' : '交换横竖方向'}</label>
      </div>
      <SketchTemplateBrowser editor={editor} graphic={false} query={query} swap={swap}>{lists}</SketchTemplateBrowser>
    </div>
  </aside>
}
