import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { ChevronRight } from 'lucide-react'
import type { Editor } from './engine'
import type { DesignDocument, DesignNode } from './model'
import { convertFigmaContainerType } from './editor-commands'
import { canChangeSketchContainer } from './sketch-sections'
import {
  applyFrameSizePreset,
  frameCategories,
  framePresets,
  frameSizePresetGate,
  useCustomFramePresets,
  type FrameCategory,
  type FramePreset,
} from './frame-presets'
import { menuPlacementScale } from './menu-placement-scale'
import { isCompositionKey, isPlainKey, modalOwnsKeyboard, releaseFocusToCanvas } from './modal-keyboard'
import { usePropertyText } from './property-interface-messages'

type FigmaContainerKind = 'section' | 'frame' | 'group'
type PresetCategoryKey = FrameCategory | 'custom'

const FIGMA_CONTAINER_ORDER: readonly { value: FigmaContainerKind; labelKey: string }[] = [
  { value: 'section', labelKey: '分区' },
  { value: 'frame', labelKey: '画板' },
  { value: 'group', labelKey: '编组' },
]

const INLINE_PRESET_CATEGORIES: readonly FrameCategory[] = [
  'phone',
  'tablet',
  'desktop',
  'presentation',
  'watch',
  'paper',
  'social',
]

function containsTarget(element: HTMLElement | null, target: EventTarget | null): boolean {
  if (!element || !target) return false
  return typeof Node !== 'undefined' && target instanceof Node ? element.contains(target) : false
}

type BoxPlacement = { left: number; top: number; width: number; maxHeight: number }

export function FigmaContainerTypeMenu({
  editor,
  doc,
  node,
  parent,
  disabled,
}: {
  editor: Editor
  doc: DesignDocument
  node: DesignNode
  parent: DesignNode | undefined
  disabled: boolean
}) {
  const { tr } = usePropertyText()
  const menuId = useId()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const submenuRef = useRef<HTMLDivElement>(null)
  const categoryButtonRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  const released = useRef(false)
  const [open, setOpen] = useState(false)
  const [activeCategory, setActiveCategory] = useState<PresetCategoryKey | null>(null)
  const [portal, setPortal] = useState<HTMLElement | null>(null)
  const [placement, setPlacement] = useState<BoxPlacement>({ left: 8, top: 8, width: 196, maxHeight: 340 })
  const [submenuPlacement, setSubmenuPlacement] = useState<BoxPlacement>({ left: 210, top: 8, width: 224, maxHeight: 340 })
  const customPresets = useCustomFramePresets()

  const value = (node.kind === 'section' || node.kind === 'group' ? node.kind : 'frame') as FigmaContainerKind
  const currentEntry = FIGMA_CONTAINER_ORDER.find(item => item.value === value) ?? FIGMA_CONTAINER_ORDER[1]
  const currentLabel = tr(currentEntry.labelKey)

  const parents = useMemo(() => editor.parentMap(doc), [editor, doc])
  const presetGate = useMemo(
    () => frameSizePresetGate(doc, editor.state.page, editor.state.selection, parents, node.id, editor.readOnly),
    [doc, editor, parents, node.id],
  )
  const showPresets = node.kind === 'frame' && !node.graphic && (presetGate === 'ready' || presetGate === 'locked' || presetGate === 'instance')
  const presetsDisabled = disabled || presetGate !== 'ready'

  const categoryGroups = useMemo(() => {
    const groups: { key: PresetCategoryKey; label: string; items: readonly FramePreset[] }[] = []
    for (const key of INLINE_PRESET_CATEGORIES) {
      const items = framePresets.filter(preset => preset.category === key)
      if (items.length > 0) groups.push({ key, label: tr(frameCategories[key]), items })
    }
    if (customPresets.length > 0) {
      groups.push({
        key: 'custom',
        label: tr('自定义'),
        items: customPresets.map(item => ({ ...item, category: 'custom' as const })),
      })
    }
    return groups
  }, [customPresets, tr])

  const activePresetGroup = useMemo(
    () => (activeCategory ? categoryGroups.find(group => group.key === activeCategory) ?? null : null),
    [activeCategory, categoryGroups],
  )

  const place = useCallback(() => {
    const button = triggerRef.current
    if (!button) return
    const rect = button.getBoundingClientRect()
    const viewW = typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1024
    const viewH = typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 768
    const margin = 8
    const menuEl = menuRef.current
    const { scale, zoom } = menuPlacementScale(menuEl, portal)
    const width = Math.round(Math.min(Math.max(rect.width, 196 * scale), Math.max(140, viewW - margin * 2)))
    const scaled = (n: number) => (zoom ? n / scale : n)
    const layoutWidth = width / scale
    const maxHeight = Math.max(120 * scale, viewH - margin * 2)
    const belowRoom = viewH - margin - rect.bottom - 4
    const aboveRoom = rect.top - margin - 4
    const contentHeight = menuEl && menuEl.scrollHeight > 0 ? (menuEl.scrollHeight + 4) * scale : 260 * scale
    const height = Math.min(contentHeight, maxHeight)
    const opensBelow = belowRoom >= Math.min(height, 180 * scale) || belowRoom >= aboveRoom
    const wantedTop = opensBelow ? rect.bottom + 4 : rect.top - height - 4
    const top = Math.round(Math.min(Math.max(wantedTop, margin), Math.max(margin, viewH - margin - height)))
    const left = Math.round(Math.max(margin, Math.min(rect.left, viewW - width - margin)))
    const clean = (n: number) => Number(n.toFixed(4))
    setPlacement({
      left: clean(scaled(left)),
      top: clean(scaled(top)),
      width: clean(layoutWidth),
      maxHeight: clean(maxHeight / scale),
    })
  }, [portal])

  const placeSubmenu = useCallback(() => {
    if (!activeCategory) return
    const menuEl = menuRef.current
    const rowEl = categoryButtonRefs.current[activeCategory]
    if (!menuEl || !rowEl) return
    const menuRect = menuEl.getBoundingClientRect()
    const rowRect = rowEl.getBoundingClientRect()
    const viewW = typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1024
    const viewH = typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 768
    const margin = 8
    const subEl = submenuRef.current
    const { scale, zoom } = menuPlacementScale(subEl, portal)
    const width = Math.round(Math.min(228 * scale, Math.max(160, viewW - margin * 2)))
    const scaled = (n: number) => (zoom ? n / scale : n)
    const maxHeight = Math.max(120 * scale, viewH - margin * 2)
    const subHeight = subEl && subEl.scrollHeight > 0 ? Math.min((subEl.scrollHeight + 4) * scale, maxHeight) : Math.min(320 * scale, maxHeight)
    const leftSpace = menuRect.left - margin - 4
    const rightSpace = viewW - margin - menuRect.right - 4
    // In the right-hand inspector, prefer opening to the left when right room is tight.
    const openLeft = rightSpace < width && leftSpace >= Math.min(width, rightSpace)
    const rawLeft = openLeft ? menuRect.left - width - 4 : menuRect.right + 4
    const left = Math.round(Math.max(margin, Math.min(rawLeft, viewW - width - margin)))
    const top = Math.round(Math.max(margin, Math.min(rowRect.top - 4, viewH - margin - subHeight)))
    const clean = (n: number) => Number(n.toFixed(4))
    setSubmenuPlacement({
      left: clean(scaled(left)),
      top: clean(scaled(top)),
      width: clean(width / scale),
      maxHeight: clean(maxHeight / scale),
    })
  }, [activeCategory, portal])

  const close = useCallback((restoreFocus = false) => {
    released.current = true
    setActiveCategory(null)
    setOpen(false)
    if (restoreFocus) triggerRef.current?.focus({ preventScroll: true })
  }, [])

  const show = useCallback(() => {
    const button = triggerRef.current
    if (!button || disabled) return
    released.current = false
    button.focus({ preventScroll: true })
    const dialogRoot = button.closest<HTMLElement>('[role="dialog"]')
    setPortal(dialogRoot ?? document.body)
    setActiveCategory(null)
    setOpen(true)
  }, [disabled])

  useLayoutEffect(() => {
    if (!open) return
    place()
    const onResize = () => { place(); placeSubmenu() }
    const onScroll = (event: Event) => {
      if (containsTarget(menuRef.current, event.target) || containsTarget(submenuRef.current, event.target)) return
      close(false)
    }
    const onBlur = () => close(false)
    window.addEventListener('blur', onBlur)
    window.addEventListener('resize', onResize)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('resize', onResize)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [open, place, placeSubmenu, close])

  useLayoutEffect(() => {
    if (!open || !activeCategory) return
    placeSubmenu()
  }, [open, activeCategory, placeSubmenu])

  useEffect(() => {
    if (disabled) close(false)
  }, [disabled, close])

  useEffect(() => {
    if (!open) return
    const outside = (event: Event) => {
      if (
        containsTarget(triggerRef.current, event.target) ||
        containsTarget(menuRef.current, event.target) ||
        containsTarget(submenuRef.current, event.target)
      ) {
        return
      }
      close(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || isCompositionKey(event)) return
      event.preventDefault()
      event.stopPropagation()
      if (activeCategory) setActiveCategory(null)
      else close(true)
    }
    document.addEventListener('pointerdown', outside, true)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open, activeCategory, close])

  const chooseContainer = (target: FigmaContainerKind) => {
    if (disabled) return
    close(true)
    if (target !== value) convertFigmaContainerType(editor, target)
  }

  const choosePreset = (preset: FramePreset) => {
    if (presetsDisabled) return
    close(true)
    const outcome = applyFrameSizePreset(editor, { width: preset.width, height: preset.height }, node.id)
    if (!outcome.ok) editor.notify(outcome.error, { key: 'operationFailedCanvasRetained', error: outcome.error })
  }

  const handleTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (disabled || isCompositionKey(event.nativeEvent)) return
    if (event.key === 'Tab' && open && !event.ctrlKey && !event.metaKey && !event.altKey) {
      close(false)
      return
    }
    if (!isPlainKey(event)) return
    if (!open && (event.key === 'Enter' || event.key === 'ArrowDown' || (event.key === ' ' && !released.current))) {
      event.preventDefault()
      event.stopPropagation()
      show()
      return
    }
    if (!open && event.key === 'Escape' && !modalOwnsKeyboard(event.currentTarget)) {
      event.preventDefault()
      event.stopPropagation()
      releaseFocusToCanvas(event.currentTarget)
      return
    }
    if (open && event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      if (activeCategory) setActiveCategory(null)
      else close(true)
    }
  }

  return (
    <>
      <div className="app-select figma-container-type">
        <button
          ref={triggerRef}
          type="button"
          role="combobox"
          className="app-select-trigger"
          aria-label={tr('容器类型')}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={open ? menuId : undefined}
          title={currentLabel}
          disabled={disabled}
          data-value={value}
          data-testid="figma-container-type-select"
          onClick={() => { if (open) close(true); else show() }}
          onBlur={() => { released.current = false }}
          onKeyDown={handleTriggerKeyDown}
        >
          <span className="app-select-label">{currentLabel}</span>
          <span className="app-select-chevron" aria-hidden="true">▾</span>
        </button>
      </div>
      {open && portal && createPortal(
        <>
          <div
            ref={menuRef}
            id={menuId}
            role="listbox"
            aria-label={tr('容器类型')}
            className="app-select-menu figma-container-type-menu"
            data-ui-mode="figma"
            data-testid="figma-container-type-menu"
            style={{ left: placement.left, top: placement.top, width: placement.width, maxHeight: placement.maxHeight }}
            onMouseDown={event => { event.preventDefault() }}
          >
            {FIGMA_CONTAINER_ORDER.map(item => {
              const optionDisabled = !canChangeSketchContainer(doc, node, parent, item.value)
              const selected = item.value === value
              return (
                <button
                  key={item.value}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  aria-disabled={optionDisabled || undefined}
                  disabled={optionDisabled}
                  tabIndex={-1}
                  data-value={item.value}
                  className={`app-select-option figma-container-option${selected ? ' is-selected' : ''}`}
                  onMouseEnter={() => setActiveCategory(null)}
                  onClick={() => { if (!optionDisabled) chooseContainer(item.value) }}
                >
                  <span className="figma-menu-check" aria-hidden="true">{selected ? '✓' : ''}</span>
                  <span className="app-select-option-label">{tr(item.labelKey)}</span>
                </button>
              )
            })}
            {showPresets && (
              <>
                <div className="app-select-separator" role="separator" />
                {categoryGroups.map(group => {
                  const expanded = activeCategory === group.key
                  return (
                    <button
                      key={group.key}
                      ref={el => { categoryButtonRefs.current[group.key] = el }}
                      type="button"
                      role="menuitem"
                      aria-haspopup="menu"
                      aria-expanded={expanded}
                      disabled={presetsDisabled}
                      tabIndex={-1}
                      data-preset-category={group.key}
                      className={`app-select-option figma-container-preset-category${expanded ? ' is-active' : ''}`}
                      onMouseEnter={() => { if (!presetsDisabled) setActiveCategory(group.key) }}
                      onClick={() => { if (!presetsDisabled) setActiveCategory(current => current === group.key ? null : group.key) }}
                    >
                      <span className="figma-menu-check" aria-hidden="true" />
                      <span className="app-select-option-label">{group.label}</span>
                      <ChevronRight size={12} className="figma-submenu-arrow" aria-hidden="true" />
                    </button>
                  )
                })}
              </>
            )}
          </div>
          {showPresets && activePresetGroup && (
            <div
              ref={submenuRef}
              role="menu"
              aria-label={`${tr('设备尺寸预设')} ${activePresetGroup.label}`}
              className="app-select-menu figma-container-preset-submenu"
              data-ui-mode="figma"
              data-testid="figma-container-preset-submenu"
              data-preset-category={activePresetGroup.key}
              style={{
                left: submenuPlacement.left,
                top: submenuPlacement.top,
                width: submenuPlacement.width,
                maxHeight: submenuPlacement.maxHeight,
              }}
              onMouseDown={event => { event.preventDefault() }}
            >
              {activePresetGroup.items.map(preset => {
                const matched = Math.round(node.width) === preset.width && Math.round(node.height) === preset.height
                return (
                  <button
                    key={preset.id}
                    type="button"
                    role="menuitem"
                    disabled={presetsDisabled}
                    tabIndex={-1}
                    data-preset-id={preset.id}
                    className={`app-select-option figma-container-preset-item${matched ? ' is-selected' : ''}`}
                    onClick={() => choosePreset(preset)}
                  >
                    <span className="figma-menu-check" aria-hidden="true">{matched ? '✓' : ''}</span>
                    <span className="app-select-option-label">{preset.name}</span>
                    <span className="figma-preset-dims">{preset.width} × {preset.height}</span>
                  </button>
                )
              })}
            </div>
          )}
        </>,
        portal,
      )}
    </>
  )
}
