import { bundledTypefaceOptions, isBundledTypeface } from './bundled-import-fonts'
import { documentFontStyleLabel } from './font-management'
import type { DesignDocument } from './model'
import { usePropertyText } from './property-interface-messages'
import type { AppSelectOption } from './AppSelect'

/** App-owned font listbox options for the hidden typeface hook in TextEditor. */
export function useFontFaceSelectOptions(fonts: DesignDocument['fonts']): AppSelectOption<string>[] {
  const { tr } = usePropertyText()
  const builtIn = tr('内置字体')
  const documentGroup = tr('文档字体')
  const documentFonts = Object.entries(fonts ?? {}).filter(([id]) => !isBundledTypeface(id))
  return [
    { value: 'default', label: tr('Noto Sans SC（内置）'), group: builtIn },
    ...bundledTypefaceOptions.map(({ id, label }) => ({ value: id, label, group: builtIn })),
    ...documentFonts.map(([id, font]) => {
      const style = documentFontStyleLabel(font)
      return { value: id, label: `${font.family}${style ? ` · ${style}` : ''}`, group: documentGroup }
    }),
  ]
}

export function fontFaceOptionEntries(fonts: DesignDocument['fonts'], tr: (source: string) => string) {
  const entries: { value: string; label: string; group: string }[] = [
    { value: 'default', label: tr('Noto Sans SC（内置）'), group: tr('内置字体') },
    ...bundledTypefaceOptions.map(({ id, label }) => ({ value: id, label, group: tr('内置字体') })),
  ]
  const documentFonts = Object.entries(fonts ?? {}).filter(([id]) => !isBundledTypeface(id))
  for (const [id, font] of documentFonts) {
    const style = documentFontStyleLabel(font)
    entries.push({ value: id, label: `${font.family}${style ? ` · ${style}` : ''}`, group: tr('文档字体') })
  }
  return entries
}

export function FontFaceOptions({ fonts }: { fonts: DesignDocument['fonts'] }) {
  const { tr } = usePropertyText()
  const documentFonts = Object.entries(fonts ?? {}).filter(([id]) => !isBundledTypeface(id))
  return <>
    <optgroup label={tr('内置字体')}>
      <option value="default">{tr('Noto Sans SC（内置）')}</option>
      {bundledTypefaceOptions.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
    </optgroup>
    {documentFonts.length > 0 && <optgroup label={tr('文档字体')}>
      {documentFonts.map(([id, font]) => {
        const style = documentFontStyleLabel(font)
        return <option key={id} value={id}>{font.family}{style ? ` · ${style}` : ''}</option>
      })}
    </optgroup>}
  </>
}
