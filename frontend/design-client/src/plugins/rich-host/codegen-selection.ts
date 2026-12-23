import { PluginApiError } from './errors'
import type { PluginCodegenPreference } from './manifest'
import type { PluginCodegenPreferences, PluginCodegenUnit } from './session-jobs'

/** Host-owned per-run selection. Guest messages never choose a language or unit. */
export function createCodegenSelection(
  enabled: boolean, languages: readonly string[] = [], preferences: readonly PluginCodegenPreference[] = [],
) {
  const declared = new Set(languages)
  let language = languages[0] ?? 'plaintext'
  const declaredUnit = enabled ? preferences.find((pref): pref is Extract<PluginCodegenPreference, { itemType: 'unit' }> => pref.itemType === 'unit') : undefined
  const unitOption = () => declaredUnit && (!declaredUnit.includedLanguages || declaredUnit.includedLanguages.includes(language)) ? declaredUnit : undefined
  let scaled = declaredUnit?.default === true
  const declaredSelects = enabled
    ? preferences.filter((pref): pref is Extract<PluginCodegenPreference, { itemType: 'select' }> => pref.itemType === 'select')
    : []
  const selectOptions = () => declaredSelects.filter(pref => !pref.includedLanguages || pref.includedLanguages.includes(language))
  const selectValues = new Map(declaredSelects.map(pref =>
    [pref.propertyName, (pref.options.find(option => option.isDefault) ?? pref.options[0]).value] as const))
  const customSettings = () => Object.fromEntries(selectOptions().map(pref =>
    [pref.propertyName, selectValues.get(pref.propertyName) ?? (pref.options.find(option => option.isDefault) ?? pref.options[0]).value] as const))
  const currentPreferences = (): PluginCodegenPreferences => {
    const unit = unitOption()
    return unit && scaled
      ? { unit: 'SCALED', scaleFactor: unit.defaultScaleFactor, customSettings: customSettings() }
      : { unit: 'PIXEL', customSettings: customSettings() }
  }
  return {
    get language() { return language },
    get unitOption() { return unitOption() },
    get unit() { return currentPreferences().unit },
    get selectOptions() { return selectOptions() },
    get customSettings() { return customSettings() },
    currentPreferences,
    chooseLanguage(value: string) {
      if (!enabled || !declared.has(value)) throw new PluginApiError('invalid_value', 'This codegen language is not available')
      language = value
    },
    chooseUnit(value: PluginCodegenUnit) {
      if (!unitOption() || (value !== 'PIXEL' && value !== 'SCALED'))
        throw new PluginApiError('invalid_value', 'This codegen unit is not available')
      scaled = value === 'SCALED'
    },
    chooseSelect(propertyName: string, value: string) {
      const pref = selectOptions().find(option => option.propertyName === propertyName)
      if (!pref || !pref.options.some(option => option.value === value))
        throw new PluginApiError('invalid_value', 'This codegen preference value is not available')
      selectValues.set(propertyName, value)
    },
  }
}
