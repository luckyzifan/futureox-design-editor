/** XML 1.0 §2.2 forbids C0 controls except tab/LF/CR, isolates, and U+FFFE/U+FFFF.
 * Vertical tab and form feed arrive from pasted soft breaks; normalize those
 * two to a space and drop every other illegal character (including lone
 * surrogate code units, which cannot be represented in XML). */
const XML_INVALID_TEST = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/u
const XML_INVALID_GLOBAL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/gu

export function xmlSafeText(value: string): string {
  if (!XML_INVALID_TEST.test(value)) return value
  return value.replace(XML_INVALID_GLOBAL, character => character === '\u000b' || character === '\u000c' ? ' ' : '')
}
