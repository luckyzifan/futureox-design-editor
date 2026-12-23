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
  const currentPreferences = (): PluginCodegenPreferences => {
    const unit = unitOption()
    return unit && scaled ? { unit: 'SCALED', scaleFactor: unit.defaultScaleFactor, customSettings: {} } : { unit: 'PIXEL', customSettings: {} }
  }
  return {
    get language() { return language },
    get unitOption() { return unitOption() },
    get unit() { return currentPreferences().unit },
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
  }
}
