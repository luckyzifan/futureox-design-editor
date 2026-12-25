import { useProfessionalDialogText } from './professional-dialog-messages'
import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Editor } from './engine'
import { useInterfacePreferences } from './interface-preference'
import { applyFrameSizePreset, createPresetFrame, filterFramePresets, frameCategories, sketchFrameCategories, useCustomFramePresets, validFrameSize, type FrameCategory } from './frame-presets'
import { modalKeyDown } from './modal-keyboard'
import { AppSelect } from './AppSelect'
import './frame-presets.css'

export function FramePresetPanel({editor,onClose,intent='create'}:{editor:Editor;onClose:()=>void;intent?:'create'|'apply'}) {
  const { tr } = useProfessionalDialogText()
  const { uiMode } = useInterfacePreferences()
  const customPresets = useCustomFramePresets()
  const [query,setQuery] = useState(''), [category,setCategory] = useState<FrameCategory|'custom'|'all'>('all')
  const sketch = uiMode === 'sketch'
  const text = (source: string) => tr(sketch ? source.replaceAll('画板', '画框').replaceAll('自动布局', '层叠') : source)
  const [width,setWidth] = useState('390'), [height,setHeight] = useState('844'), [customName,setCustomName] = useState<string | null>(null)
  const name = customName ?? text('自定义画板')
  const [swap,setSwap] = useState(false), [error,setError] = useState('')
  const [session] = useState(() => ({generation:editor.sessionGeneration,page:editor.state.page,frame:intent==='apply'?editor.state.selection[0]:undefined}))
  const dialog = useRef<HTMLElement>(null), backdrop = useRef<HTMLDivElement>(null), search = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const background = [...document.body.children].filter(e => e !== backdrop.current).map(element => ({element,inert:element.getAttribute('inert')}))
    background.forEach(({element}) => element.setAttribute('inert',''))
    search.current?.focus()
    return () => {
      background.forEach(({element,inert}) => inert === null ? element.removeAttribute('inert') : element.setAttribute('inert',inert))
      if (previous?.isConnected && !previous.closest('[role="menu"]')) previous.focus()
      else document.querySelector<HTMLElement>('[data-testid="canvas"]')?.focus()
    }
  },[])
  const title = text(intent === 'apply' ? (sketch ? '选择模板' : '画框尺寸预设') : '设备与尺寸画板')
  function commit(value:{name:string;width:number;height:number}, allowSwap = true) {
    if (session.generation !== editor.sessionGeneration || session.page !== editor.state.page || (intent === 'apply' && (session.frame !== editor.state.selection[0] || !session.frame))) {
      setError(intent === 'apply' ? '所选画板已变化，请关闭后重新打开' : '页面已变化，请关闭后重新打开'); return
    }
    // Orientation only reorders preset dimensions. An explicitly typed custom
    // width/height must be created exactly as entered.
    const sized = allowSwap && swap ? {...value,width:value.height,height:value.width} : value
    if (intent === 'apply') {
      const result = applyFrameSizePreset(editor, sized, session.frame)
      if (result.ok) onClose(); else setError(result.error || '画板尺寸未应用')
      return
    }
    const result = createPresetFrame(editor, sized)
    if (result.ok) onClose(); else setError(result.error || '画板未创建')
  }
  const baseCategories = uiMode === 'sketch' ? sketchFrameCategories : frameCategories
  const categories: Record<string, string> = customPresets.length ? { ...baseCategories, custom: sketch ? '自定义' : 'Custom' } : baseCategories
  const activeCategory = Object.hasOwn(categories, category) ? category : 'all'
  const presets = filterFramePresets(query, activeCategory, uiMode)
  return createPortal(<div className="frame-preset-backdrop" ref={backdrop} onPointerDown={e => {e.stopPropagation(); if(e.target===e.currentTarget) onClose()}} onWheel={e => e.stopPropagation()}>
    <section role="dialog" aria-modal="true" aria-label={title} className="frame-preset-panel" ref={dialog} onKeyDown={e => modalKeyDown(e,onClose)}>
      <header>
        <strong>{title}</strong>
        <button type="button" className="dialog-close-btn" onClick={onClose}>{text('关闭')}</button>
      </header>
      <div className="frame-preset-body">
        <div className="frame-preset-toolbar">
          <input ref={search} aria-label={text('搜索画板预设')} placeholder={text('搜索名称或尺寸')} value={query} onChange={e=>setQuery(e.target.value)}
            onKeyDown={e=>{ if(e.key==='ArrowDown' && presets.length){e.preventDefault(); dialog.current?.querySelector<HTMLButtonElement>('.frame-preset-list button')?.focus()} }}/>
          <AppSelect<FrameCategory | 'custom' | 'all'>
            ariaLabel={text('预设分类')}
            value={activeCategory}
            minMenuWidth={140}
            options={[
              { value: 'all', label: text('全部分类') },
              ...Object.entries(categories).map(([id, label]) => ({ value: id as FrameCategory | 'custom', label: text(label) })),
            ]}
            onChange={setCategory}
          />
        </div>
        <div className="frame-preset-subbar">
          <label><input type="checkbox" checked={swap} onChange={e=>setSwap(e.target.checked)}/>{text('交换宽高（横竖方向）')}</label>
          <span className="dialog-badge">{presets.length}</span>
        </div>
        <div className="frame-preset-list" aria-label={text('画板尺寸预设')}>{presets.map(p=><button type="button" key={p.id} onClick={()=>commit(p)}><span>{p.name}</span><span>{swap?p.height:p.width} × {swap?p.width:p.height}</span></button>)}{!presets.length&&<p style={{ padding: 12, textAlign: 'center' }}>{text('没有匹配的预设')}</p>}</div>
        {error&&<p role="alert">{text(error)}</p>}
        <details className="dialog-details">
          <summary>{text('预设尺寸说明')}</summary>
          <div className="dialog-details-body">
            <p>{text(intent === 'apply'
              ? '将所选画板改为该逻辑尺寸。名称、位置和裁剪不变；直接子图层按已有约束调整，自动布局按现有规则重排。不会新建画板，也不模拟设备硬件。'
              : '逻辑设计尺寸，不模拟设备硬件。新画板放在当前页面最右侧，不嵌入选中图层。')}</p>
          </div>
        </details>
        {intent === 'create' && <form className="frame-preset-custom" onSubmit={e=>{e.preventDefault();commit({name,width:Number(width),height:Number(height)}, false)}}>
          <label>{text('名称')}<input aria-label={text('自定义画板名称')} maxLength={200} value={name} onChange={e=>setCustomName(e.target.value)}/></label>
          <label>{text('宽')}<input aria-label={text('自定义画板宽')} type="number" min="1" max="100000" step="1" value={width} onChange={e=>setWidth(e.target.value)}/></label>
          <label>{text('高')}<input aria-label={text('自定义画板高')} type="number" min="1" max="100000" step="1" value={height} onChange={e=>setHeight(e.target.value)}/></label>
          <button type="submit" className="dialog-btn primary" disabled={!validFrameSize(Number(width),Number(height))}>{text('创建自定义画板')}</button>
        </form>}
      </div>
    </section>
  </div>,document.body)
}
