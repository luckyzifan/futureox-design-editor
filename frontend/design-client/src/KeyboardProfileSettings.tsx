import { DEFAULT_SKETCH_COMMAND_BAR, interfacePreference, useInterfacePreferences, useInterfaceText } from './interface-preference'
import { useEffect, useId, useRef, useState } from 'react'
import { desktopBridge } from './desktop'
import { formatShortcutCombo, recordSketchCommandBar, shortcutLabel, shortcutPlatform, toolShortcutLabel, type ShortcutProfile } from './shortcut-profiles'
import { useShortcutProfile } from './shortcut-preference'
import { applyInterfaceLayout } from './interface-layout'
export function KeyboardProfileSettings() {
  const text = useInterfaceText()
  const { locale, sketchCommandBar, uiMode, figmaKeyboardLayout } = useInterfacePreferences()
  const en = locale === 'en'
  const [recording, setRecording] = useState(false)
  const restore = useRef<HTMLButtonElement>(null)
  const [invalid, setInvalid] = useState(false)
  const profile = useShortcutProfile(), id = useId(), [temporary, setTemporary] = useState(false)
  const context = { profile, platform: shortcutPlatform(), desktop: !!desktopBridge(), uiMode, keyboardLayout: figmaKeyboardLayout }
  useEffect(() => () => { void desktopBridge()?.setShortcutRecording?.(false) }, [])
  return <section className="keyboard-profile-settings" aria-label={text.keyboardSettings}>
    <label htmlFor={id}>{text.shortcutProfile}</label>
    <select id={id} aria-describedby={`${id}-help`} value={profile} onChange={event => setTemporary(!applyInterfaceLayout((event.target.value as ShortcutProfile) === 'sketch-like' ? 'sketch' : 'figma'))}>
      <option value="figma-like">Figma-like</option><option value="sketch-like">Sketch-like</option>
    </select>
    <small id={`${id}-help`}>{text.shortcutHelp}</small>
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
