import { DEFAULT_SKETCH_COMMAND_BAR, interfacePreference, useInterfacePreferences, useInterfaceText } from './interface-preference'
import { platformModifierText } from './interface-messages'
import { useEffect, useId, useRef, useState } from 'react'
import { AppSelect } from './AppSelect'
import { desktopBridge } from './desktop'
import { formatShortcutCombo, recordSketchCommandBar, shortcutLabel, shortcutPlatform, toolShortcutLabel } from './shortcut-profiles'
import { shortcutPreference, useShortcutProfile, useShortcutProfileMode, type ShortcutProfileMode } from './shortcut-preference'
export function KeyboardProfileSettings() {
  const text = useInterfaceText()
  const { locale, sketchCommandBar, uiMode, figmaKeyboardLayout } = useInterfacePreferences()
  const en = locale === 'en'
  const [recording, setRecording] = useState(false)
  const restore = useRef<HTMLButtonElement>(null)
  const [invalid, setInvalid] = useState(false)
  const mode = useShortcutProfileMode()
  const profile = useShortcutProfile(), id = useId(), [temporary, setTemporary] = useState(false)
  const context = { profile, platform: shortcutPlatform(), desktop: !!desktopBridge(), uiMode, keyboardLayout: figmaKeyboardLayout, profileExplicit: mode !== 'follow-layout' }
  const layoutName = uiMode === 'sketch' ? 'Sketch' : 'Figma'
  const followLabel = en ? `Follow Layout (${layoutName})` : `跟随界面布局（${layoutName}）`
  const decoupled = mode !== 'follow-layout' && ((uiMode === 'figma' && profile === 'sketch-like') || (uiMode === 'sketch' && profile === 'figma-like'))
  useEffect(() => () => { void desktopBridge()?.setShortcutRecording?.(false) }, [])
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
        { value: 'figma-like', label: en ? 'Figma-like' : 'Figma 风格' },
        { value: 'sketch-like', label: en ? 'Sketch-like' : 'Sketch 风格' },
      ]}
      onChange={next => setTemporary(!shortcutPreference.setMode(next))}
    />
    {decoupled && <small className="keyboard-profile-decoupled" data-testid="shortcut-decoupled-note">
      {en
        ? `Independent shortcuts active: ${layoutName} layout with ${profile === 'sketch-like' ? 'Sketch-like' : 'Figma-like'} shortcuts.`
        : `已独立启用：${layoutName} 布局 + ${profile === 'sketch-like' ? 'Sketch 风格' : 'Figma 风格'} 快捷键。`}
    </small>}
    <small id={`${id}-help`}>{platformModifierText(text.shortcutHelp, context.platform)}</small>
    <small>{text.pen} {toolShortcutLabel('pen', context)} · {text.pencil} {toolShortcutLabel('pencil', context)} · {text.slice} {toolShortcutLabel('slice', context)} · {text.fitAll} {shortcutLabel('zoom-fit', context)} · {text.rename} {shortcutLabel('rename', context)}</small>
    {profile === 'sketch-like' && context.platform === 'mac' && <div className="sketch-command-pref">
      <label htmlFor={id + '-bar'}>{en ? 'Command Bar' : '命令栏'}</label>
      <input id={id + '-bar'} data-testid="sketch-command-key" readOnly
        value={recording ? (en ? 'Press shortcut' : '按下快捷键') : formatShortcutCombo(sketchCommandBar,'mac')}
        onFocus={() => { setRecording(true); void desktopBridge()?.setShortcutRecording?.(true) }}
        onBlur={() => { setRecording(false); setInvalid(false); void desktopBridge()?.setShortcutRecording?.(false) }}
        onKeyDown={event => {
          if (event.key === 'Tab' || ['Meta','Alt','Shift','Control'].includes(event.key)) return
          event.preventDefault(); event.stopPropagation()
          if (event.key === 'Escape') { restore.current?.focus(); return }
          const combo = recordSketchCommandBar(event.nativeEvent)
          if (!combo) { setInvalid(true); return }
          setTemporary(!interfacePreference.set({sketchCommandBar:combo}))
          restore.current?.focus()
        }} />
      <button type="button" ref={restore} data-testid="sketch-reset-command-key"
        onClick={() => setTemporary(!interfacePreference.set({sketchCommandBar:DEFAULT_SKETCH_COMMAND_BAR}))}>
        {en ? 'Reset' : '恢复默认'}
      </button>
      {invalid && <small role="alert">{en ? 'Use an available Command and letter combination.' : '请使用未被占用的 Command 和字母组合。'}</small>}
    </div>}
    {temporary && <small role="status">{text.shortcutTemporary}</small>}
  </section>
}
