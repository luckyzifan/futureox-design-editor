/**
 * Nomi-style searchable Model & Coding Plan Picker popover for the composer toolbar.
 * Adapted from Cookieboty/nomi-ai (`ModelPicker`, MIT License, Copyright (c) 2026
 * Cookieboty and contributors).
 */
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Brain, Check, ChevronDown, Eye, Search, Settings2 } from 'lucide-react'
import { findModelMeta, findProviderPreset, formatTokenCount } from './provider-presets'
import { useAgentText } from './agent-english'
import { isCompositionKey } from '../modal-keyboard'

export interface PickerProvider {
  id: string
  name: string
  kind: string
  model: string
  active: boolean
  preset_id?: string
  coding_plan?: boolean
  models?: string[]
}

const finiteOr = (value: number | undefined, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback

export function placeFixedPopoverAboveAnchor(
  anchor: { left: number; right: number; top: number; bottom: number },
  panel: { width: number; height: number },
  viewport: { width: number; height: number },
  align: 'left' | 'right' = 'left',
  gap = 6,
  margin = 8,
): { left: number; top: number } {
  const safeMargin = Math.max(0, finiteOr(margin, 8))
  const safeGap = Math.max(0, finiteOr(gap, 6))
  const viewportWidth = Math.max(0, finiteOr(viewport?.width, 0))
  const viewportHeight = Math.max(0, finiteOr(viewport?.height, 0))
  const panelWidth = Math.max(0, finiteOr(panel?.width, 0))
  const panelHeight = Math.max(0, finiteOr(panel?.height, 0))
  const anchorLeft = finiteOr(anchor?.left, safeMargin)
  const anchorRight = finiteOr(anchor?.right, anchorLeft)
  const anchorTop = finiteOr(anchor?.top, safeMargin)
  const anchorBottom = finiteOr(anchor?.bottom, anchorTop)
  const maxLeft = Math.max(safeMargin, viewportWidth - panelWidth - safeMargin)
  const preferredLeft = align === 'right' ? anchorRight - panelWidth : anchorLeft
  const left = Math.round(Math.min(maxLeft, Math.max(safeMargin, preferredLeft)))
  const aboveTop = anchorTop - panelHeight - safeGap
  const belowTop = anchorBottom + safeGap
  const maxTop = Math.max(safeMargin, viewportHeight - panelHeight - safeMargin)
  const rawTop = aboveTop >= safeMargin
    ? aboveTop
    : belowTop + panelHeight <= viewportHeight - safeMargin
      ? belowTop
      : Math.max(safeMargin, Math.min(maxTop, aboveTop))
  const top = Math.round(Math.min(maxTop, Math.max(safeMargin, rawTop)))
  return { left, top }
}

export function ModelPickerPopover({
  providers,
  activeProvider,
  selectedModel,
  disabled,
  onSelect,
  onOpenSettings,
  active = true,
}: {
  providers: PickerProvider[]
  activeProvider?: PickerProvider
  selectedModel: string
  disabled?: boolean
  onSelect: (providerId: string, model: string) => void
  onOpenSettings: () => void
  active?: boolean
}) {
  const { locale, tr } = useAgentText()
  const en = typeof locale === 'string' && locale.toLowerCase().startsWith('en')
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 8, top: 8 })
  const menuId = useId()
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([])

  useEffect(() => {
    if (!active || disabled) setOpen(false)
  }, [active, disabled])

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current
    if (!trigger) return
    const rect = trigger.getBoundingClientRect()
    const panelRect = popoverRef.current?.getBoundingClientRect()
    const width = panelRect && panelRect.width > 0 ? panelRect.width : 280
    const height = panelRect && panelRect.height > 0 ? panelRect.height : 280
    setPos(placeFixedPopoverAboveAnchor(
      rect,
      { width, height },
      { width: window.innerWidth, height: window.innerHeight },
      'left',
      6,
      8,
    ))
  }, [])

  useLayoutEffect(() => {
    if (!open) return
    updatePosition()
  }, [open, query, providers.length, updatePosition])

  useLayoutEffect(() => {
    if (!open) return
    searchRef.current?.focus({ preventScroll: true })
  }, [open])

  useEffect(() => {
    if (!open) return
    const onResize = () => updatePosition()
    const onScroll = (e: Event) => {
      const target = e.target as Node | null
      if (target && popoverRef.current?.contains(target)) return
      updatePosition()
    }
    const onDown = (e: Event) => {
      const target = e.target as Node | null
      if (!target) return
      if (rootRef.current?.contains(target) || popoverRef.current?.contains(target)) return
      setOpen(false)
    }
    const onBlur = () => setOpen(false)
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (e.defaultPrevented || isCompositionKey(e)) return
        e.preventDefault()
        e.stopPropagation()
        setOpen(false)
        triggerRef.current?.focus({ preventScroll: true })
      }
    }
    window.addEventListener('resize', onResize)
    window.addEventListener('blur', onBlur)
    document.addEventListener('scroll', onScroll, true)
    document.addEventListener('pointerdown', onDown, true)
    document.addEventListener('mousedown', onDown, true)
    document.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('resize', onResize)
      window.removeEventListener('blur', onBlur)
      document.removeEventListener('scroll', onScroll, true)
      document.removeEventListener('pointerdown', onDown, true)
      document.removeEventListener('mousedown', onDown, true)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [open, updatePosition])

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase()
    return providers
      .map(p => {
        const preset = p.preset_id ? findProviderPreset(p.preset_id) : undefined
        const modelSet = new Set<string>()
        if (p.model) modelSet.add(p.model)
        for (const m of p.models || []) if (m) modelSet.add(m)
        for (const m of preset?.models || []) if (m) modelSet.add(m)
        const allModels = [...modelSet]
        const filteredModels = allModels.filter(m => {
          if (!q) return true
          return (
            m.toLowerCase().includes(q) ||
            p.name.toLowerCase().includes(q) ||
            (p.coding_plan && ('coding plan'.includes(q) || tr('套餐').includes(q)))
          )
        })
        return {
          provider: p,
          models: filteredModels.length ? filteredModels : (!q ? [p.model || (en ? 'Default' : '默认')] : []),
        }
      })
      .filter(g => g.models.length > 0)
  }, [providers, query, en, tr])

  const flatOptions = useMemo(() => {
    const items: Array<{ providerId: string; model: string; isCurrent: boolean }> = []
    for (const { provider, models } of groups) {
      for (const m of models.slice(0, 12)) {
        const isCurrent = provider.id === activeProvider?.id && (m === selectedModel || (!selectedModel && m === provider.model))
        items.push({ providerId: provider.id, model: m, isCurrent })
      }
    }
    return items
  }, [groups, activeProvider?.id, selectedModel])

  const flatOptionsKey = useMemo(
    () => flatOptions.map(item => `${item.providerId}\u0000${item.model}\u0000${item.isCurrent ? '1' : '0'}`).join('\n'),
    [flatOptions],
  )

  useEffect(() => {
    if (!open) return
    if (flatOptions.length === 0) {
      setActiveIndex(-1)
      return
    }
    const currentIdx = flatOptions.findIndex(item => item.isCurrent)
    setActiveIndex(currentIdx >= 0 ? currentIdx : 0)
  }, [open, query, flatOptionsKey])

  useEffect(() => {
    if (!open || activeIndex < 0) return
    optionRefs.current[activeIndex]?.scrollIntoView?.({ block: 'nearest' })
  }, [open, activeIndex])

  const label = activeProvider
    ? (selectedModel || activeProvider.model || activeProvider.name)
    : tr('本机模式')

  const activeOptionId = activeIndex >= 0 && activeIndex < flatOptions.length
    ? `${menuId}-opt-${activeIndex}`
    : undefined

  const selectOption = (providerId: string, model: string, restoreFocus = false) => {
    if (disabled) return
    onSelect(providerId, model)
    setOpen(false)
    setQuery('')
    if (restoreFocus) triggerRef.current?.focus({ preventScroll: true })
  }

  let renderFlatIndex = 0
  optionRefs.current.length = flatOptions.length

  return (
    <div
      className="nomi-model-picker"
      ref={rootRef}
      onKeyDown={e => {
        if (open && e.key === 'Escape' && !e.defaultPrevented && !isCompositionKey(e.nativeEvent)) {
          e.preventDefault()
          e.stopPropagation()
          setOpen(false)
          triggerRef.current?.focus({ preventScroll: true })
        }
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        className={`nomi-pill-btn nomi-model-trigger${open ? ' is-active' : ''}`}
        aria-label={`${tr('切换模型与套餐')}: ${label}`}
        aria-expanded={open && !disabled}
        disabled={disabled}
        title={activeProvider ? `${activeProvider.name} · ${label}` : label}
        onClick={() => { if (!disabled) setOpen(v => !v) }}
      >
        <span className="nomi-model-trigger-text">{label}</span>
        {activeProvider?.coding_plan && <span className="nomi-mini-tag">{tr("套餐")}</span>}
        <ChevronDown size={11} />
      </button>

      {open && active && !disabled && createPortal(
        <div
          ref={popoverRef}
          className="nomi-model-popover"
          role="dialog"
          aria-label={tr("选择模型与供应商")}
          style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
          onKeyDown={e => {
            if (e.defaultPrevented || isCompositionKey(e.nativeEvent)) return
            if (e.key === 'Escape') {
              e.preventDefault()
              e.stopPropagation()
              setOpen(false)
              triggerRef.current?.focus({ preventScroll: true })
              return
            }
            if (flatOptions.length === 0) return
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              setActiveIndex(prev => (prev < 0 ? 0 : (prev + 1) % flatOptions.length))
              return
            }
            if (e.key === 'ArrowUp') {
              e.preventDefault()
              setActiveIndex(prev => (prev <= 0 ? flatOptions.length - 1 : prev - 1))
              return
            }
            if (e.key === 'Home') {
              e.preventDefault()
              setActiveIndex(0)
              return
            }
            if (e.key === 'End') {
              e.preventDefault()
              setActiveIndex(flatOptions.length - 1)
              return
            }
            if (e.key === 'Enter' && !isCompositionKey(e.nativeEvent)) {
              const target = e.target as HTMLElement | null
              if (target?.closest('.nomi-model-popover-footer')) return
              const picked = flatOptions[activeIndex >= 0 ? activeIndex : 0]
              if (picked) {
                e.preventDefault()
                selectOption(picked.providerId, picked.model, true)
              }
            }
          }}
        >
          <div className="nomi-model-popover-search">
            <Search size={12} />
            <input
              ref={searchRef}
              type="search"
              placeholder={tr("搜索模型 / 供应商 / 套餐…")}
              aria-label={tr("搜索可用模型")}
              aria-controls={menuId}
              aria-activedescendant={activeOptionId}
              value={query}
              onChange={e => setQuery(e.target.value)}
            />
          </div>

          <div
            id={menuId}
            className="nomi-model-popover-list"
            role="menu"
            aria-label={tr("选择模型与供应商")}
          >
            {groups.length === 0 ? (
              <div className="nomi-model-popover-empty">{en ? 'No matching models found' : '未找到匹配的模型'}</div>
            ) : (
              groups.map(({ provider, models }) => (
                <div key={provider.id} className="nomi-model-group" role="group" aria-label={provider.name}>
                  <div className="nomi-model-group-head">
                    <span>{provider.name}</span>
                    {provider.coding_plan && <span className="nomi-preset-badge">Coding Plan</span>}
                    {provider.kind === 'local' && <span className="nomi-preset-badge">{tr("本地")}</span>}
                  </div>
                  {models.slice(0, 12).map(m => {
                    const optionIdx = renderFlatIndex
                    renderFlatIndex += 1
                    const isCurrent = provider.id === activeProvider?.id && (m === selectedModel || (!selectedModel && m === provider.model))
                    const isHighlighted = optionIdx === activeIndex
                    const meta = findModelMeta(provider.preset_id || '', m)
                    return (
                      <button
                        key={`${provider.id}:${m}`}
                        id={`${menuId}-opt-${optionIdx}`}
                        ref={el => { optionRefs.current[optionIdx] = el }}
                        type="button"
                        role="menuitemradio"
                        aria-checked={isCurrent}
                        className={`nomi-model-option${isCurrent ? ' is-selected' : ''}${isHighlighted ? ' is-highlighted' : ''}`}
                        onMouseEnter={() => setActiveIndex(optionIdx)}
                        onClick={() => selectOption(provider.id, m)}
                      >
                        <span className="nomi-model-option-name">{m}</span>
                        <span className="nomi-model-option-tags">
                          {meta?.ctx && <span className="nomi-cap-tag">{formatTokenCount(meta.ctx)}</span>}
                          {meta?.vision && (
                            <span className="nomi-cap-tag is-vision" title={tr("支持图像与画布截图视觉理解")}>
                              <Eye size={10} /> {en ? 'Vision' : '视觉'}
                            </span>
                          )}
                          {meta?.reasoning && (
                            <span className="nomi-cap-tag is-reason" title={tr("支持深度思考推理链")}>
                              <Brain size={10} /> {en ? 'Reasoning' : '推理'}
                            </span>
                          )}
                          {isCurrent && <Check size={12} className="nomi-model-check" />}
                        </span>
                      </button>
                    )
                  })}
                </div>
              ))
            )}
          </div>

          <button
            type="button"
            className="nomi-model-popover-footer"
            onClick={() => {
              setOpen(false)
              onOpenSettings()
            }}
          >
            <Settings2 size={12} />
            <span>{en ? 'Manage providers, plans & routing…' : '管理模型连接、套餐与路由…'}</span>
          </button>
        </div>,
        document.body,
      )}
    </div>
  )
}
