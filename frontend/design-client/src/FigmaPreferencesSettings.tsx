import { useId } from 'react'
import { interfacePreference, useInterfacePreferences, type InterfaceLocale, type InterfacePreferences } from './interface-preference'
import { FIGMA_PREFERENCE_ITEMS, type FigmaPreferenceMeta } from './figma-preferences'

const SECTION_COPY: Record<InterfaceLocale, { editingHeading: string; canvasHeading: string }> = {
  en: {
    editingHeading: 'Figma Editing & Shortcuts',
    canvasHeading: 'Figma Canvas & Snapping',
  },
  'zh-CN': {
    editingHeading: 'Figma 编辑与快捷键偏好',
    canvasHeading: 'Figma 画布与吸附偏好',
  },
}

function PreferenceToggleRow({
  item,
  checked,
  locale,
  idPrefix,
  onToggle,
}: {
  item: FigmaPreferenceMeta
  checked: boolean
  locale: InterfaceLocale
  idPrefix: string
  onToggle: (next: boolean) => void
}) {
  const helpId = `${idPrefix}-${item.testId}-help`
  return (
    <div className="settings-control">
      <label className="settings-toggle">
        <input
          type="checkbox"
          data-testid={item.testId}
          checked={checked}
          aria-describedby={helpId}
          onChange={event => onToggle(event.currentTarget.checked)}
        />
        <span>{item.label[locale]}</span>
      </label>
      <p id={helpId} className="settings-help">{item.help[locale]}</p>
    </div>
  )
}

export function FigmaNavigationPreferences({ onChanged }: { onChanged: () => void }) {
  const prefs = useInterfacePreferences()
  const idPrefix = useId()
  const items = FIGMA_PREFERENCE_ITEMS.filter(item => item.section === 'navigation')
  return (
    <>
      {items.map(item => (
        <PreferenceToggleRow
          key={item.key}
          item={item}
          checked={prefs[item.key]}
          locale={prefs.locale}
          idPrefix={idPrefix}
          onToggle={next => {
            onChanged()
            interfacePreference.set({ [item.key]: next } as Partial<InterfacePreferences>)
          }}
        />
      ))}
    </>
  )
}

export function FigmaEditingPreferencesCard({ onChanged }: { onChanged: () => void }) {
  const prefs = useInterfacePreferences()
  const idPrefix = useId()
  const copy = SECTION_COPY[prefs.locale]
  const items = FIGMA_PREFERENCE_ITEMS.filter(item => item.section === 'editing' || item.section === 'text')
  return (
    <div className="settings-card" data-testid="figma-editing-preferences-card">
      <h3>{copy.editingHeading}</h3>
      {items.map(item => (
        <PreferenceToggleRow
          key={item.key}
          item={item}
          checked={prefs[item.key]}
          locale={prefs.locale}
          idPrefix={idPrefix}
          onToggle={next => {
            onChanged()
            interfacePreference.set({ [item.key]: next } as Partial<InterfacePreferences>)
          }}
        />
      ))}
    </div>
  )
}

export function FigmaCanvasPreferencesCard({ onChanged }: { onChanged: () => void }) {
  const prefs = useInterfacePreferences()
  const idPrefix = useId()
  const copy = SECTION_COPY[prefs.locale]
  const items = FIGMA_PREFERENCE_ITEMS.filter(item => item.section === 'canvas')
  return (
    <div className="settings-card" data-testid="figma-canvas-preferences-card">
      <h3>{copy.canvasHeading}</h3>
      {items.map(item => (
        <PreferenceToggleRow
          key={item.key}
          item={item}
          checked={prefs[item.key]}
          locale={prefs.locale}
          idPrefix={idPrefix}
          onToggle={next => {
            onChanged()
            interfacePreference.set({ [item.key]: next } as Partial<InterfacePreferences>)
          }}
        />
      ))}
    </div>
  )
}
