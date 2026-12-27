/** C0 controls (including NUL), DEL and C1 controls. Names must reject these
 * before they can poison persistent authored data or XML exports. */
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/

export function hasControlCharacters(value: string): boolean {
  return CONTROL_CHARACTERS.test(value)
}

/** Reject unpaired UTF-16 surrogates so strings match model.ts validation upfront. */
export function wellFormed(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(++i)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false
    } else if (code >= 0xdc00 && code <= 0xdfff) return false
  }
  return true
}
