/** C0 controls (including NUL), DEL and C1 controls. Names must reject these
 * before they can poison persistent authored data or XML exports. */
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/

export function hasControlCharacters(value: string): boolean {
  return CONTROL_CHARACTERS.test(value)
}
