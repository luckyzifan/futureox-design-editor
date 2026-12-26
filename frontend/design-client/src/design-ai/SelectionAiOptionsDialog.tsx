import { useRef, useState, useSyncExternalStore } from 'react'
import { useFigmaDevMode } from '../figma-dev-mode'
import { createPortal } from 'react-dom'
import { AppSelect } from '../AppSelect'
import type { Editor } from '../engine'
import { useInterfacePreferences, type InterfaceLocale } from '../interface-preference'
import { useEditorReadOnly } from '../editor-selectors'
import { modalBackdropProps, modalKeyDown, useModalEscape, useModalOwnership } from '../modal-keyboard'
import {
  REWRITE_LENGTHS,
  REWRITE_TONES,
  TRANSLATE_LANGUAGES,
  requestSelectionAi,
  selectionAiLabel,
  selectionAiReason,
  type RewriteLength,
  type RewriteTone,
  type SelectionAiAction,
  type SelectionAiOptions,
  type TranslateLanguage,
} from './selection-ai-actions'
import {
  closeSelectionAiOptions,
  selectionAiOptionsSnapshot,
  subscribeSelectionAiOptions,
} from './selection-ai-options-session'

const COPY: Readonly<Record<InterfaceLocale, {
  title: (label: string) => string
  language: string
  tone: string
  length: string
  apply: string
  cancel: string
  close: string
}>> = {
  'zh-CN': {
    title: label => `${label} · 选项`,
    language: '目标语言',
    tone: '语气风格',
    length: '篇幅',
    apply: '应用',
    cancel: '取消',
    close: '关闭选项',
  },
  en: {
    title: label => `${label} · Options`,
    language: 'Target language',
    tone: 'Tone',
    length: 'Length',
    apply: 'Apply',
    cancel: 'Cancel',
    close: 'Close options',
  },
}

const LOCALE_KEY: Readonly<Record<InterfaceLocale, 'zh' | 'en'>> = { 'zh-CN': 'zh', en: 'en' }

function localizedLabel(locale: InterfaceLocale, item: { zh: string; en: string }) {
  return item[LOCALE_KEY[locale] ?? 'zh']
}

function defaultTargetLanguage(editor: Editor): TranslateLanguage {
  const hasCjk = editor.state.selection
    .map(id => editor.state.doc.nodes[id])
    .some(node => node?.kind === 'text' && /[\u3400-\u9fff]/.test(node.text))
  return hasCjk ? 'en' : 'zh-CN'
}

export function SelectionAiOptionsDialog({ editor, action, locale, onClose }: {
  editor: Editor
  action: SelectionAiAction
  locale: InterfaceLocale
  onClose(): void
}) {
  const text = COPY[locale] ?? COPY['zh-CN']
  const modal = useRef<HTMLElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const [language, setLanguage] = useState<TranslateLanguage>(() => defaultTargetLanguage(editor))
  const [tone, setTone] = useState<RewriteTone>('natural')
  const [length, setLength] = useState<RewriteLength>('same')
  useModalEscape(true, onClose)
  useEditorReadOnly(editor)
  useModalOwnership(modal, closeButton)
  useFigmaDevMode()
  useInterfacePreferences()
  useSyncExternalStore(editor.subscribe, () => editor.state, () => editor.state)
  const reason = selectionAiReason(editor, action, locale)
  const label = selectionAiLabel(action, locale)
  const apply = () => {
    if (reason) return
    const options: SelectionAiOptions = action === 'translate-text'
      ? { translateLanguage: language }
      : action === 'rewrite-text'
        ? { rewriteTone: tone, rewriteLength: length }
        : {}
    if (requestSelectionAi(editor, action, options)) onClose()
  }
  return createPortal(
    <div className="selection-ai-options-backdrop" role="presentation"
      {...modalBackdropProps(onClose)}>
      <section ref={modal} className="selection-ai-options-dialog" role="dialog" aria-modal="true"
        aria-label={text.title(label)} data-selection-ai-options={action} tabIndex={-1}
        onKeyDown={event => modalKeyDown(event, onClose)}>
        <header>
          <h2>{text.title(label)}</h2>
          <button ref={closeButton} type="button" aria-label={text.close} onClick={onClose}>×</button>
        </header>
        <div className="selection-ai-options-body">
          {action === 'translate-text' && (
            <label>
              <span>{text.language}</span>
              <AppSelect<TranslateLanguage>
                value={language}
                ariaLabel={text.language}
                triggerTestId="selection-ai-language"
                menuTestId="selection-ai-language-menu"
                minMenuWidth={200}
                options={TRANSLATE_LANGUAGES.map(item => ({
                  value: item.id,
                  label: localizedLabel(locale, item),
                }))}
                onChange={setLanguage}
              />
            </label>
          )}
          {action === 'rewrite-text' && (
            <>
              <label>
                <span>{text.tone}</span>
                <AppSelect<RewriteTone>
                  value={tone}
                  ariaLabel={text.tone}
                  triggerTestId="selection-ai-tone"
                  menuTestId="selection-ai-tone-menu"
                  minMenuWidth={200}
                  options={REWRITE_TONES.map(item => ({
                    value: item.id,
                    label: localizedLabel(locale, item),
                  }))}
                  onChange={setTone}
                />
              </label>
              <label>
                <span>{text.length}</span>
                <AppSelect<RewriteLength>
                  value={length}
                  ariaLabel={text.length}
                  triggerTestId="selection-ai-length"
                  menuTestId="selection-ai-length-menu"
                  minMenuWidth={200}
                  options={REWRITE_LENGTHS.map(item => ({
                    value: item.id,
                    label: localizedLabel(locale, item),
                  }))}
                  onChange={setLength}
                />
              </label>
            </>
          )}
          {reason && <p role="alert" className="selection-ai-options-reason">{reason}</p>}
        </div>
        <footer>
          <button type="button" onClick={onClose}>{text.cancel}</button>
          <button type="button" className="primary" disabled={!!reason || editor.state.busy || editor.interactionActive} onClick={apply}>{text.apply}</button>
        </footer>
      </section>
    </div>,
    document.body,
  )
}

/** Mounted once with CommandSearch; opens on ⌘K selection actions that need options. */
export function SelectionAiOptionsHost({ editor }: { editor: Editor }) {
  const { locale } = useInterfacePreferences()
  const pending = useSyncExternalStore(subscribeSelectionAiOptions, selectionAiOptionsSnapshot, () => null)
  if (!pending) return null
  return <SelectionAiOptionsDialog key={pending.id} editor={editor} action={pending.action} locale={locale} onClose={closeSelectionAiOptions} />
}
