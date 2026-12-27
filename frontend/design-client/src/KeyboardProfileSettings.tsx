import { DEFAULT_SKETCH_COMMAND_BAR, FIGMA_KEYBOARD_LAYOUTS, interfacePreference, isFigmaKeyboardLayout, shortcutOverridesForProfile, sketchCommandBarCombo, useInterfacePreferences, useInterfaceText, type DocumentedFigmaKeyboardLayout } from './interface-preference'
import { platformModifierText } from './interface-messages'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { AppSelect } from './AppSelect'
import { desktopBridge } from './desktop'
import { isCompositionKey } from './modal-keyboard'
import { effectiveShortcutOverrides, formatShortcutCombo, OPTIONAL_SHORTCUT_COMMANDS, recordSketchCommandBar, shortcutBindings, shortcutLabel, shortcutPlatform, toolShortcutLabel, type ShortcutAction } from './shortcut-profiles'
import { shortcutPreference, useShortcutProfile, useShortcutProfileMode, type ShortcutProfileMode } from './shortcut-preference'
import { shortcutOverridesForScheme, shortcutSchemeForProfile, withShortcutOverrides } from './shortcut-overrides'
import { applyShortcutOverride, recordShortcutComboDetailed, reservedShortcutLabel, resetAllShortcutOverrides, resetShortcutOverride, shortcutConflictCommand } from './shortcut-customization'
import { shortcutReferenceTitle } from './ShortcutReference'
import { localizedToolCommands } from './tool-registry'

const copy = {
  'zh-CN': {
    follow: (layout: string) => `跟随界面布局（${layout}）`,
    figmaLike: 'Figma 风格',
    sketchLike: 'Sketch 风格',
    independent: (layout: string, profile: string) => `已独立启用：${layout} 布局 + ${profile} 快捷键。`,
    commandBar: '命令栏',
    keyboardLayout: '键盘布局',
    keyboardLayoutHelp: '选择与系统键盘一致的布局后，Figma 快捷键会按该布局映射。',
    pressShortcut: '按下快捷键',
    reset: '恢复默认',
    commandBarInvalid: '请使用未被占用的 Command 组合键。',
    edit: '改键',
    recording: '按下新的快捷键…',
    resetCommand: '重置该命令',
    quickReference: '快捷键速查',
    searchPlaceholder: '搜索命令或快捷键…',
    searchLabel: '搜索快捷键命令',
    noMatches: '没有匹配的命令',
    invalid: '请使用包含 Command / Ctrl / Option 的组合键。',
    unsupportedKey: (key: string) => `${key} 不可作为自定义快捷键主键。`,
    conflict: (label: string) => `快捷键冲突：${label} 已使用该组合键。`,
    storage: '当前存储不可用，快捷键仅在本次会话生效。',
    customised: '已自定义',
    resetAll: '重置全部快捷键',
    inactiveOverride: '已保存的自定义快捷键与当前方案冲突，暂未生效。请改键或恢复默认。',
  },
  en: {
    follow: (layout: string) => `Follow Layout (${layout})`,
    figmaLike: 'Figma-like',
    sketchLike: 'Sketch-like',
    independent: (layout: string, profile: string) => `Independent shortcuts active: ${layout} layout with ${profile} shortcuts.`,
    commandBar: 'Command Bar',
    keyboardLayout: 'Keyboard layout',
    keyboardLayoutHelp: 'Choose the layout matching your system keyboard; Figma shortcuts remap for that layout.',
    pressShortcut: 'Press shortcut',
    reset: 'Reset',
    commandBarInvalid: 'Use an available Command combination.',
    edit: 'Change',
    recording: 'Press a new shortcut…',
    resetCommand: 'Reset command',
    quickReference: 'Shortcut reference',
    searchPlaceholder: 'Search commands or shortcuts…',
    searchLabel: 'Search shortcut commands',
    noMatches: 'No matching commands',
    invalid: 'Use a combination with Command / Ctrl / Option.',
    unsupportedKey: (key: string) => `${key} cannot be used as the main key of a custom shortcut.`,
    conflict: (label: string) => `Shortcut conflict: ${label} already uses this combination.`,
    storage: 'Storage is unavailable; shortcuts apply to this session only.',
    customised: 'Customized',
    resetAll: 'Reset all shortcuts',
    inactiveOverride: 'This saved shortcut conflicts with the current scheme and is inactive. Change or reset it.',
  },
} as const

type ShortcutError = { command: string; kind: 'invalid' | 'unsupported-key' | 'conflict' | 'storage'; key?: string; conflict?: string } | null

export function KeyboardProfileSettings() {
  const text = useInterfaceText()
  const { locale, sketchCommandBar, uiMode, figmaKeyboardLayout, shortcutOverrides: shortcutOverridesByScheme } = useInterfacePreferences()
  const local = copy[locale]
  const [recording, setRecording] = useState(false)
  const restore = useRef<HTMLButtonElement>(null)
  const [invalid, setInvalid] = useState(false)
  const mode = useShortcutProfileMode()
  const profile = useShortcutProfile(), id = useId(), [temporary, setTemporary] = useState(false)
  const shortcutOverrides = shortcutOverridesForProfile(shortcutOverridesByScheme, profile)
  const [query, setQuery] = useState('')
  const [editing, setEditing] = useState<string | null>(null)
  const [error, setError] = useState<ShortcutError>(null)
  const editReturn = useRef<HTMLElement | null>(null)
  const platform = shortcutPlatform()
  const context = {
    profile, platform, desktop: !!desktopBridge(), uiMode,
    ...(profile === 'figma-like' ? { keyboardLayout: figmaKeyboardLayout } : {}),
    profileExplicit: mode !== 'follow-layout',
  }
  const setSketchCommandBar = (combo: string) => {
    const snapshot = interfacePreference.getSnapshot()
    const scheme = shortcutSchemeForProfile(context.profile)
    const overrides = { ...shortcutOverridesForScheme(snapshot.shortcutOverrides, scheme) }
    delete overrides['open-command-search']
    setTemporary(!interfacePreference.set({
      sketchCommandBar: combo,
      shortcutOverrides: withShortcutOverrides(snapshot.shortcutOverrides, scheme, overrides),
    }))
  }
  const effectiveOverrides = effectiveShortcutOverrides(context, shortcutOverrides)
  const commandBarValue = sketchCommandBarCombo(effectiveOverrides['open-command-search'] ?? sketchCommandBar)
  const layoutName = uiMode === 'sketch' ? 'Sketch' : 'Figma'
  const profileName = profile === 'sketch-like' ? local.sketchLike : local.figmaLike
  const followLabel = local.follow(layoutName)
  const decoupled = mode !== 'follow-layout' && ((uiMode === 'figma' && profile === 'sketch-like') || (uiMode === 'sketch' && profile === 'figma-like'))
  const endEdit = (returnFocus = true) => {
    setEditing(null)
    setError(null)
    void desktopBridge()?.setShortcutRecording?.(false)
    if (returnFocus) editReturn.current?.focus()
  }
  useEffect(() => () => { void desktopBridge()?.setShortcutRecording?.(false) }, [])
  useEffect(() => {
    if (!recording && !editing) return
    const onWindowBlur = () => {
      setRecording(false)
      setInvalid(false)
      setEditing(null)
      setError(null)
      void desktopBridge()?.setShortcutRecording?.(false)
    }
    window.addEventListener('blur', onWindowBlur)
    return () => window.removeEventListener('blur', onWindowBlur)
  }, [recording, editing])
  useEffect(() => { if (editing) editReturn.current?.focus() }, [editing])
  const bindings = shortcutBindings(context)
  const tools = useMemo(() => {
    const map = new Map<string, string>()
    for (const tool of localizedToolCommands(locale, uiMode)) if (!map.has(tool.id)) map.set(tool.id, tool.label)
    return map
  }, [locale, uiMode])
  const rows = useMemo(() => {
    const map = new Map<string, { label: string; keys: string[] }>()
    for (const binding of bindings) {
      const existing = map.get(binding.command)
      const formatted = formatShortcutCombo(binding.combo, platform)
      if (existing) {
        if (!existing.keys.includes(formatted)) existing.keys.push(formatted)
      } else {
        map.set(binding.command, {
          label: shortcutReferenceTitle(binding.command as ShortcutAction, locale, tools, uiMode),
          keys: [formatted],
        })
      }
    }
    for (const command of OPTIONAL_SHORTCUT_COMMANDS) {
      if (!map.has(command)) {
        map.set(command, {
          label: shortcutReferenceTitle(command, locale, tools, uiMode),
          keys: [],
        })
      }
    }
    return [...map.entries()].map(([command, row]) => ({
      command,
      ...row,
      overridden: Object.hasOwn(shortcutOverrides, command),
      inactive: Object.hasOwn(shortcutOverrides, command) && !Object.hasOwn(effectiveOverrides, command),
    }))
  }, [bindings, locale, platform, shortcutOverrides, effectiveOverrides, tools, uiMode])
  const normalizedQuery = query.trim().toLowerCase()
  const visibleRows = useMemo(() => rows.filter(row => !normalizedQuery ||
    row.label.toLowerCase().includes(normalizedQuery) || row.command.includes(normalizedQuery) ||
    row.keys.some(key => key.toLowerCase().includes(normalizedQuery))), [rows, normalizedQuery])
  const labelFor = (command: string) =>
    rows.find(row => row.command === command)?.label
    ?? reservedShortcutLabel(command, locale)
    ?? shortcutReferenceTitle(command as ShortcutAction, locale, tools, uiMode)
  const beginEdit = (command: string, trigger?: HTMLElement | null) => {
    editReturn.current = trigger ?? null
    setEditing(command)
    setError(null)
    void desktopBridge()?.setShortcutRecording?.(true)
  }
  const handleRecordKey = (event: React.KeyboardEvent<HTMLElement>, command: string, sketchBar = false) => {
    if ((event.target as HTMLElement | null)?.dataset.shortcutRecorder !== command) return
    if (isCompositionKey(event.nativeEvent)) return
    if (event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation()
      if (sketchBar) { restore.current?.focus(); return }
      endEdit(); return
    }
    if (event.key === 'Tab' || ['Meta', 'Alt', 'Shift', 'Control'].includes(event.key)) return
    event.preventDefault(); event.stopPropagation()
    if (event.repeat) return
    const native = event.nativeEvent
    if (sketchBar) {
      const combo = recordSketchCommandBar(native, platform)
      if (!combo) { setInvalid(true); return }
      const conflict = shortcutConflictCommand(combo, 'open-command-search', context)
      if (conflict && (!conflict.startsWith('boolean-') || Object.hasOwn(effectiveOverrides, conflict))) {
        setInvalid(true)
        return
      }
      setInvalid(false)
      setSketchCommandBar(combo)
      restore.current?.focus()
      return
    }
    const recorded = recordShortcutComboDetailed(native, platform)
    if (!recorded.ok) {
      if (recorded.reason === 'ignored') return
      setError(recorded.reason === 'unsupported-key'
        ? { command, kind: 'unsupported-key', key: recorded.key }
        : { command, kind: 'invalid' })
      return
    }
    const combo = recorded.combo
    const conflict = shortcutConflictCommand(combo, command, context)
    if (conflict) { setError({ command, kind: 'conflict', conflict }); return }
    const result = applyShortcutOverride(command, combo, context)
    if (!result.ok) {
      setError(result.reason === 'conflict'
        ? { command, kind: 'conflict', conflict: result.command }
        : { command, kind: result.reason })
      return
    }
    setError(null)
    endEdit()
  }
  return <section className="keyboard-profile-settings" aria-label={text.keyboardSettings} data-shortcut-mode={mode}>
    <label htmlFor={id}>{text.shortcutProfile}</label>
    <AppSelect<ShortcutProfileMode>
      id={id}
      value={mode}
      ariaLabel={text.shortcutProfile}
      ariaDescribedBy={`${id}-help`}
      triggerTestId="shortcut-profile"
      menuTestId="shortcut-profile-menu"
      options={[
        { value: 'follow-layout', label: followLabel },
        { value: 'figma-like', label: local.figmaLike },
        { value: 'sketch-like', label: local.sketchLike },
      ]}
      onChange={next => setTemporary(!shortcutPreference.setMode(next))}
    />
    {decoupled && <small className="keyboard-profile-decoupled" data-testid="shortcut-decoupled-note">
      {local.independent(layoutName, profileName)}
    </small>}
    {profile === 'figma-like' && <div className="keyboard-layout-setting">
      <label htmlFor={`${id}-layout`}>{local.keyboardLayout}</label>
      <AppSelect<DocumentedFigmaKeyboardLayout>
        id={`${id}-layout`}
        value={figmaKeyboardLayout}
        ariaLabel={local.keyboardLayout}
        ariaDescribedBy={`${id}-layout-help`}
        triggerTestId="settings-keyboard-layout"
        menuTestId="settings-keyboard-layout-menu"
        minMenuWidth={220}
        options={FIGMA_KEYBOARD_LAYOUTS.map(({ id: layoutId, label }) => ({ value: layoutId, label }))}
        onChange={layout => { if (isFigmaKeyboardLayout(layout)) setTemporary(!interfacePreference.set({ figmaKeyboardLayout: layout })) }}
      />
      <small id={`${id}-layout-help`} className="settings-help">{local.keyboardLayoutHelp}</small>
    </div>}
    <small id={`${id}-help`}>{platformModifierText(text.shortcutHelp, platform)}</small>
    <small>{text.pen} {toolShortcutLabel('pen', context)} · {text.pencil} {toolShortcutLabel('pencil', context)} · {text.slice} {toolShortcutLabel('slice', context)} · {text.fitAll} {shortcutLabel('zoom-fit', context)} · {text.rename} {shortcutLabel('rename', context)}</small>
    {profile === 'sketch-like' && <div className="sketch-command-pref">
      <label htmlFor={id + '-bar'}>{local.commandBar}</label>
      <input id={id + '-bar'} data-shortcut-recorder="open-command-search" data-testid="sketch-command-key" readOnly
        value={recording ? local.pressShortcut : formatShortcutCombo(commandBarValue, platform)}
        onFocus={() => { setRecording(true); void desktopBridge()?.setShortcutRecording?.(true) }}
        onBlur={() => { setRecording(false); setInvalid(false); void desktopBridge()?.setShortcutRecording?.(false) }}
        onKeyDown={event => handleRecordKey(event, 'open-command-search', true)} />
      <button type="button" ref={restore} data-testid="sketch-reset-command-key"
        onClick={() => { setInvalid(false); setSketchCommandBar(DEFAULT_SKETCH_COMMAND_BAR) }}>
        {local.reset}
      </button>
      {invalid && <small role="alert">{local.commandBarInvalid}</small>}
    </div>}
    {temporary && <small role="status">{text.shortcutTemporary}</small>}
    <button type="button" className="secondary keyboard-shortcut-reset-all" data-testid="shortcut-reset-all"
      onClick={() => { setTemporary(!resetAllShortcutOverrides()); setError(null); if (editing) endEdit(false) }}>
      {local.resetAll}
    </button>
    <div className="keyboard-shortcut-reference" aria-label={local.quickReference}>
      <div className="keyboard-shortcut-reference-head">
        <strong>{local.quickReference}</strong>
        <input type="search" value={query} onChange={event => setQuery(event.currentTarget.value)}
          aria-label={local.searchLabel} placeholder={local.searchPlaceholder} />
      </div>
      <div className="keyboard-shortcut-list" role="list" data-testid="keyboard-shortcut-list">
        {visibleRows.map(row => {
          const isEditing = editing === row.command
          const rowError = error?.command === row.command ? error : null
          return <div key={row.command} className="keyboard-shortcut-row" role="listitem" data-shortcut-command={row.command}
            data-customized={row.overridden && !row.inactive || undefined} data-inactive-override={row.inactive || undefined}>
            <span className="keyboard-shortcut-name">{row.label}</span>
            <span className="keyboard-shortcut-keys">{row.keys.join(' / ') || '—'}</span>
            {row.command !== 'opacity-digit' && <button type="button" className="keyboard-shortcut-edit" data-testid={`shortcut-edit-${row.command}`}
              data-shortcut-recorder={isEditing ? row.command : undefined}
              aria-label={`${local.edit} ${row.label}`}
              onClick={event => beginEdit(row.command, event.currentTarget)}
              onBlur={() => { if (editing === row.command) endEdit(false) }}
              onKeyDown={event => { if (isEditing) handleRecordKey(event, row.command) }}>
              {isEditing ? local.recording : local.edit}
            </button>}
            {row.overridden && <button type="button" className="keyboard-shortcut-reset"
              data-testid={`shortcut-reset-${row.command}`} aria-label={`${local.resetCommand} ${row.label}`}
              onClick={() => { setTemporary(!resetShortcutOverride(row.command, context)); setError(null) }}>{local.reset}</button>}
            {row.inactive && !rowError && <span role="alert" className="keyboard-shortcut-error">{local.inactiveOverride}</span>}
            {rowError && <span role="alert" className="keyboard-shortcut-error">
              {rowError.kind === 'invalid' ? local.invalid
                : rowError.kind === 'unsupported-key' ? local.unsupportedKey(rowError.key ?? '')
                : rowError.kind === 'storage' ? local.storage : local.conflict(labelFor(rowError.conflict ?? ''))}
            </span>}
          </div>
        })}
        {!visibleRows.length && <p role="status" className="keyboard-shortcut-empty">{local.noMatches}</p>}
      </div>
    </div>
  </section>
}
